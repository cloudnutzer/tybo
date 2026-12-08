/** Eigener Demo-Bestand für die Dateiliste, ausschließlich erfundene Inhalte im temporären Ordner. */
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { toApiAttachment, type MessageAttachment } from "./attachments";
import type { StoredMessage } from "./store";

export const DEMO_FILES_TOPIC = "topic-927";
export const DEMO_FILE_COUNT = 222;
export const DEMO_OLD_FILE_MESSAGE = "datei-000";
const idFor = (index: number) => `92700000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`;

function demoFile(index: number, image: Uint8Array) {
  if (index === 218) return { id: idFor(index), name: "Projektbild.png", mime: "image/png", size: image.length };
  if (index === 217) return { id: idFor(index), name: "Notiz.wav", mime: "audio/wav", size: 364 };
  if (index === 216) return { id: idFor(index), name: "Rundgang.mp4", mime: "video/mp4", size: 180_000 };
  const name = index === 0 ? "Startnotiz.md" : index === 219 ? "Projektbericht.html" : `Bericht ${String(index).padStart(3, "0")}.md`;
  const content = index === 219 ? "<!doctype html><title>Projektbericht</title><h1>Projektbericht</h1><p>Erfundene Demo.</p>" : "# Bericht\nErfundene Demo.\n";
  return { id: idFor(index), name, mime: index === 219 ? "text/html" : "text/markdown", size: new TextEncoder().encode(content).length, content };
}

function demoUploads(image: Uint8Array): MessageAttachment[] {
  return [
    { id: idFor(220), name: "Eigene Notiz.txt", mime: "text/plain", kind: "document", size: 4 },
    { id: idFor(221), name: "Eigenes Bild.png", mime: "image/png", kind: "image", size: image.length },
  ];
}

export function demoConversationFileRows(now: number, image: Uint8Array): StoredMessage[] {
  const rows: StoredMessage[] = Array.from({ length: 220 }, (_, index) => {
    const source = demoFile(index, image);
    const file = { id: source.id, name: source.name, mime: source.mime, size: source.size };
    return { id: `datei-${String(index).padStart(3, "0")}`, role: "assistant", kind: "notice", source: "datei",
      text: file.name, file, createdAt: new Date(now - (300 - index) * 60_000).toISOString() };
  });
  rows.push({ id: "datei-upload", role: "user", text: "Zwei eigene Anhänge", createdAt: new Date(now - 79 * 60_000).toISOString(),
    attachments: demoUploads(image).map(file => toApiAttachment(DEMO_FILES_TOPIC, file)) });
  return rows;
}

export async function writeDemoConversationFiles(root: string, image: Uint8Array): Promise<void> {
  for (let index = 0; index < 220; index++) {
    // Einige Dateien sind abgelaufen, der Verlauf bleibt vollständig.
    if (index === 216 || index === 215) continue;
    const file = demoFile(index, image);
    const folder = join(root, "outbox", file.id);
    await mkdir(folder, { recursive: true });
    const content = index === 218 ? image : index === 217 ? demoWav() : file.content!;
    await writeFile(join(folder, file.name), content);
  }
  for (const [index, file] of demoUploads(image).entries()) {
    const folder = join(root, "uploads", DEMO_FILES_TOPIC, file.id);
    const ext = index ? "png" : "txt";
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, `file.${ext}`), index ? image : "Demo");
    await writeFile(join(folder, "meta.json"), JSON.stringify({ ...file, conversationId: DEMO_FILES_TOPIC, ext, state: "sent", createdAt: new Date().toISOString() }));
  }
}

function demoWav(): Uint8Array {
  const bytes = new Uint8Array(364);
  const view = new DataView(bytes.buffer);
  const text = (offset: number, value: string) => bytes.set(new TextEncoder().encode(value), offset);
  text(0, "RIFF"); view.setUint32(4, 356, true); text(8, "WAVEfmt ");
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, 8000, true); view.setUint32(28, 16000, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  text(36, "data"); view.setUint32(40, 320, true);
  return bytes;
}
