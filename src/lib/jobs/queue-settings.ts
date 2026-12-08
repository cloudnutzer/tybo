/** Prozesslokale Grenze: kein Zusammenhang mit den Chat-Plätzen. */
import { parseAgentProcesses } from "../agent-capacity";

export const DEFAULT_JOBS_MAX = 2;
/** Ohne Wächter-Eintrag darf ein Starter noch so lange unterwegs sein. */
export const STARTING_GRACE_MS = 60_000;

export function resolveJobsMax(env: Record<string, string | undefined>, log: (line: string) => void): number {
  const raw = env.TYBO_JOBS_MAX;
  const value = parseAgentProcesses(raw);
  if (value !== undefined) return value;
  if (raw?.trim()) log("[job] TYBO_JOBS_MAX ungültig; Vorgabe 2 gilt.");
  return DEFAULT_JOBS_MAX;
}
