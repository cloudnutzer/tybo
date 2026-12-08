/**
 * P03/P08/P10/P11/P12/P13/P14: Schlüssel-Proben mit agy 1.5.18/macOS vom 28.11.2026.
 * Gesprächskennungen, temporäre Pfade und error_id wurden ersetzt. Keine Konto-Proben.
 * empty-success und die im Code gebauten Ereignisse sind synthetisch (kein Windows-Nachweis).
 */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { agyToolUse, createAgyStream, parseAgyError } from "../src/lib/engines/agy-stream";
import { classifyTurnTools, foreignReason, MAX_COMMAND_CHARS } from "../src/lib/turn-tools";
import { toolLabel } from "../src/lib/engines/tool-labels";
import { AGY_MAX_LINE_BYTES } from "../src/lib/engines/agy";
import { createLineReader } from "../src/lib/engines/lines";
import { ag } from "./agy-fixture";

const enc = new TextEncoder();
const fixture = (name: string) => readFileSync(new URL(`./fixtures/agy-${name}.jsonl`, import.meta.url), "utf8");
const jsonl = (events: object[]) => events.map(event => JSON.stringify(event)).join("\n");

function parse(chunks: Uint8Array[]) {
  const stream = createAgyStream();
  let partial = "";
  const reader = createLineReader(line => {
    const event = stream.readLine(line);
    if (event?.type === "step_update" && event.text) partial += event.text;
  }, AGY_MAX_LINE_BYTES);
  for (const chunk of chunks) reader.push(chunk);
  reader.end();
  return { sessionId: stream.sessionId, result: stream.result, partial, tools: stream.tools, usage: stream.usage, stats: stream.stats };
}

for (const text of [fixture("p03"), jsonl([
  ag.init("utf8"), ag.step("Grüße 😀 ", "utf8"), ag.step("日本語\n", "utf8", 1, "DONE"), ag.result("Grüße 😀 日本語\n", "utf8"),
])]) test("jede Byte-Grenze innerhalb UTF-8 und JSON liefert denselben vollständigen Lauf", () => {
  const bytes = enc.encode(text);
  const expected = parse([bytes]);
  expect(expected.result?.isError).toBe(false);
  expect(expected.result?.text).toBe(expected.partial);
  for (let split = 0; split <= bytes.length; split++) {
    expect(parse([bytes.subarray(0, split), bytes.subarray(split)])).toEqual(expected);
  }
  expect(parse([...bytes].map(byte => new Uint8Array([byte])))).toEqual(expected);
  expect(parse([enc.encode(text.replaceAll("\n", "\r\n"))])).toEqual(expected);
});

test("P08: beide Antworten vollständig, ohne doppelten Abschlusstext und ohne kumulierte Tokens", () => {
  const text = fixture("p08");
  const bytes = enc.encode(text);
  const result = parse([...bytes].map(byte => new Uint8Array([byte])));
  const answer = "KIESEL731\nVerstanden. Es waren keine offenen Aufgaben aktiv.\n";
  expect(result.sessionId).toBe("fixture-p08");
  expect(result.result).toMatchObject({ text: answer, isError: false });
  expect(result.partial).toBe(answer);
  expect(result.tools).toEqual({ uses: [] });
  expect(result.usage).toEqual({ inputTokens: 19773, outputTokens: 148, cachedInputTokens: 15205, reasoningOutputTokens: 131 });
  expect(result.stats).toEqual({ malformedLines: 0, unknownEvents: 0 });
});

test("alle Beleg-Fixtures sind maskiert und unabhängig von lokalen Probeordnern", () => {
  for (const name of ["p03", "p08", "p10", "p11", "p12", "p13", "p14"]) {
    const sources = [fixture(name)];
    if (["p12", "p13", "p14"].includes(name)) sources.push(readFileSync(new URL(`./fixtures/agy-${name}.stderr.txt`, import.meta.url), "utf8"));
    for (const text of sources) {
      expect(text).not.toMatch(/\/Users\/|\/private\/tmp\/|AIza[\w-]+|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/i);
      for (const match of text.matchAll(/"conversation_id"\s*:\s*"([^"]+)"/g)) expect(match[1]).toBe(`fixture-${name}`);
      for (const match of text.matchAll(/"error_id"\s*:\s*"([^"]+)"/g)) expect(match[1]).toBe("fixture-error");
    }
  }
});

