/** Synthetische ungruppierte Fenster; Modellgruppen und scoped-Kennungen folgen in M15-07. */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyFailure, applyMeasurement, limitEvidence, pickStage, recheck, stageBlock, windowCounts, type Stage, type SwitchState, type SwitchUsage } from "../src/lib/engine-switch";
import { noteStageRun } from "../src/lib/engine-switch-run";
import { readUsage, recordUsage, setUsageFileForTests, type AgyUsageBinding, type UsageWindow } from "../src/lib/engines/usage";
import { readSwitchState, setSwitchStateFileForTests, updateSwitchState } from "../src/lib/engine-switch-state";
import { motorStatusText } from "../src/lib/motor-text";
import type { EnginePreview } from "../src/lib/engine-choice";

const now = Date.now();
const auto = { enabled: true, threshold: 95, returnBelow: 80 };
const a: AgyUsageBinding = { auth: "account", bindingId: "a".repeat(64) };
const b: AgyUsageBinding = { auth: "account", bindingId: "b".repeat(64) };
const key: AgyUsageBinding = { auth: "apiKey", bindingId: "c".repeat(64) };
const stage = (agy = a): Stage => ({ engine: "agy", model: "synthetisches-modell", agy });
const empty = (): SwitchState => ({ version: 1, blocks: [], counters: [] });
const window = (agy: AgyUsageBinding | undefined = a, percent = 98): UsageWindow => ({
  id: "session", measuredAt: new Date(now).toISOString(), resetsAt: new Date(now + 3_600_000).toISOString(), source: "report", percent, agy,
});
const usage = (...windows: UsageWindow[]): SwitchUsage => ({ claude: [], codex: [], opencode: [], api: [], agy: windows.map(w => ({ ...w, state: "known" as const })) });
let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "tybo-agy-windows-")); setUsageFileForTests(join(dir, "usage.json")); setSwitchStateFileForTests(join(dir, "switch.json")); });
afterEach(() => { setUsageFileForTests(null); setSwitchStateFileForTests(null); rmSync(dir, { recursive: true, force: true }); });

test("windowCounts verlangt dieselbe Kontoanmeldung und Bindung, apiKey zählt kein Abo-Fenster", () => {
  expect(windowCounts(stage(), undefined, "session", a)).toBe(true);
  for (const called of [stage(), stage(key), { engine: "agy" } as Stage]) {
    for (const measured of [undefined, b, key]) expect(windowCounts(called, undefined, "session", measured)).toBe(false);
  }
  expect(windowCounts(stage(), undefined, "weekly_scoped:sonnet", a)).toBe(false);
});

test("Schwelle und Rückkehrschwelle bleiben je Bindung, auch bei gleichen Fensterkennungen", () => {
  let state = applyMeasurement(empty(), usage(window(a), window(b, 1)), now, auto, a);
  expect(state.blocks).toMatchObject([{ engine: "agy", cause: "threshold", agy: a }]);
  expect(stageBlock(stage(), undefined, state, now)).toBeDefined();
  expect(stageBlock(stage(b), undefined, state, now)).toBeUndefined();
  expect(stageBlock(stage(key), undefined, state, now)).toBeUndefined();
  const newer = { ...window(b, 1), measuredAt: new Date(now + 1).toISOString() };
  expect(applyMeasurement(state, usage(newer), now + 2, auto, a).blocks).toHaveLength(1);
  state = applyMeasurement(state, usage({ ...newer, agy: a }), now + 2, auto, a);
  expect(state.blocks).toEqual([]);
  for (const context of [undefined, key]) expect(applyMeasurement(empty(), usage(window(a, 100), window(key, 100)), now, auto, context).blocks).toEqual([]);
});

