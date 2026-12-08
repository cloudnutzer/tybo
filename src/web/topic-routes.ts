/** Telegram-Ereignisse und Topic-Verwaltung über die bestehenden Ports. */
import { AGENT_NAME_PATTERN } from "./agents";
import { HISTORY_DELETE_TEXT } from "./delete-history";
import { parseBeforeCursor, parseTelegramConversationId, type TelegramConversation, type TelegramSource } from "./telegram";
import { normalizeTopicTitle, TEXT as TOPIC_TEXT, TOPIC_TITLE_MAX_CHARS, type TopicManager } from "./topics";
import { errorName, json, messageSource, methodNotAllowed, parseObject, type RouteRequest } from "./route-http";
import type { ConversationHub, ConversationRequest, DecorateMessages } from "./conversation-route-types";
import type { ConversationMessageRoutes } from "./conversation-message-routes";
import type { ConversationActionRoutes } from "./conversation-action-routes";
import type { ConversationFileRoutes } from "./conversation-file-routes";

/** Sammelstrom: letzte Aktivität aller Telegram-Gespräche für die Seitenleiste (Issue #20) */
export const TELEGRAM_ACTIVITY_PATH = "/api/telegram/events";
/** Rechte des Bots in der Forum-Gruppe (Issue #29) */
export const TELEGRAM_RIGHTS_PATH = "/api/telegram/rights";
/** Schlüssel des Sammelstroms im Telegram-Hub; kollidiert nicht mit dm und topic-<n> */
export const ACTIVITY_STREAM = "telegram-activity";

interface TopicPorts {
  telegram?: Pick<TelegramSource, "getConversation" | "history">;
  topics?: Pick<TopicManager, "rights" | "setClosed" | "rename" | "setAgent" | "exactName" | "checkDeleteRights" | "delete">;
  storeBackend?: "file" | "supabase";
  removeInboxConversation?: (id: string) => Promise<void>;
  suspendInboxConversation?: (id: string) => Promise<() => void>;
  reopenInboxConversation?: (id: string) => void;
}

