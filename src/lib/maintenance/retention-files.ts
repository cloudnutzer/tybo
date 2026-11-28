/** Feste Ablagefristen und ausdrücklich gewählte Upload-Frist (Issue #579).
 * Nur die Wartung als eigener Prozess darf diese Posten ausführen (inDir). */
import { constants } from "node:fs";
import { lstat, open, readdir, rm } from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { tryAcquireFileLock, releaseFileLock } from "../file-lock";
import { isValidJobId, type JobStatus } from "../jobs/store";
import { FIXED_RETENTION_DAYS, readRetentionPolicy, RETENTION_DAY_MS, retentionNote } from "../retention";
import { diskUsage, inDir, safeDir, type ItemContext, type ItemPlan, type MaintenanceItem, type RemoveOutcome } from "./items";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
// Wie die Outbox auch ältere gültige UUID-Varianten annehmen; Web-Uploads verwenden v4.
const OUTBOX_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const same = (a: { dev: number; ino: number }, b: { dev: number; ino: number }) => a.dev === b.dev && a.ino === b.ino;
const old = (value: unknown, cutoff: number) => typeof value === "string" && Number.isFinite(Date.parse(value)) && Date.parse(value) < cutoff;

/** Metadaten nie über eine Verknüpfung oder Spezialdatei lesen. */
async function readJson(path: string): Promise<any> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!(await file.stat()).isFile()) throw new Error("keine gewöhnliche Datei");
    return JSON.parse(await file.readFile("utf8"));
  } finally {
    await file.close();
  }
}

async function checkedDir(root: string, rel: string, plan: ItemPlan) {
  const dir = await safeDir(root, rel);
  if (dir === "missing") return null;
  if ("refused" in dir) { plan.notes.push(`${rel}: ${dir.refused}`); return null; }
  if ("error" in dir) { (plan.errors ??= []).push(`${rel}: ${dir.error}`); return null; }
  return dir;
}

/** Ein Ziel wird im eigenen, festgehaltenen Ordner erneut geprüft. Der
 * Elternordner muss derselbe bleiben; rm folgt auch enthaltenen Links nicht.
 * Bei Jobs bleibt status.lock bis zum Ende des Entfernens gehalten. */
async function addDirectory(ctx: ItemContext, plan: ItemPlan, rel: string, eligible: (path: string) => Promise<boolean>, job = false) {
  const { deps } = ctx;
  const parentRel = dirname(rel);
  const parent = await checkedDir(deps.root, parentRel, plan);
  const dir = parent && await checkedDir(deps.root, rel, plan);
  if (!dir || !parent) return;
  try {
    if (!(await eligible(dir.path))) return;
    plan.targets.push({
      label: rel,
      bytes: (await diskUsage(dir.path)).bytes,
      remove: () => inDir(deps.root, rel, dir, async () => {
        const remove = async (): Promise<RemoveOutcome> => {
          if (!(await eligible("."))) return { skipped: "inzwischen geändert oder noch in Benutzung" };
          const current = await safeDir(deps.root, rel);
          if (typeof current === "string" || !("path" in current) || !same(current, dir) || !same(await lstat(".."), parent)) {
            return { skipped: "Ordner inzwischen ausgetauscht, bleibt" };
          }
          // '..' ist hier der geprüfte Elternordner des festgehaltenen Ziels.
          const name = join("..", basename(rel));
          if (!same(await lstat(name), dir)) return { skipped: "Ordner inzwischen ausgetauscht, bleibt" };
          if (deps.removeEntry) await deps.removeEntry(name, true);
          else await rm(name, { recursive: true, force: true });
          return { removed: true };
        };
        if (!job) return remove();
        const lockInfo = await lstat("status.lock").catch((e: NodeJS.ErrnoException) => { if (e.code !== "ENOENT") throw e; return null; });
        if (lockInfo?.isSymbolicLink()) return { skipped: "status.lock ist eine Verknüpfung, bleibt" };
        const lock = await tryAcquireFileLock("status.lock");
        if (!lock) return { skipped: "Job wird gerade bearbeitet (status.lock)" };
        try { return await remove(); }
        finally { await releaseFileLock("status.lock", lock); }
      }),
    });
  } catch {
    plan.notes.push(`${rel}: Angaben unlesbar oder unklar, bleibt`);
  }
}

const outbox: MaintenanceItem = {
  id: "outbox", title: "Outbox-Dateien (90 Tage)", macOnly: false,
  async plan(ctx) {
    const plan: ItemPlan = { targets: [], notes: [] };
    const dir = await checkedDir(ctx.deps.root, "data/outbox", plan);
    if (!dir) return plan;
    const cutoff = ctx.deps.now() - FIXED_RETENTION_DAYS * RETENTION_DAY_MS;
    for (const id of await readdir(dir.path)) if (OUTBOX_ID.test(id)) {
      await addDirectory(ctx, plan, join("data/outbox", id), async path => (await lstat(path)).mtimeMs < cutoff);
    }
    return plan;
  },
};

