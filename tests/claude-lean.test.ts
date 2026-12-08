/** Issue #937: echte Aux-Verdrahtung bis zur Prozessattrappe, ohne Konto- oder MCP-Dateien. */
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { callAux, parseAuxJSON } from "../src/lib/aux-model";
import { AUX_PURPOSES, auxEnvName } from "../src/lib/aux-targets";
import { callClaude, callClaudeStreaming, setRuntimeForTests, setSpawnForTests } from "../src/lib/claude";
import { LEAN_CLI_FLAGS, missingLeanCliFlags } from "../src/lib/claude/lean";
import { setSettingsPath } from "../src/lib/settings";
import * as credit from "../src/lib/spend/credit";
import { filterSubprocessEnv, setMcpReaderForTests, setSubprocessEnvLoggerForTests } from "../src/lib/subprocess-env";
import { parseVerdict } from "../src/lib/threads/detect";
import { isolateShellEnv } from "./shell-env";

isolateShellEnv(Object.fromEntries([...AUX_PURPOSES.map(auxEnvName), "CLAUDE_AUTH", "ANTHROPIC_API_KEY", "CLAUDE_EFFORT", "TYBO_SUBPROCESS_ENV_ALLOW"].map(name => [name, undefined])));
isolateShellEnv({ LEGACY_API_KEY: "kuenstlich-legacy" });

type Start = { cmd: string[]; env: Record<string, string>; stdin?: unknown };
let starts: Start[];
let inputs: string[];
let help: string;
let answer: string;
let error: boolean;
let dir: string;
let booking: ReturnType<typeof spyOn<typeof credit, "bookRunOutcome">>;
let warning: ReturnType<typeof spyOn<typeof console, "warn">>;
let logs: string[];

function stream(text: string): ReadableStream<Uint8Array> {
  return new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(text)); c.close(); } });
}

function fakeSpawn(o: Start) {
  starts.push(o);
  const result = { type: "result", subtype: error ? "error_during_execution" : "success", is_error: error, result: answer, total_cost_usd: 0.02 };
  const output = o.cmd.includes("--help") ? help : JSON.stringify(o.cmd.includes("stream-json") ? result : [result]);
  return { pid: 0, stdin: { write(s: string) { if (s) inputs.push(s); }, end() {} },
    stdout: stream(output + "\n"), stderr: stream(""), exited: Promise.resolve(0), kill() {} };
}

beforeEach(() => {
  starts = []; inputs = []; logs = [];
  help = LEAN_CLI_FLAGS.join("\n");
  answer = '{"open":false}'; error = false;
  dir = mkdtempSync(join(tmpdir(), "tybo-lean-"));
  setSettingsPath(join(dir, "settings.json"));
  setMcpReaderForTests(() => new Set(["LEGACY_API_KEY"]));
  setSubprocessEnvLoggerForTests(line => logs.push(line));
  setSpawnForTests(fakeSpawn as unknown as typeof Bun.spawn);
  booking = spyOn(credit, "bookRunOutcome").mockResolvedValue(undefined);
  warning = spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  booking.mockRestore(); warning.mockRestore();
  setSpawnForTests(null); setRuntimeForTests(null); setMcpReaderForTests(null); setSubprocessEnvLoggerForTests(null); setSettingsPath();
  rmSync(dir, { recursive: true, force: true });
});

test.each([...AUX_PURPOSES])("%s ohne Resume: schlank, Ergebnis und Buchung bleiben erhalten", async purpose => {
  const result = await callAux(purpose, "Nur die übergebenen Daten prüfen");
  expect(result).toEqual({ text: answer, isError: false });
  expect(parseAuxJSON(result.text)).toEqual({ open: false });
  expect(starts).toHaveLength(2);
  expect(starts[0].cmd).toContain("--help");
  const args = starts[1].cmd;
  for (const flag of LEAN_CLI_FLAGS) expect(args).toContain(flag);
  expect(args[args.indexOf("--tools") + 1]).toBe("");
  expect(args[args.indexOf("--setting-sources") + 1]).toBe("");
  expect(args).not.toContain("--mcp-config");
  expect(args).not.toContain("--resume");
  expect(args).not.toContain("--allowedTools");
  expect(inputs).toEqual(["Nur die übergebenen Daten prüfen"]);
  expect(booking).toHaveBeenCalledWith("aux", "claude", expect.any(String), expect.objectContaining({ text: answer, costUsd: 0.02 }));
  expect(logs).toEqual([]);
  for (const start of starts) expect(start.env.LEGACY_API_KEY).toBeUndefined();
});

test("Fäden: das JSON aus dem CLI-Umschlag erreicht den Fachparser unverändert", async () => {
  answer = '{"open":true,"topic":"Termin","context":"Uhrzeit fehlt","question":"Wann?","deadline":null}';
  expect(parseVerdict((await callAux("threads", "Frage")).text)).toEqual({ open: true, topic: "Termin", context: "Uhrzeit fehlt", question: "Wann?" });
});

