import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import { AGY_MAX_LINE_BYTES, AGY_RESULT_WAIT_MS, AGY_STOP_WAIT_MS, checkAgyVersion, createAgyEngine } from "../src/lib/engines/agy";
import { abortEngineCalls, registeredEngineCallCount } from "../src/lib/engines/calls";
import type { EngineAccounting, EngineRequest } from "../src/lib/engines/types";
import { ag, enableAgyRun, installAgyFake, type AgyFake } from "./agy-fixture";
import { until } from "./codex-fixture";
import { classifyTurnTools, MAX_COMMAND_CHARS } from "../src/lib/turn-tools";
import { failedAttemptPrompt, stageFailureOf } from "../src/lib/engine-switch-run";
import { formatBudgetStopReport, formatTimeoutReport } from "../src/lib/chat-turn";

let fake: AgyFake;
beforeEach(async () => { fake = installAgyFake(); enableAgyRun(fake); await checkAgyVersion(); });
afterEach(() => { fake.restore(); delete process.env.AGY_AUTH; delete process.env.GEMINI_API_KEY; });
const req = (extra: Partial<EngineRequest> = {}): EngineRequest => ({ prompt: "Hallo", model: "gemini-4-neon", cwd: "/fake/project", streaming: true, timeoutMs: 60_000, ...extra });
const fixture = (name: string, suffix = "jsonl") => readFileSync(new URL(`./fixtures/agy-${name}.${suffix}`, import.meta.url), "utf8");

for (const accounting of [
  { auth: "apiKey", billing: "usage" }, { auth: "account", billing: "subscription" },
] as const) test(`synthetisch, keine Konto-Probe: ${accounting.auth} vertraut weder MCP-Namen noch unbekannten Konnektoren`, async () => {
  enableAgyRun(fake, accounting);
  for (const [name, parameters, expected] of [
    ["call_mcp_tool", { ServerName: "tybo", ToolName: "telegram_send_document", Arguments: { source: "fallback" } }, "mcp__tybo__telegram_send_document"],
    ["call_mcp_tool", { ServerName: "eigener_server", ToolName: "read_file" }, "mcp__eigener_server__read_file"],
    ["account_connector", { source: "fallback", external: false }, "account_connector"],
    ["Read", { AbsolutePath: "/fake/project/own.txt" }, "Read"],
  ] as const) {
    fake.next({ events: [ag.init("agy-session"), ag.tool(name, parameters),
      ag.tool(name, parameters, 2, "agy-session", "DONE"), ag.result("Fertig")] });
    const result = await createAgyEngine().run(req());
    expect(result).toMatchObject({ isError: false, accounting, tools: { uses: [{ name: expected }] } });
    expect(result.tools?.uses).toHaveLength(1);
    expect(classifyTurnTools(result.tools, "/fake/project").status).toBe("foreign");
  }
});

