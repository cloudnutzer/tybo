/**
 * Prüfung vor einer Erinnerung (Nachtrag zu Entscheidung 0025): Gilt die Frage
 * eines fälligen Fadens noch, oder ist die Sache inzwischen anderswo erledigt?
 *
 * Das Auflösen nach einem Turn (resolve.ts) sieht nur die nächste
 * Nutzer-Nachricht desselben Gesprächs. Erledigt sich die Sache in einem
 * anderen Topic, in einem Hintergrund-Job, durch tybo selbst oder steht sie
 * längst als Fakt im Gedächtnis, bliebe der Faden offen und erinnerte Tage
 * später an etwas Erledigtes. Deshalb fragt remind.ts vor dem Anlegen einer
 * Erinnerung hier nach (recheckThread).
 *
 * Belege seit createdAt des Fadens, jede Quelle für sich und gekürzt:
 * - Treffer einer gezielten Suche mit dem Text der Frage (bei kurzer Frage
 *   davor das Thema) in Fakten und Nachrichten, so wie bun run nachschlagen
 *   sucht: mit Supabase nach Bedeutung, sonst nach gemeinsamen Wörtern. Treffer
 *   vor createdAt zählen nicht. Grund (Faden Nr. 16, 1.12.2026): Die übrigen
 *   Quellen liefern nur die neuesten Einträge. Lag die Erledigung Tage zurück,
 *   war sie hinter über 100 neueren Nachrichten und 30 neueren Fakten aus dem
 *   Fenster gefallen, und die Prüfung hielt den Faden für offen. Die
 *   Suchtreffer stehen deshalb zuerst im Zeichenbudget; was sie schon
 *   enthalten, fällt aus den übrigen Abschnitten heraus.
 * - Nachrichten aus allen Gesprächen, Nutzer und tybo, neueste zuerst. Mit
 *   Supabase aus messages.boardRows (alle Chats, ohne Meldungen und
 *   Job-Berichte, höchstens 100 Zeilen); ohne Datenbank nur die
 *   Web-Gespräche aus data/web, denn Telegram-Nachrichten liegen dann nirgends.
 * - Fakten, die seitdem angelegt oder umgeschrieben wurden, und Ziele, die
 *   seitdem erreicht wurden. Gestrichene Ziele sind gelöscht und fehlen.
 * - Beendete Hintergrund-Jobs, nur Titel, Ausgang und Anfang des Berichts.
 * Alles zusammen höchstens RECHECK_EVIDENCE_CHARS Zeichen. Scheitert eine
 * Quelle (auch die Suche oder ihre Zeitgrenze), zählen die anderen; ins Log
 * kommt nur „Prüfung ohne <Quelle>“.
 *
 * Ausgabe des Aux-Modells (Zweck "threads"), streng geprüft wie in resolve.ts:
 * {"open": true|false, "evidence": "<kurz>"}. Nur "open": false mit
 * Begründung zählt als erledigt. Jeder Zweifel heißt offen: Fehler,
 * Zeitüberschreitung, ungültiges JSON, abgeschaltetes Nebenmodell, keine
 * lesbare Quelle. Lieber eine Erinnerung zu viel als ein still verlorener
 * Faden. Gibt es seit dem Anlegen gar keine Belege, wird nicht gefragt: dann
 * kann sich nichts erledigt haben.
 *
 * Ins Log kommen nur Faden-IDs und Gründe, nie Fragen, Belege oder die
 * Begründung des Modells.
 */

import { callAux as realCallAux, type AuxPurpose, type AuxResult } from "../aux-model";
import { referenceDate } from "./detect";
import type { Message } from "../store/types";
import type { Thread } from "./store";