test("Limitbeleg und Pause nutzen die Bindung des Laufs, nie die inzwischen gewählte Anmeldung", async () => {
  const evidence = limitEvidence({ stage: stage(), usage: usage(window(b, 100)), now });
  expect(evidence).toBeUndefined();
  expect(limitEvidence({ stage: stage(), usage: usage(window(a, 100), window(b, 100)), now })).toMatchObject({ window: "session", agy: a });
  const state = applyFailure(empty(), { stage: stage(), kind: "limit" }, now);
  expect(stageBlock(stage(), undefined, state, now)).toMatchObject({ cause: "limit", resetKnown: false });
  expect(stageBlock(stage(key), undefined, state, now)).toBeUndefined();
  await updateSwitchState(() => state);
  setSwitchStateFileForTests(join(dir, "switch.json"));
  expect(stageBlock(stage(), undefined, readSwitchState(), now)).toMatchObject({ agy: a });
  let measured = empty();
  await noteStageRun(stage(a), undefined, { engine: "agy", accounting: { auth: "apiKey", billing: "usage" }, accessBinding: key.bindingId,
    isError: false, text: "Antwort", rateLimit: { windows: [window(a, 100)] } }, auto, now, async mutate => {
    measured = mutate(measured); return { state: measured, persisted: true };
  });
  expect(measured.blocks).toEqual([]);
});

test("Ablage bewahrt zwei Bindungen je Fenster; fehlender Stand wird nicht 0", async () => {
  expect((await readUsage(now, { quietMissing: true })).agy).toEqual([]);
  await recordUsage("agy", [window(a, 97), window(b, 25)]);
  const stored = await readUsage(now);
  expect(stored.agy).toHaveLength(2);
  expect(stored.agy.map(w => w.agy?.bindingId).sort()).toEqual([a.bindingId, b.bindingId]);
  const invalid = { ...window(a), percent: undefined } as unknown as UsageWindow;
  expect((await recordUsage("agy", [invalid])).accepted).toEqual([]);
});

test("manuelle Wiederprüfung einer anderen Bindung löst keine Pause und beeinflusst keinen Freigabemerker", () => {
  const state = applyFailure(empty(), { stage: stage(), kind: "limit" }, now);
  const ready = { claude: { ready: true }, codex: { ready: true }, opencode: { ready: true }, api: { ready: true }, agy: { ready: true } };
  const checked = recheck(state, { agy: b, usage: usage(window(b, 1)), auto, ready, checkStartedAt: new Date(now + 1).toISOString() }, now + 2);
  expect(checked.blocks).toEqual(state.blocks);
  expect(checked.agyReleased?.[a.bindingId]).toBeUndefined();
  expect(applyMeasurement(checked, usage(window(a)), now + 2, auto, a).blocks).toHaveLength(2);
});

test("Anzeige nutzt dieselbe Bindungsregel; apiKey zeigt keine Abo-Prozente", () => {
  const preview = (agy: AgyUsageBinding): EnginePreview => ({ hasBackups: true, role: "none", answering: null, auto,
    configured: { engine: "claude", source: "code" }, standard: { engine: "claude", source: "code" }, available: [],
    stages: [{ id: "agy", engine: "agy", label: "agy", state: "free", agy, windows: usage(window(a, 97), window(b, 25)).agy }],
  });
  expect(motorStatusText(preview(a), "UTC", now)).toContain("97 %");
  expect(motorStatusText(preview(b), "UTC", now)).not.toContain("97 %");
  expect(motorStatusText(preview(key), "UTC", now)).not.toContain("97 %");
  expect(motorStatusText(preview(key), "UTC", now)).not.toContain("25 %");
});

test("mehrere agy-Modelle scheitern an not_ready, bevor tried überhaupt zählt", () => {
  const ready = { claude: { ready: false }, codex: { ready: true }, opencode: { ready: false }, api: { ready: false }, agy: { ready: false, message: "Konto-Zugang gesperrt" } };
  const result = pickStage([stage(), { ...stage(), model: "anderes-synthetisches-modell" }, { engine: "codex" }], s => s.model, empty(), ready, now, new Set());
  expect(result).toMatchObject({ kind: "stage", stage: { engine: "codex" }, skipped: [{ reason: "not_ready" }, { reason: "not_ready" }] });
});
