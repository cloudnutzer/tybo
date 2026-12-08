import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { AUTO_STAGE_ENGINES, SELECTABLE_ENGINES, settingsSchema } from "../src/lib/settings";
import { createEngineCommandServices, defaultEngineSetting, isSelectableEngine, setTopicEngine } from "../src/lib/engine-choice";
import { ENGINE_IDS, getEngine, setEngineForTests, type Engine } from "../src/lib/engines";
import { AGY_AUTH_INVALID } from "../src/lib/engines/agy-auth";
import { AGY_RELEASE, AGY_SELECTION_BLOCKED } from "../src/lib/engines/agy-release";
import { ag, enableAgyRun, installAgyFake } from "./agy-fixture";
import { prepareAgyStart } from "../src/lib/engines/agy";

test("agy ist registriert und je Anmeldeart freigegeben, bleibt aber außerhalb der allgemeinen Wahl und der automatischen Ersatzstufen", () => {
  expect(AGY_RELEASE).toEqual({ apiKey: true, account: true });
  expect(Object.isFrozen(AGY_RELEASE)).toBe(true);
  expect(ENGINE_IDS).toContain("agy");
  expect(SELECTABLE_ENGINES).toEqual(["claude", "codex", "opencode", "api"]);
  expect(isSelectableEngine("agy")).toBe(false);
  expect(AUTO_STAGE_ENGINES).toEqual(["claude", "codex", "opencode"]);
  const source = readFileSync(join(import.meta.dir, "../src/web/public/settings.js"), "utf8");
  const list = /const ENGINE_BACKUP_ENGINES = (\[[^;]+\]);/.exec(source)?.[1];
  expect(JSON.parse(list!)).toEqual(["claude", "codex", "opencode"]);
});

test("direkte Gesprächswahl und Befehlsdienst lehnen agy mit ungültiger Anmeldeart vor dem Schreiben ab", async () => {
  const before = process.env.AGY_AUTH;
  process.env.AGY_AUTH = "ungueltig";
  try {
    await expect(createEngineCommandServices().setTopic("dm:1", "agy")).rejects.toThrow(AGY_AUTH_INVALID);
    await expect(setTopicEngine("dm:1", "agy")).rejects.toThrow(AGY_AUTH_INVALID);
  } finally { if (before === undefined) delete process.env.AGY_AUTH; else process.env.AGY_AUTH = before; }
  // Eine nicht freigegebene Anmeldeart sperrt ebenfalls, auch wenn sie gültig ist.
  expect(createEngineCommandServices({ env: () => ({ AGY_AUTH: "account" }), agyRelease: { apiKey: true, account: false }, getSettings: () => ({}) })
    .agyProblem!()).toBe(AGY_SELECTION_BLOCKED);
});

for (const mode of ["apiKey", "account"] as const) test(`Startfreigabe für ${mode} ist unabhängig vom anderen Modus`, async () => {
  const fake = installAgyFake();
  enableAgyRun(fake, mode === "apiKey" ? { auth: mode, billing: "usage" } : { auth: mode, billing: "subscription" });
  const request = { prompt: "Test", model: "gemini-4-neon", effort: "medium", cwd: "/fake/project", timeoutMs: 1000, streaming: false };
  try {
    fake.runtime.release = { apiKey: mode !== "apiKey", account: mode !== "account" };
    for (const streaming of [false, true]) {
      expect(await getEngine("agy").run({ ...request, streaming })).toMatchObject({ isError: true, errorKind: "auth", text: AGY_SELECTION_BLOCKED });
    }
    if (mode === "apiKey") expect(() => prepareAgyStart(request, fake.runtime.env())).toThrow(AGY_SELECTION_BLOCKED);
    expect(fake.spawns).toHaveLength(0);
    fake.runtime.release = { apiKey: mode === "apiKey", account: mode === "account" };
    fake.next({ events: ag.reply("Testantwort") });
    expect(await getEngine("agy").run(request)).toMatchObject({ isError: false, text: "Testantwort" });
  } finally { fake.restore(); }
});

for (const settings of [
  { engine: { default: "agy" } }, { agents: { general: { engine: "agy" } } },
  { engine: { topics: { "dm:123": "agy" } } }, { engine: { backups: [{ engine: "agy" }] } },
]) test("interne Einstellungen erlauben agy ohne öffentliche Auswahlfreigabe", () => {
  expect(settingsSchema.safeParse(settings).success).toBe(true);
});

test("TYBO_ENGINE=agy aktiviert keinen Motor", () => {
  expect(defaultEngineSetting({ getSettings: () => ({}), env: () => ({ TYBO_ENGINE: "agy" }), log: () => {} })).toEqual({ engine: "claude", source: "code" });
});

test("der registrierte Adapter lässt sich vollständig ohne Prozess ersetzen", async () => {
  const engine: Engine = { id: "agy", describe: () => "Attrappe", run: async () => ({ engine: "agy", text: "Attrappe", isError: false }) };
  setEngineForTests("agy", engine);
  try {
    expect(getEngine("agy")).toBe(engine);
    expect(await getEngine("agy").run({ prompt: "p", streaming: false, timeoutMs: 100, cwd: "/fake" })).toMatchObject({ text: "Attrappe" });
  } finally { setEngineForTests("agy", null); }
});

for (const auth of [undefined, "apiKey", "account", "ungültig"]) test(`Standardpfad ohne startbares Programm startet kein Modell: ${auth ?? "ohne Einstellung"}`, async () => {
  const { setAgyRuntimeForTests } = await import("../src/lib/engines/agy");
  setAgyRuntimeForTests(null);
  process.env.TYBO_AGY_PATH = "/fake/niemals-starten";
  process.env.GEMINI_API_KEY = "test-schluessel";
  if (auth === undefined) delete process.env.AGY_AUTH; else process.env.AGY_AUTH = auth;
  try {
    for (const streaming of [true, false]) {
      const result = await getEngine("agy").run({ prompt: "p", cwd: "/fake", timeoutMs: 100, streaming });
      expect(result).toMatchObject({ engine: "agy", isError: true, modelStarted: false });
      if (auth === "ungültig") expect(result).toMatchObject({ errorKind: "auth", text: AGY_AUTH_INVALID });
      else expect(result.text).not.toBe(AGY_SELECTION_BLOCKED);
      expect(result.accounting).toBeUndefined();
    }
  } finally {
    delete process.env.TYBO_AGY_PATH; delete process.env.AGY_AUTH; delete process.env.GEMINI_API_KEY;
  }
});

test("eine ersetzte Prozesslaufzeit allein öffnet die Startsperre nicht", async () => {
  const { installAgyFake } = await import("./agy-fixture");
  const fake = installAgyFake();
  let spawns = 0;
  fake.runtime.spawn = (() => { spawns++; throw new Error("Unzulässiger Spawn"); }) as typeof fake.runtime.spawn;
  fake.runtime.env = () => { throw new Error("Die Betriebsumgebung darf noch nicht gelesen werden"); };
  try {
    expect(await getEngine("agy").run({ prompt: "p", cwd: "/fake", timeoutMs: 100, streaming: true })).toMatchObject({ isError: true, errorKind: "auth" });
    expect(spawns).toBe(0);
  } finally { fake.restore(); }
});
