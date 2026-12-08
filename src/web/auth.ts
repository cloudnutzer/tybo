/**
 * Anmeldung der WebUI: Passwortvergleich, Sessions, Login-Bremse und die
 * Host-/Origin-Prüfungen (docs/webui/decisions/0002-sicherheit.md).
 *
 * Sessions: Der Browser bekommt ein zufälliges Token (32 Byte). Auf der
 * Platte (data/web-sessions.json, Rechte 0600) liegen dessen SHA-256-Hash
 * und ein gesalzener scrypt-Fingerabdruck des Passworts. Ein Neustart erhält
 * die Sitzungen nur bei unverändertem Passwort; die Datei allein gibt keinen Zugang.
 */

import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from "node:crypto";
import { chmod, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { isIP } from "node:net";
import { networkInterfaces } from "node:os";
import { dirname, join } from "node:path";
import { isLoopbackAddress } from "./cli-token";
import type { RemoteKind } from "./config";
import {
  MAX_SESSIONS, MAX_TOOL_SESSIONS, readSession, SessionCapacityError, sessionExpired,
  SESSION_TTL_MS, SESSION_USE_WRITE_MS, TOOL_SESSION_TTL_MS,
  type PublicSession, type SessionOrigin, type StoredSession,
} from "./session-data";

export { SESSION_TTL_MS } from "./session-data";
export const LOGIN_MAX_FAILURES = 10;
export const LOGIN_WINDOW_MS = 15 * 60 * 1000;
export const LOGIN_GLOBAL_MAX_FAILURES = 50;
export const LOGIN_GLOBAL_LOCK_TEXT = "Die WebUI-Anmeldung mit Passwort ist nach 50 Fehlversuchen über verschiedene Adressen für 15 Minuten gesperrt. Bestehende Sitzungen und lokale Werkzeuge bleiben nutzbar.";

export const DEFAULT_SESSION_FILE = join(
  process.env.GO_PROJECT_ROOT || process.cwd(),
  "data",
  "web-sessions.json"
);

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const HASH_PATTERN = /^[0-9a-f]{64}$/;

function sha256(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

/**
 * Zeitkonstanter Vergleich: beide Seiten werden erst gehasht, damit auch
 * unterschiedliche Längen keinen frühen Abbruch verraten.
 */
export function passwordMatches(input: unknown, expected: string): boolean {
  if (typeof input !== "string" || !expected) return false;
  return timingSafeEqual(sha256(input), sha256(expected));
}

export function hashToken(token: string): string {
  return sha256(token).toString("hex");
}

export interface PasswordFingerprint {
  algorithm: "scrypt";
  salt: string;
  hash: string;
}

export function isFingerprint(value: unknown): value is PasswordFingerprint {
  const fp = value as Partial<PasswordFingerprint> | null;
  return fp?.algorithm === "scrypt" && typeof fp.salt === "string" && /^[0-9a-f]{32}$/.test(fp.salt)
    && typeof fp.hash === "string" && HASH_PATTERN.test(fp.hash);
}

function passwordHash(password: string, salt: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, Buffer.from(salt, "hex"), 32, (error, hash) => error ? reject(error) : resolve(hash));
  });
}

export async function fingerprint(password: string): Promise<PasswordFingerprint> {
  const salt = randomBytes(16).toString("hex");
  return { algorithm: "scrypt", salt, hash: (await passwordHash(password, salt)).toString("hex") };
}

export async function matchesFingerprint(password: string, saved: PasswordFingerprint): Promise<boolean> {
  return timingSafeEqual(await passwordHash(password, saved.salt), Buffer.from(saved.hash, "hex"));
}

interface SessionFile {
  version: 1;
  passwordFingerprint?: PasswordFingerprint;
  sessions: StoredSession[];
}

export interface SessionStoreOptions {
  file?: string;
  now?: () => number;
  ttlMs?: number;
  password?: string;
  log?: (message: string) => void;
}

