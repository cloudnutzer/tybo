/**
 * Telegram-Gespräche als zweite Quelle der WebUI (Issue #17): Direktchat und
 * Forum-Topics mit Name, Agent, letzter Aktivität und Verlauf. Geschrieben
 * wird über createTelegramChat in bot-turn.ts (Issue #19).
 *
 * Wie bot-turn.ts bindet nur src/bot.ts diese Datei ein; der Web-Server
 * kennt nur die Schnittstelle TelegramSource aus ./telegram. Alle Zugriffe
 * auf Namen, Zuordnung und Nachrichtenspeicher kommen als Abhängigkeiten
 * herein, damit Tests mit Attrappen auskommen.
 */

import { getTopicConfigChatIds, getTopicMappingForChat } from "../agents/base";
import { getStore, storeOr } from "../lib/store";
import { messageDisplayId } from "../lib/message-display-id";
import { onMessageSaved, type MessageSavedListener, type SavedMessageEvent } from "../lib/store/events";
import { sessionKeyFor } from "../lib/store/message-rules";
import type {
  DisplayOnlyHead,
  DisplayOnlyPageOptions,
  DisplayOnlyRow,
  HistoryOptions,
  HistoryRow,
  FilePageOptions,
  FileRow,
  TopicActivity,
  TopicActivityChanges,
} from "../lib/store/types";
import { dmChatId, telegramConfigured } from "../lib/channels";
import { getTopicNames } from "../lib/topic-names";
import { resolveGroupId } from "../lib/telegram-group";
export { resolveGroupId } from "../lib/telegram-group";
import { TopicStateStore, type TopicStateEntry } from "../lib/topic-state";
import { pickApiAttachments } from "./attachments";
import { toApiMessage } from "./chat";
import { isJobReport } from "../lib/store/message-rules";
import { isDisplayOnlyMetadata, pickNotice } from "./notice";
import { isChoiceId, pickReplyInfo } from "./store";
import {
  TELEGRAM_HISTORY_LIMIT,
  parseTelegramConversationId,
  telegramTopicConversationId,
  type TelegramApiMessage,
  type TelegramConversation,
  type TelegramConversationList,
  type TelegramConversationLookup,
  type TelegramLiveEvent,
  type TelegramLiveFeed,
  type TelegramSource,
  type TelegramTopicChangeEvent,
} from "./telegram";
import { activitySortKey, createActivityCache, isoOrNull, keyMs, preciseKey } from "./telegram-activity";
import { topicChanges, type TopicChangeListener } from "./topic-changes";

type Env = Record<string, string | undefined>;

/** Zeitraum, in dem die letzte Aktivität gesucht wird; älteres gilt als unbekannt (null) */
export const ACTIVITY_SINCE_DAYS = 60;
export const DM_TITLE = "Direktchat";
export const GENERAL_TITLE = "General";
export const FALLBACK_AGENT = "general";
/** Das Forum-Thema General hat in der Bot-API keine Thread-ID */
export const GENERAL_TOPIC_ID = 1;
/** metadata.channel der im Web geschriebenen Nachrichten (wie WEB_CHANNEL in bot-turn.ts) */
const WEB_CHANNEL = "web";

const AGENT_PATTERN = /^[a-z][a-z0-9_-]{0,31}$/;
/** Chat des Direktchats: Telegram-Nutzer-ID oder, ohne Telegram, "web" (WEB_DM_CHAT_ID, Issue #227) */
const USER_ID_PATTERN = /^(\d{1,20}|web)$/;
const TOPIC_KEY_PATTERN = /^[1-9]\d{0,9}$/;

export interface BotTelegramDeps {
  stableHistory?: boolean;
  /**
   * Chat des Direktchats: TELEGRAM_USER_ID, ohne Telegram "web" (Issue #227,
   * dmChatId aus src/lib/channels.ts); ohne gültige ID gibt es keinen Direktchat
   */
  userId?: string;
  /** Chat-ID der Forum-Gruppe, bei jedem Aufruf neu (topics.json wird live gelesen); null: nur Direktchat */
  groupId(): string | null;
  /** Topic-ID → Name (data/topic-names.json) */
  topicNames(): Promise<Record<string, string>>;
  /** Topic-ID → Agent für die Gruppe (config/topics.json) */
  topicMapping(chatId: string): Record<string, string>;
  history(chatId: string, topicId: number | null, options: HistoryOptions): Promise<HistoryRow[]>;
  filePage?(chatId: string, topicId: number | null, options: FilePageOptions): Promise<FileRow[]>;
  activity(chatId: string, sinceDays: number): Promise<TopicActivity[]>;
  /**
   * Aktivität ab einem Zeitpunkt, wirft bei Fehlern (Issue #684). Mit ihr
   * hält die Quelle die letzte Aktivität im Prozess und schreibt sie nur fort
   * (./telegram-activity); activity wird dann nicht mehr gerufen. Ohne sie
   * liest jede Liste über activity den ganzen Zeitraum.
   */
  activitySince?(chatId: string, since: string): Promise<TopicActivityChanges>;
  /** Aktuelle Zeit in Millisekunden für den gehaltenen Stand, Standard Date.now */
  now?(): number;
  /**
   * Topic-Zustand der Gruppe (Issue #29, data/topic-state.json): gelöschte
   * Topics fehlen immer, geschlossene tragen closed. Wirft der Zustand, zeigt
   * die Liste nur General, damit nichts Gelöschtes zurückkommt.
   */
  topicState?(chatId: string): Promise<Map<number, TopicStateEntry>>;
  /** Nie Nachrichtentexte oder Zugangsdaten übergeben */
  log?(message: string): void;
}

