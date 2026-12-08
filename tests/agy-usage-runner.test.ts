/** Nur unechte CLI-Prozesse, niemals agy oder ein Konto aufrufen. */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { ag, installAgyFake, type AgyFake } from "./agy-fixture";
import { until } from "./codex-fixture";
import { runAgyShortCall } from "../src/lib/engines/agy";
import { currentAgyUsageBinding, agyAuthSettingsArgs, resolveAgyAuth } from "../src/lib/engines/agy-auth";
import { blockAgyBinding, readAgyBindingAccess } from "../src/lib/engines/agy-access";
import { agyUsageCanStart, runAgyUsageCommand, type AgyUsageCommand, type AgyUsageRunnerDeps } from "../src/lib/engines/agy-usage-runner";

let dir: string, env: Record<string, string>, fake: AgyFake, deps: AgyUsageRunnerDeps;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "agy-measure-test-"));
  env = { AGY_AUTH: "account", HOME: dir, PATH: "/fake/bin", GEMINI_API_KEY: "synthetic-fixture-only" };
  fake = installAgyFake({ env, projectRoot: dir });
  deps = { env: () => env, cwd: () => dir, root: () => dir, now: fake.runtime.now, shutdown: () => false,
    canStart: () => true, call: options => runAgyShortCall(options, fake.runtime) };
});
afterEach(() => { fake.restore(); rmSync(dir, { recursive: true, force: true }); });

test.each(["/usage", "/quota", "/credits"] as const)("apiKey führt %s überhaupt nicht aus, account Exit 2 ist keine Messung", async command => {
  env.AGY_AUTH = "apiKey";
  expect(await runAgyUsageCommand(command, {}, deps)).toEqual({ status: "not-measurable", reason: "apiKey" });
  expect(fake.spawns).toHaveLength(0);
  env.AGY_AUTH = "account"; fake.next({ exitCode: 2 });
  expect(await runAgyUsageCommand(command, {}, deps)).toEqual({ status: "not-measurable", reason: "exit-2" });
});

test("privater Kurzlauf nutzt dieselben Settings, keinen Schlüssel und keine Session; temporärer Ordner wird entfernt", async () => {
  fake.next({ hang: true });
  const pending = runAgyUsageCommand("/usage", {}, deps);
  await until(() => fake.spawns.length === 1);
  const spawn = fake.spawns[0];
  expect(spawn.cmd).toEqual(["agy", ...agyAuthSettingsArgs(resolveAgyAuth(env)), "-p", "/usage", "--output-format", "json"]);
  expect(spawn.cmd.join(" ")).toContain('"useG1Credits":false');
  expect(spawn.cmd.join(" ")).toContain('"modelProvider":""');
  expect(spawn.env?.GEMINI_API_KEY).toBeUndefined(); expect(spawn.env?.AGY_AUTH).toBeUndefined();
  expect(spawn.stdin).toBe(""); expect(spawn.detached).toBe(true);
  expect(spawn.cwd).not.toBe(dir); expect(statSync(spawn.cwd!).mode & 0o777).toBe(0o700);
  fake.finish(); expect((await pending).status).toBe("output");
  expect(existsSync(spawn.cwd!)).toBe(false); expect(fake.timerCount()).toBe(0);
});

test.each([
  { events: [ag.init("fixture")], reason: "model-turn" },
  { events: [ag.step("unerlaubt")], reason: "model-turn" },
  { events: [ag.result("unerlaubt")], reason: "model-turn" },
  { stdout: '{"event":"init",', reason: "model-turn" },
  { stderr: "Opening browser for authentication", reason: "login" },
  { stdout: '{"error":"login_required"}', reason: "login" },
])("Modellstart oder Login stoppt die Gruppe sofort: %j", async ({ reason, ...output }) => {
  fake.next({ ...output, events: output.events ? [...output.events] : undefined, hang: true });
  expect(await runAgyUsageCommand("/usage", {}, deps)).toEqual({ status: "failed", reason });
  expect(fake.signals).toEqual(["SIGINT"]); expect(fake.spawns).toHaveLength(1);
  expect(existsSync(fake.spawns[0].cwd!)).toBe(false); expect(fake.timerCount()).toBe(0);
});

