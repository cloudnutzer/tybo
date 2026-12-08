import { conversationHasForeign, resetConversationOrigin } from "./conversation-origin";
import { atomicWriteFile } from "./atomic-file";
import { sessionMaxContextTokens } from "./session-context";
import { sessionContextExceeded, validContextTokens } from "../web/session-context";
/**
 * Session Manager — per-topic Claude CLI session continuity (docs/topic-sessions.md F-1).
 *
 * When SESSION_MODE=resume is set, each Telegram topic/DM keeps a live
 * `claude -p` session: follow-up messages are sent with --resume <sessionId>
 * and a slim prompt (time + semantic hits + message) instead of rebuilding
 * the full context. The Claude CLI then owns history and auto-compaction.
 *
 * Sessions are keyed by (session key, agent) so cross-agent invocations in
 * the same topic don't hijack the topic's primary session.
 *
 * State lives in a local JSON file (data/sessions.json): Claude CLI session
 * files exist only on this machine, so the state is node-local by nature.
 *
 * Fail-open: any error here must degrade to "no resume" (fresh session),
 * never block a message.
 */

import { dirname, join } from "path";
import { mkdir, readFile } from "fs/promises";
import { ENGINE_IDS, type EngineId } from "./engines/types";
import { currentAgySessionBinding, validAgyBinding, validAgySessionId } from "./engines/agy-auth";

export type HandoverReason = "limit" | "outage" | "user" | "changed" | "context";
/** Nur Herkunft und Beginn, niemals eine fortsetzbare Session-ID. */
export interface SessionHandover {
  agentName: string;
  engine: EngineId;
  model: string;
  since: number;
  reason: HandoverReason;
  notedAt: number;
}

export interface ResetSessionOptions {
  preserveHandover?: boolean;
}

export interface BotSession {
  key: string; // "{sessionKey}:{agentName}"
  agentName: string;
  /**
   * Motor der Session (Entscheidung 0018, Issue #122). Eine Session gehört
   * zu genau einem Motor; fehlt das Feld in alten Einträgen, gilt Claude.
   */
  engine: EngineId;
  /** Session-ID des Motors (vorher claudeSessionId, alte Einträge werden beim Lesen übernommen) */
  engineSessionId?: string;
  /** agy: Hash des beim Lauf erfassten Zugangs und Arbeitsordners. */
  sessionBinding?: string;
  model: string;
  memoryWatermark?: number;
  startedAt: number; // epoch ms
  lastActivity: number; // epoch ms
  messageCount: number;
  /**
   * Fakten, die diese Session schon gesehen hat (Issue #523): aus dem ersten
   * Prompt, den Merk-Einträgen und den Fakten der Folgenachrichten. Fehlt bei
   * alten Einträgen, dann kann ein Fakt einmal doppelt kommen.
   */
  shownFactIds?: string[];
  /**
   * Wissenseinträge aus frischem Prompt und Folgenachrichten (Issue #822),
   * erst nach gelungenem Lauf. Alte Sessions ohne Liste können einen Eintrag
   * einmal doppelt bekommen. Änderungen mit derselben ID erscheinen nicht neu.
   */
  shownKnowledgeIds?: string[];
  /** Herkunft beim Session-Ende, auch nach /new für das Destillat. */
  foreignSeen?: boolean;
  /** Stiller Rückblick geprüft, aber zu wenig Inhalt; bleibt bis zum nächsten Turn liegen. */
  idleDistillChecked?: boolean;
  /** Mindestens ein eigener Nutzertext widerlegt einen Hilfeweg (Issue #824). */
  refutedPathSeen?: boolean;
  /** Kontext der letzten gemessenen Modellanfrage, einschließlich Cache. */
  lastRequestContextTokens?: number;
  /** Ein Fortsetzungsversuch nach einem Zeitlimit, verbraucht beim Vorbereiten des nächsten Turns. */
  contextLimitDeferred?: boolean;
}

export type ExpiredSession = BotSession & { expirationReason?: "context" };

/** Eintrag, wie er in Dateien vor Issue #122 stehen kann */
export type LegacyBotSession = Omit<BotSession, "engine"> & { engine?: EngineId; claudeSessionId?: string };