/** So viele Zeichen je Nachricht (der Anfang) */
export const RECHECK_MESSAGE_CHARS = 400;
/** So viele Zeichen je Fakt bzw. Ziel */
export const RECHECK_MEMORY_CHARS = 300;
/** So viele Zeichen vom Anfang eines Job-Berichts */
export const RECHECK_REPORT_CHARS = 600;
/** Höchstens so viele Fakten und so viele erreichte Ziele, die neuesten */
export const RECHECK_MEMORY_MAX = 30;
/** Höchstens so viele beendete Jobs, die neuesten */
export const RECHECK_JOBS_MAX = 10;
/** Zeichenbudget aller Belege zusammen; Nachrichten bekommen, was Gedächtnis und Jobs übrig lassen */
export const RECHECK_EVIDENCE_CHARS = 12_000;
/** Höchstens so viele Suchtreffer je Art (Fakten, Nachrichten) im Prompt, die besten */
export const RECHECK_SEARCH_MAX = 8;
/** So viele Kandidaten fragt die Suche je Quelle bzw. Chat an; ältere als der Faden fallen danach weg */
export const RECHECK_SEARCH_CANDIDATES = 20;
/** Höchstdauer der Suche, danach weiter ohne sie */
export const RECHECK_SEARCH_TIMEOUT_MS = 20_000;
/** Kürzere Fragen bekommen das Thema vorangestellt, sonst fände die Suche zu wenig */
const SEARCH_SHORT_QUESTION = 40;
/** Höchstdauer eines Aux-Aufrufs */
export const RECHECK_TIMEOUT_MS = 60_000;
/** Höchstlänge der Begründung im Ergebnis */
const EVIDENCE_TEXT_MAX = 300;

/** Eine Nachricht als Beleg */
export interface EvidenceMessage {
  /** ISO-Zeitpunkt */
  at: string;
  role: "user" | "assistant";
  /** Wo, ohne Inhalt: "Topic 7", "Direktchat", "Web-Gespräch" */
  place: string;
  text: string;
}

/** Ein beendeter Hintergrund-Job als Beleg */
export interface EvidenceJob {
  /** ISO-Zeitpunkt des Endes */
  at: string;
  title: string;
  outcome: string;
  /** Anfang des Berichts, leer ohne Bericht */
  report: string;
}

export interface EvidenceMemory {
  facts: { at: string; text: string }[];
  goals: { at: string; text: string }[];
}

/** Treffer der Suche nach der Frage, bester zuerst */
export interface EvidenceSearch {
  facts: { at: string; text: string }[];
  messages: EvidenceMessage[];
}

export type EvidenceSource = "Nachrichten" | "Gedächtnis" | "Jobs" | "Suche";

export interface ThreadEvidence {
  messages: EvidenceMessage[];
  memory: EvidenceMemory;
  jobs: EvidenceJob[];
  /** Treffer der Suche nach der Frage; fehlt in älteren Aufrufern wie leer */
  search?: EvidenceSearch;
  /** Quellen, die nicht lesbar waren (für den Prompt und das Log, ohne Inhalt) */
  unavailable: EvidenceSource[];
}

export interface ThreadRecheckDeps {
  callAux(purpose: AuxPurpose, prompt: string, opts: { timeoutMs: number; quiet: true }): Promise<AuxResult>;
  /** Nachrichten aller Gespräche ab since, neueste zuerst; wirft, wenn nicht lesbar */
  messagesSince(since: Date): Promise<EvidenceMessage[]>;
  /** Fakten und erreichte Ziele ab since, neueste zuerst; wirft, wenn nicht lesbar */
  memorySince(since: Date): Promise<EvidenceMemory>;
  /** Beendete Jobs ab since, neueste zuerst; wirft, wenn nicht lesbar */
  jobsSince(since: Date): Promise<EvidenceJob[]>;
  /**
   * Fakten und Nachrichten, die zum Suchtext passen, bester zuerst; wirft,
   * wenn die Suche nicht lief. Zeitpunkte vor since filtert gatherEvidence
   * ohnehin heraus.
   */
  searchSince(query: string, since: Date): Promise<EvidenceSearch>;
  /** Höchstdauer der Suche */
  searchTimeoutMs: number;
  now(): Date;
  timeZone(): string;
  timeoutMs: number;
  /** Optionaler Zeitgeber für die Schutzfrist; gibt die Abmeldung zurück. */
  setTimer?: (fn: () => void, ms: number) => () => void;
  log(message: string): void;
}

