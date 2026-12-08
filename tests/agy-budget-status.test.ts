/** Der Budgetstatus verwendet die Kostenablage, nicht die separate Laufanzeige. */
import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getSettingsPath, setSettingsPath } from "../src/lib/settings";
import { creditReport } from "../src/lib/spend/credit";
import { closeAtLeast, closeDailyHold, holdAgyDailyBudget, holdDailyBudget } from "../src/lib/spend/ledger";
import { storeEngineRun } from "../src/lib/spend/engine-runs";

const keys = ["AGY_AUTH", "GEMINI_API_KEY", "BUDGET_DB_PATH", "DAILY_API_BUDGET", "GO_PROJECT_ROOT"];
const limits = { globalUsd: 10, dailyUsd: 5, runUsd: 0.5 };
let saved: Record<string, string | undefined>, dir: string, settingsPath: string;
beforeEach(() => {
  saved = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  settingsPath = getSettingsPath();
  dir = mkdtempSync(join(tmpdir(), "agy-budget-status-"));
  setSettingsPath(join(dir, "settings.json"));
  Object.assign(process.env, { AGY_AUTH: "apiKey", GEMINI_API_KEY: "synthetischer-schluessel",
    BUDGET_DB_PATH: join(dir, "budget.sqlite"), DAILY_API_BUDGET: "10", GO_PROJECT_ROOT: dir });
  setSystemTime(new Date("2026-06-01T23:59:59Z"));
});
afterEach(() => {
  setSystemTime();
  setSettingsPath(settingsPath);
  for (const key of keys) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
  rmSync(dir, { recursive: true, force: true });
});

test("Schlüsselstatus zeigt gemeinsamen und agy-Rest einschließlich Reservierungen", () => {
  holdDailyBudget("openrouter", 2);
  closeDailyHold(holdAgyDailyBudget(limits), 0.2);
  holdAgyDailyBudget(limits);
  storeEngineRun({ engine: "agy", origin: "chat", accounting: { auth: "apiKey", billing: "usage" }, costUsd: 99 });
  const report = creditReport();
  expect(report).toContain("Gemeinsam noch 7,30 $ von 10 $ pro Tag.");
  expect(report).toContain("agy noch 4,30 $ von 5 $ pro Tag.");
  expect(report).toContain("Je Lauf bis 0,50 $, ohne Nachreservierung.");
  expect(report).toContain("Offene Reservierungen sind bereits abgezogen.");
  expect(report).toContain("00:00 UTC (in Deutschland 1 Uhr im Winter, 2 Uhr im Sommer)");
  expect(report).toContain("Laufende Modellarbeit kann die Lauf- und Tagesgrenzen überschreiten.");
  expect(report).toContain("Gestoppt wird nach abgeschlossenen Schritten.");
  expect(report).not.toContain("synthetischer-schluessel");
});

test("Status nutzt eingestellte Grenzen und zeigt bei Überschreitung keinen negativen Rest", () => {
  writeFileSync(getSettingsPath(), JSON.stringify({ engine: { agy: { budget: { dailyUsd: 0.5, runUsd: 0.25 } } } }));
  closeAtLeast(holdAgyDailyBudget(limits), 11);
  expect(creditReport()).toContain("Gemeinsam noch 0,00 $ von 10 $ pro Tag.");
  expect(creditReport()).toContain("agy noch 0,00 $ von 0,50 $ pro Tag.");
  expect(creditReport()).toContain("Je Lauf bis 0,25 $");
});

test("UTC-Mitternacht setzt nur den angezeigten Tagesrahmen zurück, alter Abschluss bleibt am Starttag", () => {
  const key = holdAgyDailyBudget(limits);
  expect(creditReport()).toContain("agy noch 4,50 $ von 5 $");
  setSystemTime(new Date("2026-06-02T00:00:00Z"));
  closeAtLeast(key, 0.9);
  expect(creditReport()).toContain("agy noch 5,00 $ von 5 $");
  expect(creditReport()).toContain("Gemeinsam noch 10,00 $ von 10 $");
});

test.each(["Ablage", "global", "agy"])("unlesbarer Status (%s) zeigt unbekannt statt freies oder null Budget", kind => {
  if (kind === "Ablage") process.env.BUDGET_DB_PATH = dir;
  if (kind === "global") process.env.DAILY_API_BUDGET = "defekt";
  if (kind === "agy") writeFileSync(getSettingsPath(), '{"engine":{"agy":{"budget":{"dailyUsd":0}}}}');
  const report = creditReport();
  expect(report).toContain("Restbudget nicht prüfbar. Neue agy-Schlüsselläufe bleiben gesperrt.");
  expect(report).not.toMatch(/Gemeinsam noch|agy noch/);
  expect(report).toContain("00:00 UTC");
});

test("account blendet Schlüsselbudget aus, auch bei ungültigen Dollarwerten", () => {
  process.env.AGY_AUTH = "account";
  process.env.DAILY_API_BUDGET = "defekt";
  writeFileSync(getSettingsPath(), "defekt");
  expect(creditReport()).not.toMatch(/Schlüsselbudget|Restbudget nicht prüfbar/);
});

test("ausdrücklicher Schlüsselmodus ohne Schlüssel zeigt das Budget, ohne Startbereitschaft zu behaupten", () => {
  delete process.env.GEMINI_API_KEY;
  expect(creditReport()).toContain("Schlüsselbudget (agy)");
  expect(creditReport()).toContain("Gemeinsam noch 10,00 $");
});
