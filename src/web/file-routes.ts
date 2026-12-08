/** Datei- und Anhangsrouten hinter den gemeinsamen Zugangskontrollen des Servers. */
import { serveOutboxFile, type FilesDeps } from "./files";
import { OUTBOX_FILE_ID_PATTERN, type NoticeFile } from "./notice";
import { isConversationId, type ConversationStore } from "./store";
import { parseTelegramConversationId, type TelegramSource } from "./telegram";
import { UPLOAD_TEXT, UploadStore } from "./uploads";
import { FILE_NAME_HEADER, MAX_ATTACHMENT_BYTES, parseAttachmentName } from "./attachments";
import { TEXT as TOPIC_TEXT } from "./topics";
import { BodyTooLarge, readLimitedBytes, discardBody, errorName, json, tooLarge } from "./route-http";
import type { HubConversation } from "./chat";

export interface FileRoutesDeps {
  files?: FilesDeps;
  uploads?: Pick<UploadStore, "save" | "find" | "conversationDir">;
  store: Pick<ConversationStore, "listConversations" | "getConversation">;
  telegram?: Pick<TelegramSource, "getConversation">;
  log: (message: string) => void;
}

/** Gemeinsame Zielprüfung für Einzelupload und Inbox, ohne ein Gespräch anzulegen. */
export async function attachmentTarget(deps: Pick<FileRoutesDeps, "store" | "telegram">, id: string): Promise<(HubConversation & { closed?: boolean }) | null> {
  if (parseTelegramConversationId(id)) return await deps.telegram?.getConversation(id, { activity: false }) ?? null;
  return isConversationId(id) ? deps.store.getConversation(id) : null;
}

export function createFileRoutes(deps: FileRoutesDeps) {
  const { store, log } = deps;

  /**
   * GET /api/files/<id> (Issue #47): nur ids aus festgehaltenen Einträgen,
   * sonst 404; Auslieferung und Inline-Regeln in ./files.
   */
  async function downloadFile(id: string, inline: boolean, range: string | null): Promise<Response> {
    const notFound = () => json({ error: "Datei nicht gefunden" }, 404);
    if (!deps.files || !OUTBOX_FILE_ID_PATTERN.test(id)) return notFound();
    let file: NoticeFile | null;
    try {
      // Reine Web-Gespräche, die es gibt (Issue #227): Meldungen mit Dateien unter web:<uuid>
      const webIds = (await store.listConversations()).map(c => c.id);
      file = await deps.files.source.find(id, webIds);
    } catch (e) {
      log(`Datei-Eintrag nicht lesbar (${errorName(e)})`);
      return json({ error: "Datei gerade nicht abrufbar" }, 503);
    }
    if (!file || file.id !== id) return notFound();
    const res = await serveOutboxFile(deps.files.dir, file, inline, undefined, { range });
    if (!res) {
      log("Datei aus Meldung fehlt in der Ablage oder ist nicht auslieferbar");
      return notFound();
    }
    return res;
  }

  /**
   * Gespräch für Anhänge: Telegram-Gespräche (Direktchat, Topics) und reine
   * Web-Gespräche (Issue #112), die es gibt; sonst 404. closed nur bei
   * geschlossenen Topics.
   */
  async function attachmentConversation(id: string): Promise<{ closed: boolean } | { error: Response }> {
    const conversation = await attachmentTarget(deps, id).catch(e => {
      log(`Gespräch nicht lesbar (${errorName(e)})`);
      return null;
    });
    if (!conversation) return { error: json({ error: "Gespräch nicht gefunden" }, 404) };
    return { closed: !!conversation.closed };
  }

  /**
   * POST /api/conversations/<id>/attachments (Issue #72): eine Datei als
   * Rohdaten, Name prozentkodiert in X-File-Name. Art, MIME-Typ und Grenze
   * aus dem Inhalt, bei Office/Text mit passender Endung (Medien-Kern);
   * Content-Type wird nicht ausgewertet.
   * Antwort 201 mit { id, name, size, mime, kind }.
   */
  async function uploadAttachment(req: Request, id: string): Promise<Response> {
    const reject = async (res: Response) => {
      await discardBody(req);
      return res;
    };
    const uploads = deps.uploads;
    if (!uploads) return reject(json({ error: UPLOAD_TEXT.notConfigured }, 503));
    const found = await attachmentConversation(id);
    if ("error" in found) return reject(found.error);
    if (found.closed) return reject(json({ error: TOPIC_TEXT.closed, closed: true }, 409));
    const name = parseAttachmentName(req.headers.get(FILE_NAME_HEADER));
    if (name === null) return reject(json({ error: UPLOAD_TEXT.badName }, 400));
    const declared = Number(req.headers.get("content-length"));
    if (Number.isFinite(declared) && declared > MAX_ATTACHMENT_BYTES) return reject(tooLarge());
    let bytes: Buffer;
    try {
      bytes = await readLimitedBytes(req, MAX_ATTACHMENT_BYTES);
    } catch (e) {
      if (e instanceof BodyTooLarge) return tooLarge();
      throw e;
    }
    const result = await uploads.save(id, new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength), name);
    if (!result.ok) return json({ error: result.error }, result.status);
    const a = result.attachment;
    return json({ id: a.id, name: a.name, size: a.size, mime: a.mime, kind: a.kind }, 201);
  }

  /**
   * GET /api/conversations/<id>/attachments/<uploadId> (Issue #72): nur
   * Anhänge dieses Gesprächs aus der Ablage, immer als Anhang mit nosniff;
   * ?inline=1 nur bei Bildern, deren Bytes zum Typ passen (./files).
   */
  async function downloadAttachment(conversationId: string, uploadId: string, inline: boolean): Promise<Response> {
    const notFound = () => json({ error: "Datei nicht gefunden" }, 404);
    const uploads = deps.uploads;
    if (!uploads) return notFound();
    const found = await attachmentConversation(conversationId);
    if ("error" in found) return notFound();
    let meta;
    let dir: string | null;
    try {
      meta = await uploads.find(conversationId, uploadId);
      // Aufgelöster, echter Gesprächsordner unter der Wurzel; ein Symlink dort ergibt 404
      dir = meta && (await uploads.conversationDir(conversationId));
    } catch (e) {
      log(`Anhang nicht lesbar (${errorName(e)})`);
      return json({ error: "Datei gerade nicht abrufbar" }, 503);
    }
    if (!meta || !dir) return notFound();
    const res = await serveOutboxFile(
      dir,
      { id: meta.id, name: UploadStore.storedName(meta), size: meta.size, mime: meta.mime },
      inline,
      meta.name
    );
    return res ?? notFound();
  }

  return { downloadFile, uploadAttachment, downloadAttachment };
}