const DEFAULT_SESSIONS_FILE = join(process.cwd(), "data", "sessions.json");
let sessionsFile = DEFAULT_SESSIONS_FILE;
const IDLE_HOURS = parseFloat(process.env.SESSION_IDLE_HOURS || "18");
/** Idle window after which a session is no longer resumed (SESSION_IDLE_HOURS). */
export const SESSION_IDLE_MS = IDLE_HOURS * 3_600_000;
/** Ältere Sessions fasst der stille Rückblick nicht an. */
export const IDLE_DISTILL_MAX_AGE_MS = 7 * 24 * 3_600_000;

let cache: Record<string, BotSession> | null = null;
const DEFAULT_HANDOVER_FILE = join(process.cwd(), "data", "session-handover.json");
let handoverFile = DEFAULT_HANDOVER_FILE;
let handovers: Record<string, SessionHandover> | undefined;
let handoverQueue: Promise<unknown> = Promise.resolve();

export function setHandoverFileForTests(path: string | null): void {
  handoverFile = path ?? DEFAULT_HANDOVER_FILE;
  handovers = undefined;
  handoverQueue = Promise.resolve();
}

/** Ein Schreiber im Bot-Prozess; auch ein fehlgeschlagenes Löschen gilt im Speicher. */
function withHandovers<T>(action: (notes: Record<string, SessionHandover>) => Promise<T>): Promise<T | undefined> {
  const run = handoverQueue.then(async () => {
    if (!handovers) {
      handovers = {};
      try {
        const raw = JSON.parse(await readFile(handoverFile, "utf8"));
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Ungültige Übergabenotizen");
        for (const [key, value] of Object.entries(raw)) {
          const note = value as SessionHandover;
          if (!note || typeof note.agentName !== "string" || !ENGINE_IDS.includes(note.engine)
            || typeof note.model !== "string" || !Number.isFinite(note.since) || !Number.isFinite(note.notedAt)
            || !["limit", "outage", "user", "changed", "context"].includes(note.reason)) throw new Error("Ungültige Übergabenotiz");
          const { agentName, engine, model, since, reason, notedAt } = note;
          handovers[key] = { agentName, engine, model, since, reason, notedAt };
        }
      } catch (error: any) {
        handovers = {};
        if (error.code !== "ENOENT") console.error("[SessionManager] Übergabenotizen nicht lesbar:", error);
      }
    }
    return action(handovers);
  }).catch(error => {
    console.error("[SessionManager] Übergabenotizen nicht schreibbar:", error);
    return undefined;
  });
  handoverQueue = run;
  return run;
}

const persistHandovers = (notes: Record<string, SessionHandover>) => atomicWriteFile(handoverFile, JSON.stringify(notes, null, 2));

/** Hält auch automatisch übergebene Herkunft bis zur ersten gespeicherten neuen Session fest. */
export async function retainHandover(sessionKey: string, note: SessionHandover, epoch = sessionEpoch(sessionKey)): Promise<void> {
  await withHandovers(async notes => {
    if (sessionEpoch(sessionKey) !== epoch) return;
    const key = storageKey(sessionKey, note.agentName);
    const { agentName, engine, model, since, reason, notedAt } = note;
    notes[key] = { agentName, engine, model, since, reason, notedAt };
    try { await persistHandovers(notes); }
    catch (error) { delete notes[key]; throw error; }
  });
}

/** Vor dem Motor-Reset unter dessen Gesprächssperre; fehlende Sessions lassen Notizen stehen. */
export async function noteHandover(sessionKey: string, reason: HandoverReason): Promise<void> {
  const epoch = sessionEpoch(sessionKey);
  const sessions = await getSessionsForKey(sessionKey);
  const now = Date.now();
  for (const session of sessions) {
    if (now - session.lastActivity > SESSION_IDLE_MS) continue;
    await retainHandover(sessionKey, {
      agentName: session.agentName, engine: session.engine, model: session.model,
      since: session.startedAt, reason, notedAt: now,
    }, epoch);
  }
}

/** Standard: einmal entnehmen. Der Chat hält sie bis recordSessionTurn, auch bei /stop oder Ersatzmodell. */
export async function takeHandover(
  sessionKey: string, agentName: string, options: { preserveUntilRecorded?: boolean } = {}
): Promise<SessionHandover | undefined> {
  return withHandovers(async notes => {
    const key = storageKey(sessionKey, agentName);
    const note = notes[key];
    if (!note) return undefined;
    const expired = Date.now() - note.notedAt > SESSION_IDLE_MS;
    if (expired || !options.preserveUntilRecorded) {
      delete notes[key];
      await persistHandovers(notes);
    }
    return expired ? undefined : { ...note };
  });
}

