/** Verbindliche Annahme, geordnete Veröffentlichung und einmaliger Start gespeicherter Inbox-Arbeit. */
import type { ChatHub } from "./chat";
import { toApiMessage } from "./chat";
import { inboxFailure, type InboxInput, type InboxPort } from "./inbox-types";
import { InboxStore, inboxMessage, type InboxEntry } from "./inbox-store";
import type { InboxStoragePort } from "./inbox-storage";
import { isConversationId, type ConversationStore } from "./store";
import type { UploadStore } from "./uploads";
import type { InboxRouteDeps } from "./inbox";

export interface InboxServiceDeps {
  journal: InboxStore;
  storage: InboxStoragePort;
  store: ConversationStore;
  uploads?: UploadStore;
  target: InboxRouteDeps["target"];
  hubFor(id: string): ChatHub;
  now?: () => number;
  log(message: string): void;
}
const INTERRUPTED =
  "Die automatische Bearbeitung wurde durch Beenden oder Neustart unterbrochen. Nachricht und Dateien bleiben erhalten. Bitte die Bearbeitung erneut beauftragen.";
const MIRROR_FAILED =
  "Die Zustellung dieser Ablage nach Telegram ist fehlgeschlagen oder unklar. Sie wurde nicht automatisch wiederholt; Nachricht und Dateien bleiben hier erhalten.";

export class InboxService implements InboxPort {
  readonly journal: InboxStore;
  private stopped = false;
  private readonly removed = new Set<string>();
  private readonly suspended = new Map<string, number>();
  private readonly transfers = new Set<Promise<void>>();
  private timer?: ReturnType<typeof setInterval>;
  private readonly now: () => number;
  constructor(private readonly deps: InboxServiceDeps) {
    this.journal = deps.journal;
    this.now = deps.now ?? Date.now;
  }
  closing = () => this.stopped || this.deps.storage.closing() || this.deps.hubFor("dm").isClosing;
  available = (id: string) => this.deps.hubFor(id).available;

  async start(): Promise<void> {
    await this.journal.recoverUploads(this.deps.uploads);
    for (const entry of this.journal.entries()) {
      const target = await this.deps.target(entry.conversation.id);
      if (!target || target.closed) {
        this.journal.removeConversation(entry.conversation.id);
        continue;
      }
      if (entry.fileOnly) {
        await this.publish(entry);
        // Ein vor dem Absturz begonnenes Senden darf nicht blind erneut ausgeführt werden.
        if (entry.mirror === "sending") {
          entry.mirror = "failed";
          this.journal.update(entry);
          await this.notice(entry, "mirror", MIRROR_FAILED);
        }
        if (entry.state !== "done") this.enqueue(entry);
      } else {
        if (entry.state === "pending" || entry.state === "running") await this.interrupt(entry);
        await this.project(entry);
      }
    }
    this.timer = setInterval(() => this.retryTransfers(), 30_000);
    this.timer.unref?.();
    this.retryTransfers();
  }

  async accept(input: InboxInput) {
    if (this.closing()) return inboxFailure(503, "Inbox wird gerade beendet. Bitte später erneut versuchen.");
    const target = await this.deps.target(input.conversation.id);
    if (!target || this.removed.has(input.conversation.id)) return inboxFailure(404, "Gespräch nicht gefunden");
    if (this.suspended.has(input.conversation.id))
      return inboxFailure(503, "Gespräch wird gerade verwaltet. Bitte später erneut versuchen.");
    if (target.closed) return { status: 409, body: { error: "Dieses Topic ist geschlossen.", closed: true } };
    if (this.closing()) return inboxFailure(503, "Inbox wird gerade beendet. Bitte später erneut versuchen.");
    const hub = this.deps.hubFor(input.conversation.id);
    // Bis zur synchronen SQLite-Transaktion kein await: eindeutige Folge und queued am Annahmepunkt.
    const queued =
      hub.isRunning(input.conversation.id) ||
      hub.hasInbox(input.conversation.id) ||
      this.deps.storage.busy(input.conversation.id);
    const accepted = this.journal.accept(input, queued);
    if (!accepted) return inboxFailure(503, "Inbox-Warteschlange ist voll. Bitte später erneut versuchen.");
    const { entry, result } = accepted;
    try {
      let projection = Promise.resolve();
      // SSE sofort, auch im Web-UUID-Gespräch. fileOnly bei Belegung bleibt bis zu seinem FIFO-Platz unsichtbar.
      if (entry.publishedAt) {
        hub.publishMessage(entry.conversation.id, toApiMessage(inboxMessage(entry)));
        projection = this.project(entry);
      }
      // Vor dem ersten await einreihen: eine gleichzeitige Ablage darf die langsamere Dateiprojektion nicht überholen.
      this.enqueue(entry);
      await projection;
    } catch {
      // Ein verbindlicher Erfolg wird nie zu einer wiederholbaren 5xx-Antwort.
      try {
        await this.interrupt(entry);
      } catch {
        this.deps.log("Inbox-Nacharbeit wartet auf Wiederanlauf");
      }
    }
    return result;
  }

