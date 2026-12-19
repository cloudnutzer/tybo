/**
 * Prompt eines Turns (Issue #358): setzt aus Agenten-Prompt, Kanalregeln,
 * Kontext und Tag-Abschnitten den Text zusammen, den der Motor bekommt.
 *
 * Zwei Formen:
 * - frisch (buildPromptContext): alles, dazu der Kontext für die
 *   Fallback-Kette (src/lib/fallback/chain.ts), falls der Motor scheitert
 *   Bei vorhandener Übergabe erweitert handover den Verlauf des Motor-Prompts
 *   und ergänzt gespeicherte offene Fäden desselben Gesprächs (#1062): höchstens
 *   fünf, maximal 48 Stunden alt, auch vor Sessionbeginn, zusammen 4.000 Zeichen.
 *   Ohne Übergabe kein Abruf; Resume und Fallback erhalten diesen Abschnitt nicht.
 *   Der Fallback-Kontext behält die üblichen zehn Nachrichten.
 * - fortgesetzt (buildResumePrompt): die Session kennt den Rest schon, also
 *   nur Zeit, Kanal, neue Merk-Einträge, passende Fakten und Wissenseinträge,
 *   Suchtreffer und die Nachricht
 *
 * OPEN THREADS ist maskierter, einzeiliger Datenkontext, kein neuer Auftrag.
 * Fehlt ein passender Übergabe-Verlauf, steht der Übergabehinweis im Fadenabschnitt
 * und zählt zu dessen Budget. Auswahl und Alter verwenden denselben Zeitpunkt.
 * Einstellung und Quelle dürfen scheitern; dann fehlt nur dieser Abschnitt.
 * Das Lesen ändert keine Fäden oder Erinnerungshinweise und startet keine Prüfung.
 * Neue Fadentypen, Ziele oder Suchheuristiken gehören nicht zu dieser Übergabe;
 * Statusmeldungen begründen weiterhin keinen Faden. Regeln und apiSystem bleiben
 * unabhängig vom Fadenbestand. Maskierung und Datenhinweis sind kein vollständiger
 * Schutz vor Prompt-Injection.
 *
 * Regeln (docs/topic-sessions.md F-2/F-3): Der Verlauf kommt nur aus dem
 * eigenen Topic (Direktchat und General zählen als ein Topic ohne Nummer).
 * Die Suche läuft bei jeder Nachricht über alle Topics desselben Chats, nach
 * Bedeutung oder Stichwörtern. MEMORY_SEARCH_SCOPE=own erweitert sie auf die
 * frisch gelesene eigene Chatliste, nur wenn der aktuelle Chat dazugehört;
 * Standard chat, WhatsApp und unbekannte Chats bleiben beim Einzelchat.
 * Mit own kennzeichnen frischer Prompt, Resume und Fallback die Herkunft aus
 * anderen Chats und Topics. Schwellen 0,5/0,35 und höchstens fünf Treffer bleiben.
 * Sie schließt den gelesenen eigenen Verlauf per
 * Zeilen-ID aus, auch im Resume (dort die letzten zehn). Ältere wortgleiche
 * Beiträge bleiben suchbar. Der Bot filtert zusätzlich für alte Functions.
 * Suchtext ist nur der geschriebene oder transkribierte Nutzertext, ohne
 * Medien-Vorspann, Pfad und Platzhalter. Ohne Text entfallen Nachrichtensuche
 * sowie passende Fakten und Wissen im Resume; frisch bleiben Fakten, Ziele und die
 * Vorrang-Kategorien der Wissensbasis. USER MESSAGE bleibt unverändert.
 * Fakten (Issue #523): Der fortgesetzte Prompt bringt höchstens FOLLOW_UP_FACTS
 * passende Fakten, die die Session noch nicht kennt, aus demselben Suchvektor wie
 * die Treffer; was gezeigt wurde, meldet er über onFactsShown, gespeichert wird es
 * erst nach einem gelungenen Lauf (chat-turn.ts, session-manager.ts).
 * Wissen (Issue #822, Entscheidung 0031): eigene Wissensabfrage bei 0,5,
 * ohne Vorrang-Kategorien oder Textrückfall. Fünf Kandidaten, nach Ausschluss
 * von shownKnowledgeIds höchstens zwei im Abschnitt RELEVANT KNOWLEDGE.
 * Auch IDs aus dem frischen Prompt zählen mit; onKnowledgeShown meldet den
 * neuen Stand, verbucht wird erst nach gelungenem Lauf. Gedächtnis, Suche und
 * Wissen teilen bei Bedarf einen Vektor je Turn (#935), auch beim Neuaufbau.
 * Verlauf/IDs und die übrigen Quellen starten parallel; die Suche wartet auf
 * IDs und Vektor. Fakten und Ziele kommen nur hier aus dem Store-gebundenen
 * Fünf-Minuten-Speicher. Störungszustand und Turn-Frist gelten weiterhin.
 * Frisch und beim Nachschlagen bleibt die Wissensschwelle 0,7.
 * Der feste Kern (memory/core.ts, Issue #522) steht nur im frischen Prompt und
 * im Fallback-Kontext, neben dem Profil und außerhalb des Budgets der
 * Ähnlichkeitssuche; gelesen wird er jedes Mal, also ohne Neustart aktuell.
 * Kanalregeln stehen in beiden Formen, weil eine Session zwischen Telegram
 * und Browser wechseln kann; ohne Angabe gilt Telegram. Wen der Agent fragen
 * darf, steht nur im erzeugten Abschnitt (formatConsultationRules): der feste
 * Abschnitt des Code-Prompts fällt weg, ein gespeicherter Prompt bleibt
 * wortgleich und wird durch den erzeugten außer Kraft gesetzt. Ist die Liste
 * leer, steht ausdrücklich da, dass es niemanden zu fragen gibt.
 * Bauordner (Issue #1061): Ist er eingeschaltet, steht sein Abschnitt in beiden
 * Formen, weil er auch für Sessions gilt, die vorher begonnen haben. Nur für
 * Claude Code, nur für Agenten ohne eigene Werkzeugliste und nur in Turns, die
 * ihn freigeben (buildFolder); sonst gibt tybo dort keine Rechte mit, und der
 * Abschnitt verspräche zu viel.
 */

