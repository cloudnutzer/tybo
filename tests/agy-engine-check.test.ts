import { createAgyStream } from "../src/lib/engines/agy-stream";
import { afterEach, expect, test } from "bun:test";
import { AGY_NOT_INSTALLED, AGY_START_BLOCKED, AGY_STOP_WAIT_MS, AGY_VERSION_TIMEOUT_MS, checkAgyVersion, createAgyEngine, forgetAgyVersion, parseAgyVersion, prepareAgyStart } from "../src/lib/engines/agy";
import { AGY_API_KEY_MISSING, AGY_AUTH_INVALID, agyAuthCacheKey } from "../src/lib/engines/agy-auth";
import { AGY_ACCOUNT_NOTICE, AGY_NOTICE_STORE_ERROR, AGY_SETTINGS_CONFLICT, claimFirstAccountNotice } from "../src/lib/engines/agy-access";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setSubprocessEnvLoggerForTests, subprocessEnv } from "../src/lib/subprocess-env";
import { checkEngine, forgetEngineCheckFor } from "../src/lib/engines/check";
import { abortAllEngineCalls, ENGINE_EXIT_WAIT_MS } from "../src/lib/engines/calls";
import { installAgyFake, type AgyFake } from "./agy-fixture";
import { until } from "./codex-fixture";

