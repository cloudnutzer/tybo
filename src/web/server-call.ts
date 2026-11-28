/** Telefonhörer: Gesprächsprüfung, Denkaufträge, Freigaben, Verlauf und Proben. */
import {
  createCallManager,
  type CallApprovalWatch,
  type CallConversationCheck,
  type CallDeepTaskPort,
  type CallManager,
} from "./call";
import { createCallHistory } from "./call-history";
import { CALL_VOICE_PROBE_LIMIT, createProbeLimiter } from "./call-probe";
import { createCallProbeRoutes } from "./call-probe-routes";
import { ChatHub, toApiMessage } from "./chat";
import { errorName } from "./route-http";
import { createSpeechRoutes } from "./speech-routes";
import { ConversationStore } from "./store";
import { parseTelegramConversationId } from "./telegram";
import { TEXT as TOPIC_TEXT } from "./topics";

import type { WebServerDeps } from "./server-types";

export function createServerCall({ deps, store, hub, hubFor, speechRoutes, now, log }: {
  deps: Pick<WebServerDeps, "choices" | "call" | "callClock" | "callMemory" | "callProbeTimeoutMs" | "callVoiceProbeTimeoutMs">;
  store: Pick<ConversationStore, "appendMessage">;
  hub: Pick<ChatHub, "publishMessage">;
  hubFor: (id: string) => Pick<ChatHub, "whenIdle">;
  speechRoutes: Pick<ReturnType<typeof createSpeechRoutes>, "target">;
  now: () => number;
  log: (message: string) => void;
}) {
  // Telefonhörer (Issue #257): Gespräch wie im Sprechmodus prüfen (existiert, Topic offen, Chat verfügbar)
  const checkCallConversation: CallConversationCheck = async id => {
    const found = await speechRoutes.target({ id, chat: false });
    if ("refused" in found) {
      const status = found.refused.status;
      if (status === 404) return { ok: false, reason: "gespraech", message: "Gespräch nicht gefunden" };
      if (status === 409) return { ok: false, reason: "geschlossen", message: TOPIC_TEXT.closed };
      return { ok: false, reason: "nicht-verfuegbar", message: "Chat ist nicht verfügbar" };
    }
    return { ok: true, agent: found.conversation.agent };
  };
  // Denkauftrag aus dem Telefonhörer (Issue #259): Turn im selben Gespräch über den Chat-Kern,
  // eingereiht, wenn dort schon etwas läuft; nie nach Telegram
  const callDeepTask: CallDeepTaskPort = {
    available: async id => !("refused" in (await speechRoutes.target({ id }))),
    async start({ conversationId, text, onResult }) {
      const found = await speechRoutes.target({ id: conversationId });
      if ("refused" in found) return "unavailable";
      const result = await found.target.sendQueued(found.conversation, text, { onReply: onResult });
      if (result.status !== "started") return "unavailable";
      return result.queued ? "queued" : "started";
    },
  };
  // Offene Werkzeug-Freigaben eines Gesprächs für die Gesprächsansicht (Issue #259); entschieden wird nur per Knopf
  const choicePort = deps.choices;
  const watchCallApprovals: CallApprovalWatch | undefined = choicePort
    ? (conversationId, listener) => {
        let active = true;
        // Schon entschieden oder abgelaufen: ein später eintreffender Schnappschuss macht sie nicht wieder offen
        const finished = new Set<string>();
        const unsubscribe = choicePort.subscribe(change => {
          if (!active || change.conversationId !== conversationId) return;
          if (change.created) {
            if (change.kind === "tool" && change.choice.state === "open") listener.opened({ id: change.choice.id, options: change.choice.options });
            return;
          }
          if (change.choice.state !== "open") {
            finished.add(change.choice.id);
            listener.closed(change.choice.id);
          }
        });
        const pending = choicePort.pending?.(conversationId, "tool");
        if (pending) void pending.then(list => {
            if (active) for (const c of list) if (!finished.has(c.id)) listener.opened({ id: c.id, options: c.options });
          })
          .catch(e => log(`Offene Freigaben nicht lesbar (${errorName(e)})`));
        return () => {
          active = false;
          unsubscribe();
        };
      }
    : undefined;
  // Probe des Telefonhörers (Issue #260): höchstens drei in zehn Minuten für die ganze Installation
  const probeLimiter = createProbeLimiter({ now });
  const voiceProbeLimiter = createProbeLimiter({ now, limit: CALL_VOICE_PROBE_LIMIT });
  // Telefongespräch im Verlauf (Issue #260): nach einem laufenden Turn (Denkauftrag), nie nach Telegram, kein Push
  const callHistory = createCallHistory({
    isWeb: id => !parseTelegramConversationId(id),
    whenIdle: id => hubFor(id).whenIdle(id),
    append: (id, message) => store.appendMessage(id, message),
    publish: (id, stored) => hub.publishMessage(id, toApiMessage(stored)),
    ...(deps.callMemory ? { memory: deps.callMemory } : {}),
    log,
  });
  const callManager: CallManager | null = deps.call
    ? createCallManager({
        port: deps.call,
        checkConversation: checkCallConversation,
        log,
        ...(deps.callClock ? { clock: deps.callClock } : {}),
        deepTask: callDeepTask,
        ...(watchCallApprovals ? { approvals: watchCallApprovals } : {}),
        history: callHistory,
      })
    : null;
  const callProbeRoutes = createCallProbeRoutes({
    deps, activeCalls: () => callManager?.activeCount() ?? 0, probeLimiter, voiceProbeLimiter,
  });
  return { callManager, callProbeRoutes };
}