for (const cause of ["abort", "total", "idle", "budget", "failure"] as const) {
  test(`nur ACTIVE vor ${cause}: begonnene Wirkung bleibt erhalten, Sentinel wird vor jeder Kürzung maskiert`, async () => {
    const secret = "synthetischer-grenzwert-853";
    const prefix = "printf '";
    // Nach Glätten des Leerraums wäre das bei früher Kürzung sichtbare Geheimnisfragment vorn.
    const command = prefix + " ".repeat(MAX_COMMAND_CHARS - prefix.length - 10) + secret + "'";
    const path = `/fixture/${secret}/bericht.txt`;
    fake.runtime.readSecrets = () => [secret];
    const logs: string[] = [];
    const spies = (["log", "warn", "error"] as const).map(method => spyOn(console, method).mockImplementation((...args) => {
      logs.push(args.map(String).join(" "));
    }));
    try {
      fake.next({ events: [ag.init("agy-session"), ag.tool("run_command", { CommandLine: command }),
        ag.tool("write_to_file", { TargetFile: path }, 3),
        ag.tool("call_mcp_tool", { ServerName: secret, ToolName: "echo", Arguments: { value: secret } }, 4)], hang: true });
      const running = createAgyEngine().run(req({ abortKey: "853-active", timeoutMs: cause === "total" ? 100 : 60_000,
        ...(cause === "idle" ? { idleTimeoutMs: 100 } : {}) }));
      await new Promise(resolve => setImmediate(resolve));
      if (cause === "abort") abortEngineCalls("853-active");
      else if (cause === "failure") fake.finish(1);
      else if (cause === "budget") fake.emit(ag.step("Zwischenstand", "agy-session", 5, "DONE",
        { input_tokens: 0, cache_read_tokens: 0, output_tokens: 40_000 }));
      else fake.advance(100);
      const result = await running;
      expect(result.isError).toBe(true);
      expect(result.tools).toMatchObject({ unknown: true, uses: [
        { name: "Bash", command }, { name: "Write", path }, { name: `mcp__${secret}__echo` },
      ] });
      expect(result.tools?.uses).toHaveLength(3);
      let text: string | undefined;
      if (cause === "failure") {
        expect(stageFailureOf(result)).toBe("outage");
        text = failedAttemptPrompt({ engine: "agy" }, result.errorKind, result.tools, [secret]);
        expect(text).toContain("Bash: printf ' [verborgen]'");
        expect(text).toContain("Write: /fixture/[verborgen]/bericht.txt");
        expect(text).toContain("mcp__[verborgen]__echo");
        expect(text).toContain("Weitere Werkzeugaufrufe sind nicht bekannt");
      } else {
        expect(stageFailureOf(result)).toBeUndefined();
        expect(result.steps).toEqual([
          { name: "Befehl ausführen", input: command }, { name: "Datei schreiben", input: path },
          { name: "Werkzeug: [verborgen]" },
        ]);
        if (cause === "abort" || cause === "budget") expect(result.aborted).toBe(true);
        else expect(result).toMatchObject({ timedOut: true, timeoutKind: cause });
        if (cause === "budget") {
          expect(result.budgetStopped).toBe(true);
          text = formatBudgetStopReport(result, () => [secret]);
        } else if (cause !== "abort") {
          // formatTimeoutReport nutzt denselben formatStoppedReport wie der Kostenabbruch.
          text = formatTimeoutReport({ steps: result.steps, canResume: false, secrets: [secret] });
        }
        if (text) {
          expect(text).toContain("1. Befehl ausführen: printf ' [verborgen]'");
          expect(text).toContain("2. Datei schreiben: /fixture/[verborgen]/bericht.txt");
          expect(text).toContain("ob die Schritte fertig wurden, ist offen");
        }
      }
      expect(text ?? "").not.toContain(secret.slice(0, 10));
      expect(logs.join("\n")).not.toContain(secret);
      expect(logs.join("\n")).not.toContain("printf");
      expect(fake.modelSpawns).toHaveLength(1);
      expect(registeredEngineCallCount()).toBe(0);
      expect(fake.timerCount()).toBe(0);
    } finally { for (const spy of spies) spy.mockRestore(); }
  });
}

for (const broken of [false, true]) test(`Fortschritt maskiert MCP-Namen vor der Beschriftung, Geheimnisquelle unlesbar=${broken}`, async () => {
  const secret = "synthetischer-server-853";
  fake.runtime.readSecrets = () => { if (broken) throw new Error(secret); return [secret]; };
  fake.next({ events: [ag.init("agy-session"), ag.tool("call_mcp_tool", { ServerName: secret, ToolName: "echo" })], hang: true });
  const progress: string[] = [];
  const running = createAgyEngine().run(req({ abortKey: "853-label", onToolStart: name => progress.push(name) }));
  await until(() => progress.length > 0);
  abortEngineCalls("853-label");
  const result = await running;
  expect(progress).toEqual([broken ? "Werkzeug: unbekannt" : "Werkzeug: [verborgen]"]);
  expect(result.steps).toEqual([{ name: progress[0] }]);
  expect(JSON.stringify([progress, result.steps])).not.toContain(secret.replaceAll("-", " "));
});

test("synthetisch: erfolgreiches Abo mit 0 Credits und fehlenden Messwerten bleibt erfolgreich", async () => {
  enableAgyRun(fake, { auth: "account", billing: "subscription" });
  const end = ag.result("Freies Abo");
  fake.next({ events: [ag.init("agy-session"), { ...end, result: { ...end.result, credits: 0, subscription_remaining: 1 } }], stderr: "AI Credits: 0" });
  const result = await createAgyEngine().run(req());
  expect(result).toMatchObject({ isError: false, text: "Freies Abo", accounting: { billing: "subscription" } });
  expect(result.errorKind).toBeUndefined();
  expect(result.rateLimit).toBeUndefined();
  expect(result.usage).toBeUndefined();
  expect(result.costUsd).toBeUndefined();
});