import { homedir } from "node:os";
import { validSearchChatIds, withoutMessageIds } from "../../supabase/functions/_shared/message-search";
import { getAgentConfigOrGeneral, getUserProfile } from "../agents";
import type { AgentConfig } from "../agents/types";
import {
  DEFAULT_PROMPT_CHANNEL,
  factLookupSection,
  FALLBACK_SYSTEM_PROMPT,
  formatChannelRules,
  formatConsultationRules,
  formatPromptTime,
  IMAGE_TAG_SECTION,
  manualIssuesSection,
  MEMORY_TAGS_SECTION,
  NO_CONSULTATION_RULES,
  promptTimeZone,
  type PromptChannel,
} from "../agents/prompt-parts";
import { formatOverridesSection } from "./agent-overrides";
import { CONTEXT_MAX_CHARS, formatConversationContext } from "./conversation-context";
import { getFollowUpKnowledge, getKnowledgeSelection, knowledgeLine, type KnowledgeSelection } from "./knowledge-base";
import { getMemorySelection } from "./memory";
import { FACT_DATE_NOTE, factIdsOf, factLine, memoryDeltaSelection, type MemorySelection } from "./memory/context";
import { followUpSearch } from "./memory/follow-up";
import { coreForPrompt } from "./memory/core";
import { getStore, storeOr } from "./store";
import { readSupabaseContext } from "./supabase-request";
import type { FactWish, HitsWithFacts, KnowledgeHit, MemoryItem, Message, MessageSearchOptions } from "./store/types";
import { QUESTION_TAG_SECTION } from "./turn-questions";
import type { HandoverReason } from "./session-manager";
import type { EngineId } from "./engines/types";
import { claudeNotesSection } from "./engines/claude-notes";
import { readAgyProjectRules } from "./engines/agy-rules";
import { projectSecrets } from "./jobs/mask";
import { getSettings } from "./settings";
import { searchTextForPrompt } from "./prompt-search-text";
import { memorySearchScope, warnMemorySearchFallback, type MemorySearchScope } from "./memory-search-scope";
import { ownChatIds } from "./own-chats";
import { getTopicName } from "./topic-names";
import { searchHitOrigin, type SearchOriginSources } from "./prompt-search-origin";
import { getTopicPurposesForChat } from "../agents/base";
import { buildTopicPurposeContext, type TopicPurposeSources } from "./topic-purpose";
import { timed } from "./turn-timing";
import { promptEmbedding, type PromptEmbedding } from "./prompt-embedding";
import { buildFolderPromptSection, currentBuildFolder } from "./bauordner";
import type { Thread } from "./threads/store";
import { formatOpenThreads } from "./prompt-open-threads";

export type { PromptChannel } from "../agents/prompt-parts";

const PROJECT_ROOT = process.cwd();
/** Dieselbe Einteilung steuert Zusatzkontext und Neuaufbau beim Motorwechsel. */
export function promptVariant(engine?: EngineId): "standard" | "codex" | "agy" {
  return engine === "codex" || engine === "agy" ? engine : "standard";
}
/** Abschnitt zum Bauordner im laufenden Prozess; leer, wenn er aus oder ungültig ist. */
function readBuildFolderSection(): string {
  try {
    return buildFolderPromptSection(currentBuildFolder(PROJECT_ROOT));
  } catch {
    return "";
  }
}
/** Nur Claude Code bekommt den Abschnitt zum Bauordner: Wechselt der Motor von oder zu Claude Code, passt der Prompt nicht mehr. */
export function buildFolderPromptChanges(built?: EngineId, next?: EngineId, read: () => string = readBuildFolderSection): boolean {
  return (built === "claude") !== (next === "claude") && read() !== "";
}
/**
 * Gelesene Nachrichten aus dem eigenen Topic, wie im Suchausschluss des Resume.
 * Ist die aktuelle Frage darunter, bleiben nach ihrem Entfernen neun Zeilen.
 */
