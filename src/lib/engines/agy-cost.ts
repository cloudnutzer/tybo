/** Listenpreis-Schätzung, keine Rechnung des Anbieters (M15-07, Entscheidung 0032). */
import type { EngineAccounting, EngineUsage } from "./types";

export const AGY_PRICES = Object.freeze({
  "gemini-4-neon": Object.freeze({ asOf: "2026-11-28", input: 3, cachedInput: 0.15, output: 15 }),
});

/** Nur vollständige, neue Schritte des exakten Modells im Schlüsselmodus. */
export function estimateAgyCost(model: string | undefined, accounting: EngineAccounting, usage: EngineUsage | undefined, complete: boolean): number | undefined {
  if (!complete || accounting.auth !== "apiKey" || model !== "gemini-4-neon" || !usage) return undefined;
  const { inputTokens: input, cachedInputTokens: cached, outputTokens: output } = usage;
  if ([input, cached, output].some(value => !Number.isSafeInteger(value) || value! < 0) || cached! > input!) return undefined;
  return estimateAgyKnownCost(model, accounting, usage);
}

/** Untergrenze aus bekannten DONE-Schritten, auch ohne result und bei fehlenden Tokenfeldern. */
export function estimateAgyKnownCost(model: string | undefined, accounting: EngineAccounting, usage: EngineUsage | undefined): number | undefined {
  if (accounting.auth !== "apiKey" || model !== "gemini-4-neon" || !usage) return undefined;
  const cached = usage.cachedInputTokens ?? 0;
  // Der Stream zählt Cache bereits in inputTokens mit; ohne frische Eingabe ist nur der Cache bekannt.
  const input = usage.inputTokens ?? cached;
  const output = usage.outputTokens ?? 0;
  if ([input, cached, output].some(value => !Number.isSafeInteger(value) || value < 0) || cached > input) return undefined;
  const price = AGY_PRICES[model];
  return ((input - cached) * price.input + cached * price.cachedInput + output * price.output) / 1_000_000;
}
