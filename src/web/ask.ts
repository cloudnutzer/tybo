/** Text rein, Antwort zurück: ein normaler Turn ohne Einreihen oder Befehlsausführung. */
import { validateMessageText, type ChatHub, type HubConversation } from "./chat";
import type { InboxStoragePort } from "./inbox-storage";
import { toPlainText } from "./plain-text";
import { json, messageSource, methodNotAllowed, parseObject, type RouteRequest } from "./route-http";
import { toSpeakable } from "./speakable";
import { TEXT as TOPIC_TEXT } from "./topics";

export const ASK_PATH = "/api/ask";
export const ASK_TIMEOUT_MS = 20_000;
export const ASK_MAX_TIMEOUT_MS = 60_000;

/** Ungültige Werte nehmen den Standard, große Werte bleiben unter Buns Ruhezeit. */
export function askTimeoutMs(value: unknown): number {
  const n = typeof value === "number" || typeof value === "string" ? Number(value) : NaN;
  return Number.isFinite(n) && n >= 1 ? Math.min(Math.floor(n), ASK_MAX_TIMEOUT_MS) : ASK_TIMEOUT_MS;
}

export interface AskTiming {
  now(): number;
  /** Gibt die Aufräumfunktion zurück; Timer feuern nie synchron beim Anlegen. */
  schedule(callback: () => void, delayMs: number): () => void;
}
const timing: AskTiming = {
  now: () => performance.now(),
  schedule(callback, delayMs) {
    const timer = setTimeout(callback, delayMs);
    return () => clearTimeout(timer);
  },
};

export interface AskRouteDeps {
  target(id: string): Promise<(HubConversation & { closed?: boolean }) | null>;
  hubFor(id: string): Pick<ChatHub, "available" | "isClosing" | "isRunning" | "hasInbox" | "send">;
  storage?: Pick<InboxStoragePort, "closing" | "busy" | "reserve">;
  timeoutMs?: number;
  timing?: AskTiming;
  log?(message: string): void;
}

export function createAskRoute(deps: AskRouteDeps) {
  const clock = deps.timing ?? timing;
  const timeout = askTimeoutMs(deps.timeoutMs);
  let stopped = false;
  const pending = new Set<() => void>();
  const closing = () => stopped || !!deps.storage?.closing();
  const unavailable = () => json({ error: "Die WebUI wird gerade beendet oder der Chat ist nicht verfügbar" }, 503);
  const busy = () => json({ status: "besetzt" }, 409);

  async function handle({ req, method, body, auth }: RouteRequest): Promise<Response> {
    if (!auth.isAuthorized()) return json({ error: "Nicht angemeldet" }, 401);
    if (method !== "POST") return methodNotAllowed("POST");
    const input = parseObject(body);
    if (!input || Object.keys(input).some(key => key !== "text" && key !== "conversationId"))
      return json({ error: "Erlaubt sind nur text und conversationId" }, 400);
    const invalid = validateMessageText(input.text);
    if (invalid) return json({ error: invalid }, 400);
    if (input.conversationId !== undefined && typeof input.conversationId !== "string")
      return json({ error: "Feld conversationId ist kein Text" }, 400);
    if (closing()) return unavailable();
    const id = input.conversationId === undefined ? "dm" : input.conversationId as string;
    let conversation;
    try { conversation = await deps.target(id); }
    catch { return json({ error: "Gespräch ist gerade nicht abrufbar" }, 503); }
    if (!conversation) return json({ error: "Gespräch nicht gefunden" }, 404);
    if (conversation.closed) return json({ error: TOPIC_TEXT.closed, closed: true }, 409);
    const hub = deps.hubFor(id);
    if (closing() || hub.isClosing || !hub.available) return unavailable();
    if (!auth.isAuthorized()) return json({ error: "Nicht angemeldet" }, 401);
    if (req.signal.aborted) return json({ status: "fehler", text: "Anfrage abgebrochen", conversationId: id }, 499);
    // Prüfung, gemeinsame Vormerkung und send() ohne await: auch Telegram kann nicht vorbeiziehen.
    if (hub.isRunning(id) || hub.hasInbox(id) || deps.storage?.busy(id)) return busy();
    const reservation = deps.storage?.reserve(id, conversation.agent);
    if (deps.storage && !reservation) return closing() ? unavailable() : busy();

    let waiting = true;
    let resolve!: (response: Response) => void;
    const answer = new Promise<Response>(done => { resolve = done; });
    const deadline = clock.now() + timeout;
    const finish = (response: Response): boolean => {
      if (!waiting) return false;
      waiting = false;
      resolve(response);
      return true;
    };
    const running = () => json({ status: "läuft", conversationId: id });
    const onAbort = () => { finish(running()); };
    const onClose = () => { finish(unavailable()); };
    const canClaim = () => {
      if (!waiting) return false;
      if (closing() || hub.isClosing) { onClose(); return false; }
      if (!auth.isAuthorized()) { finish(json({ error: "Nicht angemeldet" }, 401)); return false; }
      // Bei Gleichstand gewinnt der Ablauf, auch wenn der Timer noch nicht ausgeführt wurde.
      if (req.signal.aborted || clock.now() >= deadline) { onAbort(); return false; }
      return true;
    };
    const cancelTimer = clock.schedule(() => {
      if (closing() || hub.isClosing) onClose();
      else if (!auth.isAuthorized()) finish(json({ error: "Nicht angemeldet" }, 401));
      else onAbort();
    }, timeout);
    pending.add(onClose);
    req.signal.addEventListener("abort", onAbort, { once: true });
    let accepted = false;
    try {
      const result = await hub.send(conversation, (input.text as string).trim(), undefined, messageSource(auth), [], {
        via: "app",
        noTelegram: true,
        reservation: reservation?.value,
        onDone: () => reservation?.release(),
        claimReply(text) {
          if (!canClaim()) return false;
          const response = json({ status: "fertig", text: toPlainText(text), speakable: toSpeakable(text).speakable, conversationId: id });
          // Auch die Aufbereitung darf die Zeitgrenze nicht überschreiten.
          return canClaim() && finish(response);
        },
        onFailure(text) {
          if (canClaim()) finish(json({ status: "fehler", text: toPlainText(text), conversationId: id }));
        },
      });
      if (result.status !== "started") return result.status === "closing" ? unavailable() : busy();
      accepted = true;
      return await answer;
    } catch {
      deps.log?.(`Anfrage in Gespräch ${id} nicht angenommen`);
      return json({ status: "fehler", text: "Die Anfrage konnte nicht gespeichert werden.", conversationId: id }, 503);
    } finally {
      waiting = false;
      cancelTimer();
      req.signal.removeEventListener("abort", onAbort);
      pending.delete(onClose);
      if (!accepted) reservation?.release();
    }
  }

  return {
    handle,
    close() {
      stopped = true;
      for (const finish of pending) finish();
    },
  };
}