export type RecheckOutcome =
  /** Belege sprechen für erledigt oder überholt: still schließen */
  | { status: "done"; evidence: string }
  | { status: "open" }
  /** Seit dem Anlegen nichts passiert: kein Aufruf, erinnern */
  | { status: "no-evidence" }
  /** Nebenaufgabe abgeschaltet (Issue #566): erinnern, keine Logzeile */
  | { status: "disabled" }
  | { status: "failed"; reason: "keine Quelle" | "fehler" | "zeitüberschreitung" | "ungültige Antwort" };

/** Eine Zeile Text, gekürzt; Zeilenumbrüche würden die Listen im Prompt zerreißen */
function oneLine(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/** "2026-11-25 14:03" (UTC-Zeitpunkt aus ISO, kurz); unlesbar: der Rohtext */
function shortTime(iso: string): string {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? new Date(ms).toISOString().slice(0, 16).replace("T", " ") : iso;
}

async function settle<T>(fn: () => Promise<T>): Promise<T | null> {
  try {
    return await fn();
  } catch {
    return null;
  }
}

/** Suchtext aus dem Faden: die Frage, bei kurzer Frage das Thema davor */
export function searchQuery(thread: Pick<Thread, "topic" | "question">): string {
  const question = thread.question.replace(/\s+/g, " ").trim();
  const topic = thread.topic.replace(/\s+/g, " ").trim();
  return question.length >= SEARCH_SHORT_QUESTION || !topic ? question : `${topic}: ${question}`.trim();
}

/** Schlüssel einer Nachricht für Duplikate: Zeitpunkt und Rolle (die Rohzeilen tragen keine ID) */
function messageKey(m: Pick<EvidenceMessage, "at" | "role">): string {
  const ms = Date.parse(m.at);
  return `${Number.isFinite(ms) ? ms : m.at}|${m.role}`;
}

/** Schlüssel eines Fakts für Duplikate: der Text ohne Leerraum-Unterschiede */
function factKey(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

type GatherDeps = Pick<ThreadRecheckDeps, "messagesSince" | "memorySince" | "jobsSince"> & Partial<Pick<ThreadRecheckDeps, "searchSince" | "searchTimeoutMs">>;

/**
 * Sammelt die Belege; eine scheiternde Quelle steht unter unavailable, die
 * anderen bleiben. Ohne Suchtext oder ohne searchSince gibt es keine Suche
 * (und sie fehlt nicht). Suchtreffer vor since fallen weg; was die Suche
 * schon liefert, fällt aus den neuesten Fakten und Nachrichten heraus.
 */
export async function gatherEvidence(since: Date, deps: GatherDeps, query = ""): Promise<ThreadEvidence> {
  const search = deps.searchSince;
  const runSearch = query.trim() !== "" && !!search;
  const [messages, memory, jobs, found] = await Promise.all([
    settle(() => deps.messagesSince(since)),
    settle(() => deps.memorySince(since)),
    settle(() => deps.jobsSince(since)),
    runSearch ? settle(() => withTimeout(search(query.trim(), since), deps.searchTimeoutMs ?? RECHECK_SEARCH_TIMEOUT_MS)) : Promise.resolve({ facts: [], messages: [] }),
  ]);
  const unavailable: ThreadEvidence["unavailable"] = [];
  if (!messages) unavailable.push("Nachrichten");
  if (!memory) unavailable.push("Gedächtnis");
  if (!jobs) unavailable.push("Jobs");
  if (!found) unavailable.push("Suche");
  const cutoff = since.getTime();
  const after = (iso: string) => Date.parse(iso) >= cutoff;

  // Suchtreffer: nur ab since, jeder einmal, die besten
  const factSeen = new Set<string>();
  const searchFacts = (found?.facts ?? [])
    .filter(f => after(f.at) && f.text.trim() !== "")
    .filter(f => {
      const key = factKey(f.text);
      if (factSeen.has(key)) return false;
      factSeen.add(key);
      return true;
    })
    .slice(0, RECHECK_SEARCH_MAX);
  const messageSeen = new Set<string>();
  const searchMessages = (found?.messages ?? [])
    .filter(m => after(m.at) && m.text.trim() !== "")
    .filter(m => {
      const key = messageKey(m);
      if (messageSeen.has(key)) return false;
      messageSeen.add(key);
      return true;
    })
    .slice(0, RECHECK_SEARCH_MAX);
  const inSearchFacts = new Set(searchFacts.map(f => factKey(f.text)));
  const inSearchMessages = new Set(searchMessages.map(messageKey));

  return {
    messages: (messages ?? []).filter(m => after(m.at) && m.text.trim() !== "" && !inSearchMessages.has(messageKey(m))),
    memory: {
      facts: (memory?.facts ?? []).filter(f => after(f.at) && !inSearchFacts.has(factKey(f.text))).slice(0, RECHECK_MEMORY_MAX),
      goals: (memory?.goals ?? []).filter(g => after(g.at)).slice(0, RECHECK_MEMORY_MAX),
    },
    jobs: (jobs ?? []).filter(j => after(j.at)).slice(0, RECHECK_JOBS_MAX),
    search: { facts: searchFacts, messages: searchMessages },
    unavailable,
  };
}

export function evidenceEmpty(e: ThreadEvidence): boolean {
  return (
    e.messages.length === 0 &&
    e.memory.facts.length === 0 &&
    e.memory.goals.length === 0 &&
    e.jobs.length === 0 &&
    (e.search?.facts.length ?? 0) === 0 &&
    (e.search?.messages.length ?? 0) === 0
  );
}

/**
 * Belege als Text im Zeichenbudget: erst die Treffer der Suche nach der
 * Frage (gezielt, deshalb vorn), dann Gedächtnis und Jobs (klein und
 * aussagekräftig), dann Nachrichten, neueste zuerst, bis das Budget reicht.
 */
export function formatEvidence(e: ThreadEvidence, budget: number = RECHECK_EVIDENCE_CHARS): string {
  const sections: string[] = [];
  let used = 0;
  const take = (heading: string, lines: string[], empty: string) => {
    const kept: string[] = [];
    for (const line of lines) {
      if (used + line.length + 1 > budget) break;
      kept.push(line);
      used += line.length + 1;
    }
    const more = lines.length - kept.length;
    const body = kept.length ? kept.join("\n") + (more ? `\n(${more} weitere ausgelassen)` : "") : lines.length ? `(${lines.length} ausgelassen, Platz reicht nicht)` : empty;
    sections.push(`${heading}\n${body}`);
  };
  const missing = (name: EvidenceSource) => (e.unavailable.includes(name) ? "(nicht lesbar)" : "(keine)");
  const messageLine = (m: EvidenceMessage) => `- [${shortTime(m.at)}, ${m.place}] ${m.role === "user" ? "Nutzer" : "Assistent"}: ${oneLine(m.text, RECHECK_MESSAGE_CHARS)}`;
  const search = e.search ?? { facts: [], messages: [] };
  take(
    "Treffer der Suche nach der Frage, Fakten seitdem, passendste zuerst:",
    search.facts.map(f => `- [${shortTime(f.at)}] ${oneLine(f.text, RECHECK_MEMORY_CHARS)}`),
    missing("Suche")
  );
  take("Treffer der Suche nach der Frage, Nachrichten seitdem, passendste zuerst:", search.messages.map(messageLine), missing("Suche"));
  take(
    "Seitdem gespeicherte Fakten:",
    e.memory.facts.map(f => `- [${shortTime(f.at)}] ${oneLine(f.text, RECHECK_MEMORY_CHARS)}`),
    missing("Gedächtnis")
  );
  take(
    "Seitdem erreichte Ziele:",
    e.memory.goals.map(g => `- [${shortTime(g.at)}] ${oneLine(g.text, RECHECK_MEMORY_CHARS)}`),
    missing("Gedächtnis")
  );
  take(
    "Seitdem beendete Hintergrund-Jobs:",
    e.jobs.map(j => `- [${shortTime(j.at)}] ${oneLine(j.title, 200)} (${j.outcome})${j.report ? `: ${oneLine(j.report, RECHECK_REPORT_CHARS)}` : ""}`),
    missing("Jobs")
  );
  take(
    "Weitere Nachrichten seitdem, aus allen Gesprächen, neueste zuerst:",
    e.messages.map(messageLine),
    missing("Nachrichten")
  );
  return sections.join("\n\n");
}

export function buildRecheckPrompt(input: { thread: Pick<Thread, "topic" | "context" | "question" | "createdAt">; evidence: ThreadEvidence; now: Date; timeZone: string }): string {
  const t = input.thread;
  return `Ein Assistent hat dem Nutzer vor einiger Zeit eine Frage gestellt, auf die noch keine Antwort im selben Gespräch kam. Bevor er den Nutzer daran erinnert, prüfst du, ob die Frage noch offen ist.

Heute ist ${referenceDate(input.now, input.timeZone)}. Die Frage wurde am ${shortTime(new Date(t.createdAt).toISOString())} (UTC) gestellt.

Thema: ${oneLine(t.topic, 200)}
Worum es geht: ${oneLine(t.context, 500)}
Frage: ${oneLine(t.question, 500)}

Was seitdem passiert ist:

${formatEvidence(input.evidence)}

Die Frage ist NICHT mehr offen ("open": false), wenn die Belege zeigen, dass
- der Nutzer die Frage beantwortet oder die Entscheidung getroffen hat, auch in einem anderen Gespräch,
- die Entscheidung des Nutzers in einem Issue, Fakt oder Job festgehalten oder umgesetzt wurde; die Frage ist dann beantwortet, auch wenn die Umsetzung noch läuft,
- die Sache erledigt ist (ein Job hat sie umgesetzt, der Assistent hat sie ausgeführt, ein Fakt hält das Ergebnis fest, ein Ziel ist erreicht),
- die Frage überholt ist, weil sich die Lage geändert hat oder der Nutzer das Thema verworfen hat.

Die Frage bleibt offen ("open": true), wenn
- nur dasselbe Thema vorkommt, ohne dass die Frage beantwortet oder die Sache erledigt ist,
- der Assistent die Frage nur wiederholt, ankündigt oder anbietet,
- die Belege fehlen, unvollständig oder mehrdeutig sind.

Im Zweifel offen.

Antworte nur mit JSON, ohne weiteren Text:
{"open": true|false, "evidence": "ein Satz: welcher Beleg zeigt das"}`;
}

/**
 * Prüft die JSON-Ausgabe streng; null, wenn sie nicht dem Schema entspricht.
 * Wie parseResolveVerdict: die ganze Antwort muss ein JSON-Objekt sein, nur
 * ein umschließender Code-Block wird entfernt. "open": false braucht eine
 * nicht leere Begründung.
 */
export function parseRecheckVerdict(text: string): { open: true } | { open: false; evidence: string } | null {
  const fenced = /^```(?:json)?\s*\n?([\s\S]*?)\n?\s*```$/.exec(text.trim());
  let raw: any;
  try {
    raw = JSON.parse(fenced ? fenced[1] : text);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || typeof raw.open !== "boolean") return null;
  if (raw.evidence !== undefined && raw.evidence !== null && typeof raw.evidence !== "string") return null;
  if (raw.open) return { open: true };
  const evidence = typeof raw.evidence === "string" ? raw.evidence.trim() : "";
  if (!evidence) return null;
  return { open: false, evidence: evidence.slice(0, EVIDENCE_TEXT_MAX) };
}

class Timeout extends Error {}

function withTimeout<T>(promise: Promise<T>, ms: number, setTimer: ThreadRecheckDeps["setTimer"] = (fn, delay) => {
  const timer = setTimeout(fn, delay);
  return () => clearTimeout(timer);
}): Promise<T> {
  let cancelTimer: (() => void) | undefined;
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      cancelTimer = setTimer(() => reject(new Timeout()), ms);
    }),
  ]).finally(() => cancelTimer?.());
}

