/** Dieselbe Reihenfolge für Platzvergabe, CLI und Browser. */
import type { JobStatus } from "./store";

export function queueOrder(a: JobStatus, b: JobStatus): number {
  return Number(!!b.immediate) - Number(!!a.immediate) || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);
}

export function queuePosition(job: JobStatus, statuses: JobStatus[]): number {
  return Math.max(1, statuses.filter(s => s.phase === "queued").sort(queueOrder).findIndex(s => s.id === job.id) + 1);
}

