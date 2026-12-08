/** Nur synthetische Schlüssel und Prozessattrappen; kein Anmeldeversuch. */
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AGY_KEY_REJECTED, AGY_KEY_STATUS_UNREADABLE, getAgyAccessStatus, recordAgyKeyStatus } from "../src/lib/engines/agy-access";
import { agyAuthCacheKey } from "../src/lib/engines/agy-auth";
import { agyKeyText } from "../src/lib/engines/agy-status";
import { createAgyEngine } from "../src/lib/engines/agy";
import { checkEngine } from "../src/lib/engines/check";
import { checkEngineLine } from "../src/lib/health/engine";
import { cleanEngineMessage } from "../src/web/engines";
import { ag, enableAgyRun, installAgyFake, type AgyFake } from "./agy-fixture";
import { until } from "./codex-fixture";

let fake: AgyFake | undefined;
const dirs: string[] = [];
afterEach(() => { fake?.restore(); fake = undefined; for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "agy-key-status-")); dirs.push(root);
  const env = { AGY_AUTH: "apiKey", HOME: join(root, "home"), GEMINI_API_KEY: "synthetischer-privater-schluessel-859" };
  const uid = 4242;
  const directory = join(root, "data", "agy-key-status");
  const status = () => getAgyAccessStatus(env, root, { uid, accessDirectory: join(root, "data", "agy-access") });
  const request = { prompt: "Test", model: "gemini-4-neon", cwd: root, timeoutMs: 1000, streaming: false };
  fake = installAgyFake({ env, projectRoot: root, uid });
  return { root, env, uid, directory, status, request };
}

test("Versionsprüfung bestätigt keinen Schlüssel und schreibt keinen Merker", async () => {
  const f = fixture();
  const status = await checkEngine("agy");
  expect(status).toMatchObject({ installed: true, loggedIn: false, loginUnknown: true, agy: { keyState: "set", ready: false } });
  expect(agyKeyText(f.status())).toContain("Gültigkeit nicht geprüft");
  expect(agyKeyText(f.status())).toContain("kein Gültigkeitsnachweis");
  expect(existsSync(f.directory)).toBe(false);
  expect(fake!.spawns.map(s => s.cmd)).toEqual([["agy", "--version"]]);
});

test.each(["API_KEY_INVALID", "UNAUTHENTICATED"])("gestarteter Lauf mit %s speichert nur Hash und Zustand, alle Statusansichten übernehmen ihn", async reason => {
  const f = fixture(); enableAgyRun(fake!);
  fake!.next({ stderr: `AGY_ERROR: ${JSON.stringify({ reason, status: reason })}`, exitCode: 3 });
  expect(await createAgyEngine().run(f.request)).toMatchObject({ isError: true, errorKind: "auth" });
  expect(f.status()).toMatchObject({ keyState: "rejected", message: AGY_KEY_REJECTED, ready: false });
  const file = join(f.directory, `${agyAuthCacheKey(f.env, f.uid)}.json`);
  const saved = readFileSync(file, "utf8");
  expect(JSON.parse(saved)).toEqual({ format: 1, cacheKey: agyAuthCacheKey(f.env, f.uid), state: "rejected" });
  for (const privateValue of [f.env.GEMINI_API_KEY, f.env.HOME, reason]) expect(saved).not.toContain(privateValue);
  expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(statSync(f.directory).mode & 0o777).toBe(0o700);
  const status = await checkEngine("agy");
  expect(status.message).toBe(AGY_KEY_REJECTED);
  expect(cleanEngineMessage({ ...status, label: "agy" })).toBe(AGY_KEY_REJECTED);
  const health = await checkEngineLine(true, { standard: async () => ({ engine: "agy", source: "settings" }),
    check: async () => status, probeClaude: async () => { throw new Error("Kein Modelltest"); } });
  expect(health.detail).toContain(AGY_KEY_REJECTED);
  expect(health.hint).toContain("Schritt Suche oder Sprache");
  const original = f.env.GEMINI_API_KEY;
  f.env.GEMINI_API_KEY = "neuer-synthetischer-schluessel";
  expect(f.status()).toMatchObject({ keyState: "set", ready: true });
  expect(f.status().message).toBeUndefined();
  f.env.GEMINI_API_KEY = original;
  expect(f.status().keyState).toBe("rejected");
  const count = fake!.spawns.length;
  expect(await createAgyEngine().run(f.request)).toMatchObject({ isError: true, text: AGY_KEY_REJECTED });
  expect(fake!.spawns).toHaveLength(count);
  expect(recordAgyKeyStatus(agyAuthCacheKey(f.env, f.uid), "used", f.directory)).toBe(true);
  expect(f.status().keyState).toBe("rejected");
  f.env.GEMINI_API_KEY = "neuer-synthetischer-schluessel";
  fake!.next({ events: ag.reply("Testantwort") });
  expect((await createAgyEngine().run(f.request)).isError).toBe(false);
  expect(f.status().keyState).toBe("confirmed");
  expect(agyKeyText(f.status())).toContain("vom Anbieter bestätigt");
});

