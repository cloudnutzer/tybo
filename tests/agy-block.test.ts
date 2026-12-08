/** Kontosperren und Startfreigabe ausschließlich als Attrappen, kein Live-Sperrnachweis. */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { blockAgyBinding, claimAgyBlockNotice, readAgyBindingAccess } from "../src/lib/engines/agy-access";
import { agyAccessForStatus, agyReadiness, createAgyEngine, runAgyShortCall } from "../src/lib/engines/agy";
import { currentAgyUsageBinding, resolveAgyAuth } from "../src/lib/engines/agy-auth";
import { engineIsReady, resetEngineNotice } from "../src/lib/engine-choice";
import { applyMeasurement, expireBlocks, pickStage, recheck, stageId, type Stage, type SwitchReady, type SwitchState } from "../src/lib/engine-switch";
import { syncEngineAuto } from "../src/lib/engine-auto-sync";
import { createEngineChecker } from "../src/lib/engine-check-now";
import { setSwitchStateFileForTests, type updateSwitchState } from "../src/lib/engine-switch-state";
import { noteStageRun } from "../src/lib/engine-switch-run";
import { runJsonTurn, type ChatTurnDeps } from "../src/lib/chat-turn";
import { setSessionsFileForTests } from "../src/lib/session-manager";
import type { EngineId, EngineRequest, EngineResult } from "../src/lib/engines/types";
import { ag, enableAgyRun, installAgyFake, type AgyFake } from "./agy-fixture";

let dir: string, directory: string, fake: AgyFake, state: SwitchState;
let env: Record<string, string>;
const stderr = `AGY_ERROR: ${JSON.stringify({ tybo_synthetic_access: { version: 1, state: "account_blocked" }, error_id: "synthetisch-geheim" })}`;
const emptyUsage = async () => ({ claude: [], codex: [], opencode: [], api: [], agy: [] });
const req: EngineRequest = { prompt: "Frage", model: "gemini-4-neon", cwd: "/fake/project", streaming: false, timeoutMs: 1000 };
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "tybo-agy-block-"));
  directory = join(dir, "data", "agy-access");
  env = { HOME: dir, AGY_AUTH: "account", AGY_ACCOUNT_EMAIL: "synthetisch@example.test", GEMINI_API_KEY: "synthetischer-schluessel" };
  fake = installAgyFake({ projectRoot: dir, env }); enableAgyRun(fake, { auth: "account", billing: "subscription" });
  fake.runtime.env = () => ({ ...env });
  state = { version: 1, blocks: [], counters: [] };
  setSessionsFileForTests(join(dir, "sessions.json"));
  setSwitchStateFileForTests(join(dir, "switch.json"));
});
afterEach(() => { fake.restore(); setSessionsFileForTests(null); setSwitchStateFileForTests(null); rmSync(dir, { recursive: true, force: true }); });
const auth = () => resolveAgyAuth(env);
const granted = () => ({ ...agyAccessForStatus(), ready: true, message: undefined, noticeState: "claimed" as const,
  account: { identity: "automatic" as const, payment: "personal-pro" as const, billing: "subscription" as const, ready: false as const } });
const update: typeof updateSwitchState = async mutate => {
  state = mutate(state); return { state, persisted: true };
};