async function clearHandovers(sessionKey: string, agentName?: string, epoch?: number): Promise<void> {
  await withHandovers(async notes => {
    if (epoch !== undefined && sessionEpoch(sessionKey) !== epoch) return;
    const keys = agentName ? [storageKey(sessionKey, agentName)] : Object.keys(notes).filter(key => key.startsWith(`${sessionKey}:`));
    let changed = false;
    for (const key of keys) {
      if (notes[key]) { delete notes[key]; changed = true; }
    }
    if (changed) await persistHandovers(notes);
  });
}

/**
 * Epoche je Session-Schlüssel (Issue #189): jedes Zurücksetzen aller Agenten
 * eines Schlüssels (/new, Topic löschen) zählt sie hoch. Ein Turn merkt sich
 * die Epoche vor dem Start und speichert seine Session nur, wenn sie noch
 * gilt; sonst schriebe ein Turn, der beim /new schon lief, die alte Session
 * zurück. Nur im Speicher: nach einem Neustart läuft kein alter Turn mehr.
 */
const epochs = new Map<string, number>();

export function sessionEpoch(sessionKey: string): number {
  return epochs.get(sessionKey) ?? 0;
}

/**
 * Epochen aller Schlüssel zum jetzigen Zeitpunkt, für Wege, die den
 * Schlüssel erst nach einem await kennen (Review-Entscheidung, Issue #189)
 */
export function sessionEpochSnapshot(): (sessionKey: string) => number {
  const copy = new Map(epochs);
  return (sessionKey) => copy.get(sessionKey) ?? 0;
}

function bumpEpoch(sessionKey: string): void {
  epochs.set(sessionKey, sessionEpoch(sessionKey) + 1);
}

export { isSessionModeEnabled } from "./session-mode";

function storageKey(sessionKey: string, agentName: string): string {
  return `${sessionKey}:${agentName}`;
}

/**
 * Eintrag aus sessions.json oder einem Session-Snapshot (pending-reviews.json)
 * in die jetzige Form bringen (Issue #122): ohne engine gilt Claude, eine alte
 * claudeSessionId wird zu engineSessionId, aber nur bei einer Claude-Session.
 * Geschrieben wird danach nur noch engineSessionId.
 */
export function normalizeSession(raw: LegacyBotSession): BotSession {
  const { claudeSessionId, ...rest } = raw;
  const engine: EngineId = rest.engine ?? "claude";
  const engineSessionId = rest.engineSessionId ?? (engine === "claude" ? claudeSessionId : undefined);
  const session: BotSession = { ...rest, engine };
  if (!validContextTokens(rest.lastRequestContextTokens)) delete session.lastRequestContextTokens;
  if (rest.contextLimitDeferred !== true) delete session.contextLimitDeferred;
  if (engine !== "agy" || !validAgyBinding(rest.sessionBinding)) delete session.sessionBinding;
  if (rest.refutedPathSeen !== true) delete session.refutedPathSeen;
  if (rest.shownFactIds !== undefined && !Array.isArray(rest.shownFactIds)) delete session.shownFactIds;
  if (rest.shownKnowledgeIds !== undefined && (!Array.isArray(rest.shownKnowledgeIds)
    || !rest.shownKnowledgeIds.every(id => typeof id === "string" && id.length > 0))) delete session.shownKnowledgeIds;
  if (engineSessionId) session.engineSessionId = engineSessionId;
  else delete session.engineSessionId;
  return session;
}

/** Alte agy-Einträge ohne Bindung werden ausschließlich als Verlauf übergeben. */
export function sessionBindingMatches(session: Pick<BotSession, "engine" | "sessionBinding">, binding = currentAgySessionBinding()): boolean {
  return session.engine !== "agy" || (validAgyBinding(session.sessionBinding) && session.sessionBinding === binding);
}

/**
 * Nur für Tests: Ablage der Sessions umlenken, null stellt zurück. Leert den
 * Speicher-Cache und das laufende erste Laden, damit nichts aus der alten
 * Datei weiterlebt; Epochen bleiben (sie hängen am Prozess, nicht an der Datei).
 */
export function setSessionsFileForTests(path: string | null): void {
  sessionsFile = path ?? DEFAULT_SESSIONS_FILE;
  cache = null;
  initialLoad = undefined;
  setHandoverFileForTests(path ? join(dirname(path), "session-handover.json") : null);
}