let fake: AgyFake;
const dirs: string[] = [];
afterEach(() => {
  fake?.restore(); setSubprocessEnvLoggerForTests(null);
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test("1.5.18 ist installiert, Anmeldung bleibt gesperrt; kein Codex-Zweig", async () => {
  fake = installAgyFake({ env: { PATH: "/fake/bin", HOME: "/fake/home" } });
  expect(await checkEngine("agy")).toMatchObject({ engine: "agy", checked: true, installed: true, loggedIn: false, version: "1.5.18", message: AGY_API_KEY_MISSING,
    agy: { auth: { mode: "apiKey", source: "derived", keyPresent: false }, ready: false } });
  expect(fake.spawns.map(s => s.cmd)).toEqual([["agy", "--version"]]);
  expect(fake.spawns[0].detached).toBe(true);
});

for (const version of ["1.5.17", "1.5.19", "2.0.0", "1.5.18-preview", "1.5.18+build"]) {
  test(`nicht unterstützte Version ${version} nennt den gefundenen Stand`, async () => {
    fake = installAgyFake({ version });
    expect(await checkAgyVersion()).toMatchObject({ ok: false, errorKind: "not_installed", version });
    const result = await checkEngine("agy");
    expect(result.installed).toBe(false);
    expect(result.message).toContain(`nicht unterstützte Version ${version}`);
    expect(fake.spawns).toHaveLength(1);
  });
}

for (const platform of ["linux", "win32"] as const) test(`${platform} wird ohne Prozess abgelehnt`, async () => {
  fake = installAgyFake({ platform });
  const result = await checkAgyVersion();
  expect(result).toMatchObject({ ok: false, errorKind: "not_installed" });
  if (!result.ok) expect(result.message).toContain(platform);
  expect(fake.spawns).toEqual([]);
});

for (const run of [{ throws: "privater Pfad", throwsCode: "ENOENT" }, { exitCode: 127 }]) test("fehlendes Programm wird verständlich gemeldet", async () => {
  fake = installAgyFake({ version: null }); fake.next(run);
  expect(await checkAgyVersion()).toEqual({ ok: false, errorKind: "not_installed", message: AGY_NOT_INSTALLED });
});

test("vorübergehender Startfehler enthält keine rohe Diagnose", async () => {
  fake = installAgyFake({ version: null }); fake.next({ throws: "privater Inhalt", throwsCode: "EAGAIN" });
  expect(await checkAgyVersion()).toEqual({ ok: false, errorKind: "other", message: "agy --version ließ sich nicht starten." });
});

test("Pfad mit Leerzeichen bleibt ein Argument; nur PATH und HOME gelangen an die Probe", async () => {
  fake = installAgyFake({ env: { TYBO_AGY_PATH: "/fake/bin/agy test", PATH: "/fake/bin", HOME: "/fake/home", AGY_AUTH: "account", GEMINI_API_KEY: "test-secret", TYBO_SUBPROCESS_ENV_ALLOW: "GEMINI_API_KEY" } });
  await checkAgyVersion();
  expect(fake.spawns[0].cmd).toEqual(["/fake/bin/agy test", "--version"]);
  expect(fake.spawns[0].env).toEqual({ PATH: "/fake/bin", HOME: "/fake/home", AGY_CLI_DISABLE_AUTO_UPDATE: "true" });
});

test("Cache teilt Abrufe und berücksichtigt TYBO_AGY_PATH, HOME, PATH, Frist und Verwerfen", async () => {
  const env = { TYBO_AGY_PATH: "/fake/first", HOME: "/fake/home", PATH: "/fake/bin" };
  fake = installAgyFake({ env });
  await Promise.all([checkEngine("agy"), checkEngine("agy")]);
  expect(fake.spawns).toHaveLength(1);
  env.TYBO_AGY_PATH = "/fake/second"; await checkEngine("agy");
  env.HOME = "/fake/other"; await checkEngine("agy");
  env.PATH = "/fake/other-bin"; await checkEngine("agy");
  fake.advance(60_000); await checkEngine("agy");
  forgetEngineCheckFor("agy"); await checkEngine("agy");
  expect(fake.spawns).toHaveLength(6);
});

test("Shutdown verhindert auch eine zwischengespeicherte positive Versionsprüfung", async () => {
  fake = installAgyFake(); await checkAgyVersion();
  abortAllEngineCalls({ probes: true });
  expect((await checkAgyVersion()).ok).toBe(false);
  expect(fake.spawns).toHaveLength(1);
});

test("Versionsprobe endet bei Zeitlimit; bestätigt leere Gruppe bekommt kein verspätetes SIGKILL", async () => {
  fake = installAgyFake({ version: null }); fake.next({ hang: true });
  const running = checkAgyVersion(); await until(() => fake.spawns.length === 1);
  fake.advance(AGY_VERSION_TIMEOUT_MS);
  expect(await running).toMatchObject({ ok: false, errorKind: "other" });
  expect(fake.signals).toEqual(["SIGINT"]);
  fake.advance(AGY_STOP_WAIT_MS);
  expect(fake.signals).toEqual(["SIGINT"]);
  expect(fake.timerCount()).toBe(0);
  expect(AGY_STOP_WAIT_MS).toBeLessThan(ENGINE_EXIT_WAIT_MS);
});

test("übergroße Ausgabe wird begrenzt und beendet", async () => {
  fake = installAgyFake({ version: null }); fake.next({ stdout: "x".repeat(4097), hang: true });
  expect(await checkAgyVersion()).toMatchObject({ ok: false, errorKind: "other" });
  expect(fake.signals).toEqual(["SIGINT"]);
});

test("Versionsausgabe muss eine vollständige Versionszeile sein", async () => {
  fake = installAgyFake({ version: null });
  expect(parseAgyVersion("agy 1.5.18\n")).toBe("1.5.18");
  for (const stdout of ["", "privater Text", "1.5.18.1", "1.5.18\n1.5.19"]) {
    forgetAgyVersion(); fake.next({ stdout });
    expect(await checkAgyVersion()).toMatchObject({ ok: false, errorKind: "not_installed" });
  }
});

test("Auth-Änderungen invalidieren den Status und den zugehörigen Cache-Schlüssel sofort", async () => {
  const env: Record<string, string> = { HOME: "/fake/home", GEMINI_API_KEY: "erster-testschluessel" };
  fake = installAgyFake({ env });
  const initial = await checkEngine("agy");
  expect(initial).toMatchObject({ loggedIn: false, message: AGY_START_BLOCKED, agy: { auth: { source: "derived", mode: "apiKey" } } });
  let key = initial.agy!.cacheKey;
  for (const change of [
    { AGY_AUTH: "apiKey" }, { GEMINI_API_KEY: "zweiter-testschluessel" },
    { AGY_ACCOUNT_EMAIL: "pilot@example.test" }, { HOME: "/fake/other" },
    { GEMINI_API_KEY: "" }, { AGY_AUTH: "account" }, { AGY_ACCOUNT_EMAIL: "other@example.test" }, { AGY_AUTH: "falsch" },
  ]) {
    Object.assign(env, change);
    const status = await checkEngine("agy");
    expect(status.agy!.cacheKey).not.toBe(key); key = status.agy!.cacheKey;
    expect(key).toBe(agyAuthCacheKey(env));
    expect(status.loggedIn).toBe(false); expect(status.agy!.ready).toBe(false);
    expect(Object.isFrozen(status.agy)).toBe(true);
    // Ohne Produktivadapter bleibt auch der freigegebene Kontomodus vor jedem Modellprozess gesperrt.
    if (env.AGY_AUTH === "account") expect(status).toMatchObject({ message: AGY_START_BLOCKED,
      agy: { auth: { mode: "account", source: "setting" }, account: { identity: "unknown", payment: "unknown" } } });
  }
  // Nur Versionsproben, nie ein Modell- oder Anmeldeprozess.
  expect(fake.spawns.every(call => call.cmd.at(-1) === "--version")).toBe(true);
  expect(fake.modelSpawns).toHaveLength(0);
  expect(initial.agy!.auth).toMatchObject({ mode: "apiKey", source: "derived", keyPresent: true });
  expect(agyAuthCacheKey(env, 501)).not.toBe(agyAuthCacheKey(env, 502));
});

test("Merkerfehler und geänderte Settings erscheinen ohne alten Status und ohne Modellprozess", async () => {
  const dir = mkdtempSync(join(tmpdir(), "agy-status-")); dirs.push(dir);
  const env = { HOME: join(dir, "home"), AGY_AUTH: "account", AGY_ACCOUNT_EMAIL: "pilot@example.test" };
  fake = installAgyFake({ env, projectRoot: dir });
  const first = await checkEngine("agy");
  expect(first.agy!.noticeState).toBe("missing");
  const directory = join(dir, "data", "agy-account-notices");
  await claimFirstAccountNotice(first.agy!.auth.bindingId, AGY_ACCOUNT_NOTICE.version, directory);
  expect((await checkEngine("agy")).agy!.noticeState).toBe("claimed");
  writeFileSync(join(directory, readdirSync(directory)[0]), "synthetischer-privatmarker");
  expect(await checkEngine("agy")).toMatchObject({ loggedIn: false, message: AGY_NOTICE_STORE_ERROR });
  writeFileSync(join(dir, "settings.json"), '{"useG1Credits":true}');
  expect(await checkEngine("agy")).toMatchObject({ loggedIn: false, message: AGY_SETTINGS_CONFLICT });
  // Seit der Freigabe prüft auch der Kontomodus die Version; ein Modell- oder Anmeldeprozess startet nie.
  expect(fake.spawns.every(call => call.cmd.at(-1) === "--version")).toBe(true);
  expect(fake.modelSpawns).toHaveLength(0);
});

test("ungültige AGY_AUTH-Werte hinterlassen weder Rohwert noch davon abgeleitete Metadaten", async () => {
  const sentinel = "synthetischer-privater-auth-sentinel";
  const env = { HOME: "/fake/home", AGY_AUTH: sentinel, AGY_ACCOUNT_EMAIL: "pilot@example.test", GEMINI_API_KEY: "synthetischer-key-sentinel" };
  const logs: string[] = []; setSubprocessEnvLoggerForTests(line => logs.push(line));
  fake = installAgyFake({ env }); fake.runtime.release = { apiKey: true, account: true };
  fake.runtime.adapter = { prepare: prepareAgyStart, createStream: createAgyStream };
  const status = await checkEngine("agy");
  const result = await createAgyEngine().run({ prompt: "Test", cwd: "/fake/project", streaming: false, timeoutMs: 1000 });
  subprocessEnv({ env, cwd: "/fake/project", engine: "agy" });
  expect(result).toMatchObject({ text: AGY_AUTH_INVALID, errorKind: "auth" });
  expect(status.message).toBe(AGY_AUTH_INVALID);
  const output = JSON.stringify({ status, result, logs });
  for (const value of [sentinel, env.GEMINI_API_KEY, env.AGY_ACCOUNT_EMAIL]) expect(output.includes(value)).toBe(false);
  env.AGY_AUTH = "x";
  expect(await checkEngine("agy")).toEqual(status);
  expect(fake.spawns).toHaveLength(0);
});
