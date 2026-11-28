/**
 * Wissensbasis (Issue #317): strukturierte Einträge mit Kategorie, Titel und
 * Inhalt, etwa aus /learn oder aus dem Tag `[KNOWLEDGE: …]` einer Antwort
 * (Parser in memory/intents.ts, angewendet im Gedächtnis-Dienst, aus
 * fremden Inhalten nur als Vorschlag über das intent-gate).
 *
 * Gespeichert wird über getStore().knowledge, also nur mit Supabase. Ohne
 * Datenbank ist der Kontext leer und Schreiben scheitert mit einem klaren
 * Satz statt still.
 *
 * Frischer Kontext: ein Aufruf des Stores (knowledge_context) bringt
 * die neuesten Einträge der Vorrang-Kategorien und die Treffer zur Nachricht,
 * nach Bedeutung, sonst nach Text. Die Suchwörter zerlegt knowledgeTerms
 * Unicode-fest („Größe“ bleibt „Größe“).
 * Folgenachrichten holen nur Bedeutungstreffer bei eigener Schwelle 0,5,
 * mit IDs für die Merkliste. Frischer Kontext und Nachschlagen bleiben bei 0,7.
 */
import { embedWithConfig, type ConfiguredEmbedding } from "./embedding";
import { getStore, storeOr } from "./store";
import { knowledgeTerms } from "./store/knowledge-terms";
import { KNOWLEDGE_TEXT } from "./store/supabase/knowledge";
import type { KnowledgeEntry, KnowledgeHit, KnowledgeWriteResult } from "./store/types";

export type { KnowledgeCategory, KnowledgeEntry, KnowledgeWriteResult } from "./store/types";
export { isKnowledgeCategory, KNOWLEDGE_CATEGORIES } from "./knowledge-categories";

/** Neueste Einträge je Vorrang-Kategorie im Kontext */
export const CONTEXT_PER_CATEGORY = 3;
/** Suchwörter aus der Nachricht: höchstens so viele, je mindestens so lang */
export const CONTEXT_TERMS = { max: 3, minLength: 4 };
/** Texttreffer je Suchwort bzw. Treffer nach Bedeutung insgesamt */
export const CONTEXT_PER_TERM = 3;
export const CONTEXT_MATCHES = 5;
/** Eigene Schwelle nur für Folgenachrichten (Entscheidung 0031). */
export const FOLLOW_UP_KNOWLEDGE_THRESHOLD = 0.5;
/** Obergrenze des Abschnitts: Vorrang plus die größere der beiden Trefferarten */
export const CONTEXT_MAX_ENTRIES = CONTEXT_PER_CATEGORY * 3 + Math.max(CONTEXT_MATCHES, CONTEXT_PER_TERM * CONTEXT_TERMS.max);
/** So viel vom Inhalt eines Eintrags steht im Prompt */
const CONTENT_PREVIEW = 200;
const EMBEDDING_TEXT_LIMIT = 8000;

/** Speichert einen Eintrag; ohne Datenbank ok: false mit Grund */
export function addKnowledge(entry: KnowledgeEntry): Promise<KnowledgeWriteResult> {
  return storeOr<KnowledgeWriteResult>({ ok: false, message: KNOWLEDGE_TEXT.notConfigured }, store => store.knowledge.add(entry)).catch(
    (): KnowledgeWriteResult => ({ ok: false, message: KNOWLEDGE_TEXT.failed }),
  );
}

/** Eine Zeile je Eintrag, wie sie im Prompt steht */
export function knowledgeLine(entry: KnowledgeEntry): string {
  const project = entry.related_project ? ` (${entry.related_project})` : "";
  return `- [${entry.category}] ${entry.title}: ${entry.content.substring(0, CONTENT_PREVIEW)}${project}`;
}

export interface KnowledgeContextDeps {
  /** Suchvektor zur Nachricht; null: nur Vorrang und Text */
  embed?: (text: string) => Promise<ConfiguredEmbedding | null>;
  /** Wirft, wenn die Einträge nicht lesbar waren (Nachschlagen, #523); für den Prompt reicht leer */
  strict?: boolean;
}

/** Kontext samt Kennungen der tatsächlich gezeigten Einträge. */
export interface KnowledgeSelection {
  context: string;
  knowledgeIds: string[];
}

/**
 * Abschnitt „Knowledge Base“ für den Prompt; leer ohne Datenbank, ohne
 * Einträge oder, außer mit strict, bei einem Fehler.
 */
export async function getKnowledgeContext(userMessage?: string, deps: KnowledgeContextDeps = {}): Promise<string> {
  return (await getKnowledgeSelection(userMessage, deps)).context;
}

/** Dieselbe Auswahl wie getKnowledgeContext, mit IDs für die Session-Merkliste. */
export async function getKnowledgeSelection(userMessage?: string, deps: KnowledgeContextDeps = {}): Promise<KnowledgeSelection> {
  if (getStore().backend !== "supabase") return { context: "", knowledgeIds: [] };
  const message = userMessage?.trim() ?? "";
  const embed = deps.embed ?? (text => embedWithConfig(text));
  const lookup = async (): Promise<KnowledgeHit[]> => {
    const embedding = message ? await embed(message.slice(0, EMBEDDING_TEXT_LIMIT)).catch(() => null) : null;
    return getStore().knowledge.context({
      terms: message ? knowledgeTerms(message, CONTEXT_TERMS) : [],
      embedding,
      perCategory: CONTEXT_PER_CATEGORY,
      perTerm: CONTEXT_PER_TERM,
      matches: CONTEXT_MATCHES,
      ...(deps.strict ? { strict: true } : {}),
    });
  };
  const hits = await lookup().catch((err: unknown): KnowledgeHit[] => {
    console.error("[Wissen] Kontext nicht lesbar:", err instanceof Error ? err.name : "Fehler");
    if (deps.strict) throw err;
    return [];
  });
  const selected = hits.slice(0, CONTEXT_MAX_ENTRIES);
  const lines = selected.map(knowledgeLine);
  return {
    context: lines.length > 0 ? `**Knowledge Base:**\n${lines.join("\n")}` : "",
    knowledgeIds: selected.flatMap(entry => entry.id ? [entry.id] : []),
  };
}

/**
 * Folgenachrichten: nur Bedeutungstreffer mit ID, ohne Vorrang oder Textrückfall.
 * Fünf Kandidaten lassen nach dem Ausschluss gezeigter IDs Platz für neue Treffer.
 * Ohne Suchtext oder Suchvektor entfällt auch der Datenbankaufruf.
 */
export async function getFollowUpKnowledge(userMessage: string, deps: Pick<KnowledgeContextDeps, "embed"> = {}): Promise<KnowledgeHit[]> {
  const message = userMessage.trim();
  if (!message || getStore().backend !== "supabase") return [];
  try {
    const embedding = await (deps.embed ?? embedWithConfig)(message.slice(0, EMBEDDING_TEXT_LIMIT));
    if (!embedding) return [];
    const hits = await getStore().knowledge.context({
      terms: [], embedding, perCategory: 0, perTerm: 0, matches: CONTEXT_MATCHES,
      matchThreshold: FOLLOW_UP_KNOWLEDGE_THRESHOLD,
    });
    return hits.filter(entry => entry.id && entry.match === "semantic");
  } catch {
    return [];
  }
}