test("beschädigte Zeilen und unbekannte Ereignisse werden gezählt, Denktexte bleiben intern", () => {
  const stream = createAgyStream();
  stream.readLine(JSON.stringify(ag.init("agy-session")));
  for (const line of ["{kaputt", "null", "[]", '{"event":"step_update","step_update":null}']) {
    expect(stream.readLine(line)).toBeUndefined();
  }
  for (const event of [
    { event: "new_event", text_delta: "vertraulicher Denktext" },
    { event: "step_update", step_update: { conversation_id: "agy-session", step_index: 1, state: "ACTIVE", step_type: "thinking", text_delta: "vertraulicher Denktext" } },
  ]) expect(stream.readLine(JSON.stringify(event))).toBeUndefined();
  expect(stream.stats).toEqual({ malformedLines: 4, unknownEvents: 2 });
  expect(stream.readLine(JSON.stringify(ag.step("Sichtbar")))?.type).toBe("step_update");
  stream.readLine(JSON.stringify(ag.result("Sichtbar")));
  expect(stream.result).toMatchObject({ text: "Sichtbar", isError: false });
  expect(stream.tools.unknown).toBe(true);
  expect(JSON.stringify(stream.result)).not.toContain("Denktext");
});

test("AGY_ERROR nutzt nur die letzte markierte Zeile, verwirft Rohtext und maskiert vor der Einstufung", () => {
  const key = "synthetisch-API_KEY_INVALID-geheim";
  const token = "AIza" + "API_KEY_INVALID".repeat(3);
  const line = (short_error: string) => `AGY_ERROR: ${JSON.stringify({ short_error, error_id: "privater-marker", path: "/private/geheimer-pfad" })}`;
  expect(parseAgyError(line(`${key} ${token}`), key)).toEqual({ text: "agy hat einen Fehler gemeldet.", errorKind: "other" });
  expect(parseAgyError(line("API_KEY_INVALID"))?.errorKind).toBe("auth");
  expect(parseAgyError(`${line("API_KEY_INVALID")}\nanderer Logtext\n${line("unbekannter Fehler")}\n`))
    .toEqual({ text: "agy hat einen Fehler gemeldet.", errorKind: "other" });
  expect(parseAgyError("AGY_ERROR: {beschädigt")?.errorKind).toBe("other");
  expect(parseAgyError('AGY_ERROR: null')?.errorKind).toBe("other");
  expect(parseAgyError("gewöhnlicher stderr-Text")).toBeUndefined();
  expect(parseAgyError('AGY_ERROR: {"status":"PERMISSION_DENIED","error_code":403}'))
    .toEqual({ text: "agy: Der Zugriff wurde verweigert; eine Kontosperre ist damit nicht nachgewiesen.", errorKind: "auth", errorDetail: "permission_denied" });
});

for (const [name, tools, usage] of [
  ["p10", ["Bash", "Read"], { inputTokens: 31626, outputTokens: 215, cachedInputTokens: 16708, reasoningOutputTokens: 126 }],
  ["p11", ["mcp__agy_probe__probe_echo"], { inputTokens: 20760, outputTokens: 450, cachedInputTokens: 8097, reasoningOutputTokens: 361 }],
] as const) test(`${name}: ACTIVE/DONE ergeben vollständige Werkzeuge und einmaligen Verbrauch`, () => {
  const result = parse([enc.encode(fixture(name))]);
  expect(result.result?.isError).toBe(false);
  expect(result.result?.text).toBe(result.partial);
  expect(result.partial.endsWith("\n")).toBe(true);
  expect(result.tools.unknown).toBeUndefined();
  expect(result.tools.uses.map(tool => tool.name)).toEqual([...tools]);
  expect(result.usage).toEqual(usage);
  if (name === "p10") expect(result.tools.uses).toEqual([
    { name: "Bash", command: "printf probe-ok > probe.txt" }, { name: "Read", path: "/fixture/work/p10/probe.txt" },
  ]);
});

