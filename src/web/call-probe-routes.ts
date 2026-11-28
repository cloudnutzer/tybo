/** Beide Telefonhörer-Proben; der Call-Manager und seine Lebensdauer bleiben im Server. */
import type { CallPort } from "./call";
import {
  CALL_PROBE_TEXT, CALL_PROBE_TIMEOUT_MS, CALL_VOICE_PROBE_TEXT, CALL_VOICE_PROBE_TIMEOUT_MS,
  type createProbeLimiter,
} from "./call-probe";
import { json, methodNotAllowed, type RouteRequest } from "./route-http";

interface CallProbePorts {
  call?: Pick<CallPort, "probe" | "voiceProbe">;
  callProbeTimeoutMs?: number;
  callVoiceProbeTimeoutMs?: number;
}

export function createCallProbeRoutes({ deps, activeCalls, probeLimiter, voiceProbeLimiter }: {
  deps: CallProbePorts;
  activeCalls: () => number;
  probeLimiter: ReturnType<typeof createProbeLimiter>;
  voiceProbeLimiter: ReturnType<typeof createProbeLimiter>;
}) {
  async function callProbeRoute({ method, keepOpen }: Pick<RouteRequest, "method" | "keepOpen">): Promise<Response> {
    if (method !== "POST") return methodNotAllowed("POST");
    const run = deps.call?.probe;
    if (!run) return json({ error: CALL_PROBE_TEXT.notConfigured }, 503);
    // Während eines Gesprächs nicht: die Probe stünde neben der laufenden Sitzung und verzerrte beide
    if (activeCalls() > 0) return json({ error: CALL_PROBE_TEXT.busy, reason: "besetzt" }, 409);
    if (!probeLimiter.take()) {
      return json({ error: CALL_PROBE_TEXT.tooMany, reason: "zu-viele" }, 429, { "Retry-After": String(probeLimiter.retryAfterSeconds()) });
    }
    // Drei Turns über den Modellweg dauern länger als Buns Ruhezeit
    keepOpen();
    // Nach dem Zeitlimit endet auch die Arbeit: das Signal schließt den Weg, keine weitere Testfrage
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<"timeout">(resolve => {
      timer = setTimeout(() => {
        abort.abort();
        resolve("timeout");
      }, deps.callProbeTimeoutMs ?? CALL_PROBE_TIMEOUT_MS);
    });
    try {
      const result = await Promise.race([run.call(deps.call, { signal: abort.signal }).catch(() => ({ ok: false as const, reason: CALL_PROBE_TEXT.failed })), timeout]);
      if (result === "timeout") return json({ error: CALL_PROBE_TEXT.timeout, reason: "zeitlimit" }, 504);
      return json({ probe: result });
    } finally {
      clearTimeout(timer);
    }
  }

  async function callVoiceProbeRoute({ method, keepOpen }: Pick<RouteRequest, "method" | "keepOpen">): Promise<Response> {
    if (method !== "POST") return methodNotAllowed("POST");
    const run = deps.call?.voiceProbe;
    if (!run) return json({ error: CALL_VOICE_PROBE_TEXT.notConfigured }, 503);
    if (activeCalls() > 0) return json({ error: CALL_VOICE_PROBE_TEXT.busy, reason: "besetzt" }, 409);
    if (!voiceProbeLimiter.take()) {
      return json({ error: CALL_VOICE_PROBE_TEXT.tooMany, reason: "zu-viele" }, 429, { "Retry-After": String(voiceProbeLimiter.retryAfterSeconds()) });
    }
    keepOpen();
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<"timeout">(resolve => {
      timer = setTimeout(() => {
        abort.abort();
        resolve("timeout");
      }, deps.callVoiceProbeTimeoutMs ?? CALL_VOICE_PROBE_TIMEOUT_MS);
    });
    try {
      const result = await Promise.race([run.call(deps.call, { signal: abort.signal }).catch(() => ({ ok: false as const, reason: CALL_VOICE_PROBE_TEXT.failed })), timeout]);
      if (result === "timeout") return json({ error: CALL_VOICE_PROBE_TEXT.timeout, reason: "zeitlimit" }, 504);
      if (!result.ok) return json({ error: result.reason, reason: "fehlgeschlagen" }, 422);
      return new Response(new Uint8Array(result.audio), {
        status: 200,
        headers: {
          "Content-Type": "audio/wav",
          "Cache-Control": "no-store",
          "X-Tybo-Voice": result.provider,
          "X-Tybo-First-Audio-Ms": String(Math.round(result.firstMs)),
        },
      });
    } finally {
      clearTimeout(timer);
    }
  }

  return { probe: callProbeRoute, voiceProbe: callVoiceProbeRoute };
}
