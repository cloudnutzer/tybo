/** Gesprächspfade hinter Anhängen und Dateien, mit unveränderter Antwort- und Sperrfolge. */
import { toApiMessage } from "./chat";
import { HISTORY_DELETE_TEXT, historyDeleteError } from "./delete-history";
import { isConversationId, normalizeCustomTitle, webSessionKey, type ConversationStore } from "./store";
import { parseTelegramConversationId } from "./telegram";
import type { UploadStore } from "./uploads";
import { errorName, json, methodNotAllowed, parseObject, type RouteRequest } from "./route-http";
import type { ConversationHub, DecorateMessages } from "./conversation-route-types";
import type { ConversationMessageRoutes } from "./conversation-message-routes";
import type { ConversationActionRoutes } from "./conversation-action-routes";
import type { ConversationListRoutes } from "./conversation-list-routes";
import type { TopicRoutes } from "./topic-routes";

const CONVERSATION_PATH = /^\/api\/conversations\/([^/]+)(?:\/(messages|events|stop|close|reopen|reset|goal))?$/;
/** Rückfragen vor dem allgemeinen Gesprächspfad prüfen (Issue #115). */
const CHOICE_PATH = /^\/api\/conversations\/([^/]+)\/choices(?:\/([^/]+))?$/;

interface ConversationPorts {
  uploads?: Pick<UploadStore, "removeConversation">;
  resetSession?: (sessionKey: string) => Promise<unknown>;
  prepareConversationDelete?: (sessionKey: string) => Promise<() => void>;
  deleteMessageHistory?: (chatId: string, sessionKey: string) => Promise<unknown>;
  storeBackend?: "file" | "supabase";
}

