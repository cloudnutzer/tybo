/** Nachrichten und Slash-Befehle verwenden weiterhin den zuständigen ChatHub. */
import { validateMessageText, type HubConversation, type MessageSource } from "./chat";
import { toApiAttachment, type ApiAttachment } from "./attachments";
import { COMMANDS_TEXT, type CommandMatchInfo, type CommandPort } from "./commands";
import { UPLOAD_TEXT, validateIds, type UploadStore } from "./uploads";
import { errorName, json, methodNotAllowed } from "./route-http";
import type { MessageTarget } from "./conversation-route-types";

interface MessagePorts {
  commands?: CommandPort;
  uploads?: Pick<UploadStore, "claim" | "unclaim">;
}

export function createConversationMessageRoutes({ deps, log }: {
  deps: MessagePorts;
  log: (message: string) => void;
}) {
  /**
   * Neue Nachricht (POST .../messages) für Web- und Telegram-Gespräche:
   * Prüfen, dann an den zuständigen Hub.
   */
  async function postMessage({ target, conversation, body, source }: { target: MessageTarget; conversation: HubConversation; body: string; source: MessageSource }): Promise<Response> {
    let text: unknown;
    let approvalId: unknown;
    let attachments: unknown;
    try {
      const parsed = JSON.parse(body);
      text = parsed && typeof parsed === "object" ? parsed.text : undefined;
      approvalId = parsed && typeof parsed === "object" ? parsed.approvalId : undefined;
      attachments = parsed && typeof parsed === "object" ? parsed.attachments : undefined;
    } catch {
      return json({ error: "Ungültige Anfrage" }, 400);
    }
    // Eine leere Liste heißt: keine Anhänge
    if (attachments !== undefined && !(Array.isArray(attachments) && attachments.length === 0)) {
      return postWithAttachments(target, conversation, text, approvalId, attachments, source);
    }
    const invalid = validateMessageText(text);
    if (invalid) return json({ error: invalid }, 400);
    // Antwort auf eine Rückfrage: Kennung der angezeigten Frage
    if (approvalId !== undefined && (typeof approvalId !== "string" || !approvalId || approvalId.length > 100)) {
      return json({ error: "Feld approvalId ist ungültig" }, 400);
    }
    // Befehl statt Turn (Issue #74); eine Antwort auf eine Rückfrage ist kein Befehl, außer /stop
    const command = matchCommand(text as string, source);
    if (command && (approvalId === undefined || command.whileBusy)) {
      return runCommandMessage(target, conversation, text as string, source, command);
    }
    if (!target.available) return json({ error: "Chat ist nicht verfügbar" }, 503);
    const result = await target.send(conversation, text as string, approvalId as string | undefined, source);
    if (result.status === "busy") return json({ error: "In diesem Gespräch läuft schon eine Antwort" }, 409);
    if (result.status === "stale") {
      return json({ error: "Diese Freigabe-Frage ist nicht mehr offen, die Antwort wurde nicht übernommen.", stale: true }, 409);
    }
    if (result.status === "closing") return json({ error: "Die WebUI wird gerade beendet" }, 503);
    return json({ message: result.message }, 202);
  }

  /**
   * Nachricht mit Anhängen (Issue #72, in Web-Gesprächen seit #112): nie als
   * Antwort auf eine Rückfrage und nie mit einem Befehl (sonst gingen die
   * Anhänge still verloren: 400). Text darf leer sein. Die IDs werden erst
   * angenommen (claim, nur IDs genau dieses Gesprächs), dann läuft der Turn;
   * wird die Nachricht nicht angenommen (busy, closing, Fehler), sind sie
   * wieder frei. Web-Gespräche spiegeln nichts nach Telegram.
   */
  async function postWithAttachments(
    target: MessageTarget,
    conversation: HubConversation,
    rawText: unknown,
    approvalId: unknown,
    ids: unknown,
    source: MessageSource
  ): Promise<Response> {
    const text = rawText === undefined ? "" : rawText;
    const invalid = validateMessageText(text, { allowEmpty: true });
    if (invalid) return json({ error: invalid }, 400);
    if (approvalId !== undefined) return json({ error: UPLOAD_TEXT.withAnswer }, 400);
    const invalidIds = validateIds(ids);
    if (invalidIds) return json({ error: invalidIds }, 400);
    if ((text as string).trim() && matchCommand(text as string, source)) return json({ error: UPLOAD_TEXT.withCommand }, 400);
    const uploads = deps.uploads;
    if (!uploads) return json({ error: UPLOAD_TEXT.notConfigured }, 400);
    if (!target.available) return json({ error: "Chat ist nicht verfügbar" }, 503);
    const claimed = await uploads.claim(conversation.id, ids);
    if (!claimed.ok) return json({ error: claimed.error }, 400);
    const release = () => uploads.unclaim(conversation.id, ids as string[]);
    const withUrls: ApiAttachment[] = claimed.attachments.map(a => toApiAttachment(conversation.id, a));
    let result;
    try {
      result = await target.send(conversation, text as string, undefined, source, withUrls);
    } catch (e) {
      await release();
      throw e;
    }
    if (result.status !== "started") await release();
    if (result.status === "busy") return json({ error: "In diesem Gespräch läuft schon eine Antwort" }, 409);
    if (result.status === "closing") return json({ error: "Die WebUI wird gerade beendet" }, 503);
    if (result.status === "stale") return json({ error: "Ungültige Anfrage" }, 400);
    return json({ message: result.message }, 202);
  }

  /** Befehl zu einer Nachricht; ohne Port oder bei einem Fehler des Ports keiner */
  function matchCommand(text: string, source: MessageSource): CommandMatchInfo | null {
    if (!deps.commands) return null;
    try {
      return deps.commands.match(text, source);
    } catch (e) {
      log(`Befehlserkennung fehlgeschlagen (${errorName(e)})`);
      return null;
    }
  }

  /**
   * Slash-Befehl (Issue #74): Nachricht ablegen, Befehl ausführen, Antworten
   * als Meldungen. 202 wie bei einer Nachricht, dazu running: läuft danach
   * noch etwas im Gespräch (bei /stop meist nicht mehr).
   */
  async function runCommandMessage(
    target: MessageTarget,
    conversation: HubConversation,
    text: string,
    source: MessageSource,
    command: CommandMatchInfo
  ): Promise<Response> {
    const port = deps.commands!;
    const result = await target.sendCommand(
      conversation,
      text,
      execution =>
        port.run({ ...execution, conversationId: conversation.id, agent: conversation.agent, text, source, ...(conversation.title ? { title: conversation.title } : {}) }),
      { whileBusy: command.whileBusy }
    );
    if (result.status === "busy") return json({ error: "In diesem Gespräch läuft schon eine Antwort" }, 409);
    if (result.status === "closing") return json({ error: "Die WebUI wird gerade beendet" }, 503);
    return json({ message: result.message, running: result.running, command: command.name }, 202);
  }

  function commands({ method, source }: { method: string; source: MessageSource }): Response {
    if (method !== "GET") return methodNotAllowed("GET");
    if (!deps.commands) return json({ error: COMMANDS_TEXT.notConfigured }, 503);
    // Kanal aus der Anmeldung: Browser web, lokaler Schlüssel terminal
    return json({ commands: deps.commands.list(source) });
  }

  return { postMessage, commands };
}

export type ConversationMessageRoutes = ReturnType<typeof createConversationMessageRoutes>;
