import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyFailure, applyMeasurement, limitEvidence, stageBlock, type SwitchState, type SwitchUsage, windowCounts } from "../src/lib/engine-switch";
import { switchWindowLabel } from "../src/lib/engine-switch-text";
import { readSwitchState, setSwitchStateFileForTests, updateSwitchState } from "../src/lib/engine-switch-state";
import { isUsageWindowId, readUsage, recordUsage, scopedUsageWindowId, setUsageFileForTests, type UsageWindow, type UsageWindowId } from "../src/lib/engines/usage";
import { validateExternalUsage } from "../src/lib/engines/usage-input";
import { runUsageCli } from "../src/lib/engines/usage-cli";
import { engineStageViews } from "../src/lib/engine-stage-view";
import { motorStatusText } from "../src/lib/motor-text";
import type { EnginePreview } from "../src/lib/engine-choice";

const agy = { auth: "account", bindingId: "a".repeat(64) } as const;
const auto = { enabled: true, threshold: 95, returnBelow: 80 };
const empty = (): SwitchState => ({ version: 1, blocks: [], counters: [] });
let dir: string, now: number;
const iso = (time: number) => new Date(time).toISOString();
const w = (id: UsageWindowId, models: string[] = [], percent = 96, at = now): UsageWindow => ({
  id, models, percent, measuredAt: iso(at), resetsAt: iso(now + 3600000), source: "report", agy,
});
const usage = (...windows: UsageWindow[]): SwitchUsage => ({ claude: [], codex: [], opencode: [], api: [], agy: windows.map(window => ({ ...window, state: "known" })) });
beforeEach(() => {
  now = Date.now() - 2000;
  dir = mkdtempSync(join(tmpdir(), "agy-windows-"));
  setUsageFileForTests(join(dir, "usage.json")); setSwitchStateFileForTests(join(dir, "switch.json"));
});
afterEach(() => { setUsageFileForTests(null); setSwitchStateFileForTests(null); rmSync(dir, { recursive: true, force: true }); });

test("Motoranzeige zeigt nur die belegte Modellgruppe und meldet deaktiviert als unbereit", () => {
  const measured = usage(w("scoped:alpha:300", ["gemini-4-neon"], 32), w("scoped:beta:300", ["anderes-modell"], 97));
  const preview: EnginePreview = { hasBackups: true, role: "none", answering: null, auto,
    configured: { engine: "claude", source: "code" }, standard: { engine: "claude", source: "code" }, available: [],
    stages: [{ id: "agy", engine: "agy", model: "gemini-4-neon", label: "agy", state: "free", agy, windows: measured.agy }] };
  const text = motorStatusText(preview, "UTC", now);
  expect(text).toContain("32 %"); expect(text).not.toContain("97 %"); expect(text).not.toContain("NaN");
  const state = { ...empty(), agyGroups: [{ group: "alpha", disabled: true, agy, models: ["gemini-4-neon"], measuredAt: iso(now) }] };
  const ready = { claude: { ready: true }, codex: { ready: true }, agy: { ready: true }, api: { ready: true }, opencode: { ready: true } };
  expect(engineStageViews([{ engine: "agy", agy, model: "gemini-4-neon" }, { engine: "codex" }], s => s.model, state, ready, now).stages)
    .toMatchObject([{ state: "not_ready", message: "agy: Die gemessene Modellgruppe ist deaktiviert." }, { state: "answering" }]);
});

test("zwei Gruppen behalten beide Dauern und sperren ausschließlich explizit zugeordnete Modelle", async () => {
  const windows = [w("scoped:alpha:300", ["gemini-4-neon"]), w("scoped:alpha:10080", ["gemini-4-neon"]),
    w("scoped:beta:300", ["anderes-modell"]), w("scoped:beta:10080", ["anderes-modell"])];
  expect((await recordUsage("agy", windows)).accepted).toHaveLength(4);
  const measured = await readUsage(now);
  await updateSwitchState(state => applyMeasurement(state, measured, now, auto, agy));
  const state = readSwitchState();
  expect(state.blocks).toHaveLength(4);
  expect(stageBlock({ engine: "agy", agy }, "gemini-4-neon", state, now)?.window).toStartWith("scoped:alpha:");
  expect(stageBlock({ engine: "agy", agy }, "anderes-modell", state, now)?.window).toStartWith("scoped:beta:");
  expect(stageBlock({ engine: "agy", agy }, "opus", state, now)).toBeUndefined();
  expect(stageBlock({ engine: "agy", agy }, undefined, state, now)).toBeUndefined();
  expect(windowCounts({ engine: "agy", agy }, "gemini-4-neon", "scoped:alpha:300", agy)).toBe(false);
  const total = applyMeasurement(state, usage(w("weekly_all")), now, auto, agy);
  expect(stageBlock({ engine: "agy", agy }, "opus", total, now)?.window).toBe("weekly_all");
  expect(stageBlock({ engine: "agy", agy: { ...agy, bindingId: "b".repeat(64) } }, "gemini-4-neon", total, now)).toBeUndefined();
  expect(stageBlock({ engine: "agy", agy: { ...agy, auth: "apiKey" } }, "gemini-4-neon", total, now)).toBeUndefined();
});

