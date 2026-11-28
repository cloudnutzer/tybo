/**
 * History-Search Built-in (nach dem Vorbild
 * von Hermes' session_search).
 *
 * Laesst das Modell selbst in den Fakten (Issue #523), der gespeicherten
 * Konversations-Historie, der Knowledge Base und den gespeicherten Bildern
 * suchen, wenn ihm Kontext
 * fehlt, statt nur das zu sehen, was der Prompt-Builder automatisch
 * injiziert. Vor allem fuer die Fallback-Modelle relevant, die sonst gar
 * keinen Zugriff auf das Gedaechtnis haben.
 *
 * Durchsucht den Direktchat (Telegram-Nutzer-ID, ohne Telegram "web",
 * Entscheidung 0021) plus alle in config/topics.json bekannten Gruppen-Chats
 * (semantisch via Edge Function, Substring-Fallback). Nachrichten stehen nach
 * endlicher Ähnlichkeit, bei Gleichstand neueste zuerst; Stichwort-Treffer
 * folgen nach Zahl passender Wörter und dann Datum über alle Chats. Gleiche
 * erste 120 Zeichen behalten den besten Rang. Zunächst höchstens drei je Chat
 * und UTC-Tag, zusätzlich je Topic, wo Metadaten es nennen. Ohne Alternativen
 * füllen zurückgestellte Treffer in Rangfolge auf. Dafür je Chat dreimal das
 * Ausgabelimit anfordern, höchstens 45; Ausgabe weiter standardmäßig 5, maximal 15.
 * Bilder (Issue #318)
 * kommen aus getStore().assets.search mit frisch signiertem Link, der 15
 * Minuten gilt. Scheitert eine Quelle, liefern die anderen trotzdem; sie steht
 * dann unter unavailable, damit das Modell sie nicht mit „nichts gefunden“
 * verwechselt. Dafür fragt der Handler jede Quelle in der Form, die bei einem
 * Fehler wirft, statt leer zu antworten. Fakten kommen ohne archivierte, mit Anlagedatum und Vorbehalt wie
 * im Prompt. Claude Code hat dieses Werkzeug nicht: Es nimmt denselben Handler
 * über bun run nachschlagen (scripts/nachschlagen.ts).
 */

import { rankMessageTextHits } from "../../../supabase/functions/_shared/message-search";
import { LINK_LIFETIME_SECONDS } from "../assets/bucket";
import { knownChatIds } from "../own-chats";
import { optionalCredential } from "../credentials";
import { getSupabase } from "../supabase";
import { searchChatChecked } from "../store/supabase/message-reads";
import { getKnowledgeContext } from "../knowledge-base";
import { FACT_DATE_NOTE, factDate } from "../memory/context";
import { maskSecrets } from "../memory/secrets";
import { getStore, storeOr } from "../store";
import { topicOf } from "../store/message-rules";
import type { Asset, MemoryItem, Message } from "../store/types";
import { registerBuiltinTool } from "./registry";

/** Suchtreffer mit optionalem Ähnlichkeitswert aus der Edge Function. */
export interface HistoryMessageHit extends Message {
  similarity?: number;
}

/** Quellen der Suche; Tests setzen eigene ein. Jede wirft, wenn sie scheitert; leer heißt „nichts gefunden“ */
export interface HistorySearchDeps {
  chatIds: () => string[];
  searchMessages: (chatId: string, query: string, limit: number) => Promise<HistoryMessageHit[]>;
  knowledgeContext: (query: string) => Promise<string>;
  searchImages: (query: string, limit: number) => Promise<Asset[]>;
  searchFacts: (query: string, limit: number) => Promise<MemoryItem[]>;
}

