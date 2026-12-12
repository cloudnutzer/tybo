/** Aufbau des Web-Servers; öffentliche Laufzeit- und Typ-Exporte bleiben hier erreichbar. */
import { ChatHub } from "./chat";
import { assertReviewConfig } from "./review-config";
import { AppearanceStore } from "./appearance";
import { createAskRoute } from "./ask";
import { createCliToken } from "./cli-token";
import type { WebConfig } from "./config";
import { createConversationActionRoutes } from "./conversation-action-routes";
import { createConversationListRoutes } from "./conversation-list-routes";
import { createConversationMessageRoutes } from "./conversation-message-routes";
import { createConversationRoutes } from "./conversation-routes";
import { createConversationFileRoutes } from "./conversation-file-routes";
import { attachmentTarget, createFileRoutes } from "./file-routes";
import { createInboxRoute } from "./inbox";
import { InboxStore } from "./inbox-store";
import { InboxService } from "./inbox-service";
import { withInboxHistory } from "./inbox-history";
import { join, dirname } from "node:path";
import { PresenceTracker } from "./presence";
import { errorName } from "./route-http";
import { createRateLimit, TTS_RATE_LIMIT, TTS_RATE_WINDOW_MS } from "./speech";
import { createSpeechRoutes } from "./speech-routes";
import { ConversationStore } from "./store";
import { createTelegramMessageLog, parseTelegramConversationId } from "./telegram";
import { ACTIVITY_STREAM, createTopicRoutes } from "./topic-routes";
import { createTtsRoutes } from "./tts-routes";
import { computeUiVersion } from "./ui-version";
import { createVoiceAgentRoutes } from "./voice-agent-routes";
import { createVoiceRoutes } from "./voice-routes";
import { createVoiceWizardRoutes } from "./voice-wizard-routes";

import { createServerAccess } from "./server-access";
import { createServerApis } from "./server-apis";
import { createServerCall } from "./server-call";
import { createServerConversations } from "./server-conversations";
import { DEFAULT_PUBLIC_DIR, DEMO_HOST } from "./server-http";
import { createServerLifecycle } from "./server-lifecycle";
import { startServerListener } from "./server-listener";
import { createPushRoutes, createReplyNotifier, createServerPush, type ServerPushState } from "./server-push";
import { createServerSubscriptions } from "./server-subscriptions";
import type { WebServer, WebServerDeps } from "./server-types";

export {
  ACCESS_DENIED_TEXT,
  COOKIE_NAME,
  DEFAULT_AGENT,
  DEFAULT_PUBLIC_DIR,
  DEMO_HOST,
  MAX_BODY_BYTES,
  MAX_MESSAGE_BODY_BYTES,
  PRESENCE_PATH,
  PUBLIC_ASSETS,
  SECURITY_HEADERS,
  securityHeadersFor,
  TELEGRAM_ACTIVITY_PATH,
  TELEGRAM_RIGHTS_PATH,
  VOICE_AGENT_PAGE_HEADERS,
} from "./server-http";
export type { ConversationPost, WebServer, WebServerDeps } from "./server-types";

