/** agy-Attrappe: Prozesse, Signale, Uhr und Umgebung sind ausdrücklich ersetzt. */
import { agyModelCatalog, AGY_EFFORT_LEVELS } from "../src/lib/engines/agy-models";
import { createAgyStream } from "../src/lib/engines/agy-stream";
import { setAgyRuntimeForTests, type AgyRuntime } from "../src/lib/engines/agy";
import { installCodexFake, type CodexFake } from "./codex-fixture";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getSettingsPath, setSettingsPath } from "../src/lib/settings";

export interface AgyFake extends CodexFake {
  runtime: AgyRuntime;
  /** Turn-/Messprozesse getrennt von der vorgeschalteten Versionsprobe. */
  readonly modelSpawns: CodexFake["spawns"];
}
export type AgySpawnOptions = NonNullable<Parameters<AgyRuntime["spawn"]>[1]> & { cmd: string[] };
export function installAgyFake(options: {
  realTimers?: boolean;
  version?: string | null;
  env?: Record<string, string | undefined>;
  projectRoot?: string;
  platform?: NodeJS.Platform;
  uid?: number;
} = {}): AgyFake {
  const previousBudget = process.env.BUDGET_DB_PATH;
  const previousSettings = getSettingsPath();
  const dir = mkdtempSync(join(tmpdir(), "agy-fake-"));
  process.env.BUDGET_DB_PATH = join(dir, "budget.sqlite");
  setSettingsPath(join(dir, "settings.json"));
  let runtime!: AgyRuntime;
  const version = options.version === undefined ? "1.5.18" : options.version;
  const fake = installCodexFake({
    realTimers: options.realTimers,
    auto: cmd => cmd.at(-1) === "--version" && version !== null ? { stdout: `${version}\n` } : undefined,
    install: replacement => {
      if (!replacement) { setAgyRuntimeForTests(null); return; }
      runtime = {
        now: () => Date.now(),
        setTimeout: (fn, ms) => setTimeout(fn, ms),
        clearTimeout: handle => clearTimeout(handle as ReturnType<typeof setTimeout>),
        setInterval: (fn, ms) => setInterval(fn, ms),
        clearInterval: handle => clearInterval(handle as ReturnType<typeof setInterval>),
        ...replacement,
        spawn: replacement.spawn!, signal: replacement.signal!,
        groupAlive: () => false,
        waitForExit: async () => 0,
        env: () => ({ DAILY_API_BUDGET: process.env.DAILY_API_BUDGET, ...(options.env ?? { PATH: "/fake/bin", HOME: "/fake/home", GEMINI_API_KEY: "synthetischer-agy-schluessel" }) }),
        projectRoot: () => options.projectRoot ?? dir,
        readSecrets: () => [],
        platform: options.platform ?? "darwin",
        uid: options.uid,
      };
      setAgyRuntimeForTests(runtime);
    },
  });
  const restore = fake.restore;
  Object.defineProperty(fake, "modelSpawns", { get: () => fake.spawns.filter(call => call.cmd.at(-1) !== "--version") });
  return Object.assign(fake, { runtime, restore: () => {
    restore();
    if (previousBudget === undefined) delete process.env.BUDGET_DB_PATH; else process.env.BUDGET_DB_PATH = previousBudget;
    setSettingsPath(previousSettings);
    rmSync(dir, { recursive: true, force: true });
  } }) as AgyFake;
}

/** Synthetische Ereignisse im Rohformat, keine Konto-Proben. */
export const ag = {
  init: (sessionId: string) => ({ event: "init", conversation_id: sessionId, init: { model: "gemini-4-neon" } }),
  step: (text: string, sessionId = "agy-session", index = 1, state = "ACTIVE", usage?: object) => ({ event: "step_update",
    step_update: { conversation_id: sessionId, step_index: index, state, step_type: "agent_response", text_delta: text, ...(usage ? { usage } : {}) } }),
  tool: (name: string, parameters: object = {}, index = 2, sessionId = "agy-session", state = "ACTIVE") => ({ event: "step_update",
    step_update: { conversation_id: sessionId, step_index: index, state, step_type: "tool", tool_name: name, tool_info: { name, parameters } } }),
  result: (text: string, sessionId = "agy-session", isError = false) => ({ event: "result",
    result: { conversation_id: sessionId, status: isError ? "ERROR" : "SUCCESS", response: text } }),
  reply: (text: string, sessionId = "agy-session") => [ag.init(sessionId), ag.result(text, sessionId)],
};

export function enableAgyRun(fake: AgyFake, accounting: import("../src/lib/engines/types").EngineAccounting = { auth: "apiKey", billing: "usage" }): void {
  fake.runtime.release = { apiKey: true, account: true };
  // Belegt nur den Motorvertrag, niemals einen echten Konto-Modellkatalog.
  fake.runtime.modelCatalog = env => {
    const catalog = agyModelCatalog(env);
    return catalog.auth === "account" ? { ...catalog, models: [{ id: "gemini-4-neon", efforts: AGY_EFFORT_LEVELS }] } : catalog;
  };
  const env = fake.runtime.env;
  const mode = accounting.auth;
  fake.runtime.env = () => ({ ...env(), AGY_AUTH: mode });
  fake.runtime.adapter = {
    prepare: () => ({ args: ["--fake-turn"],
      env: { PATH: "/fake/bin", HOME: "/fake/home" }, accounting }),
    createStream: createAgyStream,
  };
}