let initialLoad: ReturnType<typeof loadUncached> | undefined;
async function loadUncached(): Promise<Record<string, BotSession>> {
  if (cache) return cache;
  const file = sessionsFile;
  let loaded: Record<string, BotSession>;
  try {
    const raw = JSON.parse(await readFile(file, "utf-8")) as Record<string, LegacyBotSession>;
    loaded = {};
    for (const [k, v] of Object.entries(raw)) loaded[k] = normalizeSession(v);
  } catch (error: any) {
    if (error.code !== "ENOENT") throw error;
    loaded = {};
  }
  // Ablage inzwischen umgelenkt (nur Tests): nichts aus der alten Datei übernehmen
  if (file !== sessionsFile) return loadUncached();
  cache = loaded;
  return cache;
}

/** true, wenn die Ablage geschrieben wurde */
async function persist(): Promise<boolean> {
  if (!cache) return false;
  try {
    await mkdir(dirname(sessionsFile), { recursive: true });
    await atomicWriteFile(sessionsFile, JSON.stringify(cache, null, 2));
    return true;
  } catch (err) {
    console.error("[SessionManager] persist failed:", err);
    return false;
  }
}

/**
 * Return the resumable session for a key, or undefined when a fresh session
 * is needed (no session, idle past SESSION_IDLE_HOURS, model changed, or the
 * session belongs to another engine: Issue #122, eine Session gehört zu genau
 * einem Motor und wird nie an einen anderen übergeben).
 */
export async function getResumableSession(
  sessionKey: string,
  agentName: string,
  model: string,
  engine: EngineId,
  sessionBinding?: string
): Promise<BotSession | undefined> {
  try {
    const sessions = await load();
    const s = sessions[storageKey(sessionKey, agentName)];
    if (!s?.engineSessionId) return undefined;
    if (s.engine !== engine) return undefined;
    if (s.model !== model) return undefined;
    if (!sessionBindingMatches(s, sessionBinding) || (engine === "agy" && !validAgySessionId(s.engineSessionId))) return undefined;
    if (Date.now() - s.lastActivity > IDLE_HOURS * 3_600_000) return undefined;
    if (sessionContextExceeded(s, sessionMaxContextTokens())) return undefined;
    return { ...s, foreignSeen: s.foreignSeen || await conversationHasForeign(sessionKey) };
  } catch {
    return undefined;
  }
}

/** Convenience wrapper: just the engine session ID to resume. */
export async function getResumableSessionId(
  sessionKey: string,
  agentName: string,
  model: string,
  engine: EngineId
): Promise<string | undefined> {
  return (await getResumableSession(sessionKey, agentName, model, engine))
    ?.engineSessionId;
}

/**
 * Take (return + remove) a session that exists but is no longer resumable
 * (idle past the window, model or engine changed): the caller can distill
 * it once, über den Motor der Session.
 * Returns undefined when there is no session or it is still resumable.
 */
export async function takeExpiredSession(
  sessionKey: string,
  agentName: string,
  model: string,
  engine: EngineId,
  sessionBinding?: string
): Promise<ExpiredSession | undefined> {
  try {
    const sessions = await load();
    const key = storageKey(sessionKey, agentName);
    const s = sessions[key];
    if (!s?.engineSessionId) return undefined;
    const maxTokens = sessionMaxContextTokens();
    const contextExpired = sessionContextExceeded(s, maxTokens);
    const stillValid =
      s.engine === engine &&
      s.model === model &&
      sessionBindingMatches(s, sessionBinding) &&
      (engine !== "agy" || validAgySessionId(s.engineSessionId)) &&
      Date.now() - s.lastActivity <= IDLE_HOURS * 3_600_000 && !contextExpired;
    if (stillValid) return undefined;
    delete sessions[key];
    await persist();
    const expirationReason = contextExpired && Date.now() - s.lastActivity <= SESSION_IDLE_MS ? "context" as const : undefined;
    if (expirationReason) console.info(`[session-context-switch] at=${Date.now()} last=${s.lastRequestContextTokens} max=${maxTokens}`);
    return { ...s, expirationReason, foreignSeen: s.foreignSeen || await conversationHasForeign(sessionKey) };
  } catch {
    return undefined;
  }
}

/** Nur der Turn-Start verbraucht den Aufschub, Status und Rückfragen lesen ihn unverändert. */
export async function consumeContextDeferral(session: BotSession): Promise<void> {
  if (!session.contextLimitDeferred) return;
  const sessions = await load();
  const stored = sessions[session.key];
  if (stored?.engineSessionId !== session.engineSessionId || stored.engine !== session.engine
    || stored.lastActivity !== session.lastActivity) return;
  sessions[session.key] = { ...stored, contextLimitDeferred: false };
  await persist();
}