const defaultDeps: HistorySearchDeps = {
  chatIds: knownChatIds,
  // Nur Supabase, ohne Datenbank leer
  searchMessages: async (chatId, query, limit) => {
    const client = getSupabase();
    return client ? searchChatChecked(client, chatId, query, limit) : [];
  },
  knowledgeContext: query => getKnowledgeContext(query, { strict: true }),
  searchImages: (query, limit) => storeOr<Asset[]>([], store => store.assets.search(query, limit, { strict: true })),
  searchFacts: (query, limit) => getStore().memory.searchFacts(query, limit, { meaning: true }),
};

/** Länge eines Fakts im Ergebnis */
const FACT_MAX_CHARS = 400;

/** Reserve je Chat für Deduplizierung und andere Gespräche/Tage; Ausgabe standardmäßig 5, höchstens 15. */
const MESSAGE_CANDIDATE_FACTOR = 3;
const MAX_HISTORY_MESSAGE_CANDIDATES = 45;
const MESSAGES_PER_CONVERSATION_DAY = 3;

function hasSimilarity(hit: HistoryMessageHit): hit is HistoryMessageHit & { similarity: number } {
  return typeof hit.similarity === "number" && Number.isFinite(hit.similarity);
}

/** Fehlende oder unlesbare Zeitpunkte zählen als 0. */
function messageTime(hit: HistoryMessageHit): number {
  return Date.parse(hit.created_at ?? "") || 0;
}

/** UTC-Kalendertag; Bedeutungstreffer ohne Metadaten teilen sich den Chat. */
function conversationDayUtcKey(hit: HistoryMessageHit): string {
  const utcDay = new Date(messageTime(hit)).toISOString().substring(0, 10);
  return JSON.stringify([hit.chat_id, topicOf(hit.metadata), utcDay]);
}

/**
 * Bedeutung vor Stichworten, jeweils über alle Chats. Doppelte (erste 120
 * Zeichen) behalten den besten Rang. Zunächst höchstens drei je Gespräch und
 * UTC-Tag, dann freie Plätze mit zurückgestellten Treffern auffüllen. Die
 * ausgewählten Treffer bleiben in Rangfolge; Eingabelisten bleiben unverändert.
 */
