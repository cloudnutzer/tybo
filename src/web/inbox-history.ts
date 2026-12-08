/** Verlaufscursor: Zeitpunkt, bei Gleichstand API-ID. Alte reine Zeitcursor bleiben gültig. */
import { toApiMessage, type ApiMessage } from "./chat";
import { normalizeIsoTimestamp, TELEGRAM_HISTORY_LIMIT, type TelegramHistory, type TelegramSource } from "./telegram";
import type { InboxStore } from "./inbox-store";

export function historyCursor(message: { createdAt: string; id: string }): string {
  return `${message.createdAt}|${message.id}`;
}
export function splitHistoryCursor(value: string): { at: string; id?: string } | null {
  const [at, id, ...extra] = value.split("|");
  const normalized = normalizeIsoTimestamp(at);
  if (!normalized || extra.length || (id !== undefined && !/^[A-Za-z0-9_-]{1,100}$/.test(id))) return null;
  return { at: normalized, ...(id ? { id } : {}) };
}
export function compareHistory(a: { createdAt: string; id: string }, b: { createdAt: string; id: string }): number {
  const at = a.createdAt.replace(/\.(\d+)Z$/, (_, f: string) => `.${f.padEnd(6, "0")}Z`);
  const bt = b.createdAt.replace(/\.(\d+)Z$/, (_, f: string) => `.${f.padEnd(6, "0")}Z`);
  return at < bt ? -1 : at > bt ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}
export function historyBefore(message: { createdAt: string; id: string }, cursor?: string): boolean {
  if (!cursor) return true;
  const parsed = splitHistoryCursor(cursor);
  if (!parsed) return false;
  return compareHistory(message, { createdAt: parsed.at, id: parsed.id ?? "" }) < 0;
}

/** Lokale Sicherung geht bei gleicher ID vor; spätere Übertragung ändert keine Seitengrenze. */
export function withInboxHistory(source: TelegramSource, inbox: Pick<InboxStore, "messages">): TelegramSource {
  return {
    ...source,
    async history(id, before): Promise<TelegramHistory | null> {
      if (!(await source.getConversation(id, { activity: false }))) return null;
      const local = inbox
        .messages(id)
        .filter((m) => historyBefore(m, before))
        .map(toApiMessage);
      const remote: ApiMessage[] = [];
      let cursor = before;
      let more = false;
      // Bei vielen lokalen Dubletten so lange nachladen, bis eine volle gemeinsame Seite möglich ist.
      do {
        let page: TelegramHistory | null;
        try {
          page = await source.history(id, cursor);
        } catch (error) {
          if (!local.length) throw error;
          // Ein ausgefallener entfernter Speicher darf die lokale Sicherung nicht verdecken.
          page = { messages: [], hasMore: false };
        }
        if (!page) return null;
        remote.push(...page.messages);
        more = page.hasMore;
        const merged = new Map([...remote, ...local].map((m) => [m.id, m]));
        if (merged.size > TELEGRAM_HISTORY_LIMIT || !more || !page.messages.length) break;
        const next = historyCursor(page.messages[0]);
        if (next === cursor) break;
        cursor = next;
      } while (more);
      const sorted = [...new Map([...remote, ...local].map((m) => [m.id, m])).values()]
        .filter((m) => historyBefore(m, before))
        .sort(compareHistory);
      return {
        messages: sorted.slice(-TELEGRAM_HISTORY_LIMIT),
        hasMore: more || sorted.length > TELEGRAM_HISTORY_LIMIT,
      };
    },
  };
}