/** All stored sessions under a session key (any agent). */
export async function getSessionsForKey(
  sessionKey: string
): Promise<BotSession[]> {
  try {
    const sessions = await load();
    const foreignSeen = await conversationHasForeign(sessionKey);
    return Object.entries(sessions)
      .filter(([k]) => k.startsWith(`${sessionKey}:`))
      .map(([, s]) => ({ ...s, foreignSeen: s.foreignSeen || foreignSeen }));
  } catch {
    return [];
  }
}

/**
 * All stored sessions (WebUI status, Issue #37). Unlike the other readers
 * this throws on an unreadable file, so the status can say "unknown"
 * instead of "0".
 */
export async function listStoredSessions(): Promise<BotSession[]> {
  return Object.values(await load());
}

/** Genau am Leerlauflimit ist die Session noch fortsetzbar, nach sieben Tagen tabu. */
export function isIdleDistillCandidate(session: BotSession, now: number, idleMs = SESSION_IDLE_MS): boolean {
  const age = now - session.lastActivity;
  return session.idleDistillChecked !== true && age > idleMs && age <= IDLE_DISTILL_MAX_AGE_MS;
}

/**
 * Entnimmt nur den unveränderten Eintrag aus listStoredSessions. Die letzte
 * Prüfung (laufender Turn, Motorsperre, Uhrzeit) und das Entnehmen erfolgen
 * ohne await dazwischen. Zu kurze Sessions bleiben dauerhaft als geprüft
 * liegen; ein neuer Turn ersetzt den Eintrag und damit den Prüfmerker.
 */
export async function takeIdleSession(
  expected: BotSession,
  options: { now(): number; canTake(sessionKey: string): boolean; shouldDistill(session: BotSession): boolean }
): Promise<BotSession | undefined> {
  const sessions = await load();
  const sessionKey = expected.key.slice(0, -(expected.agentName.length + 1));
  const foreignSeen = expected.foreignSeen || await conversationHasForeign(sessionKey);
  // Jeder gespeicherte Turn ersetzt das Objekt. Auch nach /new gilt ein alter Schnappschuss nie.
  if (sessions[expected.key] !== expected || !isIdleDistillCandidate(expected, options.now())
    || !options.canTake(sessionKey)) return undefined;
  if (!options.shouldDistill(expected)) {
    sessions[expected.key] = { ...expected, idleDistillChecked: true };
    await persist();
    return undefined;
  }
  delete sessions[expected.key];
  if (!await persist()) {
    // Ohne dauerhaft entnommenen Zeiger kein Modellaufruf; neue Turns nie überschreiben.
    if (!sessions[expected.key]) sessions[expected.key] = expected;
    return undefined;
  }
  return { ...expected, foreignSeen };
}

/**
 * Record a successful turn: bind the (possibly new) engine session ID to the
 * session key and bump activity. Returns true only when the pointer was
 * stored (file read and written); callers may promise a resume only then.
 * Mit epoch: nichts speichern, wenn der Schlüssel seitdem zurückgesetzt wurde.
 * Dieselbe Session heißt: gleicher Motor und gleiche Session-ID.
 * shownFactIds und shownKnowledgeIds: Fakten und Wissen nach diesem Turn; ohne Angabe
 * (Rückfrage-Antwort, Routine) bleibt bei derselben Session der alte Stand.
 * refutedPathSeen bleibt bei derselben Session erhalten; neue Sessions beginnen ohne Merker.
 */
