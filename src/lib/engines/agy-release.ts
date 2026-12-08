/** Freigabe je Anmeldeart. Beide seit 1.12.2026 (M15-20, Issue #930, Nachtrag in 0032). */
import type { AgyAuth, AgyAuthMode } from "./agy-auth";

export type AgyRelease = Readonly<Record<AgyAuthMode, boolean>>;
export const AGY_RELEASE: AgyRelease = Object.freeze({ apiKey: true, account: true });
export const AGY_SELECTION_BLOCKED = "agy ist für diese Anmeldeart nicht zur Auswahl freigegeben.";

/** Tests reichen ihre Freigabe ausdrücklich ein, Einstellungen können sie nicht öffnen. */
export function agyReleaseProblem(auth: AgyAuth, release: AgyRelease = AGY_RELEASE): string | undefined {
  if (auth.problem) return auth.problem;
  if (!auth.mode || !release[auth.mode]) return AGY_SELECTION_BLOCKED;
  return undefined;
}

/** Eingeschränkte Rechte sind für agy nicht belegt (0032). */
export function agyRightsProblem(sandbox: unknown): string | undefined {
  return sandbox === undefined || sandbox === "full" ? undefined : "agy: Nur Voller Zugriff (full) ist belegt. Eingeschränkte Rechte sind nicht freigegeben.";
}