const RECENT_LIMIT = 10;
export const HANDOVER_MAX_MESSAGES = 30;
/** Dasselbe Budget und dieselben Inhaltsgrenzen wie im normalen Verlauf. */
export const HANDOVER_MAX_CHARS = CONTEXT_MAX_CHARS;
/** Datenbank und Rechner können beim Speichern der ersten Antwort leicht auseinanderliegen. */
const HANDOVER_CLOCK_TOLERANCE_MS = 5_000;

export interface PromptHandover {
  fromLabel: string;
  reason: HandoverReason;
  since: number;
}
/** Treffer der Nachrichtensuche je Prompt */
const SIMILAR_LIMIT = 5;
/** Länge eines Suchtreffers im Prompt, danach "..." */
const SIMILAR_MAX_CHARS = 300;
/** So viele neue Fakten höchstens je Folgenachricht; bei weniger Treffern weniger */
const FOLLOW_UP_FACTS = 5;
/** Mehr anfragen, als gezeigt werden: Fakten aus MEMORY_UPDATES fallen danach heraus */
const FOLLOW_UP_FACT_SPARE = 5;
/** Höchstens zwei noch nicht gezeigte Wissenseinträge je Folgenachricht. */
const FOLLOW_UP_KNOWLEDGE = 2;

/** Trenner zwischen den Abschnitten des Prompts */
const SECTION_BREAK = "\n\n---\n\n";

/** Überschrift des festen Kerns im Prompt */
const CORE_SECTION = "USER CORE (confirmed by the user)";

export interface PromptContextOptions {
  userMessage: string;
  /** metadata.msgId der vor dem Turn gespeicherten Eingabe; ohne Kennung bleibt jede Zeile. */
  currentMessageId?: string;
  /** Telegram-Chat oder web:<id> */
  chatId: string;
  agentName: string;
  topicId?: number;
  /** Kanal der Antwort; fehlt er, gelten die Telegram-Regeln */
  channel?: PromptChannel;
  engine?: EngineId;
  /** Arbeitsordner des Motoraufrufs, insbesondere für native agy-Regeln. */
  cwd?: string;
  handover?: PromptHandover;
  /** Bauordner für diesen Turn freigegeben (TurnOptions.buildFolder); sonst kein Abschnitt dazu */
  buildFolder?: boolean;
}

export interface ResumePromptOptions {
  userMessage: string;
  chatId: string;
  topicId?: number;
  engine?: EngineId;
  /** Agent des Turns; ohne Angabe gibt es keinen Abschnitt zum Bauordner */
  agentName?: string;
  /** Bauordner für diesen Turn freigegeben (TurnOptions.buildFolder); sonst kein Abschnitt dazu */
  buildFolder?: boolean;
  /** Beginn der Session (ms): Merk-Einträge danach kommen in den Prompt */
  sinceMs?: number;
  channel?: PromptChannel;
  /** Fakten, die die Session schon kennt */
  shownFactIds?: string[];
  /** Bekommt die Fakten, die die Session mit diesem Prompt kennt; verbucht wird nach dem Lauf */
  onFactsShown?: (ids: string[]) => void;
  /** Wissenseinträge, die die Session schon kennt. */
  shownKnowledgeIds?: string[];
  /** Vollständige Merkliste nach diesem Prompt; verbucht wird erst nach dem Lauf. */
  onKnowledgeShown?: (ids: string[]) => void;
}

export interface PromptContext {
  /** Vollständiger Prompt für den Motor */
  fullPrompt: string;
  /** Nur Motor api: unveränderlicher Systemtext und Nachricht getrennt. */
  apiSystem?: string;
  apiPrompt?: string;
  /** Kontext für die Fallback-Kette (fallback/chain.ts), wenn der Motor scheitert */
  fallbackContext: string;
  /** Fakten, die dieser Prompt zeigt */
  shownFactIds?: string[];
  /** Wissenseinträge, die dieser Prompt zeigt. */
  shownKnowledgeIds?: string[];
}

