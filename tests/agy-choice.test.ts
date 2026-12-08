import { afterEach, expect, test } from "bun:test";
import { configuredEngine, createEngineCommandServices, engineModelAndEffort, generalOrder, prepareEnginePreview, previewEngine, previewEngineChoice, resetEngineChoiceForTests, resolveEngine, triedStageIds, type EngineChoiceDeps } from "../src/lib/engine-choice";
import { agyAuthCacheKey, currentAgyUsageBinding, resolveAgyAuth } from "../src/lib/engines/agy-auth";
import { AGY_SELECTION_BLOCKED } from "../src/lib/engines/agy-release";
import { SELECTABLE_ENGINES, engineAuto, settingsSchema, type ConfiguredEngine, type Settings } from "../src/lib/settings";
import type { EngineId } from "../src/lib/engines/types";
import type { EngineStatus } from "../src/lib/engines/check";
import { motorStatusText } from "../src/lib/motor-text";
import { turnOrder } from "../src/lib/engine-switch";
import { agyReadiness } from "../src/lib/engines/agy";
import type { AgyAccessStatus } from "../src/lib/engines/agy-access";

const env = { AGY_AUTH: "apiKey", HOME: "/fake/home", GEMINI_API_KEY: "synthetischer-schluessel" };
const auth = resolveAgyAuth(env);
const agyStatus = { auth, cacheKey: agyAuthCacheKey(env), ready: true, access: { state: "available" as const } };
function deps(settings: Settings, released: boolean, tybo?: string): EngineChoiceDeps {
  return {
    getSettings: () => settings, getAgentConfig: () => undefined, env: () => ({ ...env, TYBO_ENGINE: tybo }),
    agyRelease: { apiKey: released, account: false }, log() {}, now: () => 1_000,
    checkEngine: async engine => ({ engine, checked: true, installed: true, loggedIn: true, ...(engine === "agy" ? { agy: agyStatus } : {}) }),
    readUsage: async () => ({ claude: [], codex: [], opencode: [], api: [], agy: [] }),
    readSwitchState: () => ({ version: 1, blocks: [], counters: [] }),
    updateSwitchState: async mutate => ({ state: mutate({ version: 1, blocks: [], counters: [] }), persisted: true }),
  };
}
afterEach(resetEngineChoiceForTests);

for (const released of [false, true]) test(`Vorrang Gespräch > Agent > Datei > Umgebung > Claude, Freigabe=${released}`, async () => {
  const choices: (ConfiguredEngine | undefined)[] = [undefined, ...SELECTABLE_ENGINES, "agy"];
  for (const topic of choices) for (const agent of choices) for (const standard of choices) for (const tybo of choices) {
    const settings: Settings = { engine: { ...(standard ? { default: standard } : {}), ...(topic ? { topics: { "dm:1": topic } } : {}) },
      agents: { general: { ...(agent ? { engine: agent } : {}) } } };
    const d = deps(settings, released, tybo);
    // TYBO_ENGINE bleibt eine öffentliche Auswahl, auch bei interner Testfreigabe.
    const fromEnv = tybo === "agy" ? undefined : tybo;
    const requested = topic ?? agent ?? standard ?? fromEnv ?? "claude";
    const source = topic ? "topic" : agent ? "agent" : standard ? "settings" : fromEnv ? "env" : "code";
    expect(configuredEngine("dm:1", "general", d)).toEqual({ engine: requested, source });
    const answer = requested === "agy" && !released ? "claude" : requested;
    expect(await resolveEngine("dm:1", d, { agentName: "general" })).toMatchObject({ kind: "stage", engine: answer, requested, source });
    const preview = await previewEngine("dm:1", "general", d);
    expect(preview.answering?.engine).toBe(answer);
    if (requested === "agy" && !released) expect(preview.reason?.message).toBe(AGY_SELECTION_BLOCKED);
  }
});

