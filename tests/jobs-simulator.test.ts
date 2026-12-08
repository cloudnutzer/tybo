/** Gemeinsamer Simulator-Platz: Dateisperren und Attrappen, kein Simulator/Motor. */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { readFile, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { heavySlotFile, tryHeavySlot, type HeavySlot, type SlotProcesses } from "../src/lib/heavy-slot";
import { parseStartArgs } from "../src/lib/jobs/cli";
import { recoverJobs, stopJob } from "../src/lib/jobs/control";
import { tryJobSlot } from "../src/lib/jobs/queue";
import { runWatcher } from "../src/lib/jobs/runner";
import { jobFile, readStatus, writeStatus, type JobStatus } from "../src/lib/jobs/store";
import { fakeChild, fakeDeps, tempRoot, type FakeDeps } from "./jobs-fixture";

let root: string, cleanup: () => void, deps: FakeDeps, file: string, proc: SlotProcesses, n: number;
beforeEach(() => {
  ({ root, cleanup } = tempRoot("jobs-simulator-"));
  deps = fakeDeps(root); file = join(root, "check.lock"); n = 0;
  deps.jobsMax = 2; deps.simulatorLockFile = file;
  proc = { isAlive: pid => deps.proc.alive(pid), identity: pid => deps.proc.identity(pid), groupAlive: pid => deps.proc.groupAlive(pid) };
});
afterEach(() => cleanup());
const owner = (pid = process.pid) => ({ pid, identity: deps.proc.identity(pid), pipeline: "test", since: new Date().toISOString() });
async function job(over: Partial<JobStatus> = {}) {
  const id = deps.newId();
  const status: JobStatus = { version: 1, id, title: id, createdAt: new Date(n++).toISOString(), run: 1, runCreatedAt: new Date().toISOString(),
    phase: "queued", slot: "simulator", maxHours: 1, fullAccess: false, target: {}, ...over };
  await writeStatus(root, status);
  await Bun.write(jobFile(root, id, "brief"), "Simulator-Attrappe");
  return status;
}

test("explizite Option; keine Texterkennung; gemeinsamer Standardpfad", () => {
  expect(parseStartArgs(["--title", "X", "--text", "iOS Simulator"])).not.toHaveProperty("slot");
  expect(parseStartArgs(["--title", "X", "--text", "X", "--platz", "simulator", "--sofort"])).toMatchObject({ slot: "simulator", immediate: true });
  expect(parseStartArgs(["--title", "X", "--text", "X", "--platz", "geraten"])).toHaveProperty("error");
  expect(heavySlotFile({}, "/test-home")).toBe("/test-home/.local/state/tybo-pipeline/check.lock");
});

test("zweiter Simulator wartet, auch --sofort; dahinter ohne Simulator kein Vorbeiziehen", async () => {
  const first = await job();
  const a = await tryJobSlot(first, deps);
  expect(a?.simulator).toBeDefined();
  const second = await job({ immediate: true }), third = await job({ slot: undefined });
  expect(await tryJobSlot(second, deps)).toBeNull();
  expect(await readStatus(root, second.id)).toMatchObject({ phase: "queued", queueReason: "simulator" });
  expect(await tryJobSlot(third, deps)).toBeNull();
  await stopJob(first.id, deps); await a!.simulator!.release();
  const b = await tryJobSlot(second, deps);
  expect(b?.simulator).toBeDefined();
  await b!.simulator!.release();
  expect((await tryJobSlot(third, deps))?.status.phase).toBe("starting");
});

test("gleichzeitige Vergabe aus verschiedenen Projektordnern: nur ein Halter", async () => {
  const attempts = await Promise.all(Array.from({ length: 8 }, (_, i) => tryHeavySlot(file, owner(deps.procs.spawn(80200 + i)), proc)));
  expect(attempts.filter(Boolean)).toHaveLength(1);
  const raw = JSON.parse(await readFile(file, "utf8"));
  expect(raw).toMatchObject({ pid: expect.any(Number), pipeline: "test", since: expect.any(String) });
  await attempts.find(Boolean)!.release();
});

test("toter oder wiederverwendeter Halter wird übernommen; unklare Identität bleibt gesperrt", async () => {
  const pid = deps.procs.spawn(80300);
  let slot: HeavySlot | null = await tryHeavySlot(file, owner(pid), proc);
  deps.procs.living.delete(pid);
  slot = await tryHeavySlot(file, owner(), proc);
  expect(slot).not.toBeNull(); await slot!.release();
  deps.procs.spawn(pid);
  await tryHeavySlot(file, owner(pid), proc);
  deps.procs.identities.set(pid, "neuer Start");
  slot = await tryHeavySlot(file, owner(), proc);
  expect(slot).not.toBeNull(); await slot!.release();
  await tryHeavySlot(file, owner(pid), proc);
  expect(await tryHeavySlot(file, owner(), { ...proc, identity: () => null })).toBeNull();
});

test("nach Wächterabsturz hält der lebende Motor den Platz, bis Job-Recovery ihn beendet", async () => {
  const watcher = deps.procs.spawn(80400), motor = deps.procs.spawn(80401);
  const slot = await tryHeavySlot(file, owner(watcher), proc);
  await slot!.attach({ pid: motor, identity: deps.proc.identity(motor) });
  const old = await job({ phase: "running", startedAt: new Date().toISOString(), watcher: { pid: watcher, identity: deps.proc.identity(watcher) },
    claude: { pid: motor, identity: deps.proc.identity(motor) } });
  deps.procs.living.delete(watcher);
  expect(await tryHeavySlot(file, owner(), proc)).toBeNull();
  expect((await recoverJobs(deps)).aborted).toEqual([old.id]);
  const next = await tryHeavySlot(file, owner(), proc);
  expect(next).not.toBeNull(); await next!.release();
});

test("Restgruppe hält den Platz auch ohne Motor-Anführer; unsichere Freigabe bleibt aus", async () => {
  const watcher = deps.procs.spawn(80500), motor = deps.procs.spawn(80501);
  const d = { ...proc, groupAlive: (pid: number) => pid === motor };
  const slot = await tryHeavySlot(file, owner(watcher), d);
  await slot!.attach({ pid: motor, identity: deps.proc.identity(motor) });
  deps.procs.living.delete(watcher); deps.procs.living.delete(motor);
  await slot!.release();
  expect(await tryHeavySlot(file, owner(), d)).toBeNull();
  const next = await tryHeavySlot(file, owner(), proc);
  expect(next).not.toBeNull(); await next!.release();
});

test("Wächter trägt Motor vor der Freigabe ein und gibt den Platz nach Ende frei", async () => {
  const s = await job(); let hadChild = false;
  deps.spawnClaude = () => fakeChild(deps.procs.spawn(80600), Promise.resolve({ code: 0, signal: null }), () => {
    expect(JSON.parse(readFileSync(file, "utf8")).child).toEqual({ pid: 80600, identity: "start-80600" });
    hadChild = true;
  });
  await runWatcher(s.id, deps);
  expect(hadChild).toBe(true);
  expect(await readFile(file, "utf8").catch(() => null)).toBeNull();
  expect(await readStatus(root, s.id)).toMatchObject({ outcome: "no_report" });
});

test("abgeschaltete oder beschädigte Sperre: kein Motorstart, keine Übernahme auf Verdacht", async () => {
  const s = await job(); deps.simulatorLockFile = null;
  await runWatcher(s.id, deps);
  expect(deps.spawned).toHaveLength(0);
  expect(await readStatus(root, s.id)).toMatchObject({ outcome: "start_failed" });
  await writeFile(file, "kaputt");
  await expect(tryHeavySlot(file, owner(), proc)).rejects.toThrow("ohne lesbaren Besitzer");
  expect(await readFile(file, "utf8")).toBe("kaputt");
});


test("Fehler vor Motorstart gibt den bereits genommenen Simulator-Platz wieder frei", async () => {
  const s = await job(); await unlink(jobFile(root, s.id, "brief"));
  await runWatcher(s.id, deps);
  expect(deps.spawned).toHaveLength(0);
  expect(await readStatus(root, s.id)).toMatchObject({ outcome: "start_failed" });
  expect(await readFile(file, "utf8").catch(() => null)).toBeNull();
});
