/** Echte Betriebssystem-Prozesse, ausschließlich eine selbst geschriebene CLI-Attrappe. */
import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installAgyFake } from "./agy-fixture";
import { until } from "./codex-fixture";
import { runAgyShortCall } from "../src/lib/engines/agy";
import { runAgyUsageCommand } from "../src/lib/engines/agy-usage-runner";
import { hostPlatform, signalTree } from "../src/lib/engines/platform";
import { waitForEngineExit, type EngineProc } from "../src/lib/engines/calls";

test.skipIf(process.platform !== "darwin")("AbortSignal beendet die Status-Attrappe samt widerspenstigem Kind, erst danach verschwindet cwd", async () => {
  const dir = mkdtempSync(join(tmpdir(), "agy-status-tree-"));
  const script = join(dir, "status.ts");
  writeFileSync(script, `import { writeFileSync } from "node:fs";
process.on("SIGINT", () => {});
process.on("SIGTERM", () => {});
setTimeout(() => process.exit(2), 20000);
if (process.argv[2] === "child") writeFileSync(process.argv[3], "bereit");
else Bun.spawn([process.execPath, import.meta.path, "child", process.argv[3]], { stdin: "ignore", stdout: "inherit", stderr: "inherit" });
`);
  const env = { AGY_AUTH: "account", HOME: dir, PATH: process.env.PATH };
  const fake = installAgyFake({ env, projectRoot: dir, realTimers: true });
  const procs: EngineProc[] = [], signals: string[] = [];
  let cwd = "";
  fake.runtime.spawn = ((options: Parameters<typeof Bun.spawn>[0]) => {
    const proc = Bun.spawn(options); procs.push(proc); return proc;
  }) as typeof Bun.spawn;
  fake.runtime.signal = (proc, signal) => { signals.push(signal); signalTree(proc, signal); };
  fake.runtime.groupAlive = hostPlatform.groupAlive;
  fake.runtime.waitForExit = (proc, ms) => waitForEngineExit([proc], ms);
  const controller = new AbortController();
  const pending = runAgyUsageCommand("/usage", { signal: controller.signal }, {
    env: () => env, cwd: () => dir, root: () => dir, canStart: () => true,
    call: options => {
      cwd = options.cwd!;
      return runAgyShortCall({ ...options, cmd: [process.execPath, script, "root", join(dir, "ready")] }, fake.runtime);
    },
  });
  try {
    await until(() => existsSync(join(dir, "ready")), 4000);
    controller.abort();
    expect(existsSync(cwd)).toBe(true);
    const started = Date.now();
    expect(await pending).toEqual({ status: "failed", reason: "aborted" });
    expect(Date.now() - started).toBeLessThan(6000);
    expect(signals).toEqual(["SIGINT", "SIGKILL"]);
    expect(procs.every(proc => !hostPlatform.groupAlive(proc.pid))).toBe(true);
    expect(existsSync(cwd)).toBe(false);
  } finally {
    controller.abort();
    for (const proc of procs) signalTree(proc, "SIGKILL");
    await waitForEngineExit(procs, 2000); await pending;
    fake.restore(); rmSync(dir, { recursive: true, force: true });
  }
});