test("Vorschau und Turn nutzen dasselbe agy-Modell und denselben Effort aus dem Motor", async () => {
  const d = deps({ agents: { general: { engine: "agy", model: "opus", effort: "max" } },
    engine: { backups: [{ engine: "codex" }], agy: { model: "gemini-4-neon", effort: "xhigh" } } }, true);
  const expected = { model: "gemini-4-neon", effort: "xhigh" };
  expect(engineModelAndEffort("agy", "general", d)).toEqual(expected);
  const snapshot = await prepareEnginePreview(d);
  const preview = await previewEngine("dm:1", "general", d, snapshot);
  expect(preview.answering).toMatchObject({ engine: "agy", model: expected.model });
  expect(previewEngineChoice({ engine: "agy" }, "general", snapshot, preview.answering)).toMatchObject({ model: expected.model, state: "answering" });
  expect(await resolveEngine("dm:1", d, { agentName: "general" })).toMatchObject({ engine: "agy", ...expected,
    stage: { agy: currentAgyUsageBinding(env) } });
});

test("geschlossene Freigabe erklärt den Rückfall ohne agy-Prüfprozess", async () => {
  const d = deps({ engine: { default: "agy" } }, false);
  d.checkEngine = async () => { throw new Error("Keine Motorprüfung erlaubt"); };
  expect(await resolveEngine("dm:1", d, { agentName: "general" })).toMatchObject({ engine: "claude", notice: expect.stringContaining(AGY_SELECTION_BLOCKED) });
  const preview = await createEngineCommandServices(d).preview("dm:1", "general");
  expect(motorStatusText(preview, "Europe/Berlin", d.now())).toContain(AGY_SELECTION_BLOCKED);
});

test("eine Anmeldung während der asynchronen Auswahl ändert die gebundene Stufe nicht", async () => {
  let current = { ...env, AGY_AUTH: "apiKey" };
  const d = deps({ engine: { default: "agy" } }, true);
  d.env = () => current;
  d.checkEngine = async (engine: EngineId): Promise<EngineStatus> => {
    current = { ...current, AGY_AUTH: "account" };
    return { engine, checked: true, installed: true, loggedIn: true, agy: agyStatus };
  };
  expect(await resolveEngine("dm:1", d, { agentName: "general" })).toMatchObject({ engine: "agy", stage: { agy: currentAgyUsageBinding(env) } });
});

test("ungültige Kombination erklärt in Turn und Vorschau denselben Rückfall", async () => {
  const d = deps({ engine: { default: "agy", agy: { model: "gemini-4-carbon", effort: "xhigh" } } }, true);
  const result = await resolveEngine("dm:1", d, { agentName: "general" });
  expect(result).toMatchObject({ engine: "claude", notice: expect.stringContaining("Effort für dieses Modell nicht zulässig") });
  const preview = await previewEngine("dm:1", "general", d);
  expect(preview.reason).toMatchObject({ model: "gemini-4-carbon", state: "not_ready", message: expect.stringContaining("Effort für dieses Modell nicht zulässig") });
});

for (const released of [false, true]) for (const enabled of [false, true]) test(`agy einmal in bestehender Ersatzreihenfolge, Freigabe=${released}, Automatik=${enabled}`, async () => {
  const settings = settingsSchema.parse({ engine: { default: "agy", backups: [{ engine: "agy" }, { engine: "codex" }, { engine: "opencode" }], auto: { enabled } } });
  const d = deps(settings, released);
  expect(generalOrder(d).map(stage => stage.engine)).toEqual(["agy", "codex", "opencode"]);
  expect(turnOrder({ engine: "opencode" }, { engine: "agy" }, settings.engine!.backups!).map(stage => stage.engine))
    .toEqual(["opencode", "agy", "codex"]);
  const result = await resolveEngine("dm:1", d, { agentName: "general" });
  expect(result).toMatchObject({ engine: released ? "agy" : "codex" });
  expect(result.order.map(stage => stage.engine)).toEqual(["agy", "codex", "opencode"]);
  const preview = await previewEngine("dm:1", "general", d);
  expect(preview.answering?.engine).toBe(released ? "agy" : "codex");
  expect(preview.auto.enabled).toBe(enabled);
  const tried = [{ engine: "agy" as const, model: "vorheriges-modell" }];
  expect(triedStageIds(result.order, () => "gemini-4-neon", tried)).toEqual(new Set(["agy"]));
  expect(await resolveEngine("dm:1", d, { agentName: "general", tried })).toMatchObject({ engine: "codex" });
});

