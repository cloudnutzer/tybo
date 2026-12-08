/** Begrenzte Konto-Abfrage. Der echte Start bleibt bis zum Nachweis aus M15-20 geschlossen. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agyAccessForStatus, agyEnv, agyPath, agyReadiness, captureAgyStartContext, runAgyShortCall } from "./agy";
import { currentAgyUsageBinding, type AgyEnv } from "./agy-auth";
import { blockAgyBinding, readAgyBindingAccess } from "./agy-access";
import { parseAgyError } from "./agy-errors";
import { engineShutdownStarted } from "./calls";
import type { AgyUsageBinding } from "./usage";
import { PROJECT_ROOT } from "../env";

export const AGY_USAGE_TIMEOUT_MS = 10_000;
/** Fünf Sekunden für die Abfrage, fünf für SIGINT/SIGKILL und bestätigtes Prozessende. */
export const AGY_USAGE_WORK_MS = 5_000;
export type AgyUsageCommand = "/usage" | "/quota" | "/credits";
export type AgyCommandResult =
  | { status: "output"; text: string; binding: AgyUsageBinding; startedAt: number }
  | { status: "not-measurable"; reason: "apiKey" | "unavailable" | "shutdown" | "exit-2" | "stale-context" }
  | { status: "failed"; reason: "aborted" | "timeout" | "model-turn" | "login" | "process" | "settings" | "account-blocked" };
export interface AgyUsageRunnerDeps {
  env(): AgyEnv;
  cwd(): string;
  root(): string;
  now(): number;
  shutdown(): boolean;
  /** Nur Tests ersetzen die noch nicht freigegebene Startbereitschaft. */
  canStart(binding: AgyUsageBinding): boolean;
  call: typeof runAgyShortCall;
}

export function sameAgyUsageBinding(a: AgyUsageBinding | undefined, b: AgyUsageBinding | undefined): boolean {
  return !!a && !!b && a.auth === b.auth && a.bindingId === b.bindingId;
}

export function agyUsageCanStart(binding: AgyUsageBinding): boolean {
  const access = agyAccessForStatus();
  return binding.auth === "account" && access.auth.bindingId === binding.bindingId
    && access.auth.mode === "account" && agyReadiness(true, access).ready;
}

/** Ein unbekannter Slash-Befehl darf keine Antwort erzeugen. Auch unvollständige JSON-Zeilen stoppen sofort. */
export function agyMeasurementHazard(text: string): "model-turn" | "login" | undefined {
  if (/"(?:event|type)"\s*:\s*"init"|"step_type"\s*:\s*"agent_response"/.test(text)) return "model-turn";
  if (/"(?:event|type)"\s*:\s*"result"/.test(text)
    && /"(?:response|text|text_delta)"\s*:\s*"(?:[^"\\]|\\.)/.test(text)) return "model-turn";
  if (/\b(?:login_required|auth_required|opening (?:a |the )?browser|sign[ -]?in (?:required|to)|please (?:log in|authenticate)|https:\/\/accounts\.google\.com\/)/i.test(text)) return "login";
  return undefined;
}

/** Keine Session, keine Kontowarnung und keine Anmeldung. Die Sperre gilt auch ohne den manuellen Prüfkern. */
export async function runAgyUsageCommand(command: AgyUsageCommand, options: {
  signal?: AbortSignal; binding?: AgyUsageBinding;
} = {}, deps: Partial<AgyUsageRunnerDeps> = {}): Promise<AgyCommandResult> {
  const d: AgyUsageRunnerDeps = { env: () => process.env, cwd: () => PROJECT_ROOT, root: () => PROJECT_ROOT,
    now: Date.now, shutdown: engineShutdownStarted, canStart: agyUsageCanStart, call: runAgyShortCall, ...deps };
  const startedAt = d.now();
  const env = { ...d.env() };
  const binding = currentAgyUsageBinding(env);
  if (options.signal?.aborted) return { status: "failed", reason: "aborted" };
  if (d.shutdown()) return { status: "not-measurable", reason: "shutdown" };
  if (!binding || binding.auth !== "account") return { status: "not-measurable", reason: "apiKey" };
  if (options.binding && !sameAgyUsageBinding(binding, options.binding)) return { status: "not-measurable", reason: "stale-context" };
  const auth = { mode: "account", bindingId: binding.bindingId } as const;
  const accessDirectory = join(d.root(), "data", "agy-access");
  const permitted = () => readAgyBindingAccess(auth, accessDirectory).state === "available" && d.canStart(binding);
  if (!permitted()) return { status: "not-measurable", reason: "unavailable" };
  let context;
  try { context = captureAgyStartContext({ cwd: d.cwd() }, env); }
  catch { return { status: "failed", reason: "settings" }; }
  let cwd: string | undefined;
  let cleanup = false;
  let hazard: ReturnType<typeof agyMeasurementHazard>;
  try {
    cwd = mkdtempSync(join(tmpdir(), "tybo-agy-usage-"));
    cleanup = true;
    if (options.signal?.aborted) return { status: "failed", reason: "aborted" };
    if (!sameAgyUsageBinding(binding, currentAgyUsageBinding(d.env())) || !permitted()) {
      return { status: "not-measurable", reason: "stale-context" };
    }
    cleanup = false;
    const result = await d.call({ cmd: [agyPath(env), ...context.settingsArgs, "-p", command, "--output-format", "json"],
      cwd, env: agyEnv(context), signal: options.signal, timeoutMs: AGY_USAGE_WORK_MS,
      inspectOutput: text => {
        hazard ??= agyMeasurementHazard(text);
        if (hazard) throw new Error("agy: Messlauf verletzt den Statusvertrag.");
      } });
    cleanup = result.processEnded;
    if (options.signal?.aborted || result.aborted) return { status: "failed", reason: "aborted" };
    if (hazard) return { status: "failed", reason: hazard };
    if (result.timedOut || d.now() - startedAt >= AGY_USAGE_TIMEOUT_MS) return { status: "failed", reason: "timeout" };
    if (parseAgyError(result.stderr)?.errorDetail === "account_blocked") {
      blockAgyBinding(auth, accessDirectory);
      return { status: "failed", reason: "account-blocked" };
    }
    if (!result.processEnded || result.readError || result.cutOff) return { status: "failed", reason: "process" };
    if (!sameAgyUsageBinding(binding, currentAgyUsageBinding(d.env())) || !permitted()) {
      return { status: "not-measurable", reason: "stale-context" };
    }
    if (result.exitCode === 2) return { status: "not-measurable", reason: "exit-2" };
    if (result.exitCode !== 0) return { status: "failed", reason: "process" };
    return { status: "output", text: result.stdout, binding, startedAt };
  } catch (error) {
    // Nur diese Startfehler belegen, dass überhaupt kein Prozess entstanden ist.
    if (["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException)?.code ?? "")) cleanup = true;
    return { status: "failed", reason: options.signal?.aborted ? "aborted" : "process" };
  } finally {
    if (cwd && cleanup) rmSync(cwd, { recursive: true, force: true });
  }
}