/**
 * Forum-Gruppe des laufenden Bots: .env und config/topics.json (live gelesen).
 * Ohne Telegram (Issue #227) keine: eine übrig gebliebene Konfiguration
 * aktiviert keine Topics.
 */
export function botGroupId(env: Env): string | null {
  if (!telegramConfigured(env)) return null;
  return resolveGroupId(env, getTopicConfigChatIds());
}

/** Topic-ID aus einem Session-Schlüssel der Gruppe; General (group:<id>) ist 1. */
function topicIdFromSessionKey(sessionKey: string, groupId: string): number | null {
  if (sessionKey === `group:${groupId}`) return GENERAL_TOPIC_ID;
  const prefix = `topic:${groupId}:`;
  if (!sessionKey.startsWith(prefix)) return null;
  const rest = sessionKey.slice(prefix.length);
  return TOPIC_KEY_PATTERN.test(rest) ? Number(rest) : null;
}

function compareTopics(a: TelegramConversation, b: TelegramConversation): number {
  if (a.lastActivity && b.lastActivity) {
    const ka = activitySortKey(a.lastActivity);
    const kb = activitySortKey(b.lastActivity);
    if (ka !== kb) return ka < kb ? 1 : -1;
  } else if (a.lastActivity) return -1;
  else if (b.lastActivity) return 1;
  return a.title.localeCompare(b.title, "de") || a.id.localeCompare(b.id);
}

/**
 * ID aus metadata.msgId: Telegram-Nachrichten-ID (Vertrag aus Issue #17),
 * web-<uuid> für im Browser geschriebene Nachrichten (Issue #19, dieselbe ID
 * wie in POST und SSE) oder die UUID, die saveMessage seit Issue #20 jeder
 * Nachricht gibt (dieselbe ID in SSE und Verlauf); sonst null
 */
function telegramMessageId(metadata: Record<string, unknown> | null): string | null {
  return messageDisplayId(metadata);
}

/**
 * Zeile aus dem Nachrichtenspeicher im Format der Web-Gespräche; nur erlaubte
 * Felder. Mit conversationId bekommen eigene Nachrichten ihre Anhänge
 * (Issue #72, metadata.attachments) samt Download-Adressen in diesem Gespräch;
 * der Text ist dann der im Browser geschriebene (metadata.webText), nicht
 * der für den Speicher um Anhang-Zeilen ergänzte.
 */
export function toTelegramApiMessage(row: HistoryRow, seen: Set<string> = new Set(), conversationId?: string): TelegramApiMessage | null {
  if (isJobReport(row.metadata)) return null;
  if (row.role !== "user" && row.role !== "assistant") return null;
  if (typeof row.content !== "string") return null;
  const createdAt = isoOrNull(row.created_at);
  if (!createdAt) return null;
  const metadata = row.metadata && typeof row.metadata === "object" ? row.metadata : null;
  let id = telegramMessageId(metadata);
  if (!id || seen.has(id)) id = `db-${row.id}`;
  seen.add(id);
  // Rückfrage (Issue #114/#115): metadata.choiceId nur bei Antworten und Meldungen, nur gültig;
  // den Zustand ergänzt der Server aus dem Register
  const choice = row.role === "assistant" && isChoiceId(metadata?.choiceId) ? { choiceId: metadata!.choiceId as string } : {};
  // Meldungen (Issue #47): nur display_only === true, nur geprüfte source und file, nie lokale Pfade
  const notice = pickNotice(metadata);
  if (notice) return toApiMessage({ id, role: "assistant", text: row.content, createdAt, ...notice, ...choice });
  if (row.role === "user" && conversationId) {
    const attachments = pickApiAttachments(metadata?.attachments, conversationId);
    if (attachments.length) {
      const text = typeof metadata?.webText === "string" ? metadata.webText : row.content;
      return toApiMessage({ id, role: "user", text, createdAt, attachments });
    }
  }
  // Sprechmodus (Issue #249): metadata.speech markiert die gesprochene Nachricht und die Antwort darauf
  const speech = metadata?.speech === true ? { speech: true as const } : {};
  // Telefonhörer (Issue #260): metadata.call markiert Äußerung und gesprochene Antwort
  const call = metadata?.call === true ? { call: true as const } : {};
  const via = row.role === "user" && metadata?.via === "app" ? { via: "app" as const } : {};
  // Agent, Modell und Dauer (Issue #22) nur bei Antworten und nur geprüft; ältere Zeilen haben sie nicht
  return toApiMessage({ id, role: row.role, text: row.content, createdAt, ...speech, ...call, ...via, ...(row.role === "assistant" ? { ...pickReplyInfo(metadata), ...choice } : {}) });
}