export function selectHistoryMessageHits(hits: readonly HistoryMessageHit[], query: string, limit: number): HistoryMessageHit[] {
  const semantic = hits.filter(hasSimilarity).sort((a, b) => b.similarity - a.similarity || messageTime(b) - messageTime(a));
  const text = rankMessageTextHits(hits.filter(hit => !hasSimilarity(hit)), query, hits.length);
  const seen = new Set<string>();
  const ranked = [...semantic, ...text].filter(hit => {
    const key = hit.content.substring(0, 120);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  const counts = new Map<string, number>();
  const preferred: HistoryMessageHit[] = [];
  const deferred: HistoryMessageHit[] = [];
  for (const hit of ranked) {
    const key = conversationDayUtcKey(hit);
    const count = counts.get(key) ?? 0;
    if (count < MESSAGES_PER_CONVERSATION_DAY) {
      preferred.push(hit);
      counts.set(key, count + 1);
    } else {
      deferred.push(hit);
    }
  }
  // Der Handler setzt keine eigene Schwelle: Alle gelieferten Kandidaten zählen.
  const selected = new Set([...preferred, ...deferred].slice(0, limit));
  return ranked.filter(hit => selected.has(hit));
}

/** Ein Fakt, so wie ihn das Modell sieht: erst maskiert, dann gekürzt (Issue #524) */
function factHit(fact: MemoryItem) {
  return { date: factDate(fact.created_at), text: maskSecrets(fact.content).substring(0, FACT_MAX_CHARS) };
}

/** Ein Bildtreffer, so wie ihn das Modell sieht */
function imageHit(asset: Asset) {
  return {
    id: asset.id,
    date: asset.created_at ? String(asset.created_at).substring(0, 16) : "",
    type: asset.file_type,
    description: asset.description.substring(0, 400),
    tags: asset.tags ?? [],
    caption: asset.user_caption ?? undefined,
    link: asset.public_url ?? undefined,
  };
}

export function createHistorySearchHandler(deps: HistorySearchDeps = defaultDeps) {
  return async (args: Record<string, unknown>): Promise<string> => {
    const query = String(args.query || "").trim();
    if (!query) return JSON.stringify({ error: "query fehlt" });
    const limit = Math.min(Math.max(Number(args.limit) || 5, 1), 15);
    const messageCandidateLimit = Math.min(Math.ceil(limit * MESSAGE_CANDIDATE_FACTOR), MAX_HISTORY_MESSAGE_CANDIDATES);

    const unavailable: string[] = [];
    /** Fehler einer Quelle: gemerkt und wie „nichts“ behandelt */
    const orNote = <T>(source: string, empty: T) => () => {
      if (!unavailable.includes(source)) unavailable.push(source);
      return empty;
    };

    const [factResults, messageResults, knowledgeCtx, imageResults] = await Promise.all([
      Promise.resolve()
        .then(() => deps.searchFacts(query, limit))
        .catch(orNote<MemoryItem[]>("facts", [])),
      Promise.all(
        deps.chatIds().map((chatId) =>
          deps.searchMessages(chatId, query, messageCandidateLimit).catch(orNote<HistoryMessageHit[]>("messages", []))
        )
      ).then((lists) => lists.flat()),
      deps.knowledgeContext(query).catch(orNote("knowledge_base", "")),
      Promise.resolve()
        .then(() => deps.searchImages(query, limit))
        .catch(orNote<Asset[]>("images", [])),
    ]);

    const messages = selectHistoryMessageHits(messageResults, query, limit)
      .map((m) => ({
        date: m.created_at ? String(m.created_at).substring(0, 16) : "",
        speaker: m.role === "user" ? "User" : "Bot",
        text: m.content.substring(0, 400),
      }));

    const images = imageResults.slice(0, limit).map(imageHit);
    const facts = factResults.slice(0, limit).map(factHit);
    const nothing = facts.length === 0 && messages.length === 0 && !knowledgeCtx && images.length === 0;
    const failed = unavailable.length > 0;

    // Fakten zuerst: Die Sprach-Brücke kürzt das Ergebnis am Ende
    return JSON.stringify({
      query,
      facts: facts.length > 0 ? facts : undefined,
      facts_note: facts.length > 0 ? FACT_DATE_NOTE : undefined,
      messages,
      knowledge_base: knowledgeCtx ? knowledgeCtx.substring(0, 2000) : undefined,
      images: images.length > 0 ? images : undefined,
      image_links_valid_minutes: images.some((i) => i.link) ? LINK_LIFETIME_SECONDS / 60 : undefined,
      unavailable: failed ? unavailable : undefined,
      hint: !nothing
        ? undefined
        : failed
          ? `Suche gescheitert (${unavailable.join(", ")}): Das heißt nicht, dass nichts gespeichert ist.`
          : "Keine Treffer — andere Suchbegriffe versuchen",
    });
  };
}

registerBuiltinTool({
  name: "history_search",
  description:
    "Search the user's stored facts, conversation history, knowledge base and saved images/files (semantic + full text). " +
    "Messages: highest finite similarity first, newest first on ties. Hits without a score follow, most matching words across chats then newest. " +
    "Select up to three per conversation and UTC day while alternatives are available; deferred hits fill unused slots, keeping rank order. " +
    "A conversation is a chat plus topic when metadata provides it. " +
    "Use this when you lack context about earlier conversations, decisions, projects, facts or pictures the user sent, instead of guessing or saying you don't know. " +
    "If nothing is found, say so; if the result lists sources under \"unavailable\", say the search failed.",
  inputSchema: {
    type: "object",
    properties: {
      query: {
        type: "string",
        description: "What to search for (natural language works)",
      },
      limit: {
        type: "number",
        description: "Max results per source (default 5, max 15)",
      },
    },
    required: ["query"],
  },
  isAvailable: () => !!optionalCredential("SUPABASE_URL"),
  handler: createHistorySearchHandler(),
});
