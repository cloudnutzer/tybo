/** Gemeinsame Grenzen und Zeilen-Auswahl für Nachrichtensuchen (Issue #576). */
import { mentions, searchTerms } from "./knowledge-terms.ts";
import { containsPattern } from "./like-pattern.ts";
export const MESSAGE_SEARCH_COLUMNS = "id, chat_id, role, content, created_at, metadata";
/** Die Vektor-RPC liefert höchstens 200 Nachrichten. */
export const MAX_MESSAGE_CANDIDATES = 200;

export interface MessageSearchOptions {
  /** Nur für den Prompt: eigene Chats, einschließlich des aktuellen Chats. */
  chatIds?: string[];
  /** Schon im Kontext enthaltene Nachrichten; Zeilen-IDs, keine Telegram-IDs. */
  excludeIds?: string[];
  /** Im Prompt bei mehreren Suchwörtern mindestens zwei verlangen. */
  minTerms?: 1 | 2;
}

/** Begrenzter POST-Rumpf, auch für rund 200 Web-Gespräche; nie ohne Einzelchat. */
export const MAX_SEARCH_CHATS = 500;
export function validSearchChatIds(raw: unknown, chatId: unknown): string[] | undefined {
  if (typeof chatId !== "string" || !Array.isArray(raw) || !raw.length || raw.length > MAX_SEARCH_CHATS
    || !raw.every(id => typeof id === "string" && id.trim().length > 0 && id.length <= 200)
    || !raw.includes(chatId)) return undefined;
  return [...new Set(raw as string[])];
}

/** Listen-Stichwortsuche ausschließlich per RPC-Body, ohne PostgREST-URL-Filter. */
export function messageTextArgs(chatIds: string[], query: string, limit: number, options: MessageSearchOptions): Record<string, unknown> {
  return { p_chat_ids: chatIds, p_terms: searchTerms(query), p_pattern: containsPattern(query),
    p_min_terms: options.minTerms ?? 1, p_exclude_ids: options.excludeIds ?? [], p_limit: limit };
}

/** Reserve für ausgeschlossene Zeilen, auch bei einer älteren Edge Function. */
export function messageCandidateLimit(limit: number, excludeIds: readonly string[] = []): number {
  return Math.min(MAX_MESSAGE_CANDIDATES, Math.max(1, Math.trunc(limit) || 10) + new Set(excludeIds.map(String)).size);
}

/** PostgREST liefert bigint teils als Zahl; deshalb immer als Text vergleichen. */
export function withoutMessageIds<T extends { id?: unknown }>(rows: T[], excludeIds: readonly string[] = []): T[] {
  const excluded = new Set(excludeIds.map(String));
  return rows.filter(row => row.id == null || !excluded.has(String(row.id)));
}

/** Nur Gesprächsbeiträge dürfen das Kandidatenlimit belegen. */
const NOT_DISPLAY_ONLY = "metadata->>display_only.is.null,metadata->>display_only.neq.true";
const NOT_JOB_REPORT = "metadata->>job_report.is.null";

/** Struktureller Teil des supabase-js-Builders; funktioniert auch in Deno. */
interface TextQuery<T> {
  or(filters: string): T;
  ilike(column: string, pattern: string): T;
  not(column: string, operator: string, value: string): T;
  order(column: string, options: { ascending: boolean }): T;
  limit(count: number): T;
}

/** Eine Abfrage über alle Wörter; Sonderzeichen können nur im maskierten Kurztext vorkommen. */
export function messageTextQuery<T extends TextQuery<T>>(ofChat: T, query: string, limit: number, options: MessageSearchOptions = {}): T {
  const terms = searchTerms(query);
  const matches = terms.map(term => `content.ilike.*${term}*`);
  // Bei mehreren Wörtern im Prompt: schon vor dem Limit mindestens zwei.
  const pairs = options.minTerms === 2 && terms.length > 1
    ? matches.flatMap((first, i) => matches.slice(i + 1).map(second => `and(${first},${second})`)) : matches;
  let matching = pairs.length ? ofChat.or(pairs.join(",")) : ofChat.ilike("content", containsPattern(query));
  matching = matching.or(NOT_DISPLAY_ONLY).or(NOT_JOB_REPORT);
  // Nur geprüfte bigint-IDs dürfen in den PostgREST-Filter. Der JS-Filter bleibt zusätzlich.
  const ids = [...new Set(options.excludeIds ?? [])].filter(id => /^\d{1,20}$/.test(id));
  if (ids.length) matching = matching.not("id", "in", `(${ids.join(",")})`);
  // Mehr Kandidaten für die Sortierung nach gemeinsamen Wörtern, ohne Embedding-Spalte.
  const candidates = terms.length > 1 ? Math.max(50, limit * 8) : limit;
  return matching.order("created_at", { ascending: false }).limit(messageCandidateLimit(candidates, options.excludeIds));
}

interface TextHit {
  id?: unknown;
  content?: string;
  created_at?: string;
  similarity?: number;
}

/** Texttreffer: meiste verschiedene Wörter, dann neueste zuerst; jede Zeile einmal. */
export function rankMessageTextHits<T extends TextHit>(rows: T[], query: string, limit: number, options: MessageSearchOptions = {}): T[] {
  const terms = searchTerms(query);
  const needed = Math.min(options.minTerms ?? 1, terms.length);
  const seen = new Set<string>();
  return withoutMessageIds(rows, options.excludeIds)
    .filter(row => {
      if (row.id == null) return true;
      const id = String(row.id);
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    })
    .map(row => ({ row, score: terms.filter(term => mentions(row, term)).length }))
    .filter(hit => hit.score >= needed)
    .sort((a, b) => b.score - a.score || (Date.parse(b.row.created_at ?? "") || 0) - (Date.parse(a.row.created_at ?? "") || 0))
    .slice(0, limit)
    .map(hit => hit.row);
}

/** Eine alte Function kann ungefilterte Texttreffer liefern; Bedeutungstreffer behalten ihre Reihenfolge. */
export function selectMessageHits<T extends TextHit>(rows: T[], query: string, limit: number, options: MessageSearchOptions = {}): T[] {
  return rows.some(row => typeof row.similarity === "number")
    ? withoutMessageIds(rows, options.excludeIds).slice(0, limit)
    : rankMessageTextHits(rows, query, limit, options);
}