test("Zeitlimit eskaliert SIGINT zu SIGKILL und bestätigt das Ende unter zehn Sekunden", async () => {
  fake.next({ hang: true, ignoreSigint: true });
  const pending = runAgyUsageCommand("/usage", {}, deps);
  await until(() => fake.spawns.length === 1);
  fake.advance(5000); expect(fake.signals).toEqual(["SIGINT"]);
  fake.advance(3000);
  expect(await pending).toEqual({ status: "failed", reason: "timeout" });
  expect(fake.signals).toEqual(["SIGINT", "SIGKILL"]); expect(fake.timerCount()).toBe(0);
});

test("Abbruchsignal beendet den ganzen Kurzlauf und lässt kein Ergebnis durch", async () => {
  const controller = new AbortController(); fake.next({ hang: true });
  const pending = runAgyUsageCommand("/usage", { signal: controller.signal }, deps);
  await until(() => fake.spawns.length === 1); controller.abort();
  expect(await pending).toEqual({ status: "failed", reason: "aborted" });
  expect(fake.signals).toEqual(["SIGINT"]); expect(fake.timerCount()).toBe(0);
  expect(await runAgyUsageCommand("/usage", { signal: controller.signal }, deps)).toMatchObject({ reason: "aborted" });
  expect(fake.spawns).toHaveLength(1);
});

test("unbewiesener Startvertrag, widersprechende Settings und Kontosperre stoppen bereits die Quelle", async () => {
  expect(await runAgyUsageCommand("/usage", {}, { ...deps, canStart: agyUsageCanStart })).toMatchObject({ status: "not-measurable" });
  writeFileSync(join(dir, "settings.json"), '{"useG1Credits":true}');
  expect(await runAgyUsageCommand("/usage", {}, deps)).toMatchObject({ status: "failed", reason: "settings" });
  rmSync(join(dir, "settings.json"));
  blockAgyBinding(resolveAgyAuth(env), join(dir, "data", "agy-access"));
  for (const command of ["/usage", "/quota", "/credits"] as AgyUsageCommand[]) {
    expect(await runAgyUsageCommand(command, {}, deps)).toMatchObject({ status: "not-measurable", reason: "unavailable" });
  }
  expect(fake.spawns).toHaveLength(0);
});

test("spätes Ergebnis nach Kontowechsel wird verworfen", async () => {
  fake.next({ hang: true }); const binding = currentAgyUsageBinding(env)!;
  const pending = runAgyUsageCommand("/usage", { binding }, deps);
  await until(() => fake.spawns.length === 1); env.AGY_ACCOUNT_EMAIL = "fixture@example.invalid";
  fake.finish(); expect(await pending).toMatchObject({ status: "not-measurable", reason: "stale-context" });
});

test("Kontosperre aus der Statusprobe bleibt dauerhaft, auch nach fehlender Ausgabe gibt es keinen Neustart", async () => {
  fake.next({ stderr: 'AGY_ERROR: {"tybo_synthetic_access":{"version":1,"state":"account_blocked"}}', exitCode: 3 });
  expect(await runAgyUsageCommand("/usage", {}, deps)).toMatchObject({ status: "failed", reason: "account-blocked" });
  expect(readAgyBindingAccess(resolveAgyAuth(env), join(dir, "data", "agy-access"))).toMatchObject({ state: "blocked" });
  fake.next({ stdout: "" });
  expect(await runAgyUsageCommand("/usage", {}, deps)).toMatchObject({ status: "not-measurable", reason: "unavailable" });
  expect(fake.spawns).toHaveLength(1);
});
