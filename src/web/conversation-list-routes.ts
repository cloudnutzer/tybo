/** Gesprächsliste und Neuanlage mit der bestehenden Motor- und Topic-Abfrage. */
import { AGENT_NAME_PATTERN, DEFAULT_AGENT } from "./agents";
import type { ChatHub } from "./chat";
import { conversationEngines, ENGINE_PREVIEW_WAIT_MS, type ConversationEngineChoice, type ConversationEngineStage, type EnginePort } from "./engines";
import { TEXT as TOPIC_TEXT, type TopicManager } from "./topics";
import type { ConversationStore } from "./store";
import type { TelegramConversationList, TelegramSource } from "./telegram";
import { errorName, json, methodNotAllowed, parseObject, type RouteRequest } from "./route-http";
import { ACTIVITY_STREAM } from "./topic-routes";

interface ListPorts {
  engines?: EnginePort;
  telegram?: Pick<TelegramSource, "groupChatId">;
  topics?: Pick<TopicManager, "create">;
  telegramConfigured?: boolean;
  storeBackend?: "file" | "supabase";
}

export function createConversationListRoutes({ deps, store, telegramHub, agentNames, listTelegram, log }: {
  deps: ListPorts;
  store: Pick<ConversationStore, "listConversations" | "createConversation">;
  telegramHub: Pick<ChatHub, "publishEngineChange">;
  agentNames: Pick<ReadonlySet<string>, "has">;
  listTelegram: () => Promise<TelegramConversationList>;
  log: (message: string) => void;
}) {
  /** Ein Snapshot für Direktchat, Topics und Web-Gespräche; kalte Prüfungen halten die Liste nicht auf. */
  async function conversationEngineData(list: { id: string; agent: string }[]) {
    const port = deps.engines;
    const entries: Record<string, { engine?: string; engineStage?: ConversationEngineStage; engineChoices?: ConversationEngineChoice[] }> = {};
    if (!port) return { entries };
    try {
      const snapshot = port.conversationSnapshot?.(list);
      const engines = snapshot?.engines ?? conversationEngines(port, list);
      for (const c of list) entries[c.id] = { engine: engines[c.id] };
      const engine = { default: snapshot?.default ?? port.standard().engine, timeZone: snapshot?.timeZone ?? port.timeZone() };
      if (snapshot) {
        let timedOut = false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const stages = snapshot.stages.catch(e => {
          log(`Motor-Vorschau nicht ermittelbar (${errorName(e)})`);
          return undefined;
        });
        try {
          const choices = snapshot.choices?.catch(e => {
            log(`Motor-Auswahl nicht ermittelbar (${errorName(e)})`);
            return undefined;
          });
          const complete = Promise.all([stages, choices]).then(result => {
            // Nach einer kalten Prüfung holt der Browser beide Teile gemeinsam neu.
            if (timedOut) telegramHub.publishEngineChange(ACTIVITY_STREAM);
            return result;
          });
          const result = await Promise.race([complete, new Promise<undefined>(resolve => {
            timer = setTimeout(() => { timedOut = true; resolve(undefined); }, ENGINE_PREVIEW_WAIT_MS);
          })]);
          if (result) for (const c of list) {
            if (result[0]?.[c.id]) entries[c.id].engineStage = result[0][c.id];
            if (result[1]?.[c.id]) entries[c.id].engineChoices = result[1][c.id];
          }
        } finally {
          clearTimeout(timer);
        }
      }
      return { entries, engine };
    } catch (e) {
      log(`Motor je Gespräch nicht ermittelbar (${errorName(e)})`);
      try {
        const engines = conversationEngines(port, list);
        for (const c of list) entries[c.id] = { engine: engines[c.id] };
        return { entries, engine: { default: port.standard().engine, timeZone: port.timeZone() } };
      } catch { return { entries }; }
    }
  }

  function groupChatId(): string | null {
    try {
      const id = deps.telegram?.groupChatId?.();
      return typeof id === "string" && id ? id : null;
    } catch {
      return null;
    }
  }

  async function handle({ method, body }: Pick<RouteRequest, "method" | "body">): Promise<Response> {
    if (method === "GET") {
      const listed = await listTelegram();
      const conversations = await store.listConversations();
      const { entries, engine } = await conversationEngineData([
        ...(listed.dm ? [listed.dm] : []), ...listed.topics, ...conversations,
      ]);
      const withEngine = <T extends { id: string }>(c: T) => ({ ...c, ...entries[c.id] });
      const telegram: TelegramConversationList & { chatId?: string } = {
        dm: listed.dm ? withEngine(listed.dm) : null,
        topics: listed.topics.map(withEngine),
      };
      // Chat-ID der Forum-Gruppe, nur wenn bekannt: Topic-Namen in der Löschvorschau (Issue #51)
      const chatId = groupChatId();
      return json({
        conversations: conversations.map(withEngine),
        telegramConfigured: deps.telegramConfigured === true,
        storeBackend: deps.storeBackend ?? "file",
        telegram: chatId ? { ...telegram, chatId } : telegram,
        ...(engine ? { engine } : {}),
      });
    }
    if (method !== "POST") return methodNotAllowed("GET, POST");
    let agent: unknown = DEFAULT_AGENT;
    if (body.trim()) {
      const parsed = parseObject(body);
      if (!parsed) return json({ error: "Ungültige Anfrage" }, 400);
      if (parsed.agent !== undefined) agent = parsed.agent;
    }
    if (typeof agent !== "string" || !AGENT_NAME_PATTERN.test(agent) || !agentNames.has(agent)) {
      return json({ error: "Ungültiger Agent" }, 400);
    }
    // Mit Forum-Gruppe ein Telegram-Topic (Issue #29, Entscheidung 0005); ohne Gruppe,
    // mit oder ohne Telegram, ein reines Web-Gespräch (Issue #227, Nachtrag zu 0005)
    if (groupChatId()) {
      if (!deps.topics) return json({ error: TOPIC_TEXT.notConfigured }, 503);
      const created = await deps.topics.create(agent);
      return json(created.body, created.status);
    }
    const conversation = await store.createConversation(agent);
    log(`Web-Gespräch angelegt (Agent ${agent})`);
    return json({ conversation }, 201);
  }

  return { handle };
}

export type ConversationListRoutes = ReturnType<typeof createConversationListRoutes>;
