import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BudgetExhaustedError, closeAtLeast, closeDailyHold, dailyRemainingUsd, holdAgyDailyBudget, holdDailyBudget } from "../src/lib/spend/ledger";

let dir: string, file: string;
let saved: Record<string, string | undefined>;
const keys = ["BUDGET_DB_PATH", "DAILY_API_BUDGET"];
const limits = { globalUsd: 8, dailyUsd: 5, runUsd: 0.5 };
beforeEach(() => {
  saved = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  dir = mkdtempSync(join(tmpdir(), "agy-ledger-")); file = join(dir, "budget.sqlite");
  process.env.BUDGET_DB_PATH = file; process.env.DAILY_API_BUDGET = "8";
});
afterEach(() => {
  setSystemTime();
  for (const key of keys) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
  rmSync(dir, { recursive: true, force: true });
});
const rows = () => {
  const db = new Database(file);
  try { return db.query("SELECT * FROM costs").all() as { id: string; day: string; provider: string; reserved: number; spent: number }[]; }
  finally { db.close(); }
};

test("gemeinsame Grenze zählt andere Anbieter und agy, abgelehnter Start hinterlässt keine Zeile", () => {
  holdDailyBudget("openrouter", 7.5);
  holdAgyDailyBudget(limits);
  expect(dailyRemainingUsd()).toBe(0);
  expect(() => holdAgyDailyBudget(limits)).toThrow(BudgetExhaustedError);
  expect(rows()).toHaveLength(2);
  expect(() => holdDailyBudget("openrouter", 0.01)).toThrow("Daily API budget reached");
});

test("agy-Grenze zählt nur agy; global freies Budget umgeht sie nicht", () => {
  holdDailyBudget("openrouter", 2);
  for (let i = 0; i < 10; i++) holdAgyDailyBudget(limits);
  expect(() => holdAgyDailyBudget(limits)).toThrow("Daily agy budget reached");
  expect(dailyRemainingUsd()).toBe(1);
  expect(rows().filter(row => row.provider === "agy")).toHaveLength(10);
});

test("ungültige Grenzen und Reservierungen geben keinen Start frei", () => {
  for (const value of [0, -1, NaN, Infinity]) {
    expect(() => holdAgyDailyBudget({ ...limits, runUsd: value })).toThrow();
    expect(() => holdAgyDailyBudget({ ...limits, dailyUsd: value })).toThrow();
  }
  expect(() => holdAgyDailyBudget({ ...limits, globalUsd: 0 })).toThrow(BudgetExhaustedError);
});

test.each(["global", "agy"])("echte parallele Prozesse respektieren die knappere %s-Grenze", async scope => {
  holdDailyBudget("openrouter", 0.5);
  const budget = { globalUsd: scope === "global" ? 1.5 : 8, dailyUsd: scope === "agy" ? 1 : 5, runUsd: 0.25 };
  const module = join(import.meta.dir, "..", "src/lib/spend/ledger.ts");
  const script = `
    const { holdAgyDailyBudget, BudgetExhaustedError } = await import(${JSON.stringify(module)});
    let won = 0;
    for (let i = 0; i < 10; i++) {
      try { holdAgyDailyBudget(${JSON.stringify(budget)}); won++; }
      catch (error) { if (!(error instanceof BudgetExhaustedError)) throw error; }
    }
    console.log(won);`;
  const children = Array.from({ length: 5 }, () => Bun.spawn([process.execPath, "--no-env-file", "-e", script], {
    env: { ...process.env, BUDGET_DB_PATH: file }, stdout: "pipe", stderr: "pipe",
  }));
  const counts = await Promise.all(children.map(async child => {
    const [out, err, exit] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    expect(err).toBe(""); expect(exit).toBe(0); return Number(out.trim());
  }));
  expect(counts.reduce((sum, n) => sum + n, 0)).toBe(4);
  expect(rows().filter(row => row.provider === "agy").reduce((sum, row) => sum + row.reserved + row.spent, 0)).toBe(1);
  expect(dailyRemainingUsd()).toBe(6.5);
});

test.each([undefined, 0, 0.1, -1, NaN, Infinity])("unbekannter Rest behält die Reserve auch bei bekanntem Teil %s", known => {
  const key = holdAgyDailyBudget(limits);
  closeAtLeast(key, known);
  expect(rows()[0]).toMatchObject({ id: key, reserved: 0, spent: 0.5 });
  closeAtLeast(key, 4);
  closeDailyHold(key, 0);
  expect(rows()[0]).toMatchObject({ id: key, reserved: 0, spent: 0.5 });
});

