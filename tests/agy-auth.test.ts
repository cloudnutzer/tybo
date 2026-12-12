import { createAgyStream } from "../src/lib/engines/agy-stream";
import { afterEach, expect, test } from "bun:test";
import { AGY_API_KEY_MISSING, AGY_AUTH_INVALID, agyAuthCacheKey, agyAuthSettingsArgs, assertAgyAuth, resolveAgyAuth, withAgyAuth } from "../src/lib/engines/agy-auth";
import { AGY_START_BLOCKED, createAgyEngine } from "../src/lib/engines/agy";
import { ag, installAgyFake, type AgyFake } from "./agy-fixture";

const KEY = "synthetischer-schluessel-sentinel";
const base = { HOME: "/fake/home", PATH: "/fake/bin", AGY_ACCOUNT_EMAIL: "pilot@example.test" };
let fake: AgyFake | undefined;
afterEach(() => { fake?.restore(); fake = undefined; });

for (const AGY_AUTH of [undefined, "", " ", "apiKey"]) {
  for (const GEMINI_API_KEY of [undefined, "", " ", "your_key", "put_key_here"]) {
    test(`fehlender oder Platzhalter-Schlüssel sperrt Modus ${AGY_AUTH ?? "ohne Wert"} trotz Konto-Sollwert`, async () => {
      const env = Object.freeze({ ...base, AGY_AUTH, GEMINI_API_KEY });
      const auth = resolveAgyAuth(env, 501);
      expect(auth).toMatchObject({ mode: "apiKey", keyPresent: false, problem: AGY_API_KEY_MISSING });
      expect(() => agyAuthSettingsArgs(auth)).toThrow(AGY_API_KEY_MISSING);
      fake = installAgyFake({ env });
      fake.runtime.release = { apiKey: true, account: true };
      fake.runtime.adapter = {
        prepare: (_request, source) => { assertAgyAuth(resolveAgyAuth(source)); throw new Error("unerreichbar"); },
        createStream: createAgyStream,
      };
      expect(await createAgyEngine().run({ prompt: "Test", model: "gemini-4-neon", cwd: "/fake/project", streaming: false, timeoutMs: 1000 }))
        .toMatchObject({ isError: true, errorKind: "auth", text: AGY_API_KEY_MISSING });
      expect(fake.modelSpawns).toHaveLength(0);
    });
  }
}

test("brauchbarer Schlüssel: ausdrücklich oder abgeleitet; Anbieter wird immer gemini", () => {
  for (const AGY_AUTH of [undefined, "", "apiKey", " apiKey "]) {
    const auth = resolveAgyAuth({ ...base, AGY_AUTH, GEMINI_API_KEY: ` ${KEY} ` });
    expect(auth).toMatchObject({ mode: "apiKey", source: AGY_AUTH?.trim() ? "setting" : "derived", keyPresent: true });
    expect(auth.problem).toBeUndefined();
    expect(agyAuthSettingsArgs(auth)).toEqual(["--settings", '{"modelProvider":"gemini","useG1Credits":false}']);
    expect(withAgyAuth({}, auth).GEMINI_API_KEY).toBe(KEY);
    expect(JSON.stringify(auth).includes(KEY)).toBe(false);
  }
});

test("account gilt ausschließlich ausdrücklich und übernimmt keinen Schlüssel", () => {
  for (const GEMINI_API_KEY of [undefined, "", "your_key", KEY]) {
    const auth = resolveAgyAuth({ ...base, AGY_AUTH: "account", GEMINI_API_KEY });
    expect(auth).toMatchObject({ mode: "account", source: "setting", keyPresent: false });
    expect(agyAuthSettingsArgs(auth)).toEqual(["--settings", '{"modelProvider":"","useG1Credits":false}']);
    expect(withAgyAuth({ GEMINI_API_KEY: KEY }, auth)).toEqual({ AGY_CLI_DISABLE_AUTO_UPDATE: "true" });
  }
});

