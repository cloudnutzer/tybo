/** Dienst, Uhr, Prozesse und Konto sind synthetisch; die Ablagen laufen in einem temporären Ordner. */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { until } from "./codex-fixture";
import { createAgyUsageService, AGY_USAGE_WATCH_TICK_MS, type AgyUsageServiceDeps } from "../src/lib/engines/agy-usage-service";
import { type AgyCommandResult } from "../src/lib/engines/agy-usage-runner";
import { readUsage, recordUsage, setUsageFileForTests, type AgyUsageBinding } from "../src/lib/engines/usage";
import { readSwitchState, setSwitchStateFileForTests, updateSwitchState } from "../src/lib/engine-switch-state";
import { applyAgyGroups, pickStage, type SwitchReady } from "../src/lib/engine-switch";
import { currentExecution, runCancelable } from "../src/lib/execution-context";

const MIN = 60_000;
let dir: string, now: number, binding: AgyUsageBinding, blocked: Set<string>;
let calls: { command: string; signal?: AbortSignal; binding?: AgyUsageBinding }[];
let queued: Set<() => Promise<void>>, tick: () => Promise<void>, stops: (() => void)[], timers: Map<object, { at: number; fn: () => void }>;
const fixture = () => readFileSync(new URL("./fixtures/agy-usage-synthetic.json", import.meta.url), "utf8");
const turn = () => ({ engine: "agy", accounting: { auth: "account", billing: "subscription" }, accessBinding: binding.bindingId } as const);
const flush = async () => { const jobs = [...queued]; queued.clear(); await Promise.all(jobs.map(run => run())); };
const advance = (ms: number) => { now += ms; for (const [key, timer] of timers) if (timer.at <= now) { timers.delete(key); timer.fn(); } };
const output = (text = fixture(), owner = binding): AgyCommandResult => ({ status: "output", text, binding: { ...owner }, startedAt: now });
function service(overrides: Partial<AgyUsageServiceDeps> = {}) {
  return createAgyUsageService({ now: () => now, agyBinding: () => binding, canStart: b => !blocked.has(b.bindingId), shutdown: () => false,
    readSettings: () => ({ engine: { backups: [{ engine: "codex" }], auto: { enabled: true, threshold: 95, returnBelow: 80 } } }),
    call: async (command, options = {}) => { calls.push({ command, ...options }); expect(currentExecution()).toBeUndefined(); return output(); },
    every: (ms, run) => { expect(ms).toBe(AGY_USAGE_WATCH_TICK_MS); expect(currentExecution()).toBeUndefined(); tick = run; return () => { tick = async () => {}; }; },
    defer: run => { expect(currentExecution()).toBeUndefined(); queued.add(run); return () => { queued.delete(run); }; },
    clock: { setTimeout: (fn, ms) => { const key = {}; timers.set(key, { at: now + ms, fn }); return key; }, clearTimeout: key => { timers.delete(key as object); } },
    ...overrides,
  });
}
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "agy-usage-service-")); now = Date.now() - 86_400_000;
  binding = { auth: "account", bindingId: "a".repeat(64) }; blocked = new Set(); calls = []; queued = new Set(); timers = new Map(); stops = [];
  setUsageFileForTests(join(dir, "usage.json")); setSwitchStateFileForTests(join(dir, "switch.json"));
});
afterEach(() => {
  for (const stop of stops) stop();
  expect(timers.size).toBe(0);
  setUsageFileForTests(null); setSwitchStateFileForTests(null); rmSync(dir, { recursive: true, force: true });
});

test("gleichzeitige Prüfung teilt ein Promise; measuredAt bleibt der Start, getrennte Gruppen werden ausgewertet", async () => {
  let finish!: (value: AgyCommandResult) => void;
  const s = service({ call: async () => { calls.push({ command: "/usage" }); return new Promise(resolve => { finish = resolve; }); } });
  const startedAt = now, first = s.measure(), second = s.measure({ command: "/quota" });
  expect(second).toBe(first); await until(() => calls.length === 1);
  now += 1234; finish(output()); expect(await first).toMatchObject({ status: "measured" });
  const stored = (await readUsage(now)).agy;
  expect(stored).toHaveLength(5); expect(stored.every(w => w.measuredAt === new Date(startedAt).toISOString() && w.source === "report")).toBe(true);
  expect(readSwitchState().blocks).toMatchObject([{ engine: "agy", window: "scoped:neon:300", models: ["gemini-4-neon"] }]);
});