test("höherer Istverbrauch bleibt nach erneutem Abschluss unverändert", () => {
  const key = holdAgyDailyBudget(limits);
  closeAtLeast(key, 0.9);
  closeAtLeast(key, 0.1);
  closeDailyHold(key, 0);
  expect(rows()[0]).toMatchObject({ id: key, reserved: 0, spent: 0.9 });
  expect(dailyRemainingUsd()).toBeCloseTo(7.1);
});

test("gleichzeitige Abschlüsse mehrerer Prozesse belasten nur einmal", async () => {
  const key = holdAgyDailyBudget(limits);
  const module = join(import.meta.dir, "..", "src/lib/spend/ledger.ts");
  const script = `const { closeAtLeast } = await import(${JSON.stringify(module)}); closeAtLeast(${JSON.stringify(key)}, 0.9);`;
  const children = Array.from({ length: 5 }, () => Bun.spawn([process.execPath, "--no-env-file", "-e", script], {
    env: { ...process.env, BUDGET_DB_PATH: file }, stdout: "pipe", stderr: "pipe",
  }));
  for (const result of await Promise.all(children.map(async child => Promise.all([
    new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
  ])))) expect(result).toEqual(["", "", 0]);
  expect(rows()).toHaveLength(1);
  expect(rows()[0]).toMatchObject({ id: key, reserved: 0, spent: 0.9 });
});

test.each(["vor", "nach"])("Prozessabsturz %s Buchung hinterlässt weder kostenlose Lücke noch Doppelbelastung", async phase => {
  const module = join(import.meta.dir, "..", "src/lib/spend/ledger.ts");
  const script = `
    const { holdAgyDailyBudget, closeAtLeast } = await import(${JSON.stringify(module)});
    const key = holdAgyDailyBudget(${JSON.stringify(limits)});
    ${phase === "nach" ? "closeAtLeast(key, 0.75);" : ""}
    console.log(key);
    await Bun.stdin.text();`;
  const child = Bun.spawn([process.execPath, "--no-env-file", "-e", script], {
    env: { ...process.env, BUDGET_DB_PATH: file }, stdin: "pipe", stdout: "pipe", stderr: "pipe",
  });
  const reader = child.stdout.getReader();
  let key = "";
  try {
    const first = await reader.read();
    key = new TextDecoder().decode(first.value).trim();
    expect(key).toMatch(/^[a-f0-9-]{36}$/);
  } finally {
    child.kill("SIGKILL");
    await child.exited;
    reader.releaseLock();
    expect(await new Response(child.stderr).text()).toBe("");
  }
  expect(rows()).toHaveLength(1);
  expect(rows()[0]).toMatchObject(phase === "vor" ? { id: key, reserved: 0.5, spent: 0 } : { id: key, reserved: 0, spent: 0.75 });
  closeAtLeast(key);
  closeAtLeast(key);
  expect(rows()[0]).toMatchObject({ reserved: 0, spent: phase === "vor" ? 0.5 : 0.75 });
  expect(dailyRemainingUsd()).toBe(phase === "vor" ? 7.5 : 7.25);
});

test("UTC-Tageswechsel lässt die alte Reservierung bestehen und schließt nur ihren Starttag", () => {
  setSystemTime(new Date("2026-06-01T23:59:59Z"));
  const daily = { globalUsd: 0.5, dailyUsd: 0.5, runUsd: 0.5 };
  const old = holdAgyDailyBudget(daily);
  expect(() => holdAgyDailyBudget(daily)).toThrow(BudgetExhaustedError);
  setSystemTime(new Date("2026-06-02T00:00:01Z"));
  const next = holdAgyDailyBudget(daily);
  closeAtLeast(old, 0.9);
  closeAtLeast(old, 4);
  expect(rows().find(row => row.id === old)).toMatchObject({ day: "2026-06-01", reserved: 0, spent: 0.9 });
  expect(rows().find(row => row.id === next)).toMatchObject({ day: "2026-06-02", reserved: 0.5, spent: 0 });
  expect(() => holdAgyDailyBudget(daily)).toThrow(BudgetExhaustedError);
  closeAtLeast(next);
  expect(rows().find(row => row.id === next)).toMatchObject({ day: "2026-06-02", reserved: 0, spent: 0.5 });
});
