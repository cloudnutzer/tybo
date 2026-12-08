/** Die echten Aufrufer teilen die zentrale agy-Zulassung, ohne Bot oder Modellnetz. */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAgyEngine } from "../src/lib/engines/agy";
import { currentAgySessionBinding } from "../src/lib/engines/agy-auth";
import { runJsonTurn, formatBudgetStopReport, type ChatTurnDeps, type TurnInfo } from "../src/lib/chat-turn";
import { noteStageRun, stageFailureOf } from "../src/lib/engine-switch-run";
import { type Stage, type SwitchState } from "../src/lib/engine-switch";
import { type updateSwitchState } from "../src/lib/engine-switch-state";
import { resumeMacTask } from "../src/lib/task-resume";
import { distillSession } from "../src/lib/session-distill";
import { createRoutineFromSession } from "../src/lib/session-routine";
import { recordSessionTurn, getSessionsForKey, setSessionsFileForTests } from "../src/lib/session-manager";
import { runToolLoop, realToolLoopDeps } from "../src/lib/fallback/openai-tool-loop";
import { holdAgyDailyBudget } from "../src/lib/daily-budget";
import { ag, enableAgyRun, installAgyFake, type AgyFake } from "./agy-fixture";

let dir: string, fake: AgyFake, state: SwitchState;
let saved: Record<string, string | undefined>;
const keys = ["AGY_AUTH", "GEMINI_API_KEY", "DAILY_API_BUDGET"];
const cwd = process.cwd(), model = "gemini-4-neon", chatId = "web:852";
const id = "11111111-1111-4111-8111-111111111111";
const auto = { enabled: true, threshold: 95, returnBelow: 80 };
beforeEach(() => {
  saved = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  Object.assign(process.env, { AGY_AUTH: "apiKey", GEMINI_API_KEY: "synthetischer-schluessel", DAILY_API_BUDGET: "8" });
  dir = mkdtempSync(join(tmpdir(), "agy-callers-"));
  fake = installAgyFake({ env: process.env, projectRoot: dir }); enableAgyRun(fake);
  setSessionsFileForTests(join(dir, "sessions.json"));
  state = { version: 1, blocks: [], counters: [] };
});
afterEach(() => {
  fake.restore(); setSessionsFileForTests(null);
  for (const key of keys) { if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key]; }
  rmSync(dir, { recursive: true, force: true });
});
const update: typeof updateSwitchState = async mutate => { state = mutate(state); return { state, persisted: true }; };
const save = async () => {
  await recordSessionTurn(chatId, "general", model, "agy", id, undefined, undefined, undefined, undefined, undefined, currentAgySessionBinding(cwd));
  return (await getSessionsForKey(chatId))[0];
};
const stopEvents = () => [ag.init(id), ag.tool("run_command", { CommandLine: "touch /tmp/synthetisch-852" }, 2, id),
  ag.step("Datei angelegt [REMEMBER: nicht übernehmen]", id, 3, "DONE", { input_tokens: 0, cache_read_tokens: 0, output_tokens: 40_000 })];

function chat(backups: boolean) {
  const calls: string[] = [], notices: string[] = [], infos: TurnInfo[] = [];
  let fallback = 0, forgotten = 0;
  const order: Stage[] = [{ engine: "agy", model }, { engine: "codex" }];
  const deps: Partial<ChatTurnDeps> = {
    getSettings: () => ({}), getAgentConfig: () => undefined, isSessionModeEnabled: () => false,
    shouldDistill: () => false, log: async () => {}, reportSecrets: () => [], setTimer: () => 0, clearTimer() {},
    readSwitchState: () => state, forgetEngineCheck: () => { forgotten++; },
    buildPromptContext: async () => ({ fullPrompt: "Aufgabe", fallbackContext: "Kontext" }),
    resolveEngine: async () => ({ kind: "stage", engine: "agy", stage: order[0], stageId: "agy", model,
      requested: "claude", source: "code", order, skipped: [], ...(backups ? { claudeReady: true, ready: {
        agy: { ready: true }, codex: { ready: true }, claude: { ready: false }, opencode: { ready: false }, api: { ready: false },
      } } : {}) }),
    noteStageRun: (stage, model, result, auto, now, _update, options) => noteStageRun(stage, model, result, auto, now, update, options),
    getEngine: engine => ({ id: engine, describe: () => engine, run: async req => {
      calls.push(engine); return engine === "agy" ? createAgyEngine().run(req) : { engine, text: "Ersatzantwort", isError: false, tools: { uses: [] } };
    } }),
    runFallbackChain: async () => { fallback++; return { text: "Ersatzmodell", source: "none" }; },
  };
  return { calls, notices, infos, fallback: () => fallback, forgotten: () => forgotten,
    turn: () => runJsonTurn({ userMessage: "Aufgabe", chatId, agentName: "general", deps,
      sink: { progress() {}, notice: text => { notices.push(text); } }, onInfo: info => { infos.push(info); } }) };
}

