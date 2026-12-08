/** Issue #937: Konfiguration, Chat-Adapter, tatsächliche Argumente und private Übergabedatei. */
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { callClaude, setSpawnForTests } from "../src/lib/claude";
import { readClaudeChatMcp, withClaudeMcpConfig, type ClaudeMcpServers } from "../src/lib/claude/mcp-config";
import { claudeOptionsFor, createClaudeEngine } from "../src/lib/engines/claude";
import { filterSubprocessEnv, logSubprocessEnvFilter, setMcpReaderForTests, setSubprocessEnvLoggerForTests, subprocessEnv } from "../src/lib/subprocess-env";
import { isolateShellEnv } from "./shell-env";

isolateShellEnv({ CLAUDE_AUTH: "subscription", ANTHROPIC_API_KEY: undefined, TYBO_SUBPROCESS_ENV_ALLOW: undefined,
  CHAT_API_KEY: "chat-kuenstlicher-wert", LEGACY_API_KEY: "alt-kuenstlicher-wert", OTHER_API_KEY: "anderer-kuenstlicher-wert" });

const SERVERS: ClaudeMcpServers = {
  local: { command: "example", args: ["--stdio"], env: { KEY: "${CHAT_API_KEY}" } },
  remote: { type: "http", url: "https://example.invalid/mcp", headers: { Authorization: "Bearer ${CHAT_API_KEY}" } },
};
type Start = { cmd: string[]; env: Record<string, string> };
let dir: string;
let starts: Start[];
let files: string[];
let configs: unknown[];
let legacyReads: number;
let warning: ReturnType<typeof spyOn<typeof console, "warn">>;

function stream(text: string): ReadableStream<Uint8Array> {
  return new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(text)); c.close(); } });
}

function fakeSpawn(o: Start) {
  starts.push(o);
  if (o.cmd.includes("--mcp-config")) {
    const file = o.cmd[o.cmd.indexOf("--mcp-config") + 1];
    files.push(file);
    expect(file.startsWith(join(dir, "data") + "/")).toBe(true);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(statSync(dirname(file)).mode & 0o777).toBe(0o700);
    configs.push(JSON.parse(readFileSync(file, "utf8")));
  }
  const result = { type: "result", subtype: "success", is_error: false, result: "Antwort", session_id: "session-1" };
  return { pid: 0, stdin: { write() {}, end() {} }, stdout: stream(JSON.stringify(o.cmd.includes("stream-json") ? result : [result]) + "\n"),
    stderr: stream(""), exited: Promise.resolve(0), kill() {} };
}

function put(config: unknown): void {
  writeFileSync(join(dir, "config", "claude-chat.json"), typeof config === "string" ? config : JSON.stringify(config));
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "tybo-chat-mcp-"));
  mkdirSync(join(dir, "config"));
  starts = []; files = []; configs = []; legacyReads = 0;
  setMcpReaderForTests(() => { legacyReads++; return new Set(["LEGACY_API_KEY"]); });
  setSubprocessEnvLoggerForTests(() => {});
  setSpawnForTests(fakeSpawn as unknown as typeof Bun.spawn);
  warning = spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  warning.mockRestore(); setSpawnForTests(null); setMcpReaderForTests(null); setSubprocessEnvLoggerForTests(null);
  rmSync(dir, { recursive: true, force: true });
});