test("Destillat mit Resume: unveränderte Optionen, keine Flag-Probe, Tags bleiben erhalten", async () => {
  answer = "[REMEMBER: Der Test ist fertig]";
  expect(await callAux("distill", "Rückblick", { resumeSessionId: "alte-session" })).toEqual({ text: answer, isError: false });
  expect(starts).toHaveLength(1);
  const args = starts[0].cmd;
  expect(args[args.indexOf("--resume") + 1]).toBe("alte-session");
  for (const flag of LEAN_CLI_FLAGS) expect(args).not.toContain(flag);
});

test("Resume schützt auch vor versehentlich gesetztem lean am direkten Aufruf", async () => {
  await callClaude({ prompt: "Rückblick", resumeSessionId: "alt", lean: true });
  expect(starts).toHaveLength(1);
  for (const flag of LEAN_CLI_FLAGS) expect(starts[0].cmd).not.toContain(flag);
});

test("parallele Hilfsaufrufe teilen eine Flag-Probe", async () => {
  await Promise.all([callAux("judge", "eins"), callAux("threads", "zwei")]);
  expect(starts.filter(s => s.cmd.includes("--help"))).toHaveLength(1);
  expect(starts.filter(s => s.cmd.includes("-p"))).toHaveLength(2);
});

test.each([...LEAN_CLI_FLAGS])("ältere CLI ohne %s: einmalige Warnung, beide Aufrufe wie bisher", async missing => {
  help = LEAN_CLI_FLAGS.filter(f => f !== missing).join("\n");
  await callAux("judge", "eins");
  await callAux("review", "zwei", { quiet: true });
  expect(warning).toHaveBeenCalledTimes(1);
  expect(warning.mock.calls[0][0]).toContain(missing);
  expect(starts).toHaveLength(3);
  for (const start of starts.slice(1)) for (const flag of LEAN_CLI_FLAGS) expect(start.cmd).not.toContain(flag);
  for (const start of starts.slice(1)) expect(start.env.LEGACY_API_KEY).toBe("kuenstlich-legacy");
});

test("kein Teiltreffer bei unbekannten Flagnamen", () => {
  expect(missingLeanCliFlags(LEAN_CLI_FLAGS.map(f => `${f}-anders`).join("\n"))).toEqual([...LEAN_CLI_FLAGS]);
});

test("Fehler und leere Antworten bleiben Fehler statt scheinbarer JSON-Erfolge", async () => {
  error = true;
  expect((await callAux("judge", "Frage")).isError).toBe(true);
  error = false; answer = "";
  expect(await callAux("review", "Frage")).toEqual({ text: "", isError: true });
});

test("gewöhnlicher Chat startet ohne schlanke Flags oder Vorabprüfung", async () => {
  await callClaudeStreaming({ prompt: "Chat", quiet: true });
  expect(starts).toHaveLength(1);
  for (const flag of LEAN_CLI_FLAGS) expect(starts[0].cmd).not.toContain(flag);
});

test("strikter Filter nimmt nur Verweise dieser Liste, leer niemals alte Quellen", () => {
  let reads = 0;
  setMcpReaderForTests(() => { reads++; return new Set(["LEGACY_API_KEY"]); });
  const env = { LEGACY_API_KEY: "alt", CHAT_API_KEY: "chat", AUX_API_KEY: "aux", HOME: dir, PATH: "/bin" };
  const mcpServers = { chat: { command: "example", env: { KEY: "${CHAT_API_KEY}" } } };
  expect(filterSubprocessEnv({ env, mcpServers }).env).toMatchObject({ CHAT_API_KEY: "chat" });
  expect(filterSubprocessEnv({ env, mcpServers }).env.LEGACY_API_KEY).toBeUndefined();
  const empty = filterSubprocessEnv({ env, mcpServers: {} }).env;
  for (const key of ["LEGACY_API_KEY", "CHAT_API_KEY", "AUX_API_KEY"]) expect(empty[key]).toBeUndefined();
  expect(reads).toBe(0);
  expect(filterSubprocessEnv({ env }).env.LEGACY_API_KEY).toBe("alt");
  expect(reads).toBe(1);
});

test("Abbruch während der Flag-Probe startet kein Modell und vergiftet den nächsten Aufruf nicht", async () => {
  const signal = new AbortController();
  let first = true;
  setSpawnForTests(((o: Start) => {
    if (!first) return fakeSpawn(o);
    first = false;
    starts.push(o);
    let close!: () => void;
    let exit!: (code: number) => void;
    const proc = { pid: 0, stdin: { write() {}, end() {} },
      stdout: new ReadableStream<Uint8Array>({ start(c) { close = () => c.close(); } }),
      stderr: stream(""), exited: new Promise<number>(r => { exit = r; }),
      kill() { close(); exit(143); } };
    queueMicrotask(() => signal.abort());
    return proc;
  }) as unknown as typeof Bun.spawn);
  setRuntimeForTests({ terminate: proc => { proc.kill?.(); } });
  expect(await callClaude({ prompt: "Frage", lean: true, signal: signal.signal })).toEqual({ text: "", isError: true, aborted: true });
  expect(starts).toHaveLength(1);
  expect(starts[0].cmd).toContain("--help");
  expect(warning).not.toHaveBeenCalled();
  expect((await callAux("judge", "Neue Frage")).isError).toBe(false);
  expect(starts).toHaveLength(3);
  expect(starts[1].cmd).toContain("--help");
  expect(starts[2].cmd).toContain("--safe-mode");
});
