/** Lesbarer Motor-Text aus Ereignissen; Werkzeugdaten werden nie ins Job-Log übernommen. */
import { createLineReader, type LineReader } from "../engines/lines";
import type { JobEngine } from "./store";

export function createJobOutput(engine: JobEngine, write: (text: string) => void): LineReader {
  let lastAssistant = "";
  const emit = (text: unknown) => {
    if (typeof text === "string" && text) write(text.endsWith("\n") ? text : `${text}\n`);
  };
  return createLineReader(line => {
    let event: any;
    try { event = JSON.parse(line); }
    catch { return; } // Auch beschädigte Ereignisse dürfen keine Werkzeugdaten ins Log bringen.
    if (engine === "claude") {
      if (event?.type === "assistant" && Array.isArray(event.message?.content)) {
        const text = event.message.content
          .filter((block: any) => block?.type === "text" && typeof block.text === "string")
          .map((block: { text: string }) => block.text).join("\n");
        if (text) { lastAssistant = text; emit(text); }
      } else if (event?.type === "result" && event.result !== lastAssistant) {
        // Claude wiederholt den letzten Assistententext üblicherweise im result.
        emit(event.result);
      }
    } else if (event?.type === "item.completed" && event.item?.type === "agent_message") {
      emit(event.item.text);
    } else if (event?.type === "error" || event?.type === "turn.failed") {
      const message = event.type === "error" ? event.message : event.error?.message;
      if (typeof message === "string" && message) emit(`Fehler: ${message}`);
    }
  });
}