for (const streaming of [false, true]) for (const resumeSessionId of [undefined, "session-alt"]) {
  const req = () => ({ prompt: "Chat", streaming, cwd: dir, timeoutMs: 1_000, resumeSessionId });
  const name = `${streaming ? "Strom" : "JSON"}, ${resumeSessionId ? "Resume" : "frisch"}`;

  test(`${name}: fehlende Liste erhält sämtliche bisherigen Quellen`, async () => {
    await createClaudeEngine().run(req());
    expect(starts).toHaveLength(1);
    expect(starts[0].cmd).not.toContain("--strict-mcp-config");
    expect(starts[0].cmd).not.toContain("--mcp-config");
    expect(starts[0].env.LEGACY_API_KEY).toBe("alt-kuenstlicher-wert");
    expect(starts[0].env.CHAT_API_KEY).toBeUndefined();
    expect(legacyReads).toBeGreaterThan(0);
  });

  test(`${name}: leere Liste sperrt MCP und dessen Umgebungsfreigaben`, async () => {
    put({ mcpServers: {} });
    await createClaudeEngine().run(req());
    expect(starts[0].cmd).toContain("--strict-mcp-config");
    expect(starts[0].cmd).not.toContain("--mcp-config");
    expect(starts[0].env.LEGACY_API_KEY).toBeUndefined();
    expect(starts[0].env.CHAT_API_KEY).toBeUndefined();
    expect(legacyReads).toBe(0);
    expect(existsSync(join(dir, "data"))).toBe(false);
  });

  test(`${name}: gesetzte Liste geht privat und unverändert an die CLI`, async () => {
    put({ mcpServers: SERVERS });
    const result = await createClaudeEngine().run(req());
    expect(result).toMatchObject({ text: "Antwort", isError: false, sessionId: "session-1", engine: "claude" });
    expect(starts).toHaveLength(1);
    expect(starts[0].cmd).toContain("--strict-mcp-config");
    expect(configs).toEqual([{ mcpServers: SERVERS }]);
    expect(starts[0].env.CHAT_API_KEY).toBe("chat-kuenstlicher-wert");
    expect(starts[0].env.LEGACY_API_KEY).toBeUndefined();
    expect(starts[0].env.OTHER_API_KEY).toBeUndefined();
    expect(legacyReads).toBe(0);
    const args = starts[0].cmd.join(" ");
    expect(args).not.toContain("kuenstlicher-wert");
    expect(args).not.toContain("Authorization");
    for (const flag of ["--safe-mode", "--tools", "--disable-slash-commands", "--no-session-persistence"]) expect(starts[0].cmd).not.toContain(flag);
    if (resumeSessionId) expect(starts[0].cmd[starts[0].cmd.indexOf("--resume") + 1]).toBe(resumeSessionId);
    for (const file of files) expect(existsSync(file)).toBe(false);
    expect(readdirSync(join(dir, "data"))).toEqual([]);
  });
}

test("Änderungen wirken ab dem nächsten Turn, ohne Session-Reset oder Kontoänderung", () => {
  const req = { prompt: "Chat", streaming: false, cwd: dir, timeoutMs: 1_000, resumeSessionId: "session-alt" };
  const first = claudeOptionsFor(req);
  put({ mcpServers: SERVERS });
  const second = claudeOptionsFor(req);
  put({ mcpServers: {} });
  const third = claudeOptionsFor(req);
  rmSync(join(dir, "config", "claude-chat.json"));
  expect(claudeOptionsFor(req).mcpServers).toBeUndefined();
  expect(first.mcpServers).toBeUndefined();
  expect(second.mcpServers).toEqual(SERVERS);
  expect(third.mcpServers).toEqual({});
  expect([first, second, third].map(o => o.resumeSessionId)).toEqual(["session-alt", "session-alt", "session-alt"]);
});

test.each(["kaputt", { mcpServers: [] }, { mcpServers: { falsch: { command: 4 } } }, { servers: {} }])("ungültige Konfiguration gibt keine alten Server frei: %j", config => {
  put(config);
  expect(readClaudeChatMcp(dir)).toEqual({});
});

test("Datei ohne Schlüssel ist wie keine Liste; andere MCP-Datei wird nicht umgedeutet", () => {
  put({});
  writeFileSync(join(dir, "config", "mcp-servers.json"), JSON.stringify({ servers: { alter: { command: "example" } } }));
  expect(readClaudeChatMcp(dir)).toBeUndefined();
});

test("parallele Übergaben erhalten eigene Dateien und räumen auch beim Fehler auf", async () => {
  const paths: string[] = [];
  let release!: () => void;
  const wait = new Promise<void>(r => { release = r; });
  const run = (reject: boolean) => withClaudeMcpConfig(SERVERS, dir, async args => {
    paths.push(args[2]);
    await wait;
    if (reject) throw new Error("künstlicher Fehler");
    return "ok";
  });
  const a = run(false);
  const b = run(true);
  expect(paths).toHaveLength(2);
  expect(paths[0]).not.toBe(paths[1]);
  for (const path of paths) expect(existsSync(path)).toBe(true);
  release();
  expect(await a).toBe("ok");
  await expect(b).rejects.toThrow("künstlicher Fehler");
  for (const path of paths) expect(existsSync(path)).toBe(false);
});