test("ungültige Einstellung blockiert ohne Rohwert, Länge, Präfix oder stillen Modus", async () => {
  for (const AGY_AUTH of [KEY, "APIKEY", "Account", "subscription"]) {
    const auth = resolveAgyAuth({ ...base, AGY_AUTH, GEMINI_API_KEY: KEY });
    expect(auth).toMatchObject({ mode: null, source: "setting", problem: AGY_AUTH_INVALID, keyPresent: false });
    expect(() => agyAuthSettingsArgs(auth)).toThrow(AGY_AUTH_INVALID);
    expect(JSON.stringify(auth).includes(AGY_AUTH)).toBe(false);
    expect(withAgyAuth({ GEMINI_API_KEY: KEY }, auth)).toEqual({ AGY_CLI_DISABLE_AUTO_UPDATE: "true" });
  }
});

test("lokale Bindung normalisiert die Adresse, unterscheidet Art, uid und HOME und enthält nur Hashes", () => {
  const env = { ...base, AGY_AUTH: "account" };
  const auth = resolveAgyAuth(env, 501);
  expect(resolveAgyAuth({ ...env, AGY_ACCOUNT_EMAIL: " PILOT@EXAMPLE.TEST " }, 501).bindingId).toBe(auth.bindingId);
  for (const other of [
    resolveAgyAuth(env, 502), resolveAgyAuth({ ...env, HOME: "/fake/other" }, 501),
    resolveAgyAuth({ ...env, AGY_ACCOUNT_EMAIL: "other@example.test" }, 501), resolveAgyAuth({ ...env, AGY_AUTH: "apiKey" }, 501),
  ]) expect(other.bindingId).not.toBe(auth.bindingId);
  expect(auth.bindingId).toMatch(/^[a-f0-9]{64}$/);
  expect(JSON.stringify(auth).includes(base.AGY_ACCOUNT_EMAIL)).toBe(false);
});

test("Momentaufnahme bleibt trotz Änderungen der Quelle und des Zielobjekts unverändert", () => {
  const env = { ...base, GEMINI_API_KEY: KEY };
  const auth = resolveAgyAuth(env);
  env.GEMINI_API_KEY = "ersetzter-testwert";
  const first = withAgyAuth({}, auth); first.GEMINI_API_KEY = "anderer-testwert";
  expect(withAgyAuth({}, auth).GEMINI_API_KEY).toBe(KEY);
  expect(Object.isFrozen(auth)).toBe(true);
  expect(agyAuthCacheKey({ ...base, GEMINI_API_KEY: KEY })).not.toBe(agyAuthCacheKey(env));
});

test("simuliert abgewiesener Schlüssel erzeugt nur einen Schlüsselversuch, keinen Konto-Fallback", async () => {
  fake = installAgyFake({ env: Object.freeze({ ...base, GEMINI_API_KEY: KEY }) });
  fake.runtime.release = { apiKey: true, account: true };
  fake.runtime.adapter = {
    prepare: (_request, env) => {
      const auth = resolveAgyAuth(env);
      return { args: agyAuthSettingsArgs(auth), env: withAgyAuth({}, auth), accounting: { auth: "apiKey", billing: "usage" } };
    },
    createStream: createAgyStream,
  };
  fake.next({ events: [ag.result("Schlüssel abgewiesen", "agy-session", true)], exitCode: 1 });
  const result = await createAgyEngine().run({ prompt: "Test", model: "gemini-4-neon", cwd: "/fake/project", streaming: false, timeoutMs: 1000 });
  expect(result.isError).toBe(true);
  expect(result.accounting).toEqual({ auth: "apiKey", billing: "usage" });
  expect(fake.modelSpawns).toHaveLength(1);
  expect(fake.modelSpawns[0].env?.GEMINI_API_KEY).toBe(KEY);
});

test("ohne Adapter bleibt selbst mit Schlüssel die Startsperre aus M15-01 erhalten", async () => {
  fake = installAgyFake({ env: { ...base, GEMINI_API_KEY: KEY } });
  expect(await createAgyEngine().run({ prompt: "Test", model: "gemini-4-neon", cwd: "/fake/project", streaming: false, timeoutMs: 1000 }))
    .toMatchObject({ text: AGY_START_BLOCKED, errorKind: "auth" });
  expect(fake.modelSpawns).toHaveLength(0);
});
