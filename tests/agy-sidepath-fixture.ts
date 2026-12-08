/** Echte Nebenpfade mit synthetischem agy-Prozess und ausschließlich temporären Ablagen. */
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { Database } from "bun:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agyAccessForStatus, createAgyEngine, createDefaultAgyAdapter } from "../src/lib/engines/agy";
import { blockAgyBinding } from "../src/lib/engines/agy-access";
import { currentAgySessionBinding, currentAgyUsageBinding, resolveAgyAuth } from "../src/lib/engines/agy-auth";
import type { SwitchState } from "../src/lib/engine-switch";
import type { EngineRequest } from "../src/lib/engines";
import type { DistillDeps } from "../src/lib/session-distill";
import { setSessionsFileForTests, type BotSession } from "../src/lib/session-manager";
import type { TaskResumeDeps } from "../src/lib/task-resume";
import { ag, enableAgyRun, installAgyFake } from "./agy-fixture";
import { agyMcpScene } from "./agy-mcp-fixture";
import { checkEngine } from "../src/lib/engines/check";

export function agySidepath(auth: "apiKey" | "account" = "apiKey", productionAdapter = false) {
  const names = ["HOME", "AGY_AUTH", "AGY_ACCOUNT_EMAIL", "GEMINI_API_KEY", "DAILY_API_BUDGET"];
  const saved = Object.fromEntries(names.map(name => [name, process.env[name]]));
  Object.assign(process.env, { AGY_AUTH: auth, AGY_ACCOUNT_EMAIL: "alpha@example.test",
    GEMINI_API_KEY: "synthetischer-nebenpfad-schluessel", DAILY_API_BUDGET: "8" });
  const dir = mkdtempSync(join(tmpdir(), "agy-sidepath-"));
  const scene = productionAdapter ? agyMcpScene() : undefined;
  if (scene) process.env.HOME = scene.home;
  const fake = installAgyFake({ env: process.env, projectRoot: dir });
  if (productionAdapter) {
    fake.runtime.adapter = createDefaultAgyAdapter();
    fake.runtime.release = { apiKey: true, account: false };
  } else enableAgyRun(fake, auth === "account" ? { auth, billing: "subscription" } : { auth, billing: "usage" });
  fake.runtime.env = () => ({ ...process.env });
  const sessionsFile = join(dir, "sessions.json");
  setSessionsFileForTests(sessionsFile);
  const now = Date.now(), cwd = process.cwd();
  const session = { key: "topic:-100861:17:general", agentName: "general", engine: "agy",
    model: "gemini-4-neon", engineSessionId: "11111111-1111-4111-8111-111111111111",
    sessionBinding: currentAgySessionBinding(cwd), messageCount: 6, startedAt: now - 24 * 3_600_000,
    lastActivity: now - 19 * 3_600_000 } satisfies BotSession;
  const calls: EngineRequest[] = [];
  const getEngine: DistillDeps["getEngine"] = id => {
    if (id !== "agy") throw new Error("Kein Ersatzmotor erwartet");
    return { ...createAgyEngine(), run: async request => { calls.push(request); return createAgyEngine().run(request); } };
  };
  const sideEffects = { aux: 0, intents: 0 };
  const distill: DistillDeps = { getEngine, getSettings: () => ({}),
    callAux: async () => { sideEffects.aux++; throw new Error("Kein Aux-Ersatz erwartet"); },
    processIntents: async () => { sideEffects.intents++; throw new Error("Keine Merk-Tags erwartet"); } };
  const task = { chat_id: "-100861", thread_id: 17, session_id: session.engineSessionId,
    metadata: { engine: "agy", model: session.model, effort: "medium", sessionBinding: session.sessionBinding } };
  const resume: Partial<TaskResumeDeps> = { getEngine, cwd, getSettings: () => ({}),
    isSessionModeEnabled: () => false, allowedTools: () => undefined, resolveEffort: () => "medium",
    checkEngine: productionAdapter ? checkEngine : async () => ({ engine: "agy", checked: true, installed: true, loggedIn: true,
      agy: { ...agyAccessForStatus(), ready: true, noticeState: "claimed",
        account: { identity: "manual", payment: "personal-pro", billing: "subscription", ready: false } } }),
    handoverTurn: async () => { throw new Error("Keine Übergabe erwartet"); } };
  return { dir, fake, session, sessionsFile, calls, sideEffects, distill, task, resume, getEngine,
    quota: (): SwitchState => ({ version: 1, counters: [], blocks: [{ engine: "agy", cause: "limit",
      agy: currentAgyUsageBinding(), window: "scoped:neon:300", models: [session.model],
      since: new Date().toISOString(), until: new Date(Date.now() + 60_000).toISOString(), resetKnown: true }] }),
    rows(table: "costs" | "engine_runs"): Record<string, unknown>[] {
      if (!existsSync(process.env.BUDGET_DB_PATH!)) return [];
      const db = new Database(process.env.BUDGET_DB_PATH!, { readonly: true });
      try {
        if (!db.query("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(table)) return [];
        return db.query(`SELECT * FROM ${table}`).all() as Record<string, unknown>[];
      } finally { db.close(); }
    },
    block: () => blockAgyBinding(resolveAgyAuth(), join(dir, "data", "agy-access")),
    reply: (text = "NONE") => fake.next({ events: [ag.init(session.engineSessionId),
      ag.step(text, session.engineSessionId, 1, "DONE", { input_tokens: 100, cache_read_tokens: 0, output_tokens: 10 }),
      ag.result(text, session.engineSessionId)] }),
    restore() {
      fake.restore(); scene?.restore(); setSessionsFileForTests(null);
      for (const name of names) { if (saved[name] === undefined) delete process.env[name]; else process.env[name] = saved[name]; }
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