test("direkter Claude-Aufruf etwa der Fallback-Kette übernimmt keine Chat-Liste", async () => {
  put({ mcpServers: {} });
  await callClaude({ prompt: "Fallback", cwd: dir, outputFormat: "json" });
  expect(starts[0].cmd).not.toContain("--strict-mcp-config");
  expect(starts[0].cmd).not.toContain("--tools");
});

test("nur Referenzen der strikten Liste: Befehl, Argumente, Umgebung, URL und Header", () => {
  const keys = ["COMMAND_KEY", "ARG_KEY", "ENV_KEY", "URL_KEY", "HEADER_KEY"];
  const env = Object.fromEntries([...keys, "LEGACY_API_KEY", "UNRELATED_KEY"].map(key => [key, `kuenstlich-${key}`]));
  const mcpServers = {
    local: { command: "${COMMAND_KEY}", args: ["${ARG_KEY}"], env: { KEY: "${ENV_KEY}" } },
    remote: { type: "http", url: "https://example.invalid/${URL_KEY}", headers: { Authorization: "Bearer ${HEADER_KEY}" } },
  };
  const filtered = filterSubprocessEnv({ env, mcpServers }).env;
  for (const key of keys) expect(filtered[key]).toBe(env[key]);
  expect(filtered.LEGACY_API_KEY).toBeUndefined();
  expect(filtered.UNRELATED_KEY).toBeUndefined();
  expect(legacyReads).toBe(0);
});

test("strikte Liste ändert weder Anmeldeart noch feste Sperren oder ausdrückliche Freigaben", () => {
  const env = { CLAUDE_AUTH: "subscription", ANTHROPIC_API_KEY: "kuenstlich-anthropic",
    WEB_PASSWORD: "kuenstlich-web", WEB_PUSH_PRIVATE_KEY: "kuenstlich-push", APNS_KEY: "kuenstlich-apns",
    EXTRA_API_KEY: "kuenstlich-extra", TYBO_SUBPROCESS_ENV_ALLOW: "EXTRA_API_KEY,WEB_PASSWORD,APNS_KEY,ANTHROPIC_API_KEY" };
  const mcpServers = { server: { env: { KEY: "${WEB_PASSWORD}${WEB_PUSH_PRIVATE_KEY}${APNS_KEY}${ANTHROPIC_API_KEY}" } } };
  for (const servers of [mcpServers, {}]) {
    const filtered = filterSubprocessEnv({ env, mcpServers: servers }).env;
    for (const key of ["ANTHROPIC_API_KEY", "WEB_PASSWORD", "WEB_PUSH_PRIVATE_KEY", "APNS_KEY"]) expect(filtered[key]).toBeUndefined();
    expect(filtered.EXTRA_API_KEY).toBe("kuenstlich-extra");
    expect(filterSubprocessEnv({ env: { ...env, CLAUDE_AUTH: "apiKey" }, mcpServers: servers }).env.ANTHROPIC_API_KEY).toBe("kuenstlich-anthropic");
  }
  expect(legacyReads).toBe(0);
});

test("Hilfsaufruf vor Chat verbraucht dessen einmalige Filterdiagnose nicht", () => {
  put({ mcpServers: SERVERS });
  const lines: string[] = [];
  setSubprocessEnvLoggerForTests(line => lines.push(line));
  const env = { CHAT_API_KEY: "kuenstlich-chat", LEGACY_API_KEY: "kuenstlich-alt" };
  subprocessEnv({ cwd: dir, env, mcpServers: {}, logFilter: false });
  expect(lines).toEqual([]);
  logSubprocessEnvFilter({ cwd: dir, env });
  logSubprocessEnvFilter({ cwd: dir, env });
  expect(lines).toHaveLength(1);
  expect(lines[0]).toContain("LEGACY_API_KEY");
  expect(lines[0]).not.toContain("CHAT_API_KEY");
  expect(lines[0]).not.toContain("kuenstlich");
  expect(legacyReads).toBe(0);
});

test("mitgelieferte Vorlage ist gültig und schaltet MCP ausdrücklich ab", () => {
  put(readFileSync(join(import.meta.dir, "..", "config", "claude-chat.example.json"), "utf8"));
  expect(readClaudeChatMcp(dir)).toEqual({});
});