export function createConversationRoutes({ deps, store, hub, messages, actions, topics, list, decorateAll, log }: {
  deps: ConversationPorts;
  store: Pick<ConversationStore, "getConversation" | "getMessages" | "renameConversation" | "deleteConversation">;
  hub: ConversationHub;
  messages: Pick<ConversationMessageRoutes, "postMessage">;
  actions: ConversationActionRoutes;
  topics: Pick<TopicRoutes, "handle">;
  list: ConversationListRoutes;
  decorateAll: DecorateMessages;
  log: (message: string) => void;
}) {
  /** PATCH /api/conversations/<id> mit { title } (Issue #21) */
  async function renameConversation(id: string, body: string): Promise<Response> {
    const parsed = parseObject(body);
    if (!parsed) return json({ error: "Ungültige Anfrage" }, 400);
    const title = normalizeCustomTitle(parsed.title);
    if (title === null) return json({ error: "Titel muss 1 bis 80 Zeichen lang sein" }, 400);
    const renamed = await store.renameConversation(id, title);
    if (!renamed) return json({ error: "Gespräch nicht gefunden" }, 404);
    return json({ conversation: renamed });
  }

  /**
   * DELETE /api/conversations/<id> (Issue #21). Anhänge und Arbeitskopien
   * des Gesprächs gehen mit (Issue #112). Die Sperre des Hubs hält vom
   * Prüfen bis nach dem Session-Reset: ein laufender Turn (auch mit offener
   * Rückfrage oder beim Speichern der Antwort) ergibt 409, eine gleichzeitig
   * geschickte Nachricht ebenfalls.
   */
  async function deleteConversation(id: string, body: string): Promise<Response> {
    const parsed = body.trim() ? parseObject(body) : {};
    if (!parsed || (parsed.deleteHistory !== undefined && typeof parsed.deleteHistory !== "boolean")) return json({ error: "Ungültige Anfrage" }, 400);
    const deleteHistory = parsed.deleteHistory === true;
    if (deleteHistory && (deps.storeBackend !== "supabase" || !deps.deleteMessageHistory)) return json({ error: HISTORY_DELETE_TEXT.unavailable }, 503);
    let historyError: string | null = null;
    const result = await hub.exclusive(id, async () => {
      const release = await deps.prepareConversationDelete?.(webSessionKey(id));
      try {
        if (deleteHistory) {
          try {
            const key = webSessionKey(id);
            await deps.deleteMessageHistory!(key, key);
          } catch (error) {
            historyError = historyDeleteError(error);
            return false;
          }
        }
        if (!(await store.deleteConversation(id))) return false;
        // Anhänge und Arbeitskopien mit dem Gespräch (Issue #112); scheitert das, bleibt es gelöscht
        if (deps.uploads) {
          try {
            await deps.uploads.removeConversation(id);
          } catch (e) {
            log(`Anhänge von Gespräch ${id} nicht gelöscht (${errorName(e)})`);
          }
        }
        if (deps.resetSession) {
          try {
            await deps.resetSession(webSessionKey(id));
          } catch (e) {
            log(`Session von Gespräch ${id} nicht zurückgesetzt (${errorName(e)})`);
          }
        }
        return true;
      } finally {
        release?.();
      }
    });
    if (result.status === "busy") return json({ error: "In diesem Gespräch läuft gerade eine Antwort" }, 409);
    if (result.status === "closing") return json({ error: "Die WebUI wird gerade beendet" }, 503);
    if (historyError) return json({ error: historyError }, 503);
    if (!result.value) return json({ error: "Gespräch nicht gefunden" }, 404);
    hub.closeConversation(id);
    return json({ deleted: true });
  }

  async function handle({ req, path, method, body, auth, keepOpen }: RouteRequest & { path: string }): Promise<Response | null> {
    if (path === "/api/conversations") return list.handle({ method, body });

    const choiceMatch = CHOICE_PATH.exec(path);
    if (choiceMatch) {
      if (choiceMatch[2] === undefined) return actions.choiceSnapshotRoute({ conversationId: choiceMatch[1], method, rawIds: new URL(req.url).searchParams.get("ids") });
      return actions.choiceRoute({ conversationId: choiceMatch[1], choiceId: choiceMatch[2], method, body, auth });
    }
    const match = CONVERSATION_PATH.exec(path);
    if (!match) return null;
    const [, id, action] = match;
    if (parseTelegramConversationId(id)) {
      return topics.handle({ req, id, action, method, body, auth, keepOpen });
    }
    const conversation = isConversationId(id) ? await store.getConversation(id) : null;
    if (!conversation) return json({ error: "Gespräch nicht gefunden" }, 404);

    if (!action) {
      if (method === "PATCH") return renameConversation(id, body);
      if (method === "DELETE") return deleteConversation(id, body);
      if (method !== "GET") return methodNotAllowed("GET, PATCH, DELETE");
      return json({ conversation, ...hub.status(id) });
    }
    if (action === "messages") {
      if (method === "GET") {
        return json({ messages: await decorateAll(id, (await store.getMessages(id)).map(toApiMessage)), ...hub.status(id) });
      }
      if (method !== "POST") return methodNotAllowed("GET, POST");
      try {
        return await messages.postMessage({ target: hub, conversation, body, source: auth.source });
      } catch (e) {
        // Inzwischen gelöscht: die Nachricht wurde nicht gespeichert
        if (!(await store.getConversation(id))) return json({ error: "Gespräch nicht gefunden" }, 404);
        throw e;
      }
    }
    if (action === "events") {
      if (method !== "GET") return methodNotAllowed("GET");
      return actions.events({ target: hub, id, req, auth, keepOpen });
    }
    if (action === "reset") return actions.resetConversationSession({ target: hub, id, method });
    if (action === "goal") return actions.goalRoute({ id, method, body });
    // Schließen und Öffnen gibt es nur für Topics
    if (action === "close" || action === "reopen") return json({ error: "Nicht gefunden" }, 404);
    // action === "stop"
    if (method !== "POST") return methodNotAllowed("POST");
    return json({ stopping: hub.stop(id) });
  }

  return { handle };
}
