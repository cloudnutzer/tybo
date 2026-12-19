import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { finalizeClaudeSession, prepareClaudeCall, runJsonTurn, type ChatTurnDeps } from "../src/lib/chat-turn";
import { getResumableSession, getSessionsForKey, recordSessionTurn, resetSession, setSessionsFileForTests, takeExpiredSession,
  takeHandover, SESSION_IDLE_MS, type BotSession } from "../src/lib/session-manager";
import { resolveSessionMaxContextTokens, sessionMaxContextTokens, setSessionContextWarnForTests } from "../src/lib/session-context";
import { buildPromptContext, type PromptSources } from "../src/lib/prompt-builder";
import { countResumableSessions } from "../src/web/status";
import { createBotStatus } from "../src/web/bot-status";
import { isolateShellEnv } from "./shell-env";
import type { EngineRequest, EngineResult } from "../src/lib/engines/types";
import { createChoice, getChoice, setChoicesFileForTests } from "../src/lib/choices";
import { jobDir, readStatus, writeStatus, type JobStatus } from "../src/lib/jobs/store";
import { handoverThread } from "./handover-fixture";
import { resumeMacTask } from "../src/lib/task-resume";

isolateShellEnv({ SESSION_MAX_CONTEXT_TOKENS: undefined });
const CHAT = "web:kontext-test";
const KEY = CHAT;
const MODEL = "test-modell";
let dir: string;
let file: string;
let old: BotSession;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "tybo-context-"));
  file = join(dir, "sessions.json");
  setSessionsFileForTests(file);
  setChoicesFileForTests(join(dir, "choices.json"));
  old = { key: `${KEY}:general`, agentName: "general", engine: "claude", engineSessionId: "alt", model: MODEL,
    startedAt: Date.now() - 600000, lastActivity: Date.now() - 1000, messageCount: 6, lastRequestContextTokens: 210000 };
});
afterEach(async () => {
  setSessionsFileForTests(null);
  setChoicesFileForTests(null);
  setSessionContextWarnForTests(null);
  await rm(dir, { recursive: true, force: true });
});
async function seed(extra: Partial<BotSession> = {}) {
  await writeFile(file, JSON.stringify({ [old.key]: { ...old, ...extra } }));
  setSessionsFileForTests(file);
}
const resumable = () => getResumableSession(KEY, "general", MODEL, "claude");
const take = () => takeExpiredSession(KEY, "general", MODEL, "claude");
const count = async () => countResumableSessions(await getSessionsForKey(KEY), {
  sessionMode: true, idleMs: SESSION_IDLE_MS, maxContextTokens: sessionMaxContextTokens(),
  engineFor: () => "claude", modelFor: () => MODEL, now: Date.now(),
});

function harness(reply: (request: EngineRequest) => Promise<Partial<EngineResult>> = async () => ({})) {
  const calls: EngineRequest[] = [], distilled: BotSession[] = [], notices: string[] = [];
  const threadReads: unknown[] = [];
  const sources: PromptSources = {
    topicPurposes: () => ({}), topicName: async () => undefined, searchScope: () => "chat", ownChatIds: () => [],
    agent: () => undefined, overrides: () => "", consultation: () => "", profile: async () => "", core: async () => "",
    memory: async () => "", knowledge: async () => "", followUpKnowledge: async () => [], claudeNotes: async () => "",
    agyRules: async () => "", buildFolder: () => "", recentIds: async () => [], similar: async () => [], memorySince: async () => "",
    followUp: async () => ({ messages: [], facts: [] }), now: () => new Date(), timeZone: () => "UTC",
    openThreads: async (chatId, topicId) => {
      threadReads.push({ chatId, topicId });
      return [handoverThread(old.startedAt)];
    },
    recent: async (_chat, limit) => Array.from({ length: 32 }, (_, i) => ({
      chat_id: CHAT, role: i % 2 ? "assistant" as const : "user" as const,
      content: `Gesprächsbeitrag ${i}!`, created_at: new Date(old.startedAt + (i - 3) * 1000).toISOString(),
    })).slice(-limit),
  };
  const deps: Partial<ChatTurnDeps> = {
    isSessionModeEnabled: () => true, buildPromptContext: opts => buildPromptContext(opts, sources),
    buildResumePrompt: async () => "fortsetzen", shouldDistill: () => true,
    distillSession: async session => { distilled.push(session); },
    getAgentConfig: () => ({ model: MODEL }) as ReturnType<ChatTurnDeps["getAgentConfig"]>, getSettings: () => ({}),
    log: async () => {}, reportSecrets: () => [], setTimer: () => 0, clearTimer: () => {},
    getEngine: id => ({ id, describe: () => id, run: async request => {
      calls.push(request);
      return { engine: id, text: "fertig", isError: false, sessionId: "neu", ...await reply(request) };
    } }), runFallbackChain: async () => ({ text: "Ersatz", source: "none" }),
  };
  const turn = () => runJsonTurn({ userMessage: "weiter", chatId: CHAT, agentName: "general", engine: "claude",
    sink: { progress() {}, notice: text => { notices.push(text); } }, deps });
  return { deps, turn, calls, distilled, notices, threadReads, sources };
}

