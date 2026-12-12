/**
 * Freischaltung von agy (Issue #930, Nachtrag 0032 vom 1.12.2026).
 * Alle Prozesse sind Attrappen; die Fehlerzeilen ohne Anmeldung stammen aus
 * der echten Probe mit agy 1.5.20 am 1.12.2026, maskiert und ohne Konto.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseAgyError, AGY_ERROR_TEXT } from "../src/lib/engines/agy-errors";
import { claimAgyFirstStartNotice, createAgyEngine, agyAccessForStatus, agyReadiness, isSupportedAgyVersion, AGY_NO_AUTO_UPDATE } from "../src/lib/engines/agy";
import { AGY_ACCOUNT_NOTICE } from "../src/lib/engines/agy-access";
import { AGY_AUTH_INVALID, resolveAgyAuth } from "../src/lib/engines/agy-auth";
import { pickStage, stageId, type Stage, type SwitchReady, type SwitchState } from "../src/lib/engine-switch";
import { setSwitchStateFileForTests, type updateSwitchState } from "../src/lib/engine-switch-state";
import { noteStageRun } from "../src/lib/engine-switch-run";
import { runJsonTurn, type ChatTurnDeps } from "../src/lib/chat-turn";
import { setSessionsFileForTests } from "../src/lib/session-manager";
import { createEngineCommandServices, defaultEngineSetting, resetEngineChoiceForTests } from "../src/lib/engine-choice";
import { getSettings, setSettingsPath, type Settings } from "../src/lib/settings";
import { AUX_PURPOSES, auxEnvName, auxTargetFor, describeAuxFrom } from "../src/lib/aux-targets";
import type { EngineId, EngineRequest, EngineResult } from "../src/lib/engines/types";
import { ag, enableAgyRun, installAgyFake, type AgyFake } from "./agy-fixture";

const NOT_SIGNED_IN_STDERR = "Error: authentication required. Run 'agy' to log in, then retry.\nerror: authentication failed or timed out\n";
const NOT_SIGNED_IN_RESULT = { event: "result", result: { conversation_id: "", status: "ERROR", response: "", error: "authentication failed or timed out",
  duration_seconds: 0, num_turns: 0, usage: { input_tokens: 0, output_tokens: 0, thinking_tokens: 0, cache_read_tokens: 0, total_tokens: 0 },
  finished_reason: "error" } };
const SESSION = "33333333-3333-4333-8333-333333333333";

let dir: string, fake: AgyFake, state: SwitchState;
let env: Record<string, string>;
const emptyUsage = async () => ({ claude: [], codex: [], opencode: [], api: [], agy: [] });
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "tybo-agy-frei-"));
  env = { HOME: dir, AGY_AUTH: "account", AGY_ACCOUNT_EMAIL: "synthetisch@example.test" };
  fake = installAgyFake({ projectRoot: dir, env }); enableAgyRun(fake, { auth: "account", billing: "subscription" });
  fake.runtime.env = () => ({ ...env });
  state = { version: 1, blocks: [], counters: [] };
  setSessionsFileForTests(join(dir, "sessions.json"));
  setSwitchStateFileForTests(join(dir, "switch.json"));
});
afterEach(() => { fake.restore(); setSessionsFileForTests(null); setSwitchStateFileForTests(null); rmSync(dir, { recursive: true, force: true }); });
const update: typeof updateSwitchState = async mutate => { state = mutate(state); return { state, persisted: true }; };

/** Wie in agy-block.test.ts: echter Chat-Turn, echter agy-Motor mit Prozessattrappe, übrige Motoren als Attrappen. */
function chat(order: Stage[] | null) {
  const calls: { engine: EngineId; request: EngineRequest }[] = [], notices: string[] = [];
  let fallbacks = 0;
  const stages = order ?? [{ engine: "agy" }];
  const deps: Partial<ChatTurnDeps> = {
    getSettings: () => ({}), getAgentConfig: () => undefined, isSessionModeEnabled: () => false,
    shouldDistill: () => false, log: async () => {}, reportSecrets: () => [],
    setTimer: () => 0, clearTimer() {}, readSwitchState: () => state,
    buildPromptContext: async () => ({ fullPrompt: "tybo-Verlauf", fallbackContext: "tybo-Verlauf" }),
    buildResumePrompt: async () => "tybo-Verlauf",
    noteStageRun: (stage, model, result, auto, now, _update, options) => noteStageRun(stage, model, result, auto, now, update, { ...options, readUsage: emptyUsage }),
    forgetEngineCheck() {},
    resolveEngine: async () => {
      const ready: SwitchReady = { agy: agyReadiness(true, agyAccessForStatus()), claude: { ready: true }, codex: { ready: true }, opencode: { ready: true }, api: { ready: false } };
      const picked = pickStage(stages, () => undefined, state, ready, Date.now());
      const common = { requested: "claude" as const, source: "code" as const, order: stages, skipped: picked.skipped,
        ...(order ? { claudeReady: true, ready } : {}) };
      return picked.kind === "none" ? { ...common, kind: "none" } : { ...common, kind: "stage", engine: picked.stage.engine, stage: picked.stage,
        stageId: stageId(picked.stage), ...(picked.stage.engine === "agy" ? { model: "gemini-4-neon", effort: "medium" } : {}) };
    },
    getEngine: engine => ({ id: engine, describe: () => engine, run: async request => {
      calls.push({ engine, request });
      return engine === "agy" ? createAgyEngine().run(request) : { engine, isError: false, text: `Antwort ${engine}`, tools: { uses: [] } };
    } }),
    runFallbackChain: async () => { fallbacks++; return { source: "none", text: "" }; },
  };
  return { calls, notices, fallbacks: () => fallbacks,
    turn: (id = "web:930") => runJsonTurn({ userMessage: "Frage", chatId: id, agentName: "general",
      sink: { progress() {}, notice(text) { notices.push(text); } }, deps }),
  };
}

