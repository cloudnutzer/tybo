/** Sprechziel, Beschäftigt-Abfrage und Rohdaten-Upload nach der zentralen Anmeldung. */
import { MAX_MESSAGE_CHARS, type ChatHub, type HubConversation } from "./chat";
import { prepareSpeechAudio } from "./audio-duration";
import { detectMedia } from "./media-check";
import { isConversationId, type ConversationStore } from "./store";
import { parseTelegramConversationId, type TelegramConversation, type TelegramSource } from "./telegram";
import { TEXT as TOPIC_TEXT } from "./topics";
import { BodyTooLarge, discardBody, errorName, json, messageSource, readLimitedBytes, type RouteRequest } from "./route-http";
import {
  isNothingUnderstood, MAX_SPEECH_BYTES, MAX_SPEECH_SECONDS, SPEECH_STT_TIMEOUT_MS, SPEECH_TEXT,
  type SpeechPort, type SpeechRecognition, type SpeechReservation,
} from "./speech";

type SpeechHub = Pick<ChatHub, "available" | "isRunning" | "send" | "sendQueued">;

interface SpeechPorts {
  speech?: SpeechPort;
  telegram?: Pick<TelegramSource, "getConversation">;
  speechSttTimeoutMs?: number;
}

export function createSpeechRoutes({ deps, store, hub, telegramHub, speechPending, log }: {
  deps: SpeechPorts;
  store: Pick<ConversationStore, "getConversation">;
  hub: SpeechHub;
  telegramHub: SpeechHub;
  speechPending: Set<string>;
  log: (message: string) => void;
}) {
  /** Unbekannt: 404, geschlossen: 409, ohne Chat: 503; chat=false prüft nur das Gespräch. */
  async function speechTarget({ id, chat = true }: { id: string; chat?: boolean }): Promise<{ target: SpeechHub; conversation: HubConversation } | { refused: Response }> {
    let target: SpeechHub;
    let conversation: HubConversation;
    if (parseTelegramConversationId(id)) {
      let found: TelegramConversation | null = null;
      if (deps.telegram) {
        try {
          found = await deps.telegram.getConversation(id, { activity: false });
        } catch (e) {
          log(`Telegram-Gespräch nicht lesbar (${errorName(e)})`);
        }
      }
      if (!found) return { refused: json({ error: "Gespräch nicht gefunden" }, 404) };
      if (found.closed) return { refused: json({ error: TOPIC_TEXT.closed, closed: true }, 409) };
      target = telegramHub;
      conversation = found;
    } else {
      const found = isConversationId(id) ? await store.getConversation(id) : null;
      if (!found) return { refused: json({ error: "Gespräch nicht gefunden" }, 404) };
      target = hub;
      conversation = found;
    }
    if (chat && !target.available) return { refused: json({ error: "Chat ist nicht verfügbar" }, 503) };
    return { target, conversation };
  }

  /** Nur lesend: dieselbe Beschäftigt-Prüfung wie beim Upload, ohne Reservierung. */
  async function speechStatusRoute({ id }: { id: string }): Promise<Response> {
    const port = deps.speech;
    if (!port) return json({ error: SPEECH_TEXT.notConfigured }, 503);
    const found = await speechTarget({ id });
    if ("refused" in found) return found.refused;
    return json({ busy: speechPending.has(id) || found.target.isRunning(id) || !!port.isBusy?.(id) });
  }

  /** Rohdaten bis 2 MB und 60 Sekunden; nur aufbereitetes Audio geht zur Erkennung. */
  async function speechRoute({ req, id, auth, keepOpen }: Pick<RouteRequest, "req" | "auth" | "keepOpen"> & { id: string }): Promise<Response> {
    const reject = async (res: Response) => {
      await discardBody(req);
      return res;
    };
    const port = deps.speech;
    if (!port) return reject(json({ error: SPEECH_TEXT.notConfigured }, 503));
    const found = await speechTarget({ id });
    if ("refused" in found) return reject(found.refused);
    const { target, conversation } = found;
    const tooBig = () => json({ error: SPEECH_TEXT.tooLarge, reason: "zu-gross" }, 413);
    const declared = Number(req.headers.get("content-length"));
    if (Number.isFinite(declared) && declared > MAX_SPEECH_BYTES) return reject(tooBig());
    const busy = () => json({ error: SPEECH_TEXT.busy, reason: "beschaeftigt" }, 409);
    // Läuft schon etwas, auch aus Telegram oder eine andere Äußerung: warten statt stapeln
    const isBusy = () => target.isRunning(id) || !!port.isBusy?.(id);
    if (speechPending.has(id) || isBusy()) return reject(busy());
    speechPending.add(id);
    try {
      let bytes: Buffer;
      try {
        bytes = await readLimitedBytes(req, MAX_SPEECH_BYTES);
      } catch (e) {
        if (e instanceof BodyTooLarge) return tooBig();
        throw e;
      }
      if (!bytes.length) return json({ error: SPEECH_TEXT.empty, reason: "leer" }, 400);
      const audio = new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const media = detectMedia(audio);
      if (!media || media.kind !== "audio") return json({ error: SPEECH_TEXT.format, reason: "format" }, 415);
      // Gezählt wird, was weitergeht: prepared.audio ist vom Server neu geschrieben und enthält nur die
      // gezählten Ton-Einheiten. An die Erkennung geht ab hier nur noch diese Fassung, nie der Upload
      const prepared = prepareSpeechAudio(audio, media.mime);
      // Ohne bestimmbare Dauer lässt sich die Grenze nicht halten: ablehnen statt raten
      if (!prepared) return json({ error: SPEECH_TEXT.durationUnknown, reason: "dauer-unbekannt" }, 400);
      if (prepared.seconds > MAX_SPEECH_SECONDS) return json({ error: SPEECH_TEXT.tooLong, reason: "zu-lang" }, 413);

      // Die Erkennung kann länger als Buns Ruhezeit von 10 Sekunden dauern; das Zeitlimit hier begrenzt sie
      keepOpen();
      const timeoutMs = deps.speechSttTimeoutMs ?? SPEECH_STT_TIMEOUT_MS;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<SpeechRecognition>(resolve => {
        timer = setTimeout(() => resolve({ ok: false, reason: "timeout" }), timeoutMs);
      });
      let heard: SpeechRecognition;
      try {
        // Ein Ergebnis nach dem Zeitlimit wird verworfen: dann startet nie mehr ein Turn
        heard = await Promise.race([port.recognize(prepared.audio, prepared.mime, { timeoutMs }), timeout]);
      } catch (e) {
        log(`Erkennung in ${id} fehlgeschlagen (${errorName(e)})`);
        heard = { ok: false, reason: "failed" };
      } finally {
        clearTimeout(timer);
      }
      if (!heard.ok) {
        if (heard.reason === "unavailable") return json({ error: SPEECH_TEXT.noProvider, reason: "kein-anbieter" }, 503);
        if (heard.reason === "timeout") return json({ error: SPEECH_TEXT.sttTimeout, reason: "zeitlimit" }, 504);
        // Der Anbieter hat gearbeitet und nichts gehört: kein technischer Fehler
        if (heard.reason === "empty") return json({ error: SPEECH_TEXT.nothingUnderstood, reason: "nichts-verstanden" }, 422);
        return json({ error: SPEECH_TEXT.sttFailed, reason: "erkennung-fehlgeschlagen" }, 502);
      }
      const transcript = [...(typeof heard.text === "string" ? heard.text : "").trim()].slice(0, MAX_MESSAGE_CHARS).join("");
      if (isNothingUnderstood(transcript)) return json({ error: SPEECH_TEXT.nothingUnderstood, reason: "nichts-verstanden" }, 422);
      // Während der Erkennung kann ein Turn begonnen haben (getippt oder in Telegram): dann kein zweiter dahinter.
      // Prüfen und Belegen ohne await dazwischen, in beiden Sperren: reserve() nimmt den Platz des Sprech-Turns
      // in der gemeinsamen Warteschlange des Gesprächs (ein Turn aus Telegram, der jetzt beginnt, wartet dahinter,
      // auch während die Nachricht noch abgelegt wird), send() belegt den ChatHub sofort. Der Turn übernimmt den
      // Platz über reservation; die Vormerkung hält, bis er fertig ist.
      if (target.isRunning(id)) return busy();
      let reservation: SpeechReservation | undefined;
      if (port.reserve) {
        const reserved = port.reserve(id, conversation.agent);
        if (!reserved) return busy();
        reservation = reserved;
      } else if (port.isBusy?.(id)) return busy();
      const release = () => reservation?.release();
      let result;
      let started = false;
      try {
        result = await target.send(conversation, transcript, undefined, messageSource(auth), [], { speech: true, onDone: release, reservation });
        started = result.status === "started";
      } catch (e) {
        // Inzwischen gelöscht: die Nachricht wurde nicht gespeichert
        if (target === hub && !(await store.getConversation(id))) return json({ error: "Gespräch nicht gefunden" }, 404);
        throw e;
      } finally {
        // Ohne gestarteten Turn gibt niemand sonst frei
        if (!started) release();
      }
      if (result.status === "closing") return json({ error: "Die WebUI wird gerade beendet" }, 503);
      if (result.status !== "started") return busy();
      log(`Äußerung in ${id} erkannt${heard.provider ? ` (${heard.provider})` : ""}, Turn gestartet`);
      return json({ transcript, messageId: result.message.id }, 202);
    } finally {
      speechPending.delete(id);
    }
  }

  return { target: speechTarget, status: speechStatusRoute, upload: speechRoute };
}