/**
 * Ort einer Nachricht aus ihren Metadaten, ohne Inhalt: Web-Gespräch
 * (channel "web"), Topic mit Nummer, sonst Telegram (Direktchat oder General;
 * die Rohzeilen tragen keine Chat-Kennung)
 */
export function messagePlace(metadata: Record<string, unknown> | null | undefined, topicId: number | null): string {
  if (metadata?.channel === "web") return "Web-Gespräch";
  if (topicId !== null && topicId !== 1) return `Topic ${topicId}`;
  return topicId === 1 ? "General" : "Telegram";
}

// Standardquellen: erst beim Aufruf geladen, damit Tests und Importe ohne Speicher auskommen

/** Mit Supabase: Rohzeilen aller Chats; sonst die Web-Gespräche aus data/web */
async function defaultMessagesSince(since: Date): Promise<EvidenceMessage[]> {
  const { getStore } = await import("../store");
  const store = getStore();
  if (store.backend === "supabase") {
    const { topicOf } = await import("../store/message-rules");
    const days = Math.max(1, Math.ceil((Date.now() - since.getTime()) / 86_400_000) + 1);
    const rows = await store.messages.boardRows(days, { strict: true });
    return rows
      .filter(r => r.role === "user" || r.role === "assistant")
      .map(r => ({ at: r.created_at, role: r.role, place: messagePlace(r.metadata, topicOf(r.metadata ?? undefined)), text: r.content }));
  }
  return webMessagesSince(since);
}

