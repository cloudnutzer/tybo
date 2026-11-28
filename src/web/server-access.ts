/** Sessions, Login-Bremse und Access-Prüfer mit veränderlichem CLI-Schlüssel und Listener-Port. */
import { ACCESS_REASON_TEXT, createAccessVerifier, type AccessResult } from "./access";
import { LoginLimiter, SessionStore } from "./auth";
import type { CliToken } from "./cli-token";
import { remoteKind, type WebConfig } from "./config";

import { ACCESS_LOG_INTERVAL_MS } from "./server-http";
import type { WebServerDeps } from "./server-types";

export async function createServerAccess({ config, deps, log }: {
  config: WebConfig;
  deps: Pick<WebServerDeps, "sessionFile" | "now" | "demo" | "accessCerts">;
  log: (message: string) => void;
}) {
  const sessions = new SessionStore({ file: deps.sessionFile, now: deps.now, password: config.password, log });
  await sessions.load();
  // Demo: eine eigene Session, die für Anfragen ohne gültiges Cookie gilt,
  // damit auch die SSE-Verbindung an eine echte Session gebunden ist
  const demoToken = deps.demo ? await sessions.create() : null;
  if (deps.demo) log("Demo-Modus: ohne Anmeldung, nur auf 127.0.0.1");
  const limiter = new LoginLimiter({ now: deps.now });
  const now = deps.now ?? Date.now;
  // Zweites Schloss (Issue #99): ohne Access-Einstellungen gibt es keinen
  // Prüfer, und getunnelte Anfragen scheitern immer (sicherer Ausfall)
  const accessVerifier = config.access
    ? createAccessVerifier({ access: config.access, fetchCerts: deps.accessCerts, now, log })
    : null;
  // Weg von unterwegs (Issue #231): Tailscale nur für eine ts.net-Adresse ohne Access-Werte
  const remote = remoteKind(config);
  if (remote === "cloudflare" && !accessVerifier) {
    log("WEB_PUBLIC_ORIGIN ist gesetzt, Cloudflare Access aber nicht (WEB_ACCESS_TEAM, WEB_ACCESS_AUD): Anfragen über den Tunnel werden abgelehnt");
  }
  if (remote === "tailscale") log("Zugang von unterwegs über Tailscale (WEB_PUBLIC_ORIGIN), Anmeldung mit dem WebUI-Passwort");
  const accessLogged = new Map<string, number>();
  /** Nur Ergebnis und Grund, nie das Token; gleiche Meldungen gebremst */
  function logAccess(who: string, result: AccessResult): void {
    const line = result.ok ? `Access ok für ${who}` : `Access abgelehnt für ${who}: ${ACCESS_REASON_TEXT[result.reason]}`;
    const t = now();
    const last = accessLogged.get(line);
    if (last !== undefined && t - last < ACCESS_LOG_INTERVAL_MS) return;
    if (accessLogged.size > 500) accessLogged.clear();
    accessLogged.set(line, t);
    log(line);
  }
  return {
    sessions, demoToken, limiter, now, accessVerifier, remote, logAccess,
    // Beide Werte werden erst nach erfolgreichem Lauschen aktualisiert.
    cliToken: null as CliToken | null,
    hostCheck: { port: config.port, allowedHosts: config.allowedHosts },
  };
}
export type ServerAccess = Awaited<ReturnType<typeof createServerAccess>>;