/** Woher der Builder seine Angaben holt; Tests reichen Fakes herein */
export interface PromptSources extends SearchOriginSources, TopicPurposeSources {
  searchScope(): MemorySearchScope;
  /** Je Suche frisch bestimmen; Tests lesen keine echten Listen. */
  ownChatIds(): string[];
  /** Agent ohne statische Konsultationshinweise; die erzeugten kommen aus consultation */
  agent(name: string): AgentConfig | undefined;
  overrides(name: string): string;
  consultation(name: string): string;
  profile(): Promise<string>;
  /** Fester Kern; ohne Kern leer */
  core(): Promise<string>;
  /** Als Text, wenn die Quelle die gezeigten Fakten nicht nennt */
  memory(userMessage: string, embedding?: PromptEmbedding): Promise<string | MemorySelection>;
  /** Als Text, wenn die Quelle keine Kennungen liefert. */
  knowledge(userMessage: string, embedding?: PromptEmbedding): Promise<string | KnowledgeSelection>;
  /** Bedeutungstreffer für Folgenachrichten, mit IDs zum Ausschluss gezeigter Einträge. */
  followUpKnowledge(userMessage: string, embedding?: PromptEmbedding): Promise<KnowledgeHit[]>;
  /** Fertiger Abschnitt mit den Projekt-Notizen von Claude Code, je Motor getrennt schaltbar. */
  claudeNotes(engine: "codex" | "agy", cwd: string): Promise<string>;
  agyRules(cwd: string): Promise<string>;
  /** Fertiger Abschnitt zum Bauordner; leer, wenn er aus oder ungültig ist. */
  buildFolder(): string;
  /** Letzte Nachrichten des Topics, älteste zuerst; topicId null heißt ohne Topic */
  recent(chatId: string, limit: number, topicId: number | null): Promise<Message[]>;
  /** Vorhandene offene Fäden desselben Gesprächs; nur bei einer Übergabe lesen. */
  openThreads(chatId: string, topicId?: number): Promise<Thread[]>;
  /** Dieselbe Auswahl wie recent, nur Zeilen-IDs für den Ausschluss im Resume */
  recentIds(chatId: string, limit: number, topicId: number | null): Promise<string[]>;
  similar(chatId: string, query: string, limit: number, options?: MessageSearchOptions, embedding?: PromptEmbedding): Promise<Message[]>;
  /** Treffer für eine Folgenachricht samt Fakten aus demselben Suchvektor */
  followUp(chatId: string, query: string, limit: number, facts: FactWish, options?: MessageSearchOptions, embedding?: PromptEmbedding): Promise<HitsWithFacts>;
  /** Neue oder geänderte Merk-Einträge seit since, schon als Zeilen */
  memorySince(since: Date): Promise<string | MemorySelection>;
  now(): Date;
  timeZone(): string;
}

const readClaudeNotes = (cwd: string) => claudeNotesSection({ projectRoot: cwd, home: homedir(), secrets: projectSecrets(cwd) });
const readAgyRules = (cwd: string) => readAgyProjectRules({ cwd, home: homedir(), secrets: projectSecrets(cwd) }).section;
/** Die asynchrone Grenze umfasst auch Einstellung und Gesprächsschlüssel; keine Inhaltslogs. */
function readOpenThreads(chatId: string, topicId?: number): Promise<Thread[]> {
  return orEmpty(async () => {
    const { threadsEnabled, listOpenThreads } = await import("./threads/store");
    if (!threadsEnabled()) return [];
    // detect zieht den Chat-Kern nach; nicht beim Laden des Builders importieren.
    const { threadConversation } = await import("./threads/detect");
    const conversation = threadConversation(chatId, topicId);
    return conversation ? listOpenThreads(conversation) : [];
  }, []);
}
/** Bei bekannter Störung auch keine vorgelagerte Vektorsuche beim Anbieter starten. */
function databaseContext<T>(read: () => Promise<T>, empty: T): Promise<T> {
  return getStore().backend === "supabase" ? readSupabaseContext(read, empty) : read();
}
let claudeNotesSource = readClaudeNotes;
let agyRulesSource = readAgyRules;
let openThreadsSource = readOpenThreads;
/** Auch vergessene Teil-Fixtures bleiben von der echten Fädenablage getrennt. */
export function setOpenThreadsSourceForTests(source: PromptSources["openThreads"] | null): void {
  openThreadsSource = source ?? readOpenThreads;
}
/** Tests mit Teil-Quellen dürfen nie die echten Notizen lesen. */
export function setClaudeNotesSourceForTests(source: ((cwd: string) => string) | null): void {
  claudeNotesSource = source ?? readClaudeNotes;
}
export function setAgyRulesSourceForTests(source: ((cwd: string) => string) | null): void {
  agyRulesSource = source ?? readAgyRules;
}

