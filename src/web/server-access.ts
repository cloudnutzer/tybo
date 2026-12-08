/** Sessions, Login-Bremse und Access-Prüfer mit veränderlichem CLI-Schlüssel und Listener-Port. */
import { ACCESS_REASON_TEXT, createAccessVerifier, type AccessResult } from "./access";
import { LOGIN_GLOBAL_MAX_FAILURES, LoginLimiter, SessionStore } from "./auth";
import type { CliToken } from "./cli-token";
import { remoteKind, type WebConfig } from "./config";
import { dirname, join } from "node:path";
import { DeviceStore } from "./devices";

import { ACCESS_LOG_INTERVAL_MS } from "./server-http";
import type { WebServerDeps } from "./server-types";

export async function createServerAccess({ config, deps, log }: {
  config: WebConfig;
  deps: Pick<WebServerDeps, "sessionFile" | "deviceFile" | "now" | "demo" | "review" | "accessCerts">;
  log: (message: string) => void;
}) {
  const sessions = new SessionStore({ file: deps.sessionFile, now: deps.now, password: config.password, log });
  await sessions.load();
  const devices = new DeviceStore({
    file: deps.deviceFile ?? (deps.sessionFile ? join(dirname(deps.sessionFile), "web-devices.json") : undefined),
    now: deps.now, password: config.password, log,
  });
  await devices.load();
  // Demo: eine eigene Session, die für Anfragen ohne gültiges Cookie gilt,
  // damit auch die SSE-Verbindung an eine echte Session gebunden ist
  const demoToken = deps.demo && !deps.review ? await sessions.create("loopback", true) : null;
  if (deps.review) log("Prüf-Server: Passwort-Anmeldung erforderlich, ausschließlich erfundene Daten, ohne Cloudflare Access");
  else if (deps.demo) log("Demo-Modus: ohne Anmeldung, nur auf 127.0.0.1");
  const limiter = new LoginLimiter({ now: deps.now, globalMaxFailures: LOGIN_GLOBAL_MAX_FAILURES });
  const now = deps.now ?? Date.now;
  // Zweites Schloss (Issue #99): ohne Access-Einstellungen gibt es keinen
  // Prüfer, und getunnelte Anfragen scheitern immer (sicherer Ausfall)
  const accessVerifier = config.access
    ? createAccessVerifier({ access: config.access, fetchCerts: deps.accessCerts, now, log })
    : null;
  // Weg von unterwegs (Issue #231): Tailscale nur für eine ts.net-Adresse ohne Access-Werte
  const remote = remoteKind(config);
  if (remote === "cloudflare" && !accessVerifier && !deps.review) {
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
    sessions, devices, demoToken, limiter, now, accessVerifier, remote, logAccess,
    // Beide Werte werden erst nach erfolgreichem Lauschen aktualisiert.
    cliToken: null as CliToken | null,
    hostCheck: { port: config.port, allowedHosts: config.allowedHosts },
  };
}
export type ServerAccess = Awaited<ReturnType<typeof createServerAccess>>;
