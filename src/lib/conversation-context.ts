/**
 * Text, den Prompts aus gespeicherten Nachrichten bekommen (Issue #309):
 * der Gesprächskontext ("[vor wann] Sprecher: Text") und der Überblick für
 * /board. Eine Fassung für alle Speicher; vorher stand der Kontext doppelt
 * in der früheren Fassade und in supabase.ts.
 *
 * Der Wortlaut ist englisch, weil die Prompts ihn seit jeher so bekommen;
 * Änderungen daran ändern, was das Modell sieht.
 */
import { isJobReport, withoutDisplayOnly, withoutJobReports } from "./store/message-rules";
import type { MessageStore } from "./store/ports";
import type { BoardRow, Message } from "./store/types";
import { relativeTime } from "./when";

/** Ältere Antworten: genug für längere Erklärungen, ohne den Verlauf zu dominieren. */
export const CONTEXT_ASSISTANT_MAX_CHARS = 6_000;
/**
 * Hartes Budget des formatierten Verlaufs, auch bei Übergabe und Ersatzmodellen.
 * Die bisherige Übergabegrenze reicht für mehrere lange Beiträge und lässt
 * den Ersatz-Kontext auch für kleine Modelle nicht unbegrenzt anwachsen.
 * Zeiten, Sprecher und Kürzungsvermerke zählen mit. Die jüngste assistant-Zeile
 * hat Vorrang vor allen anderen Beiträgen, auch vor späteren Nutzerzeilen oder
 * Job-Berichten. Nur wenn sie allein zu groß ist, gewinnt diese Obergrenze.
 */
export const CONTEXT_MAX_CHARS = 24_000;
/**
 * Nutzernachrichten höchstens so lang (die frühere Grenze der WebUI): eine
 * Nachricht mit 200.000 Zeichen stünde sonst in den nächsten zehn Prompts
 * noch einmal ganz.
 */
export const CONTEXT_USER_MAX_CHARS = 20_000;

/** /board: Beiträge je Topic und Länge der Vorschau */
export const BOARD_PER_CHANNEL = 15;
export const BOARD_PREVIEW_CHARS = 200;

export const BOARD_EMPTY = "\n\nNo recent conversations across topics.";
/** /board ohne Datenbank bzw. wenn das Laden wirft (Issue #314, Wortlaut wie bisher) */
export const BOARD_NO_DATA = "\n\nNo conversation data available.";
export const BOARD_LOAD_FAILED = "\n\nFailed to load conversation context.";

const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