test("Credits-Abfrage wird hinter Quote serialisiert und speichert kein Fenster", async () => {
  let finish!: (value: AgyCommandResult) => void;
  const s = service({ call: async (command, options = {}) => {
    calls.push({ command, ...options });
    return command === "/credits" ? output('{"schema":"tybo-agy-credits-draft-v1","remaining":0}') : new Promise(resolve => { finish = resolve; });
  } });
  const quota = s.measure(), credits = s.measure({ command: "/credits" });
  await until(() => calls.length === 1); finish(output());
  expect(await quota).toMatchObject({ status: "measured" });
  expect(await credits).toEqual({ status: "measured", credits: { status: "known", remaining: 0 } });
  expect(calls.map(c => c.command)).toEqual(["/usage", "/credits"]);
  expect((await readUsage(now)).agy).toHaveLength(5);
});

test("fremde Bindung, Moduswechsel und neue Sperre verwerfen späte Ergebnisse vor der Ablage", async () => {
  for (const change of [() => { binding = { ...binding, bindingId: "b".repeat(64) }; },
    () => { binding = { ...binding, auth: "apiKey" }; }, () => { blocked.add(binding.bindingId); }]) {
    binding = { auth: "account", bindingId: "a".repeat(64) }; blocked.clear();
    let finish!: (value: AgyCommandResult) => void;
    const s = service({ call: async () => new Promise(resolve => { finish = resolve; }) });
    const before = output(), pending = s.measure(); await until(() => !!finish);
    change(); finish(before);
    expect(await pending).toMatchObject({ status: "not-measurable", reason: "stale-context" });
    expect((await readUsage(now)).agy).toEqual([]); expect(readSwitchState().agyGroups).toBeUndefined();
  }
});

test("ältere Messung überschreibt kein neueres Fenster und behält den Grund older", async () => {
  const s = service(); await s.measure(); now--;
  expect(await s.measure()).toEqual({ status: "failed", reason: "older" });
});

test("auch ein älterer Bericht nur mit deaktivierter Gruppe wird als older erkannt", async () => {
  const text = JSON.stringify({ schema: "tybo-agy-usage-draft-v1", groups: [{ name: "Neon", models: ["gemini-4-neon"], enabled: false, windows: [] }] });
  const s = service({ call: async () => output(text) });
  expect(await s.measure()).toMatchObject({ status: "measured" });
  now--; expect(await s.measure()).toEqual({ status: "failed", reason: "older" });
});

test("Quelle hat selbst eine Zehnsekundengrenze; verspätete Ausgabe nach Timeout speichert nichts", async () => {
  let finish!: (value: AgyCommandResult) => void, signal: AbortSignal | undefined;
  const s = service({ call: async (_command, options = {}) => { signal = options.signal; return new Promise(resolve => { finish = resolve; }); } });
  const pending = s.measure(); await until(() => !!finish);
  advance(10_000); expect(await pending).toEqual({ status: "failed", reason: "timeout" }); expect(signal?.aborted).toBe(true);
  // Auch ein anderer Befehl startet während des ausstehenden Prozessendes keinen zweiten Prozess.
  expect(await s.measure({ command: "/credits" })).toMatchObject({ status: "failed" });
  finish(output()); await Bun.sleep(10);
  expect((await readUsage(now)).agy).toEqual([]); expect(readSwitchState().blocks).toEqual([]);
});

test("Abbruch während recordUsage reicht das Signal weiter; kein späteres Schreiben oder Sperren", async () => {
  let release!: () => void;
  const controller = new AbortController();
  const s = service({ record: async (engine, windows, options) => {
    await new Promise<void>(resolve => { release = resolve; });
    expect(options?.signal?.aborted).toBe(true); return recordUsage(engine, windows, options);
  } });
  const pending = s.measure({ signal: controller.signal }); await until(() => !!release);
  controller.abort(); release(); expect(await pending).toMatchObject({ status: "failed", reason: "aborted" });
  expect((await readUsage(now)).agy).toEqual([]); expect(readSwitchState().agyGroups).toBeUndefined();
});

test("Abbruch eines späteren Anforderers lässt den Eigentümer des Messlaufs weiterarbeiten", async () => {
  let finish!: (value: AgyCommandResult) => void;
  const s = service({ call: async () => new Promise(resolve => { finish = resolve; }) });
  const first = s.measure(); await until(() => !!finish);
  const controller = new AbortController(), second = s.measure({ signal: controller.signal });
  controller.abort(); expect(await second).toMatchObject({ status: "failed", reason: "aborted" });
  finish(output()); expect(await first).toMatchObject({ status: "measured" });
});