export class SessionStore {
  private readonly file: string;
  private readonly now: () => number;
  private readonly ttlMs: number;
  private readonly password: string | undefined;
  private readonly log: (message: string) => void;
  private passwordFingerprint: PasswordFingerprint | undefined;
  private readonly sessions = new Map<string, StoredSession>();
  /** Die lokale Demo bleibt auch bei vielen Anmeldungen erreichbar. */
  private readonly protectedHashes = new Set<string>();
  private usageWriteAt: number;
  private writeChain: Promise<void> = Promise.resolve();

  constructor(options: SessionStoreOptions = {}) {
    this.file = options.file ?? DEFAULT_SESSION_FILE;
    this.now = options.now ?? Date.now;
    this.ttlMs = options.ttlMs ?? SESSION_TTL_MS;
    this.password = options.password;
    this.log = options.log ?? (() => {});
    this.usageWriteAt = this.now();
  }

  /**
   * Liest die Datei. Fehlende oder kaputte Dateien ergeben keine Sessions,
   * nie eine Anmeldung. Einzelne kaputte Einträge werden übersprungen.
   */
  async load(): Promise<void> {
    this.sessions.clear();
    this.protectedHashes.clear();
    this.passwordFingerprint = undefined;
    let parsed: unknown;
    try {
      parsed = JSON.parse(await readFile(this.file, "utf8"));
    } catch {
      return;
    }
    const list = (parsed as Partial<SessionFile> | null)?.sessions;
    if (!Array.isArray(list)) return;
    const now = this.now();
    for (const entry of list) {
      const session = readSession(entry);
      if (!session || sessionExpired(session, now) || [...this.sessions.values()].some(s => s.id === session.id)) continue;
      this.sessions.set(session.hash, session);
    }
    this.trim();
    const saved = (parsed as Partial<SessionFile>).passwordFingerprint;
    if (isFingerprint(saved)) this.passwordFingerprint = saved;
    // Ohne Passwort (etwa im Terminal bei angehaltenem Bot) nur lesen und bewahren.
    if (this.password === undefined) { await this.persist(); return; }
    if (isFingerprint(saved) && await matchesFingerprint(this.password, saved)) { await this.persist(); return; }
    const changed = saved !== undefined;
    const revoked = changed ? this.sessions.size : 0;
    if (changed) this.sessions.clear();
    this.passwordFingerprint = await fingerprint(this.password);
    // Auch ohne nächsten Login sofort schreiben: Altbestand nur einmal übernehmen,
    // und bei A → B → A dürfen die Sitzungen von A nicht wiederkehren.
    await this.persist();
    if (changed) this.log(`Passwort-Fingerabdruck geändert: ${revoked} WebUI-Sitzungen verworfen`);
  }

  /** Legt eine Session an und gibt das Token zurück (nur für das Cookie). */
  async create(origin: SessionOrigin = "unbekannt", protect = false): Promise<string> {
    this.prune();
    // Werkzeuge nutzen höchstens fünf freie Plätze und verdrängen nie Browser.
    if (origin === "werkzeug" && this.sessions.size >= MAX_SESSIONS
      && ![...this.sessions.values()].some(s => s.origin === "werkzeug" && !this.protectedHashes.has(s.hash))) {
      throw new SessionCapacityError();
    }
    const token = randomBytes(32).toString("base64url");
    const now = this.now();
    const hash = hashToken(token);
    this.sessions.set(hash, {
      hash, id: randomUUID(), createdAt: now, lastUsedAt: now, origin,
      expires: now + Math.min(this.ttlMs, origin === "werkzeug" ? TOOL_SESSION_TTL_MS : SESSION_TTL_MS),
    });
    if (protect) this.protectedHashes.add(hash);
    this.trim(hash);
    await this.persist();
    return token;
  }

  isValid(token: string | null | undefined): boolean {
    if (!token || !TOKEN_PATTERN.test(token)) return false;
    const hash = hashToken(token);
    const session = this.sessions.get(hash);
    if (!session) return false;
    const now = this.now();
    if (sessionExpired(session, now)) {
      this.sessions.delete(hash);
      return false;
    }
    session.lastUsedAt = now;
    if (now - this.usageWriteAt >= SESSION_USE_WRITE_MS) {
      void this.persist().catch(() => this.log("Letzte Sitzungsnutzung konnte nicht gespeichert werden"));
    }
    return true;
  }

