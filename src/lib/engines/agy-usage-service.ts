/** Konto-Messdienst: ein Prozess je Bindung, getrennte Guthabenabfrage, keine eigenen Modell-Turns. */
import { engineAutoDeps, type EngineAutoDeps } from "../engine-auto-sync";
import { applyAgyGroups, applyMeasurement } from "../engine-switch";
import { engineAuto } from "../settings";
import { withoutExecution } from "../execution-context";
import { engineShutdownStarted } from "./calls";
import { recordUsage, type AgyUsageBinding } from "./usage";
import { parseAgyCredits, parseAgyUsage, type AgyCreditsParseResult, type AgyUsageParseResult } from "./agy-usage";
import { AGY_USAGE_TIMEOUT_MS, agyUsageCanStart, runAgyUsageCommand, sameAgyUsageBinding, type AgyCommandResult, type AgyUsageCommand } from "./agy-usage-runner";
import type { AgyUsageTurn } from "./agy-usage-hooks";
import type { RunClock } from "./lifecycle";

export const AGY_USAGE_CHAT_GAP_MS = 60_000;
export const AGY_USAGE_WATCH_GAP_MS = 30 * 60_000;
export const AGY_USAGE_WATCH_TICK_MS = 60_000;
export type AgyMeasurementResult =
  | { status: "measured"; report?: Extract<AgyUsageParseResult, { status: "parsed" }>; credits?: AgyCreditsParseResult }
  | Exclude<AgyCommandResult, { status: "output" }>
  | { status: "failed"; reason: "empty" | "malformed" | "unknown-schema" | "unknown-value" | "older" | "not-saved" };
export interface AgyUsageServiceDeps extends EngineAutoDeps {
  call: typeof runAgyUsageCommand;
  canStart(binding: AgyUsageBinding): boolean;
  record: typeof recordUsage;
  shutdown(): boolean;
  clock: RunClock;
  every(ms: number, run: () => Promise<void>): () => void;
  defer(run: () => Promise<void>): () => void;
}
export interface AgyUsageOptions { signal?: AbortSignal; evaluate?: boolean; command?: AgyUsageCommand }

const aborted = (): AgyMeasurementResult => ({ status: "failed", reason: "aborted" });
/** Spätere Anforderer brechen nur ihr Warten ab, nicht den gemeinsam genutzten Prozess. */
function waitFor(promise: Promise<AgyMeasurementResult>, signal?: AbortSignal): Promise<AgyMeasurementResult> {
  if (!signal) return promise;
  return new Promise(resolve => {
    const abort = () => { signal.removeEventListener("abort", abort); resolve(aborted()); };
    signal.addEventListener("abort", abort, { once: true });
    promise.then(result => { signal.removeEventListener("abort", abort); resolve(result); }).catch(() => resolve({ status: "failed", reason: "process" }));
    if (signal.aborted) abort();
  });
}

