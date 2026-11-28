/** Sprachagenten-API und Verwaltung; Seiten und Anmeldung bleiben zentral. */
import { decodeSegment, json, methodNotAllowed, type RouteRequest } from "./route-http";
import { VOICE_AGENT_SESSION_TEXT, type VoiceAgentSessionPort } from "./voice-agent-page";
import { parseVersionParam, VOICE_AGENT_ADMIN_TEXT, type VoiceAgentAdminPort } from "./voice-agent-admin";

interface VoiceAgentPorts {
  voiceAgentSessions?: VoiceAgentSessionPort;
  voiceAgentAdmin?: VoiceAgentAdminPort;
}

type AgentRequest = Pick<RouteRequest, "method" | "body" | "auth" | "keepOpen">;

export function createVoiceAgentRoutes({ deps }: { deps: VoiceAgentPorts }) {
  /** Token und Ende nur aus dem Browser; Status auch aus dem Terminal. */
  async function voiceAgentRoute({ rawKennung, sub, method, body, auth, keepOpen }: AgentRequest & { rawKennung: string; sub: string }): Promise<Response> {
    const port = deps.voiceAgentSessions;
    const allow = sub ? "POST" : "GET";
    if (method !== allow) return methodNotAllowed(allow);
    if (!port) return json({ error: VOICE_AGENT_SESSION_TEXT.notConfigured }, 503);
    const kennung = decodeSegment(rawKennung);
    if (kennung === null) return json({ error: VOICE_AGENT_SESSION_TEXT.unknown, reason: "unbekannt" }, 404);
    if (sub && auth.source !== "web") return json({ error: VOICE_AGENT_SESSION_TEXT.browserOnly }, 403);
    // Statusabrufe beim Anbieter (je höchstens VOICE_AGENT_PROVIDER_TIMEOUT_MS),
    // beim Ende mehrere mit Wartezeiten, beim Start dazu der Tokenabruf: zusammen
    // länger als Buns Ruhezeit von 10 Sekunden. Begrenzt ist jeder einzelne Abruf.
    keepOpen();
    const result =
      sub === "/session"
        ? await port.start(kennung)
        : sub === "/session/end"
          ? await port.end(kennung, body)
          : await port.info(kennung);
    return json(result.body, result.status, result.headers ?? {});
  }

  /** Lesen auch im Terminal, Schreiben nur im Browser; Löschen mit Bestätigung. */
  async function voiceAgentAdminRoute({ rawKennung, action, method, body, auth, params, keepOpen }: AgentRequest & {
    rawKennung: string | undefined;
    action: string;
    params: URLSearchParams;
  }): Promise<Response> {
    const port = deps.voiceAgentAdmin;
    const allow = action === "" || action === "rezept" ? "GET" : "POST";
    if (method !== allow) return methodNotAllowed(allow);
    if (!port) return json({ error: VOICE_AGENT_ADMIN_TEXT.notConfigured }, 503);
    if (action === "") return result((await port.list()));
    const kennung = decodeSegment(rawKennung ?? "");
    if (kennung === null || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(kennung)) return json({ error: VOICE_AGENT_ADMIN_TEXT.unknown, reason: "unbekannt" }, 404);
    if (action === "rezept") {
      const version = parseVersionParam(params.get("version"));
      if (version !== null && Number.isNaN(version)) return json({ error: VOICE_AGENT_ADMIN_TEXT.noVersion, reason: "keine_version" }, 404);
      // Die Minuten im Browser fragen beim Anbieter nach (je Abruf bis zu
      // zehn Sekunden), zusammen länger als Buns Ruhezeit
      keepOpen();
      return result(await port.detail(kennung, version));
    }
    if (auth.source !== "web") return json({ error: VOICE_AGENT_ADMIN_TEXT.browserOnly }, 403);
    // Testen und Löschen fragen beim Anbieter nach, das dauert länger als Buns Ruhezeit
    keepOpen();
    if (action === "test") return result(await port.test(kennung));
    if (action === "link") return result(await port.link(kennung));
    let confirmed = false;
    try {
      confirmed = JSON.parse(body || "{}")?.bestaetigt === true;
    } catch {
      return json({ error: VOICE_AGENT_SESSION_TEXT.invalid }, 400);
    }
    if (!confirmed) return json({ error: VOICE_AGENT_ADMIN_TEXT.confirm, reason: "bestaetigung" }, 400);
    return result(await port.remove(kennung));

    function result(r: { status: number; body: Record<string, unknown> }): Response {
      return json(r.body, r.status);
    }
  }

  return { session: voiceAgentRoute, admin: voiceAgentAdminRoute };
}
