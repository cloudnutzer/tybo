/**
 * Supabase-Adapter für Nachrichten (Issue #309): speichern über die Edge
 * Function store-telegram-message (erzeugt das Embedding) mit direktem
 * Insert als Rückfall, Meldungen direkt speichern, die letzten Nachrichten
 * einer Sitzung, die Rohzeilen für /board und den Zeitpunkt der jüngsten
 * Nutzernachricht (#364) lesen.
 *
 * Tabellen- und Spaltennamen, der Function-Name und die Felder des Bodys
 * sind Schnittstelle zur Datenbank und zur Edge Function und bleiben so.
 * Suche, Verlauf und Meldungs-Seiten stehen in message-reads.ts (#310).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { acceptedCreatedAt } from "../../../../supabase/functions/_shared/created-at";
import { supabaseHeaders } from "../../supabase-keys";
import { markSupabaseAvailable, markSupabaseUnavailable, setSupabaseOutageSource, supabaseFetch, supabaseUnavailable, withSupabaseDeadline, withSupabaseRecovery } from "../../supabase-request";
import { getMessageQueue, type MessageWriteResult } from "../message-queue";
import { isDisplayOnly, isJobReport, saveAndAnnounce, sessionKeyFor, topicOf, withoutDisplayOnly, withoutJobReports } from "../message-rules";
import type { MessageStore } from "../ports";
import type { BoardRow, Message } from "../types";
import { deleteMessageSession, requireClient } from "./deletion";
import { noteEdgeResult, reportEdgeFallback } from "./edge-warning";

/**
 * PostgREST-Filter für alle, die Gesprächskontext lesen: alles außer
 * metadata.display_only = true; fehlendes Feld (NULL) und false bleiben.
 * Er steht vor order und limit, damit Meldungen keine echten Beiträge aus
 * dem Limit drängen.
 */
export const NOT_DISPLAY_ONLY_FILTER = "metadata->>display_only.is.null,metadata->>display_only.neq.true";
export const NOT_JOB_REPORT_FILTER = "metadata->>job_report.is.null";

const TABLE = "messages";
const EDGE_FUNCTION = "store-telegram-message";
const BOARD_COLUMNS = "role, content, metadata, created_at";
/**
 * Spalten einer Nachricht als Message (Issue #738). Nie "*": Die Zeile trägt
 * auch embedding, rund 19 KB je Nachricht, die kein Leser braucht.
 */
export const MESSAGE_COLUMNS = "id, chat_id, role, content, metadata, created_at";
/** Mehr Zeilen bekommt /board nicht, über alle Chats zusammen */
const BOARD_ROW_LIMIT = 100;

/** Was der direkte Insert braucht; Tests geben eine Attrappe mit from().insert() */
export type InsertClient = Pick<SupabaseClient, "from">;

/** Liefert den Client oder null, wenn Supabase nicht eingerichtet ist */
export type ClientSource = () => SupabaseClient | null;

/**
 * Zeile, wie sie in messages landet und wie die Edge Function sie als Body
 * bekommt: topic_id und session_key aus metadata.topicId, created_at nur,
 * wenn der Aufrufer einen gültigen, nicht zukünftigen Zeitpunkt mitgibt
 * (Issue #69, sonst Default der Datenbank). Kein Embedding.
 */
export function rowFor(message: Message): Record<string, unknown> {
  const { chat_id, role, content } = message;
  const topic = topicOf(message.metadata);
  const row: Record<string, unknown> = {
    chat_id,
    role,
    content,
    metadata: message.metadata ?? {},
    topic_id: topic,
    session_key: sessionKeyFor(chat_id, topic),
  };
  const createdAt = acceptedCreatedAt(message.created_at);
  if (createdAt) row.created_at = createdAt;
  return row;
}

/**
 * Direkter Insert ohne Edge Function, also ohne Embedding. Für Meldungen
 * (nie in der semantischen Suche) und als Rückfall. true nur ohne Fehler;
 * dauerhafte Ablehnungen ergeben rejected, nachtragbare Fehler false.
 */
