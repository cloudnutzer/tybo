/** App-Prüfung mit denselben Chat-Wegen wie die lokale Demo, ohne echte Werkzeuge. */
import { askTimeoutMs } from "./ask";
import { createFakeChat } from "./fake-chat";

export const REVIEW_REPLY = "Dies ist eine feste Demo-Antwort. Alle Beispieldaten sind erfunden; es läuft keine KI.";
export const REVIEW_REPLY_EN = "This is a fixed demo reply. All sample data is fictional; no AI is running.";
export const REVIEW_SLOW_MARKER = "[slow]";

export function createReviewChat(timeoutMs?: number) {
  const timeout = askTimeoutMs(timeoutMs);
  return createFakeChat({
    // Je Anfrage wählbar; der kurze Fall bleibt deutlich unter der Ask-Frist.
    delayMs: text => text.toLowerCase().includes(REVIEW_SLOW_MARKER) ? timeout + 1_000 : Math.min(100, Math.floor(timeout / 4)),
    stepMs: 0,
    progress: false,
    notice: "Prüf-Server: feste Demo-Antwort, keine KI und keine Werkzeuge.",
    reply: text => text.toLowerCase().includes("[en]") ? REVIEW_REPLY_EN : REVIEW_REPLY,
  });
}
