/** Budgetvertrag ausschließlich mit synthetischem agy-Adapter und eigener Ablage. */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkAgyVersion, createAgyEngine, prepareAgyStart } from "../src/lib/engines/agy";
import { blockAgyBinding } from "../src/lib/engines/agy-access";
import { resolveAgyAuth } from "../src/lib/engines/agy-auth";
import { reserveBudget } from "../src/lib/daily-budget";
import { getSettingsPath, settingsSchema } from "../src/lib/settings";
import { until } from "./codex-fixture";
import { abortEngineCalls, registeredEngineCallCount } from "../src/lib/engines/calls";
import { bookRunOutcome } from "../src/lib/spend/credit";
import { ag, enableAgyRun, installAgyFake, type AgyFake } from "./agy-fixture";

let dir: string, fake: AgyFake;
let saved: Record<string, string | undefined>;
let env: Record<string, string>;
const keys = ["BUDGET_DB_PATH", "DAILY_API_BUDGET"];
const request = { prompt: "Synthetische Aufgabe", model: "gemini-4-neon", cwd: "/fake/project", streaming: true, timeoutMs: 60_000 };
beforeEach(() => {
  saved = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  dir = mkdtempSync(join(tmpdir(), "tybo-agy-budget-"));
  process.env.DAILY_API_BUDGET = "5";
  env = { HOME: dir, AGY_AUTH: "account", GEMINI_API_KEY: "synthetischer-schluessel" };
  fake = installAgyFake({ projectRoot: dir, env });
  process.env.BUDGET_DB_PATH = join(dir, "budget.sqlite");
  enableAgyRun(fake, { auth: "account", billing: "subscription" });
  fake.runtime.env = () => ({ ...env, DAILY_API_BUDGET: process.env.DAILY_API_BUDGET });
});
afterEach(() => {
  fake.restore();
  for (const key of keys) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
  rmSync(dir, { recursive: true, force: true });
});

const rows = () => {
  const db = new Database(process.env.BUDGET_DB_PATH!);
  try { return db.query("SELECT * FROM costs ORDER BY id").all(); }
  finally { db.close(); }
};

test.each(["frei", "voll", "null", "ungültig", "defekt", "Verzeichnis"])("account ignoriert Dollarbudget %s ohne Reservierung oder Abbuchung", async kind => {
  reserveBudget("anderer-anbieter", kind === "voll" ? 5 : 0.25);
  const before = rows();
  if (kind === "null") process.env.DAILY_API_BUDGET = "0";
  if (kind === "ungültig") process.env.DAILY_API_BUDGET = "kein-budget";
  if (kind === "defekt") writeFileSync(process.env.BUDGET_DB_PATH!, "defektes Ledger");
  if (kind === "Verzeichnis") process.env.BUDGET_DB_PATH = dir;
  fake.next({ events: [ag.init("agy-session"), ag.step("Fertig", "agy-session", 1, "DONE",
    { input_tokens: 100_000, cache_read_tokens: 0, output_tokens: 100_000 }), ag.result("Fertig")] });
  const result = await createAgyEngine().run(request);
  expect(result).toMatchObject({ isError: false, text: "Fertig", accounting: { auth: "account", billing: "subscription" } });
  expect(result.costUsd).toBeUndefined();
  expect(fake.modelSpawns).toHaveLength(1);
  if (kind === "defekt") expect(readFileSync(process.env.BUDGET_DB_PATH!, "utf8")).toBe("defektes Ledger");
  else if (kind !== "Verzeichnis") expect(rows()).toEqual(before);
});

test("defektes Dollarbudget sperrt den Abo-Lauf nicht und hebt keine Kontosperre auf", async () => {
  process.env.BUDGET_DB_PATH = dir;
  process.env.DAILY_API_BUDGET = "ungültig";
  fake.runtime.adapter!.prepare = prepareAgyStart;
  fake.next({ events: ag.reply("Abo-Antwort") });
  expect(await createAgyEngine().run(request)).toMatchObject({ isError: false, text: "Abo-Antwort" });
  expect(fake.modelSpawns).toHaveLength(1);
  blockAgyBinding(resolveAgyAuth(env), join(dir, "data", "agy-access"));
  expect(await createAgyEngine().run(request)).toMatchObject({ isError: true, errorDetail: "account_blocked" });
  expect(fake.modelSpawns).toHaveLength(1);
});

