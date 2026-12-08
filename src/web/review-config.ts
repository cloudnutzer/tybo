/** Startgrenzen des Prüf-Servers; dieses Modul hat keine Seiteneffekte. */
import { readdirSync } from "node:fs";
import { loadWebConfig, parsePublicOrigin, remoteKind, type WebConfig } from "./config";

export const REVIEW_MIN_PASSWORD_LENGTH = 24;

/** Vor Demo-Import und Dateianlage prüfen, auch bei direktem Server-Aufruf. */
export function assertReviewConfig(config: WebConfig, demo: boolean | undefined): void {
  if (demo !== true) throw new Error("Prüf-Server braucht demo: true");
  if (config.host !== "127.0.0.1") throw new Error("Prüf-Server nur auf 127.0.0.1");
  if ([...config.password.trim()].length < REVIEW_MIN_PASSWORD_LENGTH) {
    throw new Error("Prüf-Server braucht WEB_PASSWORD mit mindestens 24 Zeichen");
  }
  if (!config.publicOrigin || parsePublicOrigin(config.publicOrigin) !== config.publicOrigin || remoteKind(config) !== "cloudflare") {
    throw new Error("Prüf-Server braucht WEB_PUBLIC_ORIGIN als öffentliche https-Adresse für Cloudflare");
  }
  if (config.access || config.allowedHosts.length) {
    throw new Error("Prüf-Server erlaubt keine Access-Einstellungen oder zusätzlichen Hosts");
  }
}

/** Bun kann .env bereits geladen haben: zuerst die Prozessumgebung prüfen. Nie Werte ausgeben. */
export function reviewEnvironmentError(env: Record<string, string | undefined>, cwd: string, projectRoot: string): string | null {
  for (const name of Object.keys(env)) {
    if (name.startsWith("WEB_")) continue;
    if (/^(TELEGRAM_|SUPABASE_|APNS_)|^CONVEX_URL$|_(?:API_KEY|TOKEN|SECRET|KEY)$/i.test(name)) {
      return "Prüf-Server: fremde Zugangsdaten in der Umgebung; Start verweigert";
    }
  }
  // Nur der eigene Passwortzugang ist erlaubt. Auch abgeschaltete Dev-Schalter sind hier ein Fehler.
  if (["WEB_DEV_DEMO", "WEB_DEV_SPEECH", "WEB_DEV_PUSH", "WEB_ACCESS_TEAM", "WEB_ACCESS_AUD"].some(name => env[name] !== undefined)
    || Object.keys(env).some(name => name.startsWith("WEB_PUSH_"))) {
    return "Prüf-Server: Demo-, Sprach-, Push- oder Access-Schalter sind hier nicht erlaubt";
  }
  for (const dir of new Set([cwd, projectRoot])) {
    try {
      if (readdirSync(dir).some(name => name === ".env" || name.startsWith(".env."))) {
        return "Prüf-Server: .env oder .env.* im Arbeits- oder Projektordner; Start verweigert";
      }
    } catch {
      return "Prüf-Server: Arbeits- oder Projektordner nicht prüfbar; Start verweigert";
    }
  }
  return null;
}

export function loadReviewConfig(env: Record<string, string | undefined>): WebConfig {
  const result = loadWebConfig({ ...env, WEB_ENABLED: "true", WEB_PORT: env.WEB_PORT ?? "3199" });
  if (result.status !== "ok") throw new Error(result.status === "invalid" ? result.reason : "Prüf-Server nicht aktiviert");
  assertReviewConfig(result.config, true);
  return result.config;
}