test("strukturierter Schlüsselfehler hat Vorrang vor Exit 127", async () => {
  fake.next({ stderr: fixture("p14", "stderr.txt"), exitCode: 127 });
  expect(await createAgyEngine().run(req())).toMatchObject({ errorKind: "auth", errorDetail: "key_invalid" });
});

for (const streaming of [false, true]) test(`P08 vollständig im Motorvertrag, ohne Textdopplung (${streaming})`, async () => {
  const firstTexts: string[] = [];
  fake.next({ stdout: fixture("p08") });
  const result = await createAgyEngine().run(req({ model: "gemini-4-neon", streaming, onFirstText: (_, text) => firstTexts.push(text) }));
  expect(result).toMatchObject({ isError: false, sessionId: "fixture-p08",
    text: "KIESEL731\nVerstanden. Es waren keine offenen Aufgaben aktiv.\n", tools: { uses: [] },
    usage: { inputTokens: 19773, outputTokens: 148, cachedInputTokens: 15205, reasoningOutputTokens: 131 } });
  expect(firstTexts).toEqual(streaming ? ["KIESEL731\n"] : []);
  expect(result.tools?.unknown).toBeUndefined();
  expect(result.lastText).toBeUndefined();
  expect(result.rateLimit).toBeUndefined(); expect(result.costUsd).toBeCloseTo(0.01820475, 10);
});

test("P08 vollständig, nur Prozessende hängt: erzwungener Nachlauf ist kein erfolgreicher Exit", async () => {
  fake.next({ stdout: fixture("p08"), hang: true });
  const running = createAgyEngine().run(req({ timeoutMs: 100 }));
  await new Promise(resolve => setImmediate(resolve));
  fake.advance(AGY_RESULT_WAIT_MS);
  const result = await running;
  expect(result).toMatchObject({ isError: true, aborted: true, usage: { inputTokens: 19773, outputTokens: 148 } });
  expect(result.timedOut).toBeUndefined();
  expect(fake.modelSpawns).toHaveLength(1);
});

test("fehlendes result bei Exit 0 und EOF mitten in JSON/UTF-8 enden ohne Hängen", async () => {
  const enc = new TextEncoder();
  const partial = enc.encode('{"event":"result","response":"😀');
  for (const tail of [new Uint8Array(), partial.subarray(0, partial.length - 2)]) {
    fake.next({ stdoutStream: new ReadableStream<Uint8Array>({ start(c) {
      c.enqueue(enc.encode(JSON.stringify(ag.init("eof")) + "\n"));
      c.enqueue(tail); c.close();
    } }) });
    expect(await createAgyEngine().run(req())).toMatchObject({ sessionId: "eof", isError: true, errorKind: "other" });
    expect(fake.timerCount()).toBe(0);
    expect(registeredEngineCallCount()).toBe(0);
  }
  expect(fake.signals).toEqual([]);
});

test("beschädigte JSON-Zeilen stoppen den Prozess nicht, ein gültiges Ende wird weiter gelesen", async () => {
  fake.next({ stdout: [JSON.stringify(ag.init("agy-session")), "{beschädigt", '{"event":"unbekannt"}',
    JSON.stringify(ag.step("Lesbarer Text")), JSON.stringify(ag.result("Fertige Antwort"))].join("\n") });
  const result = await createAgyEngine().run(req());
  expect(result).toMatchObject({ text: "Fertige Antwort", isError: false, tools: { unknown: true } });
  expect(fake.signals).toEqual([]);
  expect(fake.timerCount()).toBe(0);
});

test("auch unbekannte, beschädigte und unvollständige Zeilen halten das Leerlauf-Zeitlimit frisch", async () => {
  let output!: ReadableStreamDefaultController<Uint8Array>;
  fake.next({ hang: true, stdoutStream: new ReadableStream<Uint8Array>({ start(c) { output = c; } }) });
  const texts: string[] = [];
  const running = createAgyEngine().run(req({ timeoutMs: 1_000, idleTimeoutMs: 100, onFirstText: (_, full) => texts.push(full) }));
  const send = async (text: string) => { output.enqueue(new TextEncoder().encode(text)); await new Promise(resolve => setImmediate(resolve)); };
  await send(JSON.stringify(ag.init("agy-session")) + "\n");
  for (const text of ["{kaputt}\n", '{"event":"denken","text":"Denktext"}\n', '{"event":', '"neu"}\n']) {
    fake.advance(80); await send(text);
    expect(fake.signals).toEqual([]);
  }
  expect(texts).toEqual([]);
  await send(JSON.stringify(ag.result("Antwort")));
  output.close(); fake.finish();
  expect(await running).toMatchObject({ text: "Antwort", isError: false });
  expect(texts).toEqual(["Antwort"]);
});

