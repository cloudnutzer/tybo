import { createHash } from "node:crypto";
import { lstat, mkdir, readFile, readdir, realpath, rm } from "node:fs/promises";
import { basename, dirname, join, relative, resolve } from "node:path";
import { z } from "zod";
import { releaseFileLock, tryAcquireFileLock } from "../../lib/file-lock";
import type { DatabaseCommandOptions } from "../local-supabase";
import { atomicBackupFile, BACKUP_MANIFEST, BACKUP_NAME, BackupError, checkBackupTree } from "./common";

export const BACKUP_META = "herkunft.json";
export const BACKUP_CONFIG = "config/sicherung.json";
const DAY = 86_400_000;
const configSchema = z.object({
  ziel: z.string().trim().min(1).refine(v => !/[\x00-\x1f\x7f]/.test(v)).default("data/backups"),
  behaltenTage: z.number().int().min(1).max(3650).default(14),
  unvollstaendigTage: z.number().int().min(1).max(3650).default(7),
}).strict();
const metaSchema = z.object({
  format: z.literal("tybo-backup-v1"), owner: z.string().regex(/^[0-9a-f]{64}$/),
  createdAt: z.string().datetime(), kind: z.enum(["rest", "dump"]),
}).strict();

export interface BackupConfig {
  parent: string;
  owner: string;
  keepDays: number;
  incompleteDays: number;
}

/** Auch ein noch nicht angelegtes Ziel kann über einen bestehenden Link in config/ liegen. */
export async function physicalPath(path: string): Promise<string> {
  try { return await realpath(path); }
  catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT" || dirname(path) === path) throw e;
    return join(await physicalPath(dirname(path)), basename(path));
  }
}

export async function readBackupConfig(o: DatabaseCommandOptions, ziel?: string, resume?: string): Promise<BackupConfig> {
  let raw: unknown = {};
  try { raw = JSON.parse(await readFile(join(o.ctx.root, BACKUP_CONFIG), "utf8")); }
  catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw new BackupError("config/sicherung.json ist nicht lesbar oder enthält ungültiges JSON."); }
  const parsed = configSchema.safeParse(raw);
  if (!parsed.success) throw new BackupError("config/sicherung.json ist ungültig. Erlaubt: ziel, behaltenTage und unvollstaendigTage (ganze Tage von 1 bis 3650).");
  const c = parsed.data;
  const expand = (p: string) => p === "~" ? o.ctx.home : p.startsWith("~/") ? join(o.ctx.home, p.slice(2)) : p;
  const parent = resume ? dirname(resolve(o.cwd ?? process.cwd(), expand(resume))) : ziel ? resolve(o.cwd ?? process.cwd(), expand(ziel)) : resolve(o.ctx.root, expand(c.ziel));
  const insideConfig = relative(await physicalPath(join(o.ctx.root, "config")), await physicalPath(parent));
  if (!insideConfig || (!insideConfig.startsWith("../") && insideConfig !== "..")) throw new BackupError("Das Sicherungsziel darf nicht in config/ liegen, weil dieser Ordner selbst gesichert wird.");
  return {
    parent,
    owner: createHash("sha256").update(resolve(o.ctx.root)).digest("hex"),
    keepDays: c.behaltenTage, incompleteDays: c.unvollstaendigTage,
  };
}

export const markBackup = (dir: string, config: BackupConfig, now: Date, kind: "rest" | "dump") =>
  atomicBackupFile(join(dir, BACKUP_META), JSON.stringify({ format: "tybo-backup-v1", owner: config.owner, createdAt: now.toISOString(), kind }, null, 2) + "\n");

/** Nur eigene, reguläre Ordner mit eigener Herkunft. Ältere Dumps ohne Herkunft bleiben stehen. */
export async function ownedBackup(dir: string, owner: string) {
  if (!(await lstat(dir)).isDirectory()) return null;
  const path = join(dir, BACKUP_META);
  const info = await lstat(path);
  if (!info.isFile() || info.nlink !== 1) return null;
  const parsed = metaSchema.safeParse(JSON.parse(await readFile(path, "utf8")));
  return parsed.success && parsed.data.owner === owner ? parsed.data : null;
}

export async function checkBackupOwner(dir: string, config: BackupConfig): Promise<void> {
  const meta = await ownedBackup(dir, config.owner).catch(() => null);
  if (!meta || meta.kind !== "rest") throw new BackupError("Dieser Zwischenstand gehört nicht zu einem REST-Export dieser Installation.");
}

/** Aufräumen nur nach erfolgreicher Sicherung; aktueller und jüngster vollständiger Stand bleiben immer. */
export async function pruneBackups(config: BackupConfig, now: Date, current: string): Promise<number> {
  const candidates: Array<{ dir: string; created: number; complete: boolean }> = [];
  for (const name of await readdir(config.parent)) {
    if (!BACKUP_NAME.test(name)) continue;
    const dir = join(config.parent, name);
    try {
      const meta = await ownedBackup(dir, config.owner);
      if (!meta) continue;
      await checkBackupTree(dir);
      const manifest = await lstat(join(dir, BACKUP_MANIFEST)).catch(e => { if (e.code === "ENOENT") return null; throw e; });
      if (manifest && !manifest.isFile()) continue;
      candidates.push({ dir, created: Date.parse(meta.createdAt), complete: !!manifest });
    } catch {
      // Unlesbar, fremd oder Verknüpfung: nicht als eigene Sicherung behandeln.
    }
  }
  const newest = candidates.filter(c => c.complete).sort((a, b) => b.created - a.created || b.dir.localeCompare(a.dir))[0]?.dir;
  let deleted = 0;
  for (const c of candidates) {
    if (c.dir === current || c.dir === newest || now.getTime() - c.created <= (c.complete ? config.keepDays : config.incompleteDays) * DAY) continue;
    // Unvollständiges nie löschen, solange kein vollständiger eigener Stand vorhanden ist.
    if (!newest) continue;
    if (!await ownedBackup(c.dir, config.owner)) continue;
    await checkBackupTree(c.dir);
    await rm(c.dir, { recursive: true });
    deleted++;
  }
  return deleted;
}

/** Geplante und manuelle Läufe derselben Installation schließen sich aus. */
export async function withBackupLock(o: DatabaseCommandOptions, work: () => Promise<number>): Promise<number> {
  const path = join(o.ctx.root, "data", "datenbank-sicherung.lock");
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const owner = await tryAcquireFileLock(path);
  if (!owner) { o.err("Eine Datenbank-Sicherung läuft bereits."); return 1; }
  try { return await work(); }
  finally { await releaseFileLock(path, owner); }
}