export function createTelegramSource(deps: BotTelegramDeps): TelegramSource {
  const log = deps.log ?? ((m: string) => console.log(`[web] ${m}`));
  const userId = deps.userId && USER_ID_PATTERN.test(deps.userId) ? deps.userId : null;

  // Letzte Aktivität (Issue #684): mit activitySince im Prozess gehalten und nur fortgeschrieben
  const cache = deps.activitySince
    ? createActivityCache({
        since: deps.activitySince,
        sinceDays: ACTIVITY_SINCE_DAYS,
        ...(deps.now ? { now: deps.now } : {}),
        onStale: e => log(`Telegram-Aktivität nicht aufgefrischt (${e instanceof Error ? e.name : typeof e}), es gilt der Stand von vorher`),
      })
    : null;
  /** Ohne activitySince: der zuletzt gelesene Stand je Chat, für das Nachschlagen ohne Abfrage */
  const lastRead = new Map<string, TopicActivity[]>();

  async function freshActivity(chatId: string): Promise<TopicActivity[]> {
    if (cache) return cache.fresh(chatId);
    const activity = await deps.activity(chatId, ACTIVITY_SINCE_DAYS);
    lastRead.set(chatId, activity);
    return activity;
  }

  function knownActivity(chatId: string): TopicActivity[] {
    return cache ? cache.known(chatId) : (lastRead.get(chatId) ?? []);
  }

  /**
   * Bestand mit letzter Aktivität. fresh nennt die Teile, deren Aktivität
   * vorher aufgefrischt wird; für die anderen gilt der bekannte Stand ohne Abfrage.
   */
  async function conversations(fresh: { dm: boolean; topics: boolean }, strict = false): Promise<TelegramConversationList> {
    let groupId: string | null = null;
    try {
      groupId = deps.groupId();
    } catch (error) {
      if (strict) throw error;
      log("Telegram-Gruppe nicht ermittelbar, nur Direktchat");
    }

    const safe = async <T>(what: string, fn: () => Promise<T> | T, fallback: T): Promise<T> => {
      try {
        return await fn();
      } catch (e) {
        if (strict) throw e;
        log(`Telegram-${what} nicht lesbar (${e instanceof Error ? e.name : typeof e})`);
        return fallback;
      }
    };
    const noMap: Record<string, string> = {};
    const noActivity: TopicActivity[] = [];
    const activityOf = (chatId: string, refresh: boolean) =>
      refresh ? safe("Aktivität", () => freshActivity(chatId), noActivity) : safe("Aktivität", () => knownActivity(chatId), noActivity);
    const [names, mapping, groupActivity, dmActivity] = await Promise.all([
      groupId ? safe("Namen", () => deps.topicNames(), noMap) : noMap,
      groupId ? safe("Zuordnung", () => deps.topicMapping(groupId!), noMap) : noMap,
      groupId ? activityOf(groupId, fresh.topics) : noActivity,
      userId ? activityOf(userId, fresh.dm) : noActivity,
    ]);

    let dm: TelegramConversation | null = null;
    if (userId) {
      const key = sessionKeyFor(userId, null);
      dm = {
        id: "dm",
        title: DM_TITLE,
        agent: FALLBACK_AGENT,
        lastActivity: isoOrNull(dmActivity.find(a => a.sessionKey === key)?.lastActivity),
      };
    }

    let states = new Map<number, TopicStateEntry>();
    let statesUnreadable = false;
    if (groupId && deps.topicState) {
      try {
        states = await deps.topicState(groupId);
      } catch (e) {
        if (strict) throw e;
        statesUnreadable = true;
        log(`Topic-Zustand nicht lesbar (${e instanceof Error ? e.name : typeof e}), nur General`);
      }
    }

    const topics: TelegramConversation[] = [];
    if (groupId) {
      // Bestand: General, alle benannten, alle zugeordneten und alle mit Aktivität
      const lastActivity = new Map<number, string | null>([[GENERAL_TOPIC_ID, null]]);
      for (const key of [...Object.keys(names), ...Object.keys(mapping)]) {
        if (TOPIC_KEY_PATTERN.test(key) && !lastActivity.has(Number(key))) lastActivity.set(Number(key), null);
      }
      for (const a of groupActivity) {
        const topicId = topicIdFromSessionKey(a.sessionKey, groupId);
        if (topicId !== null && !lastActivity.get(topicId)) lastActivity.set(topicId, isoOrNull(a.lastActivity));
      }
      for (const [topicId, activity] of lastActivity) {
        const isGeneral = topicId === GENERAL_TOPIC_ID;
        const state = states.get(topicId);
        // Gelöscht bleibt gelöscht, auch bei Aktivität, Name oder Zuordnung
        if (!isGeneral && (statesUnreadable || state?.deleted)) continue;
        const key = String(topicId);
        const raw = typeof names[key] === "string" ? names[key] : "";
        const name = raw.trim();
        const agent = mapping[key];
        topics.push({
          id: telegramTopicConversationId(topicId),
          title: name || (topicId === GENERAL_TOPIC_ID ? GENERAL_TITLE : `Topic ${topicId}`),
          agent: typeof agent === "string" && AGENT_PATTERN.test(agent) ? agent : FALLBACK_AGENT,
          lastActivity: activity,
          ...(!isGeneral && state?.closed ? { closed: true as const } : {}),
          ...(name && raw !== name ? { exactTitle: raw } : {}),
        });
      }
      topics.sort(compareTopics);
    }
    return { dm, topics };
  }

  function listConversations(): Promise<TelegramConversationList> {
    return conversations({ dm: true, topics: true });
  }

  /**
   * Einzelnes Nachschlagen (Issue #684): frischt höchstens die Aktivität des
   * einen Chats auf, zu dem das Gespräch gehört; mit activity: false gar keine.
   */
  async function getConversation(id: string, lookup: TelegramConversationLookup = {}): Promise<TelegramConversation | null> {
    const ref = parseTelegramConversationId(id);
    if (!ref) return null;
    const wanted = lookup.activity !== false;
    const list = await conversations({ dm: wanted && ref.kind === "dm", topics: wanted && ref.kind === "topic" }, lookup.strict);
    return ref.kind === "dm" ? list.dm : (list.topics.find(t => t.id === id) ?? null);
  }

  return {
    listConversations,
    groupChatId: () => deps.groupId(),
    getConversation,
    async filePage(id, options) {
      const ref = parseTelegramConversationId(id);
      if (!ref || !(await getConversation(id, { activity: false, strict: true }))) return null;
      const chatId = ref.kind === "dm" ? userId : deps.groupId();
      if (!chatId) return null;
      if (!deps.filePage) throw new Error("Dateiverzeichnis nicht eingerichtet");
      const topicId = ref.kind === "topic" && ref.topicId !== GENERAL_TOPIC_ID ? ref.topicId : null;
      const rows = await deps.filePage(chatId, topicId, options);
      return rows.map(row => ({ id: String(row.id), messageId: messageDisplayId(row.metadata) ?? `db-${row.id}`,
        createdAt: row.created_at, role: row.role, metadata: row.metadata }));
    },
    async history(id: string, before?: string) {
      const ref = parseTelegramConversationId(id);
      // Nur: gibt es das Gespräch? Die letzte Aktivität braucht der Verlauf nicht
      if (!ref || !(await getConversation(id, { activity: false }))) return null;
      let chatId: string | null;
      let topicId: number | null = null;
      if (ref.kind === "dm") {
        chatId = userId;
      } else {
        try {
          chatId = deps.groupId();
        } catch {
          chatId = null;
        }
        // General liegt als group:<chatId> (topicId null), nicht als topic:<chatId>:1
        topicId = ref.topicId === GENERAL_TOPIC_ID ? null : ref.topicId;
      }
      if (!chatId) return null;
      // Eine Zeile mehr lesen: zeigt, ob es noch ältere gibt. Lesefehler wirft
      // weiter statt leerer Liste: der Server meldet 503, Browser und tybo versuchen es erneut
      const [beforeAt, beforeId] = before?.split("|") ?? [];
      const rows = await deps.history(chatId, topicId, { limit: TELEGRAM_HISTORY_LIMIT + 1, before: beforeAt,
        ...(beforeId ? { beforeId } : {}), ...(deps.stableHistory ? { stable: true } : {}) });
      const hasMore = rows.length > TELEGRAM_HISTORY_LIMIT;
      const seen = new Set<string>();
      const messages = rows
        .slice(hasMore ? rows.length - TELEGRAM_HISTORY_LIMIT : 0)
        .map(row => toTelegramApiMessage(row, seen, id))
        .filter((m): m is TelegramApiMessage => m !== null);
      return { messages, hasMore };
    },
  };
}