test("Messfehler/fehlende Daten heben eine deaktivierte Gruppe nicht auf; andere Motoren bleiben wählbar", async () => {
  await updateSwitchState(state => applyAgyGroups(state, [{ agy: binding, group: "neon", models: ["gemini-4-neon"], disabled: true, measuredAt: new Date(now).toISOString() }], now));
  for (const text of ["", "{", "{}"]) {
    const s = service({ call: async () => output(text) }); expect((await s.measure()).status).toBe("failed");
  }
  const ready = Object.fromEntries(["agy", "claude", "codex", "api", "opencode"].map(engine => [engine, { ready: true }])) as SwitchReady;
  expect(pickStage([{ engine: "agy", model: "gemini-4-neon", agy: binding }, { engine: "codex" }], s => s.model,
    readSwitchState(), ready, now)).toMatchObject({ kind: "stage", stage: { engine: "codex" } });
  expect(readSwitchState().agyGroups?.[0].disabled).toBe(true);
});

test("nach Konto-Turns höchstens einmal pro Minute, auch bei Messfehler und ohne Gesprächskontext", async () => {
  const s = service({ call: async (command, options = {}) => { calls.push({ command, ...options }); return { status: "failed", reason: "process" }; } });
  await runCancelable("web:fixture", async () => { s.afterTurn(turn()); s.afterTurn(turn()); expect(calls).toHaveLength(0); });
  await flush(); expect(calls).toHaveLength(1);
  advance(MIN - 1); s.afterTurn(turn()); await flush(); expect(calls).toHaveLength(1);
  advance(1); s.afterTurn(turn()); await flush(); expect(calls).toHaveLength(2);
  s.afterTurn({ ...turn(), accounting: { auth: "apiKey", billing: "usage" } }); await flush(); expect(calls).toHaveLength(2);
});

test("neustartender Dienst drosselt über report; fremde Bindung und alte Turn-Ergebnisse wirken nicht", async () => {
  await service().measure(); const s = service();
  s.afterTurn(turn()); await flush(); expect(calls).toHaveLength(1);
  await recordUsage("agy", (await readUsage(now)).agy.flatMap(w => w.state === "known" ? [{ ...w, source: "extern" as const }] : []));
  s.afterTurn(turn()); await flush(); expect(calls).toHaveLength(1);
  const old = turn(); binding = { ...binding, bindingId: "b".repeat(64) };
  s.afterTurn(old); await flush(); expect(calls).toHaveLength(1);
  s.afterTurn(turn()); await flush(); expect(calls).toHaveLength(2);
});

test("Aktivierung einmal; Wächter nur alle 30 Minuten bei aktiver Quote derselben Bindung, niemals bei Kontosperre", async () => {
  const s = service(); stops.push(s.startWatch()); await flush(); expect(calls).toHaveLength(1);
  // Die erste Probe hat ein 96-Prozent-Fenster angelegt.
  advance(29 * MIN); await tick(); expect(calls).toHaveLength(1);
  advance(MIN); await tick(); expect(calls).toHaveLength(2);
  await updateSwitchState(state => ({ ...state, blocks: [] }));
  advance(40 * MIN); await tick(); expect(calls).toHaveLength(2);
  for (const cause of ["outage", "limit"] as const) {
    await updateSwitchState(state => ({ ...state, blocks: [{ engine: "agy", cause, agy: cause === "limit" ? { ...binding, bindingId: "b".repeat(64) } : binding,
      since: new Date(now).toISOString(), until: new Date(now + 60 * MIN).toISOString(), resetKnown: false }] }));
    await tick(); expect(calls).toHaveLength(2);
  }
  blocked.add(binding.bindingId); advance(40 * MIN); await tick(); s.afterTurn(turn()); await flush();
  expect(await s.measure()).toMatchObject({ status: "not-measurable", reason: "unavailable" }); expect(calls).toHaveLength(2);
});

test("Kontowechsel aktiviert neu, Beenden entfernt Auslöser und bricht laufende Messung ab", async () => {
  const s = service(); const stop = s.startWatch(); stops.push(stop); await flush();
  binding = { ...binding, bindingId: "b".repeat(64) }; await tick(); await flush(); expect(calls).toHaveLength(2);
  stop(); s.afterTurn(turn()); await flush(); expect(calls).toHaveLength(2);
  expect(await s.measure()).toMatchObject({ status: "not-measurable", reason: "shutdown" });
  let finish!: (value: AgyCommandResult) => void, signal: AbortSignal | undefined;
  const hanging = service({ call: async (_command, options = {}) => { signal = options.signal; return new Promise(resolve => { finish = resolve; }); } });
  const stopHanging = hanging.startWatch(); stops.push(stopHanging); const flushing = flush();
  await until(() => !!finish); stopHanging(); expect(signal?.aborted).toBe(true); finish(output()); await flushing;
});