for (const backups of [true, false]) test(`Kostenabbruch im Chat zeigt Stand ohne Retry, Ersatzmotor oder Ersatzmodell, Backups=${backups}`, async () => {
  const c = chat(backups); fake.next({ events: stopEvents(), hang: true });
  const text = await c.turn();
  expect(text).toContain("Kostengrenze erreicht"); expect(text).toContain("touch /tmp/synthetisch-852");
  expect(text).toContain("Datei angelegt"); expect(text).not.toContain("[REMEMBER:");
  expect(text).not.toContain("Schreib **weiter**");
  expect(c.calls).toEqual(["agy"]); expect(c.fallback()).toBe(0); expect(c.forgotten()).toBe(0);
  expect(c.infos).toMatchObject([{ budgetStopped: true }]); expect(state.blocks).toEqual([]);
});

test("fehlendes Budget vor dem Start lässt die nächste Stufe zu, ohne Quote oder erneute Anmeldung", async () => {
  process.env.DAILY_API_BUDGET = "0";
  const c = chat(true);
  expect(await c.turn()).toBe("Ersatzantwort");
  expect(c.calls).toEqual(["agy", "codex"]); expect(fake.modelSpawns).toHaveLength(0);
  expect(c.forgotten()).toBe(0); expect(c.fallback()).toBe(0);
  expect(c.notices.join(" ")).toContain("Tagesbudget");
  expect(state.blocks).toMatchObject([{ engine: "agy", cause: "outage", resetKnown: false }]);
});

test("defekte Budgetablage verhindert auch im Chat ohne aktivierte Ersatzstufen jeden agy-Start", async () => {
  process.env.BUDGET_DB_PATH = dir;
  const c = chat(false);
  await c.turn();
  // Kein agy-Prozess; seit der Freigabe springt Claude Code ohne Ersatzstufen ein.
  expect(c.calls).toEqual(["agy", "claude"]); expect(fake.modelSpawns).toHaveLength(0);
  expect(c.notices.join(" ")).toContain("Schlüsselbudget nicht prüfbar");
  expect(c.forgotten()).toBe(0);
});

test("Budgetpause bleibt auch wiederholt höchstens zehn Minuten und endet spätestens um 00:00 UTC", async () => {
  const result = { engine: "agy" as const, text: "", isError: true, errorKind: "other" as const, errorDetail: "budget_exhausted" as const,
    accounting: { auth: "apiKey", billing: "usage" } as const, accessBinding: "a".repeat(64) };
  expect(stageFailureOf(result)).toBe("outage");
  const now = Date.parse("2026-11-28T23:58:00Z");
  for (let i = 0; i < 3; i++) await noteStageRun({ engine: "agy" }, model, result, auto, now, update, {
    readUsage: async () => { throw new Error("Budget ist keine Quotenmessung"); },
  });
  expect(state.blocks).toHaveLength(1);
  expect(state.blocks[0]).toMatchObject({ cause: "outage", until: "2026-11-29T00:00:00.000Z", resetKnown: false });
});