/**
 * Telegram-Gespräch einer gespeicherten Nachricht (Issue #20), nur für die
 * konfigurierte Nutzer- und Gruppen-ID: Direktchat ohne Topic ist "dm", die
 * Gruppe ohne Topic (oder Topic 1) "topic-1", sonst "topic-<n>". Fremde
 * Chats und unerwartete topicId-Werte ergeben null.
 */
export function liveConversationId(
  event: Pick<SavedMessageEvent, "chatId" | "metadata">,
  userId: string | null,
  groupId: string | null
): string | null {
  const raw = event.metadata?.topicId;
  let topicId: number | null = null;
  if (raw !== undefined && raw !== null) {
    if (typeof raw !== "number" || !Number.isSafeInteger(raw) || raw < 1) return null;
    topicId = raw;
  }
  if (userId && event.chatId === userId) return topicId === null ? "dm" : null;
  if (groupId && event.chatId === groupId) {
    const id = telegramTopicConversationId(topicId ?? GENERAL_TOPIC_ID);
    return parseTelegramConversationId(id) ? id : null;
  }
  return null;
}

/**
 * Abholen von Meldungen anderer Prozesse (Issue #47, Entscheidung 0006):
 * Pipeline, Briefing oder `bun run notify` speichern ohne den Hook dieses
 * Prozesses. Beide Abfragen werfen bei Fehlern (siehe src/lib/supabase.ts).
 */
