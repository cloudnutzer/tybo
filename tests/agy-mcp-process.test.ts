import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { checkAgyVersion, createAgyEngine, createDefaultAgyAdapter } from "../src/lib/engines/agy";
import { abortEngineCalls, waitForEngineExit, type EngineProc } from "../src/lib/engines/calls";
import { hostPlatform, signalTree } from "../src/lib/engines/platform";
import type { EngineRequest, EngineResult } from "../src/lib/engines/types";
import { installAgyFake, type AgyFake, type AgySpawnOptions } from "./agy-fixture";
import { agyMcpScene, mcpFileHashes, MODEL_MARK } from "./agy-mcp-fixture";
import { until } from "./codex-fixture";

let scene: ReturnType<typeof agyMcpScene>, fake: AgyFake;
const processes: EngineProc[] = [], runs: Promise<EngineResult>[] = [], directories: string[] = [];
let cleanups = 0;
let globalBefore: Record<string, string>;
beforeEach(async () => {
  scene = agyMcpScene(); cleanups = 0;
  scene.file(join(scene.home, ".gemini", "config", "mcp_config.json"), { mcpServers: { nativ: { command: "unbekannt", disabled: true } } });
  scene.file(join(scene.home, ".gemini", "antigravity-cli", "settings.json"), { modelProvider: "", useG1Credits: false });
  scene.file(join(scene.home, ".claude.json"), { mcpServers: {} });
  globalBefore = mcpFileHashes(scene.home);
  scene.sources({ probe: { command: process.execPath,
    args: ["--no-env-file", new URL("./fixtures/agy-mcp-server.ts", import.meta.url).pathname],
    env: { PROBE_OUTPUT: join(scene.dir, "probe.json"), PROBE_DUMP: "synthetic" } } });
  fake = installAgyFake({ realTimers: true, platform: "darwin", env: { ...scene.env, TYBO_AGY_PATH: process.execPath }, projectRoot: scene.cwd });
  await checkAgyVersion();
  fake.runtime.release = { apiKey: true, account: false };
  const adapter = createDefaultAgyAdapter();
  fake.runtime.adapter = { ...adapter, prepare: async (req, env) => {
    const launch = await adapter.prepare(req, env);
    expect(launch.env.GEMINI_API_KEY).toBe(MODEL_MARK);
    const directory = launch.args[launch.args.indexOf("--add-dir") + 1]; directories.push(directory);
    expect(readFileSync(join(directory, ".agents", "mcp_config.json"), "utf8")).not.toContain(MODEL_MARK);
    return { ...launch,
      cleanup: async () => {
        expect(processes.every(proc => !hostPlatform.groupAlive(proc.pid))).toBe(true);
        cleanups++; await launch.cleanup?.();
      } };
  } };
  fake.runtime.spawn = ((options: AgySpawnOptions) => {
    // Versionsvertrag ist synthetisch; Prozessbaumprüfung nutzt das echte Host-System.
    if (process.platform !== "darwin" && options.cmd?.[0] === "/usr/bin/caffeinate") options = { ...options, cmd: options.cmd.slice(2) };
    const cmd = [...options.cmd!];
    const bin = cmd.indexOf(process.execPath);
    cmd.splice(bin + 1, 0, "--no-env-file", new URL("./fixtures/agy-mcp-host.ts", import.meta.url).pathname);
    expect(cmd.join(" ")).not.toContain(MODEL_MARK);
    expect(options.env?.GEMINI_API_KEY).toBe(MODEL_MARK);
    const proc = Bun.spawn({ ...options, cmd }); processes.push(proc); return proc;
  }) as typeof Bun.spawn;
  fake.runtime.groupAlive = hostPlatform.groupAlive;
  fake.runtime.waitForExit = (proc, ms) => waitForEngineExit([proc], ms);
  fake.runtime.signal = signalTree;
});
afterEach(async () => {
  for (const proc of processes) signalTree(proc, "SIGKILL");
  await waitForEngineExit(processes, 2_000);
  await Promise.allSettled(runs);
  expect(processes.every(proc => !hostPlatform.groupAlive(proc.pid))).toBe(true);
  expect(mcpFileHashes(scene.home)).toEqual(globalBefore);
  processes.length = 0; runs.length = 0; directories.length = 0;
  fake.restore(); scene.restore();
});
function start(extra: Partial<EngineRequest> = {}) {
  const run = createAgyEngine().run({ prompt: "probe_echo", model: "gemini-4-neon", cwd: scene.cwd,
    streaming: true, timeoutMs: 15_000, abortKey: "agy-mcp-process", ...extra });
  runs.push(run); return run;
}

test.skipIf(process.platform === "win32")("Resume erhält einen neuen Zusatzordner und einen neu erreichbaren echten MCP-Server", async () => {
  const first = await start();
  expect(first).toMatchObject({ isError: false, text: "MCP_PROBE_OK_854" });
  expect(existsSync(directories[0])).toBe(false);
  const child = JSON.parse(readFileSync(join(scene.dir, "probe.json"), "utf8"));
  expect(child.names).not.toContain("GEMINI_API_KEY");
  expect(JSON.stringify(child)).not.toContain(MODEL_MARK);
  const firstPid = child.pid;
  const second = await start({ resumeSessionId: first.sessionId, resumeSessionBinding: first.sessionBinding });
  expect(second).toMatchObject({ isError: false, text: "MCP_PROBE_OK_854", sessionId: first.sessionId, sessionBinding: first.sessionBinding });
  expect(directories[1]).not.toBe(directories[0]);
  expect(JSON.parse(readFileSync(join(scene.dir, "probe.json"), "utf8")).pid).not.toBe(firstPid);
  expect(readFileSync(join(scene.dir, "probe.json.calls"), "utf8")).toBe("probe_echo\nprobe_echo\n");
  expect(directories.every(dir => !existsSync(dir))).toBe(true);
  expect(cleanups).toBe(2);
});

test.skipIf(process.platform === "win32")("signalTree beendet agy-Attrappe, echten Starter und wartendes MCP-Kind vor cleanup", async () => {
  const run = start({ prompt: "probe_wait" });
  await until(() => existsSync(join(scene.dir, "probe.json.calls")), 10_000);
  const { pid, starter } = JSON.parse(readFileSync(join(scene.dir, "probe.json"), "utf8"));
  const group = processes[0].pid;
  const ps = Bun.spawnSync(["/bin/ps", "-o", "pid,pgid,ppid", "-p", [group, starter, pid].join(",")]);
  expect(ps.exitCode).toBe(0);
  const rows = ps.stdout.toString().trim().split("\n").slice(1).map(line => line.trim().split(/\s+/).map(Number));
  expect(rows).toHaveLength(3);
  expect(rows.every(row => row[1] === group)).toBe(true);
  expect(cleanups).toBe(0); expect(existsSync(directories[0])).toBe(true);
  expect(abortEngineCalls("agy-mcp-process")).toBe(1);
  expect(await run).toMatchObject({ aborted: true });
  expect(hostPlatform.groupAlive(group)).toBe(false);
  expect(cleanups).toBe(1); expect(existsSync(directories[0])).toBe(false);
});
