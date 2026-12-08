/** Synthetischer Schemaentwurf, ausdrücklich keine echte Konto-Probe. */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { parseAgyUsage } from "../src/lib/engines/agy-usage";
import { applyAgyGroups, pickStage, type SwitchReady } from "../src/lib/engine-switch";
import { readSwitchState, setSwitchStateFileForTests, updateSwitchState } from "../src/lib/engine-switch-state";
import { readUsage, recordUsage, setUsageFileForTests } from "../src/lib/engines/usage";

const fixture = () => JSON.parse(readFileSync(new URL("./fixtures/agy-usage-synthetic.json", import.meta.url), "utf8"));
const agy = { auth: "account", bindingId: "a".repeat(64) } as const;
let now: number, dir: string;
beforeEach(() => {
  now = Date.now() - 2000; dir = mkdtempSync(join(tmpdir(), "agy-usage-"));
  setUsageFileForTests(join(dir, "usage.json")); setSwitchStateFileForTests(join(dir, "switch.json"));
});
afterEach(() => { setUsageFileForTests(null); setSwitchStateFileForTests(null); rmSync(dir, { recursive: true, force: true }); });
const parse = (value: unknown, startedAt = now) => parseAgyUsage(JSON.stringify(value), agy, startedAt, now);

test("Entwurf: leere, defekte und unbekannte Ausgabe bleiben verschieden, Statuszeilen sind keine Quote", () => {
  expect(parseAgyUsage(" \n", agy, now)).toEqual({ status: "empty" });
  expect(parseAgyUsage("{kaputt", agy, now)).toEqual({ status: "malformed" });
  for (const value of [null, {}, { remaining_fraction: 0 }, { costUsd: 99, inputTokens: 50 },
    { ...fixture(), schema: "anders" }, { ...fixture(), unknown: true }]) expect(parse(value).status).toBe("unknown-schema");
  expect(parse({ schema: "tybo-agy-usage-draft-v1", groups: [] }).status).toBe("empty");
});

test("Restanteil wird verbraucht, Fenster und Herkunft bleiben vollständig; alte Messung überschreibt nichts", async () => {
  const result = parse(fixture());
  expect(result.status).toBe("parsed"); if (result.status !== "parsed") throw new Error("Fixture ungültig");
  expect(result.windows).toHaveLength(5);
  expect(result.windows[0]).toMatchObject({ id: "scoped:neon:300", percent: 96, models: ["gemini-4-neon"],
    source: "report", measuredAt: new Date(now).toISOString(), agy, resetsAt: "2099-01-01T05:00:00.000Z" });
  await recordUsage("agy", result.windows);
  const old = parse(fixture(), now - 1000);
  if (old.status !== "parsed") throw new Error("Fixture ungültig");
  const saved = await recordUsage("agy", old.windows);
  expect(saved.accepted).toEqual([]); expect(saved.rejected.map(r => r.reason)).toEqual(Array(5).fill("older"));
  expect((await readUsage(now)).agy.every(w => w.measuredAt === new Date(now).toISOString())).toBe(true);
});

test("fehlender/defekter Reset, absoluter Rest und unbekannte Werte werden ohne erfundene Zahlen geführt", () => {
  const source = fixture();
  source.groups = [{ name: "Test", enabled: true, models: ["neon"], windows: [
    { minutes: 1, remaining_fraction: 0 },
    { minutes: 2, remaining_fraction: 1, resets_at: "in 3d 3h" },
    { minutes: 3, remaining: 120 },
    { minutes: 4, remaining_fraction: "0" },
    { minutes: 5, remaining_fraction: null },
    { minutes: 6 },
    { minutes: 7, remaining_fraction: -1 },
    { minutes: 8, remaining_fraction: 1.01 },
    { minutes: 9, remaining_fraction: 0.5, resets_at: "2026-01-01T12:00:00+01:00" },
    { minutes: 10, remaining_fraction: 0.5, resets_at: "2026-02-30T00:00:00Z" },
    { minutes: 11, remaining_fraction: 0.5, resets_at: "2020-01-01T00:00:00Z" },
  ] }]; delete source.total;
  const result = parse(source); if (result.status !== "parsed") throw new Error("Fixture ungültig");
  expect(result.readings.map(r => r.state)).toEqual(["known", "known", "absolute-remaining", ...Array(5).fill("unknown-value"), "known", "known", "known"]);
  expect(result.readings[0]).toMatchObject({ percent: 100, reset: "missing" });
  expect(result.readings[1]).toMatchObject({ percent: 0, reset: "invalid" });
  expect(result.readings[2]).toMatchObject({ remaining: 120 });
  expect(result.readings[2].percent).toBeUndefined();
  expect(result.readings[8].reset).toBe("invalid"); expect(result.readings[9].reset).toBe("invalid");
  expect(result.readings[10].reset).toBe("expired");
  expect(result.windows.slice(0, 4).every(w => w.resetsAt === undefined)).toBe(true);
});

test("deaktivierte Gruppe bleibt ohne Prozent unbereit, auch nach Neustart, fehlenden Daten und manueller Prüfung", async () => {
  const source = fixture(); source.groups[0].enabled = false;
  const result = parse(source); if (result.status !== "parsed") throw new Error("Fixture ungültig");
  expect(result.readings[0]).toMatchObject({ state: "disabled" });
  expect(result.readings[0].percent).toBeUndefined();
  expect(result.windows.some(w => w.id.startsWith("scoped:neon:"))).toBe(false);
  await updateSwitchState(state => applyAgyGroups(state, result.groups, now));
  setSwitchStateFileForTests(join(dir, "switch.json"));
  const ready = Object.fromEntries(["claude", "codex", "agy", "api", "opencode"].map(engine => [engine, { ready: true }])) as SwitchReady;
  const order = [{ engine: "agy", model: "gemini-4-neon", agy }, { engine: "codex" }] as const;
  expect(pickStage(order, s => s.model, readSwitchState(), ready, now)).toMatchObject({ kind: "stage", stage: { engine: "codex" },
    skipped: [{ reason: "not_ready", message: "agy: Die gemessene Modellgruppe ist deaktiviert." }] });
  const unavailable = readSwitchState();
  const earlier = parse(fixture(), now - 1); if (earlier.status !== "parsed") throw new Error("Fixture ungültig");
  expect(applyAgyGroups(unavailable, earlier.groups, now)).toEqual(unavailable);
  expect(applyAgyGroups(unavailable, [], now)).toEqual(unavailable);
  expect(pickStage([{ ...order[0], agy: { ...agy, bindingId: "b".repeat(64) } }], s => s.model, unavailable, ready, now).kind).toBe("stage");
  now++;
  const enabled = parse(fixture()); if (enabled.status !== "parsed") throw new Error("Fixture ungültig");
  expect(pickStage(order, s => s.model, applyAgyGroups(unavailable, enabled.groups, now), ready, now)).toMatchObject({ stage: { engine: "agy" } });
});

test("kollidierende Gruppen, doppelte Fenster und fehlende Zuordnung werden nicht geraten", () => {
  const source = fixture(); source.groups[1].name = "NEON";
  expect(parse(source)).toEqual({ status: "unknown-schema", reason: "group-collision" });
  source.groups.pop(); source.groups[0].windows.push(source.groups[0].windows[0]);
  expect(parse(source)).toEqual({ status: "unknown-schema", reason: "duplicate-window" });
  source.groups[0].windows.pop(); delete source.groups[0].models;
  const result = parse(source); if (result.status !== "parsed") throw new Error("Fixture ungültig");
  expect(result.windows[0].models).toEqual([]);
});