export async function createWebServer(config: WebConfig, deps: WebServerDeps = {}): Promise<WebServer> {
  if (deps.review) assertReviewConfig(config, deps.demo);
  // Auch der Prüf-Server bindet ausschließlich an Loopback; der Tunnel läuft auf demselben Rechner.
  if (deps.demo && config.host !== DEMO_HOST) {
    throw new Error(`Demo-Modus nur auf ${DEMO_HOST}, nicht auf ${config.host}`);
  }
  const publicDir = deps.publicDir ?? DEFAULT_PUBLIC_DIR;
  const log = deps.log ?? ((m: string) => console.log(`[web] ${m}`));
  // Einmal beim Start (Issue #111); ohne lesbares publicDir keine Version, dann kein Hinweis
  let uiVersion = deps.uiVersion ?? "";
  if (deps.uiVersion === undefined) {
    try {
      uiVersion = await computeUiVersion(publicDir);
    } catch (e) {
      log(`Oberflächen-Version nicht berechenbar (${e instanceof Error ? e.name : typeof e})`);
    }
  }
  const accessState = await createServerAccess({ config, deps, log });
  const { now, hostCheck } = accessState;
  const presence = new PresenceTracker({ now });
  const store = deps.conversationStore ?? new ConversationStore({ dir: deps.dataDir, now: deps.now });
  if (!deps.conversationStore) await store.load();
  const { decorateMessage, decorateAll, listTelegram, conversationTitleFor, engineConversations } =
    createServerConversations({ deps, store, log });
  const push: ServerPushState = { notifier: null };
  const onReply = createReplyNotifier({ state: push, log });
  // Der Web-Hub entsteht vor den Push-Abos; Aktivität erreicht den späteren Telegram-Hub.
  const hub = new ChatHub({ store, chat: deps.chat, keepaliveMs: deps.keepaliveMs, log, decorate: decorateMessage, onReply,
    onActivity: (id, lastActivity) => telegramHub.publishActivity(ACTIVITY_STREAM, { id, lastActivity }) });
  const apis = createServerApis({ deps, log, conversationTitleFor, engineConversations, hubFor });
  const { agentNames } = apis;
  const { pushApi, apnsApi } = await createServerPush({ deps, devices: accessState.devices, state: push, presence, conversationTitleFor, now, log });
  // Telegram-Gespräche: eigener Hub, Nachrichten speichert der Turn in Supabase
  const telegramLog = createTelegramMessageLog(deps.now);
  const telegramHub = new ChatHub({
    store: telegramLog,
    chat: deps.telegramChat,
    keepaliveMs: deps.keepaliveMs,
    log,
    publishUserMessages: true,
    decorate: decorateMessage,
    onReply,
  });
  const hubs = [hub, telegramHub];
  function hubFor(id: string) {
    return parseTelegramConversationId(id) ? telegramHub : hub;
  }
  let inboxService: InboxService | undefined;
  let inbox: Pick<WebServerDeps, "inbox" | "removeInboxConversation" | "suspendInboxConversation" | "reopenInboxConversation"> = deps;
  let getMessages = (id: string) => store.getMessages(id);
  let telegramHistory = (id: string, before?: string) => deps.telegram!.history(id, before);
  if (deps.inboxStorage) {
    const journal = new InboxStore(deps.inboxFile ?? join(dirname(store.dir), "web-inbox.sqlite"), { now: deps.now });
    const appendTelegram = telegramLog.appendMessage.bind(telegramLog);
    telegramLog.appendMessage = async (id, message) => {
      const stored = await appendTelegram(id, message);
      if (!journal.isClosed && stored.role === "assistant" && journal.entries(id).some(entry => entry.state === "pending" || entry.state === "running")) {
        journal.recordOutput(id, stored);
      }
      return stored;
    };
    inboxService = new InboxService({ journal, storage: deps.inboxStorage, store, uploads: deps.uploads,
      target: id => attachmentTarget({ store, telegram: deps.telegram }, id), hubFor, now: deps.now, log });
    telegramHistory = (id, before) => withInboxHistory(deps.telegram!, journal).history(id, before);
    getMessages = async id => {
      const messages = await store.getMessages(id);
      return [...new Map([...messages, ...journal.messages(id)].map(m => [m.id, m])).values()].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
    };
    inbox = {
      inbox: inboxService,
      removeInboxConversation: id => inboxService!.removeConversation(id),
      suspendInboxConversation: id => inboxService!.suspendConversation(id),
      reopenInboxConversation: id => inboxService!.reopenConversation(id),
    };
    await inboxService.start();
  }
  const speechPending = new Set<string>();
  const speechRoutes = createSpeechRoutes({ deps, store, hub, telegramHub, speechPending, log });
  const { callManager, callProbeRoutes } = createServerCall({ deps, store, hub, hubFor, speechRoutes, now, log });
  const subscriptions = createServerSubscriptions({ deps, store, hub, telegramHub, hubFor, push, log });
  const messageRoutes = createConversationMessageRoutes({ deps, log });
  const actionRoutes = createConversationActionRoutes({ deps, store, log });
  const conversationFiles = createConversationFileRoutes({ store, get telegram() { return deps.telegram; }, decorate: decorateMessage, log, now });
  const topicRoutes = createTopicRoutes({
    deps, inbox, telegramHistory, telegramHub, agentNames, messages: messageRoutes, actions: actionRoutes, files: conversationFiles, decorateAll, log,
  });
  const conversationListRoutes = createConversationListRoutes({ deps, store, telegramHub, agentNames, listTelegram, log });
  const chatRoutes = createConversationRoutes({
    deps, inbox, store, getMessages, hub, messages: messageRoutes, actions: actionRoutes, topics: topicRoutes,
    list: conversationListRoutes, files: conversationFiles, decorateAll, log,
  });
  const fileRoutes = createFileRoutes({
    get files() { return deps.files; },
    get uploads() { return deps.uploads; },
    get telegram() { return deps.telegram; },
    store, log,
  });
  const inboxRoute = createInboxRoute({ get port() { return inbox.inbox; }, uploads: deps.uploads, target: id => attachmentTarget({ store, telegram: deps.telegram }, id), log });
  const askRoute = createAskRoute({ target: id => attachmentTarget({ store, telegram: deps.telegram }, id),
    hubFor, storage: deps.inboxStorage, timeoutMs: deps.askTimeoutMs, timing: deps.askTiming, log });

  /** Ein Zähler je Server für TTS und die Probe einer eigenen Stimme. */
  const ttsLimit = createRateLimit(TTS_RATE_LIMIT, TTS_RATE_WINDOW_MS, now);
  const ttsRoutes = createTtsRoutes({ deps, ttsLimit, log });
  const voiceRoutes = createVoiceRoutes({ deps, ttsLimit, log });
  const voiceAgentRoutes = createVoiceAgentRoutes({ deps });
  const voiceWizardRoutes = createVoiceWizardRoutes({ deps });

  const { pushRoutes, presenceRoute } = createPushRoutes({ pushApi, apnsApi, presence });
  // Farbpalette (Issue #1055): neben den übrigen Daten der WebUI
  const appearance = new AppearanceStore({ file: AppearanceStore.fileIn(store.dir), now: deps.now });
  const apiRoutes = { apis, deps, topicRoutes, voiceRoutes, callProbeRoutes, ttsRoutes, pushRoutes, presenceRoute,
    messageRoutes, fileRoutes, chatRoutes, askRoute: askRoute.handle, appearance };
  const context = { config, deps, accessState, callManager, hubs, presence, publicDir, uiVersion,
    fileRoutes, inboxRoute, speechRoutes, voiceRoutes, voiceWizardRoutes, voiceAgentRoutes, apiRoutes, log };
  let server: ReturnType<typeof startServerListener>;
  try {
    server = startServerListener({ config, context, callManager, log });
  } catch (error) {
    if (inboxService) {
      await inboxService.stop();
      subscriptions.stop();
      await Promise.all(hubs.map(h => h.shutdown({ graceMs: 0 })));
      await inboxService.close();
    }
    throw error;
  }
  hostCheck.port = server.port!;
  // Nicht abgeschickte Anhänge nach 24 Stunden löschen (Issue #72), erst nach erfolgreichem Start
  deps.uploads?.start();

  // Erst nach erfolgreichem Start: ein zweiter Server, der am belegten Port
  // scheitert, ersetzt den Schlüssel des laufenden nicht
  if (deps.cliTokenFile) {
    try {
      accessState.cliToken = await createCliToken(deps.cliTokenFile);
    } catch (e) {
      log(`Terminal-Zugang nicht verfügbar: Schlüsseldatei nicht schreibbar (${errorName(e)})`);
    }
  }

  return createServerLifecycle({ config, deps, store, hub, telegramHub, hubs, hubFor,
    presence, push, onReply, subscriptions, accessState, callManager, server, inboxService, askRoute, log });
}