test.each([undefined, "neon", "gemini-4-carbon"])("apiKey ohne bepreistes ausdrückliches Modell %s startet nicht", async model => {
  env.AGY_AUTH = "apiKey";
  expect(await createAgyEngine().run({ ...request, model })).toMatchObject({ isError: true, errorKind: "other",
    text: expect.stringContaining(!model ? "ausdrückliches Modell" : model === "neon" ? "nicht im Katalog" : "ohne Preisfreigabe") });
  expect(fake.modelSpawns).toHaveLength(0);
});

test.each(["0", "0.49", "ungültig"])("apiKey prüft das globale Budget %s auch beim direkten Aufruf", async global => {
  env.AGY_AUTH = "apiKey"; process.env.DAILY_API_BUDGET = global;
  expect(await createAgyEngine().run(request)).toMatchObject({ isError: true, errorKind: "other",
    errorDetail: global === "ungültig" ? "budget_unavailable" : "budget_exhausted" });
  expect(fake.modelSpawns).toHaveLength(0);
});

test.each([0, -1, Infinity, NaN, "0.5"])("Budgetwerte müssen endlich und positiv sein: %s", async value => {
  env.AGY_AUTH = "apiKey";
  for (const field of ["dailyUsd", "runUsd"]) {
    const settings = { engine: { agy: { budget: { [field]: value } } } };
    expect(settingsSchema.safeParse(settings).success).toBe(false);
    writeFileSync(getSettingsPath(), JSON.stringify(settings));
    expect(await createAgyEngine().run(request)).toMatchObject({ errorDetail: "budget_unavailable" });
  }
  expect(fake.modelSpawns).toHaveLength(0);
});

for (const streaming of [true, false]) test(`Kostenabbruch nach Schreibwerkzeug liefert den Stand, streaming=${streaming}`, async () => {
  env.AGY_AUTH = "apiKey";
  fake.next({ events: [ag.init("agy-session"), ag.tool("run_command", { CommandLine: "touch /tmp/synthetisch-852" }),
    ag.step("Datei angelegt", "agy-session", 3, "DONE", { input_tokens: 0, cache_read_tokens: 0, output_tokens: 40_000 })], hang: true });
  const result = await createAgyEngine().run({ ...request, streaming });
  expect(result).toMatchObject({ aborted: true, budgetStopped: true, isError: true, lastText: "Datei angelegt",
    steps: [{ name: "Befehl ausführen", input: "touch /tmp/synthetisch-852" }] });
  expect(result.timedOut).toBeUndefined();
  expect(fake.signals).toEqual(["SIGINT"]);
  expect(rows()).toMatchObject([{ provider: "agy", reserved: 0, spent: 0.6 }]);
});

test("Budget und Abrechnung bleiben trotz Modus- und Einstellungswechsel beim Startwert", async () => {
  env.AGY_AUTH = "apiKey";
  const prepare = fake.runtime.adapter!.prepare;
  fake.runtime.adapter!.prepare = async (req, source) => {
    const launch = await prepare(req, source);
    env.AGY_AUTH = "account";
    process.env.DAILY_API_BUDGET = "0";
    writeFileSync(getSettingsPath(), JSON.stringify({ engine: { agy: { budget: { dailyUsd: 10, runUsd: 3 } } } }));
    return launch;
  };
  fake.next({ events: [ag.init("agy-session")], hang: true });
  const running = createAgyEngine().run(request);
  await until(() => fake.modelSpawns.length === 1);
  expect(rows()).toMatchObject([{ reserved: 0.5, spent: 0 }]);
  fake.emit(ag.step("Stand", "agy-session", 1, "DONE", { input_tokens: 0, cache_read_tokens: 0, output_tokens: 40_000 }));
  expect(await running).toMatchObject({ budgetStopped: true, accounting: { auth: "apiKey" } });
  expect(rows()).toMatchObject([{ reserved: 0, spent: 0.6 }]);
});

test.each(["defekte Datei", "Verzeichnis", "Datei als Elternordner"])("apiKey startet bei unlesbarer Ablage nicht: %s", async kind => {
  env.AGY_AUTH = "apiKey";
  if (kind === "Verzeichnis") process.env.BUDGET_DB_PATH = dir;
  else if (kind === "defekte Datei") writeFileSync(process.env.BUDGET_DB_PATH!, "synthetischer-privatmarker");
  else {
    const parent = join(dir, "keine-datenbank"); writeFileSync(parent, "Datei"); process.env.BUDGET_DB_PATH = join(parent, "ledger.sqlite");
  }
  const result = await createAgyEngine().run(request);
  expect(result).toMatchObject({ isError: true, errorKind: "other", errorDetail: "budget_unavailable" });
  expect(result.text).not.toContain(dir); expect(result.text).not.toContain("synthetischer-privatmarker");
  expect(fake.modelSpawns).toHaveLength(0);
});

