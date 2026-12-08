/** APNs-Anmeldungen getrennt von Web Push, atomar und nur für noch gekoppelte Geräte. */
import { chmod, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { isApnsEnvironment, isApnsToken, type ApnsTarget } from "./apns";
import { isDeviceId, normalizeAppName } from "./devices";
import { defaultPushSettings, MAX_PUSH_DEVICES, PUSH_SETTING_KEYS, type PushDeviceSettings } from "./push-store";

export interface ApnsDevice extends ApnsTarget {
  kind: "apns";
  id: string;
  name: string;
  appVersion: string;
  createdAt: string;
  lastOkAt?: string;
  settings: PushDeviceSettings;
}
export const APNS_SUBSCRIPTIONS_FILE = "apns-subscriptions.json";

export function validAppVersion(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9.+() _-]{1,40}$/.test(value);
}

export class ApnsStore {
  private devices = new Map<string, ApnsDevice>();
  private chain: Promise<unknown> = Promise.resolve();
  private readonly defaults: PushDeviceSettings;
  constructor(private readonly options: {
    file: string; hasDevice: (id: string) => boolean; telegram?: boolean; now?: () => number;
    writeFile?: typeof writeFile;
  }) { this.defaults = defaultPushSettings(options.telegram ?? true); }

  static fileIn(dataDir: string): string { return join(dataDir, APNS_SUBSCRIPTIONS_FILE); }

  async load(): Promise<void> {
    let raw: unknown;
    try { raw = JSON.parse(await readFile(this.options.file, "utf8")); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      if (error instanceof SyntaxError) raw = [];
      else throw error;
    }
    const next = new Map<string, ApnsDevice>();
    for (const item of Array.isArray(raw) ? raw : []) {
      if (!item || typeof item.id !== "string" || !isDeviceId(item.id) || !this.options.hasDevice(item.id)
        || !isApnsToken(item.token) || !isApnsEnvironment(item.environment) || !validAppVersion(item.appVersion)
        || !normalizeAppName(item.name) || typeof item.createdAt !== "string" || !Number.isFinite(Date.parse(item.createdAt))) continue;
      if (next.size >= MAX_PUSH_DEVICES && !next.has(item.id)) continue;
      const settings = { ...this.defaults };
      for (const key of PUSH_SETTING_KEYS) if (typeof item.settings?.[key] === "boolean") settings[key] = item.settings[key];
      const token = item.token.toLowerCase();
      for (const [id, old] of next) if (old.token === token) next.delete(id);
      next.set(item.id, { kind: "apns", id: item.id, token, environment: item.environment,
        name: normalizeAppName(item.name)!, appVersion: item.appVersion, createdAt: item.createdAt, settings,
        ...(typeof item.lastOkAt === "string" && Number.isFinite(Date.parse(item.lastOkAt)) ? { lastOkAt: item.lastOkAt } : {}) });
    }
    // Entfernte Zugänge, etwa nach Passwortwechsel oder Offline-Abmeldung, sofort auch auf Platte löschen.
    await this.commit(next);
  }

  list(): ApnsDevice[] { return [...this.devices.values()].filter(d => this.options.hasDevice(d.id)); }
  get(id: string): ApnsDevice | undefined { return this.options.hasDevice(id) ? this.devices.get(id) : undefined; }

  upsert(input: Pick<ApnsDevice, "id" | "token" | "environment" | "name" | "appVersion">): Promise<ApnsDevice | null> {
    return this.run(async () => {
      if (!this.options.hasDevice(input.id)) return null;
      const current = this.get(input.id);
      const next = new Map(this.list().map(d => [d.id, d]));
      const token = input.token.toLowerCase();
      for (const [id, old] of next) if (old.token === token && id !== input.id) next.delete(id);
      if (!current && next.size >= MAX_PUSH_DEVICES) return null;
      const device: ApnsDevice = { ...input, token, kind: "apns",
        createdAt: current?.createdAt ?? new Date(this.now()).toISOString(), settings: current?.settings ?? { ...this.defaults },
        ...(current?.lastOkAt ? { lastOkAt: current.lastOkAt } : {}) };
      await this.commit(next.set(input.id, device));
      return this.get(input.id) ?? null;
    });
  }

  update(id: string, patch: { name?: string; settings?: Partial<PushDeviceSettings> }): Promise<ApnsDevice | null> {
    return this.run(async () => {
      const current = this.get(id);
      if (!current) return null;
      const device = { ...current, name: patch.name ?? current.name, settings: { ...current.settings, ...patch.settings } };
      await this.commit(new Map(this.devices).set(id, device));
      return device;
    });
  }

  remove(id: string, target?: ApnsTarget): Promise<boolean> {
    return this.run(async () => {
      const current = this.devices.get(id);
      if (!current || (target && !this.sameTarget(current, target))) return false;
      const next = new Map(this.devices);
      next.delete(id);
      await this.commit(next);
      return true;
    });
  }

  markOk(id: string, target: ApnsTarget): Promise<void> {
    return this.run(async () => {
      const current = this.get(id);
      if (!current || !this.sameTarget(current, target)) return;
      await this.commit(new Map(this.devices).set(id, { ...current, lastOkAt: new Date(this.now()).toISOString() }));
    });
  }

  isCurrent(device: ApnsDevice): boolean {
    const current = this.get(device.id);
    return !!current && this.sameTarget(current, device);
  }
  private sameTarget(a: ApnsTarget, b: ApnsTarget): boolean { return a.token === b.token && a.environment === b.environment; }
  private now(): number { return (this.options.now ?? Date.now)(); }
  private run<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.chain.then(fn, fn);
    this.chain = next.catch(() => {});
    return next;
  }
  private async commit(next: Map<string, ApnsDevice>): Promise<void> {
    await mkdir(dirname(this.options.file), { recursive: true, mode: 0o700 });
    const tmp = `${this.options.file}.${crypto.randomUUID()}.tmp`;
    try {
      await (this.options.writeFile ?? writeFile)(tmp, JSON.stringify([...next.values()]), { mode: 0o600, flag: "wx" });
      await chmod(tmp, 0o600);
      await rename(tmp, this.options.file);
      this.devices = next;
    } finally { await unlink(tmp).catch(() => {}); }
  }
}
