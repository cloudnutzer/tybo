/** Der Wächter vergibt Plätze, unabhängig vom Bot. Jede Zuteilung hält start.lock. */
import { join } from "node:path";
import { acquireFileLock, releaseFileLock } from "../file-lock";
import { tryHeavySlot, type HeavySlot } from "../heavy-slot";
import { recoverJobs } from "./control";
import { processGone } from "./process";
import { queueOrder } from "./queue-order";
export { queueOrder, queuePosition } from "./queue-order";
import { DEFAULT_JOBS_MAX } from "./queue-settings";
import type { JobDeps } from "./runner";
import { jobsDir, readAllStatuses, readStatus, updateStatus, type JobStatus } from "./store";

/** Auch ein bereits als beendet vermerkter, aber noch lebender Motor belegt seinen Platz. */
function occupiesSlot(s: JobStatus, deps: JobDeps): boolean {
  if (s.phase === "running" || s.phase === "starting") return true;
  if (s.phase !== "ended" || !s.claude) return false;
  if (!processGone(s.claude, deps.proc)) return true;
  // Eine wiederverwendete PID gehört nicht mehr zur ursprünglichen Gruppe.
  if (deps.proc.alive(s.claude.pid)) return false;
  return s.termination?.result !== "foreign" && deps.proc.groupAlive(s.claude.pid);
}

export interface GrantedJobSlot { status: JobStatus; simulator?: HeavySlot }

export async function tryJobSlot(job: JobStatus, deps: JobDeps): Promise<GrantedJobSlot | null> {
  const path = join(jobsDir(deps.root), "start.lock");
  const lock = await acquireFileLock(path, { waitMs: 15_000 });
  let simulator: HeavySlot | undefined;
  try {
    const statuses = await readAllStatuses(deps.root);
    const current = statuses.find(s => s.id === job.id);
    if (!current || (current.run ?? 1) !== (job.run ?? 1) || !["starting", "queued"].includes(current.phase)) return null;
    // Alte starting-Statusdateien sind bereits reserviert, bleiben aber unter derselben Grenze.
    const queue = statuses.filter(s => s.phase === "queued" || s.id === job.id).sort(queueOrder);
    const occupied = statuses.filter(s => s.id !== job.id && occupiesSlot(s, deps)).length;
    let allowed = queue[0]?.id === job.id && (!!current.immediate || occupied < (deps.jobsMax ?? DEFAULT_JOBS_MAX));
    let reason: "jobs" | "simulator" = "jobs";
    if (allowed && current.slot === "simulator") {
      if (!deps.simulatorLockFile) throw new Error("Der Simulator-Platz ist abgeschaltet.");
      const proc = deps.simulatorProcesses ?? {
        isAlive: (pid: number) => deps.proc.alive(pid), identity: (pid: number) => deps.proc.identity(pid), groupAlive: (pid: number) => deps.proc.groupAlive(pid),
      };
      simulator = await tryHeavySlot(deps.simulatorLockFile, { pid: process.pid, identity: proc.identity?.(process.pid),
        pipeline: `job:${job.id}`, since: deps.now().toISOString() }, proc) ?? undefined;
      allowed = !!simulator;
      reason = "simulator";
    }
    const result = await updateStatus(deps.root, job.id, s => {
      if ((s.run ?? 1) !== (job.run ?? 1) || !["starting", "queued"].includes(s.phase)) return null;
      if (!allowed) return s.phase === "queued" && s.queueReason === reason ? null : { ...s, phase: "queued", queueReason: reason };
      delete s.queueReason;
      return { ...s, phase: "starting" };
    });
    if (allowed && result.changed && result.status) return { status: result.status, ...(simulator ? { simulator } : {}) };
    await simulator?.release();
    return null;
  } catch (e) {
    await simulator?.release();
    throw e;
  } finally { await releaseFileLock(path, lock); }
}

export async function waitForJobSlot(job: JobStatus, deps: JobDeps): Promise<GrantedJobSlot | null> {
  for (;;) {
    const current = await readStatus(deps.root, job.id);
    if (!current || (current.run ?? 1) !== (job.run ?? 1) || !["starting", "queued"].includes(current.phase)) return null;
    // Nur abgestürzte Halter, tote Köpfe und offene Abschlüsse aufräumen.
    // Rückfragen belegen keinen Platz und werden hier nicht wiederhergestellt.
    // Versand und Prozess-Beendigung halten dabei niemals start.lock.
    await recoverJobs(deps, "slots");
    const granted = await tryJobSlot(job, deps);
    if (granted) return granted;
    await deps.sleep(deps.queuePollMs ?? 1_000);
  }
}
