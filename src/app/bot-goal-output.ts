/** Ziel-Antworten ins eigene Gespräch: Web-Speicher oder Telegram (Issue #609). */
import { WEB_DM_CHAT_ID, webConversationOf } from "../lib/channels";
import type { GoalTarget } from "../lib/goal-engine";
import type { WebServer } from "../web/server";

export function createGoalOutput(deps: {
  web(): Pick<WebServer, "postToConversation"> | null;
  sendTelegram(agent: string, chatId: string, text: string, topicId?: number): Promise<void>;
}) {
  return async (goal: GoalTarget, text: string): Promise<void> => {
    const id = webConversationOf(goal.chatId);
    if (id) {
      await deps.web()?.postToConversation(id, { text, agent: goal.agentName });
      return;
    }
    // Der Direktchat liest die von der Goal-Engine gespeicherte Antwort selbst.
    if (goal.chatId === WEB_DM_CHAT_ID) return;
    await deps.sendTelegram(goal.agentName, goal.chatId, text, goal.topicId);
  };
}
