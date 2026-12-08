/** GR1-07: echte Statussperren und Wächter, ausschließlich Motor- und Versandattrappen. */
import { afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { claudeProjectDir } from "../src/lib/engines/claude-notes";
import * as fileLock from "../src/lib/file-lock";
import { parseStartArgs, runJobCli, type JobCliOptions } from "../src/lib/jobs/cli";
import { recoverJobs, stopJob } from "../src/lib/jobs/control";
import { jobDuration } from "../src/lib/jobs/notice";
import { queuePosition, tryJobSlot, waitForJobSlot } from "../src/lib/jobs/queue";
import { resolveJobsMax } from "../src/lib/jobs/queue-settings";
import { answerJob, resumeJob, resumeMessage } from "../src/lib/jobs/resume";
import { runWatcher, startJob, type StartInput } from "../src/lib/jobs/runner";
import { accountWork, jobFile, readAllStatuses, readStatus, resumeBlockReason, writeStatus, type JobStatus } from "../src/lib/jobs/store";
import { fakeChild, fakeDeps, tempRoot, type FakeDeps } from "./jobs-fixture";

let root: string, cleanup: () => void, deps: FakeDeps;
let watchers: Promise<number>[], ends: Map<string, () => void>, serial: number;
beforeEach(() => {
  ({ root, cleanup } = tempRoot("jobs-queue-"));
  deps = fakeDeps(root);
  deps.jobsMax = 2;
  deps.sleep = () => Bun.sleep(5);
  deps.claudeEnv = () => ({ HOME: root });
  watchers = []; ends = new Map(); serial = 0;
  deps.spawnWatcher = (id, run) => {
    watchers.push(runWatcher(id, deps, run));
    return { pid: process.pid };
  };
  deps.spawnClaude = spec => {
    deps.spawned.push(spec);
    const pid = deps.procs.spawn(70000 + deps.spawned.length);
    let end!: () => void;
    const exited = new Promise<{ code: number; signal: null }>(resolve => { end = () => { deps.procs.living.delete(pid); resolve({ code: 0, signal: null }); }; });
    ends.set(spec.id, end);
    return fakeChild(pid, exited, () => writeFileSync(jobFile(root, spec.id, "report"), "Erledigt."));
  };
});
afterEach(async () => {
  for (const s of await readAllStatuses(root)) if (s.phase !== "ended") await stopJob(s.id, deps);
  for (const end of ends.values()) end();
  await Promise.all(watchers);
  cleanup();
});
const input = (over: Partial<StartInput> = {}): StartInput => ({ title: `Auftrag ${++serial}`, brief: `Arbeit ${serial}`, target: { chatId: "web" }, maxHours: 1, fullAccess: false, ...over });
async function start(over: Partial<StartInput> = {}) {
  const result = await startJob(input(over), deps);
  if (!result.ok) throw new Error(result.error);
  return result;
}
async function until(check: () => boolean | Promise<boolean>) {
  for (let i = 0; i < 400; i++) { if (await check()) return; await Bun.sleep(5); }
  throw new Error("Zustand nicht erreicht");
}

const phase = async (id: string) => (await readStatus(root, id))?.phase;

test("zwei laufen, dritter wartet und startet ohne Bot nach dem Ende", async () => {
  const a = await start(), b = await start(), c = await start();
  expect([a.status.phase, b.status.phase, c.status.phase]).toEqual(["running", "running", "queued"]);
  expect(c.queuePosition).toBe(1);
  expect(deps.spawned).toHaveLength(2);
  expect(resumeMessage(c)).toContain("wartet auf Platz, Position 1");
  ends.get(a.id)!();
  await until(async () => await phase(c.id) === "running");
  expect(deps.spawned).toHaveLength(3);
  expect((await readAllStatuses(root)).filter(s => s.phase === "running")).toHaveLength(2);
});

test.each([1, 2, 3])("gleichzeitige Wächter überschreiten die Grenze %s nie, Reihenfolge nach Zeit und ID", async limit => {
  deps.jobsMax = limit;
  const results = await Promise.all(Array.from({ length: 6 }, () => start()));
  // Angenommene Starts dürfen noch warten, bis ihre Wächter die freien Plätze belegen.
  await until(async () => (await readAllStatuses(root)).filter(s => s.phase === "running").length >= limit);
  expect(deps.spawned).toHaveLength(limit);
  const all = await readAllStatuses(root);
  const queued = all.filter(s => s.phase === "queued").sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  expect(queued.map(s => queuePosition(s, all))).toEqual(queued.map((_, i) => i + 1));
  for (const next of queued) {
    ends.get(deps.spawned.find(s => ends.has(s.id))!.id)!();
    for (const s of await readAllStatuses(root)) if (s.phase === "ended") ends.delete(s.id);
    await until(async () => await phase(next.id) === "running");
    expect((await readAllStatuses(root)).filter(s => s.phase === "running").length).toBeLessThanOrEqual(limit);
    const ended = await readAllStatuses(root);
    for (const s of ended) if (s.phase === "ended") ends.delete(s.id);
  }
  expect(results).toHaveLength(6);
});

test("--sofort überspringt Grenze, zählt danach mit und steht in der CLI-Meldung", async () => {
  const a = await start(), b = await start(), c = await start();
  const out: string[] = [];
  const options: JobCliOptions = { cwd: root, callerEnv: {}, out: s => out.push(s), err: s => out.push(s), deps,
    outbox: { userId: "web", groupId: null }, defaultModel: "claude-test", defaultEffort: () => undefined };
  expect(await runJobCli(["start", "--title", "Eilig", "--text", "Dringender Auftrag", "--sofort"], options)).toBe(0);
  expect(out.join("\n")).toContain("(--sofort)");
  expect(deps.spawned).toHaveLength(3);
  ends.get(a.id)!();
  await until(async () => await phase(a.id) === "ended");
  await Bun.sleep(40);
  expect(await phase(c.id)).toBe("queued");
  ends.get(b.id)!();
  await until(async () => await phase(c.id) === "running");
  expect(parseStartArgs(["--title", "T", "--text", "A", "--sofort"])).toMatchObject({ immediate: true });
});

test("Stoppen eines wartenden Jobs beendet den Wächter ohne Motorstart", async () => {
  await start(); await start();
  const c = await start();
  expect((await stopJob(c.id, deps)).message).toContain("neuen Job starten");
  await watchers[2];
  expect(deps.spawned).toHaveLength(2);
  expect(deps.sent.filter(s => s.text?.includes(c.id))).toHaveLength(1);
  expect(await readStatus(root, c.id)).toMatchObject({ outcome: "stopped", activeMs: 0 });
});

async function stored(over: Partial<JobStatus> = {}) {
  const id = deps.newId();
  const s: JobStatus = { version: 1, id, title: id, createdAt: "2026-01-01T00:00:00Z", phase: "queued", maxHours: 1,
    fullAccess: false, target: { chatId: "web" }, watcher: { pid: process.pid, identity: deps.proc.identity(process.pid) }, ...over };
  await writeStatus(root, s);
  await Bun.write(jobFile(root, id, "brief"), `Auftrag ${id}`);
  return s;
}

test("Bot-Neustart nach der Schonfrist lässt lebenden Wartenden stehen; toter Kopf meldet sich genau einmal", async () => {
  const live = await stored(), dead = await stored({ watcher: { pid: 80000, identity: "tot" } });
  const s = await recoverJobs(deps);
  expect(s.aborted).toEqual([dead.id]);
  expect(await phase(live.id)).toBe("queued");
  expect((await recoverJobs(deps)).aborted).toEqual([]);
  expect(deps.sent).toHaveLength(1);
  expect(resumeBlockReason({ ...(await readStatus(root, dead.id))!, sessionId: crypto.randomUUID() })).toContain("neuen Job starten");
});

test("Platzvergabe räumt toten Wächter samt lebendem Motor auf, ohne Bot-Neustart", async () => {
  const old = await stored({ phase: "running", startedAt: new Date().toISOString(), watcher: { pid: 80001, identity: "alt" },
    claude: { pid: deps.procs.spawn(80002), identity: "start-80002" } });
  deps.jobsMax = 1;
  const next = await start();
  expect(next.status.phase).toBe("running");
  expect(await readStatus(root, old.id)).toMatchObject({ outcome: "aborted", termination: { state: "done", result: "gone" } });
  expect(deps.procs.alive(80002)).toBe(false);
  expect(deps.sent.filter(s => s.text?.includes(old.id))).toHaveLength(1);
});

test("wiederverwendete PID ist kein Halter; unbekannte Motoridentität gibt keinen Platz frei", async () => {
  const old = await stored({ phase: "running", watcher: { pid: deps.procs.spawn(81000), identity: "anderer Start" },
    claude: { pid: deps.procs.spawn(81001), identity: null } });
  await recoverJobs(deps);
  expect(await phase(old.id)).toBe("ended");
  expect(deps.procs.signals).toEqual([]);
  const next = await stored(); deps.jobsMax = 1;
  expect(await tryJobSlot(next, deps)).toBeNull();
  deps.procs.living.delete(81001);
  expect(await tryJobSlot(next, deps)).toMatchObject({ status: { phase: "starting" } });
});

test("beendeter Job mit wiederverwendeter Motor-PID und lebender fremder Gruppe gibt den Platz frei", async () => {
  const pid = deps.procs.spawn(81002);
  const old = await stored({ phase: "ended", outcome: "success", claude: { pid, identity: deps.proc.identity(pid) },
    notice: { state: "sent", attempts: 1 } });
  deps.procs.identities.set(pid, "neuer Start");
  expect(old.termination).toBeUndefined();
  expect(deps.proc.groupAlive(pid)).toBe(true);
  const next = await stored(); deps.jobsMax = 1;
  expect(await tryJobSlot(next, deps)).toMatchObject({ status: { phase: "starting" } });
  expect(deps.procs.signals).toEqual([]);
  expect(deps.proc.alive(pid)).toBe(true);
});

test("beendeter Job mit totem Motor-Anführer und lebender Restgruppe hält den Platz", async () => {
  const pid = 81003;
  await stored({ phase: "ended", claude: { pid, identity: "alter Start" }, notice: { state: "sent", attempts: 1 } });
  deps.proc.groupAlive = pgid => pgid === pid;
  const next = await stored(); deps.jobsMax = 1;
  expect(await tryJobSlot(next, deps)).toBeNull();
  deps.proc.groupAlive = () => false;
  expect(await tryJobSlot(next, deps)).toMatchObject({ status: { phase: "starting" } });
});

test("ein Wartedurchlauf sperrt keinen der vielen sauberen Abschlüsse und bearbeitet keine Rückfrage", async () => {
  for (let i = 0; i < 100; i++) await stored({ phase: "ended", outcome: "success",
    notice: i % 3 === 0 ? undefined : { state: i % 3 === 1 ? "sent" : "failed", attempts: 1 },
    termination: i % 2 === 0 ? undefined : { state: "done", result: "gone" } });
  await stored({ phase: "waiting", waiting: { number: 1, question: { frage: "A?", antworten: ["Ja", "Nein"], kontext: "" },
    askedAt: new Date().toISOString(), deadlineAt: new Date(Date.now() + 600000).toISOString(), delivery: { state: "sent", attempts: 1 } } });
  await stored({ phase: "running" });
  const next = await stored(); deps.jobsMax = 1;
  const recoverWaiting = mock(async () => {});
  deps.recoverWaiting = recoverWaiting;
  const endOfPoll = new Error("Ein Wartedurchlauf genügt");
  deps.sleep = async () => { throw endOfPoll; };
  const locks = spyOn(fileLock, "acquireFileLock");
  try {
    await expect(waitForJobSlot(next, deps)).rejects.toBe(endOfPoll);
    expect(locks.mock.calls.map(([path]) => path).filter(path => path.endsWith("/status.lock")))
      .toEqual([jobFile(root, next.id, "lock")]);
    expect(recoverWaiting).not.toHaveBeenCalled();
    expect(deps.sent).toHaveLength(0);
    expect(await phase(next.id)).toBe("queued");
  } finally { locks.mockRestore(); }
});

test.each(["pending", "sending"] as const)("Platzvergabe holt offenen Abschluss %s samt Beendigung nach", async state => {
  const pid = deps.procs.spawn(81004);
  const old = await stored({ phase: "ended", outcome: "stopped", claude: { pid, identity: deps.proc.identity(pid) },
    termination: { state: "pending" }, notice: { state, attempts: 1, owner: { pid: 81005, identity: "toter Absender", token: "alt" } } });
  const next = await stored(); deps.jobsMax = 1;
  expect(await waitForJobSlot(next, deps)).toMatchObject({ status: { phase: "starting" } });
  expect(await readStatus(root, old.id)).toMatchObject({ termination: { state: "done", result: "gone" }, notice: { state: "sent" } });
  expect(deps.procs.alive(pid)).toBe(false);
  expect(deps.sent.filter(s => s.text?.includes(old.id))).toHaveLength(1);
});

test("Wartezeit zählt weder als Arbeit noch als Zeitüberschreitung", async () => {
  const queued = await stored();
  accountWork(queued, new Date("2026-12-01T00:00:00Z"));
  expect(queued.budgetUsedMs).toBeUndefined();
  expect(jobDuration(queued, new Date())).toBe("unter 1 Min");
  await stopJob(queued.id, deps);
  expect(jobDuration((await readStatus(root, queued.id))!, new Date())).toBe("unter 1 Min");
});

test("Fortsetzungen, Antworten und eigener Entwurfsordner teilen die Grenze", async () => {
  deps.jobsMax = 1;
  await start();
  const sessionId = crypto.randomUUID();
  mkdirSync(claudeProjectDir(root, root), { recursive: true });
  writeFileSync(join(claudeProjectDir(root, root), `${sessionId}.jsonl`), "{}\n");
  const old = await stored({ phase: "ended", outcome: "aborted", startedAt: "2026-01-01T00:00:00Z", sessionId,
    claude: { pid: 84000, identity: "alt" }, termination: { state: "done", result: "gone" }, notice: { state: "sent", attempts: 1 } });
  expect(await resumeJob(old.id, deps)).toMatchObject({ ok: true, status: { phase: "queued", run: 2 } });
  const question = await stored({ phase: "waiting", sessionId, activeMs: 60000, budgetUsedMs: 60000,
    waiting: { number: 1, question: { frage: "A?", antworten: ["Ja", "Nein"], kontext: "" }, askedAt: new Date().toISOString(),
      deadlineAt: new Date(Date.now() + 600000).toISOString(), choiceId: "Frage", delivery: { state: "sent", attempts: 1 } } });
  expect(await answerJob(question.id, { run: 1, number: 1, choiceId: "Frage", text: "Ja", at: Date.now() }, deps))
    .toMatchObject({ ok: true, status: { phase: "queued", budgetUsedMs: 60000 } });
  const workDir = join(root, "entwurf"); mkdirSync(workDir);
  expect((await start({ workDir })).status.phase).toBe("queued");
  expect(deps.spawned).toHaveLength(1);
});

test("gültige Kapazität ab 1, sonst Vorgabe 2 und feste Logzeile ohne Rohwert", () => {
  for (const raw of ["0", "-1", "1.5", "Infinity", "privater-wert"]) {
    const logs: string[] = [];
    expect(resolveJobsMax({ TYBO_JOBS_MAX: raw }, s => logs.push(s))).toBe(2);
    expect(logs).toEqual(["[job] TYBO_JOBS_MAX ungültig; Vorgabe 2 gilt."]);
  }
  expect(resolveJobsMax({ TYBO_JOBS_MAX: "3" }, () => {})).toBe(3);
  expect(resolveJobsMax({}, () => { throw new Error("Kein Fehler"); })).toBe(2);
});


test("Aufräumen verwirft veraltete Sicht, wenn ein Wächter sich inzwischen einträgt", async () => {
  const queued = await stored({ watcher: undefined });
  const registered = { ...queued, watcher: { pid: process.pid, identity: deps.proc.identity(process.pid) } };
  let published = false;
  deps.now = () => {
    if (!published) {
      published = true;
      writeFileSync(jobFile(root, queued.id, "status"), JSON.stringify(registered));
    }
    return new Date("2026-12-01T00:00:00Z");
  };
  expect((await recoverJobs(deps)).aborted).toEqual([]);
  expect(await phase(queued.id)).toBe("queued");
  expect(deps.sent).toHaveLength(0);
});

test("CLI bestätigt einen angenommenen wartenden Job sofort mit seiner Position", async () => {
  await start(); await start();
  const out: string[] = [];
  deps.startConfirmMs = 60_000;
  const options: JobCliOptions = { cwd: root, callerEnv: {}, out: s => out.push(s), err: s => out.push(s), deps,
    outbox: { userId: "web", groupId: null }, defaultModel: "claude-test", defaultEffort: () => undefined };
  const began = Date.now();
  expect(await runJobCli(["start", "--title", "Wartender Auftrag", "--text", "Eigenständiger Auftrag"], options)).toBe(0);
  expect(Date.now() - began).toBeLessThan(5_000);
  expect(out[0]).toMatch(/^Job \d{8}-\d{6}-[0-9a-f]{6} wartet auf Platz, Position 1 /);
  expect(deps.spawned).toHaveLength(2);
});

test.each(["claude", "codex"] as const)("CLI meldet sofort beendeten %s-Job mit Job-ID als beendet", async engine => {
  const id = deps.newId();
  deps.newId = () => id;
  deps.spawnWatcher = () => ({ pid: process.pid });
  deps.spawnClaude = spec => {
    deps.spawned.push(spec);
    const pid = deps.procs.spawn(70000);
    return fakeChild(pid, Promise.resolve({ code: 0, signal: null }), () => {
      writeFileSync(jobFile(root, spec.id, "report"), "Erledigt.");
      deps.procs.living.delete(pid);
    });
  };
  const watcherDeps = { ...deps, sleep: async () => {} };
  // Erst in der Starter-Pause läuft der Wächter vollständig: Der Starter sieht nie running.
  deps.sleep = async () => {
    const watcher = runWatcher(id, watcherDeps, 1);
    watchers.push(watcher);
    expect(await watcher).toBe(0);
  };
  const out: string[] = [];
  const options: JobCliOptions = { cwd: root, callerEnv: {}, out: s => out.push(s), err: s => out.push(s), deps,
    outbox: { userId: "web", groupId: null }, defaultModel: "claude-test", defaultEffort: () => undefined };
  expect(await runJobCli(["start", "--engine", engine, "--model", "test-modell", "--title", "Sofort fertig", "--text", "Kurzer Auftrag"], options)).toBe(0);
  expect(await readStatus(root, id)).toMatchObject({ engine, phase: "ended", outcome: "success", exitCode: 0 });
  expect(deps.spawned).toHaveLength(1);
  expect(out[0]).toBe(`Job ${id} beendet (${engine}, test-modell): Sofort fertig`);
});
