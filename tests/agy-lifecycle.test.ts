import { afterEach, beforeEach, expect, test } from "bun:test";
import { AGY_RESULT_WAIT_MS, AGY_SHORT_CALL_TIMEOUT_MS, AGY_STOP_WAIT_MS, agyEnv, captureAgyStartContext, checkAgyVersion, createAgyEngine, runAgyShortCall } from "../src/lib/engines/agy";
import { abortEngineCalls, registeredEngineCallCount } from "../src/lib/engines/calls";
import type { EngineRequest } from "../src/lib/engines/types";
import { ag, enableAgyRun, installAgyFake, type AgyFake } from "./agy-fixture";
import { until } from "./codex-fixture";
import { runCancelable } from "../src/lib/execution-context";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

let fake: AgyFake;
const directories: string[] = [];
beforeEach(async () => { fake = installAgyFake(); enableAgyRun(fake); await checkAgyVersion(); });
afterEach(() => { fake.restore(); for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const request = (extra: Partial<EngineRequest> = {}): EngineRequest => ({
  prompt: "Test", model: "gemini-4-neon", cwd: "/fake/project", streaming: true, timeoutMs: 60_000, abortKey: "agy-849", ...extra,
});
const flush = () => new Promise(resolve => setImmediate(resolve));

for (const auth of ["apiKey", "account"] as const) {
  for (const cause of ["abort", "total", "idle"] as const) test(`${auth}: ${cause} wartet nach SIGKILL auf den eigenen Gruppen-Endnachweis`, async () => {
    enableAgyRun(fake, auth === "account" ? { auth, billing: "subscription" } : { auth, billing: "usage" });
    // Seit der Freigabe prüft auch der Kontomodus die Version; vorab erledigen, damit der Modellstart sofort folgt.
    await checkAgyVersion();
    let confirmEnd!: (remaining: number) => void;
    fake.runtime.groupAlive = () => true;
    fake.runtime.waitForExit = async (_proc, ms) => {
      expect(ms).toBe(2_000);
      return new Promise(resolve => { confirmEnd = resolve; });
    };
    fake.next({ events: [ag.init("agy-session")], hang: true, ignoreSigint: true });
    let completed = false;
    const running = createAgyEngine().run(request({ timeoutMs: cause === "total" ? 100 : 60_000,
      idleTimeoutMs: cause === "idle" ? 100 : undefined })).then(result => { completed = true; return result; });
    await flush();
    if (cause === "abort") abortEngineCalls("agy-849"); else fake.advance(100);
    fake.advance(AGY_STOP_WAIT_MS);
    await until(() => !!confirmEnd);
    expect(completed).toBe(false);
    expect(registeredEngineCallCount()).toBe(1);
    expect(fake.signals).toEqual(["SIGINT", "SIGKILL"]);
    confirmEnd(0);
    expect(await running).toMatchObject({ isError: true, accounting: { auth },
      ...(cause === "abort" ? { aborted: true } : { timedOut: true, timeoutKind: cause }) });
    expect(fake.modelSpawns).toHaveLength(1);
    expect(registeredEngineCallCount()).toBe(0);
  });

  for (const stop of [false, true]) test(`${auth}: Kurzlauf ${stop ? "/stop" : "eigene Zehnsekundenfrist"}, kein Login-Wiederanlauf`, async () => {
    enableAgyRun(fake, auth === "account" ? { auth, billing: "subscription" } : { auth, billing: "usage" });
    const context = captureAgyStartContext(request(), fake.runtime.env());
    fake.next({ hang: true, ignoreSigint: true });
    const running = runAgyShortCall({ cmd: ["agy", "--fake-quota"], env: agyEnv(context),
      abortKey: "agy-849", timeoutMs: AGY_SHORT_CALL_TIMEOUT_MS });
    await flush();
    if (stop) abortEngineCalls("agy-849"); else fake.advance(AGY_SHORT_CALL_TIMEOUT_MS);
    fake.advance(AGY_STOP_WAIT_MS);
    expect(await running).toMatchObject({ processEnded: true, aborted: stop, timedOut: !stop });
    expect(fake.signals).toEqual(["SIGINT", "SIGKILL"]);
    expect(fake.modelSpawns.map(call => call.cmd)).toEqual([["agy", "--fake-quota"]]);
    expect(fake.modelSpawns[0].env?.GEMINI_API_KEY).toBe(auth === "apiKey" ? "synthetischer-agy-schluessel" : undefined);
    expect(registeredEngineCallCount()).toBe(0);
    expect(fake.timerCount()).toBe(0);
  });
}

test("Kurzlauf lehnt unbegrenzte und zu lange Fristen vor Spawn ab", async () => {
  for (const timeoutMs of [0, -1, NaN, Infinity, AGY_SHORT_CALL_TIMEOUT_MS + 1]) {
    await expect(runAgyShortCall({ cmd: ["agy", "--fake-quota"], env: {}, timeoutMs })).rejects.toThrow("Kurzlauf-Zeitlimit");
  }
  expect(fake.modelSpawns).toHaveLength(0);
});

for (const point of ["vor Vorbereitung", "nach Vorbereitung", "asynchrone Vorbereitung", "nach Spawn"] as const) {
  test(`/stop ${point}: abgefangener Abbruch, kein weiterer Prozess`, async () => {
    const prepare = fake.runtime.adapter!.prepare;
    if (point === "nach Vorbereitung") fake.runtime.adapter!.prepare = (req, env) => {
      const launch = prepare(req, env); abortEngineCalls("agy-849"); return launch;
    };
    if (point === "asynchrone Vorbereitung") fake.runtime.adapter!.prepare = async (req, env) => {
      const launch = await prepare(req, env); abortEngineCalls("agy-849"); return launch;
    };
    if (point === "nach Spawn") {
      fake.next({ hang: true });
      const spawn = fake.runtime.spawn;
      fake.runtime.spawn = ((...args: Parameters<typeof spawn>) => {
        const proc = spawn(...args); abortEngineCalls("agy-849"); return proc;
      }) as typeof spawn;
    }
    const result = await runCancelable("agy-849", async () => {
      if (point === "vor Vorbereitung") abortEngineCalls("agy-849");
      return createAgyEngine().run(request());
    });
    expect(result).toMatchObject({ aborted: true, isError: true });
    expect(result.errorKind).toBeUndefined();
    expect(fake.modelSpawns).toHaveLength(point === "nach Spawn" ? 1 : 0);
    expect(fake.signals).toEqual(point === "nach Spawn" ? ["SIGINT"] : []);
    expect(registeredEngineCallCount()).toBe(0);
  });
}

test("Print-Frist steht endlich und oberhalb der verbleibenden Gesamtfrist in argv, niemals im Prompt", async () => {
  const prepare = fake.runtime.adapter!.prepare;
  fake.runtime.adapter!.prepare = async (req, env) => {
    const launch = await prepare(req, env); fake.advance(1_250); return launch;
  };
  fake.next({ events: ag.reply("Fertig") });
  expect(await createAgyEngine().run(request({ timeoutMs: 5_500 }))).toMatchObject({ isError: false });
  expect(fake.command()).toEqual(["agy", "--fake-turn", "--print-timeout", "6s"]);
  expect(fake.modelSpawns[0].stdin).toBe("Test");
});

test("während Vorbereitung verbrauchtes Gesamtzeitlimit startet keinen Prozess", async () => {
  const prepare = fake.runtime.adapter!.prepare;
  fake.runtime.adapter!.prepare = (req, env) => { fake.advance(100); return prepare(req, env); };
  expect(await createAgyEngine().run(request({ timeoutMs: 100 }))).toMatchObject({ timedOut: true, timeoutKind: "total",
    lastText: "", steps: [], stoppedAfterMs: 100, idleForMs: 100, tools: { unknown: true } });
  expect(fake.modelSpawns).toHaveLength(0);
});

for (const broken of ["stdin", "stdout", "Session"] as const) test(`Print-Timeout mit Exit 3 hat Vorrang vor Folgefehler ${broken}`, async () => {
  fake.next({ exitCode: 3, stderr: 'AGY_ERROR: {"reason":"print_timeout"}\n',
    ...(broken === "stdin" ? { stdinEndPending: true } : broken === "stdout" ? { stdoutError: "kaputt" } : {
      events: [ag.init("eins"), ag.result("Text", "zwei")],
    }),
  });
  const result = await createAgyEngine().run(request());
  expect(result).toMatchObject({ timedOut: true, isError: true, timeoutKind: "total", tools: { unknown: true } });
  expect(result.errorKind).toBeUndefined();
  expect(fake.modelSpawns).toHaveLength(1);
});

test("Exit 3 ohne Stop-Beleg bleibt sonstiger Fehler oder Anmeldefehler, nie automatisch Quote oder Timeout", async () => {
  for (const stderr of ["", 'AGY_ERROR: {"reason":"API_KEY_INVALID"}']) {
    fake.next({ events: ag.reply("Teiltext"), stderr, exitCode: 3 });
    const result = await createAgyEngine().run(request());
    expect(result.errorKind).toBe(stderr ? "auth" : "other");
    expect(result.timedOut).toBeUndefined();
  }
});

for (const cause of ["abort", "total", "idle"] as const) test(`${cause} vor SUCCESS: genau ein unverändertes Stop-Ergebnis`, async () => {
  fake.next({ events: [ag.init("agy-session")], hang: true, ignoreSigint: true });
  let results = 0;
  const running = createAgyEngine().run(request({ timeoutMs: cause === "total" ? 100 : 60_000,
    idleTimeoutMs: cause === "idle" ? 100 : undefined })).then(result => { results++; return result; });
  await flush();
  if (cause === "abort") abortEngineCalls("agy-849"); else fake.advance(100);
  fake.emit(ag.result("Zu später Erfolg")); fake.finish(0);
  const result = await running;
  expect(result).toMatchObject({ isError: true, text: "", tools: { unknown: true },
    ...(cause === "abort" ? { aborted: true } : { timedOut: true, timeoutKind: cause }) });
  fake.advance(100_000); await flush();
  expect(results).toBe(1);
  expect(fake.modelSpawns).toHaveLength(1);
});

for (const execution of [false, true]) test(`/stop nach Settle während Gruppen-Warten gewinnt gegen SUCCESS (${execution ? "Ausführung" : "Register"})`, async () => {
  let confirmEnd!: (n: number) => void;
  fake.runtime.waitForExit = () => new Promise(resolve => { confirmEnd = resolve; });
  fake.next({ events: ag.reply("Schon abgeschlossen") });
  const start = () => createAgyEngine().run(request());
  const running = execution ? runCancelable("agy-849", start) : start();
  await until(() => !!confirmEnd);
  expect(abortEngineCalls("agy-849")).toBe(1);
  confirmEnd(0);
  expect(await running).toMatchObject({ aborted: true, isError: true, text: "", tools: { unknown: true } });
  expect(registeredEngineCallCount()).toBe(0);
});

test("/stop während des Ergebnis-Nachlaufs kann complete noch überstimmen", async () => {
  fake.next({ events: ag.reply("Fertig"), hang: true, ignoreSigint: true });
  const running = createAgyEngine().run(request({ idleTimeoutMs: 100 }));
  await flush();
  fake.advance(AGY_RESULT_WAIT_MS);
  expect(fake.signals).toEqual(["SIGINT"]);
  abortEngineCalls("agy-849");
  fake.advance(AGY_STOP_WAIT_MS);
  expect(await running).toMatchObject({ aborted: true, isError: true, text: "" });
});

test("vollständiges Ergebnis ersetzt Leerlauf-/Gesamttimer durch begrenzten Nachlauf", async () => {
  fake.next({ events: ag.reply("Fertig"), hang: true, ignoreSigint: true });
  const running = createAgyEngine().run(request({ timeoutMs: 100, idleTimeoutMs: 50 }));
  await flush();
  fake.advance(AGY_RESULT_WAIT_MS + AGY_STOP_WAIT_MS);
  const result = await running;
  expect(result).toMatchObject({ isError: true, aborted: true, tools: { unknown: true } });
  expect(result.timedOut).toBeUndefined();
  expect(fake.timerCount()).toBe(0);
});

test("Ergebnis-Nachlauf verdeckt keine offene stdin-Übergabe oder natürlichen Fehlerexit", async () => {
  for (const input of [true, false]) {
    fake.next({ events: ag.reply("Fertig"), ...(input ? { hang: true, stdinEndPending: true } : {
      exitCode: 3, stderrStream: new ReadableStream<Uint8Array>(),
    }) });
    const running = createAgyEngine().run(request());
    await flush();
    fake.advance(AGY_RESULT_WAIT_MS + AGY_STOP_WAIT_MS);
    expect(await running).toMatchObject(input ? { isError: true, aborted: true } : { isError: true, errorKind: "other" });
  }
});

function cleanupFile(onCleanup: () => void = () => {}) {
  const dir = mkdtempSync(join(tmpdir(), "tybo-agy-cleanup-")); directories.push(dir);
  const file = join(dir, "lauf.tmp");
  const prepare = fake.runtime.adapter!.prepare;
  let calls = 0;
  fake.runtime.adapter!.prepare = async (req, env) => {
    const launch = await prepare(req, env);
    writeFileSync(file, "Testkonfiguration");
    return { ...launch, cleanup: () => { calls++; onCleanup(); rmSync(file); } };
  };
  return { file, calls: () => calls };
}

test("temporäre Datei bleibt bis zur nachgewiesen leeren Gruppe, Cleanup genau einmal", async () => {
  const resource = cleanupFile();
  let confirmEnd!: (n: number) => void;
  fake.runtime.waitForExit = () => new Promise(resolve => { confirmEnd = resolve; });
  fake.next({ events: ag.reply("Fertig") });
  const running = createAgyEngine().run(request());
  await until(() => !!confirmEnd);
  expect(existsSync(resource.file)).toBe(true);
  expect(resource.calls()).toBe(0);
  confirmEnd(0);
  expect(await running).toMatchObject({ isError: false });
  expect(existsSync(resource.file)).toBe(false);
  fake.advance(100_000);
  expect(resource.calls()).toBe(1);
});

for (const failure of ["lebt", "Prüfung wirft"] as const) test(`Endnachweis fehlt (${failure}): Datei bleibt, Ergebnis blockiert Ersatzlauf`, async () => {
  const resource = cleanupFile();
  fake.runtime.groupAlive = () => true;
  fake.runtime.waitForExit = async () => { if (failure === "Prüfung wirft") throw new Error("Testfehler"); return 1; };
  fake.next({ events: ag.reply("Fertig") });
  expect(await createAgyEngine().run(request())).toMatchObject({ isError: true, aborted: true, tools: { unknown: true } });
  expect(existsSync(resource.file)).toBe(true);
  expect(resource.calls()).toBe(0);
  expect(registeredEngineCallCount()).toBe(0);
});

for (const point of ["Spawnfehler", "vor Spawn", "nach Spawn"] as const) test(`Cleanup bei ${point} beachtet den Endnachweis`, async () => {
  const resource = cleanupFile();
  if (point === "vor Spawn") {
    const prepare = fake.runtime.adapter!.prepare;
    fake.runtime.adapter!.prepare = async (req, env) => {
      const launch = await prepare(req, env); abortEngineCalls("agy-849"); return launch;
    };
  } else if (point === "Spawnfehler") fake.next({ throws: "Testfehler", throwsCode: "ENOENT" });
  else {
    fake.next({ hang: true });
    const spawn = fake.runtime.spawn;
    fake.runtime.spawn = ((...args: Parameters<typeof spawn>) => {
      const proc = spawn(...args); abortEngineCalls("agy-849"); return proc;
    }) as typeof spawn;
  }
  const result = await runCancelable("agy-849", () => createAgyEngine().run(request()));
  expect(result).toMatchObject(point === "Spawnfehler" ? { isError: true, errorKind: "not_installed" } : { isError: true, aborted: true });
  expect(existsSync(resource.file)).toBe(false);
  expect(resource.calls()).toBe(1);
});

test("/stop während asynchronem Cleanup überstimmt das vorherige SUCCESS", async () => {
  let finishCleanup!: () => void;
  const prepare = fake.runtime.adapter!.prepare;
  fake.runtime.adapter!.prepare = async (req, env) => ({ ...await prepare(req, env),
    cleanup: () => new Promise<void>(resolve => { finishCleanup = resolve; }),
  });
  fake.next({ events: ag.reply("Fertig") });
  const running = createAgyEngine().run(request());
  await until(() => !!finishCleanup);
  expect(abortEngineCalls("agy-849")).toBe(1);
  finishCleanup();
  expect(await running).toMatchObject({ aborted: true, isError: true, text: "" });
  expect(registeredEngineCallCount()).toBe(0);
  expect(fake.signals).toEqual([]);
  expect(fake.timerCount()).toBe(0);
});

for (const streaming of [false, true]) for (const cause of ["abort", "total", "idle", "print_timeout", "interrupted"] as const) {
  if (!streaming && cause === "idle") continue; // Der gemeinsame Request-Vertrag hat Leerlauf nur bei Streaming.
  test(`Standbericht ${cause}, Streaming ${streaming}: Teiltext, letzte Werkzeuge und Grund`, async () => {
    const events = [ag.init("agy-session"), ag.step("Bisher "), ag.step("erledigt", "agy-session", 1, "DONE"),
      ...Array.from({ length: 10 }, (_, i) => ag.tool("read_file", { Path: `datei-${i}.txt` }, i + 2))];
    const remote = cause === "print_timeout" || cause === "interrupted";
    fake.next({ events, hang: true, ignoreSigint: true });
    const running = createAgyEngine().run(request({ streaming, timeoutMs: cause === "total" ? 100 : 60_000,
      idleTimeoutMs: cause === "idle" ? 100 : undefined }));
    await flush();
    if (cause === "abort") { fake.advance(100); abortEngineCalls("agy-849"); }
    else if (remote) {
      fake.advance(100);
      fake.emit({ event: "result", result: { conversation_id: "agy-session", status: "ERROR", response: "", finished_reason: cause } });
      fake.finish(3);
    } else fake.advance(100);
    if (!remote) fake.advance(AGY_STOP_WAIT_MS);
    const result = await running;
    expect(result).toMatchObject({ isError: true, text: "", lastText: "Bisher erledigt", stoppedAfterMs: 100,
      tools: { unknown: true }, ...(cause === "abort" || cause === "interrupted" ? { aborted: true } : {
        timedOut: true, timeoutKind: cause === "idle" ? "idle" : "total",
      }) });
    expect(result.errorKind).toBeUndefined();
    expect(result.idleForMs).toBe(remote ? 0 : 100);
    expect(result.tools?.uses).toHaveLength(10);
    expect(result.steps).toHaveLength(8);
    expect(result.steps?.map(step => step.input)).toEqual(Array.from({ length: 8 }, (_, i) => `datei-${i + 2}.txt`));
    expect(fake.modelSpawns).toHaveLength(1);
  });
}