async function eligibleJob(root: string, id: string, path: string, cutoff: number): Promise<boolean> {
  const s: JobStatus = await readJson(join(path, "status.json"));
  if (s?.version !== 1 || s.id !== id || s.phase !== "ended" || !old(s.endedAt, cutoff)) return false;
  if (s.notice?.state !== "sent" && s.notice?.state !== "failed") return false;
  if (s.termination && s.termination.state !== "done") return false;
  if (s.returnDelivery && !["done", "discarded"].includes(s.returnDelivery.state)) return false;
  if (s.workDir !== undefined) {
    if (typeof s.workDir !== "string") return false;
    const rel = relative(root, resolve(root, s.workDir));
    if (rel === ".." || rel.startsWith(`..${sep}`)) return false;
    const dir = await safeDir(root, rel || ".");
    if (dir === "missing" || !("path" in dir)) return false;
  }
  return true;
}

const jobs: MaintenanceItem = {
  id: "jobs", title: "Beendete Jobs (90 Tage)", macOnly: false,
  async plan(ctx) {
    const plan: ItemPlan = { targets: [], notes: [] };
    const dir = await checkedDir(ctx.deps.root, "data/jobs", plan);
    if (!dir) return plan;
    const cutoff = ctx.deps.now() - FIXED_RETENTION_DAYS * RETENTION_DAY_MS;
    for (const id of await readdir(dir.path)) if (isValidJobId(id)) {
      await addDirectory(ctx, plan, join("data/jobs", id), path => eligibleJob(ctx.deps.root, id, path, cutoff), true);
    }
    return plan;
  },
};

const uploads: MaintenanceItem = {
  id: "uploads", title: "Upload-Arbeitskopien", macOnly: false,
  async plan(ctx) {
    const policy = ctx.retention ?? await readRetentionPolicy(ctx.deps.root, ctx.deps.now());
    if (policy.cutoff === null) return { targets: [], notes: [retentionNote(policy)] };
    const cutoff = policy.cutoff;
    const plan: ItemPlan = { targets: [], notes: [] };
    const visit = async (rel: string) => {
      const dir = await checkedDir(ctx.deps.root, rel, plan);
      if (!dir) return;
      for (const name of await readdir(dir.path)) {
        const path = join(dir.path, name);
        const st = await lstat(path);
        if (st.isDirectory()) { await visit(join(rel, name)); continue; }
        if (!st.isFile() || st.nlink !== 1 || st.mtimeMs >= cutoff) continue;
        plan.targets.push({
          label: join(rel, name), bytes: st.blocks * 512,
          remove: () => inDir(ctx.deps.root, rel, dir, async () => {
            const current = await lstat(name).catch(() => null);
            if (!current || !current.isFile() || !same(current, st) || current.nlink !== 1 || current.mtimeMs >= cutoff) return { skipped: "Datei inzwischen geändert, bleibt" };
            if (ctx.deps.removeEntry) await ctx.deps.removeEntry(name, false);
            else await rm(name);
            return { removed: true };
          }),
        });
      }
    };
    await visit("uploads");
    return plan;
  },
};

const webUploads: MaintenanceItem = {
  id: "web-uploads", title: "Gesendete Web-Anhänge", macOnly: false,
  async plan(ctx) {
    const policy = ctx.retention ?? await readRetentionPolicy(ctx.deps.root, ctx.deps.now());
    if (policy.cutoff === null) return { targets: [], notes: [retentionNote(policy)] };
    const cutoff = policy.cutoff;
    const plan: ItemPlan = { targets: [], notes: [] };
    const dir = await checkedDir(ctx.deps.root, "data/uploads", plan);
    if (!dir) return plan;
    for (const conversation of await readdir(dir.path)) {
      const rel = join("data/uploads", conversation);
      const conversationDir = await checkedDir(ctx.deps.root, rel, plan);
      if (!conversationDir) continue;
      for (const id of await readdir(conversationDir.path)) if (UUID.test(id)) {
        await addDirectory(ctx, plan, join(rel, id), async path => {
          const meta = await readJson(join(path, "meta.json"));
          return meta?.id === id && meta.conversationId === conversation && meta.state === "sent" && old(meta.createdAt, cutoff);
        });
      }
    }
    return plan;
  },
};

export const retentionFileItems: readonly MaintenanceItem[] = [outbox, jobs, uploads, webUploads];