test.skipIf(process.getuid?.() === 0)("apiKey startet ohne Schreibrecht für das SQLite-Journal nicht", async () => {
  env.AGY_AUTH = "apiKey";
  reserveBudget("vorhanden", 0.1);
  chmodSync(dir, 0o500);
  try {
    expect(await createAgyEngine().run(request)).toMatchObject({ errorDetail: "budget_unavailable" });
    expect(fake.modelSpawns).toHaveLength(0);
  } finally { chmodSync(dir, 0o700); }
});

test("SQLITE_BUSY nach fünf Sekunden durch echten zweiten Prozess gibt keinen apiKey-Start frei", async () => {
  env.AGY_AUTH = "apiKey";
  reserveBudget("vorhanden", 0.1);
  const before = rows();
  const child = Bun.spawn([process.execPath, "--no-env-file", "-e", `
    import { Database } from "bun:sqlite";
    const db = new Database(process.env.BUDGET_DB_PATH);
    db.exec("BEGIN IMMEDIATE");
    console.log("gesperrt");
    await Bun.stdin.text();
    db.exec("ROLLBACK"); db.close();
  `], { env: { ...process.env }, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
  const reader = child.stdout.getReader();
  try {
    const ready = await reader.read();
    expect(new TextDecoder().decode(ready.value)).toContain("gesperrt");
    const start = Date.now();
    expect(await createAgyEngine().run(request)).toMatchObject({ errorDetail: "budget_unavailable" });
    expect(Date.now() - start).toBeGreaterThanOrEqual(4_500);
    expect(fake.modelSpawns).toHaveLength(0);
  } finally {
    child.stdin.end(); reader.releaseLock();
    const [err, exit] = await Promise.all([new Response(child.stderr).text(), child.exited]);
    expect(err).toBe(""); expect(exit).toBe(0);
  }
  expect(rows()).toEqual(before);
});

test.each(["ohne Verbrauch", "Teilverbrauch", "fehlende Felder", "Lesefehler", "Endnachweis fehlt", "Nullmeldung"])("unbekannter Rest wird mindestens mit der Reserve gebucht: %s", async kind => {
  env.AGY_AUTH = "apiKey";
  if (kind === "Endnachweis fehlt") { await checkAgyVersion(); fake.runtime.waitForExit = async () => 1; }
  const usage = kind === "fehlende Felder" ? { output_tokens: 100 } : {
    input_tokens: 0, cache_read_tokens: 0, output_tokens: kind === "Nullmeldung" ? 0 : 100,
  };
  fake.next({ events: [ag.init("agy-session"), ...(kind === "ohne Verbrauch" ? [] : [ag.step("Teilstand", "agy-session", 1, "DONE", usage)]),
    ...(kind === "Nullmeldung" || kind === "Endnachweis fehlt" ? [ag.result("Fertig")] : [])] });
  await createAgyEngine().run({ ...request, ...(kind === "Lesefehler" ? { onFirstText: () => { throw new Error("Anzeige defekt"); } } : {}) });
  expect(rows()).toMatchObject([{ provider: "agy", reserved: 0, spent: 0.5 }]);
  expect(registeredEngineCallCount()).toBe(0);
});

test("vollständig bekannte Istkosten ersetzen die Reserve, engine_runs bucht kein zweites Tagesbudget", async () => {
  env.AGY_AUTH = "apiKey";
  fake.next({ events: [ag.init("agy-session"), ag.step("Fertig", "agy-session", 1, "DONE", { input_tokens: 0, cache_read_tokens: 0, output_tokens: 100 }), ag.result("Fertig")] });
  const result = await createAgyEngine().run(request);
  expect(result.costUsd).toBe(0.0015);
  const before = rows(); expect(before).toMatchObject([{ reserved: 0, spent: 0.0015 }]);
  await bookRunOutcome("chat", "agy", request.model, result);
  await bookRunOutcome("aux", "agy", request.model, result);
  expect(rows()).toEqual(before);
});

test("DONE nach SIGINT und doppelte DONE-Schritte: Endstand oberhalb der Reserve wird ehrlich gebucht", async () => {
  env.AGY_AUTH = "apiKey";
  const first = ag.step("Erster Stand", "agy-session", 1, "DONE", { output_tokens: 40_000 });
  fake.next({ events: [ag.init("agy-session"), first, first], hang: true, ignoreSigint: true });
  const running = createAgyEngine().run(request);
  await until(() => fake.signals.length === 1);
  expect(rows()).toMatchObject([{ reserved: 0.5, spent: 0 }]);
  fake.emit(ag.step("Nachlauf", "agy-session", 2, "DONE", { output_tokens: 20_000 }));
  fake.emit(ag.result("Zu später Erfolg")); fake.finish();
  expect(await running).toMatchObject({ budgetStopped: true, aborted: true, usage: { outputTokens: 60_000 } });
  expect(rows()).toMatchObject([{ reserved: 0, spent: 0.9 }]);
  expect(fake.signals).toEqual(["SIGINT"]);
});

test("/stop unterhalb der Laufgrenze hält die volle Reserve", async () => {
  env.AGY_AUTH = "apiKey";
  fake.next({ events: [ag.init("agy-session"), ag.step("Stand", "agy-session", 1, "DONE", { output_tokens: 100 })], hang: true });
  const running = createAgyEngine().run({ ...request, abortKey: "budget-stop" });
  await until(() => fake.modelSpawns.length === 1);
  abortEngineCalls("budget-stop");
  expect(await running).toMatchObject({ aborted: true });
  expect(rows()).toMatchObject([{ reserved: 0, spent: 0.5 }]);
});

test("nur ein nachweislich gescheiterter Spawn gibt die Reserve vollständig frei", async () => {
  env.AGY_AUTH = "apiKey";
  fake.next({ throws: "synthetischer-privatmarker", throwsCode: "ENOENT" });
  expect(await createAgyEngine().run(request)).toMatchObject({ errorKind: "not_installed" });
  expect(fake.modelSpawns).toHaveLength(0);
  expect(rows()).toMatchObject([{ reserved: 0, spent: 0 }]);
});

test("zehn verschiedene abgewiesene Schlüssel verbrauchen fünf Dollar, der elfte startet nicht", async () => {
  env.AGY_AUTH = "apiKey"; process.env.DAILY_API_BUDGET = "8";
  for (let i = 0; i < 10; i++) {
    env.GEMINI_API_KEY = `synthetisch-abgewiesener-schluessel-${i}`;
    fake.next({ stderr: 'AGY_ERROR: {"reason":"API_KEY_INVALID"}', exitCode: 3 });
    expect(await createAgyEngine().run(request)).toMatchObject({ errorDetail: "key_invalid" });
  }
  expect(rows()).toHaveLength(10);
  expect(rows()).toMatchObject(Array.from({ length: 10 }, () => ({ spent: 0.5, reserved: 0 })));
  env.GEMINI_API_KEY = "synthetischer-elfter-schluessel";
  expect(await createAgyEngine().run(request)).toMatchObject({ errorDetail: "budget_exhausted" });
  expect(fake.modelSpawns).toHaveLength(10);
});

test("abweichende Budgetdatei während des Laufs verschiebt die Buchung nicht", async () => {
  env.AGY_AUTH = "apiKey";
  const file = process.env.BUDGET_DB_PATH!;
  fake.next({ events: [ag.init("agy-session")], hang: true });
  const running = createAgyEngine().run(request);
  await until(() => fake.modelSpawns.length === 1);
  process.env.BUDGET_DB_PATH = dir;
  fake.emit(ag.step("Stand", "agy-session", 1, "DONE", { output_tokens: 100 })); fake.finish(3);
  await running;
  process.env.BUDGET_DB_PATH = file;
  expect(rows()).toMatchObject([{ reserved: 0, spent: 0.5 }]);
});

test("laufendes account wird durch Wechsel zu apiKey und defekte Budgetwerte nicht nachträglich kostenpflichtig", async () => {
  reserveBudget("anderer-anbieter", 0.25);
  const before = rows();
  fake.next({ events: [ag.init("agy-session")], hang: true });
  const running = createAgyEngine().run(request);
  await until(() => fake.modelSpawns.length === 1);
  env.AGY_AUTH = "apiKey"; process.env.DAILY_API_BUDGET = "ungültig";
  writeFileSync(getSettingsPath(), "defekt");
  fake.emit(ag.step("Fertig", "agy-session", 1, "DONE", { input_tokens: 0, cache_read_tokens: 0, output_tokens: 100_000 }));
  fake.emit(ag.result("Fertig")); fake.finish();
  const result = await running;
  expect(result).toMatchObject({ isError: false, accounting: { auth: "account", billing: "subscription" } });
  expect(result.costUsd).toBeUndefined(); expect(result.budgetStopped).toBeUndefined();
  expect(rows()).toEqual(before);
});