function chat(backups = true, order: Stage[] = [{ engine: "agy" }, { engine: "codex" }, { engine: "opencode" }]) {
  const calls: { engine: EngineId; request: EngineRequest }[] = [], notices: string[] = [];
  let fallbacks = 0;
  const deps: Partial<ChatTurnDeps> = {
    getSettings: () => ({}), getAgentConfig: () => undefined, isSessionModeEnabled: () => false,
    shouldDistill: () => false, log: async () => {}, reportSecrets: () => ["synthetisch-geheim"],
    setTimer: () => 0, clearTimer() {}, readSwitchState: () => state,
    buildPromptContext: async () => ({ fullPrompt: "tybo-Verlauf", fallbackContext: "tybo-Verlauf" }),
    buildResumePrompt: async () => "tybo-Verlauf",
    noteStageRun: (stage, model, result, auto, now, _update, options) => noteStageRun(stage, model, result, auto, now, update, { ...options, readUsage: emptyUsage }),
    forgetEngineCheck() {},
    resolveEngine: async () => {
      const ready: SwitchReady = { agy: agyReadiness(true, granted()), claude: { ready: true }, codex: { ready: true }, opencode: { ready: true }, api: { ready: false } };
      const picked = pickStage(order, () => undefined, state, ready, Date.now());
      const common = { requested: "claude" as const, source: "code" as const, order, skipped: picked.skipped,
        ...(backups ? { claudeReady: true, ready } : {}) };
      return picked.kind === "none" ? { ...common, kind: "none" } : { ...common, kind: "stage", engine: picked.stage.engine, stage: picked.stage, stageId: stageId(picked.stage), ...(picked.stage.engine === "agy" ? { model: "gemini-4-neon", effort: "medium" } : {}) };
    },
    getEngine: engine => ({ id: engine, describe: () => engine, run: async request => {
      calls.push({ engine, request });
      return engine === "agy" ? createAgyEngine().run(request) : { engine, isError: false, text: `Antwort ${engine}`, tools: { uses: [] } };
    } }),
    runFallbackChain: async () => { fallbacks++; return { source: "none", text: "" }; },
  };
  return { calls, notices, deps, fallbacks: () => fallbacks,
    turn: (id = "web:850", extra: Partial<Parameters<typeof runJsonTurn>[0]> = {}) => runJsonTurn({ userMessage: "Frage", chatId: id, agentName: "general",
      sink: { progress() {}, notice(text) { notices.push(text); } }, deps, ...extra }),
  };
}

for (const change of [{ AGY_AUTH: "apiKey" }, { AGY_ACCOUNT_EMAIL: "neu@example.test" }]) test(`Chat-Turn behält die Stufenbindung bei Wechsel von ${Object.keys(change)[0]} vor dem Start`, async () => {
  const agy = currentAgyUsageBinding(env)!;
  const c = chat(true, [{ engine: "agy", agy }, { engine: "codex" }]);
  c.deps.buildPromptContext = async () => {
    Object.assign(env, change);
    return { fullPrompt: "tybo-Verlauf", fallbackContext: "tybo-Verlauf" };
  };
  expect(await c.turn()).toBe("Antwort codex");
  expect(c.calls.map(call => call.engine)).toEqual(["agy", "codex"]);
  expect(c.calls[0].request.agyBinding).toEqual(agy);
  expect(fake.spawns).toHaveLength(0);
});

test("Kontosperre: Ersatz im selben Turn, weitere Turns und Neustart ohne weiteren agy-Start", async () => {
  const c = chat();
  fake.next({ events: [ag.init("synthetisch"), ag.tool("run_command", { CommandLine: "send synthetisch-geheim" })], stderr, exitCode: 3 });
  expect(await c.turn()).toBe("Antwort codex");
  expect(c.calls.map(c => c.engine)).toEqual(["agy", "codex"]);
  expect(c.calls[1].request.prompt).toContain("send [verborgen]");
  expect(c.calls[1].request.prompt).not.toContain("synthetisch-geheim");
  expect(c.notices).toHaveLength(1);
  expect(c.notices[0]).toContain("Konto-Zugang ist gesperrt");
  expect(c.notices[0]).toContain("Codex übernimmt");
  expect(c.notices[0]).toContain("https://antigravity.google/docs/faq/");
  expect(c.notices[0]).not.toContain("Vertragsbruch");
  expect(state.blocks).toEqual([]);
  expect(await c.turn()).toBe("Antwort codex");
  resetEngineNotice("web:850");
  state = { version: 1, blocks: [], counters: [] };
  fake.restore(); fake = installAgyFake({ projectRoot: dir, env }); enableAgyRun(fake, { auth: "account", billing: "subscription" });
  expect(await c.turn("web:851")).toBe("Antwort codex");
  expect(c.calls.filter(c => c.engine === "agy")).toHaveLength(1);
  expect(fake.spawns).toHaveLength(0);
  expect(c.notices).toHaveLength(1);
  const child = Bun.spawn([process.execPath, "tests/fixtures/agy-access-probe.ts", directory, auth().bindingId, "read"], { stdout: "pipe", stderr: "pipe" });
  const output = await new Response(child.stdout).text();
  expect(await child.exited).toBe(0);
  expect(JSON.parse(output).state).toBe("blocked");
});