test("Verbrauch nur aus DONE-Antwortschritten, einmal je Gespräch und Index, ohne result.usage", () => {
  const usage = { input_tokens: 10, output_tokens: 4, thinking_tokens: 3, cache_read_tokens: 8, total_tokens: 14 };
  const stream = createAgyStream();
  const emit = (event: object) => stream.readLine(JSON.stringify(event));
  emit(ag.init("main"));
  emit(ag.step("", "main", 4, "ACTIVE", usage));
  expect(stream.usage).toBeUndefined();
  const done = ag.step("", "main", 4, "DONE", usage);
  emit(done); emit(done);
  emit(ag.step("", "child", 4, "DONE", usage));
  const tool = ag.tool("search_web", {}, 5, "main", "DONE");
  emit({ ...tool, step_update: { ...tool.step_update, usage } });
  const end = ag.result("Fertig", "main");
  emit({ ...end, result: { ...end.result, usage: { input_tokens: 999999, output_tokens: 999999 } } });
  expect(stream.usage).toEqual({ inputTokens: 36, outputTokens: 8, reasoningOutputTokens: 6, cachedInputTokens: 16 });
});

test("DONE ohne ACTIVE und doppelte DONE liefern je Gespräch und Index genau ein Werkzeug", () => {
  const stream = createAgyStream();
  const events = [ag.init("main"), ag.tool("search_web", {}, 42, "main", "DONE"),
    ag.tool("search_web", {}, 42, "main", "DONE"), ag.tool("read_file", { Path: "lokal.txt" }, 42, "child", "DONE")];
  const seen = events.map(event => stream.readLine(JSON.stringify(event))).filter(event => event?.type === "step_update" && event.tool);
  expect(seen).toHaveLength(2);
  expect(stream.tools).toMatchObject({ unknown: true, uses: [{ name: "WebSearch" }, { name: "Read", path: "lokal.txt" }] });
  stream.readLine(JSON.stringify(ag.result("Fertig", "main")));
  expect(stream.tools.unknown).toBeUndefined();
});

test("DONE ergänzt Parameter, widersprüchliche Befehle bleiben beim Herkunftstor unbekannt", () => {
  const stream = createAgyStream();
  const emit = (event: object) => stream.readLine(JSON.stringify(event));
  emit(ag.init("agy-session"));
  emit(ag.tool("call_mcp_tool", { ServerName: "probe" }));
  emit(ag.tool("call_mcp_tool", { ToolName: "echo" }, 2, "agy-session", "DONE"));
  expect(stream.tools.uses).toEqual([{ name: "mcp__probe__echo" }]);
  emit(ag.tool("run_command", { CommandLine: "curl https://example.test" }, 3));
  emit(ag.tool("run_command", { CommandLine: "pwd" }, 3, "agy-session", "DONE"));
  emit(ag.result("Fertig"));
  expect(classifyTurnTools(stream.tools, "/fake/project").status).toBe("unknown");
});

test("Werkzeugabbildung nutzt gemeinsame Fortschrittsnamen und das Herkunftstor", () => {
  for (const [name, input, expected, label, foreign] of [
    ["run_command", { CommandLine: "pwd" }, { name: "Bash", command: "pwd" }, "Befehl ausführen", false],
    ["view_file", { AbsolutePath: "/fixture/file" }, { name: "Read", path: "/fixture/file" }, "Datei lesen", false],
    ["read_file", { Path: "file" }, { name: "Read", path: "file" }, "Datei lesen", false],
    // Namen aus dem Änderungsprotokoll, keine geprobten Werkzeugaufrufe.
    ["list_dir", {}, { name: "Glob" }, "Dateien suchen", false],
    ["find_by_name", {}, { name: "Glob" }, "Dateien suchen", false],
    ["grep_search", {}, { name: "Grep" }, "Code durchsuchen", false],
    ["search_web", {}, { name: "WebSearch" }, "Websuche", true],
    ...["read_url_content", "open_browser_url", "read_browser_page", "browser_click_element"].map(name =>
      [name, {}, { name: "WebFetch" }, "Seite abrufen", true] as const),
    ...["invoke_subagent", "browser_subagent"].map(name => [name, {}, { name: "Task" }, "Aufgabe weitergeben", true] as const),
    ["call_mcp_tool", { ServerName: "probe-server", ToolName: "echo" }, { name: "mcp__probe-server__echo" }, "Werkzeug: probe server", true],
  ] as const) {
    const tool = agyToolUse(name, input);
    expect(tool).toEqual(expected);
    expect(toolLabel(tool.name)).toBe(label);
    expect(foreignReason(tool) !== null).toBe(foreign);
  }
  for (const name of ["new_external_reader", "codebase_search", "Bash", "Read", "run_command", "call_mcp_tool"]) {
    expect(foreignReason(agyToolUse(name, {}))).not.toBeNull();
  }
  const command = `printf '${"x".repeat(MAX_COMMAND_CHARS)}'; curl https://example.test`;
  const tool = agyToolUse("run_command", { CommandLine: command });
  expect(tool.command).toBe(command);
  expect(foreignReason(tool)).not.toBeNull();
});