/** Alle Nachrichten der Web-Gespräche ab since, neueste zuerst, ohne Meldungen */
async function allWebMessagesSince(since: Date, dir?: string): Promise<EvidenceMessage[]> {
  const { ConversationStore } = await import("../../web/store");
  const web = new ConversationStore(dir ? { dir } : {});
  const cutoff = since.getTime();
  const out: EvidenceMessage[] = [];
  for (const c of await web.listConversations()) {
    if (!(Date.parse(c.updatedAt) >= cutoff) && !(Date.parse(c.lastActivity ?? "") >= cutoff)) continue;
    for (const m of await web.getMessages(c.id)) {
      if (m.kind === "notice" || (m.role !== "user" && m.role !== "assistant")) continue;
      if (Date.parse(m.createdAt) >= cutoff) out.push({ at: m.createdAt, role: m.role, place: "Web-Gespräch", text: m.text });
    }
  }
  return out.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}

/** Nachrichten der Web-Gespräche ab since, neueste zuerst, höchstens 100, ohne Meldungen; dir für Tests */
export async function webMessagesSince(since: Date, dir?: string): Promise<EvidenceMessage[]> {
  return (await allWebMessagesSince(since, dir)).slice(0, 100);
}

/** So viele gemeinsame Wörter braucht ein Treffer der Wortsuche (bei kürzeren Suchtexten alle) */
const SEARCH_MIN_TERMS = 2;

