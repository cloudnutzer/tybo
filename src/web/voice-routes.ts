/** Sprachstatus sowie Aufnahme, Verwaltung und Probe der eigenen Stimmen. */
import type { CallPort } from "./call";
import { voiceStatusBody, VOICE_TEXT, type VoicePort } from "./voice";
import { SPEECH_TEXT, type createRateLimit } from "./speech";
import {
  consentFromQuery, createRefusalResponse, MAX_VOICE_UPLOAD_BYTES, VOICE_CLONE_TEXT,
  VOICE_ITEM_PATH, VOICES_PATH, type VoiceClonePort,
} from "./voice-clone";
import { BodyTooLarge, discardBody, errorName, json, methodNotAllowed, readLimitedBytes, type RouteRequest } from "./route-http";

interface VoicePorts {
  voice?: VoicePort;
  call?: Pick<CallPort, "status">;
  voiceClone?: VoiceClonePort;
}

export function createVoiceRoutes({ deps, ttsLimit, log }: {
  deps: VoicePorts;
  ttsLimit: ReturnType<typeof createRateLimit>;
  log: (message: string) => void;
}) {
  async function status({ method }: { method: string }): Promise<Response> {
    if (method !== "GET") return methodNotAllowed("GET");
    if (!deps.voice) return json({ error: VOICE_TEXT.notConfigured }, 503);
    return json(await voiceStatusBody(deps.voice, deps.call));
  }

  /** Vor dem Lesen: Web-Kanal, Einwilligung, WAV-Typ und Größenangabe prüfen. */
  async function voiceCreateRoute({ req, params, auth }: Pick<RouteRequest, "req" | "auth"> & { params: URLSearchParams }): Promise<Response> {
    const reject = async (res: Response) => {
      await discardBody(req);
      return res;
    };
    const port = deps.voiceClone;
    if (!port) return reject(json({ error: VOICE_CLONE_TEXT.notConfigured }, 503));
    if (auth.source !== "web") return reject(json({ error: "Nur aus der WebUI", reason: "kanal" }, 403));
    if (!consentFromQuery(params)) {
      const r = createRefusalResponse("einwilligung");
      return reject(json(r.body, r.status));
    }
    const type = (req.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
    if (type !== "audio/wav") {
      const r = createRefusalResponse("format");
      return reject(json(r.body, r.status));
    }
    const declared = Number(req.headers.get("content-length"));
    const tooBig = () => {
      const r = createRefusalResponse("zu-gross");
      return json(r.body, r.status);
    };
    if (Number.isFinite(declared) && declared > MAX_VOICE_UPLOAD_BYTES) return reject(tooBig());
    let bytes: Buffer;
    try {
      bytes = await readLimitedBytes(req, MAX_VOICE_UPLOAD_BYTES);
    } catch (e) {
      if (e instanceof BodyTooLarge) return tooBig();
      throw e;
    }
    try {
      const result = await port.create({
        name: params.get("name") ?? "",
        consent: true,
        device: req.headers.get("user-agent") ?? "",
        audio: new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength),
      });
      if (!result.ok) {
        const r = createRefusalResponse(result.reason);
        return json(r.body, r.status);
      }
      log("Eigene Stimme angelegt");
      return json({ voice: result.voice }, 201);
    } catch (e) {
      log(`Eigene Stimme nicht gespeichert (${errorName(e)})`);
      return json({ error: VOICE_CLONE_TEXT.failed }, 500);
    }
  }

  /** Body schon gelesen; unbekannte Unterpfade laufen bis zur zentralen 404 weiter. */
  async function voiceRoutes({ path, method }: { path: string; method: string }): Promise<Response | null> {
    if (path === VOICES_PATH) {
      if (method !== "GET") return methodNotAllowed("GET, POST");
      if (!deps.voiceClone) return json({ error: VOICE_CLONE_TEXT.notConfigured }, 503);
      return json(await deps.voiceClone.list());
    }
    const m = VOICE_ITEM_PATH.exec(path);
    if (!m) return null;
    const port = deps.voiceClone;
    const id = m[1];
    const action = m[2];
    if (!action) {
      if (method !== "DELETE") return methodNotAllowed("DELETE");
      if (!port) return json({ error: VOICE_CLONE_TEXT.notConfigured }, 503);
      const removed = await port.remove(id);
      if (!removed) return json({ error: VOICE_CLONE_TEXT.unknown, reason: "unbekannt" }, 404);
      log("Eigene Stimme gelöscht");
      return json({ ok: true });
    }
    if (method !== "POST") return methodNotAllowed("POST");
    if (!port) return json({ error: VOICE_CLONE_TEXT.notConfigured }, 503);
    if (action === "use") {
      const r = await port.use(id);
      if (r.ok) return json({ ok: true });
      if (r.reason === "unbekannt") return json({ error: VOICE_CLONE_TEXT.unknown, reason: "unbekannt" }, 404);
      if (r.reason === "engine") return json({ error: VOICE_CLONE_TEXT.engine, reason: "engine" }, 409);
      return json({ error: VOICE_CLONE_TEXT.settings, reason: "settings" }, 500);
    }
    // Probe: zählt wie jede Sprachausgabe gegen das gemeinsame Rate-Limit
    const allowed = ttsLimit.take();
    if (!allowed.ok) {
      return json({ error: SPEECH_TEXT.ttsRate, reason: "zu-viele" }, 429, { "Retry-After": String(Math.ceil(allowed.retryAfterMs / 1000)) });
    }
    let r;
    try {
      r = await port.probe(id);
    } catch (e) {
      log(`Probe der eigenen Stimme fehlgeschlagen (${errorName(e)})`);
      r = { ok: false as const, reason: "failed" as const };
    }
    if (!r.ok) {
      if (r.reason === "unbekannt") return json({ error: VOICE_CLONE_TEXT.unknown, reason: "unbekannt" }, 404);
      if (r.reason === "engine") return json({ error: VOICE_CLONE_TEXT.engine, reason: "engine" }, 409);
      return json({ error: VOICE_CLONE_TEXT.probeFailed, reason: "fehlgeschlagen" }, 502);
    }
    return new Response(new Blob([new Uint8Array(r.audio)], { type: "audio/wav" }), { headers: { "Content-Type": "audio/wav", "Cache-Control": "no-store" } });
  }

  return { status, create: voiceCreateRoute, handle: voiceRoutes };
}