/** Echte Quellen; ohne Datenbank (Issue #314) gibt es keinen Verlauf, keine Treffer und kein Delta */
export const defaultPromptSources: PromptSources = {
  topicPurposes: getTopicPurposesForChat,
  topicName: getTopicName,
  searchScope: memorySearchScope,
  ownChatIds,
  agent: name => getAgentConfigOrGeneral(name, { consultationHints: false }),
  overrides: formatOverridesSection,
  consultation: name => formatConsultationRules(name),
  profile: getUserProfile,
  core: () => coreForPrompt(),
  memory: (userMessage, embed) => databaseContext(() => getMemorySelection(userMessage, { embed }), { context: "", factIds: [] }),
  knowledge: (userMessage, embed) => databaseContext(() => getKnowledgeSelection(userMessage, { embed }), { context: "", knowledgeIds: [] }),
  followUpKnowledge: (userMessage, embed) => databaseContext(() => getFollowUpKnowledge(userMessage, { embed }), []),
  claudeNotes: async (engine, cwd) => getSettings().engine?.[engine]?.claudeNotes === false ? "" : claudeNotesSource(cwd),
  agyRules: async cwd => agyRulesSource(cwd),
  buildFolder: readBuildFolderSection,
  recent: (chatId, limit, topicId) => storeOr([], store => store.messages.recent(chatId, limit, topicId)),
  openThreads: async (chatId, topicId) => openThreadsSource(chatId, topicId),
  recentIds: (chatId, limit, topicId) => storeOr([], store => store.messages.recentIds(chatId, limit, topicId)),
  similar: async (chatId, query, limit, options, embed) => {
    const embedding = await embed?.();
    const search = { ...options, ...(embedding ? { embedding } : {}) };
    return timed("search", () => storeOr([], store => store.messages.search(chatId, query, limit, search)));
  },
  followUp: async (chatId, query, limit, facts, options, embed) => {
    const embedding = await embed?.();
    const search = { ...options, ...(embedding ? { embedding } : {}) };
    return timed("search", () => databaseContext(() => followUpSearch(chatId, query, limit, facts, search), { messages: [], facts: [] }));
  },
  memorySince: async since => memoryDeltaSelection(await storeOr([], store => store.memory.changedSince(since))),
  now: () => new Date(),
  timeZone: promptTimeZone,
};

function withDefaults(sources: Partial<PromptSources>): PromptSources {
  return { ...defaultPromptSources, ...sources,
    // Echte Suchquellen messen nach dem gemeinsamen Embedding. Eigene Quellen
    // (etwa Tests) behalten ihre Messung auch ohne Kenntnis der Phasenzeiten.
    ...(sources.similar ? { similar: (...args: Parameters<PromptSources["similar"]>) => timed("search", () => sources.similar!(...args)) } : {}),
    ...(sources.followUp ? { followUp: (...args: Parameters<PromptSources["followUp"]>) => timed("search", () => sources.followUp!(...args)) } : {}),
  };
}

/** Unbekannte Chats und WhatsApp bleiben auch mit own beim bisherigen Weg. */
function promptSearchScope(chatId: string, s: PromptSources): Pick<MessageSearchOptions, "chatIds"> {
  if (s.searchScope() !== "own" || chatId.startsWith("wa:")) return {};
  const own = s.ownChatIds();
  if (!own.includes(chatId)) return {};
  const chatIds = validSearchChatIds(own, chatId);
  if (!chatIds) warnMemorySearchFallback();
  return chatIds ? { chatIds } : {};
}

/** Abschnitt mit Überschrift; leerer Inhalt ergibt keinen Abschnitt */
function section(heading: string, body: string): string[] {
  return body ? [`## ${heading}\n${body}`] : [];
}

/**
 * Alle gelesenen Datenbank-IDs ausschließen, auch die gerade gespeicherte Frage.
 * Nie den fürs Anzeigen gefilterten Verlauf verwenden: Sonst findet die Suche
 * die eigene Frage wieder. metadata.msgId ist davon unabhängig.
 */
function messageIds(messages: Message[]): string[] {
  return [...new Set(messages.flatMap(message => message.id == null ? [] : [String(message.id)]))];
}

function withoutCurrentMessage(messages: Message[], currentMessageId?: string): Message[] {
  return currentMessageId
    ? messages.filter(message => message.role !== "user" || message.metadata?.msgId !== currentMessageId)
    : messages;
}

/** Suchtreffer als Abschnitt, im selben Zeitformat wie die aktuelle Zeit; ohne Treffer leer */
async function similarSection(hits: Message[], timeZone: string, turn: { chatId: string; topicId?: number }, scope: Pick<MessageSearchOptions, "chatIds">, sources: SearchOriginSources): Promise<string[]> {
  if (hits.length === 0) return [];
  const lines = await Promise.all(hits.map(async hit => {
    const when = hit.created_at ? formatPromptTime(new Date(hit.created_at), timeZone) : "time unknown";
    const who = hit.role === "user" ? "User" : "Bot";
    const text = hit.content.length > SIMILAR_MAX_CHARS ? `${hit.content.slice(0, SIMILAR_MAX_CHARS)}...` : hit.content;
    const origin = await searchHitOrigin(hit, turn, scope.chatIds, sources);
    return `[${when}]${origin ? ` [${origin}]` : ""} ${who}: ${text}`;
  }));
  return [`## SEMANTIC SEARCH RESULTS\nFrühere passende Nachrichten außerhalb des jüngsten Verlaufs (nach Bedeutung oder Stichwörtern):\n${lines.join("\n")}`];
}