export function createAgyUsageService(deps: Partial<AgyUsageServiceDeps> = {}) {
  const d: AgyUsageServiceDeps = { ...engineAutoDeps, call: runAgyUsageCommand, canStart: agyUsageCanStart, record: recordUsage,
    shutdown: engineShutdownStarted, clock: { setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: h => clearTimeout(h as ReturnType<typeof setTimeout>) },
    every: (ms, run) => { const timer = setInterval(() => { run().catch(() => {}); }, ms); timer.unref(); return () => clearInterval(timer); },
    defer: run => { const timer = setTimeout(() => { run().catch(() => {}); }, 0); timer.unref(); return () => clearTimeout(timer); }, ...deps };
  const running = new Map<string, { command: "usage" | "credits"; promise: Promise<AgyMeasurementResult>; controller: AbortController }>();
  const attempted = new Map<string, number>();
  const latest = new Map<string, AgyMeasurementResult>();
  const deferred = new Map<string, () => void>();
  let stopped = false, activated: string | undefined;

  function usable(binding: AgyUsageBinding | undefined): binding is AgyUsageBinding {
    return !!binding && binding.auth === "account" && !stopped && !d.shutdown()
      && sameAgyUsageBinding(binding, d.agyBinding?.()) && d.canStart(binding);
  }
  function cancelForeign(): void {
    for (const [key, entry] of running) {
      if (!usable({ auth: "account", bindingId: key })) entry.controller.abort();
    }
  }
  const valid = (binding: AgyUsageBinding, signal: AbortSignal) => !signal.aborted && usable(binding);

  async function run(binding: AgyUsageBinding, startedAt: number, options: AgyUsageOptions, signal: AbortSignal): Promise<AgyMeasurementResult> {
    try {
      if (!valid(binding, signal)) return aborted();
      const output = await d.call(options.command ?? "/usage", { signal, binding });
      if (signal.aborted) return aborted();
      if (!usable(binding)) return { status: "not-measurable", reason: "stale-context" };
      if (output.status !== "output") return output;
      if (!sameAgyUsageBinding(output.binding, binding)) return { status: "not-measurable", reason: "stale-context" };
      if (options.command === "/credits") {
        const credits = parseAgyCredits(output.text);
        return credits.status === "known" ? { status: "measured", credits } : { status: "failed", reason: credits.reason };
      }
      const report = parseAgyUsage(output.text, binding, startedAt, d.now());
      if (report.status !== "parsed") return { status: "failed", reason: report.status };
      // Nach dem letzten await und unmittelbar vor der Ablage gilt erneut die gestartete Bindung.
      if (!valid(binding, signal)) return { status: "not-measurable", reason: "stale-context" };
      const saved = await d.record("agy", report.windows, { signal });
      if (signal.aborted) return aborted();
      if (!usable(binding)) return { status: "not-measurable", reason: "stale-context" };
      if (report.windows.length && !saved.accepted.length) return { status: "failed",
        reason: saved.rejected.every(r => r.reason === "older") ? "older" : "not-saved" };
      const now = d.now(), auto = engineAuto(d.readSettings());
      const readings = report.windows.filter(w => saved.accepted.includes(w.id)).map(w => ({ ...w, state: "known" as const }));
      const updated = await d.updateState(state => {
        // Die Ablage kann eine Mutation später nachholen: ein fremder/abgebrochener Kontext wirkt dann nicht mehr.
        if (!valid(binding, signal)) return state;
        const grouped = applyAgyGroups(state, report.groups, now);
        return options.evaluate === false ? grouped : applyMeasurement(grouped,
          { claude: [], codex: [], opencode: [], api: [], agy: readings }, now, auto, binding);
      });
      if (signal.aborted) return aborted();
      if (!usable(binding)) return { status: "not-measurable", reason: "stale-context" };
      if (!updated.persisted) return { status: "failed", reason: "not-saved" };
      if (!report.windows.length && !updated.state.agyGroups?.some(group => sameAgyUsageBinding(group.agy, binding)
        && Date.parse(group.measuredAt) === startedAt && report.groups.some(incoming => incoming.group === group.group))) {
        return { status: "failed", reason: "older" };
      }
      return { status: "measured", report };
    } catch { return signal.aborted ? aborted() : { status: "failed", reason: "process" }; }
  }

  function measure(options: AgyUsageOptions = {}): Promise<AgyMeasurementResult> {
    try {
      cancelForeign();
      const binding = d.agyBinding?.();
      if (options.signal?.aborted) return Promise.resolve(aborted());
      if (stopped || d.shutdown()) return Promise.resolve({ status: "not-measurable", reason: "shutdown" });
      if (binding?.auth !== "account") return Promise.resolve({ status: "not-measurable", reason: "apiKey" });
      if (!usable(binding)) return Promise.resolve({ status: "not-measurable", reason: "unavailable" });
      const command = options.command === "/credits" ? "credits" : "usage";
      const active = running.get(binding.bindingId);
      if (active) {
        if (active.command === command) return waitFor(active.promise, options.signal);
        // Credits und Quote sind verschiedene Antworten, werden aber auch untereinander serialisiert.
        return waitFor(active.promise, options.signal).then(result => {
          if (running.get(binding.bindingId) === active) return result.status === "measured" ? aborted() : result;
          return sameAgyUsageBinding(binding, d.agyBinding?.()) ? measure(options) : { status: "not-measurable", reason: "stale-context" };
        });
      }
      const controller = new AbortController();
      const abort = () => controller.abort();
      options.signal?.addEventListener("abort", abort, { once: true });
      const startedAt = d.now();
      if (command === "usage") attempted.set(binding.bindingId, startedAt);
      let timer: unknown;
      const timeout = new Promise<AgyMeasurementResult>(resolve => {
        timer = d.clock.setTimeout(() => { controller.abort(); resolve({ status: "failed", reason: "timeout" }); }, AGY_USAGE_TIMEOUT_MS);
      });
      // Ein Promise-Schritt stellt sicher, dass auch sofortige Attrappen erst nach running.set beginnen.
      const worker = Promise.resolve().then(() => withoutExecution(() => run(binding, startedAt, options, controller.signal)))
        .finally(() => { if (running.get(binding.bindingId)?.controller === controller) running.delete(binding.bindingId); });
      const promise = Promise.race([worker, timeout]).then(result => {
        if (sameAgyUsageBinding(binding, d.agyBinding?.())) latest.set(binding.bindingId, result);
        return result;
      }).finally(() => { d.clock.clearTimeout(timer); options.signal?.removeEventListener("abort", abort); });
      running.set(binding.bindingId, { promise, controller, command });
      return promise;
    } catch { return Promise.resolve({ status: "failed", reason: "process" }); }
  }

  async function due(binding: AgyUsageBinding, gap: number, watch = false): Promise<void> {
    try {
      if (!usable(binding)) return;
      const blocked = () => d.readState().blocks.some(b => b.engine === "agy" && sameAgyUsageBinding(b.agy, binding)
        && (b.cause === "threshold" || b.cause === "limit") && Date.parse(b.until) > d.now());
      if (watch && !blocked()) return;
      const usage = await d.readUsage(d.now());
      if (!usable(binding) || watch && !blocked()) return;
      const previous = Math.max(attempted.get(binding.bindingId) ?? -Infinity,
        ...usage.agy.filter(w => w.source === "report" && sameAgyUsageBinding(w.agy, binding)).map(w => Date.parse(w.measuredAt)));
      // Ein gelesener Startwert bleibt erhalten, auch wenn limits später report durch extern ersetzt.
      if (Number.isFinite(previous)) attempted.set(binding.bindingId, previous);
      if (d.now() - previous < gap) return;
      await measure();
    } catch { /* Eine automatische Messung darf keinen Turn oder Zeitgeber beenden. */ }
  }
  function schedule(key: string, run: () => Promise<void>): void {
    if (stopped || deferred.has(key)) return;
    deferred.set(key, withoutExecution(() => d.defer(async () => { deferred.delete(key); await run(); })));
  }
  function afterTurn(result: AgyUsageTurn): void {
    if (result.engine !== "agy" || result.aborted || result.accounting?.auth !== "account" || !result.accessBinding) return;
    const binding = { auth: "account", bindingId: result.accessBinding } as const;
    schedule(`turn:${binding.bindingId}`, () => due(binding, AGY_USAGE_CHAT_GAP_MS));
  }
  function activate(): void {
    try {
      cancelForeign();
      const binding = d.agyBinding?.();
      if (!usable(binding)) { activated = undefined; return; }
      if (activated === binding.bindingId) return;
      activated = binding.bindingId;
      schedule(`activate:${binding.bindingId}`, () => due(binding, 0));
    } catch { /* Keine Freigabe bei unlesbarem Zugang. */ }
  }
  function startWatch(): () => void {
    stopped = false; activated = undefined; activate();
    const stop = withoutExecution(() => d.every(AGY_USAGE_WATCH_TICK_MS, async () => {
      activate();
      const binding = d.agyBinding?.();
      if (binding && !deferred.has(`activate:${binding.bindingId}`)) await due(binding, AGY_USAGE_WATCH_GAP_MS, true);
    }));
    return () => {
      stopped = true; stop();
      for (const cancel of deferred.values()) cancel(); deferred.clear();
      for (const entry of running.values()) entry.controller.abort();
    };
  }
  return { measure, afterTurn, activate, startWatch, lastResult: () => {
    const binding = d.agyBinding?.(); return binding?.auth === "account" ? latest.get(binding.bindingId) : undefined;
  } };
}

export const agyUsageService = createAgyUsageService();