test("ohne Ersatzstufen benennt der Sperrhinweis den bisherigen Claude-Ersatz", async () => {
  const c = chat(false);
  fake.next({ stderr, exitCode: 3 });
  expect(await c.turn()).toBe("Antwort claude");
  expect(c.calls.map(c => c.engine)).toEqual(["agy", "claude"]);
  expect(c.notices).toHaveLength(1); expect(c.notices[0]).toContain("Claude Code übernimmt");
});

test("ohne freie Ersatzstufe meldet die Sperre keine erfundene erfolgreiche Übernahme", async () => {
  const c = chat(true, [{ engine: "agy" }]);
  fake.next({ stderr, exitCode: 3 });
  await c.turn();
  expect(c.notices).toHaveLength(1);
  expect(c.notices[0]).toContain("Keine weitere Motorstufe");
  expect(c.fallbacks()).toBe(1);
});

test("Kontosperre im dritten Versuch startet keine vierte Stufe und meldet fehlenden Ersatz", async () => {
  const c = chat();
  fake.next({ stderr, exitCode: 3 });
  await c.turn("web:850", { priorAttempts: ["synthetisch-eins", "synthetisch-zwei"].map(model => ({
    stage: { engine: "claude", model }, result: { engine: "claude", text: "Limit", isError: true, errorKind: "quota", tools: { uses: [] } },
  })) });
  expect(c.calls.map(c => c.engine)).toEqual(["agy"]);
  const blocked = c.notices.filter(text => text.includes("Konto-Zugang ist gesperrt"));
  expect(blocked).toHaveLength(1); expect(blocked[0]).toContain("Keine weitere Motorstufe");
  expect(c.fallbacks()).toBe(1);
});

test("Sperrmerkmal im Schlüsselpfad sperrt weder den Schlüssel noch eine Kontobindung", async () => {
  env.AGY_AUTH = "apiKey";
  fake.next({ stderr, exitCode: 3 });
  expect(await createAgyEngine().run(req)).toMatchObject({ errorKind: "auth", errorDetail: "permission_denied" });
  expect(readAgyBindingAccess(auth(), directory).state).toBe("available");
  env.AGY_AUTH = "account";
  expect(readAgyBindingAccess(auth(), directory).state).toBe("available");
});

