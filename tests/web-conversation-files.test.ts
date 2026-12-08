import { expect, test } from "bun:test";
import { conversationFileKind, deriveConversationFiles, filesFromMessage, webFileMessage, type FileMessage } from "../src/web/conversation-files";

const id = "10000000-0000-4000-8000-000000000001";
const file = { id, name: "Bericht.html", size: 123, mime: "text/html" };
const upload = { ...file, name: "Bild.png", mime: "image/png", kind: "image" };
const row = (metadata: Record<string, unknown>, changes: Partial<FileMessage> = {}): FileMessage => ({
  id: "row-1", messageId: "db-row-1", createdAt: "2026-11-30T12:00:00.000Z", role: "assistant", metadata, ...changes,
});

test("nur geprüfte Nur-Anzeige-Dateien und Web-Uploads mit getrennten Downloadwegen", () => {
  const out = filesFromMessage("topic-42", row({ display_only: true, source: "datei", file: { ...file, originalFile: "/privat" } }));
  expect(out).toEqual([{
    key: `outbox:${id}`, rowId: "row-1", messageId: "db-row-1", createdAt: "2026-11-30T12:00:00.000Z",
    kind: "document", uploaded: false, source: "datei", file: { ...file, url: `/api/files/${id}` },
  }]);
  const own = filesFromMessage("topic-42", row({ attachments: [{ ...upload, assetId: "privat", filePath: "/privat" }] }, { role: "user" }));
  expect(own[0]?.file.url).toBe(`/api/conversations/topic-42/attachments/${id}`);
  expect(own[0]?.uploaded).toBe(true);
  expect(own[0]?.kind).toBe("image");
  expect(JSON.stringify([...own, ...out])).not.toMatch(/privat|assetId|filePath|originalFile/);
});

test("Textpfade, Telegram-Arbeitskopien, Job-Eingaben und ungültige Dateien ergeben keinen Eintrag", () => {
  for (const metadata of [
    { file }, { display_only: "true", file }, { display_only: true, file: { ...file, name: "../Bericht.html" } },
    { display_only: true, file, job_report: { jobId: "beispiel" } },
    ...["photo", "document", "voice", "video"].map(type => ({ type, filePath: "/uploads/datei" })),
    { attachments: [{ ...upload, size: -1 }] },
  ]) expect(filesFromMessage("dm", row(metadata, { role: "user" }))).toEqual([]);
  expect(filesFromMessage("dm", row({ attachments: [upload] }))).toEqual([]);
  expect(filesFromMessage("dm", row({ display_only: true, file }, { createdAt: "kaputt" }))).toEqual([]);
});

test("mehrere Anhänge bleiben zusammen und jüngste Ablage gewinnt unabhängig von der Eingangsreihenfolge", () => {
  const older = row({ display_only: true, file });
  const newer = row({ display_only: true, file }, { id: "row-2", messageId: "neu", createdAt: "2026-12-01T10:00:00.000Z" });
  const multi = row({ attachments: [upload, { ...upload, id: "10000000-0000-4000-8000-000000000002" }, upload] }, { role: "user" });
  const entries = deriveConversationFiles("dm", [older, multi, newer]);
  expect(entries).toHaveLength(3);
  expect(entries[0]?.messageId).toBe("neu");
  expect(entries.filter(entry => entry.uploaded)).toHaveLength(2);
});

test("JSONL-Dateien verwenden dieselbe Prüfung und dieselbe sichtbare Nachrichten-ID", () => {
  const stored = { id: "notice-1", role: "assistant" as const, text: "Datei", createdAt: "2026-12-01T10:00:00Z", kind: "notice" as const, source: "job", file };
  expect(filesFromMessage("web-id", webFileMessage(stored))[0]?.messageId).toBe(stored.id);
  expect(filesFromMessage("web-id", webFileMessage({ ...stored, kind: undefined }))).toEqual([]);
});

test("Arten umfassen HTML, PDF, Markdown, Office, Bilder, Audio und Video", () => {
  for (const name of ["a.HTML", "a.pdf", "a.md", "a.markdown", "a.doc", "a.docx", "a.xlsx", "a.pptx", "a.odt"]) {
    expect(conversationFileKind({ ...file, name, mime: "application/octet-stream" })).toBe("document");
  }
  for (const kind of ["image", "audio", "video"] as const) expect(conversationFileKind({ ...file, mime: `${kind}/test` })).toBe(kind);
});

test("Zeitgleichheit und Mikrosekunden sind stabil, Ablauf löscht keine Metadaten", () => {
  const rows = ["2026-12-01T10:00:00.123Z", "2026-12-01T10:00:00.123456Z"].map((createdAt, i) => row({ display_only: true, file: { ...file, expired: true } }, { createdAt, id: String(i) }));
  expect(deriveConversationFiles("dm", rows)[0]?.rowId).toBe("1");
  expect(filesFromMessage("dm", rows[0]!)).toHaveLength(1);
});