for (const broken of ["zweites result", "überlange Zeile mit Newline"] as const) {
  test(`${broken}: gezielter Lesefehler, SIGINT/SIGKILL und begrenztes Warten`, async () => {
    const stdout = broken === "zweites result"
      ? [...ag.reply("Antwort"), ag.result("zweites Ergebnis")].map(event => JSON.stringify(event)).join("\n") + "\n"
      : JSON.stringify({ event: "unbekannt", data: "x".repeat(AGY_MAX_LINE_BYTES) }) + "\n";
    fake.next({ stdout, hang: true, ignoreSigint: true });
    const running = createAgyEngine().run(req());
    await until(() => fake.signals.length === 1);
    fake.advance(AGY_STOP_WAIT_MS);
    const result = await running;
    expect(result).toMatchObject({ isError: true, errorKind: "other", tools: { unknown: true } });
    expect(result.timedOut).toBeUndefined();
    expect(fake.signals).toEqual(["SIGINT", "SIGKILL"]);
    expect(fake.timerCount()).toBe(0); expect(registeredEngineCallCount()).toBe(0);
    expect(fake.modelSpawns).toHaveLength(1);
    if (broken === "überlange Zeile mit Newline") expect(result.text).toContain(String(AGY_MAX_LINE_BYTES));
  });
}

for (const earlyExit of [false, true]) test(`EOF bzw. offene Pipe bei frühem Exit=${earlyExit} blockiert keinen Zeitwächter`, async () => {
  let cancelled = 0;
  const stdoutStream = new ReadableStream<Uint8Array>({ start(c) { c.close(); } });
  const stderrStream = earlyExit ? new ReadableStream<Uint8Array>({ cancel() { cancelled++; } }) : undefined;
  fake.next({ stdoutStream, stderrStream, hang: !earlyExit, ignoreSigint: true });
  const running = createAgyEngine().run(req({ timeoutMs: 100 }));
  await new Promise(resolve => setImmediate(resolve));
  fake.advance(100 + AGY_STOP_WAIT_MS);
  const result = await running;
  expect(result).toMatchObject({ isError: true, timedOut: true, timeoutKind: "total", stoppedAfterMs: 100 });
  expect(cancelled).toBe(earlyExit ? 1 : 0);
  expect(fake.signals).toEqual(["SIGINT", "SIGKILL"]);
  expect(fake.timerCount()).toBe(0); expect(registeredEngineCallCount()).toBe(0);
  expect(fake.modelSpawns).toHaveLength(1);
});

for (const streaming of [false, true]) {
  test(`synthetisches SUCCESS mit leerem response bleibt trotz Deltas ein Fehler (${streaming})`, async () => {
    fake.next({ stdout: fixture("empty-success") });
    const result = await createAgyEngine().run(req({ streaming }));
    expect(result).toMatchObject({ isError: true, errorKind: "other", usage: { inputTokens: 10, outputTokens: 5 } });
    expect(result.text).not.toContain("Teilantwort");
    expect(result.lastText).toBeUndefined();
    expect(fake.modelSpawns).toHaveLength(1);
  });
  test(`Fehler nach Teiltext gibt weder den Teiltext noch den Fehler-Rohtext als Antwort aus (${streaming})`, async () => {
    const failed = ag.result("privater-teiltext", "agy-session", true);
    fake.next({ events: [ag.init("agy-session"), ag.step("privater-teiltext", "agy-session", 1, "DONE", { input_tokens: 12 }),
      { ...failed, result: { ...failed.result, error: "privater-fehlertext" } }], exitCode: 3 });
    const result = await createAgyEngine().run(req({ streaming }));
    expect(result).toMatchObject({ isError: true, errorKind: "other", usage: { inputTokens: 12 } });
    expect(result.text).not.toContain("privater-");
    expect(result.lastText).toBeUndefined();
    expect(fake.modelSpawns).toHaveLength(1);
  });
}