export interface DisplayOnlyPollDeps {
  /** created_at der jüngsten Meldung dieser Chats, null ohne Meldung */
  latestAt(chatIds: string[]): Promise<string | null>;
  /**
   * Meldungen dieser Chats mit vollem Inhalt, älteste zuerst (created_at,
   * dann id). Nur nötig ohne heads und rows.
   */
  page?(chatIds: string[], options: DisplayOnlyPageOptions): Promise<DisplayOnlyRow[]>;
  /**
   * Sparsamer Weg (Issue #684), beide zusammen: heads liefert dieselbe Seite
   * wie page, aber nur id und created_at; rows die vollen Zeilen zu Zeilen-IDs
   * daraus, in beliebiger Reihenfolge. Die Abfrage lädt Text und Metadaten
   * dann nur für Meldungen, die sie noch nicht gesehen hat.
   */
  heads?(chatIds: string[], options: DisplayOnlyPageOptions): Promise<DisplayOnlyHead[]>;
  rows?(chatIds: string[], ids: string[]): Promise<DisplayOnlyRow[]>;
  /** Abstand der Abfragen, Standard 15 Sekunden */
  intervalMs?: number;
  /**
   * Zeitgeber: ruft fn alle ms Millisekunden, gibt das Anhalten zurück.
   * Standard setInterval; Tests schalten eine eigene Uhr weiter.
   */
  every?(ms: number, fn: () => Promise<void>): () => void;
  /** Aktuelle Zeit als ISO-Zeitpunkt, Standard die Uhr des Macs; Tests nehmen die Datenbank-Uhr */
  now?(): string;
}

export interface TelegramLiveDeps {
  /** Chat des Direktchats wie in BotTelegramDeps (TELEGRAM_USER_ID oder "web") */
  userId?: string;
  /** Wie in BotTelegramDeps, bei jedem Ereignis neu gelesen */
  groupId(): string | null;
  /** In bot.ts onMessageSaved aus src/lib/store/events.ts; gibt die Abmeldung zurück */
  onMessageSaved(listener: MessageSavedListener): () => void;
  /** Wie in BotTelegramDeps: Ereignisse gelöschter Topics werden verworfen (Issue #29) */
  topicState?(chatId: string): Promise<Map<number, TopicStateEntry>>;
  /** In bot.ts topicChanges.on aus ./topic-changes (Issue #32); gibt die Abmeldung zurück */
  onTopicChanged?(listener: TopicChangeListener): () => void;
  /** Meldungen anderer Prozesse abholen (Issue #47); ohne sie nur Meldungen dieses Prozesses */
  displayOnly?: DisplayOnlyPollDeps;
  /** Nie Nachrichtentexte oder Zugangsdaten übergeben */
  log?(message: string): void;
}

export const DISPLAY_ONLY_POLL_MS = 15_000;
/**
 * Rückblick jeder Abfrage hinter die jüngste gesehene Meldung: Supabase
 * vergibt created_at beim Beginn der Transaktion, eine etwas früher
 * begonnene Zeile kann also nach einer späteren sichtbar werden.
 */
export const DISPLAY_ONLY_LOOKBACK_MS = 60_000;
export const DISPLAY_ONLY_PAGE_SIZE = 100;
/** Höchstens so viele Seiten pro Abfrage; der Rest folgt bei der nächsten */
const DISPLAY_ONLY_MAX_PAGES = 10;
/** So viele gemeldete msgIds merkt sich der Feed für die Entdopplung */
const DELIVERED_LIMIT = 5000;
/** So viele Meldungen mit unlesbarem Topic-Zustand hält die Abfrage für einen neuen Versuch */
const RETRY_LIMIT = 1000;

/** Kennung für die Entdopplung: metadata.msgId (vergibt saveMessageWith immer) */
function dedupKey(metadata: Record<string, unknown> | null | undefined): string | null {
  const v = metadata?.msgId;
  return typeof v === "string" && v ? v : typeof v === "number" ? String(v) : null;
}

/**
 * Gespeicherte Nachrichten als Live-Ereignisse für die WebUI. Im Web
 * geschriebene (channel "web") liefern nur die Aktivität, ihren Inhalt kennt
 * der Browser schon. Die Nachricht hat genau die Felder des Verlaufs
 * (toTelegramApiMessage, Antworten mit serverseitig gerendertem HTML) und
 * dieselbe ID wie beim Nachladen (metadata.msgId).
 *
 * Meldungen (Issue #47) kommen auf zwei Wegen: über den Hook, wenn dieser
 * Prozess sie gespeichert hat, und über die Abfrage alle 15 Sekunden, wenn
 * ein anderer Prozess es war. Ein gemeinsamer Hook und ein gemeinsamer
 * Zeitgeber für alle Zuhörer, gestartet mit dem ersten und angehalten mit dem
 * letzten. Jede Meldung (metadata.msgId) wird genau einmal gemeldet, als
 * Nachricht und als Aktivität, egal welcher Weg sie zuerst sieht.
 */