describe("Einstellung zur Laufzeit", () => {
  test("Vorgabe 200000, nur ganze Zahlen ab 0, ungültig ist niemals aus", () => {
    for (const raw of [undefined, "", "  "]) expect(resolveSessionMaxContextTokens(raw)).toEqual({ maxTokens: 200000, invalid: false });
    for (const raw of ["-1", "1,5", "1.5", "200.000", "Text", "Infinity", "1e5", "9007199254740992"]) {
      expect(resolveSessionMaxContextTokens(raw)).toEqual({ maxTokens: 200000, invalid: true });
    }
    for (const raw of ["0", "60000", " 200000 "]) expect(resolveSessionMaxContextTokens(raw)).toEqual({ maxTokens: Number(raw), invalid: false });
  });
  test("Warnung einmal je Prozess, ohne Wert; Änderungen nach Import greifen", () => {
    const warnings: string[] = [];
    setSessionContextWarnForTests(line => { warnings.push(line); });
    for (const raw of ["privater-ungültiger-wert", "anderer-ungültiger-wert"]) {
      process.env.SESSION_MAX_CONTEXT_TOKENS = raw;
      expect(sessionMaxContextTokens()).toBe(200000);
    }
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).not.toContain("privater");
    expect(warnings[0]).not.toContain("anderer");
    process.env.SESSION_MAX_CONTEXT_TOKENS = "0";
    expect(sessionMaxContextTokens()).toBe(0);
  });
});