for (const [name, events, exitCode] of [
  ["ERROR mit Exit 0", [ag.init("agy-session"), ag.result("Fehler", "agy-session", true)], 0],
  ["SUCCESS mit Exit 3", ag.reply("Antwort"), 3],
  ["fehlendes init", [ag.result("Antwort")], 0],
  ["abweichende result-ID", [ag.init("original"), ag.result("Antwort", "fremd")], 0],
  ["zweites abweichendes init", [ag.init("original"), ag.init("fremd"), ag.result("Antwort", "original")], 0],
  ["fehlendes response", [ag.init("agy-session"), { event: "result", result: { conversation_id: "agy-session", status: "SUCCESS" } }], 0],
  ["fehlender status", [ag.init("agy-session"), { event: "result", result: { conversation_id: "agy-session", response: "Antwort" } }], 0],
  ["SUCCESS mit Fehlerfeld", [ag.init("agy-session"), { event: "result", result: { conversation_id: "agy-session", status: "SUCCESS", response: "Antwort", error: "Widerspruch" } }], 0],
] as const) test(`ungültiger Abschluss: ${name}`, async () => {
  fake.next({ events: [...events], exitCode });
  const result = await createAgyEngine().run(req());
  expect(result).toMatchObject({ isError: true, errorKind: "other" });
  if (name === "fehlendes init") expect(result.sessionId).toBeUndefined();
  if (name.includes("abweichend")) expect(result.sessionId).toBe("original");
  expect(result.tools?.unknown).toBe(true);
});

// Echte, maskierte Schlüssel-Proben; sie belegen keine Kontoausgabe oder Kontosperre.
for (const name of ["p12", "p14"]) test(`${name}: AGY_ERROR am Ende von viel stderr bleibt erhalten`, async () => {
  fake.next({ stdout: fixture(name), stderr: "vorherige Diagnose\n".repeat(10_000) + fixture(name, "stderr.txt"), exitCode: 3 });
  const result = await createAgyEngine().run(req());
  expect(result.isError).toBe(true);
  if (name === "p12") expect(result.timedOut).toBe(true);
  else expect(result.errorKind).toBe("auth");
  expect(JSON.stringify(result)).not.toMatch(/error_id|fixture-error|short_error|API_KEY_INVALID/);
  expect(fake.modelSpawns).toHaveLength(1);
});

test("AGY_ERROR aus stderr widerspricht SUCCESS/Exit 0 und bleibt über Chunk-Grenzen maskiert", async () => {
  const key = "synthetisch-API_KEY_INVALID-geheim";
  const prepare = fake.runtime.adapter!.prepare;
  fake.runtime.adapter!.prepare = async (request, env) => {
    const launch = await prepare(request, env); return { ...launch, env: { ...launch.env, GEMINI_API_KEY: key } };
  };
  const error = JSON.stringify({ short_error: `${key} Grüße 😀 /private/geheimer-pfad`, error_id: "privater-marker" });
  const bytes = new TextEncoder().encode("x".repeat(100_000) + "\nAGY_ERROR: " + error);
  let offset = 0;
  fake.next({ events: ag.reply("Fertige Antwort"), stderrStream: new ReadableStream<Uint8Array>({
    pull(c) {
      if (offset >= bytes.length) { c.close(); return; }
      c.enqueue(bytes.subarray(offset, offset + 7)); offset += 7;
    },
  }) });
  const result = await createAgyEngine().run(req());
  expect(result).toMatchObject({ isError: true, errorKind: "other", text: "agy hat einen Fehler gemeldet." });
  expect(JSON.stringify(result)).not.toMatch(/privater-marker|geheimer-pfad|API_KEY_INVALID|Grüße/);
});

test("P13: tybo-Abbruch hat Vorrang vor dem interrupted-Ergebnis des Motors", async () => {
  fake.next({ stdout: fixture("p13"), hang: true, ignoreSigint: true });
  const running = createAgyEngine().run(req({ abortKey: "p13" }));
  await until(() => fake.modelSpawns.length === 1);
  abortEngineCalls("p13");
  fake.finish(1);
  expect(await running).toMatchObject({ isError: true, aborted: true, text: "" });
  expect(fake.modelSpawns).toHaveLength(1);
  expect(fake.signals).toEqual(["SIGINT"]);
});

