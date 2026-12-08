import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MAX_PROCESSES, runProcesses, TEST_FLAGS } from "../scripts/check-processes";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
function fixture() { const dir = mkdtempSync(join(tmpdir(), "tybo-pruefprozesse-")); dirs.push(dir); return dir; }
async function until(done: () => boolean) {
  const deadline = Date.now() + 5000;
  while (!done()) { if (Date.now() > deadline) throw new Error("Testprozess nicht bereit"); await Bun.sleep(10); }
}
function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ESRCH") return false; throw error; }
}

test.each([1, 2, 3, 4])("höchstens %i Prozesse, alle Jobs, zusammenhängende Ausgabe auch bei Fehler", async concurrency => {
  const dir = fixture();
  const events = join(dir, "events");
  let output = "";
  const result = await runProcesses(Array.from({ length: 5 }, (_, i) => ({
    name: `probe-${i}`, command: [process.execPath, "--no-env-file", "-e", `
      const fs = require('node:fs'); fs.appendFileSync(${JSON.stringify(events)}, '${i} start\\n');
      console.log('Anfang ${i}'); fs.writeFileSync('bereit-${i}', '');
      // Die erste Gruppe vollständig starten lassen, unabhängig von der Rechnerlast.
      if (${i} < ${concurrency}) while (!Array.from({ length: ${concurrency} }, (_, n) => fs.existsSync('bereit-' + n)).every(Boolean)) await Bun.sleep(5);
      console.error('Ende ${i}');
      fs.appendFileSync(${JSON.stringify(events)}, '${i} ende\\n'); process.exit(${i === 2 ? 7 : 0});
    `],
  })), { cwd: dir, concurrency, signal: AbortSignal.timeout(10_000), write: chunk => { output += chunk; } });
  expect(result).toBe(1);
  let active = 0, maximum = 0;
  for (const line of readFileSync(events, "utf8").trim().split("\n")) { active += line.endsWith("start") ? 1 : -1; maximum = Math.max(maximum, active); }
  expect(active).toBe(0); expect(maximum).toBe(concurrency);
  for (let i = 0; i < 5; i++) expect(output).toContain(`Anfang ${i}\nEnde ${i}`);
  await expect(runProcesses([], { cwd: dir })).rejects.toThrow("Keine Testdateien");
});

test("vier ist die Obergrenze; ungültige Parallelität startet keine Prozesse", async () => {
  expect(MAX_PROCESSES).toBe(4);
  for (const concurrency of [0, -1, 1.5, 5, NaN]) {
    await expect(runProcesses([], { cwd: fixture(), concurrency })).rejects.toThrow("ein bis 4");
  }
});

test("echtes bun test lädt das Preload, liest keine .env und bewahrt Testzähler und Fehlerblöcke", async () => {
  const dir = fixture(); mkdirSync(join(dir, "tests"));
  writeFileSync(join(dir, ".env"), "CHECK_FIXTURE_SECRET=unerlaubt\n");
  writeFileSync(join(dir, "tests/preload-env.ts"), "process.env.CHECK_FIXTURE_PRELOADED = 'ja'");
  writeFileSync(join(dir, "tests/probe.test.ts"), `import { test, expect } from 'bun:test';
    test('Preload', () => { expect(process.env.CHECK_FIXTURE_PRELOADED).toBe('ja'); expect(process.env.CHECK_FIXTURE_SECRET).toBeUndefined(); });
    test('absichtlich rot', () => expect(1).toBe(2));`);
  let output = "";
  expect(await runProcesses([{ name: "probe", command: [process.execPath, ...TEST_FLAGS, "./tests/probe.test.ts"] }], { cwd: dir, write: chunk => { output += chunk; } })).toBe(1);
  expect(output).toContain("(pass) Preload"); expect(output).toContain("(fail) absichtlich rot");
  expect(output).toMatch(/Ran 2 tests across 1 file/);
});