describe("dieselbe Wechselregel für Fortsetzung, Entnahme und Status", () => {
  test.each([0, 199999, 200000, 200001, undefined])("Kontext %s", async value => {
    await seed({ lastRequestContextTokens: value });
    const exceeds = value !== undefined && value > 200000;
    expect(!!await resumable()).toBe(!exceeds);
    expect(await count()).toBe(exceeds ? 0 : 1);
    expect((await take())?.expirationReason).toBe(exceeds ? "context" : undefined);
    expect((await getSessionsForKey(KEY)).length).toBe(exceeds ? 0 : 1);
    expect(await take()).toBeUndefined();
  });
  test("0 deaktiviert, ungültig nutzt Vorgabe, Leerlauf bleibt maßgeblich", async () => {
    await seed();
    process.env.SESSION_MAX_CONTEXT_TOKENS = "0";
    expect(await count()).toBe(1);
    expect(await resumable()).toBeDefined();
    expect(await take()).toBeUndefined();
    process.env.SESSION_MAX_CONTEXT_TOKENS = "-1";
    expect(await count()).toBe(0);
    expect(await resumable()).toBeUndefined();
    expect((await take())?.expirationReason).toBe("context");
    await seed({ lastActivity: Date.now() - SESSION_IDLE_MS - 1000 });
    expect((await take())?.expirationReason).toBeUndefined();
  });
  test("kein anderer Motor nutzt Turnverbrauch als Kontextgrenze", async () => {
    for (const engine of ["codex", "opencode", "api", "agy"] as const) {
      const session = { ...old, engine, lastRequestContextTokens: undefined };
      expect(countResumableSessions([session], { sessionMode: true, idleMs: SESSION_IDLE_MS,
        engineFor: () => engine, modelFor: () => MODEL, now: Date.now() })).toBe(1);
      // agy braucht zusätzlich seine bestehende gültige Bindung, unabhängig von der Kontextregel.
      if (engine === "agy") continue;
      await seed(session);
      expect(await getResumableSession(KEY, "general", MODEL, engine)).toBeDefined();
      expect(await takeExpiredSession(KEY, "general", MODEL, engine)).toBeUndefined();
    }
  });
  test("Statusadapter liest die Grenze bei jedem Aufruf", async () => {
    await seed();
    const env = { SESSION_MAX_CONTEXT_TOKENS: "0" };
    const status = createBotStatus(env, { listSessions: () => getSessionsForKey(KEY), sessionMode: () => true,
      modelFor: () => MODEL, engineFor: () => "claude", gitHead: async () => "abc1234", readPackageJson: () => '{"version":"test"}' });
    expect((await status.sessions())?.resumable).toBe(1);
    env.SESSION_MAX_CONTEXT_TOKENS = "200000";
    expect((await status.sessions())?.resumable).toBe(0);
  });
});

test("volle Übergabe seit Sessionbeginn, Destillat nebenläufig und Notiz nach Neustart lesbar", async () => {
  await seed();
  const h = harness();
  // Ein nicht endendes Destillat hält den Prompt nicht auf.
  h.deps.distillSession = async session => { h.distilled.push(session); await new Promise(() => {}); };
  const prepared = await prepareClaudeCall("weiter", CHAT, "general", undefined, MODEL, h.deps);
  expect(prepared.resumeId).toBeUndefined();
  expect(prepared.expiredSession?.expirationReason).toBe("context");
  expect(prepared.fullPrompt).toContain("Kontextgrenze erreicht");
  expect(prepared.fullPrompt).toContain("Gesprächsbeitrag 2!");
  expect(prepared.fullPrompt).toContain("Gesprächsbeitrag 31!");
  expect(prepared.fullPrompt).not.toContain("Gesprächsbeitrag 1!");
  expect(h.distilled).toHaveLength(1);
  expect(h.distilled[0].engineSessionId).toBe("alt");
  setSessionsFileForTests(file);
  expect(await takeHandover(KEY, "general", { preserveUntilRecorded: true })).toMatchObject({ reason: "context", since: old.startedAt });
  const again = await prepareClaudeCall("weiter", CHAT, "general", undefined, MODEL, h.deps);
  expect(again.fullPrompt).toContain("Gesprächsbeitrag 2!");
  expect(h.distilled).toHaveLength(1);
});

test("ein laufender Turn läuft zu Ende; erst der nächste wechselt, Zahlen im Log", async () => {
  await seed({ lastRequestContextTokens: 190000 });
  const log = spyOn(console, "info").mockImplementation(() => {});
  try {
    const h = harness(async request => {
      expect(h.distilled.length).toBe(request.resumeSessionId ? 0 : 1);
      return { sessionId: request.resumeSessionId ?? "neu", firstRequestContextTokens: 190000, lastRequestContextTokens: 210000 };
    });
    await h.turn();
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0].resumeSessionId).toBe("alt");
    expect(h.threadReads).toHaveLength(0);
    expect((await getSessionsForKey(KEY))[0].engineSessionId).toBe("alt");
    await h.turn();
    expect(h.calls).toHaveLength(2);
    expect(h.calls[1].resumeSessionId).toBeUndefined();
    expect(h.calls[1].prompt).toContain("## OPEN THREADS");
    expect(h.calls[1].prompt).toContain("Nr. 42 | Status: offen | Thema: Gartenweg");
    expect(h.calls[1].prompt).toContain("Alter: 24 Stunden");
    expect(h.threadReads).toEqual([{ chatId: CHAT, topicId: undefined }]);
    expect((await getSessionsForKey(KEY))[0].engineSessionId).toBe("neu");
    const lines = log.mock.calls.map(args => String(args[0])).filter(line => line.startsWith("[session-context"));
    expect(lines).toHaveLength(3);
    expect(lines.every(line => /^\[session-context(?:-switch)?\](?: [a-z]+=[0-9]+)+$/.test(line))).toBe(true);
    expect(lines[0]).toContain("first=190000 last=210000 resumed=1");
    expect(lines[0]).toContain("attempt=1 max=200000");
    expect(lines[1]).toContain("last=210000 max=200000");
  } finally { log.mockRestore(); }
});