test("Ablehnung bindet sich an den eingefrorenen Schlüssel des Laufs, nicht an spätere Eingaben", async () => {
  const f = fixture(); enableAgyRun(fake!);
  fake!.next({ hang: true, stderr: 'AGY_ERROR: {"reason":"API_KEY_INVALID"}' });
  const running = createAgyEngine().run(f.request);
  await until(() => fake!.spawns.some(s => s.cmd.includes("--fake-turn")));
  const original = f.env.GEMINI_API_KEY;
  f.env.GEMINI_API_KEY = "zweiter-synthetischer-schluessel";
  fake!.finish(3);
  expect((await running).errorKind).toBe("auth");
  expect(f.status().keyState).toBe("set");
  f.env.GEMINI_API_KEY = original;
  expect(f.status().keyState).toBe("rejected");
});

test("Startsperre, fehlender Prozess, Berechtigungs- und Quotenfehler sind keine Schlüsselablehnung", async () => {
  const f = fixture();
  expect((await createAgyEngine().run(f.request)).isError).toBe(true);
  expect(existsSync(f.directory)).toBe(false);
  enableAgyRun(fake!);
  for (const run of [{ throws: "synthetisch", throwsCode: "ENOENT" },
    { stderr: 'AGY_ERROR: {"status":"PERMISSION_DENIED"}', exitCode: 3 },
    { stderr: 'AGY_ERROR: {"reason":"QUOTA_EXHAUSTED"}', exitCode: 3 }]) {
    fake!.next(run);
    expect((await createAgyEngine().run(f.request)).isError).toBe(true);
    expect(existsSync(f.directory)).toBe(false);
    expect(f.status().keyState).toBe("set");
  }
});

test("beschädigte oder verlinkte Merker werden nicht übergangen und nicht überschrieben", () => {
  const f = fixture(); const key = agyAuthCacheKey(f.env, f.uid);
  expect(recordAgyKeyStatus(key, "rejected", f.directory)).toBe(true);
  const file = join(f.directory, `${key}.json`);
  writeFileSync(file, "defekt");
  expect(f.status().message).toBe(AGY_KEY_STATUS_UNREADABLE);
  expect(recordAgyKeyStatus(key, "used", f.directory)).toBe(false);
  expect(readFileSync(file, "utf8")).toBe("defekt");
  f.env.GEMINI_API_KEY = "weiterer-synthetischer-schluessel";
  const other = join(f.directory, `${agyAuthCacheKey(f.env, f.uid)}.json`);
  symlinkSync(file, other);
  expect(f.status().message).toBe(AGY_KEY_STATUS_UNREADABLE);
  expect(recordAgyKeyStatus(agyAuthCacheKey(f.env, f.uid), "used", f.directory)).toBe(false);
  expect(readdirSync(f.directory)).toHaveLength(2);
  f.env.AGY_AUTH = "account";
  expect(f.status().keyState).toBeUndefined();
  // Kontomodus ist lokal bereit und meldet nichts über den Schlüssel.
  expect(f.status().message ?? "").not.toContain("Schlüssel");
});
