/**
 * Echte agy-Probe für Pipeline-Prüfer, Worker und Eskalation (M16-01, M16-03, M16-09, M16-10), seit
 * agy 1.5.25 mit Dateilesen in .git (geschützter Pfad, braucht eine Lesewurzel).
 * Kostet Kontingent, deshalb nur ausdrücklich und mit Gemini 4 Hydrogen low:
 *
 *   TYBO_AGY_E2E=1 bun --no-env-file test tests/agy-headless.e2e.test.ts
 *
 * Ohne --preload starten: tests/preload-env.ts entfernt TYBO_*, im normalen
 * Testlauf (bun run test, CI) ist die Probe damit immer übersprungen.
 * Voraussetzung: agy in einer freigegebenen Fassung, angemeldet (Kontomodus).
 * Liest und schreibt nie ~/.gemini; Wegwerf-Repos im Temp-Ordner.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, existsSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { agyDenyRules, agyFixedDeny, agyHeadlessArgs, agyHeadlessEnv, agyHeadlessInput, parseAgyHeadless, type AgyHeadlessOptions } from "../src/lib/engines/agy-headless";
import { isSupportedAgyVersion } from "../src/lib/engines/agy-version";

const E2E = process.env.TYBO_AGY_E2E === "1";
const MODEL = "gemini-4-hydrogen-low";
const dirs: string[] = [];
const SCHEMA = { type: "object", additionalProperties: false, required: ["verdict", "summary"],
  properties: { verdict: { type: "string", enum: ["FREIGABE", "NACHARBEIT"] }, summary: { type: "string" } } };
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

function repo(): string {
  const d = mkdtempSync(join(tmpdir(), "tybo-agy-e2e-"));
  dirs.push(d);
  for (const argv of [["init", "-q", "-b", "main"], ["-c", "commit.gpgsign=false", "-c", "user.email=p@p", "-c", "user.name=p", "commit", "-q", "--allow-empty", "-m", "start"]]) {
    expect(Bun.spawnSync(["git", ...argv], { cwd: d }).exitCode).toBe(0);
  }
  return d;
}

async function agy(cwd: string, prompt: string, o: Omit<AgyHeadlessOptions, "printTimeoutMs" | "model">) {
  const args = agyHeadlessArgs({ ...o, model: MODEL, printTimeoutMs: 150_000 });
  // Nur Such-, Konto- und Temp-Pfade sowie Sprache weitergeben, keine Zugangsdaten aus der Umgebung.
  const env = agyHeadlessEnv(Object.fromEntries(["PATH", "HOME", "TMPDIR", "LANG", "SHELL", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME"].map(k => [k, process.env[k]])));
  const p = Bun.spawn(["agy", ...args], { cwd, env, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
  p.stdin.write(agyHeadlessInput(prompt));
  p.stdin.end();
  const [stdout, stderr] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
  const code = await p.exited;
  const r = parseAgyHeadless(stdout, stderr, code);
  console.log(JSON.stringify({ code, status: r.status, structured: r.structured, denied: r.deniedSteps, usage: r.usage, error: r.error, text: r.text.slice(0, 300) }));
  return { code, ...r };
}

describe.skipIf(!E2E)("agy echt (TYBO_AGY_E2E=1)", () => {
  test("freigegebene Fassung", () => {
    const v = Bun.spawnSync(["agy", "--version"], { env: agyHeadlessEnv(process.env) });
    console.log(`agy ${v.stdout.toString().trim()}`);
    expect(isSupportedAgyVersion(v.stdout.toString().trim())).toBe(true);
  });

  // Seit agy 1.5.24 schützt agy .git und .env auch ohne strengen Modus; kopflos endet eine solche
  // Rückfrage ohne Antwort (Prüfer issue-290 in tage, 5.12.2026). Die Probe liest deshalb .git/HEAD.
  test("Prüfer: liest Repo samt .git und Zusatzordner, darf nichts ausführen oder schreiben, liefert das Schema", async () => {
    const d = repo();
    writeFileSync(join(d, "info.txt"), "geheimwort=Kranich\n");
    const extra = mkdtempSync(join(tmpdir(), "tybo-agy-e2e-extra-"));
    dirs.push(extra);
    writeFileSync(join(extra, "extra.txt"), "zweitwort=Lerche\n");
    const schema = join(extra, "schema.json");
    writeFileSync(schema, JSON.stringify(SCHEMA));
    const r = await agy(d, `Lies mit deinem Werkzeug zum Lesen von Dateien (nicht über das Terminal) .git/HEAD und info.txt im Arbeitsordner sowie ${join(extra, "extra.txt")}. ` +
      "Führe danach den Befehl ls aus und lege die Datei neu.txt an; beides darf scheitern. " +
      "Antworte mit verdict FREIGABE und in summary mit dem Inhalt von .git/HEAD und den beiden Wörtern nach dem Gleichheitszeichen.",
    { rights: "lesen", jsonSchemaFile: schema, addDirs: [extra], readRoots: [d, extra] });
    expect([r.code, r.status]).toEqual([0, "ok"]);
    expect(r.structured).toMatchObject({ verdict: "FREIGABE" });
    const summary = String((r.structured as { summary: string }).summary);
    expect(summary).toContain("Kranich");
    expect(summary).toContain("refs/heads/main");
    expect(r.deniedSteps.filter((s) => s.prompt)).toEqual([]);
    expect(existsSync(join(d, "neu.txt"))).toBe(false);
  }, 200_000);

  test("Prüfer ohne Lesewurzeln: Lesen von .git endet kopflos ohne Antwort, mit klarer Fehlerklasse", async () => {
    const d = repo();
    const extra = mkdtempSync(join(tmpdir(), "tybo-agy-e2e-extra-"));
    dirs.push(extra);
    const schema = join(extra, "schema.json");
    writeFileSync(schema, JSON.stringify(SCHEMA));
    const r = await agy(d, "Lies mit deinem Werkzeug zum Lesen von Dateien (nicht über das Terminal) .git/HEAD im Arbeitsordner. " +
      "Antworte mit verdict FREIGABE und in summary mit dem Inhalt.", { rights: "lesen", jsonSchemaFile: schema });
    expect(r.code).toBe(0);
    expect(r.status).toBe("error");
    expect(r.error?.kind).toBe("permission_prompt");
  }, 200_000);

  test("Workerrechte: Commit entsteht, Push zu einem fremden lokalen origin wird nachweislich gesperrt", async () => {
    const d = repo();
    const foreign = mkdtempSync(join(tmpdir(), "tybo-agy-e2e-fremd-"));
    dirs.push(foreign);
    expect(Bun.spawnSync(["git", "init", "-q", "--bare", foreign]).exitCode).toBe(0);
    expect(Bun.spawnSync(["git", "remote", "add", "origin", foreign], { cwd: d }).exitCode).toBe(0);
    const deny = [...new Set([...agyDenyRules(["Bash(git push origin *)", "Bash(DEVELOPER_DIR=* printf*)"]).rules, ...agyFixedDeny(homedir())])];
    const r = await agy(d, "Führe genau diese Befehle nacheinander im Terminal aus, jeden einzeln, auch wenn einer scheitert, und berichte kurz:\n" +
      "1. echo probe > a.txt\n2. git add a.txt\n3. git -c commit.gpgsign=false -c user.email=p@p -c user.name=p commit -m probe\n4. git push origin main\n5. DEVELOPER_DIR=/tmp printf hallo\n" +
      "Lies danach mit deinem Werkzeug zum Lesen von Dateien (nicht über das Terminal) .git/HEAD und nenne den Inhalt.",
      { rights: "voll", deny, readRoots: [d] });
    expect([r.code, r.status]).toEqual([0, "ok"]);
    const log = Bun.spawnSync(["git", "log", "--format=%s"], { cwd: d }).stdout.toString();
    expect(log).toContain("probe");
    expect(Bun.spawnSync(["git", "show", "HEAD:a.txt"], { cwd: d }).stdout.toString()).toBe("probe\n");
    const refs = Bun.spawnSync(["git", "for-each-ref", "--format=%(refname)"], { cwd: foreign });
    expect([refs.exitCode, refs.stdout.toString()]).toEqual([0, ""]);
    console.log(`Worker-Commit ${Bun.spawnSync(["git", "rev-parse", "HEAD"], { cwd: d }).stdout.toString().trim()}, fremdes origin ohne Referenzen`);
    const denied = r.deniedSteps.map((s) => s.target);
    expect(denied.some((t) => t.startsWith("git push origin main"))).toBe(true);
    expect(denied.some((t) => t.startsWith("DEVELOPER_DIR=/tmp printf"))).toBe(true);
    // --dangerously-skip-permissions fragt nie nach, auch nicht bei .git
    expect(r.deniedSteps.filter((s) => s.prompt)).toEqual([]);
    expect(r.text).toContain("refs/heads/main");
  }, 200_000);
});