export function createTopicRoutes({ deps, inbox = deps, telegramHistory = (id, before) => deps.telegram!.history(id, before), telegramHub, agentNames, messages, actions, files, decorateAll, log }: {
  deps: TopicPorts;
  inbox?: Pick<TopicPorts, "removeInboxConversation" | "suspendInboxConversation" | "reopenInboxConversation">;
  telegramHistory?: TelegramSource["history"];
  telegramHub: ConversationHub;
  agentNames: Pick<ReadonlySet<string>, "has">;
  messages: Pick<ConversationMessageRoutes, "postMessage">;
  actions: Pick<ConversationActionRoutes, "events" | "resetConversationSession" | "goalRoute">;
  files?: ConversationFileRoutes;
  decorateAll: DecorateMessages;
  log: (message: string) => void;
}) {
  async function activity({ req, path, method, auth, keepOpen }: Omit<RouteRequest, "body"> & { path: string }): Promise<Response | null> {
    if (path === TELEGRAM_ACTIVITY_PATH) {
      if (method !== "GET") return methodNotAllowed("GET");
      keepOpen();
      return telegramHub.subscribe(ACTIVITY_STREAM, req.signal, {
        session: auth.session,
        isAuthorized: () => auth.isAuthorized(),
        initialStatus: false,
      });
    }
    if (path === TELEGRAM_RIGHTS_PATH) {
      if (method !== "GET") return methodNotAllowed("GET");
      // Ohne Topic-Verwaltung (kein Telegram, Issue #228) gibt es keine Gruppe: Neues Gespräch legt Web-Gespräche an
      if (!deps.topics) return json({ manageTopics: false, deleteMessages: false, group: false });
      const result = await deps.topics.rights();
      return json(result.body, result.status);
    }
    return null;
  }

  /**
   * Telegram-Gespräche: Verlauf aus dem Nachrichtenspeicher, Schreiben,
   * Stoppen und Live-Ereignisse über den eigenen Hub (Issue #19).
   */
  async function handle({ req, id, action, method, body, auth, keepOpen }: ConversationRequest): Promise<Response> {
    if (action === "files") return files ? files.handle(req, id, method) : json({ error: "Dateiverzeichnis nicht eingerichtet" }, 503);
    const ref = parseTelegramConversationId(id)!;
    const manages = (!action && (method === "PATCH" || method === "DELETE")) || action === "close" || action === "reopen";
    if (manages) {
      // Direktchat und General: weder umbenennen noch schließen noch löschen (SPEC, Entscheidung 0005)
      if (ref.kind === "dm" || ref.topicId === 1) {
        return action ? json({ error: "Methode nicht erlaubt" }, 405, { Allow: "" }) : methodNotAllowed("GET");
      }
      if (!deps.topics) return json({ error: TOPIC_TEXT.notConfigured }, 503);
    }
    let conversation: TelegramConversation | null = null;
    if (deps.telegram) {
      try {
        // Die letzte Aktivität braucht nur, wer das Gespräch an den Browser zurückgibt (Issue #684):
        // Abruf und Verwaltung ohne Aktion, Schließen und Öffnen. Alles andere prüft nur, ob es das Gespräch gibt
        const activity = !action || action === "close" || action === "reopen";
        conversation = await deps.telegram.getConversation(id, { activity });
      } catch (e) {
        log(`Telegram-Gespräch nicht lesbar (${errorName(e)})`);
      }
    }
    if (!conversation) return json({ error: "Gespräch nicht gefunden" }, 404);
    // Direktchat und General lassen sich nicht verwalten (Entscheidung 0005), die Prüfung davor gilt schon
    const topicId = ref.kind === "topic" ? ref.topicId : 0;

    if (!action) {
      if (method === "PATCH") return updateTopic(conversation, topicId, body);
      if (method === "DELETE") return deleteTopic(id, conversation, topicId, body);
      if (method !== "GET") return methodNotAllowed(topicId > 1 ? "GET, PATCH, DELETE" : "GET");
      return json({ conversation, ...telegramHub.status(id) });
    }
    if (action === "close" || action === "reopen") {
      if (method !== "POST") return methodNotAllowed("POST");
      const resumeInbox = action === "close" ? await inbox.suspendInboxConversation?.(id) : undefined;
      try {
        const result = await deps.topics!.setClosed(conversation, topicId, action === "close");
        if (result.status === 200) {
          if (action === "close") await inbox.removeInboxConversation?.(id);
          else inbox.reopenInboxConversation?.(id);
        }
        return json(result.body, result.status);
      } finally {
        resumeInbox?.();
      }
    }
    if (action === "messages") {
      if (method === "POST") {
        // Vorsichtig: der Bot könnte als Admin noch posten, die WebUI tut es nicht
        if (conversation.closed) return json({ error: TOPIC_TEXT.closed, closed: true }, 409);
        return messages.postMessage({ target: telegramHub, conversation, body, source: messageSource(auth) });
      }
      if (method !== "GET") return methodNotAllowed("GET, POST");
      const rawBefore = new URL(req.url).searchParams.get("before");
      let before: string | undefined;
      if (rawBefore !== null) {
        before = parseBeforeCursor(rawBefore) ?? undefined;
        if (!before) return json({ error: "Parameter before ist kein gültiger Zeitpunkt" }, 400);
      }
      try {
        const history = await telegramHistory(id, before);
        if (!history) return json({ error: "Gespräch nicht gefunden" }, 404);
        return json({ messages: await decorateAll(id, history.messages), hasMore: history.hasMore, ...telegramHub.status(id) });
      } catch (e) {
        // Kein leerer Verlauf mit 200: für einen Abgleich hieße das „nichts verpasst“
        log(`Telegram-Verlauf nicht lesbar (${errorName(e)})`);
        return json({ error: "Telegram-Verlauf gerade nicht lesbar" }, 503);
      }
    }
    if (action === "events") {
      if (method !== "GET") return methodNotAllowed("GET");
      return actions.events({ target: telegramHub, id, req, auth, keepOpen });
    }
    if (action === "reset") return actions.resetConversationSession({ target: telegramHub, id, method });
    if (action === "goal") return actions.goalRoute({ id, method, body });
    // action === "stop"
    if (method !== "POST") return methodNotAllowed("POST");
    return json({ stopping: telegramHub.stop(id) });
  }

  /**
   * PATCH /api/conversations/topic-<n> mit { title } (Issue #29), { agent }
   * oder beidem (Issue #36). Erst alles prüfen, dann umbenennen (Telegram),
   * dann die Zuordnung in config/topics.json schreiben. Scheitert das
   * Umbenennen, bleibt der Agent unverändert.
   */
  async function updateTopic(conversation: TelegramConversation, topicId: number, body: string): Promise<Response> {
    const parsed = parseObject(body);
    if (!parsed) return json({ error: "Ungültige Anfrage" }, 400);
    // Ohne agent wie bisher: nur Umbenennen, Prüfung und Meldungen im Manager
    if (parsed.agent === undefined) {
      const result = await deps.topics!.rename(conversation, topicId, parsed.title);
      return json(result.body, result.status);
    }
    const agent = parsed.agent;
    if (typeof agent !== "string" || !AGENT_NAME_PATTERN.test(agent) || !agentNames.has(agent)) {
      return json({ error: "Ungültiger Agent" }, 400);
    }
    const renaming = parsed.title !== undefined;
    if (renaming && normalizeTopicTitle(parsed.title) === null) {
      return json({ error: `Titel muss 1 bis ${TOPIC_TITLE_MAX_CHARS} Zeichen lang sein, ohne Steuerzeichen` }, 400);
    }
    let current = conversation;
    if (renaming) {
      const renamed = await deps.topics!.rename(conversation, topicId, parsed.title);
      if (renamed.status !== 200) return json(renamed.body, renamed.status);
      current = renamed.body.conversation as TelegramConversation;
    }
    const result = await deps.topics!.setAgent(current, topicId, agent);
    if (result.status !== 200 && renaming) {
      return json({ error: TOPIC_TEXT.renamedAgentNotSaved, conversation: current }, result.status);
    }
    return json(result.body, result.status);
  }

  /**
   * DELETE /api/conversations/topic-<n> mit { confirm: "<Name>" } (Issue #29).
   * Reihenfolge: Name, Recht, dann die Sperre des Hubs (laufende und
   * gleichzeitige Web-Turns ergeben 409) bis nach dem Aufräumen; alles
   * Weitere (Telegram-Ausführungen, Zustand, Löschen, Aufräumen) im Manager.
   * Der Name wird dort unter der Topic-Sperre noch einmal frisch geprüft,
   * damit ein gleichzeitiges Umbenennen den alten Namen ungültig macht.
   */
  async function deleteTopic(id: string, conversation: TelegramConversation, topicId: number, body: string): Promise<Response> {
    const parsed = parseObject(body);
    // Exakt der gespeicherte Name, nicht der getrimmte Anzeigetitel
    const expected = await deps.topics!.exactName(topicId, conversation.title).catch(() => conversation.title);
    if (!parsed || typeof parsed.confirm !== "string" || parsed.confirm !== expected) {
      return json({ error: TOPIC_TEXT.confirmMismatch }, 400);
    }
    if (parsed.deleteHistory !== undefined && typeof parsed.deleteHistory !== "boolean") return json({ error: "Ungültige Anfrage" }, 400);
    if (parsed.deleteHistory === true && deps.storeBackend !== "supabase") return json({ error: HISTORY_DELETE_TEXT.unavailable }, 503);
    const confirm = parsed.confirm;
    const denied = await deps.topics!.checkDeleteRights();
    if (denied) return json(denied.body, denied.status);
    const confirmed = async () => {
      const current = await deps.telegram!.getConversation(id, { activity: false });
      return !!current && (await deps.topics!.exactName(topicId, current.title)) === confirm;
    };
    const result = await telegramHub.exclusive(id, async () => {
      const resumeInbox = await inbox.suspendInboxConversation?.(id);
      try {
        const deleted = await deps.topics!.delete(topicId, confirmed, parsed.deleteHistory === true);
        if (deleted.body.deleted === true) await inbox.removeInboxConversation?.(id);
        return deleted;
      } finally {
        resumeInbox?.();
      }
    });
    if (result.status === "busy") return json({ error: TOPIC_TEXT.busy }, 409);
    if (result.status === "closing") return json({ error: "Die WebUI wird gerade beendet" }, 503);
    // Auch bei unvollständigem Aufräumen: das Topic ist gelöscht, offene Browser erfahren es
    if (result.value.body.deleted === true) {
      telegramHub.closeConversation(id);
    }
    return json(result.value.body, result.value.status);
  }

  return { activity, handle };
}

export type TopicRoutes = ReturnType<typeof createTopicRoutes>;