/** Antwort einer Quelle einheitlich; als reiner Text nennt sie keine Fakten */
const asSelection = (value: string | MemorySelection): MemorySelection => (typeof value === "string" ? { context: value, factIds: [] } : value);

/** Fakten einer Folgenachricht als Abschnitt; ohne Fakten leer */
function followUpFactsSection(facts: MemoryItem[]): string[] {
  if (facts.length === 0) return [];
  return [`## RELEVANT FACTS\nStored facts that may fit this message and were not shown earlier in this session:\n${FACT_DATE_NOTE}\n${facts.map(factLine).join("\n")}`];
}

/** Ein Fehler der Quelle zählt wie "nichts gefunden" */
function orEmpty<T>(read: () => Promise<T>, empty: T): Promise<T> {
  return read().catch(() => empty);
}

/** Sessionbeginn aus dem Verlauf, einschließlich unmittelbar vorausgehender Nutzerbeiträge. */
function handoverConversation(messages: Message[], since: number, now: Date, conversation: string, currentMessageId?: string): string | undefined {
  const recent = messages.slice(-HANDOVER_MAX_MESSAGES);
  let start = recent.findIndex(message => message.created_at !== undefined
    && Date.parse(message.created_at) >= since - HANDOVER_CLOCK_TOLERANCE_MS);
  if (start < 0) return undefined;
  while (start > 0 && recent[start - 1]!.role === "user") start--;
  // Kurze Sessions dürfen den üblichen Kontext nicht verkleinern (Auslegung von 0027).
  const first = Math.min(start, Math.max(0, recent.length - RECENT_LIMIT));
  // Erst den Sessionbeginn samt vorausgehenden Nutzerzeilen bestimmen, dann filtern.
  const expanded = formatConversationContext(withoutCurrentMessage(recent.slice(first), currentMessageId), now);
  // Eine Antwort außerhalb der normalen zehn Zeilen kann dort erstmals den
  // Vorrang bekommen. Verdrängt sie neueren Kontext, bleibt der normale Verlauf.
  return expanded.endsWith(conversation) ? expanded : conversation;
}

export const HANDOVER_REASONS: Record<HandoverReason, string> = {
  limit: "Limit erreicht",
  outage: "Ausfall",
  user: "Wahl des Nutzers",
  changed: "Einstellung oder Verfügbarkeit geändert",
  context: "Kontextgrenze erreicht",
};

function handoverLine(handover: PromptHandover, hasThreads = false, hasHistory = true): string {
  const history = hasHistory ? "Unten steht der Verlauf seit Beginn der Session. " : "";
  const threads = hasThreads ? "OPEN THREADS enthält offene Fragen auch aus früheren Sessions. Ordne den aktuellen Nutzerauftrag im Zusammenhang damit ein. " : "";
  return `Du übernimmst dieses Gespräch von ${handover.fromLabel}. Der Wechsel hat einen technischen Grund (${HANDOVER_REASONS[handover.reason]}); für den Nutzer läuft das Gespräch weiter. ${history}${threads}Knüpfe daran an, ohne den Wechsel zu erklären.`;
}

/**
 * Prompt für die Folgenachricht einer laufenden Session (docs/topic-sessions.md
 * F-1/F-3). System-Prompt, Profil, Kern, Gedächtnis und Verlauf hat die Session
 * schon; neu sind Zeit, Kanal, Merk-Einträge seit sinceMs, passende Fakten,
 * noch nicht gezeigtes Wissen und frische Treffer.
 */