test("nach Zeitlimit genau ein Aufschub, auch nach Neustart und erfolglosem Versuch", async () => {
  await seed();
  const h = harness(async () => ({ isError: true, aborted: true, text: "" }));
  await finalizeClaudeSession(KEY, "general", { engine: "claude", sessionId: "alt", timedOut: true,
    lastRequestContextTokens: 220000 }, undefined, MODEL, h.deps);
  setSessionsFileForTests(file);
  expect(await count()).toBe(1);
  await h.turn();
  expect(h.calls[0].resumeSessionId).toBe("alt");
  expect(await count()).toBe(0);
  await h.turn();
  expect(h.calls[1].resumeSessionId).toBeUndefined();
  expect(h.distilled).toHaveLength(1);
});

test("CLI-Verdichtung unter die Schwelle verhindert den nächsten Wechsel", async () => {
  await seed({ lastRequestContextTokens: 190000 });
  const h = harness(async () => ({ sessionId: "alt", lastRequestContextTokens: 40000 }));
  await h.turn();
  await h.turn();
  expect(h.calls.every(call => call.resumeSessionId === "alt")).toBe(true);
  expect(h.distilled).toHaveLength(0);
  expect(JSON.parse(await readFile(file, "utf8"))[old.key].lastRequestContextTokens).toBe(40000);
});

const NOTICE = "Neue Session, die Übergabe aus der alten ist dabei.";

describe("Kanalhinweis genau bei der Entnahme", () => {
  test.each(["stop", "fallback"])("keine Wiederholung nach %s, Übergabe bleibt bis zur neuen Session", async kind => {
    await seed();
    let runs = 0;
    const h = harness(async () => ++runs === 1 ? { isError: true, text: "", ...(kind === "stop" ? { aborted: true } : {}) }
      : { lastRequestContextTokens: 40000 });
    await h.turn();
    expect(h.notices.filter(line => line === NOTICE)).toHaveLength(1);
    expect(await takeHandover(KEY, "general", { preserveUntilRecorded: true })).toBeDefined();
    await h.turn();
    expect(h.notices.filter(line => line === NOTICE)).toHaveLength(1);
    expect(h.calls[1].prompt).toContain("Gesprächsbeitrag 2!");
    expect(await takeHandover(KEY, "general", { preserveUntilRecorded: true })).toBeUndefined();
    await h.turn();
    expect(h.notices.filter(line => line === NOTICE)).toHaveLength(1);
  });

  test.each(["new", "idle", "engine", "model", "off"])("kein Schwellenhinweis bei %s", async reason => {
    await seed({ ...(reason === "idle" ? { lastActivity: Date.now() - SESSION_IDLE_MS - 1000 } : {}),
      ...(reason === "engine" ? { engine: "codex" } : {}),
      ...(reason === "model" ? { model: "anderes-modell", lastRequestContextTokens: 190000 } : {}) });
    if (reason === "new") await resetSession(KEY);
    if (reason === "off") process.env.SESSION_MAX_CONTEXT_TOKENS = "0";
    const h = harness();
    await h.turn();
    expect(h.notices).not.toContain(NOTICE);
  });

  test("ein Hinweis vor jedem tatsächlichen Wechsel", async () => {
    await seed();
    const order: string[] = [];
    const h = harness(async () => { order.push("Motor"); return { lastRequestContextTokens: 210000 }; });
    const turn = () => runJsonTurn({ userMessage: "weiter", chatId: CHAT, agentName: "general", engine: "claude", deps: h.deps,
      sink: { progress() {}, notice: text => { order.push(text); } } });
    await turn();
    await turn();
    expect(order).toEqual([NOTICE, "Motor", NOTICE, "Motor"]);
  });
});