  /** Wartet auch auf gedrosselte Nutzungs-Schreibvorgänge, etwa beim Serverstopp. */
  async flush(): Promise<void> { await this.writeChain; }

  private prune(): void {
    for (const [hash, session] of this.sessions) if (sessionExpired(session, this.now())) this.sessions.delete(hash);
  }

  private trim(newHash?: string): void {
    const oldest = [...this.sessions.values()].filter(s => !this.protectedHashes.has(s.hash) && s.hash !== newHash)
      .sort((a, b) => a.lastUsedAt - b.lastUsedAt || a.createdAt - b.createdAt);
    const tools = oldest.filter(s => s.origin === "werkzeug");
    let toolCount = [...this.sessions.values()].filter(s => s.origin === "werkzeug").length;
    for (const s of [...tools, ...oldest.filter(s => s.origin !== "werkzeug")]) {
      if (this.sessions.size <= MAX_SESSIONS && toolCount <= MAX_TOOL_SESSIONS) break;
      this.sessions.delete(s.hash);
      if (s.origin === "werkzeug") toolCount--;
    }
  }

  list(currentHash = ""): PublicSession[] {
    this.prune();
    return [...this.sessions.values()].sort((a, b) => b.lastUsedAt - a.lastUsedAt).map(s => ({
      id: s.id, createdAt: s.createdAt, lastUsedAt: s.lastUsedAt, expires: s.expires, origin: s.origin, current: s.hash === currentHash,
    }));
  }

  /** Öffentliche Kennung und interner Hash bleiben getrennt. Demo ist nicht widerrufbar. */
  async revokeId(id: string): Promise<string | null> {
    const session = [...this.sessions.values()].find(s => s.id === id);
    if (!session || this.protectedHashes.has(session.hash)) return null;
    this.sessions.delete(session.hash);
    await this.persist();
    return session.hash;
  }

  /** Meldet ab. Kehrt erst zurück, wenn Speicher und Datei aktualisiert sind. */
  async revoke(token: string | null | undefined): Promise<void> {
    if (!token || !TOKEN_PATTERN.test(token)) return;
    if (this.sessions.delete(hashToken(token))) await this.persist();
  }

  /** Widerruft alle außer den genannten Tokens und liefert die beendeten Sitzungs-Hashes. */
  async revokeAll(exceptTokens: readonly string[] = []): Promise<string[]> {
    const keep = new Set(exceptTokens.map(hashToken));
    const revoked: string[] = [];
    for (const hash of this.sessions.keys()) {
      if (keep.has(hash)) continue;
      this.sessions.delete(hash);
      revoked.push(hash);
    }
    await this.persist();
    return revoked;
  }

  get size(): number {
    this.prune();
    return this.sessions.size;
  }

  /** Schreibvorgänge nacheinander, atomar über eine temporäre Datei, Rechte 0600. */
  private persist(): Promise<void> {
    this.usageWriteAt = this.now();
    const run = async () => {
      if (!this.passwordFingerprint && this.password !== undefined) {
        this.passwordFingerprint = await fingerprint(this.password);
      }
      this.prune();
      const data: SessionFile = {
        version: 1,
        passwordFingerprint: this.passwordFingerprint,
        sessions: [...this.sessions.values()],
      };
      await mkdir(dirname(this.file), { recursive: true, mode: 0o700 });
      const tmp = `${this.file}.${randomUUID()}.tmp`;
      try {
        await writeFile(tmp, JSON.stringify(data), { mode: 0o600, flag: "wx" });
        await chmod(tmp, 0o600);
        await rename(tmp, this.file);
      } finally { await unlink(tmp).catch(() => {}); }
    };
    const next = this.writeChain.then(run, run);
    this.writeChain = next.catch(() => {});
    return next;
  }
}

export interface LoginLimiterOptions {
  maxFailures?: number;
  windowMs?: number;
  now?: () => number;
  /** Nur die WebUI schaltet die zusätzliche Passwort-Gesamtsperre ein. */
  globalMaxFailures?: number;
}