export async function insertRow(message: Message, client: InsertClient): Promise<MessageWriteResult> {
  const result = await attempt(() => client.from(TABLE).insert(rowFor(message)));
  if (result?.error?.code === "23505") {
    const exists = await messageExists(message, client);
    if (exists !== false) return exists === true;
  }
  // Nur der bestätigte Direkt-Insert entscheidet über Verwerfen; Edge-Fehler
  // können bloß eine fehlende Function sein. 408/429 bleiben nachtragbar.
  if (result?.error && result.status >= 400 && result.status < 500 && ![408, 429].includes(result.status)) return "rejected";
  return result !== null && !result.error;
}

/** null heißt unklar: dann niemals blind erneut schreiben. Gilt auch vor einer Migration. */
export async function messageExists(message: Message, client: InsertClient): Promise<boolean | null> {
  const id = message.metadata?.msgId;
  if (id === undefined || id === null || id === "") return false;
  const answer = await attempt(() => client.from(TABLE).select("id").eq("chat_id", message.chat_id)
    .eq("metadata->>msgId", String(id)).limit(1));
  return answer && !answer.error && Array.isArray(answer.data) ? answer.data.length > 0 : null;
}

/** Führt eine Abfrage aus; wirft der Client (auch sofort beim Aufbau), kommt null */
function attempt<T>(run: () => PromiseLike<T>): Promise<T | null> {
  return Promise.resolve()
    .then(run)
    .catch(() => null);
}

/** Schlüssel für den Aufruf einer Edge Function: Service-Role, sonst Anon */
export function edgeKey(): string {
  return process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY || "";
}

/**
 * Ruft die Edge Function auf. Eine verlorene Antwort lässt offen, ob sie
 * gespeichert hat. Warnungen erst nach bestätigtem Speichern zustellen.
 */
