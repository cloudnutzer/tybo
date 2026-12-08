/** Guthaben und Abo haben absichtlich getrennte synthetische Verträge. */
import { expect, test } from "bun:test";
import { parseAgyCredits, parseAgyUsage } from "../src/lib/engines/agy-usage";
import { applyMeasurement, pickStage, type SwitchReady } from "../src/lib/engine-switch";

test("leere/defekte Credits bleiben unbekannt; Null, String und fehlender Betrag werden nie 0", () => {
  expect(parseAgyCredits("")).toEqual({ status: "unknown", reason: "empty" });
  expect(parseAgyCredits("{" )).toEqual({ status: "unknown", reason: "malformed" });
  expect(parseAgyCredits("{}")).toEqual({ status: "unknown", reason: "unknown-schema" });
  for (const remaining of [null, undefined, "0", -1]) {
    expect(parseAgyCredits(JSON.stringify({ schema: "tybo-agy-credits-draft-v1", remaining })))
      .toEqual({ status: "unknown", reason: "unknown-value" });
  }
  expect(parseAgyCredits('{"schema":"tybo-agy-credits-draft-v1","remaining":0}')).toEqual({ status: "known", remaining: 0 });
});

test("0 Credits mit freiem Abo sperrt nicht; Credits werden niemals UsageWindow", () => {
  const now = Date.now(), agy = { auth: "account", bindingId: "a".repeat(64) } as const;
  const credits = '{"schema":"tybo-agy-credits-draft-v1","remaining":0}';
  expect(parseAgyUsage(credits, agy, now).status).toBe("unknown-schema");
  const quota = JSON.stringify({ schema: "tybo-agy-usage-draft-v1", groups: [{ name: "Neon", enabled: true,
    models: ["gemini-4-neon"], windows: [{ minutes: 300, remaining_fraction: 1, resets_at: "2099-01-01T00:00:00Z" }] }] });
  expect(parseAgyCredits(quota)).toEqual({ status: "unknown", reason: "unknown-schema" });
  const parsed = parseAgyUsage(quota, agy, now);
  if (parsed.status !== "parsed") throw new Error("Fixture ungültig");
  const state = applyMeasurement({ version: 1, blocks: [], counters: [] }, {
    claude: [], codex: [], opencode: [], api: [], agy: parsed.windows.map(w => ({ ...w, state: "known" })),
  }, now, { enabled: true, threshold: 95, returnBelow: 80 }, agy);
  const ready = Object.fromEntries(["agy", "claude", "codex", "opencode", "api"].map(engine => [engine, { ready: true }])) as SwitchReady;
  expect(state.blocks).toEqual([]);
  expect(pickStage([{ engine: "agy", model: "gemini-4-neon", agy }], s => s.model, state, ready, now)).toMatchObject({ kind: "stage", stage: { engine: "agy" } });
});
