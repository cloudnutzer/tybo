/** Begrenzte Prozesse mit vollständigen, unvermischt ausgegebenen Protokollen. */
import { spawn, type ChildProcess } from "node:child_process";
import { closeSync, createReadStream, mkdtempSync, openSync, rmSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";

export const MAX_PROCESSES = 4;
export const TEST_FLAGS = ["--no-env-file", "test", "--timeout", "30000", "--preload", "./tests/preload-env.ts"];
export interface CheckProcess { name: string; command: string[] }
export interface ProcessOptions {
  cwd: string;
  concurrency?: number;
  signal?: AbortSignal;
  write?: (chunk: string) => void | Promise<void>;
}

/** Vor dem Signal erfassen: abgelöste Enkel gehören nicht zur Prozessgruppe. */
function descendants(roots: number[]): number[] {
  if (process.platform === "win32") return roots;
  const snapshot = Bun.spawnSync(["ps", "-axo", "pid=,ppid="], { stdout: "pipe", stderr: "ignore" });
  const children = new Map<number, number[]>();
  for (const row of snapshot.stdout.toString().trim().split("\n")) {
    const [pid, parent] = row.trim().split(/\s+/).map(Number);
    if (!pid || !parent) continue;
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent)!.push(pid);
  }
  const owned = new Set(roots);
  for (const pid of owned) for (const child of children.get(pid) ?? []) owned.add(child);
  return [...owned];
}

function killOwned(pids: number[], signal: NodeJS.Signals): void {
  for (const pid of [...pids].reverse()) {
    const targets = process.platform === "win32" ? [pid] : [-pid, pid];
    for (const target of targets) {
      try { process.kill(target, signal); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error; }
    }
  }
}

export async function runProcesses(jobs: CheckProcess[], options: ProcessOptions): Promise<number> {
  const concurrency = options.concurrency ?? Math.min(MAX_PROCESSES, availableParallelism());
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > MAX_PROCESSES) throw new Error(`Erlaubt sind ein bis ${MAX_PROCESSES} Prüfprozesse.`);
  if (!jobs.length) throw new Error("Keine Testdateien gefunden.");
  const logDir = mkdtempSync(join(tmpdir(), "tybo-check-"));
  const active = new Set<ChildProcess>();
  const write = options.write ?? (chunk => new Promise<void>((resolve, reject) => process.stdout.write(chunk, error => error ? reject(error) : resolve())));
  let next = 0;
  let failed = false;
  let output = Promise.resolve();
  let escalation: Promise<void> | undefined;
  let stopping = false;
  let workers: Promise<void>[] = [];
  const abort = () => {
    stopping = true;
    if (escalation) return;
    const owned = descendants([...active].flatMap(child => child.pid ? [child.pid] : []));
    killOwned(owned, "SIGTERM");
    escalation = new Promise(resolve => setTimeout(() => {
      killOwned(descendants(owned), "SIGKILL");
      resolve();
    }, 1000));
  };
  options.signal?.addEventListener("abort", abort, { once: true });
  try {
    workers = Array.from({ length: Math.min(concurrency, jobs.length) }, async () => {
      while (next < jobs.length && !stopping && !options.signal?.aborted) {
        const index = next++;
        const job = jobs[index];
        const log = join(logDir, `${index}.log`);
        const fd = openSync(log, "w");
        const start = performance.now();
        let code = 1;
        try {
          const child = spawn(job.command[0], job.command.slice(1), {
            cwd: options.cwd, env: process.env, detached: process.platform !== "win32", stdio: ["ignore", fd, fd],
          });
          active.add(child);
          code = await new Promise<number>(resolve => {
            child.once("error", () => resolve(1));
            child.once("close", exit => resolve(exit ?? 1));
          });
          active.delete(child);
        } finally { closeSync(fd); }
        if (code !== 0) failed = true;
        output = output.then(async () => {
          await write(`\nBereich ${job.name}: Exit ${code}, ${((performance.now() - start) / 1000).toFixed(2)} s\n`);
          for await (const chunk of createReadStream(log, { encoding: "utf8" })) await write(chunk);
          await write("\n");
        });
        await output;
      }
    });
    await Promise.all(workers);
    await escalation;
    return options.signal?.aborted ? 130 : failed ? 1 : 0;
  } catch (error) {
    abort();
    await Promise.allSettled(workers);
    await escalation;
    throw error;
  } finally {
    options.signal?.removeEventListener("abort", abort);
    rmSync(logDir, { recursive: true, force: true });
  }
}

export function processSignals(): { signal: AbortSignal; close(): void } {
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  return { signal: controller.signal, close() { process.off("SIGINT", stop); process.off("SIGTERM", stop); } };
}