test("Automatik ohne Ersatzstufe bleibt aus; agy-Stufen haben keine eigenen Modellfelder", () => {
  expect(engineAuto({ engine: { default: "agy" } }).enabled).toBe(false);
  expect(engineAuto({ engine: { default: "agy", auto: { enabled: true } } }).enabled).toBe(false);
  for (const extra of [{ model: "gemini-4-neon" }, { effort: "medium" }, { auth: "account" }]) {
    expect(settingsSchema.safeParse({ engine: { backups: [{ engine: "agy", ...extra }] } }).success).toBe(false);
  }
  expect(settingsSchema.safeParse({ engine: { backups: [{ engine: "agy" }, { engine: "agy" }] } }).success).toBe(false);
});

test("Motorwahl prüft Vollzugriff, Anmeldung und frische Statusbindung trotz offener Freigabe", async () => {
  const d = deps({ engine: { default: "agy", agy: { sandbox: "read-only" } } } as unknown as Settings, true);
  expect(await previewEngine("dm:1", "general", d)).toMatchObject({ answering: { engine: "claude" }, reason: { message: expect.stringContaining("Nur Voller Zugriff") } });
  d.getSettings = () => ({ engine: { default: "agy" } });
  d.agyRelease = { apiKey: true, account: true };
  for (const change of [{ AGY_AUTH: "account" }, { AGY_ACCOUNT_EMAIL: "other@example.test" }, { GEMINI_API_KEY: "neuer-schluessel" }]) {
    d.env = () => ({ ...env, ...change });
    expect(await previewEngine("dm:1", "general", d)).toMatchObject({ answering: { engine: "claude" }, reason: { message: expect.stringContaining("Zugangsstatus gehört nicht") } });
  }
  for (const change of [{ AGY_AUTH: "ungueltig" }, { GEMINI_API_KEY: "" }]) {
    d.env = () => ({ ...env, ...change });
    expect((await resolveEngine("dm:1", d, { agentName: "general" }))).toMatchObject({ engine: "claude" });
  }
});

test("Abweichende Identität und Zugangssperre bleiben eigene Grenzen; unbekannte Identität und offener Erststart-Hinweis sperren nicht mehr", async () => {
  const accountEnv = { ...env, AGY_AUTH: "account", AGY_ACCOUNT_EMAIL: "pilot@example.test" };
  const granted: AgyAccessStatus = { ...agyStatus, auth: resolveAgyAuth(accountEnv), cacheKey: agyAuthCacheKey(accountEnv),
    account: { payment: "personal-pro", billing: "subscription", identity: "automatic", ready: false }, noticeState: "claimed" };
  const release = { apiKey: true, account: true };
  for (const access of [
    { ...granted, account: { ...granted.account!, identity: "mismatch" as const } },
    { ...granted, access: { state: "blocked" as const, eventId: "synthetisch", message: "Konto-Zugang ist gesperrt" } },
    { ...granted, access: { state: "unreadable" as const, message: "Zugangsstatus nicht lesbar" } },
  ]) {
    expect(agyReadiness(true, access, release)).toMatchObject({ ready: false, message: expect.any(String) });
    const d = deps({ engine: { default: "agy", backups: [{ engine: "codex" }] } }, true);
    d.env = () => accountEnv; d.agyRelease = release;
    d.checkEngine = async engine => ({ engine, checked: true, installed: true, loggedIn: true, ...(engine === "agy" ? { agy: access } : {}) });
    expect(await resolveEngine("dm:1", d, { agentName: "general" })).toMatchObject({ engine: "codex", skipped: [{ reason: "not_ready" }] });
    expect((await previewEngine("dm:1", "general", d)).answering?.engine).toBe("codex");
  }
  for (const access of [
    granted,
    { ...granted, account: { ...granted.account!, identity: "unknown" as const, payment: "unknown" as const, billing: undefined } },
    { ...granted, noticeState: "missing" as const },
  ]) {
    expect(agyReadiness(true, access, release)).toMatchObject({ ready: true });
    const d = deps({ engine: { default: "agy" } }, true);
    d.env = () => accountEnv; d.agyRelease = release;
    d.checkEngine = async engine => ({ engine, checked: true, installed: true, loggedIn: true, ...(engine === "agy" ? { agy: access } : {}) });
    // Kontokatalog seit der Freigabe belegt: agy antwortet selbst.
    expect((await previewEngine("dm:1", "general", d)).answering?.engine).toBe("agy");
  }
});