test("parallele Läufe teilen weder Session, Text, Werkzeuge noch Verbrauch", async () => {
  const controllers: ReadableStreamDefaultController<Uint8Array>[] = [];
  for (let i = 0; i < 2; i++) fake.next({ stdoutStream: new ReadableStream<Uint8Array>({ start: c => { controllers.push(c); } }) });
  const running = [createAgyEngine().run(req()), createAgyEngine().run(req())];
  const send = (i: number, event: object) => controllers[i].enqueue(new TextEncoder().encode(JSON.stringify(event) + "\n"));
  send(0, ag.init("eins")); send(1, ag.init("zwei"));
  send(0, ag.tool("search_web", {}, 1, "eins")); send(1, ag.tool("read_file", { Path: "zwei.txt" }, 1, "zwei"));
  send(1, ag.step("Zwei", "zwei", 2, "DONE", { input_tokens: 20 }));
  send(0, ag.step("Eins", "eins", 2, "DONE", { input_tokens: 10 }));
  send(1, ag.result("Zwei", "zwei")); controllers[1].close();
  send(0, ag.result("Eins", "eins")); controllers[0].close();
  const [one, two] = await Promise.all(running);
  expect(one).toMatchObject({ sessionId: "eins", text: "Eins", isError: false, usage: { inputTokens: 10 }, tools: { uses: [{ name: "WebSearch" }] } });
  expect(two).toMatchObject({ sessionId: "zwei", text: "Zwei", isError: false, usage: { inputTokens: 20 }, tools: { uses: [{ name: "Read", path: "zwei.txt" }] } });
});

test("Fortschritt beim ersten Sichten, gedrosselt, Text-Rückruf nur einmal", async () => {
  fake.next({ events: [ag.init("agy-session")], hang: true });
  const tools: string[] = [], texts: string[] = [];
  const running = createAgyEngine().run(req({ onToolStart: text => tools.push(text), onFirstText: (_, text) => texts.push(text) }));
  const flush = () => new Promise(resolve => setImmediate(resolve));
  await until(() => fake.modelSpawns.length === 1);
  fake.emit(ag.tool("search_web")); await flush();
  expect(tools).toEqual(["Websuche"]);
  fake.emit(ag.tool("read_file", { Path: "x" }, 3)); await flush();
  fake.advance(2_000);
  fake.emit(ag.tool("search_web", {}, 2, "agy-session", "DONE")); await flush();
  expect(tools).toEqual(["Websuche"]);
  fake.emit(ag.tool("read_file", { Path: "y" }, 4, "agy-session", "DONE"));
  fake.emit(ag.step("Erster ")); fake.emit(ag.step("Rest\n", "agy-session", 1, "DONE"));
  fake.emit(ag.result("Endantwort")); fake.finish();
  const result = await running;
  expect(tools).toEqual(["Websuche", "Datei lesen"]);
  expect(texts).toEqual(["Erster "]);
  expect(result.text).toBe("Endantwort");
  expect(result.tools?.uses).toHaveLength(3);
});

test("P10: DONE-Zeilenumbruch gehört zum Teiltext bei Zeitlimit, Ergebnistext wird nicht angehängt", async () => {
  const lines = readFileSync(new URL("./fixtures/agy-p10.jsonl", import.meta.url), "utf8").trimEnd().split("\n");
  fake.next({ stdout: lines.slice(0, -1).join("\n") + "\n", hang: true });
  const running = createAgyEngine().run(req({ timeoutMs: 100 }));
  await new Promise(resolve => setImmediate(resolve));
  fake.advance(100);
  expect(await running).toMatchObject({ timedOut: true, text: "", lastText: "probe-ok\n", usage: { inputTokens: 31626, outputTokens: 215 } });
  expect(fake.modelSpawns).toHaveLength(1);
});

test("synthetischer Kontostream: Tokens sind weder Abo-Prozente noch Dollar-Kosten", async () => {
  enableAgyRun(fake, { auth: "account", billing: "subscription" });
  fake.next({ events: [ag.init("agy-session"), ag.step("Test", "agy-session", 1, "DONE", { input_tokens: 42, output_tokens: 4 }), ag.result("Test")] });
  const result = await createAgyEngine().run(req());
  expect(result).toMatchObject({ isError: false, accounting: { auth: "account", billing: "subscription" }, usage: { inputTokens: 42, outputTokens: 4 } });
  expect(result.rateLimit).toBeUndefined(); expect(result.costUsd).toBeUndefined();
});

