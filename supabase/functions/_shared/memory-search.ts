/**
 * Fachlicher Teil von search-memory: Nachrichten eines Chats, mit chat_ids
 * optional über die vom Bot bestimmte eigene Menge. Erst
 * nach Bedeutung (Vektor vom eingestellten Anbieter, Vergleich in der Datenbank
 * nur mit Vektoren desselben Modells), ohne verbleibende Treffer oder ohne
 * Vektor nach Stichwörtern. exclude_ids entfernt Zeilen schon vor dieser
 * Entscheidung; eine Reserve hält Plätze für ältere Treffer frei. Textsuche
 * und Wortzerlegung sind mit dem direkten Weg im Bot geteilt (message-search.ts).
 *
 * Die Suche nach Bedeutung durchsucht auch die Abschnitte langer Nachrichten
 * (message_chunks, chunks.ts); jede Nachricht kommt höchstens einmal. Treffer
 * langer Nachrichten gehen in beiden Wegen nur als Ausschnitt um die Suchbegriffe
 * hinaus (excerpt: true), nie als ganzer Text: sie landen im Prompt.
 *
 * Mit dem Feld facts (Issue #523) sucht derselbe Vektor auch in den Fakten, ohne
 * zweiten Aufruf beim Anbieter; die Antwort ist dann { messages, facts } statt
 * der Liste. Mit chat_ids immer ein Objekt mit memory_scope (own oder chat),
 * damit der Bot den Rückfall einer alten Datenbank erkennt. Ohne Liste bleibt
 * das Antwortformat unverändert. facts null heißt: nach Bedeutung war keine Suche möglich (kein
 * Vektor, Migration fehlt, Datenbankfehler), der Bot sucht dann selbst nach Text.
 *
 * Ohne Deno-API und ohne esm.sh, damit Bun-Tests den Weg gegen echtes PostgreSQL
 * prüfen können (wie handler.ts).
 */
import { shapeHits } from "./chunks.ts";
import { FACT_MATCH_THRESHOLD, MISSING_FUNCTION_CODES, type EmbedResult } from "./embedding.ts";
import { jsonResponse, type DbResult, type EdgeFunction } from "./handler.ts";
import { messageCandidateLimit, messageTextArgs, messageTextQuery, MESSAGE_SEARCH_COLUMNS, rankMessageTextHits, validSearchChatIds, withoutMessageIds, type MessageSearchOptions } from "./message-search.ts";

/** Was die Suche vom Client braucht; createClient aus supabase-js passt */
export interface SearchDb {
  rpc(name: string, args: Record<string, unknown>): DbResult;
  // deno-lint-ignore no-explicit-any
  from(table: string): any;
}

/** Mindestähnlichkeit für einen Treffer nach Bedeutung */
const MATCH_THRESHOLD = 0.5;
/** So viele Fakten höchstens, gleich was der Aufrufer verlangt */
const MAX_FACTS = 20;

/** Treffer nach Bedeutung; leer, wenn kein Vektor da ist oder nichts passt */
async function byMeaning(db: SearchDb, embedded: EmbedResult | null, chatId: unknown, limit: unknown, options: MessageSearchOptions, checkedOnly: boolean): Promise<unknown[]> {
  if (!embedded?.ok || !embedded.config) return [];
  if (options.chatIds) {
    const result = await db.rpc("match_messages_in_chats_checked", {
      p_provider: embedded.config.provider, p_model: embedded.config.model,
      query_embedding: embedded.vector, filter_chat_ids: options.chatIds,
      match_threshold: MATCH_THRESHOLD, match_count: limit,
    });
    if (!result.error || !MISSING_FUNCTION_CODES.includes(String(result.error.code))) return (result.data as unknown[] | null) ?? [];
    // Ab jetzt bleibt auch der Stichwort-Rückfall im Einzelchat.
    options.chatIds = undefined;
  }
  const search = { query_embedding: embedded.vector, filter_chat_id: chatId, match_threshold: MATCH_THRESHOLD, match_count: limit };
  // Die geprüften Suchen vergleichen nur Vektoren desselben Modells und während einer Umstellung gar nichts (Issue #168)
  const checkedArgs = { p_provider: embedded.config.provider, p_model: embedded.config.model, ...search };
  // Nachrichten und Abschnitte, jede Nachricht einmal mit der besten Ähnlichkeit
  let checked = await db.rpc("match_messages_chunked_checked", checkedArgs);
  if (checked.error && MISSING_FUNCTION_CODES.includes(String(checked.error.code))) {
    // Datenbank ohne Migration 20261015: nur die Nachrichten selbst
    checked = await db.rpc("match_messages_checked", checkedArgs);
  }
  if (!checkedOnly && checked.error && MISSING_FUNCTION_CODES.includes(String(checked.error.code))) {
    // Datenbank ohne Migration 20260928: die alte Suche, dort gibt es keine Umstellung
    return ((await db.rpc("match_messages", search)).data as unknown[] | null) ?? [];
  }
  return (checked.data as unknown[] | null) ?? [];
}