  private enqueue(entry: InboxEntry): void {
    const hub = this.deps.hubFor(entry.conversation.id);
    hub.enqueueInbox(
      entry.conversation.id,
      () => this.execute(entry.id),
      () => this.interrupt(entry),
    );
  }
  private async execute(id: string): Promise<void> {
    let entry = this.journal.get(id);
    if (!entry) return;
    const hub = this.deps.hubFor(entry.conversation.id);
    let reservation: ReturnType<InboxStoragePort["reserve"]> = null;
    // Die gemeinsame Sperre umfasst auch Telegram-Nacharbeit und offene Rückfragen.
    while (!reservation) {
      if (this.closing()) {
        await this.interrupt(entry);
        return;
      }
      if (!this.journal.get(id)) return;
      if (this.suspended.has(entry.conversation.id)) {
        await new Promise((resolve) => setTimeout(resolve, 20));
        continue;
      }
      const target = await this.deps.target(entry.conversation.id);
      if (!target || target.closed) {
        this.journal.removeConversation(entry.conversation.id);
        return;
      }
      await hub.whenIdle(entry.conversation.id);
      if (this.suspended.has(entry.conversation.id) || this.removed.has(entry.conversation.id)) continue;
      if (!hub.isRunning(entry.conversation.id))
        reservation = this.deps.storage.reserve(entry.conversation.id, entry.conversation.agent);
      if (!reservation) await new Promise((resolve) => setTimeout(resolve, 20));
    }
    try {
      entry = this.journal.get(id);
      if (!entry) return;
      if (this.closing()) {
        await this.interrupt(entry);
        return;
      }
      if (entry.fileOnly) {
        const current = entry;
        const published = await hub.exclusive(entry.conversation.id, async () => {
          const entry = current;
          await this.publish(entry);
          if (entry.mirror === "none") {
            entry.mirror = "sending";
            this.journal.update(entry);
            try {
              await this.deps.storage.mirror(entry);
              entry.mirror = "sent";
            } catch {
              entry.mirror = "failed";
              if (!this.journal.isClosed) await this.notice(entry, "mirror", MIRROR_FAILED);
            }
            if (this.journal.isClosed) return;
            this.journal.update(entry);
          }
          entry.state = "done";
          this.journal.update(entry);
          void this.transfer(entry).catch(() => {});
        });
        if (published.status !== "done") throw new Error("Inbox-Veröffentlichung belegt");
      } else {
        entry.state = "running";
        this.journal.update(entry);
        const current = entry;
        const done = hub.runStored(entry.conversation, inboxMessage(entry), entry.source, {
          reservation: reservation.value,
          accepted: {
            update: async (content, metadata) => {
              if (this.stopped || !this.journal.get(id)) return;
              current.content = content;
              current.metadata = metadata;
              this.journal.update(current);
              // Erst am eigenen Turn-Platz nachtragen: spätere Wartende gelangen nicht in dessen Kontext.
              await this.transfer(current);
            },
          },
          failed: (text) => (this.stopped ? Promise.resolve() : this.notice(current, "failed", text).then(() => {})),
        });
        if (!done) {
          entry.state = "pending";
          this.journal.update(entry);
          throw new Error("Inbox-Turn nicht gestartet");
        }
        await done;
        if (!this.stopped && this.journal.get(id)) {
          entry.state = "done";
          this.journal.update(entry);
          void this.transfer(entry).catch(() => {});
        }
      }
    } catch {
      if (!this.journal.isClosed && entry && this.journal.get(id)) await this.interrupt(entry);
    } finally {
      reservation.release();
    }
  }

