/**
 * Attrappe für den Agenten-Turn in web:dev (Issue #4): kein Claude-Aufruf.
 * Wartet, meldet zwei Fortschritte und einen Hinweis und antwortet mit
 * Beispiel-Markdown.
 * stop(id) bricht die Wartezeit ab.
 */

import type { RunTurnOptions, WebChat } from "./chat";
import type { ReplyInfo } from "./store";
import { MIRROR_FAILED_TEXT, MIRROR_PARTIAL_TEXT } from "./mirror-notice";

export const FAKE_REPLY = [
  "## Antwort der Attrappe",
  "",
  "Kein echter Claude-Aufruf, nur zum Ausprobieren von `web:dev`.",
  "",
  "- erster Punkt",
  "- zweiter Punkt",
  "",
  "```ts",
  'const gruss = "hallo";',
  "```",
  "",
  "[REMEMBER: test]",
].join("\n");

/** Modellname der Attrappe in der Zeile unter der Antwort; nie ein echtes Modell */
export const FAKE_MODEL = "attrappe";

export interface FakeChatOptions {
  /** Wartezeit vor dem ersten Fortschritt, Standard 3 Sekunden */
  delayMs?: number | ((text: string) => number);
  /** Abstand zwischen Fortschritten und Antwort, Standard 0,5 Sekunden */
  stepMs?: number;
  /** Beispiel eines Turn-Hinweises und einer Ersatzantwort, etwa beim Motorwechsel. */
  notice?: string;
  /** Kurze feste Antworten für die App-Prüfung, ohne Modellaufruf. */
  reply?: string | ((text: string) => string);
  /** Im Prüf-Server keine vorgetäuschten Werkzeuge oder Gedanken anzeigen. */
  progress?: boolean;
  replyInfo?: Pick<ReplyInfo, "engine" | "model" | "accounting"> | ((conversationId: string, agent: string) => ReplyInfo);
  /** Gescheiterte Kopie nach Telegram vortäuschen (Issue #1049): Hinweis im Browser und Vermerk an der Antwort */
  mirror?: ReplyInfo["mirror"];
}

export function createFakeChat(options: FakeChatOptions = {}): WebChat {
  const delayMs = options.delayMs ?? 3000;
  const stepMs = options.stepMs ?? 500;
  const running = new Map<string, AbortController>();

  /** true, wenn die Wartezeit abgelaufen ist; false bei Abbruch */
  function wait(ms: number, signal: AbortSignal): Promise<boolean> {
    return new Promise(resolve => {
      if (signal.aborted) return resolve(false);
      const timer = setTimeout(() => {
        signal.removeEventListener("abort", onAbort);
        resolve(true);
      }, ms);
      const onAbort = () => {
        clearTimeout(timer);
        resolve(false);
      };
      signal.addEventListener("abort", onAbort, { once: true });
    });
  }

  return {
    async runTurn({ conversationId, agent, text, sink }: RunTurnOptions) {
      const startedAt = Date.now();
      const replyInfo = typeof options.replyInfo === "function" ? options.replyInfo(conversationId, agent) : options.replyInfo;
      const controller = new AbortController();
      running.set(conversationId, controller);
      const { signal } = controller;
      try {
        if (options.mirror) await sink.notice(options.mirror === "partial" ? MIRROR_PARTIAL_TEXT : MIRROR_FAILED_TEXT);
        if (!(await wait(typeof delayMs === "function" ? delayMs(text) : delayMs, signal))) return { text: "", aborted: true };
        if (options.progress !== false) await sink.progress({ kind: "tool", text: "Read" });
        if (!(await wait(stepMs, signal))) return { text: "", aborted: true };
        if (options.progress !== false) await sink.progress({ kind: "snippet", text: `Ich denke über "${text.slice(0, 40)}" nach` });
        await sink.notice(options.notice ?? "Hinweis der Attrappe: kein echter Claude-Aufruf.");
        if (!(await wait(stepMs, signal))) return { text: "", aborted: true };
        // Angaben unter der Antwort (Issue #22): echte Dauer, als Modell die Attrappe selbst
        const reply = typeof options.reply === "function" ? options.reply(text) : options.reply ?? FAKE_REPLY;
        const mirror = options.mirror ? { mirror: options.mirror } : {};
        return { text: reply, info: { agent, model: FAKE_MODEL, ...replyInfo, ...mirror, durationMs: Date.now() - startedAt } };
      } finally {
        if (running.get(conversationId) === controller) running.delete(conversationId);
      }
    },
    stop(conversationId: string) {
      running.get(conversationId)?.abort();
    },
  };
}
