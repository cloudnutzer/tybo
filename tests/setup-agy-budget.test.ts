/** Prüfung liest bestehende Budgetdaten, startet und reserviert nichts. */
import { afterAll, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdir, readFile, readdir, stat, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { agyBudgetFindings } from "../src/setup/checks/agy-budget";
import { agyFindings } from "../src/setup/checks/agy";
import { collectReport } from "../src/setup/checks/report";
import { engineToolChecks } from "../src/setup/checks/engine-tools";
import { createProviders } from "../src/setup/providers";
import { cleanup, fakeRun, makeCtx } from "./setup-fixture";

afterAll(cleanup);
const text = (value: unknown) => JSON.stringify(value);
const readyEnv = "WEB_ENABLED=true\nWEB_PASSWORD=synthetisches-passwort-859\n";
async function context(auth = "apiKey", budget?: { dailyUsd: number; runUsd: number }) {
  const run = fakeRun({ "agy --version": { stdout: "1.5.18" },
    "agy --log-file": { code: 1, stderr: "Error: Please sign in to view available models. Launch the CLI without arguments to sign in.\n" } });
  return makeCtx({ env: readyEnv + `AGY_AUTH=${auth}\nGEMINI_API_KEY=synthetischer-key-859\n`,
    settings: JSON.stringify({ engine: { default: "agy", agy: { ...(budget ? { budget } : {}) } } }),
    overrides: { uid: 4242, run, providers: createProviders({ run, fetch: async () => { throw new Error("Kein Netz"); } }) } });
}
function ledger(file: string, rows: [string, number, number][]) {
  const db = new Database(file, { create: true });
  db.exec("CREATE TABLE costs (id TEXT PRIMARY KEY, day TEXT, provider TEXT, reserved REAL, spent REAL)");
  rows.forEach(([provider, reserved, spent], i) => db.query("INSERT INTO costs VALUES (?, ?, ?, ?, ?)")
    .run(String(i), new Date().toISOString().slice(0, 10), provider, reserved, spent));
  db.close();
}

test("fehlende Ablage: Grenzen sichtbar, Speicherbarkeit ungeprüft, keine neue Datei", async () => {
  const ctx = await context();
  const rows = await agyFindings(ctx);
  expect(text(rows)).toContain("5,00/Tag, 0,50/Lauf");
  expect(rows.find(row => row.label === "agy Budgetbereitschaft")).toMatchObject({ status: "warn" });
  expect(text(rows)).toContain("Speicherbarkeit ungeprüft");
  expect(await readdir(join(ctx.root, "data")).catch(() => [])).toEqual([]);
});

test.each(["frei", "global", "agy", "lauf"])("Budgetzustand %s mit Kosten und offenen Reservierungen, Bericht verändert keine Daten", async state => {
  const ctx = await context("apiKey", { dailyUsd: state === "agy" ? 1 : 5, runUsd: state === "lauf" ? 9 : 0.5 });
  const file = join(ctx.root, "kosten.sqlite");
  ledger(file, [["agy", 0.4, 0.2], ["andere-api", 0.2, state === "global" ? 4 : 0]]);
  const before = await readFile(file);
  const modified = (await stat(file)).mtimeMs;
  await writeFile(ctx.envPath, readyEnv + "AGY_AUTH=apiKey\nBUDGET_DB_PATH=kosten.sqlite\n");
  const report = await collectReport({ ctx, steps: [], specials: engineToolChecks().filter(c => c.id === "motor-agy") });
  expect(report.lines.find(row => row.label === "agy Budgetbereitschaft")?.status).toBe(state === "frei" ? "pass" : "fail");
  expect(text(report)).toContain(state === "frei" ? "global 4,20, agy 4,40" : "reicht nicht für die nächste Laufreservierung");
  expect(await readFile(file)).toEqual(before);
  expect((await stat(file)).mtimeMs).toBe(modified);
  expect(await readdir(ctx.root)).not.toContain("kosten.sqlite-wal");
  expect(await readdir(ctx.root)).not.toContain("kosten.sqlite-shm");
});

test.each(["defekt", "verlinkt", "falsches-schema", "global-ungueltig", "global-null", "settings-ungueltig"])("unsicheres Budget %s sperrt nur eine eingestellte agy-Stufe", async state => {
  const ctx = await context(); const file = join(ctx.root, "kosten.sqlite");
  if (state === "defekt") await writeFile(file, "defekt");
  if (state === "falsches-schema") { const db = new Database(file, { create: true }); db.exec("CREATE TABLE anderes (id TEXT)"); db.close(); }
  if (state === "verlinkt") { const target = join(ctx.root, "ziel.sqlite"); ledger(target, []); await symlink(target, file); }
  if (state === "settings-ungueltig") await writeFile(ctx.settingsPath, '{"engine":{"agy":{"budget":{"runUsd":0}}}}');
  const env = { BUDGET_DB_PATH: file, DAILY_API_BUDGET: state === "global-ungueltig" ? "ungueltig" : state === "global-null" ? "0" : "5" };
  for (const severity of ["fail", "warn"] as const) {
    expect(agyBudgetFindings(ctx, env, severity).find(row => row.label === "agy Budgetbereitschaft")?.status).toBe(severity);
  }
});

test("Kontomodus liest auch bei defekten Dollarbudgets nur Kontingentgrenzen, niemals Tokenkosten", async () => {
  const ctx = await context("account");
  await mkdir(join(ctx.root, "data"));
  const file = join(ctx.root, "data", "api-budget.sqlite"); await writeFile(file, "unlesbare-kosten");
  await writeFile(ctx.envPath, readyEnv + "AGY_AUTH=account\nDAILY_API_BUDGET=ungueltig\n");
  const rows = await agyFindings(ctx);
  expect(text(rows)).toContain("Abo-Kontingente zeigt agy selbst mit /usage");
  expect(text(rows)).not.toMatch(/Budgetbereitschaft|Dollar|Tokenrechnung|Abrechnung nach Verbrauch/);
  expect(await readFile(file, "utf8")).toBe("unlesbare-kosten");
  // Nur Versionsprobe und Anmeldeabfrage, kein Modell-Turn.
  expect(ctx.run.calls.map(cmd => cmd.includes("models") ? "models" : cmd.join(" "))).toEqual(["agy --version", "models"]);
});
