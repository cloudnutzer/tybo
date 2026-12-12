/** Produktivadapter mit ersetztem Prozess; synthetische Ereignisse sind kein Live-Anmeldenachweis. */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createAgyEngine, createDefaultAgyAdapter } from "../src/lib/engines/agy";
import { AGY_RELEASE, AGY_SELECTION_BLOCKED } from "../src/lib/engines/agy-release";
import { runEngineContract } from "./engine-contract";
import { ag, installAgyFake, type AgyFake } from "./agy-fixture";
import { agyMcpScene, MODEL_MARK } from "./agy-mcp-fixture";
import { checkEngine } from "../src/lib/engines/check";
import { engineModelAndEffort, previewEngine, resolveEngine, resetEngineChoiceForTests, type EngineChoiceDeps } from "../src/lib/engine-choice";
import { getSettings, getSettingsPath, type Settings } from "../src/lib/settings";
import { AGY_KEY_REJECTED, agyKeyStatus, recordAgyKeyStatus } from "../src/lib/engines/agy-access";
import { agyAuthCacheKey, resolveAgyAuth } from "../src/lib/engines/agy-auth";
import { join } from "node:path";
import { until } from "./codex-fixture";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { Database } from "bun:sqlite";
import { getResumableSession, recordSessionTurn, resetSession, setSessionsFileForTests } from "../src/lib/session-manager";
import { gateTurnIntents } from "../src/lib/intent-gate";
import { checkEngineLine } from "../src/lib/health/engine";
import { createEngineChecker } from "../src/lib/engine-check-now";
import type { SwitchState } from "../src/lib/engine-switch";
import { AGY_ERROR_TEXT } from "../src/lib/engines/agy-errors";
import { holdAgyDailyBudget, spendFilePath } from "../src/lib/spend/ledger";

let fake: AgyFake;
let scene: ReturnType<typeof agyMcpScene>;
function setup() {
  scene = agyMcpScene();
  fake = installAgyFake({ realTimers: true, env: scene.env, projectRoot: scene.cwd });
  fake.runtime.adapter = createDefaultAgyAdapter();
  fake.runtime.release = { apiKey: true, account: false };
  setSessionsFileForTests(join(scene.cwd, "sessions.json"));
}
function teardown() { setSessionsFileForTests(null); fake.restore(); scene.restore(); resetEngineChoiceForTests(); }
const request = () => ({ prompt: "Synthetischer Auftrag", cwd: scene.cwd, model: "gemini-4-neon", streaming: true, timeoutMs: 60_000 });
const raw = (name: string, suffix = "jsonl") => readFileSync(new URL(`./fixtures/agy-${name}.${suffix}`, import.meta.url), "utf8");
runEngineContract({
  id: "agy",
  model: "gemini-4-neon",
  engine: createAgyEngine,
  setup, teardown,
  cwd: () => scene.cwd,
  modelStarted: () => fake.modelSpawns.length > 0,
  reply({ text, sessionId, tool }) {
    fake.next({ events: [ag.init(sessionId), ...(tool ? [ag.tool(tool === "WebSearch" ? "search_web" : tool, {}, 2, sessionId)] : []), ag.result(text, sessionId)] });
  },
  replyWithoutToolData: ({ text, sessionId }) => fake.next({ events: [ag.init(sessionId), { event: "step_update", step_update: { step_type: "tool" } }, ag.result(text, sessionId)] }),
  fail: ({ sessionId }) => fake.next({ events: [ag.init(sessionId), ag.result("Fehler", sessionId, true)], exitCode: 1 }),
  hang: options => fake.next({ events: options?.sessionId ? [ag.init(options.sessionId)] : [], hang: true }),
  resumeSessionId: "11111111-1111-4111-8111-111111111111",
  resumeOptions: first => ({ resumeSessionBinding: first.sessionBinding }),
  lastResumeSessionId() {
    const command = fake.command();
    const index = command.indexOf("--conversation");
    return index < 0 ? undefined : command[index + 1];
  },
  terminations: () => fake.signals.filter(signal => signal === "SIGINT").length,
});