test("offene Knopffrage und laufender Job bleiben im Gespräch, alte Antwort überschreibt den neuen Zeiger nicht", async () => {
  await seed();
  const question = await createChoice({ kind: "ask", conversation: { type: "web", conversationId: "kontext-test" },
    text: "Variante A?", options: [{ key: "ja", label: "Ja" }], ref: "frage-alt" });
  const job: JobStatus = { version: 1, id: "20261202-120000-abc934", title: "Beispielauftrag", createdAt: new Date().toISOString(),
    phase: "running", maxHours: 1, fullAccess: false, target: { chatId: CHAT }, sessionId: "eigene-job-session" };
  await mkdir(jobDir(dir, job.id), { recursive: true });
  await writeStatus(dir, job);
  const h = harness(async request => ({ sessionId: request.resumeSessionId ?? "neu" }));
  await h.turn();
  expect(await getChoice(question.id)).toEqual(question);
  expect(await readStatus(dir, job.id)).toEqual(job);
  const pointer = await getSessionsForKey(KEY);
  expect(pointer[0].engineSessionId).toBe("neu");
  const finalized: string[] = [];
  const answered = await resumeMacTask({ chat_id: CHAT, session_id: "alt",
    metadata: { engine: "claude", agent_name: "general", model: MODEL } }, CHAT, "Ja", {
    isSessionModeEnabled: () => true, getEngine: h.deps.getEngine, getSettings: () => ({}),
    resolveModel: () => MODEL, resolveEffort: () => undefined, allowedTools: () => undefined,
    cwd: dir, scheduleClaudeUsageAfterChat: () => {},
    finalizeClaudeSession: async (...args) => { finalized.push(args[2].sessionId!); return finalizeClaudeSession(...args); },
  }, "web");
  expect(answered).toMatchObject({ status: "done", via: "resume", resumeId: "alt" });
  expect(h.calls.at(-1)?.resumeSessionId).toBe("alt");
  expect(finalized).toEqual([]);
  expect(await getSessionsForKey(KEY)).toEqual(pointer);
  expect(await readStatus(dir, job.id)).toEqual(job);
});


test.each(["new", "idle", "session-off"])("keine Fadenabfrage bei %s", async reason => {
  await seed({ ...(reason === "idle" ? { lastActivity: Date.now() - SESSION_IDLE_MS - 1000 } : {}) });
  if (reason === "new") await resetSession(KEY);
  const h = harness();
  if (reason === "session-off") h.deps.isSessionModeEnabled = () => false;
  await h.turn();
  expect(h.threadReads).toHaveLength(0);
  expect(h.calls[0].prompt).not.toContain("OPEN THREADS");
});


test.each(["synchron", "asynchron"])("Fadenquelle scheitert %s: Turn antwortet mit übrigem Prompt", async kind => {
  await seed();
  const h = harness();
  const broken = () => { throw new Error("Synthetischer Fadenfehler"); };
  h.sources.openThreads = kind === "synchron" ? broken : async () => broken();
  expect(await h.turn()).toBe("fertig");
  expect(h.calls).toHaveLength(1);
  expect(h.calls[0].prompt).toContain("Gesprächsbeitrag 31!");
  expect(h.calls[0].prompt).not.toContain("OPEN THREADS");
  expect(h.calls[0].prompt).not.toContain("Synthetischer Fadenfehler");
});