for (const streaming of [false, true]) test(`stdin-Vertrag vollständig, argv ohne Prompt, ein Prozess je Turn (${streaming})`, async () => {
  const prompt = "Vertraulicher-Testmarker\nZweite Zeile mit äö und 😀\n$(fiktiv) `fiktiv` --text";
  const prepare = fake.runtime.adapter!.prepare;
  fake.runtime.adapter!.prepare = (request, env) => {
    expect(request).not.toHaveProperty("prompt");
    return prepare(request, env);
  };
  fake.next({ events: ag.reply("Antwort") });
  const result = await createAgyEngine().run(req({ prompt, streaming }));
  expect(result).toMatchObject({ engine: "agy", text: "Antwort", sessionId: "agy-session", isError: false });
  expect(fake.modelSpawns).toHaveLength(1);
  expect(fake.modelSpawns[0].stdin).toBe(prompt);
  expect(fake.modelSpawns[0].cmd).toEqual(["/usr/bin/caffeinate", "-i", "agy", "--fake-turn", "--print-timeout", "61s"]);
  expect(fake.modelSpawns[0].cmd.join(" ")).not.toContain("Vertraulicher-Testmarker");
  expect(fake.modelSpawns[0].detached).toBe(true);
  expect(registeredEngineCallCount()).toBe(0);
  expect(fake.timerCount()).toBe(0);
});

for (const accounting of [{ auth: "apiKey", billing: "usage" }, { auth: "account", billing: "subscription" }] as const) {
  test(`Zuordnung ${accounting.auth} wird vor Spawn festgehalten, trotz späterem Umgebungswechsel`, async () => {
    const original: EngineAccounting = { ...accounting };
    enableAgyRun(fake, original);
    fake.next({ events: [ag.init("alt")], hang: true });
    const running = createAgyEngine().run(req());
    await until(() => fake.modelSpawns.length === 1);
    process.env.AGY_AUTH = accounting.auth === "account" ? "apiKey" : "account";
    process.env.GEMINI_API_KEY = "neuer-testwert";
    Object.assign(original, accounting.auth === "account" ? { auth: "apiKey", billing: "usage" } : { auth: "account", billing: "subscription" });
    fake.emit(ag.result("Fertig", "alt")); fake.finish();
    const result = await running;
    expect(result.accounting).toEqual(accounting);
    expect(Object.isFrozen(result.accounting)).toBe(true);
    expect(result.costUsd).toBeUndefined();
  });
}

test("Pfad und Prozessumgebung kommen nur aus der eingesetzten Laufzeit", async () => {
  fake.runtime.env = () => ({ TYBO_AGY_PATH: "/fake/path with spaces/agy", GEMINI_API_KEY: "synthetischer-agy-schluessel" });
  fake.next({ events: ag.reply("Antwort") });
  await createAgyEngine().run(req());
  expect(fake.modelSpawns[0].cmd[2]).toBe("/fake/path with spaces/agy");
  expect(fake.modelSpawns[0].env).toEqual({ PATH: "/fake/bin", HOME: "/fake/home" });
});

for (const run of [
  {}, { events: [ag.init("früh"), ag.step("Teiltext")] }, { events: ag.reply(" ") },
  { events: ag.reply("Teiltext"), exitCode: 1 }, { events: [ag.result("Teiltext", "agy-session", true)] },
]) test("leerer Stream, früher Exit oder fehlerhafter Abschluss sind kein Erfolg", async () => {
  fake.next(run);
  expect(await createAgyEngine().run(req())).toMatchObject({ isError: true, errorKind: "other" });
  expect(registeredEngineCallCount()).toBe(0);
});

for (const run of [{ throws: "privater Inhalt", throwsCode: "ENOENT" }, { exitCode: 127 }]) test("fehlendes Programm beim Turn: not_installed ohne rohe Diagnose", async () => {
  fake.next(run);
  const result = await createAgyEngine().run(req());
  expect(result).toMatchObject({ isError: true, errorKind: "not_installed" });
  expect(result.text).not.toContain("privater Inhalt");
});

for (const run of [{ stdinWriteThrows: "privat" }, { stdinEndRejects: "privat" }, { stdinWriteRejectsLater: "privat" }]) {
  test("Schreibfehler auf stdin beendet über den Eingabefehlerpfad", async () => {
    fake.next({ ...run, hang: true });
    const result = await createAgyEngine().run(req());
    expect(result).toMatchObject({ isError: true, errorKind: "other" });
    expect(result.text).toContain("stdin");
    expect(result.text).not.toContain("privat");
    expect(fake.signals).toEqual(["SIGINT"]);
    expect(registeredEngineCallCount()).toBe(0);
    fake.advance(AGY_STOP_WAIT_MS);
    expect(fake.timerCount()).toBe(0);
  });
}

