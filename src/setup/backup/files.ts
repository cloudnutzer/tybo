import { constants } from "node:fs";
import { lstat, mkdir, open, readdir, readFile, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { parseEnvContent } from "../../lib/env-file";
import { isSecretName } from "../../lib/subprocess-env";
import type { DatabaseCommandOptions } from "../local-supabase";
import { atomicBackupFile, BackupError } from "./common";
import { checkAbort } from "./export";

/** Nur fachlicher Zustand. Anmeldungen, Outbox, Jobs und Uploads stehen bewusst nicht hier. */
export const BACKUP_DATA_FILES = [
  "sessions.json", "session-handover.json", "threads.json", "goals.json",
  "choices.json", "pending-reviews.json", "topic-names.json", "engine-usage.json", "engine-switch.json",
] as const;
export const MAX_BACKUP_FILE_BYTES = 10 * 1024 ** 2;
export const MAX_BACKUP_LOCAL_BYTES = 100 * 1024 ** 2;
const WEB_FILE = /^(?:conversations\.json|[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.jsonl)$/;
const PROFILE_ENV_NAMES = new Set(["USER_NAME", "USER_TIMEZONE", "BOT_NAME"]);
const MIN_UNKNOWN_SECRET_LENGTH = 16;

export interface BackupFilter {
  contains(value: string): boolean;
  redact(value: string): string;
}

/** Geheimnisnamen immer, sonst lange Werte außer Profilangaben; auch frühere und JSON-maskierte Werte. */
export async function backupFilter(o: Pick<DatabaseCommandOptions, "ctx" | "env">): Promise<BackupFilter> {
  let envText = "";
  try { envText = await readFile(o.ctx.envPath, "utf8"); }
  catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw new BackupError("Die .env ist nicht lesbar; der Schutz der Sicherung lässt sich nicht prüfen."); }
  const values = [
    ...envText.split("\n").flatMap(line => Object.entries(parseEnvContent(line))
      .filter(([name, value]) => isSecretName(name) || (value.length >= MIN_UNKNOWN_SECRET_LENGTH && !PROFILE_ENV_NAMES.has(name)))
      .map(([, value]) => value)),
    ...Object.entries(o.env).filter(([name]) => isSecretName(name)).map(([, value]) => value || ""),
  ].filter(Boolean);
  const variants = [...new Set(values.flatMap(v => [v, JSON.stringify(v).slice(1, -1)]))].sort((a, b) => b.length - a.length);
  // Ein einzelnes Zeichen außerhalb aller Werte verhindert, dass die Maskierung selbst einen Wert enthält.
  let mask = "█";
  while (variants.some(v => v.includes(mask))) mask = String.fromCodePoint(mask.codePointAt(0)! + 1);
  return {
    contains: value => variants.some(v => value.includes(v)),
    redact: value => variants.reduce((text, v) => text.split(v).join(mask), value).replace(/[\r\n\x00-\x1f\x7f]/g, " "),
  };
}

export interface LocalFileReport { copied: string[]; skipped: string[]; bytes: number }

/** Lesen über einen offenen Deskriptor, ohne Links und ohne währenddessen veränderte Dateien. */
export async function copyLocalFiles(o: DatabaseCommandOptions, dir: string, filter: BackupFilter): Promise<LocalFileReport> {
  const dest = join(dir, "lokal");
  // Beim Fortsetzen neu prüfen: inzwischen geänderte .env-Werte dürfen nicht in einer alten Kopie bleiben.
  await rm(dest, { recursive: true, force: true });
  await mkdir(dest, { mode: 0o700 });
  const report: LocalFileReport = { copied: [], skipped: [], bytes: 0 };
  const skip = (rel: string, reason: string) => report.skipped.push(`${filter.redact(rel)}: ${reason}`);
  const visit = async (rel: string, walk = false): Promise<void> => {
    checkAbort(o.signal);
    const path = join(o.ctx.root, rel);
    if (rel.split("/").some(p => p.startsWith("."))) { skip(rel, "versteckte Datei oder Ordner"); return; }
    let info;
    try { info = await lstat(path); }
    catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return; throw e; }
    if (filter.contains(rel)) { skip(rel, ".env-Wert im Namen"); return; }
    if (info.isSymbolicLink() || (info.isFile() && info.nlink !== 1)) { skip(rel, "Verknüpfung"); return; }
    if (/(?:^|\/)(?:\.env(?:\..*)?|.*\.(?:sqlite(?:-wal|-shm)?|db|lock|tmp))$/.test(rel)) { skip(rel, "ausgeschlossen"); return; }
    if (info.isDirectory()) {
      if (walk) for (const name of (await readdir(path)).sort()) await visit(join(rel, name), true);
      return;
    }
    if (!info.isFile()) { skip(rel, "keine normale Datei"); return; }
    if (info.size > MAX_BACKUP_FILE_BYTES || report.bytes + info.size > MAX_BACKUP_LOCAL_BYTES) { skip(rel, "Größenlimit"); return; }
    const f = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    let data: Buffer;
    try {
      const before = await f.stat();
      if (!before.isFile() || before.nlink !== 1 || before.size > MAX_BACKUP_FILE_BYTES || report.bytes + before.size > MAX_BACKUP_LOCAL_BYTES) {
        skip(rel, "verändert oder zu groß"); return;
      }
      data = Buffer.alloc(before.size);
      let read = 0;
      while (read < data.length) {
        const r = await f.read(data, read, data.length - read, read);
        if (!r.bytesRead) break;
        read += r.bytesRead;
      }
      const after = await f.stat();
      if (read !== data.length || before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) {
        skip(rel, "während des Lesens verändert"); return;
      }
    } finally { await f.close(); }
    const text = data.toString("utf8");
    if (filter.contains(text)) { skip(rel, "enthält einen .env-Wert"); return; }
    // Nur Textdateien. So verstecken sich keine binären Zustände oder SQLite-Kopien in config/.
    if (text.includes("\0") || !Buffer.from(text).equals(data)) { skip(rel, "keine UTF-8-Textdatei"); return; }
    if (rel.endsWith(".jsonl")) {
      data = data.subarray(0, data.lastIndexOf(10) + 1);
      if (data.length !== Buffer.byteLength(text)) skip(rel, "unvollständige letzte JSON-Zeile ausgelassen");
    }
    try {
      if (rel.endsWith(".json")) JSON.parse(text);
      if (rel.endsWith(".jsonl")) for (const line of data.toString("utf8").split("\n").filter(Boolean)) JSON.parse(line);
    } catch { skip(rel, "ungültiges JSON"); return; }
    const target = join(dest, rel);
    await mkdir(dirname(target), { recursive: true, mode: 0o700 });
    await atomicBackupFile(target, data);
    report.copied.push(rel);
    report.bytes += data.length;
  };
  await visit("config", true);
  // Auch die Eltern der Positivliste dürfen keine Links sein.
  const dataInfo = await lstat(join(o.ctx.root, "data")).catch(e => { if (e.code === "ENOENT") return null; throw e; });
  if (dataInfo?.isDirectory() && !dataInfo.isSymbolicLink()) {
    for (const name of BACKUP_DATA_FILES) await visit(join("data", name));
    const web = join(o.ctx.root, "data", "web");
    const webInfo = await lstat(web).catch(e => { if (e.code === "ENOENT") return null; throw e; });
    if (webInfo?.isDirectory() && !webInfo.isSymbolicLink()) {
      for (const name of (await readdir(web)).sort()) if (WEB_FILE.test(name)) await visit(join("data", "web", name));
    } else if (webInfo) skip("data/web", "kein regulärer Ordner");
  } else if (dataInfo) skip("data", "kein regulärer Ordner");
  return report;
}

export function localFileLines(report: LocalFileReport): string[] {
  return [
    "Lokale Dateien (maximal 10 MiB je Datei, zusammen 100 MiB):",
    ...report.copied.map(p => `  lokal/${p}`),
    "Ausgelassen:", ...report.skipped.map(p => `  ${p}`),
    "Immer ausgeschlossen: .env, data/backups, cli-token, web-sessions.json, launchd-backup, Sperren, SQLite, outbox, jobs, uploads.",
    "Die .env ist nicht enthalten und muss getrennt gesichert werden.",
  ];
}
