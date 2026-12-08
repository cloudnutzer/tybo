/** Passwort-Anmeldung nach Host-, Origin- und Körperprüfung. */
import { LOGIN_GLOBAL_LOCK_TEXT, type LoginLimiter, passwordMatches, type RequestOrigin, type SessionStore } from "./auth";
import { isLoopbackAddress } from "./cli-token";
import { json, methodNotAllowed } from "./route-http";
import { SessionCapacityError, SESSION_TTL_MS, TOOL_SESSION_TTL_MS } from "./session-data";
import { sessionCookie } from "./server-http";

export async function loginRoute({ method, body, limiter, limiterKey, who, origin, password: expected, sessions, log, viaTerminal, notifyLoginLock }: {
  method: string; body: string; limiter: LoginLimiter; limiterKey: string; who: string;
  origin: RequestOrigin; password: string; sessions: SessionStore; log: (message: string) => void;
  viaTerminal: boolean;
  notifyLoginLock?: () => Promise<unknown>;
}): Promise<Response> {
  if (method !== "POST") return methodNotAllowed("POST");
  // Ein gültiger lokaler Schlüssel bleibt auch bei gesperrtem Passwort-Login nutzbar.
  if (viaTerminal) {
    try {
      const token = await sessions.create("werkzeug");
      log("Werkzeug-Anmeldung über Loopback");
      return json({ ok: true }, 200, { "Set-Cookie": sessionCookie(token, TOOL_SESSION_TTL_MS / 1000, false) });
    } catch (error) {
      if (error instanceof SessionCapacityError) return json({ error: error.message }, 429);
      throw error;
    }
  }
  if (limiter.isPasswordBlocked(limiterKey)) {
    log(`Login gesperrt für ${who} (zu viele Fehlversuche)`);
    return json({ error: "Zu viele Fehlversuche, bitte später erneut versuchen" }, 429, { "Retry-After": "900" });
  }
  let password: unknown;
  try { password = JSON.parse(body)?.password; }
  catch { return json({ error: "Ungültige Anfrage" }, 400); }
  if (typeof password !== "string") return json({ error: "Ungültige Anfrage" }, 400);
  if (!passwordMatches(password, expected)) {
    if (limiter.recordPasswordFailure(limiterKey)) {
      log(LOGIN_GLOBAL_LOCK_TEXT);
      try { await notifyLoginLock?.(); }
      catch { log("Meldung über die Login-Gesamtsperre konnte nicht an den Nutzer zugestellt werden"); }
    }
    log(`Fehlgeschlagener Login von ${who}`);
    return json({ error: "Falsches Passwort" }, 401);
  }
  const source = origin.local ? "loopback" : origin.via ? "tunnel" : isLoopbackAddress(origin.clientIp) ? "unbekannt" : "heimnetz";
  const token = await sessions.create(source);
  log(`Login von ${who}`);
  return json({ ok: true }, 200, { "Set-Cookie": sessionCookie(token, SESSION_TTL_MS / 1000, origin.tunneled) });
}