/** Höchstens `maxFailures` Fehlversuche pro IP im gleitenden Fenster. */
export class LoginLimiter {
  private readonly failures = new Map<string, number[]>();
  private readonly maxFailures: number;
  private readonly windowMs: number;
  private readonly now: () => number;
  private readonly globalMaxFailures: number | undefined;
  private passwordFailures: number[] = [];
  private globalBlockedUntil = 0;

  constructor(options: LoginLimiterOptions = {}) {
    this.maxFailures = options.maxFailures ?? LOGIN_MAX_FAILURES;
    this.windowMs = options.windowMs ?? LOGIN_WINDOW_MS;
    this.now = options.now ?? Date.now;
    this.globalMaxFailures = options.globalMaxFailures;
  }

  private recent(ip: string): number[] {
    const cutoff = this.now() - this.windowMs;
    const list = (this.failures.get(ip) ?? []).filter(t => t > cutoff);
    if (list.length) this.failures.set(ip, list);
    else this.failures.delete(ip);
    return list;
  }

  isBlocked(ip: string): boolean {
    return this.recent(ip).length >= this.maxFailures;
  }

  isPasswordBlocked(ip: string): boolean {
    return this.now() < this.globalBlockedUntil || this.isBlocked(ip);
  }

  /** Nur Passwort-Fehlversuche zählen global; true genau beim Beginn eines Sperrfensters. */
  recordPasswordFailure(ip: string): boolean {
    this.recordFailure(ip);
    if (this.globalMaxFailures === undefined || this.now() < this.globalBlockedUntil) return false;
    const now = this.now();
    this.passwordFailures = this.passwordFailures.filter(t => t > now - this.windowMs);
    this.passwordFailures.push(now);
    if (this.passwordFailures.length < this.globalMaxFailures) return false;
    this.globalBlockedUntil = now + this.windowMs;
    this.passwordFailures = [];
    return true;
  }

  recordFailure(ip: string): void {
    const list = this.recent(ip);
    list.push(this.now());
    this.failures.set(ip, list);
    // Speicher begrenzen: abgelaufene Einträge anderer IPs gelegentlich aufräumen
    if (this.failures.size > 1000) for (const key of [...this.failures.keys()]) this.recent(key);
  }
}

/** Zerlegt einen Host-Header in Name (klein, IPv6 ohne Klammern) und Port. */
export function parseHostHeader(host: string): { name: string; port: number | null } | null {
  const m = /^(\[[0-9a-fA-F:.]+\]|[A-Za-z0-9.-]+)(?::(\d{1,5}))?$/.exec(host.trim());
  if (!m) return null;
  const name = m[1].replace(/^\[|\]$/g, "").toLowerCase();
  return { name, port: m[2] === undefined ? null : Number(m[2]) };
}

/** Adressen der eigenen Netzwerkschnittstellen, ohne IPv6-Zonenangabe. */
export function localInterfaceAddresses(): string[] {
  const result: string[] = [];
  for (const list of Object.values(networkInterfaces())) {
    for (const info of list ?? []) result.push(info.address.split("%")[0].toLowerCase());
  }
  return result;
}

/**
 * Schutz gegen DNS-Rebinding: Der Host-Header muss ein bekannter Name des
 * Rechners mit dem tatsächlichen Port des Servers sein.
 */
export function isAllowedHost(
  host: string | null | undefined,
  config: { port: number; allowedHosts: string[] },
  interfaceAddresses: string[] = localInterfaceAddresses()
): boolean {
  if (!host) return false;
  const parsed = parseHostHeader(host);
  if (!parsed) return false;
  const port = parsed.port ?? 80;
  if (port !== config.port) return false;
  const allowed = new Set([
    "localhost",
    "127.0.0.1",
    "::1",
    ...interfaceAddresses,
    ...config.allowedHosts.map(h => h.replace(/^\[|\]$/g, "").toLowerCase()),
  ]);
  return allowed.has(parsed.name);
}

/**
 * Schreibende Anfragen: Origin muss vorhanden sein und in Schema, Host und
 * Port genau zum Host-Header passen. Fehlender Origin und "null" gelten als fremd.
 */
