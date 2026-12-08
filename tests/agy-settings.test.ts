import { createAgyStream } from "../src/lib/engines/agy-stream";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AGY_SETTINGS_CONFLICT, AGY_SETTINGS_UNREADABLE, agyAccountSettingsProblem } from "../src/lib/engines/agy-access";
import { captureAgyStartContext, createAgyEngine, prepareAgyStart } from "../src/lib/engines/agy";
import { ag, installAgyFake, type AgyFake } from "./agy-fixture";

let dir: string, home: string, cwd: string, global: string, local: string;
let fake: AgyFake | undefined;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "agy-settings-")); home = join(dir, "home"); cwd = join(dir, "project");
  mkdirSync(join(home, ".gemini", "antigravity-cli"), { recursive: true }); mkdirSync(cwd);
  global = join(home, ".gemini", "antigravity-cli", "settings.json"); local = join(cwd, "settings.json");
});
afterEach(() => { fake?.restore(); fake = undefined; rmSync(dir, { recursive: true, force: true }); });
const request = () => ({ prompt: "Test", model: "gemini-4-neon", cwd, streaming: false, timeoutMs: 1000 });

for (const location of ["global", "local"]) for (const settings of [
  { modelProvider: "gemini" }, { useG1Credits: true }, { modelProvider: "gemini", useG1Credits: true },
  { modelProvider: "unbekannter-anbieter" }, { modelProvider: null }, { useG1Credits: "false" },
]) test(`${location}: widersprechende Einstellungen blockieren vor Spawn und bleiben unverändert (${JSON.stringify(settings)})`, async () => {
  const path = location === "global" ? global : local;
  const text = JSON.stringify(settings); writeFileSync(path, text);
  const before = statSync(path).mtimeMs;
  expect(agyAccountSettingsProblem(home, cwd)).toBe(AGY_SETTINGS_CONFLICT);
  fake = installAgyFake({ env: Object.freeze({ HOME: home, AGY_AUTH: "account", GEMINI_API_KEY: "fiktiver-schluessel" }) });
  fake.runtime.release = { apiKey: true, account: true };
  fake.runtime.adapter = { prepare: prepareAgyStart, createStream: createAgyStream };
  expect(await createAgyEngine().run(request())).toMatchObject({ isError: true, errorKind: "auth", text: AGY_SETTINGS_CONFLICT });
  expect(fake.modelSpawns).toHaveLength(0);
  expect(readFileSync(path, "utf8")).toBe(text); expect(statSync(path).mtimeMs).toBe(before);
});

test("fehlende oder kompatible Dateien: nur sitzungsbezogene Kontowerte, keine Änderungen", () => {
  expect(agyAccountSettingsProblem(home, cwd)).toBeUndefined();
  writeFileSync(global, '{"modelProvider":"","useG1Credits":false,"unrelated":"bleibt"}');
  writeFileSync(local, "{}");
  const before = [readFileSync(global, "utf8"), readFileSync(local, "utf8")];
  const context = captureAgyStartContext(request(), { HOME: home, AGY_AUTH: "account" });
  expect(context.settingsArgs).toEqual(["--settings", '{"modelProvider":"","useG1Credits":false}']);
  expect([readFileSync(global, "utf8"), readFileSync(local, "utf8")]).toEqual(before);
});

test("Schlüsselmodus überschreibt den Anbieter pro Lauf, ohne gespeicherte Dateien zu verändern", async () => {
  writeFileSync(global, '{"modelProvider":"","useG1Credits":true}');
  writeFileSync(local, '{"modelProvider":"anderer-anbieter"}');
  const before = [readFileSync(global, "utf8"), readFileSync(local, "utf8")];
  fake = installAgyFake({ env: { HOME: home, AGY_AUTH: "apiKey", GEMINI_API_KEY: "fiktiver-schluessel" } });
  fake.runtime.release = { apiKey: true, account: true };
  fake.runtime.adapter = { prepare: prepareAgyStart, createStream: createAgyStream };
  fake.next({ events: ag.reply("Antwort") });
  expect((await createAgyEngine().run(request())).isError).toBe(false);
  const args = fake.modelSpawns[0].cmd;
  expect(args[args.indexOf("--settings") + 1]).toBe('{"modelProvider":"gemini","useG1Credits":false}');
  expect([readFileSync(global, "utf8"), readFileSync(local, "utf8")]).toEqual(before);
});

for (const text of ["", "{synthetischer-privatmarker", "null", "[]", '"text"', " ".repeat(262_145)]) {
  test("defekte oder übergroße Einstellungen bleiben gesperrt, ohne Inhalt im Fehler", () => {
    writeFileSync(global, text);
    expect(agyAccountSettingsProblem(home, cwd)).toBe(AGY_SETTINGS_UNREADABLE);
  });
}

test("unlesbare Datei, Ordner und Link werden nicht als fehlende Einstellungen behandelt", () => {
  writeFileSync(global, "{}"); chmodSync(global, 0);
  expect(agyAccountSettingsProblem(home, cwd)).toBe(AGY_SETTINGS_UNREADABLE);
  chmodSync(global, 0o600); rmSync(global); mkdirSync(global);
  expect(agyAccountSettingsProblem(home, cwd)).toBe(AGY_SETTINGS_UNREADABLE);
  rmSync(global, { recursive: true }); symlinkSync(join(dir, "unbekannt"), global);
  expect(agyAccountSettingsProblem(home, cwd)).toBe(AGY_SETTINGS_UNREADABLE);
});

test("gelesen werden nur die beiden Settings-Dateien; Fehler geben keine Pfade oder Inhalte aus", () => {
  const paths: string[] = [];
  expect(agyAccountSettingsProblem(home, cwd, path => { paths.push(path); return undefined; })).toBeUndefined();
  expect(paths).toEqual([global, local]);
  expect(agyAccountSettingsProblem(home, cwd, () => { throw new Error("synthetischer-privatmarker"); })).toBe(AGY_SETTINGS_UNREADABLE);
  expect(agyAccountSettingsProblem("", cwd)).toBe(AGY_SETTINGS_UNREADABLE);
  expect(agyAccountSettingsProblem(home, "relativ")).toBe(AGY_SETTINGS_UNREADABLE);
});
