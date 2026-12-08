/** POST /api/inbox: Inhalt annehmen, niemals Befehle oder Rückfragen-Antworten ausführen. */
import type { HubConversation } from "./chat";
import { INBOX_BODY_BYTES, parseInboxMultipart } from "./inbox-multipart";
import { InboxError, inboxFailure, type InboxPort, type InboxResult } from "./inbox-types";
import {
  BodyTooLarge,
  discardBody,
  json,
  messageSource,
  methodNotAllowed,
  readLimitedBytes,
  type RequestAuth,
} from "./route-http";
import type { UploadStore } from "./uploads";
import { TEXT as TOPIC_TEXT } from "./topics";

export { INBOX_BODY_BYTES } from "./inbox-multipart";
export const INBOX_PATH = "/api/inbox";
export const IDEMPOTENCY_KEY_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface InboxRouteDeps {
  port?: InboxPort;
  uploads?: Pick<UploadStore, "save" | "claim" | "removeIds">;
  target(id: string): Promise<(HubConversation & { closed?: boolean }) | null>;
  log?(message: string): void;
}

export function createInboxRoute(deps: InboxRouteDeps) {
  return async (req: Request, auth: RequestAuth): Promise<Response> => {
    const reject = async (result: InboxResult) => {
      await discardBody(req);
      return json(result.body, result.status);
    };
    if (!auth.isAuthorized()) return reject(inboxFailure(401, "Nicht angemeldet"));
    if (req.method !== "POST") {
      await discardBody(req);
      return methodNotAllowed("POST");
    }
    const key = req.headers.get("idempotency-key");
    if (!key || !IDEMPOTENCY_KEY_PATTERN.test(key))
      return reject(inboxFailure(400, "Idempotency-Key muss eine UUID in kanonischer Schreibweise sein."));
    const { port, uploads } = deps;
    if (!port || port.closing())
      return reject(inboxFailure(503, "Inbox ist gerade nicht verfügbar. Bitte später erneut versuchen."));
    let requestId: string | undefined;
    let conversationId: string | undefined;
    const ids: string[] = [];
    let accepted = false;
    let result: InboxResult;
    try {
      const reservation = port.journal.reserve(auth.session, key.toLowerCase());
      if (reservation.kind === "full")
        return reject(inboxFailure(503, "Inbox-Merkliste ist voll. Bitte später erneut versuchen."));
      if (reservation.kind === "existing") {
        await discardBody(req);
        const found = await reservation.result;
        if (!auth.isAuthorized()) return json({ error: "Nicht angemeldet" }, 401);
        return json(found.body, found.status);
      }
      requestId = reservation.id;
      const declared = Number(req.headers.get("content-length"));
      if (Number.isFinite(declared) && declared > INBOX_BODY_BYTES)
        throw new InboxError(413, "Anfrage zu groß (höchstens 95 MiB einschließlich Multipart-Kopfzeilen).");
      const bytes = await readLimitedBytes(req, INBOX_BODY_BYTES);
      const input = await parseInboxMultipart(bytes, req.headers.get("content-type") ?? "");
      conversationId = input.conversationId;
      const conversation = await deps.target(conversationId);
      if (!conversation) throw new InboxError(404, "Gespräch nicht gefunden");
      if (conversation.closed) result = { status: 409, body: { error: TOPIC_TEXT.closed, closed: true } };
      else {
        if (!port.available(conversationId) || (input.files.length && !uploads))
          throw new InboxError(503, "Chat oder Inbox-Ablage ist gerade nicht verfügbar.");
        const attachments = [];
        for (const file of input.files) {
          const id = crypto.randomUUID();
          port.journal.stageUpload(requestId, conversationId, id);
          ids.push(id);
          const saved = await uploads!.save(
            conversationId,
            new Uint8Array(await file.blob.arrayBuffer()),
            file.name,
            id,
          );
          if (!saved.ok) throw new InboxError(saved.status, saved.error);
          attachments.push(saved.attachment);
        }
        if (ids.length) {
          const claimed = await uploads!.claim(conversationId, ids);
          if (!claimed.ok) throw new InboxError(503, "Anhänge konnten nicht verbindlich angenommen werden.");
        }
        if (!auth.isAuthorized()) throw new InboxError(401, "Nicht angemeldet");
        result = await port.accept({
          requestId,
          conversation,
          text: input.text,
          attachments,
          fileOnly: input.fileOnly,
          source: messageSource(auth),
        });
        accepted = result.status === 202;
      }
    } catch (e) {
      result =
        e instanceof InboxError
          ? inboxFailure(e.status, e.message)
          : e instanceof BodyTooLarge
            ? inboxFailure(413, "Anfrage zu groß (höchstens 95 MiB einschließlich Multipart-Kopfzeilen).")
            : inboxFailure(503, "Inbox konnte die Anfrage nicht speichern. Bitte später erneut versuchen.");
      if (!(e instanceof InboxError) && !(e instanceof BodyTooLarge)) deps.log?.("Inbox-Annahme fehlgeschlagen");
    }
    await discardBody(req);
    if (!accepted && requestId) {
      try {
        if (conversationId && ids.length) await uploads!.removeIds(conversationId, ids);
        port.journal.clearUploads(requestId);
      } catch {
        result = inboxFailure(503, "Inbox-Ablage wird bereinigt. Bitte später erneut versuchen.");
      }
    }
    if (requestId) {
      try {
        port.journal.finish(requestId, result);
      } catch {
        if (!accepted) result = inboxFailure(503, "Inbox-Merkliste ist gerade nicht verfügbar.");
      }
    }
    return json(result.body, result.status);
  };
}
