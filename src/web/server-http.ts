/** Gemeinsame HTTP-Konstanten, statische Dateien und abschließende Sicherheitsheader. */
import { realpath, stat } from "node:fs/promises";
import { extname, join, resolve, sep } from "node:path";
import { DEFAULT_AGENT } from "./agents";
import { brandHtmlResponse } from "./brand-asset";
import { SERVICE_WORKER_PATH, serviceWorkerResponse } from "./service-worker";
import { VOICE_AGENT_CONNECT_HOSTS, VOICE_AGENT_PAGE_PATH } from "./voice-agent-page";

export const COOKIE_NAME = "tybo_web";
export const MAX_BODY_BYTES = 64 * 1024;
/**
 * Nur für neue Chat-Nachrichten: 200.000 Zeichen (MAX_MESSAGE_CHARS) können
 * als JSON bis zu 12 Bytes pro Zeichen brauchen (\uXXXX\uXXXX), also 2,4 MB;
 * 64 KiB reichen dafür nicht.
 */
export const MAX_MESSAGE_BODY_BYTES = 2.5 * 1024 * 1024;
export { DEFAULT_AGENT };
/** Anhänge (Issue #72): POST ohne ID lädt hoch, GET mit ID lädt herunter */
export const ATTACHMENT_PATH = /^\/api\/conversations\/([^/]+)\/attachments(?:\/([^/]+))?$/;
export { TELEGRAM_ACTIVITY_PATH, TELEGRAM_RIGHTS_PATH } from "./topic-routes";
/** Anwesenheit offener Seiten (Issue #226) */
export const PRESENCE_PATH = "/api/presence";
export const DEFAULT_PUBLIC_DIR = join(import.meta.dir, "public");

export const SECURITY_HEADERS: Record<string, string> = {
  "Content-Security-Policy":
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; " +
    // Aufnahmen vor dem Senden abspielen (Issue #109): nur Objekt-URLs der eigenen Seite
    "media-src 'self' blob:; " +
    "connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; " +
    // Installierbare Web-App (Issue #224): ausdrücklich statt über default-src
    "worker-src 'self'; manifest-src 'self'",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  // Telefonhörer (Issue #257): Mikrofon und Kamera nur für die eigene Seite, nichts anderes
  "Permissions-Policy": "microphone=(self), camera=(self), geolocation=(), payment=()",
};

/**
 * Gesprächsseite eines Sprachagenten (/sa/<kennung>, Issue #494): connect-src
 * zusätzlich mit den Hosts des Anbieters, Mikrofon erlaubt, Kamera nicht. Alle
 * anderen Seiten behalten SECURITY_HEADERS unverändert, auch Sprechmodus und
 * Telefonhörer.
 */
export const VOICE_AGENT_PAGE_HEADERS: Record<string, string> = {
  ...SECURITY_HEADERS,
  "Content-Security-Policy": SECURITY_HEADERS["Content-Security-Policy"].replace(
    "connect-src 'self';",
    `connect-src 'self' ${VOICE_AGENT_CONNECT_HOSTS.join(" ")};`
  ),
  "Permissions-Policy": "microphone=(self), camera=(), geolocation=(), payment=(), autoplay=(self)",
};

/** Köpfe je Antwort: erweitert nur für eine ausgelieferte Gesprächsseite */
export function securityHeadersFor(path: string, status: number): Record<string, string> {
  return status === 200 && VOICE_AGENT_PAGE_PATH.test(path) ? VOICE_AGENT_PAGE_HEADERS : SECURITY_HEADERS;
}

/** Gesprächsseite ohne Login (Issue #494): 401 statt Umleitung, mit Weg zur Anmeldung */
export const LOGIN_REQUIRED_HTML =
  '<!doctype html><html lang="de"><head><meta charset="utf-8">' +
  '<meta name="viewport" content="width=device-width, initial-scale=1"><title>Anmeldung nötig</title>' +
  '<link rel="stylesheet" href="/style.css"></head><body class="login"><main class="login-panel">' +
  '<p>Dieses Gespräch gibt es nur nach der Anmeldung.</p><p><a href="/login">Zur Anmeldung</a></p>' +
  "</main></body></html>";

/** Höchstens so lange auf Buns server.stop() warten (siehe stop()) */
export const SERVER_STOP_WAIT_MS = 2_000;

/** Rückgabe von route(), wenn die Anfrage zur WebSocket-Verbindung wurde (Issue #257) */
export const UPGRADED = Symbol("upgraded");

/**
 * Ohne Session erreichbar, dazu /brand.js und /manifest.webmanifest. Host-,
 * Origin- und Access-Prüfung (Tunnel) gelten trotzdem. Nichts davon verrät
 * etwas über den Nutzer.
 */
