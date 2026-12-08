/**
 * ENTWURF M15-07: ausschließlich synthetisches /usage-Schema, kein Google-Vertrag.
 * A16 belegt strukturierte Ausgabe, aber keine Feldnamen. Der bewusste Entwurfs-
 * Marker verhindert, dass eine ähnlich aussehende Statuszeile als Quote gilt.
 * M15-20 muss den Parser mit einer zulässigen echten Probe abgleichen.
 */
import { z } from "zod";
import { agyUsageBindingSchema, normalizeUsageGroup, scopedUsageWindowId, usageModelsSchema,
  type AgyGroupAvailability, type AgyUsageBinding, type UsageWindow, type UsageWindowId } from "./usage";

const quotaSchema = z.object({
  minutes: z.number().int().min(1).max(525_600), remaining_fraction: z.unknown().optional(),
  remaining: z.unknown().optional(), resets_at: z.unknown().optional(),
}).strict();
const reportSchema = z.object({
  schema: z.literal("tybo-agy-usage-draft-v1"),
  groups: z.array(z.object({ name: z.string(), enabled: z.boolean(), models: usageModelsSchema.optional(),
    windows: z.array(quotaSchema).max(20) }).strict()).max(100),
  total: z.array(quotaSchema).max(20).optional(),
}).strict();

export type AgyQuotaReading = {
  id?: UsageWindowId; group?: string;
  state: "known" | "disabled" | "absolute-remaining" | "unknown-value";
  percent?: number; remaining?: number;
  reset: "known" | "expired" | "missing" | "invalid";
  resetsAt?: string;
};
export type AgyUsageParseResult =
  | { status: "parsed"; windows: UsageWindow[]; groups: AgyGroupAvailability[]; readings: AgyQuotaReading[] }
  | { status: "empty" | "malformed" | "unknown-schema"; reason?: "group-collision" | "duplicate-window" | "invalid-context" };

/** Separater Entwurf für /credits. Guthaben hat weder Prozentwert noch Abo-Fenster. */
export type AgyCreditsParseResult =
  | { status: "known"; remaining: number }
  | { status: "unknown"; reason: "empty" | "malformed" | "unknown-schema" | "unknown-value" };
const creditsSchema = z.object({ schema: z.literal("tybo-agy-credits-draft-v1"), remaining: z.unknown().optional() }).strict();
export function parseAgyCredits(text: string): AgyCreditsParseResult {
  if (!text.trim()) return { status: "unknown", reason: "empty" };
  let value: unknown;
  try { value = JSON.parse(text); } catch { return { status: "unknown", reason: "malformed" }; }
  const parsed = creditsSchema.safeParse(value);
  if (!parsed.success) return { status: "unknown", reason: "unknown-schema" };
  return nonnegative(parsed.data.remaining) ? { status: "known", remaining: parsed.data.remaining }
    : { status: "unknown", reason: "unknown-value" };
}

const utc = z.string().datetime({ offset: true }).refine(value => /(?:Z|\+00:00)$/.test(value));
function resetOf(value: unknown, now: number): Pick<AgyQuotaReading, "reset" | "resetsAt"> {
  if (value === undefined) return { reset: "missing" };
  if (!utc.safeParse(value).success) return { reset: "invalid" };
  const time = Date.parse(value as string);
  return { reset: time <= now ? "expired" : "known", resetsAt: new Date(time).toISOString() };
}
const nonnegative = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;

/** measuredAt ist der Start des Messlaufs; Abschlusszeit und Countdown-Text ersetzen ihn nie. */
export function parseAgyUsage(text: string, binding: AgyUsageBinding, startedAt: number, now = startedAt): AgyUsageParseResult {
  if (!text.trim()) return { status: "empty" };
  let value: unknown;
  try { value = JSON.parse(text); } catch { return { status: "malformed" }; }
  const parsed = reportSchema.safeParse(value);
  if (!parsed.success) return { status: "unknown-schema" };
  if (!agyUsageBindingSchema.safeParse(binding).success || binding.auth !== "account" || !Number.isFinite(startedAt)
    || !Number.isFinite(new Date(startedAt).getTime()) || startedAt > now) return { status: "unknown-schema", reason: "invalid-context" };
  if (!parsed.data.groups.length && !parsed.data.total?.length) return { status: "empty" };
  const measuredAt = new Date(startedAt).toISOString();
  const windows: UsageWindow[] = [], groups: AgyGroupAvailability[] = [], readings: AgyQuotaReading[] = [];
  const seen = new Set<string>();
  function quota(raw: z.infer<typeof quotaSchema>, id: UsageWindowId, models?: string[], group?: string): boolean {
    if (seen.has(id)) return false;
    seen.add(id);
    const base = { id, ...(group ? { group } : {}), ...resetOf(raw.resets_at, now) };
    if (nonnegative(raw.remaining_fraction) && raw.remaining_fraction <= 1) {
      const percent = (1 - raw.remaining_fraction) * 100;
      readings.push({ ...base, state: "known", percent });
      windows.push({ id, percent, measuredAt, source: "report", agy: { ...binding },
        ...(models ? { models: [...models] } : {}), ...(base.resetsAt ? { resetsAt: base.resetsAt } : {}) });
    } else if (!Object.hasOwn(raw, "remaining_fraction") && nonnegative(raw.remaining)) {
      readings.push({ ...base, state: "absolute-remaining", remaining: raw.remaining });
    } else readings.push({ ...base, state: "unknown-value" });
    return true;
  }
  const names = new Set<string>();
  for (const raw of parsed.data.groups) {
    const group = normalizeUsageGroup(raw.name);
    if (!group) return { status: "unknown-schema" };
    if (names.has(group)) return { status: "unknown-schema", reason: "group-collision" };
    names.add(group);
    const models = raw.models ?? [];
    groups.push({ group, models: [...models], disabled: !raw.enabled, measuredAt, agy: { ...binding } });
    if (!raw.enabled) {
      readings.push({ group, state: "disabled", reset: "missing" });
      continue;
    }
    for (const window of raw.windows) {
      const id = scopedUsageWindowId(group, window.minutes)!;
      if (!quota(window, id, models, group)) return { status: "unknown-schema", reason: "duplicate-window" };
    }
  }
  for (const raw of parsed.data.total ?? []) {
    const id = raw.minutes === 300 ? "session" : raw.minutes === 10080 ? "weekly_all" : `window_${raw.minutes}` as const;
    if (!quota(raw, id)) return { status: "unknown-schema", reason: "duplicate-window" };
  }
  return { status: "parsed", windows, groups, readings };
}