test("parseAgyError: echte Zeilen ohne Anmeldung und unbekannte Session ab agy 1.5.20", () => {
  expect(parseAgyError(NOT_SIGNED_IN_STDERR)).toEqual({ text: AGY_ERROR_TEXT.not_signed_in, errorKind: "auth", errorDetail: "not_signed_in" });
  expect(AGY_ERROR_TEXT.not_signed_in).toBe("agy nicht angemeldet: im Terminal `agy` starten und im Browser anmelden.");
  expect(parseAgyError(`error: conversation "${SESSION}" not found\n`, undefined, SESSION)).toMatchObject({ errorKind: "context", sessionLost: true });
  // Eine fremde Kennung belegt keinen Verlust der erwarteten Session.
  expect(parseAgyError(`error: conversation "${SESSION}" not found\n`, undefined, "44444444-4444-4444-8444-444444444444")?.sessionLost).toBeUndefined();
});

test("nicht angemeldet: ohne Ersatzstufen antwortet Claude Code mit genau einer verständlichen Zeile", async () => {
  const c = chat(null);
  fake.next({ events: [NOT_SIGNED_IN_RESULT], stderr: NOT_SIGNED_IN_STDERR, exitCode: 1 });
  expect(await c.turn()).toBe("Antwort claude");
  expect(c.calls.map(call => call.engine)).toEqual(["agy", "claude"]);
  expect(c.notices).toHaveLength(1);
  expect(c.notices[0]).toContain("agy nicht angemeldet: im Terminal `agy` starten und im Browser anmelden.");
  expect(c.notices[0]).toContain("Claude Code übernimmt");
});

test("nicht angemeldet: mit Ersatzstufe übernimmt Codex", async () => {
  const c = chat([{ engine: "agy" }, { engine: "codex" }]);
  fake.next({ events: [NOT_SIGNED_IN_RESULT], stderr: NOT_SIGNED_IN_STDERR, exitCode: 1 });
  expect(await c.turn()).toBe("Antwort codex");
  expect(c.calls.map(call => call.engine)).toEqual(["agy", "codex"]);
  // Eine Zeile mit Grund und Übernahme; dazu der übliche Wechselhinweis des Motorwechsels.
  const reasons = c.notices.filter(text => text.includes(AGY_ERROR_TEXT.not_signed_in));
  expect(reasons).toHaveLength(1);
  expect(reasons[0]).toContain("Codex übernimmt");
});

test.each([
  ["Kontingent", `AGY_ERROR: ${JSON.stringify({ reason: "QUOTA_EXHAUSTED", short_error: "synthetisch" })}`, AGY_ERROR_TEXT.quota_exhausted],
  ["Sperre", `AGY_ERROR: ${JSON.stringify({ tybo_synthetic_access: { version: 1, state: "account_blocked" } })}`, AGY_ERROR_TEXT.account_blocked],
] as const)("%s mit Ersatzstufe: Codex übernimmt mit verständlicher Zeile", async (_name, stderr, line) => {
  const c = chat([{ engine: "agy" }, { engine: "codex" }]);
  fake.next({ stderr, exitCode: 3 });
  expect(await c.turn()).toBe("Antwort codex");
  expect(c.calls.map(call => call.engine)).toEqual(["agy", "codex"]);
  expect(c.notices.join(" ")).toContain(line);
  expect(c.notices.join(" ")).toContain("Codex übernimmt");
});

