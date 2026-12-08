/** Verständlicher Startbestand für die App-Prüfung, getrennt von technischen Screenshot-Beispielen. */
import type { ConversationStore } from "./store";
import type { WebServerDeps } from "./server-types";
import { REVIEW_REPLY, REVIEW_REPLY_EN } from "./review-chat";

export const REVIEW_WELCOME = "Willkommen auf dem Prüf-Server. Alle Daten sind erfunden. Fragen erhalten feste Demo-Antworten, ohne KI, Werkzeuge oder Telegram. Mit [slow] dauert eine Antwort länger; mit [en] antwortet die Attrappe auf Englisch. Mitteilungen sind ausgeschaltet. Nach einem Neustart bitte erneut anmelden und die App koppeln.";
export const REVIEW_WELCOME_EN = "Welcome to the review server. All data is fictional. Questions receive fixed demo replies without AI, tools or Telegram. Add [slow] for a delayed reply, or [en] for English. Notifications are disabled. After a restart, please sign in and pair the app again.";

export async function seedReviewConversations(store: ConversationStore): Promise<void> {
  for (const [title, welcome, question, reply] of [
    ["Demo: Deutsch", REVIEW_WELCOME, "Was kann ich hier ausprobieren?", REVIEW_REPLY],
    ["Demo: English", REVIEW_WELCOME_EN, "[en] What can I try here?", REVIEW_REPLY_EN],
  ]) {
    const conversation = await store.createConversation("general");
    await store.appendMessage(conversation.id, { role: "assistant", text: welcome, agent: "general", model: "attrappe" });
    await store.appendMessage(conversation.id, { role: "user", text: question });
    await store.appendMessage(conversation.id, { role: "assistant", text: reply, agent: "general", model: "attrappe" });
    await store.renameConversation(conversation.id, title);
  }
}

/** Keine vorgetäuschten Motoren, Schlüssel, Kosten oder laufenden Arbeiten auf dem Prüf-Server. */
export function reviewPresentation(): Partial<WebServerDeps> {
  return {
    engines: undefined, openrouterKey: undefined, status: undefined, keys: undefined,
    routines: undefined, jobs: undefined, pipelines: undefined, threads: undefined,
    reminders: undefined, goals: undefined, settings: undefined, commands: undefined,
    models: { list: async () => ({ claude: { models: [], custom: true }, openrouter: { models: [] }, ollama: { models: [] }, opencode: { models: [] } }) },
  };
}