describe("agy: Standardadapter und direkter Start", () => {
  beforeEach(setup);
  afterEach(teardown);

  test("vollständiger argv genau einmal, Prompt zentral gerahmt auf stdin", async () => {
    const prompt = "Prompt-Sentinel\nMit Umlauten äö und $(fiktiv), `fiktiv` und \"Zitat\"";
    fake.next({ events: ag.reply("Antwort") });
    expect(await createAgyEngine().run({ ...request(), prompt })).toMatchObject({ isError: false, modelStarted: true });
    expect(fake.spawns[0].cmd).toEqual(["agy", "--version"]);
    expect(fake.spawns[0].env).toEqual({ HOME: scene.home, PATH: scene.env.PATH, AGY_CLI_DISABLE_AUTO_UPDATE: "true" });
    expect(fake.command()).toEqual(["agy", "--settings", JSON.stringify({ modelProvider: "gemini", useG1Credits: false }),
      "--model", "gemini-4-neon", "--effort", "medium", "--input-format", "stream-json", "--output-format", "stream-json",
      "--dangerously-skip-permissions", "--mode", "accept-edits", "--print-timeout", "61s"]);
    const model = fake.spawns.at(-1)!;
    expect(JSON.parse(model.stdin)).toEqual({ event: "user", message: { content: prompt } });
    expect(model.stdin.endsWith("\n")).toBe(true);
    expect(model.env?.GEMINI_API_KEY).toBe(MODEL_MARK);
    for (const value of [prompt, MODEL_MARK]) expect(fake.command().join(" ")).not.toContain(value);
    expect(model.stdin).not.toContain(MODEL_MARK);
  });

  test.each(["linux", "win32"] as const)("Direktstart auf %s: kein Prozess", async platform => {
    fake.runtime.platform = platform;
    expect(await createAgyEngine().run(request())).toMatchObject({ isError: true, errorKind: "not_installed", modelStarted: false });
    expect(fake.spawns).toHaveLength(0);
  });

  test("Direktstart mit falscher Version: nur die Versionsprobe", async () => {
    fake.restore();
    fake = installAgyFake({ version: "1.5.19", env: scene.env, projectRoot: scene.cwd });
    fake.runtime.adapter = createDefaultAgyAdapter(); fake.runtime.release = { apiKey: true, account: false };
    expect(await createAgyEngine().run(request())).toMatchObject({ isError: true, errorKind: "not_installed", modelStarted: false });
    expect(fake.spawns.map(call => call.cmd)).toEqual([["agy", "--version"]]);
  });

  test("Produktfreigabe gibt seit 1.12.2026 beide Anmeldearten frei; eine eingereichte Sperre hält weiter vor jedem Spawn", async () => {
    expect(AGY_RELEASE).toEqual({ apiKey: true, account: true });
    fake.runtime.release = { apiKey: false, account: false };
    expect(await createAgyEngine().run(request())).toMatchObject({ isError: true, text: AGY_SELECTION_BLOCKED, modelStarted: false });
    expect(fake.modelSpawns).toHaveLength(0);
    fake.runtime.release = AGY_RELEASE;
    fake.next({ events: ag.reply("Antwort") });
    expect(await createAgyEngine().run(request())).toMatchObject({ isError: false, modelStarted: true });
  });

  test.each([false, true])("account startet nach Versionsprobe ohne Schlüssel am Prozess (Schlüssel gesetzt=%s)", async keyPresent => {
    scene.env.AGY_AUTH = "account";
    if (!keyPresent) delete scene.env.GEMINI_API_KEY;
    // Ohne Kontofreigabe kein Modellprozess.
    expect(await createAgyEngine().run(request())).toMatchObject({ isError: true, text: AGY_SELECTION_BLOCKED, modelStarted: false });
    expect(fake.modelSpawns).toHaveLength(0);
    fake.runtime.release = AGY_RELEASE;
    fake.next({ events: ag.reply("Antwort") });
    expect(await createAgyEngine().run(request())).toMatchObject({ isError: false, modelStarted: true,
      accounting: { auth: "account", billing: "subscription" } });
    expect(fake.spawns.some(call => call.cmd.join(" ") === "agy --version")).toBe(true);
    const command = fake.command();
    expect(command.slice(0, 3)).toEqual(["agy", "--settings", JSON.stringify({ modelProvider: "", useG1Credits: false })]);
    expect(fake.spawns.at(-1)!.env?.GEMINI_API_KEY).toBeUndefined();
    expect(fake.modelSpawns).toHaveLength(1);
  });

  test("produktive Prüfung: lokal bereit, Anbieterstatus erst nach erfolgreichem Lauf bestätigt", async () => {
    expect(await checkEngine("agy")).toMatchObject({ installed: true, loggedIn: true, loginUnknown: true,
      agy: { ready: true, keyState: "set" } });
    expect(fake.modelSpawns).toHaveLength(0);
    const health = await checkEngineLine(true, { standard: async () => ({ engine: "agy", source: "settings" }), check: checkEngine,
      probeClaude: async () => { throw new Error("Keine Modellprobe erlaubt"); } });
    expect(health.detail).toContain("lokal startbereit");
    expect(health.detail).toContain("Gültigkeit nicht geprüft");
    expect(health.detail).not.toContain("angemeldet");
    fake.next({ events: ag.reply("Antwort") });
    expect((await createAgyEngine().run(request())).isError).toBe(false);
    const status = await checkEngine("agy");
    expect(status).toMatchObject({ loggedIn: true, agy: { ready: true, keyState: "confirmed" } });
    expect(status.loginUnknown).toBeUndefined();
    expect(fake.modelSpawns).toHaveLength(1);
    for (const change of [{ GEMINI_API_KEY: "neuer-synthetischer-schluessel" }, { AGY_ACCOUNT_EMAIL: "binding@example.invalid" }]) {
      Object.assign(scene.env, change);
      expect(await checkEngine("agy")).toMatchObject({ loggedIn: true, loginUnknown: true, agy: { keyState: "set" } });
    }
    // Kontomodus: Versionsprobe wie bei apiKey, die Anmeldung zeigt erst der Lauf (loginUnknown).
    scene.env.AGY_AUTH = "account";
    fake.runtime.release = { apiKey: true, account: true };
    expect(await checkEngine("agy")).toMatchObject({ installed: true, loggedIn: true, loginUnknown: true, agy: { ready: true } });
    expect(fake.modelSpawns).toHaveLength(1);
  });

  test("erneute Prüfung löst eine Ausfallpause bei lokal bereitem apiKey ohne Modellprobe", async () => {
    const now = Date.now(), auth = resolveAgyAuth(scene.env);
    let state: SwitchState = { version: 1, counters: [], blocks: [{ engine: "agy", cause: "outage",
      agy: { auth: "apiKey", bindingId: auth.bindingId }, since: new Date(now - 1000).toISOString(),
      until: new Date(now + 60_000).toISOString(), resetKnown: false }] };
    const checking = createEngineChecker({ now: () => now, readSettings: () => ({}), readState: () => state,
      updateState: async mutate => ({ state: state = mutate(state), persisted: true }),
      readUsage: async () => ({ claude: [], codex: [], opencode: [], api: [], agy: [] }),
      measurements: { agy: [{ timeoutMs: 1000, measure: async () => { throw new Error("Keine apiKey-Messung erlaubt"); } }] },
      claudeSubscription: () => false });
    expect(await checking()).toMatchObject({ lifted: 1, remaining: 0, statuses: { agy: { loggedIn: true, loginUnknown: true } } });
    expect(fake.modelSpawns).toHaveLength(0);
  });

  test("Bereitschaft liest Budget ohne Datei oder Reservierung anzulegen", async () => {
    expect(existsSync(spendFilePath())).toBe(false);
    expect(await checkEngine("agy")).toMatchObject({ loggedIn: true });
    expect(existsSync(spendFilePath())).toBe(false);
    holdAgyDailyBudget({ globalUsd: 5, dailyUsd: 5, runUsd: 5 });
    expect(await checkEngine("agy")).toMatchObject({ loggedIn: false, message: AGY_ERROR_TEXT.budget_exhausted });
    expect(await createAgyEngine().run(request())).toMatchObject({ isError: true, errorDetail: "budget_exhausted", modelStarted: false });
    expect(fake.modelSpawns).toHaveLength(0);
  });

  test.each(["Werte", "Ablage"])("unprüfbares Budget (%s) sperrt produktive Bereitschaft und Start", async cause => {
    if (cause === "Werte") writeFileSync(getSettingsPath(), '{"engine":{"agy":{"budget":{"runUsd":-1}}}}');
    else writeFileSync(spendFilePath(), "keine SQLite-Ablage");
    expect(await checkEngine("agy")).toMatchObject({ loggedIn: false, message: AGY_ERROR_TEXT.budget_unavailable });
    expect(await createAgyEngine().run(request())).toMatchObject({ isError: true, errorDetail: "budget_unavailable", modelStarted: false });
    expect(fake.modelSpawns).toHaveLength(0);
  });

  test.each([undefined, "", "your_api_key_here", "synthetisch-abgewiesen"])("ungültiger Schlüssel %s: Prüfung und Direktstart sperren", async key => {
    if (key === undefined) delete scene.env.GEMINI_API_KEY; else scene.env.GEMINI_API_KEY = key;
    if (key === "synthetisch-abgewiesen") recordAgyKeyStatus(agyAuthCacheKey(scene.env), "rejected", join(scene.cwd, "data", "agy-key-status"));
    expect(await checkEngine("agy")).toMatchObject({ loggedIn: false, agy: { ready: false } });
    expect(await createAgyEngine().run(request())).toMatchObject({ isError: true, errorKind: "auth", modelStarted: false });
    expect(fake.modelSpawns).toHaveLength(0);
  });

  test("Ablehnung während prepare blockiert den Start und überlebt einen verspäteten Erfolg", async () => {
    const original = createDefaultAgyAdapter();
    const key = agyAuthCacheKey(scene.env), dir = join(scene.cwd, "data", "agy-key-status");
    fake.runtime.adapter = { ...original, prepare: async (...args) => {
      const launch = await original.prepare(...args);
      recordAgyKeyStatus(key, "rejected", dir);
      recordAgyKeyStatus(key, "used", dir);
      return launch;
    } };
    expect(await createAgyEngine().run(request())).toMatchObject({ text: AGY_KEY_REJECTED, isError: true, modelStarted: false });
    expect(agyKeyStatus(resolveAgyAuth(scene.env), key, dir).state).toBe("rejected");
    expect(fake.modelSpawns).toHaveLength(0);
  });

  test("Anmeldewechsel während der Versionsprobe liefert keine alte Bereitschaft", async () => {
    fake.restore();
    fake = installAgyFake({ version: null, env: scene.env, projectRoot: scene.cwd });
    fake.runtime.adapter = createDefaultAgyAdapter(); fake.runtime.release = { apiKey: true, account: false };
    fake.next({ stdout: "1.5.18\n", hang: true });
    const checking = checkEngine("agy");
    await until(() => fake.spawns.length === 1);
    scene.env.AGY_AUTH = "account";
    fake.finish(0);
    expect(await checking).toMatchObject({ loggedIn: false, agy: { ready: false }, message: expect.stringContaining("während der Prüfung geändert") });
    expect(fake.modelSpawns).toHaveLength(0);
  });

  test.each(["settings", "agent", "topic"])("produktive Auswahl über %s nutzt Status und Standardadapter", async source => {
    const settings: Settings = { ...getSettings(), engine: { agy: { model: "gemini-4-neon", effort: "medium" },
      ...(source === "settings" ? { default: "agy" } : {}), ...(source === "topic" ? { topics: { "dm:863": "agy" } } : {}) },
      ...(source === "agent" ? { agents: { general: { engine: "agy", model: "opus", effort: "max" } } } : {}) };
    const deps: EngineChoiceDeps = { getSettings: () => settings, getAgentConfig: () => undefined,
      env: () => scene.env, agyRelease: fake.runtime.release!, checkEngine, log() {}, now: Date.now,
      readUsage: async () => ({ claude: [], codex: [], opencode: [], api: [], agy: [] }),
      readSwitchState: () => ({ version: 1, blocks: [], counters: [] }),
      updateSwitchState: async mutate => ({ state: mutate({ version: 1, blocks: [], counters: [] }), persisted: true }) };
    expect((await previewEngine("dm:863", "general", deps)).answering).toMatchObject({ engine: "agy", model: "gemini-4-neon" });
    const chosen = await resolveEngine("dm:863", deps, { agentName: "general" });
    expect(chosen).toMatchObject({ kind: "stage", engine: "agy", source });
    const model = engineModelAndEffort("agy", "general", deps);
    expect(model).toEqual({ model: "gemini-4-neon", effort: "medium" });
    expect(fake.modelSpawns).toHaveLength(0);
    if (chosen.kind !== "stage") throw new Error("Keine Stufe gewählt");
    fake.next({ events: ag.reply("Antwort") });
    expect(await createAgyEngine().run({ ...request(), ...model, agyBinding: chosen.stage.agy })).toMatchObject({ isError: false });
    expect(fake.command()).not.toContain("--fake-turn");
    expect(fake.modelSpawns).toHaveLength(1);
  });

  // Historische maskierte Schlüssel-Proben; der Prozess bleibt eine Attrappe.
  test.each(["p03", "p08", "p10", "p11"])("Standardadapter liest die echte Rohformat-Fixture %s", async name => {
    fake.next({ stdout: raw(name) });
    const result = await createAgyEngine().run(request());
    expect(result.isError).toBe(false);
    expect(result.text.trim()).not.toBe("");
    expect(result.sessionId).toBe(`fixture-${name}`);
    if (name === "p10") {
      expect(result.tools?.uses.map(tool => tool.name)).toEqual(["Bash", "Read"]);
      expect(result.costUsd).toBeCloseTo(0.0504852, 10);
    }
    if (name === "p11") expect(result.tools?.uses.map(tool => tool.name)).toEqual(["mcp__agy_probe__probe_echo"]);
    expect(fake.modelSpawns).toHaveLength(1);
  });

  test.each(["p12", "p13", "p14", "empty-success"])("Standardadapter behandelt %s als Fehler oder Abbruch", async name => {
    fake.next({ stdout: raw(name), ...(name === "empty-success" ? {} : { stderr: raw(name, "stderr.txt"), exitCode: 1 }) });
    const result = await createAgyEngine().run(request());
    expect(result.isError).toBe(true);
    if (name === "p12") expect(result).toMatchObject({ timedOut: true });
    if (name === "p13") expect(result).toMatchObject({ aborted: true });
    if (name === "p14") expect(result).toMatchObject({ errorKind: "auth", errorDetail: "key_invalid" });
    expect(fake.modelSpawns).toHaveLength(1);
  });

  test("Resume bucht nur neue DONE-Schritte; /new startet ohne alte Kennung", async () => {
    const id = "11111111-1111-4111-8111-111111111111";
    // Synthetische Folge zweier echter Rohformat-Fixtures, mit lokaler Testkennung.
    fake.next({ stdout: raw("p10").replaceAll("fixture-p10", id) });
    const first = await createAgyEngine().run(request());
    expect(first.isError).toBe(false);
    await recordSessionTurn("web:863", "general", "gemini-4-neon", "agy", id,
      undefined, undefined, undefined, undefined, undefined, first.sessionBinding);
    const stored = await getResumableSession("web:863", "general", "gemini-4-neon", "agy", first.sessionBinding);
    expect(stored?.engineSessionId).toBe(id);
    fake.next({ stdout: raw("p08").replaceAll("fixture-p08", id) });
    const second = await createAgyEngine().run({ ...request(), resumeSessionId: stored!.engineSessionId, resumeSessionBinding: stored!.sessionBinding });
    expect(second).toMatchObject({ isError: false, usage: { inputTokens: 19773, cachedInputTokens: 15205, outputTokens: 148 } });
    expect(second.costUsd).toBeCloseTo(0.01820475, 10);
    expect(fake.command().filter(arg => arg === "--conversation")).toHaveLength(1);
    expect(fake.command().at(-1)).toBe(id);
    expect(fake.command()).not.toContain("--continue");
    const db = new Database(process.env.BUDGET_DB_PATH!, { readonly: true });
    try {
      const rows = db.query("SELECT spent, reserved FROM costs").all() as { spent: number; reserved: number }[];
      expect(rows).toHaveLength(2);
      expect(rows.every(row => row.reserved === 0)).toBe(true);
      expect(rows.reduce((sum, row) => sum + row.spent, 0)).toBeCloseTo(0.06868995, 10);
    } finally { db.close(); }
    await resetSession("web:863");
    expect(await getResumableSession("web:863", "general", "gemini-4-neon", "agy", first.sessionBinding)).toBeUndefined();
    fake.next({ events: ag.reply("Frisch", "22222222-2222-4222-8222-222222222222") });
    expect((await createAgyEngine().run(request())).isError).toBe(false);
    expect(fake.command()).not.toContain("--conversation");
  });

  test.each([false, true])("Merk-Tags aus Standardadapter beachten Werkzeugherkunft, fremd=%s", async foreign => {
    fake.next({ events: [ag.init("intent"), ...(foreign ? [ag.tool("search_web", {}, 2, "intent")] : []),
      ag.result("Antwort [REMEMBER: Synthetische Vorliebe]", "intent")] });
    const result = await createAgyEngine().run(request());
    expect(result.isError).toBe(false);
    const applied: string[] = [], staged: string[] = [];
    const gate = await gateTurnIntents(result.text, result.tools, { chatId: "863", origin: "Test" }, {
      projectRoot: scene.cwd, readSecrets: () => [], log() {}, processIntents: async tags => { applied.push(tags); },
      stageMemoryReview: async proposal => { staged.push(proposal.tags); return "synthetischer-vorschlag"; },
    });
    expect(gate.outcome).toBe(foreign ? "staged" : "applied");
    expect(applied).toHaveLength(foreign ? 0 : 1);
    expect(staged).toHaveLength(foreign ? 1 : 0);
  });
});
