import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AGY_STOP_WAIT_MS, checkAgyVersion, createAgyEngine } from "../src/lib/engines/agy";
import { ENGINE_EXIT_WAIT_MS, abortEngineCalls, registeredEngineCallCount, waitForEngineExit, type EngineProc } from "../src/lib/engines/calls";
import { hostPlatform, signalTree } from "../src/lib/engines/platform";
import { enableAgyRun, installAgyFake, type AgyFake } from "./agy-fixture";
import { until } from "./codex-fixture";
import type { EngineRequest, EngineResult } from "../src/lib/engines/types";

const owned: { dir: string; procs: EngineProc[]; fake: AgyFake; runs: Promise<EngineResult>[] }[] = [];
afterEach(async () => {
  for (const { dir, procs, fake, runs } of owned.splice(0)) {
    abortEngineCalls("agy-tree");
    // Auch der absichtlich ausgelagerte Enkel wird ausschließlich vom Test aufgeräumt.
    if (existsSync(join(dir, "leaf.pid"))) {
      const pid = Number(readFileSync(join(dir, "leaf.pid"), "utf8"));
      if (hostPlatform.groupAlive(pid)) procs.push({ pid, kill: () => {} });
    }
    for (const proc of procs) signalTree(proc, "SIGKILL");
    await waitForEngineExit(procs, 2_000);
    await Promise.allSettled(runs);
    expect(procs.every(proc => !hostPlatform.groupAlive(proc.pid))).toBe(true);
    fake.restore();
    rmSync(dir, { recursive: true, force: true });
  }
});

async function scene(mode: "stubborn" | "early" | "pipes" | "escape", auth: "apiKey" | "account" = "apiKey") {
  const dir = mkdtempSync(join(tmpdir(), "tybo-agy-tree-"));
  const file = join(dir, "lauf.tmp");
  writeFileSync(file, "Testkonfiguration");
  const fake = installAgyFake({ realTimers: true,
    env: { HOME: dir, PATH: process.env.PATH, AGY_AUTH: auth, GEMINI_API_KEY: "synthetischer-schluessel", TYBO_AGY_PATH: process.execPath } });
  await checkAgyVersion();
  enableAgyRun(fake, auth === "account" ? { auth, billing: "subscription" } : { auth, billing: "usage" });
  fake.runtime.adapter!.prepare = () => ({
    args: [new URL("./fixtures/agy-process-tree.ts", import.meta.url).pathname, "root", dir, mode],
    env: { PATH: process.env.PATH ?? "", HOME: dir }, accounting: auth === "account" ? { auth, billing: "subscription" } : { auth, billing: "usage" },
    cleanup: mode === "escape" ? undefined : () => {
      expect(procs.every(proc => !hostPlatform.groupAlive(proc.pid))).toBe(true);
      expect(existsSync(file)).toBe(true);
      rmSync(file);
    },
  });
  const procs: EngineProc[] = [];
  const signals: string[] = [];
  fake.runtime.spawn = ((options: Parameters<typeof Bun.spawn>[0]) => {
    const proc = Bun.spawn(options); procs.push(proc); return proc;
  }) as typeof Bun.spawn;
  fake.runtime.signal = (proc, signal) => { signals.push(signal); signalTree(proc, signal); };
  fake.runtime.groupAlive = hostPlatform.groupAlive;
  fake.runtime.waitForExit = (proc, ms) => waitForEngineExit([proc], ms);
  const runs: Promise<EngineResult>[] = [];
  owned.push({ dir, procs, fake, runs });
  const pid = (role: string) => Number(readFileSync(join(dir, `${role}.pid`), "utf8"));
  const start = (extra: Partial<EngineRequest> = {}) => {
    const run = createAgyEngine().run({ prompt: "Test", model: "gemini-4-neon", cwd: dir, streaming: true, timeoutMs: 15_000, abortKey: "agy-tree", ...extra });
    runs.push(run); return run;
  };
  return { dir, file, procs, signals, pid, start };
}