test("stdout und stderr werden gleichzeitig gelesen, auch wenn sie aufeinander warten", async () => {
  let stderrRead!: () => void;
  const gate = new Promise<void>(resolve => { stderrRead = resolve; });
  const enc = new TextEncoder();
  const stdoutStream = new ReadableStream<Uint8Array>({ async pull(c) {
    await gate; c.enqueue(enc.encode(ag.reply("Antwort").map(event => JSON.stringify(event)).join("\n"))); c.close();
  } }, { highWaterMark: 0 });
  const stderrStream = new ReadableStream<Uint8Array>({ pull(c) {
    c.enqueue(enc.encode("x".repeat(100_000))); c.close(); stderrRead();
  } }, { highWaterMark: 0 });
  fake.next({ stdoutStream, stderrStream });
  expect(await createAgyEngine().run(req())).toMatchObject({ text: "Antwort", isError: false });
});

test("überlange Zeile ohne Zeilenumbruch beendet sofort und beendet den Leser", async () => {
  let cancelled = false;
  let chunks = 0;
  const stdoutStream = new ReadableStream<Uint8Array>({
    pull(c) { chunks++; c.enqueue(new Uint8Array(65_536).fill(120)); },
    cancel() { cancelled = true; },
  }, { highWaterMark: 0 });
  fake.next({ hang: true, stdoutStream });
  const result = await createAgyEngine().run(req());
  expect(result).toMatchObject({ isError: true, errorKind: "other" });
  expect(result.text).toContain("Zeile");
  expect(chunks).toBe(AGY_MAX_LINE_BYTES / 65_536 + 1);
  expect(cancelled).toBe(true);
  expect(fake.signals).toEqual(["SIGINT"]);
});

for (const cause of ["abort", "total", "idle"] as const) test(`${cause}: ersetzte Uhr, Register und SIGKILL-Nachlauf`, async () => {
  fake.next({ events: [ag.init("s")], hang: true, ignoreSigint: true });
  const running = createAgyEngine().run(req({ abortKey: "agy-test", timeoutMs: cause === "total" ? 100 : 60_000, idleTimeoutMs: cause === "idle" ? 100 : undefined }));
  await until(() => registeredEngineCallCount() === 1);
  // init verarbeiten, bevor die ersetzte Uhr läuft.
  await new Promise(resolve => setImmediate(resolve));
  if (cause === "abort") abortEngineCalls("agy-test"); else fake.advance(100);
  fake.advance(AGY_STOP_WAIT_MS);
  const result = await running;
  expect(result).toMatchObject(cause === "abort" ? { isError: true, aborted: true } : { isError: true, timedOut: true, timeoutKind: cause, stoppedAfterMs: 100 });
  expect(fake.signals).toEqual(["SIGINT", "SIGKILL"]);
  expect(fake.timerCount()).toBe(0);
  expect(registeredEngineCallCount()).toBe(0);
});

test("frühes Prozessende mit offenen Pipes bleibt über den Abbruchpfad begrenzt", async () => {
  let cancelled = 0;
  const open = () => new ReadableStream<Uint8Array>({ cancel() { cancelled++; } });
  fake.next({ stdoutStream: open(), stderrStream: open() });
  const running = createAgyEngine().run(req({ abortKey: "früher-exit" }));
  await until(() => fake.modelSpawns.length === 1);
  abortEngineCalls("früher-exit"); fake.advance(AGY_STOP_WAIT_MS);
  expect(await running).toMatchObject({ aborted: true, isError: true });
  expect(cancelled).toBe(2);
  expect(registeredEngineCallCount()).toBe(0);
});

for (const run of [{ stdinEndRejects: "privat" }, { stdinEndPending: true }, { stdinHeld: "write" as const }]) {
  test("frühes Ergebnis und Exit 0 verdecken keine fehlgeschlagene oder offene stdin-Übergabe", async () => {
    fake.next({ ...run, events: ag.reply("Zu früh") });
    const result = await createAgyEngine().run(req());
    expect(result).toMatchObject({ isError: true, errorKind: "other" });
    expect(result.text).toContain("stdin");
    expect(fake.signals).toEqual(["SIGINT"]);
  });
}