export function createTelegramLiveFeed(deps: TelegramLiveDeps): TelegramLiveFeed {
  const log = deps.log ?? ((m: string) => console.log(`[web] ${m}`));
  const userId = deps.userId && USER_ID_PATTERN.test(deps.userId) ? deps.userId : null;
  const listeners = new Set<(event: TelegramLiveEvent) => void>();
  let stopHook: (() => void) | null = null;
  let stopPoll: (() => void) | null = null;
  let flushPoll: (() => Promise<boolean>) | undefined;
  /** Schon gemeldete Meldungen (msgId), älteste zuerst */
  const delivered = new Set<string>();
  /** Meldungen (msgId), deren Topic-Zustand gerade geprüft wird; Ergebnis wie handleSaved */
  const inFlight = new Map<string, Promise<boolean>>();

  function currentGroupId(): string | null {
    try {
      return deps.groupId();
    } catch {
      return null;
    }
  }

  /** Ereignis und, bei echten Topics der Gruppe, die zu prüfende Topic-ID (gelöscht?) */
  function toLiveEvent(event: SavedMessageEvent): { live: TelegramLiveEvent; check: { groupId: string; topicId: number } | null } | null {
    if (event.role !== "user" && event.role !== "assistant") return null;
    const groupId = currentGroupId();
    const conversationId = liveConversationId(event, userId, groupId);
    if (!conversationId) return null;
    const ref = parseTelegramConversationId(conversationId);
    const check = groupId && ref?.kind === "topic" && ref.topicId !== GENERAL_TOPIC_ID ? { groupId, topicId: ref.topicId } : null;
    const live = buildLive(event, conversationId);
    return live ? { live, check } : null;
  }

  function buildLive(event: SavedMessageEvent, conversationId: string): TelegramLiveEvent | null {
    const at = isoOrNull(event.createdAt);
    if (!at) return null;
    if (event.metadata?.channel === WEB_CHANNEL) return { conversationId, at };
    const metadata = event.metadata && typeof event.metadata === "object" ? event.metadata : null;
    const id = telegramMessageId(metadata);
    if (!id) return { conversationId, at };
    const message = toTelegramApiMessage({ id, created_at: at, role: event.role, content: event.content, metadata }, new Set(), conversationId);
    return message ? { conversationId, at, message } : { conversationId, at };
  }

  /**
   * Gelöschte Topics verwerfen; unlesbarer Zustand: nicht melden, lieber als
   * ein gelöschtes zurückzubringen. true: erledigt (gemeldet oder gelöscht),
   * false: Zustand nicht lesbar, nichts gemeldet.
   */
  function unlessDeleted(check: { groupId: string; topicId: number } | null, deliver: () => void, what: string): boolean | Promise<boolean> {
    if (!check || !deps.topicState) {
      deliver();
      return true;
    }
    return deps.topicState(check.groupId).then(
      states => {
        if (!states.get(check.topicId)?.deleted) deliver();
        return true;
      },
      e => {
        log(`${what} nicht gemeldet, Topic-Zustand nicht lesbar (${e instanceof Error ? e.name : typeof e})`);
        return false;
      }
    );
  }

  function broadcast(live: TelegramLiveEvent): void {
    for (const listener of [...listeners]) {
      try {
        listener(live);
      } catch (e) {
        log(`Live-Zuhörer fehlgeschlagen (${e instanceof Error ? e.name : typeof e})`);
      }
    }
  }

  function markDelivered(key: string): void {
    delivered.add(key);
    if (delivered.size > DELIVERED_LIMIT) delivered.delete(delivered.values().next().value!);
  }

  /**
   * Meldet eine gespeicherte Nachricht. Meldungen (msgId) höchstens einmal:
   * gemerkt wird erst, wenn sie erledigt ist; läuft dieselbe gerade auf dem
   * anderen Weg, wird deren Ergebnis abgewartet. true: erledigt, false: Topic-
   * Zustand nicht lesbar, ein späterer Versuch darf sie noch melden.
   */
  function handleSaved(event: SavedMessageEvent): boolean | Promise<boolean> {
    let key: string | null;
    let result: ReturnType<typeof toLiveEvent>;
    try {
      key = isDisplayOnlyMetadata(event.metadata) ? dedupKey(event.metadata) : null;
      if (key) {
        if (delivered.has(key)) return true;
        const pending = inFlight.get(key);
        if (pending) return pending.then(done => done || handleSaved(event));
      }
      result = toLiveEvent(event);
    } catch (e) {
      log(`Live-Nachricht nicht zuordenbar (${e instanceof Error ? e.name : typeof e})`);
      return true;
    }
    if (!result) return true;
    const { live, check } = result;
    const outcome = unlessDeleted(check, () => broadcast(live), "Live-Nachricht");
    if (!key) return outcome;
    const dedup = key;
    if (outcome === true) {
      markDelivered(dedup);
      return true;
    }
    if (outcome === false) return false;
    const pending = outcome.then(done => {
      if (done) markDelivered(dedup);
      return done;
    });
    inFlight.set(dedup, pending);
    void pending.finally(() => {
      if (inFlight.get(dedup) === pending) inFlight.delete(dedup);
    });
    return pending;
  }

  function startPolling(poll: DisplayOnlyPollDeps): () => void {
    const lean = poll.heads && poll.rows ? { heads: poll.heads, rows: poll.rows } : null;
    const fullPage = poll.page;
    if (!lean && !fullPage) throw new Error("Meldungen brauchen page oder heads und rows");
    /** Zeitpunkt, ab dem die WebUI Meldungen live erwartet (preciseKey) */
    const startKey = preciseKey(poll.now ? poll.now() : new Date().toISOString());
    /**
     * Grenze für alte Meldungen, einmal ermittelt und dann behalten: jüngste
     * Meldung laut Datenbank, höchstens der Startzeitpunkt. Was danach
     * gespeichert wird, gilt als neu, auch wenn die erste Abfrage erst später
     * gelingt. undefined: noch nicht ermittelt, null: keine Meldung vorhanden.
     */
    let baseline: string | null | undefined;
    /** Jüngste gesehene Meldung (preciseKey); null: noch keine */
    let watermark: string | null = null;
    /** Nach dem ersten vollständigen Durchlauf (alle Seiten): ältere Meldungen gelten als bekannt */
    let primed = false;
    /** Zeilen-IDs der Meldungen im Rückblick-Fenster → Millisekunden */
    const seenRows = new Map<string, number>();
    /** Meldungen mit unlesbarem Topic-Zustand (Zeilen-ID → Ereignis), älteste zuerst */
    const retryRows = new Map<string, SavedMessageEvent>();
    /** Nächste Seite, wenn die letzte Abfrage beim Seitenlimit aufhörte */
    let resumeAfter: { createdAt: string; id: string } | null = null;
    let running: Promise<void> | null = null;
    let failing = false;
    let stopped = false;

    async function pass(): Promise<void> {
      const groupId = currentGroupId();
      const chatIds = [userId, groupId].filter((c): c is string => !!c);
      if (chatIds.length === 0) return;
      // Startstand: alles bis zur jüngsten Meldung ist schon im Verlauf
      if (baseline === undefined) {
        const latest = await poll.latestAt(chatIds);
        const key = latest ? preciseKey(latest) : null;
        if (latest && !key) throw new Error("ungültiger Zeitpunkt");
        baseline = key && startKey && startKey < key ? startKey : key;
        if (baseline && (!watermark || baseline > watermark)) watermark = baseline;
      }
      // Bis alle Seiten der Initialisierung gelesen sind, bleiben ältere Meldungen still
      const silentUpTo = primed ? null : baseline;
      // Meldungen, deren Topic-Zustand zuletzt nicht lesbar war
      for (const [rowId, event] of [...retryRows]) {
        if (stopped) return;
        if (await handleSaved(event)) retryRows.delete(rowId);
      }
      const since = watermark ? new Date(keyMs(watermark) - DISPLAY_ONLY_LOOKBACK_MS).toISOString() : undefined;
      let after = resumeAfter;
      resumeAfter = null;
      for (let pageNo = 0; pageNo < DISPLAY_ONLY_MAX_PAGES && !stopped; pageNo++) {
        const options: DisplayOnlyPageOptions = { ...(since ? { since } : {}), ...(after ? { after } : {}), limit: DISPLAY_ONLY_PAGE_SIZE };
        const rows: DisplayOnlyHead[] = lean ? await lean.heads(chatIds, options) : await fullPage!(chatIds, options);
        const heads: { rowId: string; key: string; createdAt: string }[] = [];
        for (const row of rows) {
          const rowId = String(row?.id ?? "");
          const key = typeof row?.created_at === "string" ? preciseKey(row.created_at) : null;
          if (rowId && key) heads.push({ rowId, key, createdAt: row.created_at });
        }
        // Inhalt nur für Meldungen, die gleich gemeldet werden könnten: noch nicht gesehen und
        // nicht still. Erst danach ändert sich der Stand; scheitert das Laden, versucht es
        // die nächste Abfrage mit denselben Zeilen erneut
        const full = new Map<string, DisplayOnlyRow>();
        if (lean) {
          const wanted = heads.filter(h => !seenRows.has(h.rowId) && !(silentUpTo && h.key <= silentUpTo)).map(h => h.rowId);
          if (wanted.length > 0) for (const row of await lean.rows(chatIds, wanted)) full.set(String(row?.id ?? ""), row);
        } else {
          for (const row of rows as DisplayOnlyRow[]) full.set(String(row?.id ?? ""), row);
        }
        for (const { rowId, key, createdAt } of heads) {
          after = { createdAt, id: rowId };
          if (seenRows.has(rowId)) continue;
          seenRows.set(rowId, keyMs(key));
          if (!watermark || key > watermark) watermark = key;
          if (silentUpTo && key <= silentUpTo) continue;
          // Zwischen beiden Abfragen gelöscht: nichts zu melden
          const row = full.get(rowId);
          if (!row) continue;
          if (row.role !== "user" && row.role !== "assistant") continue;
          if (typeof row.chat_id !== "string" || typeof row.content !== "string") continue;
          const metadata = row.metadata && typeof row.metadata === "object" ? row.metadata : {};
          if (!isDisplayOnlyMetadata(metadata)) continue;
          const event: SavedMessageEvent = { chatId: row.chat_id, role: row.role, content: row.content, metadata, createdAt };
          if (await handleSaved(event)) continue;
          retryRows.set(rowId, event);
          if (retryRows.size > RETRY_LIMIT) {
            retryRows.delete(retryRows.keys().next().value!);
            log("Meldung aufgegeben, Topic-Zustand zu lange nicht lesbar");
          }
        }
        if (rows.length < DISPLAY_ONLY_PAGE_SIZE) {
          after = null;
          break;
        }
        if (pageNo === DISPLAY_ONLY_MAX_PAGES - 1) resumeAfter = after;
      }
      if (!resumeAfter && !stopped) primed = true;
      if (watermark) {
        const oldest = keyMs(watermark) - 2 * DISPLAY_ONLY_LOOKBACK_MS;
        for (const [id, ms] of seenRows) if (ms < oldest) seenRows.delete(id);
      }
    }

    /** Eine Abfrage zur Zeit; überschneidet sich der Zeitgeber, zählt die laufende */
    function tick(): Promise<void> {
      if (stopped) return Promise.resolve();
      if (running) return running;
      running = pass()
        .then(
          () => {
            if (failing) log("Meldungen werden wieder abgeholt");
            failing = false;
          },
          e => {
            // Stand bleibt, die nächste Abfrage versucht es erneut; nur einmal pro Störung loggen
            if (!failing) log(`Meldungen nicht abrufbar (${e instanceof Error ? e.name : typeof e})`);
            failing = true;
          }
        )
        .finally(() => {
          running = null;
        });
      return running;
    }

    const every =
      poll.every ??
      ((ms: number, fn: () => Promise<void>) => {
        const timer = setInterval(() => void fn(), ms);
        (timer as { unref?: () => void }).unref?.();
        return () => clearInterval(timer);
      });
    const stopTimer = every(poll.intervalMs ?? DISPLAY_ONLY_POLL_MS, tick);
    // Sofort den Startstand holen, damit die erste echte Abfrage nur Neues meldet
    void tick();
    flushPoll = async () => {
      await running;
      await tick();
      return !stopped && !failing && !resumeAfter && retryRows.size === 0;
    };
    return () => {
      stopped = true;
      stopTimer();
    };
  }

  function start(): void {
    stopHook = deps.onMessageSaved(event => {
      const outcome = handleSaved(event);
      return typeof outcome === "boolean" ? undefined : outcome.then(() => undefined);
    });
    if (deps.displayOnly) {
      try {
        stopPoll = startPolling(deps.displayOnly);
      } catch (e) {
        log(`Meldungen anderer Prozesse nicht verfügbar (${e instanceof Error ? e.name : typeof e})`);
      }
    }
  }

  function stop(): void {
    stopHook?.();
    stopHook = null;
    stopPoll?.();
    stopPoll = null;
    flushPoll = undefined;
  }

  const feed: TelegramLiveFeed = {
    flush: async () => flushPoll ? flushPoll() : true,
    subscribe(listener) {
      listeners.add(listener);
      if (listeners.size === 1) {
        try {
          start();
        } catch (e) {
          listeners.delete(listener);
          stop();
          throw e;
        }
      }
      let active = true;
      return () => {
        if (!active) return;
        active = false;
        listeners.delete(listener);
        if (listeners.size === 0) stop();
      };
    },
  };
  const onTopicChanged = deps.onTopicChanged;
  if (onTopicChanged) {
    // Nur Topics der aktuellen Forum-Gruppe; General hat keinen Namen aus Telegram
    feed.subscribeTopicChanges = listener =>
      onTopicChanged(change => {
        const groupId = currentGroupId();
        if (!groupId || change.chatId !== groupId || change.topicId === GENERAL_TOPIC_ID) return;
        const conversationId = telegramTopicConversationId(change.topicId);
        if (!parseTelegramConversationId(conversationId)) return;
        const event: TelegramTopicChangeEvent = { conversationId };
        void unlessDeleted({ groupId, topicId: change.topicId }, () => listener(event), "Topic-Änderung");
      });
  }
  return feed;
}