async function storeViaEdge(row: Record<string, unknown>): Promise<{ stored: boolean; report(): void }> {
  let response: Response;
  try {
    response = await supabaseFetch(`${process.env.SUPABASE_URL}/functions/v1/${EDGE_FUNCTION}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...supabaseHeaders(edgeKey()) },
      body: JSON.stringify(row),
    });
  } catch (err) {
    return { stored: false, report: () => reportEdgeFallback(null, err) };
  }
  if (!response.ok) {
    return { stored: false, report: () => reportEdgeFallback(response.status) };
  }
  const body: unknown = await response.json().catch(() => null);
  // ok: false meldet einen gescheiterten Insert in der Function: Nachricht fehlt
  if (body !== null && typeof body === "object" && (body as { ok?: unknown }).ok === false) {
    return { stored: false, report: () => reportEdgeFallback(response.status, "Insert gescheitert") };
  }
  return { stored: true, report: () => noteEdgeResult(body) };
}

/**
 * Speichert eine Nachricht ohne msgId-Vergabe und ohne Ereignis (das macht
 * saveAndAnnounce): Meldungen direkt, alles andere erst über die Edge
 * Function. Rückfall nur nach bestätigter Abwesenheit derselben Kennung.
 */
export async function writeMessage(message: Message, client: InsertClient, recovery = false): Promise<MessageWriteResult> {
  if (!recovery && supabaseUnavailable()) return false;
  return withSupabaseRecovery(() => withSupabaseDeadline(async () => {
    const exists = await messageExists(message, client);
    if (exists !== false) return exists === true;
    if (isDisplayOnly(message.metadata) || isJobReport(message.metadata)) {
      const stored = await insertRow(message, client);
      if (stored !== false) markSupabaseAvailable();
      return stored;
    }
    const edge = await storeViaEdge(rowFor(message));
    if (edge.stored) { markSupabaseAvailable(); edge.report(); return true; }
    // Die Function könnte gespeichert haben, obwohl ihre Antwort verloren ging.
    const after = await messageExists(message, client);
    if (after === true) { markSupabaseAvailable(); return true; }
    const stored = after === false && await insertRow(message, client);
    if (stored === true) { markSupabaseAvailable(); edge.report(); }
    else if (stored === "rejected") markSupabaseAvailable();
    else markSupabaseUnavailable();
    return stored;
  }));
}

/**
 * Die letzten `limit` Nachrichten eines Chats ohne Meldungen, älteste
 * zuerst. topicId: Zahl nur dieses Topic, null nur ohne Topic (Direktchat
 * bzw. General), undefined der ganze Chat. Fehler ergeben eine leere Liste.
 */
export async function recentRows(
  client: SupabaseClient,
  chatId: string,
  limit: number,
  topicId?: number | null
): Promise<Message[]> {
  const result = await attempt(() => recentQuery(client, chatId, limit, topicId, MESSAGE_COLUMNS));
  // Der Typ-Parser von supabase-js liest die Spaltenliste nicht aus der Vereinigung in recentQuery
  const rows = result && !result.error ? (result.data as unknown as Message[] | null) : null;
  return rows ? withoutDisplayOnly(rows).reverse() : [];
}

/** Gleiche Auswahl für Verlauf und Resume; nur die gelesenen Spalten unterscheiden sich. */
function recentQuery(client: SupabaseClient, chatId: string, limit: number, topicId: number | null | undefined, columns: typeof MESSAGE_COLUMNS | "id") {
  let query = client.from(TABLE).select(columns).eq("chat_id", chatId).or(NOT_DISPLAY_ONLY_FILTER);
  // session_key ist indiziert und deckt Topic wie topic-losen Pool ab
  if (topicId !== undefined) query = query.eq("session_key", sessionKeyFor(chatId, topicId));
  return query.order("created_at", { ascending: false }).limit(limit);
}

/** Zeitpunkt `days` Kalendertage vor `now` (Ortszeit, gleiche Uhrzeit) */
function daysBefore(now: Date, days: number): Date {
  const since = new Date(now.getTime());
  since.setDate(now.getDate() - days);
  return since;
}

/**
 * Rohzeilen der letzten `days` Tage über alle Chats für /board, neueste
 * zuerst, ohne Meldungen. Ein Fehler der Datenbank ergibt eine leere Liste,
 * eine Ausnahme des Clients geht an den Aufrufer.
 */
export async function boardRowsSince(client: SupabaseClient, days: number, now: Date = new Date()): Promise<BoardRow[]> {
  const { data, error } = await client
    .from(TABLE)
    .select(BOARD_COLUMNS)
    .gte("created_at", daysBefore(now, days).toISOString())
    .or(NOT_DISPLAY_ONLY_FILTER)
    .or(NOT_JOB_REPORT_FILTER)
    .order("created_at", { ascending: false }).limit(BOARD_ROW_LIMIT);
  if (error || !Array.isArray(data)) return [];
  return withoutJobReports(withoutDisplayOnly(data as BoardRow[]));
}

/**
 * Wie boardRowsSince, aber jeder Fehler wirft (Datenbank, Ausnahme des
 * Clients, Antwort ohne Liste): für den Check-in (#364), der einen
 * gescheiterten Abruf nie für „keine Beiträge" halten darf.
 */
export async function strictBoardRowsSince(client: SupabaseClient, days: number, now: Date = new Date()): Promise<BoardRow[]> {
  let result: { data: unknown; error: unknown };
  try {
    result = await client
      .from(TABLE)
      .select(BOARD_COLUMNS)
      .gte("created_at", daysBefore(now, days).toISOString())
      .or(NOT_DISPLAY_ONLY_FILTER)
      .or(NOT_JOB_REPORT_FILTER)
      .order("created_at", { ascending: false }).limit(BOARD_ROW_LIMIT);
  } catch {
    throw new Error("Beiträge lesen fehlgeschlagen");
  }
  if (result.error || !Array.isArray(result.data)) throw new Error("Beiträge lesen fehlgeschlagen");
  return withoutJobReports(withoutDisplayOnly(result.data as BoardRow[]));
}

/**
 * created_at der jüngsten Nutzernachricht über alle Chats (Telegram und
 * Browser liegen in derselben Tabelle), ohne Meldungen, als Text der
 * Datenbank; null, wenn es keine gibt. Anders als boardRowsSince wirft jeder
 * Fehler (Datenbank, Ausnahme des Clients, Zeile ohne Zeit-Text): der
 * Check-in (#364) darf einen Abruffehler nie für „noch nie geschrieben" halten.
 */
export async function newestUserMessageAt(client: SupabaseClient): Promise<string | null> {
  let result: { data: unknown; error: unknown };
  try {
    result = await client
      .from(TABLE)
      .select("created_at")
      .eq("role", "user")
      .or(NOT_DISPLAY_ONLY_FILTER)
      .or(NOT_JOB_REPORT_FILTER)
      .order("created_at", { ascending: false })
      .limit(1);
  } catch {
    throw new Error("Letzte Nutzernachricht lesen fehlgeschlagen");
  }
  if (result.error || !Array.isArray(result.data)) throw new Error("Letzte Nutzernachricht lesen fehlgeschlagen");
  if (result.data.length === 0) return null;
  const at = (result.data[0] as { created_at?: unknown } | null)?.created_at;
  if (typeof at !== "string") throw new Error("Letzte Nutzernachricht ohne Zeitpunkt");
  return at;
}

/** Die Teile von MessageStore, die dieser Adapter schon trägt */
export type SupabaseMessageParts = Pick<MessageStore, "save" | "saveDisplayOnly" | "recent" | "recentIds" | "boardRows" | "lastUserMessageAt" | "deleteSession">;

/**
 * Nachrichten-Teil des Stores über Supabase. Ohne Client (Supabase nicht
 * eingerichtet) speichert nichts (false, kein Ereignis) und liest leer.
 */
export function supabaseMessages(clientSource: ClientSource): SupabaseMessageParts {
  setSupabaseOutageSource(() => !!getMessageQueue().outage());
  const save = async (message: Message): Promise<boolean> => {
    const client = clientSource();
    if (!client) return false;
    const queue = getMessageQueue();
    try {
      if (!queue.enqueue(message)) return false;
      if (supabaseUnavailable()) queue.beginOutage(message);
      else await queue.drain(prepared => writeMessage(prepared, client, true));
      return true;
    } catch {
      console.warn("[Nachrichten] Lokales Vormerken fehlgeschlagen.");
      return false;
    }
  };
  const pending = new Map<string, Set<Promise<boolean>>>();
  const tracked = (message: Message, write: typeof save) => {
    const key = sessionKeyFor(message.chat_id, topicOf(message.metadata));
    const writes = pending.get(key) ?? new Set<Promise<boolean>>();
    const promise = saveAndAnnounce(message, write);
    pending.set(key, writes);
    writes.add(promise);
    void promise.finally(() => {
      writes.delete(promise);
      if (!writes.size) pending.delete(key);
    }).catch(() => {});
    return promise;
  };
  return {
    async deleteSession(chatId, key) {
      // Aufrufe aus Turns speichern teils ohne await. Die äußere Gesprächssperre
      // hält neue Turns fern; bereits gestartete Edge-Aufrufe müssen erst enden.
      while (pending.get(key)?.size) await Promise.allSettled([...pending.get(key)!]);
      return getMessageQueue().removeWhile(() => deleteMessageSession(requireClient(clientSource()), chatId, key), { chatId, sessionKey: key });
    },
    save: message => tracked(message, save),
    saveDisplayOnly: message => tracked({ ...message, metadata: { ...message.metadata, display_only: true } }, save),
    async recent(chatId, limit, topicId) {
      const client = clientSource();
      return client ? recentRows(client, chatId, limit, topicId) : [];
    },
    async recentIds(chatId, limit, topicId) {
      const client = clientSource();
      if (!client) return [];
      const result = await attempt(() => recentQuery(client, chatId, limit, topicId, "id"));
      const rows = result && !result.error ? (result.data as Pick<Message, "id">[] | null) : null;
      return rows ? rows.flatMap(row => row.id == null ? [] : [String(row.id)]).reverse() : [];
    },
    async boardRows(days, options) {
      const client = clientSource();
      if (options?.strict) {
        if (!client) throw new Error("Supabase nicht eingerichtet");
        return strictBoardRowsSince(client, days);
      }
      return client ? boardRowsSince(client, days) : [];
    },
    async lastUserMessageAt() {
      const client = clientSource();
      if (!client) throw new Error("Supabase nicht eingerichtet");
      return newestUserMessageAt(client);
    },
  };
}