test("Sperre ohne Ersatzstufen: Claude Code übernimmt", async () => {
  const c = chat(null);
  fake.next({ stderr: `AGY_ERROR: ${JSON.stringify({ tybo_synthetic_access: { version: 1, state: "account_blocked" } })}`, exitCode: 3 });
  expect(await c.turn()).toBe("Antwort claude");
  expect(c.calls.map(call => call.engine)).toEqual(["agy", "claude"]);
  expect(c.notices.join(" ")).toContain("Claude Code übernimmt");
});

test("Kontingent ohne Ersatzstufen: Claude Code übernimmt mit verständlicher Zeile", async () => {
  // Seit der Freigabe gehen agy-Fehler außer Stop, Zeitlimit und Kostenabbruch ohne Ersatzstufen an Claude Code.
  const c = chat(null);
  fake.next({ stderr: `AGY_ERROR: ${JSON.stringify({ reason: "QUOTA_EXHAUSTED", short_error: "synthetisch" })}`, exitCode: 3 });
  expect(await c.turn()).toBe("Antwort claude");
  expect(c.calls.map(call => call.engine)).toEqual(["agy", "claude"]);
  expect(c.fallbacks()).toBe(0);
  expect(c.notices).toHaveLength(1);
  expect(c.notices[0]).toContain(AGY_ERROR_TEXT.quota_exhausted);
  expect(c.notices[0]).toContain("Claude Code übernimmt");
});

test("Zeitlimit (print_timeout): bewusst kein Ersatzlauf, keine Wiederholung ausgeführter Werkzeuge, aber eine Antwort", async () => {
  const fixture = (name: string) => readFileSync(new URL(`./fixtures/agy-${name}`, import.meta.url), "utf8");
  const c = chat([{ engine: "agy" }, { engine: "codex" }]);
  fake.next({ stdout: fixture("p12.jsonl"), stderr: fixture("p12.stderr.txt"), exitCode: 3 });
  const reply = await c.turn();
  expect(c.calls.map(call => call.engine)).toEqual(["agy"]);
  expect(c.fallbacks()).toBe(0);
  // Der Stand kommt als Antwort, nicht als Zusatzhinweis (Issue #179).
  expect(reply.trim().length).toBeGreaterThan(0);
  expect(c.notices).toHaveLength(0);
});

test("Erststart-Hinweis: genau einmal je Kontobindung, nur nach einer Antwort im Kontomodus", async () => {
  const bindingId = resolveAgyAuth(env).bindingId;
  const success: EngineResult = { engine: "agy", text: "Antwort", isError: false, accounting: { auth: "account", billing: "subscription" }, accessBinding: bindingId };
  for (const other of [
    { ...success, accounting: { auth: "apiKey" as const, billing: "usage" as const } },
    { ...success, isError: true },
    { ...success, text: "" },
    { ...success, accessBinding: "ungueltig" },
    { ...success, engine: "codex" as const },
  ]) expect(await claimAgyFirstStartNotice(other)).toBeUndefined();
  expect(await claimAgyFirstStartNotice(success)).toBe(AGY_ACCOUNT_NOTICE.text);
  expect(await claimAgyFirstStartNotice(success)).toBeUndefined();
});

test("Erststart-Hinweis erscheint im Chat einmal als Meldung, beim zweiten Turn nicht mehr", async () => {
  const c = chat(null);
  fake.next({ events: ag.reply("Erste Abo-Antwort") });
  expect(await c.turn()).toBe("Erste Abo-Antwort");
  expect(c.notices).toEqual([AGY_ACCOUNT_NOTICE.text]);
  fake.next({ events: ag.reply("Zweite Abo-Antwort") });
  expect(await c.turn("web:931")).toBe("Zweite Abo-Antwort");
  expect(c.notices).toHaveLength(1);
});