/**
 * Topic-Zustand (data/topic-state.json, Issue #29): eine Instanz für Quelle,
 * Live-Feed und Verwaltung (bot-topics.ts), damit alle dasselbe sehen.
 */
export const botTopicState = new TopicStateStore();

/** Echte Live-Quelle für src/bot.ts: Nachrichten aus saveMessage und Meldungen anderer Prozesse */
export function createBotTelegramLive(env: Env, log?: (message: string) => void): TelegramLiveFeed {
  return createTelegramLiveFeed({
    userId: dmChatId(env),
    groupId: () => botGroupId(env),
    onMessageSaved,
    topicState: chatId => botTopicState.forChat(chatId),
    onTopicChanged: topicChanges.on,
    // Meldungen anderer Prozesse (Pipeline, Briefing, notify) alle 15 Sekunden (Issue #47)
    // Erst nur id und created_at, der Inhalt nur für neue Meldungen (Issue #684)
    displayOnly: {
      latestAt: chatIds => storeOr(null, store => store.messages.latestDisplayOnlyAt(chatIds)),
      heads: (chatIds, options) => storeOr([], store => store.messages.displayOnlyHeads(chatIds, options)),
      rows: (chatIds, ids) => storeOr([], store => store.messages.displayOnlyRows(chatIds, ids)),
    },
    log,
  });
}

/** Echte Quelle für src/bot.ts: Nachrichten aus dem Store (src/lib/store), Namen und Zuordnung aus data/ und config/. */
export function createBotTelegram(env: Env, log?: (message: string) => void): TelegramSource {
  return createTelegramSource({
    stableHistory: true,
    userId: dmChatId(env),
    groupId: () => botGroupId(env),
    topicNames: getTopicNames,
    topicMapping: getTopicMappingForChat,
    history: (chatId, topicId, options) => storeOr([], store => store.messages.history(chatId, topicId, options)),
    filePage: (chatId, topicId, options) => getStore().messages.filePage(chatId, topicId, options),
    activity: (chatId, sinceDays) => storeOr([], store => store.messages.topicActivity(chatId, sinceDays)),
    activitySince: (chatId, since) => storeOr({ activity: [], truncated: false }, store => store.messages.topicActivitySince(chatId, since)),
    topicState: chatId => botTopicState.forChat(chatId),
    log,
  });
}