export const PUBLIC_ASSETS: Record<string, string> = {
  "/login": "login.html",
  "/login.js": "login.js",
  "/theme.js": "theme.js",
  "/shell.js": "shell.js",
  "/style.css": "style.css",
  "/favicon.svg": "favicon.svg",
  // Favicons der Farbpaletten (Issues #1052, #1055), theme.js setzt sie je Palette
  "/favicon-wald-rot.svg": "favicon-wald-rot.svg",
  "/favicon-orchidee.svg": "favicon-orchidee.svg",
  "/favicon-poseidon.svg": "favicon-poseidon.svg",
  "/favicon-mitternacht-gold.svg": "favicon-mitternacht-gold.svg",
  "/favicon-aubergine.svg": "favicon-aubergine.svg",
  "/favicon-nachtgruen.svg": "favicon-nachtgruen.svg",
  "/favicon-kontrast.svg": "favicon-kontrast.svg",
  "/apple-touch-icon.png": "apple-touch-icon.png",
  // Symbole der installierbaren Web-App (Issue #224), aus scripts/web-icons.ts
  "/icon-192.png": "icon-192.png",
  "/icon-512.png": "icon-512.png",
  "/icon-maskable-512.png": "icon-maskable-512.png",
  // Service Worker und die Seite „nicht erreichbar" samt Knopf-Skript
  "/sw.js": "sw.js",
  "/offline.html": "offline.html",
  "/offline.js": "offline.js",
};

export const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json",
  ".txt": "text/plain; charset=utf-8",
};

export const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
/** Antwort auf getunnelte Anfragen ohne gültigen Access-Nachweis (Issue #99) */
export const ACCESS_DENIED_TEXT =
  "Zugang von unterwegs nur mit gültiger Cloudflare-Access-Anmeldung. Bitte die Seite neu laden und erneut anmelden.";
/** Gleiche Access-Meldungen im Log höchstens einmal pro Minute und Besucher */
export const ACCESS_LOG_INTERVAL_MS = 60 * 1000;
/** Web Push (Issue #225): ein Gerät umbenennen oder entfernen */
export const PUSH_DEVICE_PATH = /^\/api\/push\/subscriptions\/([^/]+)$/;
/** /api/keys/<name>; die Namensprüfung selbst macht ./keys */
export const KEY_PATH = /^\/api\/keys\/([^/]*)$/;

export function readCookie(req: Request, name: string): string | null {
  for (const part of (req.headers.get("cookie") ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

/** Secure nur über den Tunnel (https); im Heimnetz läuft http, dort würde der Browser es verwerfen */
export function sessionCookie(token: string, maxAgeSeconds: number, secure = false): string {
  return `${COOKIE_NAME}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAgeSeconds}${secure ? "; Secure" : ""}`;
}

export function text(body: string, status: number): Response {
  return new Response(body, { status, headers: { "Content-Type": "text/plain; charset=utf-8" } });
}

export function redirect(location: string): Response {
  return new Response(null, { status: 302, headers: { Location: location } });
}

/**
 * Löst einen URL-Pfad sicher unter `publicDir` auf. null bei allem, was
 * nach Traversal, versteckter Datei oder ungewöhnlichen Zeichen aussieht.
 */
export async function resolvePublicFile(publicDir: string, urlPath: string): Promise<string | null> {
  let decoded: string;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    return null;
  }
  if (!/^\/[A-Za-z0-9._\/-]*$/.test(decoded)) return null;
  const segments = decoded.split("/").slice(1);
  if (segments.some(s => s === "" || s.startsWith("."))) return null;
  const root = await realpath(publicDir).catch(() => null);
  if (!root) return null;
  const candidate = resolve(root, ...segments);
  if (!candidate.startsWith(root + sep)) return null;
  const real = await realpath(candidate).catch(() => null);
  if (!real || !real.startsWith(root + sep)) return null;
  const info = await stat(real).catch(() => null);
  return info?.isFile() ? real : null;
}

export async function serveFile(publicDir: string, urlPath: string, uiVersion: string): Promise<Response | null> {
  const file = await resolvePublicFile(publicDir, urlPath);
  if (!file) return null;
  // Name aus src/brand.ts in Titel und Wortmarke (Issue #100), Oberflächen-Version (Issue #111)
  if (extname(file).toLowerCase() === ".html") return brandHtmlResponse(file, uiVersion);
  // Service Worker (Issue #224): Version und Name eingesetzt, neue Bytes je Oberflächen-Version
  if (urlPath === SERVICE_WORKER_PATH) return serviceWorkerResponse(file, uiVersion);
  const type = CONTENT_TYPES[extname(file).toLowerCase()] ?? "application/octet-stream";
  return new Response(Bun.file(file), { headers: { "Content-Type": type } });
}

export const DEMO_HOST = "127.0.0.1";

export function finalize(res: Response, path: string): Response {
  for (const [k, v] of Object.entries(securityHeadersFor(path, res.status))) {
    // HTML aus Meldungen bringt seine eigene, strengere Regel mit (./files),
    // dazu X-Frame-Options SAMEORIGIN für den Betrachter der eigenen Seite (Issue #708)
    if ((k === "Content-Security-Policy" || k === "X-Frame-Options") && res.headers.has(k)) continue;
    res.headers.set(k, v);
  }
  const api = path === "/api" || path.startsWith("/api/");
  res.headers.set("Cache-Control", api || res.status >= 300 ? "no-store" : "no-cache");
  return res;
}
