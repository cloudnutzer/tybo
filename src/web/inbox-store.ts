/** Dauerhafte Inbox und getrennte 24-h-Merkliste, ohne Dateibytes oder Zugangstokens. */
import { Database } from "bun:sqlite";
import { chmodSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { toApiAttachment } from "./attachments";
import type { StoredMessage } from "./store";
import {
  cacheInboxResult,
  inboxFailure,
  type InboxInput,
  type InboxJournalPort,
  type InboxReservation,
  type InboxResult,
} from "./inbox-types";
import type { UploadStore } from "./uploads";

export const INBOX_TTL_MS = 24 * 60 * 60 * 1000;
export const INBOX_CACHE_LIMIT = 10_000;
export const INBOX_OPEN_LIMIT = 100;
export const INBOX_CONVERSATION_LIMIT = 20;
export type InboxState = "pending" | "running" | "done" | "interrupted";
export interface InboxEntry extends InboxInput {
  id: string;
  sequence: number;
  receivedAt: string;
  publishedAt: string | null;
  state: InboxState;
  mirror: "none" | "sending" | "sent" | "failed";
  transferred: boolean;
  content?: string;
  metadata?: Record<string, unknown>;
}
interface EntryRow {
  sequence: number;
  data: string;
}
interface RequestRow {
  id: string;
  status: number | null;
  body: string | null;
}
interface UploadRow {
  request_id: string;
  conversation_id: string;
  upload_id: string;
}

export function inboxMessage(entry: InboxEntry): StoredMessage {
  return {
    id: entry.id,
    role: "user",
    text: entry.text,
    createdAt: entry.publishedAt ?? entry.receivedAt,
    ...(entry.attachments.length
      ? { attachments: entry.attachments.map((a) => toApiAttachment(entry.conversation.id, a)) }
      : {}),
  };
}

export class InboxStore implements InboxJournalPort {
  private readonly db: Database;
  private readonly now: () => number;
  private readonly cacheLimit: number;
  private readonly waiting = new Map<string, { promise: Promise<InboxResult>; resolve(r: InboxResult): void }>();
  private closed = false;
  get isClosed(): boolean {
    return this.closed;
  }

  constructor(
    readonly file: string,
    options: { now?: () => number; cacheLimit?: number } = {},
  ) {
    this.now = options.now ?? Date.now;
    this.cacheLimit = options.cacheLimit ?? INBOX_CACHE_LIMIT;
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    // SQLite legt WAL/SHM während dieses synchronen Blocks an: ab dem ersten Byte privat.
    const oldMask = process.umask(0o077);
    try {
      this.db = new Database(file, { create: true, strict: true });
      this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000;
        CREATE TABLE IF NOT EXISTS requests (
          id TEXT PRIMARY KEY, session TEXT NOT NULL, key TEXT NOT NULL,
          status INTEGER, body TEXT, completed INTEGER, UNIQUE(session,key));
        CREATE TABLE IF NOT EXISTS uploads (request_id TEXT NOT NULL, conversation_id TEXT NOT NULL, upload_id TEXT PRIMARY KEY);
        CREATE TABLE IF NOT EXISTS entries (sequence INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL, conversation_id TEXT NOT NULL, data TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS entries_conversation ON entries(conversation_id,sequence);
        CREATE TABLE IF NOT EXISTS notices (id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, message_id TEXT NOT NULL, data TEXT NOT NULL);`);
      this.db.exec(
        "CREATE TABLE IF NOT EXISTS outputs (id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, data TEXT NOT NULL)",
      );
      for (const suffix of ["", "-wal", "-shm"]) {
        try {
          chmodSync(file + suffix, 0o600);
        } catch (e: any) {
          if (e?.code !== "ENOENT") throw e;
        }
      }
    } finally {
      process.umask(oldMask);
    }
  }

  reserve(session: string, key: string): InboxReservation {
    return this.db.transaction((): InboxReservation => {
      this.db
        .query("DELETE FROM requests WHERE completed IS NOT NULL AND completed <= ?")
        .run(this.now() - INBOX_TTL_MS);
      const old = this.db
        .query<RequestRow, [string, string]>("SELECT id,status,body FROM requests WHERE session=? AND key=?")
        .get(session, key);
      if (old) {
        if (old.status !== null)
          return { kind: "existing", result: Promise.resolve({ status: old.status, body: JSON.parse(old.body!) }) };
        const waiter = this.waiting.get(old.id);
        if (!waiter) return { kind: "full" }; // Vor Wiederanlauf-Bereinigung keine verwaiste Reservierung übernehmen.
        return { kind: "existing", result: waiter.promise };
      }
      const count = this.db.query<{ n: number }, []>("SELECT count(*) AS n FROM requests").get()!.n;
      if (count >= this.cacheLimit) return { kind: "full" };
      const id = crypto.randomUUID();
      this.db.query("INSERT INTO requests(id,session,key) VALUES(?,?,?)").run(id, session, key);
      let resolve!: (r: InboxResult) => void;
      const promise = new Promise<InboxResult>((r) => {
        resolve = r;
      });
      this.waiting.set(id, { promise, resolve });
      return { kind: "new", id };
    })();
  }

  finish(id: string, result: InboxResult): void {
    this.db.transaction(() => {
      if (cacheInboxResult(result.status))
        this.db
          .query("UPDATE requests SET status=?,body=?,completed=COALESCE(completed,?) WHERE id=? AND status IS NULL")
          .run(result.status, JSON.stringify(result.body), this.now(), id);
      else this.db.query("DELETE FROM requests WHERE id=? AND status IS NULL").run(id);
    })();
    this.waiting.get(id)?.resolve(result);
    this.waiting.delete(id);
  }

  stageUpload(id: string, conversationId: string, uploadId: string): void {
    this.db
      .query("INSERT INTO uploads(request_id,conversation_id,upload_id) VALUES(?,?,?)")
      .run(id, conversationId, uploadId);
  }
  clearUploads(id: string): void {
    this.db.query("DELETE FROM uploads WHERE request_id=?").run(id);
  }

  /** Folge und Erfolgsantwort werden in derselben Transaktion verbindlich. */
  accept(input: InboxInput, queued: boolean): { entry: InboxEntry; result: InboxResult } | null {
    return this.db.transaction(() => {
      const open = this.entries().filter((e) => e.state === "pending" || e.state === "running");
      if (
        open.length >= INBOX_OPEN_LIMIT ||
        open.filter((e) => e.conversation.id === input.conversation.id).length >= INBOX_CONVERSATION_LIMIT
      )
        return null;
      const entry: InboxEntry = {
        ...input,
        id: `web-${crypto.randomUUID()}`,
        sequence: 0,
        receivedAt: new Date(this.now()).toISOString(),
        publishedAt: input.fileOnly && queued ? null : new Date(this.now()).toISOString(),
        state: "pending",
        mirror: "none",
        transferred: false,
      };
      const inserted = this.db
        .query("INSERT INTO entries(id,conversation_id,data) VALUES(?,?,?)")
        .run(entry.id, entry.conversation.id, JSON.stringify(entry));
      entry.sequence = Number(inserted.lastInsertRowid);
      this.update(entry);
      const result: InboxResult = {
        status: 202,
        body: { conversationId: entry.conversation.id, messageId: entry.id, queued },
      };
      this.db
        .query("UPDATE requests SET status=202,body=?,completed=? WHERE id=? AND status IS NULL")
        .run(JSON.stringify(result.body), this.now(), input.requestId);
      this.clearUploads(input.requestId);
      return { entry, result };
    })();
  }

  entries(conversationId?: string): InboxEntry[] {
    const rows =
      conversationId === undefined
        ? this.db.query<EntryRow, []>("SELECT sequence,data FROM entries ORDER BY sequence").all()
        : this.db
            .query<EntryRow, [string]>("SELECT sequence,data FROM entries WHERE conversation_id=? ORDER BY sequence")
            .all(conversationId);
    return rows.map((r) => ({ ...JSON.parse(r.data), sequence: r.sequence }));
  }
  get(id: string): InboxEntry | null {
    const row = this.db.query<EntryRow, [string]>("SELECT sequence,data FROM entries WHERE id=?").get(id);
    return row ? { ...JSON.parse(row.data), sequence: row.sequence } : null;
  }
  update(entry: InboxEntry): void {
    this.db.query("UPDATE entries SET data=? WHERE id=?").run(JSON.stringify(entry), entry.id);
  }
  notice(entry: InboxEntry, kind: "interrupted" | "mirror" | "failed", text: string): StoredMessage {
    const id = `inbox-${kind}-${entry.id.slice(4)}`;
    const message: StoredMessage = {
      id,
      role: "assistant",
      kind: "notice",
      source: "inbox",
      text: `${text}\n\nNachricht: ${entry.id}`,
      createdAt: new Date(Math.max(this.now(), Date.parse(entry.publishedAt ?? entry.receivedAt) + 1)).toISOString(),
    };
    this.db
      .query("INSERT OR IGNORE INTO notices(id,conversation_id,message_id,data) VALUES(?,?,?,?)")
      .run(id, entry.conversation.id, entry.id, JSON.stringify(message));
    return JSON.parse(this.db.query<{ data: string }, [string]>("SELECT data FROM notices WHERE id=?").get(id)!.data);
  }
  messages(conversationId: string): StoredMessage[] {
    const outputs = this.db
      .query<{ data: string }, [string]>("SELECT data FROM outputs WHERE conversation_id=?")
      .all(conversationId)
      .map((r) => JSON.parse(r.data) as StoredMessage);
    return [
      ...this.entries(conversationId)
        .filter((e) => e.publishedAt)
        .map(inboxMessage),
      ...this.notices(conversationId),
      ...outputs,
    ];
  }
  /** Antwort auf Inbox-Arbeit oder vor einer wartenden Ablage: auch ohne Supabase lesbar. */
  recordOutput(conversationId: string, message: StoredMessage): void {
    this.db
      .query("INSERT OR IGNORE INTO outputs(id,conversation_id,data) VALUES(?,?,?)")
      .run(message.id, conversationId, JSON.stringify(message));
  }
  notices(conversationId: string): StoredMessage[] {
    return this.db
      .query<{ data: string }, [string]>("SELECT data FROM notices WHERE conversation_id=?")
      .all(conversationId)
      .map((r) => JSON.parse(r.data));
  }
  removeConversation(id: string): void {
    this.db.transaction(() => {
      this.db.query("DELETE FROM entries WHERE conversation_id=?").run(id);
      this.db.query("DELETE FROM notices WHERE conversation_id=?").run(id);
      this.db.query("DELETE FROM outputs WHERE conversation_id=?").run(id);
    })();
  }

  /** Vor Öffnen des Eingangs: ausschließlich vorläufige Uploads dieser Inbox entfernen. */
  async recoverUploads(uploads?: Pick<UploadStore, "removeIds">): Promise<void> {
    const rows = this.db.query<UploadRow, []>("SELECT * FROM uploads").all();
    if (rows.length && !uploads) throw new Error("Inbox-Upload-Ablage fehlt beim Wiederanlauf");
    for (const row of rows) {
      await uploads!.removeIds(row.conversation_id, [row.upload_id]);
      this.db.query("DELETE FROM uploads WHERE upload_id=?").run(row.upload_id);
    }
    this.db.query("DELETE FROM requests WHERE status IS NULL").run();
  }
  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const waiter of this.waiting.values()) waiter.resolve(inboxFailure(503, "Inbox wird beendet."));
    this.waiting.clear();
    this.db.close();
  }
}