export function isSameOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  const host = request.headers.get("host");
  if (!origin || origin === "null" || !host) return false;
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  if (url.protocol !== "http:") return false;
  if (url.origin !== origin.toLowerCase()) return false;
  return url.host === host.trim().toLowerCase();
}

/** Kopfzeile, die cloudflared bei getunnelten Anfragen mit der Besucher-IP setzt */
export const TUNNEL_CLIENT_IP_HEADER = "cf-connecting-ip";
/** Besucher-IP, wenn cloudflared eine leere, doppelte oder ungültige Angabe schickt */
export const TUNNEL_UNKNOWN_CLIENT = "tunnel-unbekannt";
/** Kopfzeile, die `tailscale serve` mit der Tailnet-Adresse des Besuchers setzt (ersetzt einen mitgeschickten Wert) */
export const TAILSCALE_CLIENT_IP_HEADER = "x-forwarded-for";

export interface RequestOrigin {
  /**
   * Von unterwegs: über den Cloudflare Tunnel (Loopback-Verbindung mit
   * CF-Connecting-IP) oder über `tailscale serve` (Loopback-Verbindung mit
   * Weiterleitungs-Kopfzeilen oder dem öffentlichen Host), jeweils nur mit
   * gesetztem WEB_PUBLIC_ORIGIN
   */
  tunneled: boolean;
  /** Welcher Weg; null, wenn nicht getunnelt */
  via: RemoteKind | null;
  /**
   * Echte lokale Anfrage: Loopback-Verbindung ohne Kopfzeilen einer
   * Weiterleitung (Cloudflare, Tailscale, X-Forwarded-*). Nur sie darf lokale
   * Sonderrechte bekommen (Terminal-Schlüssel, Demo). Seit Issue #231 auch
   * ohne WEB_PUBLIC_ORIGIN: eine weitergeleitete Anfrage ist nie lokal.
   */
  local: boolean;
  /** Für Login-Bremse und Log; nie Grundlage für Sonderrechte */
  clientIp: string;
}

/** Einzelne gültige IP-Adresse aus einer Kopfzeile, sonst der feste Platzhalter */
function headerIp(req: Request, name: string): string {
  const raw = (req.headers.get(name) ?? "").trim();
  return isIP(raw) ? raw.toLowerCase() : TUNNEL_UNKNOWN_CLIENT;
}

/**
 * Woher eine Anfrage kommt (Issue #98, Tailscale seit Issue #231), an genau
 * einer Stelle. cloudflared und `tailscale serve` verbinden sich beide von
 * 127.0.0.1. Kopfzeilen wird nur bei einer Loopback-Verbindung geglaubt; von
 * jeder anderen Adresse werden sie ignoriert. Als Besucher-IP gilt nur eine
 * einzelne gültige IP-Adresse, sonst ein fester Platzhalter, damit beliebige
 * Texte weder ins Log gelangen noch die Login-Bremse umgehen.
 *
 * kind (remoteKind aus ./config) sagt, welcher Weg eingerichtet ist:
 * - cloudflare: getunnelt ist, was CF-Connecting-IP trägt, auch mit
 *   zusätzlichen Tailscale-Kopfzeilen (dann gilt trotzdem Access)
 * - tailscale: getunnelt ist jede weitergeleitete Anfrage und jede mit dem
 *   öffentlichen Host, auch ohne Identitäts-Kopfzeilen (die fehlen bei
 *   getaggten Geräten). Trägt sie Cloudflare-Kopfzeilen, gilt sie als
 *   Cloudflare und scheitert am fehlenden Access
 */
export function requestOrigin(
  req: Request,
  peerIp: string,
  publicOrigin: string | null | undefined,
  kind: RemoteKind = "cloudflare",
): RequestOrigin {
  const loopback = isLoopbackAddress(peerIp);
  if (!loopback) return { tunneled: false, via: null, local: false, clientIp: peerIp };
  const proxied = hasTunnelHeaders(req);
  const plain: RequestOrigin = { tunneled: false, via: null, local: !proxied, clientIp: peerIp };
  if (!publicOrigin) return plain;
  const fromCloudflare = CLOUDFLARE_HEADERS.some(h => req.headers.has(h));
  if (kind === "cloudflare") {
    if (!req.headers.has(TUNNEL_CLIENT_IP_HEADER)) return plain;
    return { tunneled: true, via: "cloudflare", local: false, clientIp: headerIp(req, TUNNEL_CLIENT_IP_HEADER) };
  }
  if (fromCloudflare) return { tunneled: true, via: "cloudflare", local: false, clientIp: headerIp(req, TUNNEL_CLIENT_IP_HEADER) };
  if (!proxied && !isPublicHost(req.headers.get("host"), publicOrigin)) return plain;
  return { tunneled: true, via: "tailscale", local: false, clientIp: headerIp(req, TAILSCALE_CLIENT_IP_HEADER) };
}