  private async project(entry: InboxEntry): Promise<void> {
    if (!entry.publishedAt || !isConversationId(entry.conversation.id) || !this.journal.get(entry.id)) return;
    const message = inboxMessage(entry);
    await this.deps.store.appendMessage(entry.conversation.id, { ...message, at: message.createdAt });
  }
  private async publish(entry: InboxEntry): Promise<void> {
    if (this.journal.isClosed || !this.journal.get(entry.id)) return;
    const first = !entry.publishedAt;
    if (first) {
      const previous = this.journal.messages(entry.conversation.id);
      if (isConversationId(entry.conversation.id))
        previous.push(...(await this.deps.store.getMessages(entry.conversation.id)));
      const latest = Math.max(0, ...previous.map((m) => Date.parse(m.createdAt)));
      entry.publishedAt = new Date(Math.max(this.now() + 1, latest + 1)).toISOString();
      this.journal.update(entry);
    }
    await this.project(entry);
    if (first && this.journal.get(entry.id))
      this.deps.hubFor(entry.conversation.id).publishMessage(entry.conversation.id, toApiMessage(inboxMessage(entry)));
  }
  private async notice(entry: InboxEntry, kind: "interrupted" | "mirror" | "failed", text: string): Promise<void> {
    if (this.journal.isClosed || !this.journal.get(entry.id)) return;
    const notice = this.journal.notice(entry, kind, text);
    if (isConversationId(entry.conversation.id))
      await this.deps.store.appendMessage(entry.conversation.id, { ...notice, at: notice.createdAt });
    this.deps.hubFor(entry.conversation.id).publishMessage(entry.conversation.id, toApiMessage(notice));
  }
  private async interrupt(entry: InboxEntry): Promise<void> {
    if (this.journal.isClosed || !this.journal.get(entry.id) || entry.state === "done") return;
    if (entry.fileOnly) return; // Wiederanlauf veröffentlicht ohne Turn.
    entry.state = "interrupted";
    this.journal.update(entry);
    await this.notice(entry, "interrupted", INTERRUPTED);
  }
  private transfer(entry: InboxEntry): Promise<void> {
    if (
      this.stopped ||
      this.suspended.has(entry.conversation.id) ||
      this.removed.has(entry.conversation.id) ||
      entry.transferred ||
      !entry.publishedAt ||
      (!entry.fileOnly && (entry.state === "pending" || (entry.state === "running" && entry.content === undefined)))
    )
      return Promise.resolve();
    const work = this.deps.storage
      .transfer(entry)
      .then((ok) => {
        const current = this.journal.get(entry.id);
        if (ok && current) {
          current.transferred = true;
          this.journal.update(current);
        }
      })
      .catch(() => {});
    this.transfers.add(work);
    void work.finally(() => this.transfers.delete(work)).catch(() => {});
    return work;
  }
  private retryTransfers(): void {
    for (const entry of this.journal.entries()) void this.transfer(entry).catch(() => {});
  }

  async suspendConversation(id: string): Promise<() => void> {
    this.suspended.set(id, (this.suspended.get(id) ?? 0) + 1);
    await Promise.allSettled([...this.transfers]);
    return () => {
      const count = (this.suspended.get(id) ?? 1) - 1;
      if (count) this.suspended.set(id, count);
      else this.suspended.delete(id);
    };
  }
  async removeConversation(id: string): Promise<void> {
    this.removed.add(id);
    // Laufende Übertragungen vor dem späteren Löschen im Ziel-Speicher abschließen lassen.
    await Promise.allSettled([...this.transfers]);
    this.journal.removeConversation(id);
  }
  reopenConversation(id: string): void {
    this.removed.delete(id);
  }
  async stop(): Promise<void> {
    this.stopped = true;
    clearInterval(this.timer);
    for (const entry of this.journal.entries())
      if (entry.state === "pending" || entry.state === "running") await this.interrupt(entry);
  }
  async close(): Promise<void> {
    await Promise.allSettled([...this.transfers]);
    this.journal.close();
  }
}
