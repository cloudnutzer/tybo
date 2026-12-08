/** Öffentliche Server-Aufrufe und geordnetes Beenden mit begrenztem Warten auf Bun. */
import type { CallManager, CallSocketData } from "./call";
import { ChatHub, type ChatShutdownOptions } from "./chat";
import type { WebConfig } from "./config";
import { NOTICE_SOURCE_PATTERN } from "./notice";
import type { PresenceTracker } from "./presence";
import { errorName } from "./route-http";
import { ConversationStore, isChoiceId, isConversationId } from "./store";
import { parseTelegramConversationId } from "./telegram";

import type { TelegramSource, TelegramLiveFeed } from "./telegram";
import type { UploadStore } from "./uploads";
import type { ServerAccess } from "./server-access";
import { SERVER_STOP_WAIT_MS } from "./server-http";
import type { createReplyNotifier, ServerPushState } from "./server-push";
import type { ServerSubscriptions } from "./server-subscriptions";
import type { ConversationPost, WebServer } from "./server-types";
import type { InboxService } from "./inbox-service";

type LifecycleHub = Pick<ChatHub, "postAfterTurn" | "sendJobReport" | "subscriberCount" | "shutdown">;

export function createServerLifecycle({ config, deps, store, hub, telegramHub, hubs, hubFor,
  presence, push, onReply, subscriptions, accessState, callManager, server, inboxService, askRoute, log }: {
  askRoute?: { close(): void };
  inboxService?: Pick<InboxService, "stop" | "close">;
  config: Pick<WebConfig, "host">;
  deps: {
    telegram?: Pick<TelegramSource, "getConversation">;
    telegramLive?: Pick<TelegramLiveFeed, "flush">;
    uploads?: Pick<UploadStore, "stop">;
  };
  store: Pick<ConversationStore, "getConversation">;
  hub: Pick<ChatHub, "subscriberCount">;
  telegramHub: Pick<ChatHub, "subscriberCount">;
  hubs: Pick<ChatHub, "shutdown">[];
  hubFor: (id: string) => LifecycleHub;
  presence: Pick<PresenceTracker, "isVisible">;
  push: ServerPushState;
  onReply: ReturnType<typeof createReplyNotifier>;
  subscriptions: ServerSubscriptions;
  accessState: Pick<ServerAccess, "cliToken"> & { sessions: Pick<ServerAccess["sessions"], "flush"> };
  callManager: Pick<CallManager, "stopAll"> | null;
  server: Pick<Bun.Server<CallSocketData>, "port" | "stop">;
  log: (message: string) => void;
}): WebServer {
  const displayHost = config.host.includes(":") ? `[${config.host}]` : config.host;
  let stopped = false;
  /** Nachricht nach einem laufenden Turn: im Web-Gespräch abgelegt, im Telegram-Gespräch nur live */
  const postAfter = (conversationId: string, post: ConversationPost): boolean => {
    const source = post.kind === "notice" && typeof post.source === "string" && NOTICE_SOURCE_PATTERN.test(post.source) ? post.source : undefined;
    const choiceId = isChoiceId(post.choiceId) ? post.choiceId : undefined;
    hubFor(conversationId).postAfterTurn(
      conversationId,
      {
        role: "assistant",
        text: post.text,
        ...(post.agent ? { agent: post.agent } : {}),
        ...(post.kind === "notice" ? { kind: "notice" as const, ...(source ? { source } : {}) } : {}),
        ...(choiceId ? { choiceId } : {}),
      },
      // Antwort oder Meldung abgelegt: Push, wenn das Gespräch nirgends sichtbar ist
      post.kind === "notice"
        ? stored => {
            if (push.notifier) void push.notifier.notice({ conversationId, text: stored.text, ...(source ? { source } : {}), ...(choiceId ? { choiceId } : {}) })
              .catch(e => log(`Meldungs-Push fehlgeschlagen (${errorName(e)})`));
          }
        : stored => onReply({ conversationId, text: stored.text, agent: stored.agent, source: "web" })
    );
    return true;
  };
  return {
    url: `http://${displayHost}:${server.port}`,
    async runJobReport(id, input) {
      if (stopped) return "retry";
      const telegram = !!parseTelegramConversationId(id);
      const conversation = telegram ? await deps.telegram?.getConversation(id, { activity: false }) : await store.getConversation(id);
      if (!conversation) return "gone";
      // Ein Wächter schreibt außerhalb des Bots. Vor der Antwort muss seine
      // Meldung auch den offenen Browser erreicht haben.
      const visible = telegram ? await deps.telegramLive?.flush?.() : await subscriptions.flushNotices();
      if (visible === false) return "retry";
      return hubFor(id).sendJobReport(conversation, input);
    },
    eventStreamCount: () => hub.subscriberCount() + telegramHub.subscriberCount(),
    isConversationVisible: id => presence.isVisible(id),
    async postToConversation(conversationId, post) {
      if (stopped || !isConversationId(conversationId) || typeof post.text !== "string" || !post.text.trim()) return false;
      if (!(await store.getConversation(conversationId))) return false;
      return postAfter(conversationId, post);
    },
    async postLive(conversationId, post) {
      if (stopped || !parseTelegramConversationId(conversationId) || typeof post.text !== "string" || !post.text.trim()) return false;
      return postAfter(conversationId, post);
    },
    async stop(options?: ChatShutdownOptions) {
      stopped = true;
      askRoute?.close();
      if (inboxService) await inboxService.stop();
      // Zuerst: ab jetzt gilt der Schlüssel nicht mehr, die Datei verschwindet
      await accessState.cliToken?.remove();
      subscriptions.stop();
      deps.uploads?.stop();
      callManager?.stopAll();
      await Promise.all(hubs.map(h => h.shutdown(options)));
      await inboxService?.close();
      push.notifier = null;
      push.close?.();
      // Bun 1.3.10: Hat der Server je eine WebSocket-Verbindung selbst geschlossen
      // (Telefonhörer, Issue #257), löst stop(true) nie auf, obwohl der Port frei
      // ist und nichts mehr angenommen wird. Deshalb höchstens 2 s warten, damit
      // das Herunterfahren des Bots nicht hängt.
      let stopTimer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        server.stop(true),
        new Promise<void>(resolve => {
          stopTimer = setTimeout(resolve, SERVER_STOP_WAIT_MS);
          stopTimer.unref?.();
        }),
      ]);
      clearTimeout(stopTimer);
      await accessState.sessions.flush();
    },
  };
}
