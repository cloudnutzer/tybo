import { expect, test } from "bun:test";
import { installAgyUsageMeasurement } from "../src/app/bot-start";
import { engineMeasurements } from "../src/lib/engine-check-now";
import { createAgyUsageService } from "../src/lib/engines/agy-usage-service";
import { scheduleAgyUsageAfterTurn, scheduleAgyUsageActivation } from "../src/lib/engines/agy-usage-hooks";
import { syncEngineAuto } from "../src/lib/engine-auto-sync";

test("Import ist passiv; Bot-Installation verbindet Quelle/Auslöser und entfernt nur die eigene Registrierung", async () => {
  const initial = engineMeasurements.agy.length;
  let measured = 0, turns = 0, activations = 0;
  const s = { ...createAgyUsageService(), measure: async () => { measured++; return { status: "not-measurable", reason: "unavailable" } as const; },
    afterTurn: () => { turns++; }, activate: () => { activations++; } };
  const result = { engine: "agy", accounting: { auth: "account", billing: "subscription" }, accessBinding: "a".repeat(64) } as const;
  scheduleAgyUsageAfterTurn(result); scheduleAgyUsageActivation(); expect(turns + activations).toBe(0);
  const remove = installAgyUsageMeasurement(s);
  try {
    expect(engineMeasurements.agy).toHaveLength(initial + 1);
    expect(engineMeasurements.agy.at(-1)?.timeoutMs).toBe(10_000);
    await engineMeasurements.agy.at(-1)!.measure(new AbortController().signal); expect(measured).toBe(1);
    scheduleAgyUsageAfterTurn(result); expect(turns).toBe(1);
    await syncEngineAuto({ readSettings: () => ({}), readState: () => ({ version: 1, blocks: [], counters: [], auto: { enabled: false, threshold: 95, returnBelow: 80 } }) });
    expect(activations).toBe(1);
  } finally { remove(); }
  scheduleAgyUsageAfterTurn(result); scheduleAgyUsageActivation();
  expect(turns).toBe(1); expect(activations).toBe(1); expect(engineMeasurements.agy).toHaveLength(initial);
});
