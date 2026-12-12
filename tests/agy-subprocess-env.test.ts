import { createAgyStream } from "../src/lib/engines/agy-stream";
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agyEnv, captureAgyStartContext, createAgyEngine, prepareAgyStart } from "../src/lib/engines/agy";
import { AGY_BLOCKED_ENV, isAgyProtectedEnv, resolveAgyAuth, withAgyAuth } from "../src/lib/engines/agy-auth";
import { filterSubprocessEnv, isProtectedSubprocessReference, isProtectedSubprocessSecret, isProtectedSubprocessVar, setMcpReaderForTests, setSubprocessEnvLoggerForTests, subprocessEnv } from "../src/lib/subprocess-env";
import { ag, enableAgyRun, installAgyFake, type AgyFake } from "./agy-fixture";

const KEY = "synthetischer-gemini-sentinel";
const names = [...AGY_BLOCKED_ENV, "GEMINI_API_KEY", "AGY_ACCOUNT", "AGY_ACCOUNT_EMAIL", "AGY_ACCOUNT_GITHUB"];
const request = { prompt: "Test", model: "gemini-4-neon", cwd: "/fake/project", streaming: false, timeoutMs: 1000 };
let fake: AgyFake | undefined;
const dirs: string[] = [];
afterEach(() => {
  fake?.restore(); fake = undefined;
  setMcpReaderForTests(null); setSubprocessEnvLoggerForTests(null);
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

for (const mode of ["apiKey", "account"] as const) {
  for (const allow of [false, true]) for (const mcp of [false, true]) {
    test(`${mode}: feste Trennung bei Freigabeliste=${allow}, MCP=${mcp}, eingefrorene Elternumgebung`, async () => {
      setMcpReaderForTests(() => new Set(mcp ? names : []));
      const env = Object.freeze({
        ...Object.fromEntries(names.map(name => [name, "fiktiver-umschalter"])),
        HOME: "/fake/home", PATH: "/fake/bin", AGY_AUTH: mode, GEMINI_API_KEY: KEY,
        TYBO_SUBPROCESS_ENV_ALLOW: allow ? names.join(",") : "", UNRELATED_SECRET: "nicht-freigegeben",
      });
      const before = { ...env };
      const context = captureAgyStartContext(request, env, 501);
      expect(Object.isFrozen(context)).toBe(true);
      expect(Object.isFrozen(context.env)).toBe(true);
      expect(Object.isFrozen(context.settingsArgs)).toBe(true);
      fake = installAgyFake({ env });
      enableAgyRun(fake, mode === "apiKey" ? { auth: "apiKey", billing: "usage" } : { auth: "account", billing: "subscription" });
      // Nur die Attrappe stellt den Kontolauf dar; prepareAgyStart gibt ihn nicht frei.
      fake.runtime.adapter = {
        prepare: () => ({ args: context.settingsArgs, env: agyEnv(context), accounting: mode === "apiKey"
          ? { auth: "apiKey", billing: "usage" } : { auth: "account", billing: "subscription" } }),
        createStream: createAgyStream,
      };
      fake.next({ events: ag.reply("Antwort") });
      expect((await createAgyEngine().run(request)).isError).toBe(false);
      const lastEnv = fake.modelSpawns[0].env;
      if (!lastEnv) throw new Error("Die Spawn-Attrappe hat keine Umgebung erhalten");
      for (const name of names) {
        if (name === "GEMINI_API_KEY" && mode === "apiKey") expect(lastEnv[name]).toBe(KEY);
        else expect(lastEnv[name]).toBeUndefined();
      }
      expect(lastEnv.UNRELATED_SECRET).toBeUndefined();
      expect(lastEnv.HOME).toBe(env.HOME);
      expect(lastEnv.TYBO_SUBPROCESS).toBe("1");
      expect(env).toEqual(before);
    });
  }
}

test("MCP darf gesperrte Variablen auch nicht unter anderem Namen wiedereinführen", () => {
  for (const name of names) {
    expect(isAgyProtectedEnv(name)).toBe(true);
    expect(isProtectedSubprocessSecret(name, "agy")).toBe(true);
    expect(isProtectedSubprocessReference(name, "agy")).toBe(true);
    expect(isProtectedSubprocessVar(name, "agy")).toBe(true);
  }
  expect(withAgyAuth(Object.fromEntries(names.map(name => [name, KEY])), resolveAgyAuth({ AGY_AUTH: "account" }))).toEqual({ AGY_CLI_DISABLE_AUTO_UPDATE: "true" });
});

test("agy erbt keine MCP-Freigaben aus Claude-Dateien", () => {
  const dir = mkdtempSync(join(tmpdir(), "agy-env-")); dirs.push(dir);
  const home = join(dir, "home"); const cwd = join(dir, "project");
  mkdirSync(home); mkdirSync(cwd);
  const config = JSON.stringify({ mcpServers: { test: { env: { VALUE: "${GEMINI_API_KEY}", TOOL: "${TOOL_SECRET}" } } } });
  writeFileSync(join(home, ".claude.json"), config); writeFileSync(join(cwd, ".mcp.json"), config);
  const env = { HOME: home, AGY_AUTH: "account", GEMINI_API_KEY: KEY, TOOL_SECRET: "fiktiv" };
  const result = filterSubprocessEnv({ env, cwd, engine: "agy" });
  expect(result.env.GEMINI_API_KEY).toBeUndefined(); expect(result.env.TOOL_SECRET).toBeUndefined();
});

test("Anmelde- und Schlüsseländerung nach Erfassung verändert den Start nicht", async () => {
  setMcpReaderForTests(() => new Set());
  const env = { HOME: "/fake/home", AGY_AUTH: "apiKey", GEMINI_API_KEY: KEY };
  const context = captureAgyStartContext(request, env);
  env.AGY_AUTH = "account"; env.GEMINI_API_KEY = "ersetzt"; env.HOME = "/fake/other";
  expect(agyEnv(context).GEMINI_API_KEY).toBe(KEY);
  expect(agyEnv(context).HOME).toBe("/fake/home");
  const copy = agyEnv(context); copy.GEMINI_API_KEY = "fremd";
  expect(agyEnv(context).GEMINI_API_KEY).toBe(KEY);
});

test("einsetzbare prepare-Funktion liefert nur den gefilterten Schlüsselweg und sitzungsbezogene Einstellungen", async () => {
  fake = installAgyFake({ env: Object.freeze({ HOME: "/fake/home", AGY_AUTH: "apiKey", GEMINI_API_KEY: KEY }) });
  fake.runtime.release = { apiKey: true, account: true };
  fake.runtime.adapter = { prepare: prepareAgyStart, createStream: createAgyStream };
  fake.next({ events: ag.reply("Antwort") });
  expect((await createAgyEngine().run(request)).accounting).toEqual({ auth: "apiKey", billing: "usage" });
  expect(fake.modelSpawns[0].env?.GEMINI_API_KEY).toBe(KEY);
  const args = fake.modelSpawns[0].cmd;
  expect(args[args.indexOf("--settings") + 1]).toBe('{"modelProvider":"gemini","useG1Credits":false}');
});

test("Filter-Log enthält weder Schlüssel noch Konto-Sollwert noch ungültige Auth-Einstellung", () => {
  const lines: string[] = []; setSubprocessEnvLoggerForTests(line => lines.push(line));
  const env = Object.freeze({ HOME: "/fake/home", AGY_AUTH: KEY, GEMINI_API_KEY: KEY, AGY_ACCOUNT_EMAIL: "pilot@example.test" });
  subprocessEnv({ env, cwd: "/fake/project", engine: "agy" });
  expect(lines.length).toBeGreaterThan(0);
  expect(lines.join("\n").includes(KEY)).toBe(false);
  expect(lines.join("\n").includes(env.AGY_ACCOUNT_EMAIL)).toBe(false);
});