test("95/80-Regel, Reset, neue Modellzuordnung und echter Limitbeleg pro Gruppe", () => {
  const stage = { engine: "agy", agy, model: "neon" } as const;
  let state = applyMeasurement(empty(), usage(w("scoped:a:300", ["neon"], 95)), now, auto, agy);
  expect(stageBlock(stage, undefined, state, now)).toBeDefined();
  state = applyMeasurement(state, usage(w("scoped:a:300", ["neon"], 80, now + 1)), now + 1, auto, agy);
  expect(stageBlock(stage, undefined, state, now + 1)).toBeDefined();
  state = applyMeasurement(state, usage(w("scoped:a:300", ["neon"], 79, now + 2)), now + 2, auto, agy);
  expect(state.blocks).toHaveLength(0);
  state = applyMeasurement(empty(), usage(w("scoped:a:300", ["neon"])), now, auto, agy);
  state = applyMeasurement(state, usage(w("scoped:a:300", ["other"], 90, now + 1)), now + 1, auto, agy);
  expect(stageBlock(stage, undefined, state, now + 1)).toBeUndefined();
  expect(stageBlock({ ...stage, model: "other" }, undefined, state, now + 1)).toBeDefined();
  expect(stageBlock({ ...stage, model: "other" }, undefined, state, now + 3600000)).toBeUndefined();
  const evidence = limitEvidence({ stage, usage: usage(w("scoped:a:300", ["neon"], 100)), now });
  expect(evidence?.models).toEqual(["neon"]);
  expect(stageBlock(stage, undefined, applyFailure(empty(), { stage, kind: "limit", evidence }, now), now)?.window).toBe("scoped:a:300");
});

test("Fensterkennung und Anzeige teilen strenge Grenzen; normalisierte Gruppen kollidieren nicht still", async () => {
  for (const id of ["scoped:a:1", "scoped:group-a.1_b:300", "scoped:a:525600"]) expect(isUsageWindowId(id)).toBe(true);
  for (const id of ["scoped:A:300", "scoped:a:0", "scoped:a:01", "scoped:a:1.5", "scoped:a:525601", "scoped:a:b:300", "scoped::300", "scoped: a:300"]) {
    expect(isUsageWindowId(id)).toBe(false);
    expect((await recordUsage("agy", [w(id as UsageWindowId)])).rejected[0].reason).toBe("invalid");
  }
  expect(scopedUsageWindowId("  Group-A ", 300)).toBe("scoped:group-a:300");
  expect(scopedUsageWindowId("a:b", 300)).toBeUndefined();
  expect(switchWindowLabel("scoped:alpha:300")).toBe("Fenster, 5 Stunden, Gruppe alpha");
  expect(switchWindowLabel("scoped:alpha:10080")).toBe("Fenster, 7 Tage, Gruppe alpha");
  expect(switchWindowLabel("scoped:a:0" as UsageWindowId)).toBe("Unbekanntes Fenster");
  const external = (id: string) => ({ id, percent: 95, measuredAt: iso(now), models: ["neon"] });
  expect(() => validateExternalUsage({ engine: "agy", windows: [external("scoped:A:300"), external("scoped:a:10080")] }, now)).toThrow("kollidieren");
});

test("limits bindet agy selbst, lehnt apiKey/fremde Bindung ab und liefert Quelle extern", async () => {
  const input = { engine: "agy", windows: [{ id: "scoped:Alpha:300", percent: 96, measuredAt: iso(now), models: ["neon"] }] };
  const run = (value: unknown, binding: typeof agy | undefined | { auth: "apiKey"; bindingId: string } = agy) => runUsageCli(["set", "--stdin"], {
    stdin: async () => JSON.stringify(value), now: () => now, agyBinding: () => binding, auto: () => auto, out: () => {}, err: () => {},
  });
  expect(await run(input, { ...agy, auth: "apiKey" })).toBe(1);
  expect(await runUsageCli(["set", "--stdin"], { stdin: async () => JSON.stringify(input), agyBinding: () => undefined, err: () => {} })).toBe(1);
  expect(await run({ ...input, windows: [{ ...input.windows[0], agy }] })).toBe(1);
  expect(await run(input)).toBe(0);
  expect((await readUsage(now)).agy[0]).toMatchObject({ id: "scoped:alpha:300", agy, source: "extern", models: ["neon"] });
  expect(stageBlock({ engine: "agy", agy }, "neon", readSwitchState(), now)).toBeDefined();
  const out: string[] = [];
  await runUsageCli(["show"], { now: () => now, out: line => { out.push(line); } });
  expect(JSON.parse(out[0]).agy[0].id).toBe("scoped:alpha:300");
});