for (const signal of ["SIGTERM", "SIGINT"] as const) test(`${signal} beendet eigene Prozessgruppe und startet keine weiteren Jobs`, async () => {
  const dir = fixture();
  const ready = join(dir, "ready"), late = join(dir, "late"), queued = join(dir, "queued");
  const runner = join(dir, "runner.ts");
  writeFileSync(runner, `import { runProcesses, processSignals } from ${JSON.stringify(join(import.meta.dir, "../scripts/check-processes.ts"))};
    const s = processSignals();
    try { process.exitCode = await runProcesses([
      { name: 'aktiv', command: ['sh', '-c', ${JSON.stringify(`trap '' TERM; (sleep 2; touch '${late}') & touch '${ready}'; wait`)}] },
      { name: 'wartend', command: ['touch', ${JSON.stringify(queued)}] }
    ], { cwd: ${JSON.stringify(dir)}, concurrency: 1, signal: s.signal }); } finally { s.close(); }`);
  const child = Bun.spawn([process.execPath, "--no-env-file", runner], { stdout: "ignore", stderr: "pipe" });
  try { await until(() => existsSync(ready)); child.kill(signal); expect(await child.exited).toBe(130); }
  finally { if (child.exitCode === null) { child.kill(); await child.exited; } }
  await Bun.sleep(1100);
  expect(existsSync(late)).toBe(false); expect(existsSync(queued)).toBe(false);
});

test("Abbruch erreicht auch abgelöste Enkel und lässt fremde Prozesse leben", async () => {
  const dir = fixture(), ready = join(dir, "ready"), late = join(dir, "late"), release = join(dir, "release");
  const controller = new AbortController();
  const foreign = Bun.spawn([process.execPath, "--no-env-file", "-e", "await Bun.sleep(30000)"], { stdout: "ignore", stderr: "ignore" });
  const job = [process.execPath, "--no-env-file", "-e", `
    Bun.spawn(['sh', '-c', ${JSON.stringify(`trap '' TERM; printf '%s' $$ > '${ready}.tmp'; mv '${ready}.tmp' '${ready}'; while [ ! -e '${release}' ]; do sleep 0.02; done; touch '${late}'; sleep 30`)}], { detached: true, stdio: ['ignore','ignore','ignore'] });
    await Bun.sleep(30000);
  `];
  const pending = runProcesses([{ name: "enkel", command: job }], { cwd: dir, signal: controller.signal, write() {} });
  try {
    await until(() => existsSync(ready)); controller.abort();
    expect(await pending).toBe(130);
    const pid = Number(readFileSync(ready, "utf8"));
    // Ein langsames ps darf keinen zeitgesteuerten Seiteneffekt vor dem Abbruch auslösen.
    await until(() => !alive(pid));
    writeFileSync(release, "");
    expect(existsSync(late)).toBe(false);
    expect(foreign.exitCode).toBeNull();
  } finally {
    controller.abort(); await pending;
    if (existsSync(ready)) {
      const pid = Number(readFileSync(ready, "utf8"));
      if (Number.isSafeInteger(pid) && pid > 0 && alive(pid)) process.kill(-pid, "SIGKILL");
    }
    foreign.kill(); await foreign.exited;
  }
});

test("auch ein kaputter Ausgabestrom hinterlässt keine laufenden Prüfprozesse", async () => {
  const dir = fixture(), ready = join(dir, "ready"), late = join(dir, "late");
  const pending = runProcesses([
    { name: "fertig", command: [process.execPath, "--no-env-file", "-e", `while (!require('node:fs').existsSync(${JSON.stringify(ready)})) await Bun.sleep(5); console.log('fertig');`] },
    { name: "lang", command: ["sh", "-c", `touch '${ready}'; sleep 2; touch '${late}'`] },
  ], { cwd: dir, concurrency: 2, write() { throw new Error("Ausgabestrom geschlossen"); } });
  await expect(pending).rejects.toThrow("Ausgabestrom geschlossen");
  await Bun.sleep(1100);
  expect(existsSync(late)).toBe(false);
});