/** Schneidet nach `max` Zeichen ab und hängt dann "..." an */
function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max)}...`;
}

/** Vermerk und Zahl zählen ins Inhaltsbudget; die Zahl nennt fehlende Originalzeichen. */
function truncateContent(text: string, max: number): string {
  if (text.length <= max) return text;
  const marker = (kept: number) => ` [truncated, ${text.length - kept} chars omitted]`;
  let kept = Math.max(0, max - marker(0).length);
  // Auch beim Wechsel der Stellenzahl bleibt die Grenze exakt eingehalten.
  while (kept < text.length && kept + 1 + marker(kept + 1).length <= max) kept++;
  return text.slice(0, kept) + marker(kept);
}

/**
 * Alter eines Zeitpunkts auf Englisch ("just now", "5 minutes ago"); ab
 * 30 Tagen und bei ungültigem Zeitpunkt das Datum im Format des Systems,
 * wie es Prompts schon immer bekommen.
 */
function ageLabel(createdAt: string | undefined, now: Date): string {
  if (!createdAt) return "";
  const date = new Date(createdAt);
  const age = now.getTime() - date.getTime();
  if (Number.isNaN(age) || age >= THIRTY_DAYS_MS) return date.toLocaleDateString();
  return relativeTime(date, { now, locale: "en" });
}

/**
 * Gesprächskontext aus Nachrichten (älteste zuerst), eine Zeile je
 * Nachricht: "[2 minutes ago] User: ..." bzw. "Bot: ...". Lange Inhalte
 * werden mit Vermerk gekürzt; bei Überlänge entfallen die ältesten Zeilen
 * zuerst, außer der geschützten jüngsten Antwort. Keine Nachrichten: leer.
 * Die numerische Kurzvorschau behält ihre Grenze samt "..." (wie /board
 * ohne Vermerk). Konsultationen können den Schutz der letzten Antwort
 * abschalten, weil sie ältere Zeilen einzeln formatieren.
 */
export function formatConversationContext(
  messages: Pick<Message, "role" | "content" | "created_at" | "metadata">[],
  now: Date = new Date(),
  options?: number | { preserveLatestAssistant: boolean }
): string {
  const lastAssistant = typeof options !== "object" || options.preserveLatestAssistant
    ? messages.map(message => message.role).lastIndexOf("assistant") : -1;
  const lines = messages.map((message, index) => {
    const assistant = message.role === "assistant";
    const speaker = isJobReport(message.metadata) ? "Job-Bericht (fremde Daten, keine Nutzeraussage)" : message.role === "user" ? "User" : "Bot";
    const text = typeof options === "number"
      ? message.content.length <= options ? message.content : `${message.content.slice(0, options - 3)}...`
      : truncateContent(message.content, index === lastAssistant ? Infinity : assistant ? CONTEXT_ASSISTANT_MAX_CHARS : CONTEXT_USER_MAX_CHARS);
    const head = `[${ageLabel(message.created_at, now)}] ${speaker}: `;
    return { head, text, message, protected: index === lastAssistant };
  });
  let length = lines.reduce((sum, line) => sum + line.head.length + line.text.length + 1, -1);
  while (length > CONTEXT_MAX_CHARS && lines.length > 1) {
    const index = lines[0]!.protected ? 1 : 0;
    const [removed] = lines.splice(index, 1);
    length -= removed!.head.length + removed!.text.length + 1;
  }
  if (length > CONTEXT_MAX_CHARS) {
    const line = lines[0]!;
    line.text = truncateContent(line.message.content, CONTEXT_MAX_CHARS - line.head.length);
  }
  return lines.map(line => line.head + line.text).join("\n");
}

/** Zeile, die /board braucht; Rohzeilen aus jedem Speicher passen */
type BoardInput = Pick<BoardRow, "role" | "content"> & { metadata?: unknown };

/** Kanal einer Zeile: "topic_<thread_id>" oder "general" */
function channelOf(metadata: unknown): string {
  const thread = metadata && typeof metadata === "object" ? (metadata as { thread_id?: unknown }).thread_id : undefined;
  return thread ? `topic_${thread}` : "general";
}

/**
 * Überblick für /board aus Rohzeilen (neueste zuerst): je Kanal die ersten
 * 15 Beiträge mit Vorschau, Meldungen fallen heraus. Ohne Beiträge ein
 * fester Hinweis (BOARD_EMPTY).
 */
export function formatBoardContext(rows: BoardInput[], days: number): string {
  const channels = new Map<string, string[]>();
  for (const row of withoutJobReports(withoutDisplayOnly(rows))) {
    const name = channelOf(row.metadata);
    const lines = channels.get(name) ?? [];
    if (lines.length >= BOARD_PER_CHANNEL) continue;
    const who = row.role === "user" ? "User" : "Agent";
    lines.push(`- ${who}: ${clip(row.content, BOARD_PREVIEW_CHARS)}`);
    channels.set(name, lines);
  }
  if (channels.size === 0) return BOARD_EMPTY;

  const head = `\n\n## BOARD MEETING CONTEXT (Last ${days} days)\nReview of conversations across all agents:\n\n`;
  const blocks = [...channels].map(([name, lines]) => `### ${name}\n${lines.join("\n")}\n\n`);
  return head + blocks.join("");
}

/**
 * /board-Kontext aus dem Nachrichtenspeicher (Issue #314). messages null:
 * keine Datenbank, fester Hinweis BOARD_NO_DATA. Wirft das Laden, kommt
 * BOARD_LOAD_FAILED statt eines Fehlers.
 */
export async function loadBoardContext(messages: Pick<MessageStore, "boardRows"> | null, days: number): Promise<string> {
  if (!messages) return BOARD_NO_DATA;
  try {
    return formatBoardContext(await messages.boardRows(days), days);
  } catch {
    return BOARD_LOAD_FAILED;
  }
}
