/** Aufbewahrung (Issue #579). Die Wartung liest immer unter ihrem Projektordner,
 * ohne den Hot-Reload-Cache: bei einem Lesefehler darf keine alte Löschfreigabe gelten. */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { settingsSchema, type Settings } from "./settings";

export const RETENTION_DAY_MS = 86_400_000;
export const FIXED_RETENTION_DAYS = 90;
export type HistoryRetention = NonNullable<NonNullable<Settings["retention"]>["history"]>;
export interface RetentionPolicy {
  history: HistoryRetention;
  cutoff: number | null;
  valid: boolean;
}

export async function readRetentionPolicy(root: string, now: number): Promise<RetentionPolicy> {
  const keep: RetentionPolicy = { history: "unlimited", cutoff: null, valid: true };
  try {
    const raw = JSON.parse(await readFile(join(root, "config", "settings.json"), "utf8"));
    const parsed = settingsSchema.safeParse(raw);
    if (!parsed.success) return { ...keep, valid: false };
    const history = parsed.data.retention?.history ?? "unlimited";
    return { history, cutoff: history === "unlimited" ? null : now - (history === "365d" ? 365 : 90) * RETENTION_DAY_MS, valid: true };
  } catch (error) {
    return { ...keep, valid: (error as NodeJS.ErrnoException).code === "ENOENT" };
  }
}

export function retentionNote(policy: RetentionPolicy): string {
  return policy.valid ? "Verlauf behalten: unbegrenzt" : "config/settings.json ungültig oder unlesbar: Verlauf und Uploads bleiben";
}
