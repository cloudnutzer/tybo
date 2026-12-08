/** Gerätetokens neben dem Browser-Cookie (Issue #634). Nur Prüfwerte liegen auf der Platte. */
import { randomBytes, randomUUID } from "node:crypto";
import { chmod, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { DEFAULT_SESSION_FILE, fingerprint, hashToken, isFingerprint, matchesFingerprint, type PasswordFingerprint } from "./auth";

export const DEVICE_TOKEN_PREFIX = "tybo_dev_";
export const MAX_DEVICES = 20;
export const DEVICE_NAME_MAX_CHARS = 40;
export const DEVICE_USE_WRITE_MS = 60_000;
const TOKEN_PATTERN = /^tybo_dev_[A-Za-z0-9_-]{43}$/;
const ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export interface ApiDevice {
  id: string;
  name: string;
  createdAt: string;
  lastUsedAt: string | null;
}
interface StoredDevice extends ApiDevice { hash: string }
interface DeviceFile { version: 1; passwordFingerprint?: PasswordFingerprint; devices: StoredDevice[] }

export function deviceSession(id: string): string { return `device:${id}`; }
export function isDeviceId(value: string): boolean { return ID_PATTERN.test(value); }
export function normalizeAppName(value: unknown): string | null {
  if (typeof value !== "string" || /[\p{Cc}\p{Cf}]/u.test(value)) return null;
  const name = value.replace(/\s+/g, " ").trim();
  return name && [...name].length <= DEVICE_NAME_MAX_CHARS ? name : null;
}
function validDate(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

export class DeviceStore {
  private readonly file: string;
  private readonly now: () => number;
  private devices = new Map<string, StoredDevice>();
  /** Sofort sichtbare Nutzung, unabhängig vom höchstens minütlich gespeicherten Wert. */
  private readonly usage = new Map<string, string>();
  private passwordFingerprint?: PasswordFingerprint;
  private chain: Promise<unknown> = Promise.resolve();
  private readonly revokeListeners = new Set<(id: string) => Promise<unknown>>();

  /** Zusätzliche Zustellwege räumen nach dem dauerhaften Widerruf sofort auf. */
  onRevoke(listener: (id: string) => Promise<unknown>): () => void {
    this.revokeListeners.add(listener);
    return () => { this.revokeListeners.delete(listener); };
  }
  private async notifyRevoked(ids: string[]): Promise<void> {
    const results = await Promise.allSettled(ids.flatMap(id => [...this.revokeListeners].map(listener => listener(id))));
    if (results.some(result => result.status === "rejected")) this.options.log?.("Zustelladresse einer widerrufenen App konnte nicht gelöscht werden");
  }

  constructor(private readonly options: { file?: string; now?: () => number; password?: string; log?: (message: string) => void } = {}) {
    this.file = options.file ?? join(dirname(DEFAULT_SESSION_FILE), "web-devices.json");
    this.now = options.now ?? Date.now;
  }

  async load(): Promise<void> {
    this.devices.clear();
    this.usage.clear();
    this.passwordFingerprint = undefined;
    let data: Partial<DeviceFile> | null;
    try { data = JSON.parse(await readFile(this.file, "utf8")); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      // Ein beschädigter Speicher gibt keinen Zugang; Lesefehler verhindern den Start.
      if (error instanceof SyntaxError) return;
      throw error;
    }
    if (data?.version !== 1 || !Array.isArray(data.devices)) return;
    if (isFingerprint(data.passwordFingerprint)) this.passwordFingerprint = data.passwordFingerprint;
    for (const d of data.devices) {
      if (!d || typeof d.id !== "string" || !isDeviceId(d.id) || normalizeAppName(d.name) !== d.name
        || typeof d.hash !== "string" || !/^[0-9a-f]{64}$/.test(d.hash) || !validDate(d.createdAt)
        || (d.lastUsedAt !== null && !validDate(d.lastUsedAt)) || this.has(d.id) || this.devices.size >= MAX_DEVICES) continue;
      // Nur bekannte Felder übernehmen, auch eine manipulierte Datei darf kein Token ausliefern.
      this.devices.set(d.hash, { hash: d.hash, id: d.id, name: d.name, createdAt: d.createdAt, lastUsedAt: d.lastUsedAt });
    }
    const password = this.options.password;
    // Offline-Abmeldung bewahrt den Fingerabdruck, ohne ein Passwort zu benötigen.
    if (password === undefined) return;
    if (this.passwordFingerprint && await matchesFingerprint(password, this.passwordFingerprint)) return;
    const revoked = this.devices.size;
    // Anders als alte Cookies gibt es keine Altgeräte ohne Fingerabdruck zu übernehmen.
    this.devices.clear();
    this.passwordFingerprint = await fingerprint(password);
    await this.persist(this.devices);
    this.options.log?.(`Passwort-Fingerabdruck geändert: ${revoked} gekoppelte Apps widerrufen`);
  }

  list(): ApiDevice[] {
    return [...this.devices.values()].map(d => ({ id: d.id, name: d.name, createdAt: d.createdAt, lastUsedAt: this.usage.get(d.id) ?? d.lastUsedAt }));
  }

  has(id: string): boolean { return [...this.devices.values()].some(d => d.id === id); }

  create(name: string): Promise<{ id: string; token: string; name: string; createdAt: string } | null> {
    return this.run(async () => {
      if (normalizeAppName(name) !== name) throw new Error("Ungültiger Gerätename");
      if (this.devices.size >= MAX_DEVICES) return null;
      const token = DEVICE_TOKEN_PREFIX + randomBytes(32).toString("base64url");
      const device: StoredDevice = { id: randomUUID(), hash: hashToken(token), name, createdAt: new Date(this.now()).toISOString(), lastUsedAt: null };
      const next = new Map(this.devices).set(device.hash, device);
      await this.persist(next);
      this.devices = next;
      return { id: device.id, token, name, createdAt: device.createdAt };
    });
  }

  async authenticate(token: string | null): Promise<string | null> {
    if (!token || !TOKEN_PATTERN.test(token)) return null;
    const hash = hashToken(token);
    const device = this.devices.get(hash);
    if (!device) return null;
    const now = this.now();
    this.usage.set(device.id, new Date(now).toISOString());
    if (device.lastUsedAt === null || now - Date.parse(device.lastUsedAt) >= DEVICE_USE_WRITE_MS) {
      await this.run(async () => {
        const current = this.devices.get(hash);
        if (!current || (current.lastUsedAt !== null && now - Date.parse(current.lastUsedAt) < DEVICE_USE_WRITE_MS)) return;
        const next = new Map(this.devices).set(hash, { ...current, lastUsedAt: new Date(now).toISOString() });
        await this.persist(next);
        this.devices = next;
      });
    }
    // Ein Widerruf während des Schreibens darf keinen Zugang zurückgeben.
    return this.devices.has(hash) ? device.id : null;
  }

  revoke(id: string): Promise<boolean> {
    return this.run(async () => {
      const entry = [...this.devices.values()].find(d => d.id === id);
      if (!entry) return false;
      const next = new Map(this.devices);
      next.delete(entry.hash);
      await this.persist(next);
      this.devices = next;
      this.usage.delete(id);
      await this.notifyRevoked([id]);
      return true;
    });
  }

  revokeAll(): Promise<string[]> {
    return this.run(async () => {
      const ids = [...this.devices.values()].map(d => d.id);
      await this.persist(new Map());
      this.devices.clear();
      this.usage.clear();
      await this.notifyRevoked(ids);
      return ids;
    });
  }

  private run<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.chain.then(fn, fn);
    this.chain = next.catch(() => {});
    return next;
  }

  private async persist(devices: Map<string, StoredDevice>): Promise<void> {
    if (!this.passwordFingerprint && this.options.password !== undefined) this.passwordFingerprint = await fingerprint(this.options.password);
    const data: DeviceFile = { version: 1, passwordFingerprint: this.passwordFingerprint, devices: [...devices.values()] };
    await mkdir(dirname(this.file), { recursive: true, mode: 0o700 });
    const tmp = `${this.file}.${randomUUID()}.tmp`;
    try {
      await writeFile(tmp, JSON.stringify(data), { mode: 0o600, flag: "wx" });
      await chmod(tmp, 0o600);
      await rename(tmp, this.file);
    } finally { await unlink(tmp).catch(() => {}); }
  }
}