test("Schreibwerkzeuge aus Binary, nicht geprobt: Write/Edit auch ohne gültigen Pfad", () => {
  for (const [name, mapped, label] of [
    ["write_to_file", "Write", "Datei schreiben"], ["write_file", "Write", "Datei schreiben"],
    ["replace_file_content", "Edit", "Datei bearbeiten"], ["multi_replace_file_content", "Edit", "Datei bearbeiten"],
  ]) {
    for (const input of [{ TargetFile: "/fixture/local.txt" }, { AbsolutePath: "/fixture/local.txt" },
      { TargetFile: 17, AbsolutePath: "/fixture/local.txt" }]) {
      expect(agyToolUse(name, input)).toEqual({ name: mapped, path: "/fixture/local.txt" });
    }
    for (const input of [undefined, null, [], {}, { TargetFile: false, AbsolutePath: [] }, { TargetFile: "", AbsolutePath: " " }]) {
      const tool = agyToolUse(name, input);
      expect(tool).toEqual({ name: mapped });
      expect(toolLabel(tool.name)).toBe(label);
      expect(foreignReason(tool)).toBeNull();
    }
  }
});

test("init.tools ist nur Bestand; MCP-Arguments werden weder Befehl noch zusätzlicher Aufruf", () => {
  const stream = createAgyStream();
  const init = ag.init("agy-session");
  stream.readLine(JSON.stringify({ ...init, init: { ...init.init, tools: ["search_web", "account_connector"] } }));
  expect(stream.tools.uses).toEqual([]);
  const input = { ServerName: "probe", ToolName: "echo", Arguments: { value: "synthetischer-argumentwert" } };
  for (const state of ["ACTIVE", "DONE"]) stream.readLine(JSON.stringify(ag.tool("call_mcp_tool", input, 2, "agy-session", state)));
  stream.readLine(JSON.stringify(ag.result("Fertig")));
  expect(stream.tools).toEqual({ uses: [{ name: "mcp__probe__echo" }] });
  expect(JSON.stringify(stream.tools)).not.toContain("synthetischer-argumentwert");
});

test("MCP-Parameter mit ungültigen oder mehrdeutigen Namen bleiben unbekannt und fremd", () => {
  for (const parameters of [
    { ServerName: "a__b", ToolName: "echo" }, { ServerName: "a_", ToolName: "echo" },
    { ServerName: "server", ToolName: "a__b" }, { ServerName: "server/name", ToolName: "echo" },
    { ServerName: "server", ToolName: "echo\nweiter" }, { ServerName: 42, ToolName: "echo" },
    { ServerName: "server", ToolName: {} }, { ServerName: "server" },
  ]) {
    const tool = agyToolUse("call_mcp_tool", parameters);
    expect(tool).toEqual({ name: "call_mcp_tool", source: "agy-unknown" });
    expect(toolLabel(tool.name)).toBe("Werkzeug: call_mcp_tool");
    expect(foreignReason(tool)).not.toBeNull();
  }
  expect(agyToolUse("fremd/name\n", {})).toEqual({ name: "agy_unknown", source: "agy-unknown" });
});