export async function buildResumePrompt(opts: ResumePromptOptions, sources: Partial<PromptSources> = {}): Promise<string> {
  const s = withDefaults(sources);
  const topic = await buildTopicPurposeContext(opts, s);
  const searchText = searchTextForPrompt(opts.userMessage);
  const embed = promptEmbedding(searchText);
  const scope = searchText.trim() ? promptSearchScope(opts.chatId, s) : {};
  const timeZone = s.timeZone();
  const known = opts.shownFactIds ?? [];
  const wish: FactWish = { limit: FOLLOW_UP_FACTS + FOLLOW_UP_FACT_SPARE, excludeIds: known };
  // Auch beim Resume gehört die gespeicherte Frage zum jüngsten Verlauf.
  const recentRead = timed("history", () => s.recentIds(opts.chatId, RECENT_LIMIT, opts.topicId ?? null));
  const [excludeIds, found, delta, knowledge] = await Promise.all([
    recentRead,
    searchText.trim()
      ? recentRead.then(excludeIds => orEmpty(() => s.followUp(opts.chatId, searchText, SIMILAR_LIMIT, wish, { excludeIds, minTerms: 2, ...scope }, embed), { messages: [], facts: [] } as HitsWithFacts))
      : { messages: [], facts: [] } as HitsWithFacts,
    opts.sinceMs ? timed("memory", () => orEmpty(() => s.memorySince(new Date(opts.sinceMs!)), "")) : Promise.resolve(""),
    searchText.trim() ? timed("knowledge", () => orEmpty(() => s.followUpKnowledge(searchText, embed), [])) : [],
  ]);
  const { context: updates, factIds: updatedIds } = asSelection(delta);
  const shown = new Set([...known, ...updatedIds]);
  const facts = (found.facts ?? []).filter(fact => !shown.has(String(fact.id))).slice(0, FOLLOW_UP_FACTS);
  opts.onFactsShown?.([...new Set([...shown, ...factIdsOf(facts)])]);
  const shownKnowledge = new Set(opts.shownKnowledgeIds ?? []);
  const freshKnowledge: KnowledgeHit[] = [];
  for (const entry of knowledge) {
    if (!entry.id || shownKnowledge.has(entry.id)) continue;
    freshKnowledge.push(entry);
    shownKnowledge.add(entry.id);
    if (freshKnowledge.length === FOLLOW_UP_KNOWLEDGE) break;
  }
  opts.onKnowledgeShown?.([...shownKnowledge]);
  const buildFolder = opts.buildFolder ? buildFolderSectionFor(opts.engine, opts.agentName ? s.agent(opts.agentName) : undefined, s) : "";
  return [
    ...section("CURRENT TIME", formatPromptTime(s.now(), timeZone)),
    formatChannelRules(opts.channel ?? DEFAULT_PROMPT_CHANNEL),
    ...section("MEMORY UPDATES", updates ? `Facts and goals added since this session began:\n${updates}` : ""),
    ...followUpFactsSection(facts),
    ...section("RELEVANT KNOWLEDGE", freshKnowledge.length
      ? `Stored knowledge that may fit this message and was not shown earlier in this session:\n${freshKnowledge.map(knowledgeLine).join("\n")}` : ""),
    ...await similarSection(withoutMessageIds(found.messages, excludeIds).slice(0, SIMILAR_LIMIT), timeZone, opts, scope, s),
    ...(topic.prompt ? [topic.prompt] : []),
    ...(buildFolder ? [buildFolder] : []),
    `## USER MESSAGE\n${opts.userMessage}`,
  ].join(SECTION_BREAK);
}

/** Abschnitt zum Bauordner für diesen Motor und Agenten; sonst leer */
function buildFolderSectionFor(engine: EngineId | undefined, agent: AgentConfig | undefined, s: PromptSources): string {
  if (engine !== "claude" || !agent || agent.allowedTools?.length) return "";
  try {
    return s.buildFolder();
  } catch {
    return "";
  }
}

/**
 * Frischer Prompt und Fallback-Kontext für eine Nachricht. Die Suche wartet
 * auf die IDs des Verlaufs; die übrigen Quellen laufen parallel. Suche und
 * Wissensbasis dürfen scheitern, dann fehlt nur ihr Abschnitt.
 */