/**
 * Suche ohne Datenbank in den Web-Gesprächen ab since: alle Nachrichten, nicht
 * nur die neuesten 100, nach gemeinsamen Wörtern (meiste zuerst, dann
 * neueste); dir für Tests
 */
export async function webSearchSince(query: string, since: Date, dir?: string): Promise<EvidenceMessage[]> {
  const { rankMessageTextHits } = await import("../../../supabase/functions/_shared/message-search");
  const rows = (await allWebMessagesSince(since, dir)).map(m => ({ message: m, content: m.text, created_at: m.at }));
  return rankMessageTextHits(rows, query, RECHECK_SEARCH_CANDIDATES, { minTerms: SEARCH_MIN_TERMS }).map(r => r.message);
}

/**
 * Suche nach der Frage wie bun run nachschlagen (history-search.ts):
 * Fakten über memory.searchFacts (mit Supabase nach Bedeutung und Wörtern,
 * sonst nach Wörtern in der Datei), Nachrichten mit Supabase über
 * searchChatChecked in allen bekannten Chats (Bedeutung vor Text), ohne
 * Datenbank in den Web-Gesprächen. Wirft nur, wenn weder Fakten noch
 * Nachrichten gesucht werden konnten.
 */
async function defaultSearchSince(query: string, since: Date): Promise<EvidenceSearch> {
  const { getStore } = await import("../store");
  const store = getStore();
  const changedAt = (f: { created_at?: string; revised_at?: string }) => Math.max(Date.parse(f.created_at ?? "") || 0, Date.parse(f.revised_at ?? "") || 0);
  const facts = store.memory.searchFacts(query, RECHECK_SEARCH_CANDIDATES, { meaning: true, minTerms: SEARCH_MIN_TERMS });
  const messages = (async (): Promise<EvidenceMessage[]> => {
    if (store.backend !== "supabase") return webSearchSince(query, since);
    const [{ getSupabase }, { searchChatChecked }, { knownChatIds }, { topicOf }, { rankMessageTextHits }] = await Promise.all([
      import("../supabase"),
      import("../store/supabase/message-reads"),
      import("../own-chats"),
      import("../store/message-rules"),
      import("../../../supabase/functions/_shared/message-search"),
    ]);
    const client = getSupabase();
    if (!client) throw new Error("Supabase nicht erreichbar: kein Client");
    const lists = await Promise.allSettled(knownChatIds().map(chatId => searchChatChecked(client, chatId, query, RECHECK_SEARCH_CANDIDATES)));
    if (lists.length && lists.every(l => l.status === "rejected")) throw new Error("Nachrichten suchen gescheitert");
    const hits = lists.flatMap(l => (l.status === "fulfilled" ? l.value : [])) as (Message & { similarity?: number })[];
    const scored = (h: { similarity?: number }) => typeof h.similarity === "number" && Number.isFinite(h.similarity);
    // Bedeutung vor Wörtern, über alle Chats
    const ranked = [
      ...hits.filter(scored).sort((a, b) => b.similarity! - a.similarity!),
      ...rankMessageTextHits(hits.filter(h => !scored(h)), query, hits.length),
    ];
    return ranked
      .filter(h => h.created_at && (h.role === "user" || h.role === "assistant"))
      .map(h => ({ at: h.created_at!, role: h.role, place: messagePlace(h.metadata, topicOf(h.metadata) ?? numericTopic(h.topic_id)), text: h.content }));
  })();
  const [f, m] = await Promise.allSettled([facts, messages]);
  if (f.status === "rejected" && m.status === "rejected") throw new Error("Suche gescheitert");
  return {
    facts: f.status === "fulfilled" ? f.value.map(x => ({ at: new Date(changedAt(x)).toISOString(), text: x.content })) : [],
    messages: m.status === "fulfilled" ? m.value : [],
  };
}