test("#930: Nebenaufgaben wählen nie agy, auch nicht mit agy als Standard, Gesprächsmotor oder Spezifikation", () => {
  for (const purpose of AUX_PURPOSES) {
    const settingsVariants: Settings[] = [
      {}, { engine: { default: "agy" } }, { engine: { topics: { "web:930": "agy" } } },
      { aux: { [purpose]: "agy:gemini-4-neon" } } as Settings,
    ];
    for (const settings of settingsVariants) for (const envValue of [undefined, "agy:gemini-4-neon"]) {
      const warned: string[] = [];
      const { target } = describeAuxFrom(purpose, settings, envValue ? { [auxEnvName(purpose)]: envValue } : {}, name => warned.push(name));
      expect(["claude", "openrouter", "ollama"]).toContain(target.kind);
      for (const resume of [false, true]) expect(["claude", "openrouter", "ollama"]).toContain(auxTargetFor(target, purpose, resume).kind);
      if (envValue) expect(warned).toEqual([auxEnvName(purpose)]);
    }
  }
});

test("#930: Module der Nebenaufgaben (callAux) importieren keinen agy-Motor", () => {
  // Destillat und /routine setzen laut 0032 den Motor des Gesprächs fort und sind hier bewusst nicht aufgeführt.
  const modules = ["lib/aux-model.ts", "lib/aux-targets.ts", "lib/goal-engine.ts", "lib/call-summary.ts", "lib/threads/detect.ts",
    "lib/threads/recheck.ts", "lib/threads/resolve.ts", "lib/memory/core-choices.ts", "routines/checkin.ts", "lib/learn.ts", "lib/voice-agents/aftercall.ts"];
  for (const file of modules) {
    const source = readFileSync(join(import.meta.dir, "../src", file), "utf8");
    expect(source).not.toMatch(/from "[^"]*engines\/agy[^"]*"/);
    expect(source).not.toMatch(/from "[^"]*\/engines"/);
    expect(source).not.toMatch(/createAgyEngine|runAgy|getEngine\(/);
  }
});

test("/motor agy: gültige Kontoanmeldung setzt die Ausnahme, ungültige nennt den Grund und schreibt nichts; Standard bleibt Claude", async () => {
  const previous = process.env.AGY_AUTH;
  setSettingsPath(join(dir, "settings.json"));
  resetEngineChoiceForTests();
  try {
    process.env.AGY_AUTH = "ungueltig";
    const invalid = createEngineCommandServices({ env: () => ({ AGY_AUTH: "ungueltig" }), getSettings });
    expect(invalid.agyProblem!()).toBe(AGY_AUTH_INVALID);
    await expect(invalid.setTopic("web:930", "agy")).rejects.toThrow(AGY_AUTH_INVALID);
    expect(getSettings()).toEqual({});
    process.env.AGY_AUTH = "account";
    const valid = createEngineCommandServices({ env: () => ({ AGY_AUTH: "account" }), getSettings });
    expect(valid.agyProblem!()).toBeUndefined();
    await valid.setTopic("web:930", "agy");
    expect(getSettings().engine?.topics).toEqual({ "web:930": "agy" });
    // Keine automatische Änderung des Standards.
    expect(defaultEngineSetting({ getSettings, env: () => ({ AGY_AUTH: "account" }), log: () => {} })).toEqual({ engine: "claude", source: "code" });
  } finally {
    if (previous === undefined) delete process.env.AGY_AUTH; else process.env.AGY_AUTH = previous;
    setSettingsPath();
  }
});

// Issue #1058: agy 1.5.27 schaltet den Updater nur mit genau "true" ab ("Auto-update disabled via
// environment variable"); mit "1" oder "TRUE" startete er trotzdem und hob agy auf 1.5.26 und 1.5.27.
test("Update-Sperre: AGY_CLI_DISABLE_AUTO_UPDATE trägt den Wert true", () => {
  expect(AGY_NO_AUTO_UPDATE).toEqual({ AGY_CLI_DISABLE_AUTO_UPDATE: "true" });
});

test("Versionen: nur 1.5.18, 1.5.20, 1.5.21, 1.5.24, 1.5.25 und 1.5.27 sind freigegeben", () => {
  for (const version of ["1.5.18", "1.5.20", "1.5.21", "1.5.24", "1.5.25", "1.5.27"]) expect(isSupportedAgyVersion(version)).toBe(true);
  for (const version of ["1.5.19", "1.5.22", "1.5.23", "1.5.26", "1.5.17", "1.5.20-preview", undefined]) expect(isSupportedAgyVersion(version)).toBe(false);
});