test("Knopf-Fortsetzung liefert den Kostenbericht und schreibt die Session nicht fort", async () => {
  const session = await save(); fake.next({ events: stopEvents(), hang: true });
  const result = await resumeMacTask({ chat_id: chatId, session_id: id, metadata: { engine: "agy", model, effort: "medium", sessionBinding: session.sessionBinding } }, chatId, "Ja", {
    getEngine: () => createAgyEngine(), cwd, isSessionModeEnabled: () => true, reportSecrets: () => [],
    allowedTools: () => undefined, resolveEffort: () => undefined,
    handoverTurn: async () => { throw new Error("Kein Ersatzlauf"); },
  });
  expect(result.status).toBe("aborted");
  if (result.status !== "aborted") throw new Error("Abbruch fehlt");
  expect(result.budgetReport).toContain("Datei angelegt"); expect(result.budgetReport).toContain("Kostengrenze erreicht");
  expect((await getSessionsForKey(chatId))[0].messageCount).toBe(1); expect(fake.modelSpawns).toHaveLength(1);
});

for (const caller of ["Destillat", "/routine"] as const) test(`${caller}: fehlendes Budget wird auch ohne Ersatzstufen zentral gesperrt`, async () => {
  const session = await save(); process.env.DAILY_API_BUDGET = "0";
  let runs = 0;
  const getEngine = () => ({ ...createAgyEngine(), run: async (req: Parameters<ReturnType<typeof createAgyEngine>["run"]>[0]) => {
    runs++; return createAgyEngine().run(req);
  } });
  if (caller === "/routine") expect((await createRoutineFromSession(session, "", { getEngine, log: async () => {} })).isError).toBe(true);
  else await distillSession(session, { getEngine, callAux: async () => { throw new Error("Kein Aux-Ersatz"); },
    processIntents: async () => { throw new Error("Keine Merk-Tags"); } });
  expect(runs).toBe(0); expect(fake.modelSpawns).toHaveLength(0);
});

for (const caller of ["Destillat", "/routine"] as const) test(`${caller}: Kostenabbruch nach Werkzeug führt zu keiner Wiederholung oder Nebenwirkung aus Antwort-Tags`, async () => {
  const session = await save(); fake.next({ events: stopEvents(), hang: true });
  let runs = 0;
  const getEngine = () => ({ ...createAgyEngine(), run: async (req: Parameters<ReturnType<typeof createAgyEngine>["run"]>[0]) => {
    runs++; return createAgyEngine().run(req);
  } });
  if (caller === "/routine") expect((await createRoutineFromSession(session, "", { getEngine, log: async () => {} })).isError).toBe(true);
  else await distillSession(session, { getEngine, callAux: async () => { throw new Error("Kein Aux-Ersatz"); },
    processIntents: async () => { throw new Error("Keine Merk-Tags"); } });
  expect(runs).toBe(1); expect(fake.modelSpawns).toHaveLength(1); expect(fake.signals).toEqual(["SIGINT"]);
});

test("bezahlter Ersatz über OpenRouter muss nach agy seine eigene globale Budgetprüfung bestehen", async () => {
  process.env.DAILY_API_BUDGET = "0.5";
  holdAgyDailyBudget({ globalUsd: 0.5, dailyUsd: 5, runUsd: 0.5 });
  let fetched = 0;
  await expect(runToolLoop({ url: "https://example.test", apiKey: "synthetisch", model: "test", system: "", question: "Test", timeoutMs: 100, maxTokens: 10 }, {
    ...realToolLoopDeps, fetch: async () => { fetched++; throw new Error("Kein Netz"); },
  })).rejects.toThrow("Daily API budget reached");
  expect(fetched).toBe(0);
});

test("Kostenbericht maskiert Geheimnisse und verbietet bei unlesbarer Quelle die Ausgabe von Eingaben und Teiltext", () => {
  const result = { engine: "agy" as const, text: "", isError: true, budgetStopped: true, aborted: true,
    lastText: "Schlüssel synthetisch-geheim [FRAGE: wiederholen?]", steps: [{ name: "Bash", input: "write synthetisch-geheim" }] };
  expect(formatBudgetStopReport(result, () => ["synthetisch-geheim"])).not.toContain("synthetisch-geheim");
  const text = formatBudgetStopReport(result, () => { throw new Error("unlesbar"); });
  expect(text).toContain("Bash"); expect(text).not.toContain("write"); expect(text).not.toContain("Schlüssel");
});