export async function recordSessionTurn(
  sessionKey: string,
  agentName: string,
  model: string,
  engine: EngineId,
  engineSessionId: string,
  memoryWatermark = Date.now(),
  epoch?: number,
  shownFactIds?: string[],
  shownKnowledgeIds?: string[],
  refutedPathSeen?: boolean,
  sessionBinding?: string,
  context?: { lastRequestContextTokens?: number; timedOut?: boolean }
): Promise<boolean> {
  if (engine === "agy" && (!validAgyBinding(sessionBinding) || !validAgySessionId(engineSessionId))) return false;
  const recordEpoch = epoch ?? sessionEpoch(sessionKey);
  try {
    const foreignSeen = await conversationHasForeign(sessionKey);
    const sessions = await load();
    // Nach dem Laden ohne weiteres await prüfen und schreiben: ein /new
    // dazwischen zählt die Epoche vorher hoch oder löscht danach
    if (epoch !== undefined && sessionEpoch(sessionKey) !== epoch) return false;
    const key = storageKey(sessionKey, agentName);
    const existing = sessions[key];
    const now = Date.now();
    const sameSession = existing?.engine === engine && existing?.engineSessionId === engineSessionId
      && (engine !== "agy" || existing.sessionBinding === sessionBinding);
    const shown = shownFactIds ?? (sameSession ? existing.shownFactIds : undefined);
    const shownKnowledge = shownKnowledgeIds ?? (sameSession ? existing.shownKnowledgeIds : undefined);
    const lastRequestContextTokens = validContextTokens(context?.lastRequestContextTokens)
      ? context.lastRequestContextTokens : sameSession ? existing.lastRequestContextTokens : undefined;
    sessions[key] = {
      key,
      agentName,
      engine,
      engineSessionId,
      ...(engine === "agy" ? { sessionBinding } : {}),
      model,
      memoryWatermark,
      startedAt: sameSession ? existing.startedAt : now,
      lastActivity: now,
      messageCount: sameSession ? existing.messageCount + 1 : 1,
      foreignSeen: foreignSeen || (sameSession && !!existing.foreignSeen),
      ...((refutedPathSeen === true || (sameSession && existing.refutedPathSeen === true)) ? { refutedPathSeen: true } : {}),
      ...(shown ? { shownFactIds: shown } : {}),
      ...(shownKnowledge ? { shownKnowledgeIds: shownKnowledge } : {}),
      ...(lastRequestContextTokens !== undefined ? { lastRequestContextTokens } : {}),
      ...(context?.timedOut ? { contextLimitDeferred: true } : {}),
    };
    const saved = await persist();
    if (saved) await clearHandovers(sessionKey, agentName, recordEpoch);
    return saved;
  } catch (err) {
    console.error("[SessionManager] recordSessionTurn failed:", err);
    return false;
  }
}

/**
 * Reset sessions for a session key (manual /new, resume failure), gleich
 * welcher Motor. Without agentName, all agents' sessions under that key are reset and
 * running turns of that key no longer store their session (Epoche).
 */
export async function resetSession(
  sessionKey: string,
  agentName?: string,
  options: ResetSessionOptions = {}
): Promise<number> {
  // Vor dem ersten await, auch ohne gespeicherte Session: ein laufender
  // erster Turn des Schlüssels darf danach nichts mehr speichern
  if (!agentName) bumpEpoch(sessionKey);
  if (!agentName && !options.preserveHandover) {
    await clearHandovers(sessionKey);
  }
  try {
    const sessions = await load();
    const keys = agentName
      ? [storageKey(sessionKey, agentName)]
      : Object.keys(sessions).filter((k) => k.startsWith(`${sessionKey}:`));
    let reset = 0;
    for (const k of keys) {
      if (sessions[k]) {
        delete sessions[k];
        reset++;
      }
    }
    const saved = reset === 0 || await persist();
    if (saved && !agentName && !options.preserveHandover) await resetConversationOrigin(sessionKey);
    return reset;
  } catch {
    return 0;
  }
}

/**
 * Wie resetSession ohne Agent, wirft aber Lese- und Schreibfehler (WebUI,
 * Issue #29: Löschen eines Topics meldet ein unvollständiges Aufräumen).
 */
export async function resetSessionOrThrow(sessionKey: string, options: ResetSessionOptions = {}): Promise<number> {
  bumpEpoch(sessionKey);
  if (!options.preserveHandover) {
    await clearHandovers(sessionKey);
  }
  const sessions = await load();
  const keys = Object.keys(sessions).filter((k) => k.startsWith(`${sessionKey}:`));
  const removed = keys.map((k) => [k, sessions[k]] as const);
  for (const k of keys) delete sessions[k];
  try {
    if (keys.length) {
      await mkdir(dirname(sessionsFile), { recursive: true });
      await atomicWriteFile(sessionsFile, JSON.stringify(sessions, null, 2));
    }
  } catch (error) {
    for (const [k, v] of removed) if (!(k in sessions)) sessions[k] = v;
    throw error;
  }
  // Erst nach erfolgreichem Löschen freigeben, sonst bliebe der alte Kontext eigen.
  if (!options.preserveHandover) await resetConversationOrigin(sessionKey);
  return keys.length;
}

async function load() {
  if (cache) return cache;
  initialLoad ||= loadUncached().catch(error => { initialLoad = undefined; throw error; });
  return initialLoad;
}
