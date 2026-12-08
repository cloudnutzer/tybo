/** Gemeinsamer Platz für Simulator-Jobs und lokale Pipeline-Prüfschritte. */
import { randomUUID } from "node:crypto";
import { mkdir, readFile, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname } from "node:path";
import { atomicWriteFile } from "./atomic-file";
import { acquireFileLock, releaseFileLock } from "./file-lock";
import { realProcessOps, stableProcessInfo } from "./jobs/process";
import type { ProcRef } from "./jobs/store";

export interface SlotProcesses {
  isAlive(pid: number): boolean;
  identity?(pid: number): string | null;
  groupAlive?(pid: number): boolean;
}
/** Neue gemeinsame Sperren vergleichen Startzeiten immer in C/UTC. Alte Job-Statusdateien bleiben unverändert. */
export const realSlotProcesses: SlotProcesses = {
  isAlive: pid => realProcessOps.alive(pid),
  identity: pid => stableProcessInfo(pid)?.started ?? null,
  groupAlive: pid => realProcessOps.groupAlive(pid),
};
/** Die ersten drei Felder bleiben mit bisherigen Pipeline-Versionen lesbar. */
export interface SlotOwner {
  pid: number;
  pipeline: string;
  since: string;
  identity?: string | null;
  token?: string;
  child?: ProcRef;
}
export interface HeavySlot {
  attach(child: ProcRef): Promise<void>;
  release(): Promise<void>;
}

export function heavySlotFile(env: Record<string, string | undefined> = process.env, home = homedir()): string | null {
  if (/^(off|0|false|aus)$/i.test(env.PIPELINE_CHECK_LOCK?.trim() ?? "")) return null;
  return env.PIPELINE_CHECK_LOCK_FILE || `${home}/.local/state/tybo-pipeline/check.lock`;
}

export async function readSlotOwner(file: string): Promise<SlotOwner | null> {
  let raw: string;
  try { raw = await readFile(file, "utf8"); }
  catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return null; throw e; }
  let o;
  try { o = JSON.parse(raw); } catch { throw new Error("Prüfsperre ohne lesbaren Besitzer; kein Lauf gestartet."); }
  if (!Number.isSafeInteger(o?.pid) || o.pid <= 1) throw new Error("Prüfsperre ohne gültigen Besitzer; kein Lauf gestartet.");
  if (o.identity !== undefined && o.identity !== null && typeof o.identity !== "string") throw new Error("Prüfsperre ohne gültige Startzeit; kein Lauf gestartet.");
  if (o.child && (!Number.isSafeInteger(o.child.pid) || o.child.pid <= 1 || (o.child.identity !== null && typeof o.child.identity !== "string"))) {
    throw new Error("Prüfsperre ohne gültige Motoridentität; kein Lauf gestartet.");
  }
  return { ...o, pipeline: String(o.pipeline ?? "unbekannt") };
}

function alive(ref: Pick<SlotOwner, "pid" | "identity">, proc: SlotProcesses): boolean {
  if (!proc.isAlive(ref.pid)) return false;
  const identity = ref.identity ? proc.identity?.(ref.pid) : null;
  return !identity || identity === ref.identity;
}

function childAlive(child: ProcRef | undefined, proc: SlotProcesses): boolean {
  if (!child) return false;
  if (alive(child, proc)) return true;
  // Eine wiederverwendete PID gehört nicht mehr zur ursprünglichen Gruppe.
  if (proc.isAlive(child.pid)) return false;
  return proc.groupAlive?.(child.pid) ?? false;
}

async function guarded<T>(file: string, fn: () => Promise<T>): Promise<T> {
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  const path = `${file}.guard`;
  const lock = await acquireFileLock(path, { waitMs: 15_000 });
  try { return await fn(); }
  finally { await releaseFileLock(path, lock); }
}

/** Kein Zeitablauf gibt diesen Platz frei. Auch ein verwaister Motor hält ihn. */
export async function tryHeavySlot(file: string, owner: SlotOwner, proc: SlotProcesses): Promise<HeavySlot | null> {
  const mine: SlotOwner = { ...owner, token: randomUUID() };
  const acquired = await guarded(file, async () => {
    const previous = await readSlotOwner(file);
    if (previous && (alive(previous, proc) || childAlive(previous.child, proc))) return false;
    await atomicWriteFile(file, JSON.stringify(mine));
    return true;
  });
  if (!acquired) return null;
  return {
    async attach(child) {
      await guarded(file, async () => {
        const current = await readSlotOwner(file);
        if (!current || current.token !== mine.token) throw new Error("Simulator-Platz verloren; Motor nicht gestartet.");
        await atomicWriteFile(file, JSON.stringify({ ...current, child }));
      });
    },
    async release() {
      await guarded(file, async () => {
        const current = await readSlotOwner(file);
        if (!current || current.token !== mine.token || childAlive(current.child, proc)) return;
        await unlink(file);
      });
    },
  };
}