/** Kopfzeilen, die nur Cloudflare bzw. cloudflared setzen */
export const CLOUDFLARE_HEADERS = [
  TUNNEL_CLIENT_IP_HEADER,
  "cf-ray",
  "cf-visitor",
  "cf-ipcountry",
  "cf-warp-tag-id",
  "cf-access-jwt-assertion",
] as const;

/**
 * Kopfzeilen, die `tailscale serve` an weitergeleitete Anfragen hängt
 * (Identität nur bei Geräten mit Nutzer, nicht bei getaggten; Funnel setzt
 * Tailscale-Funnel-Request). Dazu immer X-Forwarded-Host und -For.
 */
export const TAILSCALE_HEADERS = [
  "tailscale-user-login",
  "tailscale-user-name",
  "tailscale-user-profile-pic",
  "tailscale-headers-info",
  "tailscale-funnel-request",
  "tailscale-app-capabilities",
] as const;

/**
 * Kopfzeilen einer Weiterleitung (Cloudflare, Tailscale, allgemeine
 * Proxys). Ein Browser auf diesem Rechner schickt keine davon.
 */
export const TUNNEL_MARKER_HEADERS = [
  ...CLOUDFLARE_HEADERS,
  ...TAILSCALE_HEADERS,
  "x-forwarded-for",
  "x-forwarded-host",
  "x-forwarded-proto",
  "forwarded",
] as const;

/**
 * Sieht nach Weiterleitung aus, unabhängig von WEB_PUBLIC_ORIGIN (Issue #99,
 * Tailscale seit #231). Für Server, die nur lokal gelten dürfen
 * (Einrichtungsmodus): lieber eine seltsame lokale Anfrage ablehnen als eine
 * weitergeleitete durchlassen.
 */
export function hasTunnelHeaders(req: Request): boolean {
  return TUNNEL_MARKER_HEADERS.some(h => req.headers.has(h));
}

/**
 * Von unterwegs im Sinne der Fernzugriffssperre (Schlüssel nur lesen), unabhängig
 * von WEB_PUBLIC_ORIGIN und dem eingerichteten Weg (Issue #231): getunnelt oder
 * eine Loopback-Verbindung mit Weiterleitungs-Kopfzeilen. Etwa `tailscale serve`,
 * das schon läuft, bevor tybo die Adresse kennt oder nachdem der Weg zu
 * Cloudflare gewechselt ist; es übernimmt den Host des Browsers, eine
 * Weiterleitung auf localhost besteht also die Heimnetz-Prüfungen.
 */
export function isRemoteRequest(req: Request, peerIp: string, origin: RequestOrigin): boolean {
  return origin.tunneled || (isLoopbackAddress(peerIp) && hasTunnelHeaders(req));
}

/**
 * Host-Prüfung für getunnelte Anfragen: genau der Host aus WEB_PUBLIC_ORIGIN,
 * ohne Port (beide Wege lassen den Host des Browsers stehen). WEB_ALLOWED_HOSTS und die Adressen des Rechners gelten hier nicht.
 */
export function isPublicHost(host: string | null | undefined, publicOrigin: string): boolean {
  if (!host) return false;
  return host.trim().toLowerCase() === new URL(publicOrigin).host;
}

/** Origin-Prüfung für getunnelte schreibende Anfragen: genau WEB_PUBLIC_ORIGIN */
export function isPublicOrigin(request: Request, publicOrigin: string): boolean {
  return request.headers.get("origin") === publicOrigin;
}
