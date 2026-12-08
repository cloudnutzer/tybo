/** Dateiverzeichnis aus vorhandenen Meldungen und Web-Anhängen, ohne eigene Ablage. */
import { pickApiAttachments, type ApiAttachment } from "./attachments";
import { pickNotice, type NoticeFile } from "./notice";
import type { StoredMessage } from "./store";
import { normalizeIsoTimestamp } from "./telegram";

export type ConversationFileKind = "document" | "image" | "audio" | "video" | "other";
export const CONVERSATION_FILE_FILTERS = ["all", "document", "image", "media", "uploaded"] as const;
export type ConversationFileFilter = typeof CONVERSATION_FILE_FILTERS[number];

/** Auf dem vollständigen, entdoppelten Bestand anwenden, erst danach in Seiten teilen. */
export function filterConversationFiles(entries: ConversationFile[], filter: ConversationFileFilter, search: string): ConversationFile[] {
  const query = search.normalize("NFC").toLocaleLowerCase("de-DE");
  return entries.filter(entry => {
    const matches = filter === "all" || (filter === "uploaded" ? entry.uploaded
      : filter === "media" ? entry.kind === "audio" || entry.kind === "video" : entry.kind === filter);
    return matches && entry.file.name.normalize("NFC").toLocaleLowerCase("de-DE").includes(query);
  });
}

/** Datenbank-IDs sind bigint, JSONL-IDs Text. Innerhalb einer Quelle bleibt beides stabil. */
export function fileRowOrder(id: string): string {
  return /^\d+$/.test(id) ? id.padStart(20, "0") : id;
}

/** Die Zeilen-ID dient dem Cursor, die sichtbare Nachrichten-ID dem Sprung in den Verlauf. */
export interface FileMessage {
  id: string;
  messageId: string;
  createdAt: string;
  role: string;
  metadata: Record<string, unknown> | null;
}

export interface ConversationFile {
  key: string;
  rowId: string;
  messageId: string;
  createdAt: string;
  kind: ConversationFileKind;
  uploaded: boolean;
  source?: string;
  file: NoticeFile & { url: string; previewUrl?: string; expired?: boolean };
}

export function conversationFileKind(file: NoticeFile): ConversationFileKind {
  if (file.mime.startsWith("image/")) return "image";
  if (file.mime.startsWith("audio/")) return "audio";
  if (file.mime.startsWith("video/")) return "video";
  if (/\.(html?|pdf|md|markdown|docx?|xlsx?|pptx?|odt|ods|odp|rtf|csv|txt)$/i.test(file.name)) return "document";
  if (file.mime.startsWith("text/") || file.mime === "application/pdf") return "document";
  return "other";
}

export function webFileMessage(message: StoredMessage): FileMessage {
  return {
    id: message.id, messageId: message.id, createdAt: message.createdAt, role: message.role,
    metadata: message.kind === "notice"
      ? { display_only: true, source: message.source, file: message.file }
      : { attachments: message.attachments },
  };
}

function fileEntry(row: FileMessage, file: ConversationFile["file"], uploaded: boolean, source?: string): ConversationFile {
  return {
    key: `${uploaded ? "upload" : "outbox"}:${file.id}`,
    rowId: row.id, messageId: row.messageId, createdAt: row.createdAt,
    kind: uploaded ? (file as ApiAttachment).kind : conversationFileKind(file), uploaded,
    ...(source ? { source } : {}), file,
  };
}

/** Nur Felder der beiden geprüften Quellen; niemals Textpfade oder versteckte Job-Eingaben. */
export function filesFromMessage(conversationId: string, row: FileMessage): ConversationFile[] {
  if (row.role !== "user" && row.role !== "assistant") return [];
  const report = row.metadata?.job_report;
  if (report !== null && typeof report === "object") return [];
  const createdAt = normalizeIsoTimestamp(row.createdAt);
  if (!createdAt) return [];
  const checked = { ...row, createdAt };
  const notice = pickNotice(row.metadata);
  if (notice) return notice.file
    ? [fileEntry(checked, { ...notice.file, url: `/api/files/${notice.file.id}` }, false, notice.source)] : [];
  if (row.role !== "user") return [];
  return pickApiAttachments(row.metadata?.attachments, conversationId).map(file => fileEntry(checked, file, true));
}

/** Neueste Zeile gewinnt bei mehrfach gesendeter Ablage-ID, auch über Seitengrenzen. */
export function deriveConversationFiles(conversationId: string, rows: FileMessage[]): ConversationFile[] {
  const sorted = rows.flatMap(row => filesFromMessage(conversationId, row)).sort(compareFilesNewestFirst);
  const seen = new Set<string>();
  return sorted.filter(entry => {
    if (seen.has(entry.key)) return false;
    seen.add(entry.key);
    return true;
  });
}

export function compareFilesNewestFirst(a: ConversationFile, b: ConversationFile): number {
  // Auf sechs Nachkommastellen bringen, damit .123Z und .123456Z richtig sortieren.
  const at = a.createdAt.replace(/\.(\d{3})Z$/, ".$1000Z");
  const bt = b.createdAt.replace(/\.(\d{3})Z$/, ".$1000Z");
  const ai = fileRowOrder(a.rowId), bi = fileRowOrder(b.rowId);
  return at < bt ? 1 : at > bt ? -1 : ai < bi ? 1 : ai > bi ? -1 : 0;
}