for (const auth of ["apiKey", "account"] as const) test.skipIf(process.platform !== "darwin")(`${auth}: caffeinate, MCP, Shell und Enkel ignorieren SIGINT/SIGTERM; /stop wartet bis SIGKILL und leerer Gruppe`, async () => {
  const s = await scene("stubborn", auth);
  const run = s.start();
  await until(() => existsSync(join(s.dir, "ready")), 10_000);
  const pgid = s.procs[0].pid;
  const ids = [pgid, s.pid("root"), s.pid("mcp"), s.pid("shell"), s.pid("leaf")];
  const ps = Bun.spawnSync(["ps", "-o", "pid,pgid,ppid", "-p", ids.join(",")]);
  expect(ps.exitCode).toBe(0);
  const rows = ps.stdout.toString().trim().split("\n").slice(1).map(line => line.trim().split(/\s+/).map(Number));
  // caffeinate kann das Hauptprogramm per exec unter derselben PID starten.
  expect(rows).toHaveLength(new Set(ids).size);
  expect(rows.every(row => row[1] === pgid)).toBe(true);
  console.log(`macOS agy ${auth}, ps -o pid,pgid,ppid:\n${ps.stdout.toString().trim()}`);
  const stoppedAt = Date.now();
  expect(existsSync(s.file)).toBe(true);
  expect(abortEngineCalls("agy-tree")).toBe(1);
  const result = await run;
  expect(result).toMatchObject({ aborted: true, isError: true, tools: { unknown: true } });
  expect(s.signals).toEqual(["SIGINT", "SIGKILL"]);
  expect(Date.now() - stoppedAt).toBeGreaterThanOrEqual(AGY_STOP_WAIT_MS);
  expect(Date.now() - stoppedAt).toBeLessThan(ENGINE_EXIT_WAIT_MS + 1_000);
  expect(hostPlatform.groupAlive(pgid)).toBe(false);
  expect(existsSync(s.file)).toBe(false);
  for (const role of ["root", "mcp", "leaf"]) {
    expect(readFileSync(join(s.dir, `${role}.signals`), "utf8")).toContain("SIGINT");
  }
  expect(registeredEngineCallCount()).toBe(0);
});

for (const mode of ["early", "pipes"] as const) test.skipIf(process.platform !== "darwin")(`vollständiges Ergebnis, ${mode === "early" ? "Gruppenführer endet" : "offene Pipes und hängendes Prozessende"}: Erfolg erst nach leerer Gruppe`, async () => {
  const s = await scene(mode);
  const result = await s.start({ idleTimeoutMs: 1_000 });
  expect(result).toMatchObject(mode === "early" ? { isError: false, text: "Fertig" } : { isError: true, aborted: true });
  expect(result.timedOut).toBeUndefined();
  expect(s.signals).toEqual(["SIGINT", "SIGKILL"]);
  expect(hostPlatform.groupAlive(s.procs[0].pid)).toBe(false);
  expect(existsSync(s.file)).toBe(false);
});

test.skipIf(process.platform !== "darwin")("bekannte Grenze: Enkel mit eigener Gruppe ist von /stop nicht erfasst, afterEach räumt ihn auf", async () => {
  const s = await scene("escape");
  const run = s.start();
  await until(() => existsSync(join(s.dir, "ready")), 10_000);
  const leaf = s.pid("leaf");
  const ps = Bun.spawnSync(["ps", "-o", "pid,pgid,ppid", "-p", [s.procs[0].pid, s.pid("mcp"), leaf].join(",")]);
  expect(ps.exitCode).toBe(0);
  console.log(`macOS agy ausgelagerter Enkel, ps -o pid,pgid,ppid:\n${ps.stdout.toString().trim()}`);
  expect(hostPlatform.groupAlive(leaf)).toBe(true);
  expect(leaf).not.toBe(s.procs[0].pid);
  abortEngineCalls("agy-tree");
  expect(await run).toMatchObject({ aborted: true });
  expect(hostPlatform.groupAlive(s.procs[0].pid)).toBe(false);
  expect(hostPlatform.groupAlive(leaf)).toBe(true);
});