export async function buildPromptContext(opts: PromptContextOptions, sources: Partial<PromptSources> = {}): Promise<PromptContext> {
  const s = withDefaults(sources);
  const topic = await buildTopicPurposeContext(opts, s);
  const timeZone = s.timeZone();
  const { userMessage, chatId, agentName } = opts;
  const variant = promptVariant(opts.engine);
  const cwd = opts.cwd ?? PROJECT_ROOT;
  const searchText = searchTextForPrompt(userMessage);
  const embed = promptEmbedding(searchText);
  const scope = searchText.trim() ? promptSearchScope(chatId, s) : {};
  // Nur das eigene Topic: null statt undefined, sonst kämen Forum-Topics dazu.
  // Phasenzeiten (Issue #933): jede Quelle einzeln, die Suche ab dem fertigen Verlauf
  const recentRead = timed("history", () => s.recent(chatId, opts.handover ? HANDOVER_MAX_MESSAGES : RECENT_LIMIT, opts.topicId ?? null));

  const [profile, core, selection, recent, hits, knowledgeSelection, claudeNotes, projectRules, threads] = await Promise.all([
    timed("profile", () => s.profile()),
    orEmpty(() => s.core(), ""),
    // Ohne Nutzertext keine Rangfolge oder Nachrichtensuche, aber weiterhin
    // Fakten und Ziele (MEMORY) sowie Vorrang-Kategorien (KNOWLEDGE BASE).
    timed("memory", () => s.memory(searchText, embed)),
    recentRead,
    searchText.trim()
      ? recentRead.then(recent => orEmpty(() => s.similar(chatId, searchText, SIMILAR_LIMIT, { excludeIds: messageIds(recent), minTerms: 2, ...scope }, embed), [] as Message[]))
      : [],
    timed("knowledge", () => orEmpty(() => s.knowledge(searchText, embed), "")),
    variant !== "standard" ? orEmpty(() => s.claudeNotes(variant, cwd), "") : "",
    variant === "agy" ? orEmpty(() => s.agyRules(cwd), "") : "",
    // async fängt auch synchrone Fehler injizierter Quellen ab, ohne Fehlertexte zu loggen.
    opts.handover ? orEmpty(async () => s.openThreads(chatId, opts.topicId), [] as Thread[]) : Promise.resolve([] as Thread[]),
  ]);
  const { context: memory, factIds: shownFactIds } = asSelection(selection);
  const { context: knowledge, knowledgeIds: shownKnowledgeIds } = typeof knowledgeSelection === "string"
    ? { context: knowledgeSelection, knowledgeIds: [] } : knowledgeSelection;
  const now = s.now();
  const conversation = formatConversationContext(withoutCurrentMessage(opts.handover ? recent.slice(-RECENT_LIMIT) : recent, opts.currentMessageId), now);
  const handover = opts.handover ? handoverConversation(recent, opts.handover.since, now, conversation, opts.currentMessageId) : undefined;
  const openThreads = opts.handover ? formatOpenThreads(threads, now, handover ? "" : handoverLine(opts.handover, true, false)) : "";
  const overrides = s.overrides(agentName);
  const similar = await similarSection(withoutMessageIds(hits, messageIds(recent)).slice(0, SIMILAR_LIMIT), timeZone, opts, scope, s);
  const agent = s.agent(agentName);
  const systemPrompt = agent?.systemPrompt ?? FALLBACK_SYSTEM_PROMPT;
  const lookup = factLookupSection(agent?.allowedTools);
  const manualIssues = manualIssuesSection(agent?.allowedTools);
  // Darf der Agent niemanden fragen, steht das ausdrücklich da, auch gegen Weiterleitungsvorschläge im Prompt
  const consultation = s.consultation(agentName) || NO_CONSULTATION_RULES;
  const buildFolder = opts.buildFolder ? buildFolderSectionFor(opts.engine, agent, s) : "";

  const instructions = [
    systemPrompt,
    ...(overrides ? [overrides] : []),
    ...(projectRules ? [projectRules] : []),
  ];
  const context = [
    formatChannelRules(opts.channel ?? DEFAULT_PROMPT_CHANNEL),
    ...section("USER PROFILE", profile),
    ...section(CORE_SECTION, core),
    ...section("CURRENT TIME", formatPromptTime(now, timeZone)),
    ...section("MEMORY", memory),
    ...section("KNOWLEDGE BASE", knowledge),
    ...(claudeNotes ? [claudeNotes] : []),
    ...section("RECENT CONVERSATION", handover && opts.handover ? `${handoverLine(opts.handover, !!openThreads)}\n${handover}` : conversation),
    ...(openThreads ? [openThreads] : []),
    ...similar,
    ...(topic.prompt ? [topic.prompt] : []),
  ];
  const rules = [
    ...(manualIssues ? [manualIssues] : []),
    ...(consultation ? [consultation] : []),
    ...(lookup ? [lookup] : []),
    MEMORY_TAGS_SECTION,
    // Rückfragen mit Knöpfen (Issue #336)
    QUESTION_TAG_SECTION,
    IMAGE_TAG_SECTION,
    ...(buildFolder ? [buildFolder] : []),
  ];
  const message = `## USER MESSAGE\n${userMessage}`;
  // Bestehende Motoren behalten genau dieselbe Reihenfolge und denselben Text.
  const fullPrompt = [...instructions, ...context, ...rules, message].join(SECTION_BREAK);
  const apiSystem = [...instructions, ...rules].join(SECTION_BREAK);
  const apiPrompt = [...context, message].join(SECTION_BREAK);

  // Ohne System-Prompt und Tags: das Ersatzmodell bekommt nur, was es über den Nutzer wissen muss
  const fallbackContext = [
    ...(overrides ? [overrides] : []),
    ...section("USER PROFILE", profile),
    ...section(CORE_SECTION, core),
    ...section("MEMORY (facts & goals)", memory),
    ...section("KNOWLEDGE BASE", knowledge),
    ...section("RECENT CONVERSATION", conversation),
    ...similar,
    ...(topic.fallback ? [topic.fallback] : []),
  ].join("\n\n");

  return { fullPrompt, apiSystem, apiPrompt, fallbackContext, shownFactIds, shownKnowledgeIds };
}