test("atomarer Ereignis- und Meldemerker über parallele Prozesse und neue Leser", async () => {
  const children = Array.from({ length: 5 }, () => Bun.spawn([process.execPath, "tests/fixtures/agy-access-probe.ts", directory, auth().bindingId, "claim"], { stdout: "pipe", stderr: "pipe" }));
  const results = await Promise.all(children.map(async child => {
    const text = await new Response(child.stdout).text(); expect(await child.exited).toBe(0); return JSON.parse(text).claimed;
  }));
  expect(results.filter(Boolean)).toHaveLength(1);
  expect(await claimAgyBlockNotice(auth(), directory)).toBe(false);
  const first = readAgyBindingAccess(auth(), directory);
  expect(blockAgyBinding(auth(), directory)).toEqual(first);
  for (const file of readdirSync(directory)) {
    expect(readFileSync(join(directory, file), "utf8")).not.toMatch(/example.test|synthetisch-geheim|\/Users\//);
  }
});

test("parallele Gespräche melden ein Sperrereignis gemeinsam genau einmal", async () => {
  const c = chat();
  fake.next({ stderr, exitCode: 3 }); fake.next({ stderr, exitCode: 3 });
  expect(await Promise.all([c.turn("web:850"), c.turn("web:851")])).toEqual(["Antwort codex", "Antwort codex"]);
  expect(c.notices.filter(text => text.includes("Konto-Zugang ist gesperrt"))).toHaveLength(1);
  const starts = fake.spawns.length;
  await Promise.all([c.turn("web:850"), c.turn("web:851")]);
  expect(fake.spawns).toHaveLength(starts);
  expect(c.notices).toHaveLength(1);
});

test.each(["kaputt", "symlink", "unlesbar"])("Status %s sperrt nur account, auch bei späterer Startfreigabe", kind => {
  blockAgyBinding(auth(), directory);
  const file = join(directory, `${auth().bindingId}.json`);
  if (kind === "kaputt") writeFileSync(file, "{");
  if (kind === "symlink") { rmSync(file); symlinkSync(join(dir, "fehlt"), file); }
  if (kind === "unlesbar") chmodSync(file, 0);
  expect(agyReadiness(true, granted()).ready).toBe(false);
  expect(agyAccessForStatus().access.state).toBe("unreadable");
  expect(engineIsReady("agy", { engine: "agy", checked: true, installed: true, loggedIn: true, agy: granted() })).toBe(false);
  env.AGY_AUTH = "apiKey";
  expect(agyReadiness(true, granted()).ready).toBe(true);
});

test("Bindung des gestarteten Laufs bleibt maßgeblich trotz Änderung der Umgebung", async () => {
  const first = auth();
  fake.next({ stderr, exitCode: 3 });
  const pending = createAgyEngine().run(req);
  env.AGY_ACCOUNT_EMAIL = "neu@example.test";
  const result = await pending;
  expect(result.accessBinding).toBe(first.bindingId);
  expect(readAgyBindingAccess(first, directory).state).toBe("blocked");
  expect(readAgyBindingAccess(auth(), directory).state).toBe("available");
  expect(agyReadiness(true, granted()).ready).toBe(true);
});

test("direkter Modellaufruf und Vorbereitung nach Sperre starten keinen Prozess", async () => {
  blockAgyBinding(auth(), directory);
  let prepared = 0;
  fake.runtime.adapter!.prepare = () => { prepared++; throw new Error("unerlaubt"); };
  expect(await createAgyEngine().run(req)).toMatchObject({ errorKind: "auth", errorDetail: "account_blocked" });
  expect(prepared).toBe(0); expect(fake.spawns).toHaveLength(0);
});

test("Automatik aus, Zeitablauf und Wiederprüfung mit fehlenden oder unbekannten Messungen lösen keine Zugangssperre", async () => {
  const original = blockAgyBinding(auth(), directory);
  const now = Date.now();
  const auto = { enabled: true, threshold: 95, returnBelow: 80 };
  state = { ...state, auto, blocks: [{ engine: "agy", cause: "outage", since: new Date(now - 60_000).toISOString(),
    until: new Date(now + 60_000).toISOString(), resetKnown: false }] };
  let measurements = 0;
  const runtime = { now: () => now, readSettings: () => ({ engine: { auto: { enabled: false } } }),
    readState: () => state, updateState: update, readUsage: emptyUsage };
  await syncEngineAuto(runtime);
  state = expireBlocks(state, now + 86_400_000);
  expect(state.blocks).toEqual([]);
  for (const status of ["failed", "not-measurable", "measured"] as const) {
    const check = createEngineChecker({ ...runtime, agyAccess: granted, forgetCheck() {},
      checkEngine: async engine => ({ engine, checked: true, installed: true, loggedIn: true, agy: granted() }),
      measurements: { agy: [{ timeoutMs: 100, async measure() { measurements++; return { status }; } }] } });
    expect((await check()).measurementResults.agy).toBe("not-measurable");
  }
  const usage = await emptyUsage();
  const ready = { claude: { ready: true }, codex: { ready: true }, opencode: { ready: true }, api: { ready: true }, agy: agyReadiness(true, granted()) };
  state = recheck(applyMeasurement(state, usage, now, auto), { usage, ready, auto, checkStartedAt: new Date(now).toISOString() }, now);
  expect(measurements).toBe(0);
  await expect(runAgyShortCall({ cmd: ["agy", "--fake-measurement"], env: {}, timeoutMs: 100 }, fake.runtime)).rejects.toThrow("Konto-Zugang ist gesperrt");
  expect(readAgyBindingAccess(auth(), directory)).toEqual(original);
  expect(pickStage([{ engine: "agy" }], () => undefined, state, ready, now)).toMatchObject({ kind: "none", skipped: [{ reason: "not_ready" }] });
  expect(fake.spawns).toHaveLength(0);
});

test("Sperre zwischen Vorbereitung und Prozessstart wird erneut geprüft", async () => {
  const prepare = fake.runtime.adapter!.prepare;
  fake.runtime.adapter!.prepare = async (...args) => {
    const launch = await prepare(...args);
    blockAgyBinding(auth(), directory);
    return launch;
  };
  expect(await createAgyEngine().run(req)).toMatchObject({ errorDetail: "account_blocked" });
  // Die Versionsprobe läuft seit der Freigabe auch im Kontomodus, ein Modellprozess nie.
  expect(fake.modelSpawns).toHaveLength(0);
});

test.each([
  [{ status: "UNAUTHENTICATED" }, "Anmeldung ist abgelaufen", "outage"],
  [{ status: "PERMISSION_DENIED", error_code: 403 }, "Zugriff wurde verweigert", "outage"],
  [{ error_code: 403 }, "Kontosperre ist damit nicht nachgewiesen", "outage"],
  [{ status: "UNAVAILABLE" }, "Dienst ist vorübergehend", "outage"],
  [{ reason: "QUOTA_EXHAUSTED" }, "Kontingent ist aufgebraucht", "limit"],
  [{ error_code: 429 }, "zu viele Anfragen", "outage"],
] as const)("synthetischer Fehler %j: verständlicher Grund und Ersatz, keine Kontosperre", async (error, message, cause) => {
  const c = chat();
  fake.next({ stderr: `AGY_ERROR: ${JSON.stringify({ ...error, short_error: "synthetisch-geheim" })}`, exitCode: 3 });
  expect(await c.turn()).toBe("Antwort codex");
  expect(c.notices.join(" ")).toContain(message);
  expect(c.notices.join(" ")).not.toContain("synthetisch-geheim");
  expect(state.blocks[0]?.cause).toBe(cause);
  expect(state.blocks[0]?.resetKnown).toBe(false);
  expect(readAgyBindingAccess(auth(), directory).state).toBe("available");
  expect(c.calls.map(c => c.engine)).toEqual(["agy", "codex"]);
});

for (const backups of [true, false]) for (const cause of ["stop", "timeout", "budget"] as const) {
  test(`synthetischer ${cause} nach Werkzeugwirkung, Ersatzstufen=${backups}: kein Wiederholen`, async () => {
    const c = chat(backups);
    let calls = 0;
    c.deps.getEngine = engine => ({ id: engine, describe: () => engine, async run() {
      calls++;
      const result: EngineResult = { engine: "agy", isError: true, text: "", errorKind: "auth", errorDetail: "account_blocked",
        accounting: { auth: "account", billing: "subscription" }, accessBinding: auth().bindingId,
        tools: { uses: [{ name: "Bash", command: "send synthetisch-geheim" }] },
        steps: [{ name: "Befehl ausführen", input: "send synthetisch-geheim" }], lastText: "Zwischenstand",
        ...(cause === "timeout" ? { timedOut: true, timeoutKind: "total" } : { aborted: true }),
      };
      return result;
    } });
    const answer = await c.turn();
    expect(calls).toBe(1); expect(c.fallbacks()).toBe(0);
    expect(c.notices).toEqual([]);
    expect(state.blocks).toEqual([]);
    expect(readAgyBindingAccess(auth(), directory).state).toBe("available");
    expect(answer).not.toContain("synthetisch-geheim");
  });
}

test.each(["interrupted", "print_timeout"])("Stream-Stop %s gewinnt vor synthetischer Sperre nach Werkzeugwirkung", async reason => {
  const end = ag.result("", "synthetisch", true);
  fake.next({ events: [ag.init("synthetisch"), ag.tool("run_command", { CommandLine: "send synthetisch-geheim" }, 2, "synthetisch"),
    { ...end, result: { ...end.result, finished_reason: reason } }], stderr, exitCode: 3 });
  const result = await createAgyEngine().run(req);
  expect(result.tools?.uses).toHaveLength(1);
  expect(reason === "interrupted" ? result.aborted : result.timedOut).toBe(true);
  expect(result.errorDetail).toBeUndefined();
  expect(readAgyBindingAccess(auth(), directory).state).toBe("available");
});
