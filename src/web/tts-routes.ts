/** Sprachausgabe mit dem gemeinsamen Zähler für TTS und eigene Stimmen. */
import { errorName, json, methodNotAllowed, parseObject, type RouteRequest } from "./route-http";
import {
  MAX_TTS_CHARS, SPEECH_TEXT, TTS_MIMES, TTS_VOICE_PATTERN,
  type createRateLimit, type SpeechPort, type SpeechSynthesis,
} from "./speech";

export function createTtsRoutes({ deps, ttsLimit, log }: {
  deps: { speech?: Pick<SpeechPort, "synthesize"> };
  ttsLimit: ReturnType<typeof createRateLimit>;
  log: (message: string) => void;
}) {
  async function ttsRoute({ method, body, keepOpen }: Pick<RouteRequest, "method" | "body" | "keepOpen">): Promise<Response> {
    if (method !== "POST") return methodNotAllowed("POST");
    const port = deps.speech;
    if (!port) return json({ error: SPEECH_TEXT.notConfigured }, 503);
    const parsed = parseObject(body);
    const text = typeof parsed?.text === "string" ? parsed.text.trim() : "";
    if (!parsed || !text) return json({ error: SPEECH_TEXT.ttsInvalid }, 400);
    if ([...text].length > MAX_TTS_CHARS) return json({ error: SPEECH_TEXT.ttsTooLong, reason: "zu-lang" }, 413);
    const voice = parsed.voice;
    if (voice !== undefined && (typeof voice !== "string" || !TTS_VOICE_PATTERN.test(voice))) {
      return json({ error: SPEECH_TEXT.ttsVoice, reason: "stimme" }, 400);
    }
    const allowed = ttsLimit.take();
    if (!allowed.ok) {
      return json({ error: SPEECH_TEXT.ttsRate, reason: "zu-viele" }, 429, { "Retry-After": String(Math.ceil(allowed.retryAfterMs / 1000)) });
    }
    // Lokale Stimmen brauchen länger als Buns Ruhezeit von 10 Sekunden
    keepOpen();
    let result: SpeechSynthesis;
    try {
      result = await port.synthesize(text, voice === undefined ? {} : { voice });
    } catch (e) {
      log(`Sprachausgabe fehlgeschlagen (${errorName(e)})`);
      result = { ok: false, reason: "failed" };
    }
    if (!result.ok) {
      if (result.reason === "browser") return json({ error: SPEECH_TEXT.ttsBrowser, reason: "browser" }, 409);
      if (result.reason === "unavailable") return json({ error: SPEECH_TEXT.ttsUnavailable, reason: "nicht-verfuegbar" }, 503);
      // Stimme nicht in der Positivliste des Anbieters (Issue #252): wie eine ungültige Stimme
      if (result.reason === "voice") return json({ error: SPEECH_TEXT.ttsVoice, reason: "stimme" }, 400);
      return json({ error: SPEECH_TEXT.ttsFailed, reason: "fehlgeschlagen" }, 502);
    }
    if (!TTS_MIMES.includes(result.mime) || !result.audio.byteLength) {
      log("Sprachausgabe lieferte kein auslieferbares Audio");
      return json({ error: SPEECH_TEXT.ttsFailed, reason: "fehlgeschlagen" }, 502);
    }
    return new Response(new Blob([new Uint8Array(result.audio)], { type: result.mime }), { headers: { "Content-Type": result.mime } });
  }

  return { handle: ttsRoute };
}