/** Gemeinsame Stichwortsuche, meiste Wörter vor Alter; Kurztext ohne Suchwörter bleibt wörtlich. */
async function byText(db: SearchDb, chatId: unknown, query: string, limit: number, options: MessageSearchOptions): Promise<unknown[]> {
  if (options.chatIds) {
    const result = await db.rpc("search_messages_in_chats", messageTextArgs(options.chatIds, query, limit, options));
    if (!result.error || !MISSING_FUNCTION_CODES.includes(String(result.error.code))) return (result.data as unknown[] | null) ?? [];
    options.chatIds = undefined;
  }
  const ofChat = db.from("messages").select(MESSAGE_SEARCH_COLUMNS).eq("chat_id", chatId);
  const result = await messageTextQuery(ofChat, query, limit, options);
  return rankMessageTextHits(result.data ?? [], query, limit, options);
}

interface FactWish {
  limit: number;
  excludeIds: string[];
}

/** Feld facts aus dem Rumpf; null, wenn der Aufrufer keine Fakten will */
function factWish(raw: unknown): FactWish | null {
  if (!raw || typeof raw !== "object") return null;
  const { limit, exclude_ids: exclude } = raw as { limit?: unknown; exclude_ids?: unknown };
  return {
    limit: Math.min(Math.max(Math.trunc(Number(limit)) || 5, 1), MAX_FACTS),
    excludeIds: Array.isArray(exclude) ? exclude.map(String) : [],
  };
}

/** Fakten zum schon berechneten Vektor; null, wenn nach Bedeutung keine Suche möglich war */
async function factsByMeaning(db: SearchDb, embedded: EmbedResult | null, wish: FactWish): Promise<unknown[] | null> {
  if (!embedded?.ok || !embedded.config) return null;
  const { data, error } = await db.rpc("match_facts_checked", {
    p_provider: embedded.config.provider,
    p_model: embedded.config.model,
    query_embedding: embedded.vector,
    match_threshold: FACT_MATCH_THRESHOLD,
    match_count: wish.limit,
    p_exclude_ids: wish.excludeIds,
  });
  return error ? null : ((data as unknown[] | null) ?? []);
}

/**
 * Gemeinsamer Suchweg mit fertigem Vektor. Der Bot nutzt ausschließlich geprüfte
 * RPCs; die alte Edge-Schnittstelle behält ihren Rückfall für alte Datenbanken.
 * Anbieter und Modell bleiben bei jedem Vergleich Teil der Datenbankabfrage.
 */
export async function searchMemoryWithEmbedding(client: SearchDb, body: Record<string, unknown>, embedded: EmbedResult | null, checkedOnly = true): Promise<Response> {
  const query = String(body.query);
  const limit = messageCandidateLimit(Number(body.limit ?? 10));
  const excludeIds = Array.isArray(body.exclude_ids) ? body.exclude_ids.map(String) : [];
  const options: MessageSearchOptions = { excludeIds, minTerms: Number(body.min_terms) >= 2 ? 2 : 1,
    chatIds: validSearchChatIds(body.chat_ids, body.chat_id) };
  const candidates = messageCandidateLimit(limit, excludeIds);
  const wish = factWish(body.facts);

  // Scheitert die Suche nach Bedeutung, bleibt die Textsuche
  const hits = withoutMessageIds(await byMeaning(client, embedded, body.chat_id, candidates, options, checkedOnly).catch(() => []) as { id?: unknown }[], excludeIds);
  const rows = (hits.length ? hits : await byText(client, body.chat_id, query, limit, options)).slice(0, limit);
  const messages = shapeHits(rows as object[], query);
  const scope = "chat_ids" in body ? { memory_scope: options.chatIds ? "own" : "chat" } : {};
  if (!wish) return jsonResponse("chat_ids" in body ? { messages, ...scope } : messages);
  return jsonResponse({ messages, facts: await factsByMeaning(client, embedded, wish).catch(() => null), ...scope });
}

export const searchMemory: EdgeFunction<SearchDb> = {
  required: ["chat_id", "query"],
  missingMessage: "Missing required fields",
  failure: (error) => ({ error }),
  async run({ body, db, embed }) {
    const embedded = await embed(String(body.query).substring(0, 8000)).catch(() => null);
    return searchMemoryWithEmbedding(db(), body, embedded, false);
  },
};
