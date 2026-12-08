import { createAgyStream } from "../src/lib/engines/agy-stream";
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AGY_START_BLOCKED, createAgyEngine, prepareAgyStart } from "../src/lib/engines/agy";
import { checkEngine } from "../src/lib/engines/check";
import { installAgyFake, type AgyFake } from "./agy-fixture";

let fake: AgyFake | undefined;
const dirs: string[] = [];
afterEach(() => { fake?.restore(); fake = undefined; for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

for (const syntheticAccount of [false, true]) for (const keyPresent of [false, true]) {
  test(`Kontostart: Versionsprobe vor jedem Modellprozess, synthetische Kontodaten=${syntheticAccount}, Schlüssel=${keyPresent}`, async () => {
    const dir = mkdtempSync(join(tmpdir(), "agy-gate-")); dirs.push(dir);
    const home = join(dir, "home"); const cwd = join(dir, "project"); mkdirSync(home); mkdirSync(cwd);
    // Kein behaupteter CLI-Speicherpfad. Dies ist nur ein fremdes, ungelesenes Testdatum.
    if (syntheticAccount) writeFileSync(join(home, "synthetische-kontodaten.json"), JSON.stringify({ email: "pilot@example.test", plan_tier: "ultra" }));
    const env = Object.freeze({ HOME: home, AGY_AUTH: "account", AGY_ACCOUNT_EMAIL: "pilot@example.test",
      ...(keyPresent ? { GEMINI_API_KEY: "fiktiver-schluessel", TYBO_SUBPROCESS_ENV_ALLOW: "GEMINI_API_KEY" } : {}) });
    fake = installAgyFake({ env });
    const started: string[][] = [];
    fake.runtime.spawn = ((options: { cmd: string[] }) => { started.push(options.cmd); throw new Error("Kein Prozess erlaubt"); }) as unknown as typeof fake.runtime.spawn;
    const request = { prompt: "Test", cwd, streaming: false, timeoutMs: 1000 };
    // Ohne Produktivadapter: kein Prozess, auch keine Versionsprobe.
    expect((await createAgyEngine().run(request)).text).toBe(AGY_START_BLOCKED);
    expect(started).toHaveLength(0);
    fake.runtime.release = { apiKey: true, account: true };
    fake.runtime.adapter = { prepare: prepareAgyStart, createStream: createAgyStream };
    for (const streaming of [false, true]) for (const resumeSessionId of [undefined, "synthetische-session"]) {
      expect(await createAgyEngine().run({ ...request, streaming, resumeSessionId }))
        .toMatchObject({ isError: true, modelStarted: false });
    }
    // Freigegeben: Der Kontomodus prüft wie apiKey zuerst die Version; scheitert sie, startet kein Modell.
    expect(started.length).toBeGreaterThan(0);
    expect(started.every(cmd => cmd.at(-1) === "--version")).toBe(true);
    for (let i = 0; i < 2; i++) expect((await checkEngine("agy")).loggedIn).toBe(false);
  });
}