/** topic_id aus einer Such-RPC (bigint kann als Text kommen) */
function numericTopic(value: number | string | null | undefined): number | null {
  const n = typeof value === "string" ? Number(value) : value;
  return typeof n === "number" && Number.isInteger(n) ? n : null;
}

async function defaultMemorySince(since: Date): Promise<EvidenceMemory> {
  const { getStore } = await import("../store");
  const memory = getStore().memory;
  const cutoff = since.getTime();
  const [facts, goals] = await Promise.all([memory.facts({ strict: true }), memory.completedGoalsSince(since, RECHECK_MEMORY_MAX)]);
  const changedAt = (f: { created_at?: string; revised_at?: string }) => Math.max(Date.parse(f.created_at ?? "") || 0, Date.parse(f.revised_at ?? "") || 0);
  return {
    facts: facts
      .filter(f => changedAt(f) >= cutoff)
      .sort((a, b) => changedAt(b) - changedAt(a))
      .slice(0, RECHECK_MEMORY_MAX)
      .map(f => ({ at: new Date(changedAt(f)).toISOString(), text: f.content })),
    goals: goals.filter(g => g.completed_at).map(g => ({ at: g.completed_at!, text: g.content })),
  };
}

/** Beendete Jobs unter root/data/jobs ab since, neueste zuerst, mit Anfang des Berichts */
export async function jobsSinceIn(root: string, since: Date): Promise<EvidenceJob[]> {
  const { listJobIds, readStatus, jobFile } = await import("../jobs/store");
  const { readFile } = await import("node:fs/promises");
  const cutoff = since.getTime();
  // Job-IDs beginnen mit der Startzeit: die neuesten 50 reichen für ein paar Tage
  const ids = (await listJobIds(root)).slice(-50).reverse();
  const out: EvidenceJob[] = [];
  for (const id of ids) {
    const status = await readStatus(root, id).catch(() => null);
    if (!status || status.phase !== "ended" || !status.endedAt || !(Date.parse(status.endedAt) >= cutoff)) continue;
    const report = await readFile(jobFile(root, id, "report"), "utf8").catch(() => "");
    out.push({ at: status.endedAt, title: status.title, outcome: status.outcome ?? "beendet", report: report.slice(0, RECHECK_REPORT_CHARS * 2) });
    if (out.length >= RECHECK_JOBS_MAX) break;
  }
  return out.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}

