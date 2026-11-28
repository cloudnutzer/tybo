import { randomUUID } from "node:crypto";
import { chmod, lstat, mkdir, open, readdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";

export const BACKUP_MANIFEST = "sicherung.txt";
export const BACKUP_STATE = "fortschritt.json";
export const BACKUP_NAME = /^supabase-\d{8}-\d{4}(?:-[2-9]|-[1-9]\d)?$/;

export class BackupError extends Error {}

/** JJJJMMTT-HHMM in Ortszeit. */
export function backupStamp(date: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}-${p(date.getHours())}${p(date.getMinutes())}`;
}

/** Exklusiv, auch bei zwei Sicherungen in derselben Minute. */
export async function claimBackupDir(parent: string, stamp: string): Promise<string> {
  await mkdir(parent, { recursive: true, mode: 0o700 });
  for (let i = 1; i <= 99; i++) {
    const dir = join(parent, i === 1 ? `supabase-${stamp}` : `supabase-${stamp}-${i}`);
    try {
      await mkdir(dir, { mode: 0o700 });
      await chmod(dir, 0o700);
      return dir;
    } catch (e) {
      if ((e as NodeJS.ErrnoException)?.code !== "EEXIST") throw e;
    }
  }
  throw new BackupError("Zu viele Sicherungen in dieser Minute.");
}

/** Daten zuerst synchronisieren, dann atomar sichtbar machen. */
export async function atomicBackupFile(path: string, content: string | Uint8Array): Promise<void> {
  const temp = `${path}.${randomUUID()}.tmp`;
  try {
    const f = await open(temp, "wx", 0o600);
    try {
      await f.writeFile(content);
      await f.sync();
    } finally { await f.close(); }
    await rename(temp, path);
  } finally {
    await rm(temp, { force: true });
  }
}

/** Ein fortgesetzter Ordner darf keine Verknüpfungen auf fremde Dateien enthalten. */
export async function checkBackupTree(path: string): Promise<void> {
  const s = await lstat(path);
  if (s.isSymbolicLink() || (!s.isFile() && !s.isDirectory()) || (s.isFile() && s.nlink !== 1)) {
    throw new BackupError("Die Sicherung enthält eine Verknüpfung oder eine besondere Datei.");
  }
  if (s.isDirectory()) for (const name of await readdir(path)) await checkBackupTree(join(path, name));
}
