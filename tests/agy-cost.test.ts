import { afterEach, expect, test } from "bun:test";
import { AGY_PRICES, estimateAgyCost, estimateAgyKnownCost } from "../src/lib/engines/agy-cost";
import { createAgyEngine } from "../src/lib/engines/agy";
import { ag, enableAgyRun, installAgyFake, type AgyFake } from "./agy-fixture";

let fake: AgyFake | undefined;
afterEach(() => { fake?.restore(); fake = undefined; });
const accounting = { auth: "apiKey", billing: "usage" } as const;
test("laufende Untergrenze zählt bekannte Felder, Cache einmal und Denken nicht nochmals", () => {
  expect(estimateAgyKnownCost("gemini-4-neon", accounting, { outputTokens: 40_000 })).toBe(0.6);
  expect(estimateAgyKnownCost("gemini-4-neon", accounting, { cachedInputTokens: 100_000 })).toBe(0.015);
  expect(estimateAgyKnownCost("gemini-4-neon", accounting, { inputTokens: 100_000, cachedInputTokens: 50_000, outputTokens: 10_000, reasoningOutputTokens: 8_000 })).toBe(0.3075);
  expect(estimateAgyKnownCost("gemini-4-neon", { auth: "account", billing: "subscription" }, { outputTokens: 40_000 })).toBeUndefined();
  expect(estimateAgyKnownCost("unbekannt", accounting, { outputTokens: 40_000 })).toBeUndefined();
});
test("P08: 4.568 frisch plus 15.205 Cache, Denken bereits in 148 Ausgabe enthalten", () => {
  const usage = { inputTokens: 19773, cachedInputTokens: 15205, outputTokens: 148, reasoningOutputTokens: 131 };
  expect(usage.inputTokens - usage.cachedInputTokens).toBe(4568);
  expect(estimateAgyCost("gemini-4-neon", accounting, usage, true)).toBeCloseTo(0.01820475, 10);
  expect(AGY_PRICES["gemini-4-neon"].asOf).toBe("2026-11-28");
  for (const model of [undefined, "neon", "gemini-4-neon-high", "gemini-4-carbon"]) {
    expect(estimateAgyCost(model, accounting, usage, true)).toBeUndefined();
  }
  expect(estimateAgyCost("gemini-4-neon", accounting, usage, false)).toBeUndefined();
  expect(estimateAgyCost("gemini-4-neon", accounting, { inputTokens: 10, outputTokens: 1 }, true)).toBeUndefined();
});

for (const auth of ["apiKey", "account"] as const) {
  for (const complete of [true, false]) test(`P15 am Ergebnis: ${auth}, vollständig=${complete}`, async () => {
    fake = installAgyFake();
    enableAgyRun(fake, auth === "account" ? { auth, billing: "subscription" } : accounting);
    const step = ag.step("Antwort", "agy-session", 1, "DONE", { input_tokens: 17331, cache_read_tokens: 0, output_tokens: 300, thinking_tokens: 200 });
    fake.next({ events: [ag.init("agy-session"), step, step, ...(complete ? [ag.result("Antwort")] : [])] });
    const result = await createAgyEngine().run({ prompt: "Test", model: "gemini-4-neon", cwd: "/fake/project", streaming: true, timeoutMs: 60000 });
    expect(result.usage).toEqual({ inputTokens: 17331, cachedInputTokens: 0, outputTokens: 300, reasoningOutputTokens: 200 });
    expect(result.accounting).toEqual(auth === "account" ? { auth, billing: "subscription" } : accounting);
    if (auth === "apiKey" && complete) expect(result.costUsd).toBeCloseTo(0.056493, 9);
    else expect(result.costUsd).toBeUndefined();
  });
}

test("SUCCESS mit unfertigem Modellschritt ist keine vollständige Kostenschätzung", async () => {
  fake = installAgyFake(); enableAgyRun(fake);
  fake.next({ events: [ag.init("agy-session"), ag.step("A", "agy-session", 1, "DONE", { input_tokens: 4, output_tokens: 2, cache_read_tokens: 0 }),
    ag.step("B", "agy-session", 2, "ACTIVE"), ag.result("AB")] });
  const result = await createAgyEngine().run({ prompt: "Test", model: "gemini-4-neon", cwd: "/fake/project", streaming: true, timeoutMs: 60000 });
  expect(result.isError).toBe(false); expect(result.usage).toMatchObject({ inputTokens: 4, outputTokens: 2 });
  expect(result.costUsd).toBeUndefined();
});