async function defaultJobsSince(since: Date): Promise<EvidenceJob[]> {
  const { PROJECT_ROOT } = await import("../env");
  return jobsSinceIn(PROJECT_ROOT, since);
}

const defaultDeps: ThreadRecheckDeps = {
  callAux: realCallAux,
  messagesSince: defaultMessagesSince,
  memorySince: defaultMemorySince,
  jobsSince: defaultJobsSince,
  searchSince: defaultSearchSince,
  searchTimeoutMs: RECHECK_SEARCH_TIMEOUT_MS,
  now: () => new Date(),
  timeZone: () => process.env.USER_TIMEZONE || "UTC",
  timeoutMs: RECHECK_TIMEOUT_MS,
  log: message => console.log(`[faeden] ${message}`),
};

/** Prüft einen fälligen Faden; wirft nie. */
export async function recheckThread(thread: Pick<Thread, "id" | "topic" | "context" | "question" | "createdAt">, deps: Partial<ThreadRecheckDeps> = {}): Promise<RecheckOutcome> {
  const d = { ...defaultDeps, ...deps };
  const fail = (reason: "keine Quelle" | "fehler" | "zeitüberschreitung" | "ungültige Antwort"): RecheckOutcome => {
    d.log(`Faden ${thread.id}: keine Prüfung vor der Erinnerung (${reason}), wird erinnert`);
    return { status: "failed", reason };
  };
  let evidence: ThreadEvidence;
  try {
    evidence = await gatherEvidence(new Date(thread.createdAt), d, searchQuery(thread));
  } catch {
    return fail("fehler");
  }
  // Die Suche ergänzt nur: ohne Nachrichten, Gedächtnis und Jobs keine Prüfung
  if ((["Nachrichten", "Gedächtnis", "Jobs"] as const).every(source => evidence.unavailable.includes(source))) return fail("keine Quelle");
  if (evidence.unavailable.length) d.log(`Faden ${thread.id}: Prüfung ohne ${evidence.unavailable.join(", ")}`);
  if (evidenceEmpty(evidence)) return { status: "no-evidence" };

  let result: AuxResult;
  try {
    const prompt = buildRecheckPrompt({ thread, evidence, now: d.now(), timeZone: d.timeZone() });
    // Eigene Grenze zusätzlich zu der von callAux: ein hängender Aufruf darf den Durchgang nicht aufhalten
    result = await withTimeout(d.callAux("threads", prompt, { timeoutMs: d.timeoutMs, quiet: true }), d.timeoutMs + 5_000, d.setTimer);
  } catch (e) {
    return fail(e instanceof Timeout ? "zeitüberschreitung" : "fehler");
  }
  if (result.disabled) return { status: "disabled" };
  if (result.isError) return fail("fehler");
  const verdict = parseRecheckVerdict(result.text);
  if (!verdict) return fail("ungültige Antwort");
  return verdict.open ? { status: "open" } : { status: "done", evidence: verdict.evidence };
}

/**
 * Prüfung für remind.ts (RemindDeps.recheck): nur ein sicheres „erledigt“
 * ergibt "done", jedes andere Ergebnis "open".
 */
export function remindRecheck(deps: Partial<ThreadRecheckDeps> = {}): (thread: Thread) => Promise<"open" | "done"> {
  return async thread => ((await recheckThread(thread, deps)).status === "done" ? "done" : "open");
}
