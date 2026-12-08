/** Server-Abos und Meldungsimport mit eigenem Flush-Vertrag für Job-Berichte. */
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { ChatHub, toApiMessage } from "./chat";
import { choiceViewFor, type ChoiceChange } from "./choices";
import { errorName } from "./route-http";
import { ConversationStore } from "./store";
import { ACTIVITY_STREAM } from "./topic-routes";
import { startWebNoticeImport, type WebNotice } from "./web-notices";

import type { ServerPushState } from "./server-push";
import type { WebServerDeps } from "./server-types";
import type { ChoicePort } from "./choices";
import type { GoalPort } from "./goals";
import type { TelegramLiveFeed } from "./telegram";
import type { EnginePort } from "./engines";
import type { TopicManager } from "./topics";

type SubscriptionHub = Pick<ChatHub, "publishChoice" | "publishGoal" | "publishMessage" |
  "publishActivity" | "publishTopicChange" | "publishEngineChange">;

export function createServerSubscriptions({ deps, store, hub, telegramHub, hubFor, push, log }: {
  deps: {
    choices?: Pick<ChoicePort, "subscribe">;
    goals?: Pick<GoalPort, "subscribe">;
    telegramLive?: Pick<TelegramLiveFeed, "subscribe" | "subscribeTopicChanges">;
    webNotices?: WebServerDeps["webNotices"];
    engines?: Pick<EnginePort, "subscribe">;
    topics?: Pick<TopicManager, "startAutoTitle">;
  };
  store: Pick<ConversationStore, "dir" | "appendNoticeOnce" | "listConversations">;
  hub: Pick<ChatHub, "publishMessage">;
  telegramHub: SubscriptionHub;
  hubFor: (id: string) => Pick<ChatHub, "publishChoice" | "publishGoal">;
  push: ServerPushState;
  log: (message: string) => void;
}) {
  // Rückfragen (Issue #115): neuer Zustand an die Zuhörer des Gesprächs (Knöpfe und Ergebnis),
  // bei Fragen aus Web-Gesprächen auch an den Direktchat (Kopie ohne Knöpfe), an den
  // Sammelstrom nur Gespräch, Kennung und Zustand
  let stopChoices: (() => void) | null = null;
  if (deps.choices) {
    try {
      stopChoices = deps.choices.subscribe((change: ChoiceChange) => {
        const owner = change.conversationId;
        // Neue Frage (Issue #226): nur Push, die Knöpfe bringt die Nachricht dazu; die Kopie im Direktchat pusht nicht
        if (change.created) {
          if (owner && push.notifier) void push.notifier.choice({ conversationId: owner, choiceId: change.choice.id,
            options: change.choice.options, ...(change.kind ? { kind: change.kind } : {}) })
            .catch(e => log(`Rückfragen-Push fehlgeschlagen (${errorName(e)})`));
          return;
        }
        if (owner) hubFor(owner).publishChoice(owner, { conversationId: owner, choice: change.choice });
        if (change.copyInDm && owner !== "dm") {
          telegramHub.publishChoice("dm", { conversationId: "dm", choice: choiceViewFor(change.choice, owner, "dm") });
        }
        if (owner) telegramHub.publishChoice(ACTIVITY_STREAM, { conversationId: owner, id: change.choice.id, state: change.choice.state });
      });
    } catch (e) {
      log(`Rückfragen-Änderungen nicht verfügbar (${errorName(e)})`);
    }
  }
  // Nachrichten aus Telegram: Inhalt nur an Zuhörer genau dieses Gesprächs,
  // an alle Seitenleisten nur ID und Zeitpunkt
  // Ziele (Issue #76): jede Änderung an die Zuhörer genau dieses Gesprächs, auch aus Telegram und laufender Arbeit
  let stopGoals: (() => void) | null = null;
  if (deps.goals) {
    try {
      stopGoals = deps.goals.subscribe((id, card) => hubFor(id).publishGoal(id, card));
    } catch (e) {
      log(`Ziel-Änderungen nicht verfügbar (${e instanceof Error ? e.name : typeof e})`);
    }
  }
  let stopLive: (() => void) | null = null;
  if (deps.telegramLive) {
    try {
      stopLive = deps.telegramLive.subscribe(event => {
        if (event.message) telegramHub.publishMessage(event.conversationId, event.message);
        // Meldungen pushen (Issue #226); Antworten aus Telegram meldet Telegram selbst
        const m = event.message;
        if (m?.kind === "notice") {
          if (push.notifier) void push.notifier.notice({
            conversationId: event.conversationId,
            text: m.text,
            ...(m.source ? { source: m.source } : {}),
            ...(m.file ? { file: { name: m.file.name } } : {}),
            ...(m.choiceId || m.choice ? { choiceId: m.choiceId ?? m.choice!.id } : {}),
          }).catch(e => log(`Meldungs-Push fehlgeschlagen (${errorName(e)})`));
        }
        telegramHub.publishActivity(ACTIVITY_STREAM, { id: event.conversationId, lastActivity: event.at });
      });
    } catch (e) {
      log(`Live-Nachrichten aus Telegram nicht verfügbar (${e instanceof Error ? e.name : typeof e})`);
    }
  }
  // Meldungen für reine Web-Gespräche (Issue #227): aus dem Nachrichtenspeicher übernehmen,
  // entdoppelt über die msgId, mit Push wie jede Meldung
  let stopWebNotices: ReturnType<typeof startWebNoticeImport> | null = null;
  if (deps.webNotices) {
    const importDeps = deps.webNotices;
    const cursorFile = importDeps.cursorFile ?? join(store.dir, "notice-cursor.json");
    const importNotice = async (conversationId: string, notice: WebNotice) => {
      const stored = await store.appendNoticeOnce(
        conversationId,
        {
          role: "assistant",
          text: notice.text,
          kind: "notice",
          ...(notice.source ? { source: notice.source } : {}),
          ...(notice.file ? { file: notice.file } : {}),
          ...(notice.choiceId ? { choiceId: notice.choiceId } : {}),
        },
        notice.id
      );
      if (!stored) return;
      hub.publishMessage(conversationId, toApiMessage(stored));
      if (push.notifier) void push.notifier.notice({
        conversationId,
        text: stored.text,
        ...(notice.source ? { source: notice.source } : {}),
        ...(notice.file ? { file: { name: notice.file.name } } : {}),
        ...(notice.choiceId ? { choiceId: notice.choiceId } : {}),
      }).catch(e => log(`Meldungs-Push fehlgeschlagen (${errorName(e)})`));
    };
    stopWebNotices = startWebNoticeImport({
      conversationIds: async () => (await store.listConversations()).map(c => c.id),
      page: importDeps.page,
      ...(importDeps.onMessageSaved ? { onMessageSaved: importDeps.onMessageSaved } : {}),
      post: importNotice,
      cursor: {
        read: async () => {
          try {
            const parsed = JSON.parse(await readFile(cursorFile, "utf8"));
            return typeof parsed?.at === "string" ? parsed.at : null;
          } catch {
            return null;
          }
        },
        write: async at => {
          const tmp = `${cursorFile}.${process.pid}.tmp`;
          await mkdir(dirname(cursorFile), { recursive: true, mode: 0o700 });
          await writeFile(tmp, JSON.stringify({ at }), { mode: 0o600 });
          await rename(tmp, cursorFile);
        },
      },
      ...(importDeps.intervalMs ? { intervalMs: importDeps.intervalMs } : {}),
      ...(importDeps.every ? { every: importDeps.every } : {}),
      log,
    });
  }
  // In Telegram umbenannte oder angelegte Topics (Issue #32): an alle Seitenleisten nur die ID
  let stopTopicChanges: (() => void) | null = null;
  if (deps.telegramLive?.subscribeTopicChanges) {
    try {
      stopTopicChanges = deps.telegramLive.subscribeTopicChanges(event => {
        telegramHub.publishTopicChange(ACTIVITY_STREAM, event.conversationId);
      });
    } catch (e) {
      log(`Topic-Änderungen aus Telegram nicht verfügbar (${e instanceof Error ? e.name : typeof e})`);
    }
  }
  // Motor-Einstellungen geändert (Issue #126), gleich aus welchem Kanal: an alle Seitenleisten ohne Inhalt
  let stopEngineChanges: (() => void) | null = null;
  if (deps.engines?.subscribe) {
    try {
      stopEngineChanges = deps.engines.subscribe(() => telegramHub.publishEngineChange(ACTIVITY_STREAM));
    } catch (e) {
      log(`Motor-Änderungen nicht verfügbar (${errorName(e)})`);
    }
  }
  // Automatische Titel neuer Topics aus der ersten Nutzernachricht (Issue #29), einmal pro Server
  let stopAutoTitle: (() => void) | null = null;
  if (deps.topics) {
    try {
      stopAutoTitle = deps.topics.startAutoTitle();
    } catch (e) {
      log(`Automatische Topic-Titel nicht verfügbar (${e instanceof Error ? e.name : typeof e})`);
    }
  }
  return {
    flushNotices: () => stopWebNotices?.flush(),
    stop() {
      stopLive?.();
      stopLive = null;
      stopWebNotices?.();
      stopWebNotices = null;
      stopGoals?.();
      stopGoals = null;
      stopChoices?.();
      stopChoices = null;
      stopTopicChanges?.();
      stopTopicChanges = null;
      stopEngineChanges?.();
      stopEngineChanges = null;
      stopAutoTitle?.();
      stopAutoTitle = null;
    },
  };
}
export type ServerSubscriptions = ReturnType<typeof createServerSubscriptions>;
