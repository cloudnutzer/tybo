import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { conversationHasForeign, observeConversation, setConversationOriginFileForTests } from "../src/lib/conversation-origin";
import { processTurnIntents, type IntentGateDeps } from "../src/lib/intent-gate";
import { getSessionsForKey, recordSessionTurn, resetSession, resetSessionOrThrow, sessionEpoch, SESSION_IDLE_MS, setSessionsFileForTests, takeExpiredSession } from "../src/lib/session-manager";
import { distillSession, setPendingReviewsFileForTests, setReviewNotifier } from "../src/lib/session-distill";
import { runJsonTurn, type ChatTurnDeps } from "../src/lib/chat-turn";
import type { TurnTools } from "../src/lib/turn-tools";

const KEY = "topic:123:7";
const target = { chatId: "123", topicId: 7, origin: "Test" };
const own = { uses: [] };
const foreign = { uses: [{ name: "WebFetch" }] };
let dir: string;
let applied: string[];
let staged: string[];
let gate: Partial<IntentGateDeps>;
const oldMode = process.env.SESSION_MODE;
const oldAuto = process.env.DISTILL_AUTO_APPLY;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "tybo-origin-"));
  setConversationOriginFileForTests(join(dir, "origin.json"));
  setSessionsFileForTests(join(dir, "sessions.json"));
  setPendingReviewsFileForTests(join(dir, "reviews.json"));
  applied = []; staged = [];
  gate = { processIntents: async text => { applied.push(text); },
    stageMemoryReview: async proposal => { staged.push(proposal.header); return "vorschlag"; }, log() {} };
});
afterEach(() => {
  setConversationOriginFileForTests(); setSessionsFileForTests(null); setPendingReviewsFileForTests(null); setReviewNotifier(null);
  if (oldMode === undefined) delete process.env.SESSION_MODE; else process.env.SESSION_MODE = oldMode;
  if (oldAuto === undefined) delete process.env.DISTILL_AUTO_APPLY; else process.env.DISTILL_AUTO_APPLY = oldAuto;
  rmSync(dir, { recursive: true, force: true });
});

test.each(["resume", ""])("WebFetch ohne Tags, Folgeturn, Motorwechsel und /new mit SESSION_MODE=%s", async mode => {
  process.env.SESSION_MODE = mode;
  expect(await processTurnIntents("Seite gelesen", foreign, target, gate)).toBe("none");
  expect(await processTurnIntents("[REMEMBER: A]", own, target, gate)).toBe("staged");
  await resetSession(KEY, "general");
  await resetSession(KEY, undefined, { preserveHandover: true });
  expect(await processTurnIntents("[REMEMBER: B]", own, target, gate)).toBe("staged");
  expect(staged[1]).toContain("Gespräch hat zuvor fremde Inhalte gesehen");
  expect(staged[1]).toContain("/new");
  expect(await processTurnIntents("[REMEMBER: anderes Topic]", own, { ...target, topicId: 8 }, gate)).toBe("applied");
  await resetSession(KEY);
  expect(await processTurnIntents("[REMEMBER: neu]", own, target, gate)).toBe("applied");
  expect(applied).toEqual(["[REMEMBER: anderes Topic]", "[REMEMBER: neu]"]);
});

test.each(["Foto", "hochgeladene Datei", "Video", "Job-Bericht"])("%s markiert ohne Tags auch den Folgeturn", async foreignInput => {
  await processTurnIntents("Gelesen", own, { ...target, foreignInput }, gate);
  expect(await processTurnIntents("[REMEMBER: später]", own, target, gate)).toBe("staged");
});

test("lokale Datei bleibt eigen, Herkunft überlebt erneutes Lesen der Ablage", async () => {
  expect(await processTurnIntents("[REMEMBER: lokal]", { uses: [{ name: "Read", path: "/etc/hosts" }] }, target, gate)).toBe("applied");
  await processTurnIntents("Gelesen", foreign, target, gate);
  setConversationOriginFileForTests(join(dir, "origin.json"));
  expect(await processTurnIntents("[REMEMBER: später]", own, target, gate)).toBe("staged");
  expect(JSON.parse(readFileSync(join(dir, "origin.json"), "utf8"))[KEY].foreignSeen).toBe(true);
});

test("Leerlauf erneuert die Herkunft, ein verspäteter Turn nach /new setzt sie nicht zurück", async () => {
  const epoch = sessionEpoch(KEY);
  await observeConversation(KEY, true, epoch, true, Date.now() - SESSION_IDLE_MS - 1);
  expect(await processTurnIntents("[REMEMBER: frisch]", own, target, gate)).toBe("applied");
  await resetSession(KEY);
  expect(await processTurnIntents("[REMEMBER: veraltet]", { ...foreign, conversationEpoch: epoch }, target, gate)).toBe("staged");
  expect(await conversationHasForeign(KEY)).toBe(false);
  expect(await processTurnIntents("[REMEMBER: neu]", own, target, gate)).toBe("applied");
});

test.each(["{", "[]", '{"topic:123:7":{"foreignSeen":"nein","lastActivity":1}}'])("unlesbare Herkunft gibt kein direktes Schreiben frei: %s", async text => {
  writeFileSync(join(dir, "origin.json"), text);
  expect(await processTurnIntents("[REMEMBER: A]", own, target, gate)).toBe("staged");
  expect(applied).toEqual([]);
});

test("Lesefehler eines alten Turns markiert das neue Gespräch nicht", async () => {
  const epoch = sessionEpoch(KEY);
  await resetSession(KEY);
  writeFileSync(join(dir, "origin.json"), "{");
  expect(await observeConversation(KEY, true, epoch)).toBe(true);
  writeFileSync(join(dir, "origin.json"), "{}");
  expect(await conversationHasForeign(KEY)).toBe(false);
});

test.each([false, true])("fehlgeschlagenes /new behält die fremde Herkunft, strenger Reset=%s", async strict => {
  await observeConversation(KEY, true);
  await recordSessionTurn(KEY, "general", "test", "claude", "alte-session");
  rmSync(join(dir, "sessions.json"));
  mkdirSync(join(dir, "sessions.json"));
  if (strict) await expect(resetSessionOrThrow(KEY)).rejects.toThrow();
  else await resetSession(KEY);
  expect(await processTurnIntents("[REMEMBER: noch alter Kontext]", own, target, gate)).toBe("staged");
});

test("Session wird neu aufgebaut und entnommen, Herkunft bleibt im Destillat nach /new", async () => {
  await observeConversation(KEY, true);
  await recordSessionTurn(KEY, "general", "test", "claude", "alte-session");
  await recordSessionTurn(KEY, "general", "test", "claude", "alte-session");
  const old = await takeExpiredSession(KEY, "general", "test", "codex");
  expect(old?.foreignSeen).toBe(true);
  expect(await getSessionsForKey(KEY)).toEqual([]);
  await resetSession(KEY);
  process.env.DISTILL_AUTO_APPLY = "true";
  setReviewNotifier(async proposal => { staged.push(proposal.text); });
  await distillSession(old!, {
    callAux: async () => ({ text: "[REMEMBER: aus alter Session]", isError: false }),
    processIntents: async () => { throw new Error("Fremdes Destillat darf nie direkt schreiben"); },
    getSettings: () => ({}),
  });
  expect(staged).toHaveLength(1);
  expect(staged[0]).toContain("aus alter Session");
});

for (const foreignInput of [undefined, "Foto", "hochgeladene Datei"]) {
test.each([false, true])(`Chat-Kern markiert ${foreignInput ?? "WebFetch"} ohne Abschluss, auch nach Zeitlimit=%s`, async timedOut => {
  let reported: TurnTools | undefined;
  const tools = foreignInput ? own : foreign;
  const deps: Partial<ChatTurnDeps> = {
    getSettings: () => ({}), getAgentConfig: () => ({ model: "test" }) as any,
    isSessionModeEnabled: () => false,
    buildPromptContext: async () => ({ fullPrompt: "Test", fallbackContext: "" }),
    getEngine: () => ({ id: "codex", describe: () => "Test", run: async () => ({
      engine: "codex", text: timedOut ? "" : "Gelesen", isError: timedOut, timedOut, tools,
    }) }),
    log: async () => {}, reportSecrets: () => [],
  };
  await runJsonTurn({ userMessage: "Test", chatId: "123", topicId: 7, agentName: "general", engine: "codex",
    foreignInput, sink: { progress() {} }, onTools: tools => { reported = tools; }, deps });
  expect(reported?.uses).toEqual(tools.uses);
  expect(await processTurnIntents("[REMEMBER: nach dem Lesen]", own, target, gate)).toBe("staged");
});
}


test.each(["kein Motor", "Motorfehler"])("%s: Werkzeugliste der Ersatzstufe erreicht das Tor", async route => {
  let reported: TurnTools | undefined;
  const fallbackTools: TurnTools = { uses: [{ name: "firecrawl_search", source: "fallback" }] };
  const deps: Partial<ChatTurnDeps> = {
    getSettings: () => ({}), getAgentConfig: () => ({ model: "test" }) as any,
    isSessionModeEnabled: () => false,
    buildPromptContext: async () => ({ fullPrompt: "Test", fallbackContext: "Kontext" }),
    resolveEngine: async () => ({ kind: "none", order: [], ready: {}, claudeReady: false }) as any,
    getEngine: () => ({ id: "codex", describe: () => "Test", run: async () => ({ engine: "codex", text: "Fehler", isError: true, tools: own }) }),
    runFallbackChain: async req => { await req.onTools?.(fallbackTools); return { text: "Gelesen", source: "ollama", tools: fallbackTools }; },
    log: async () => {}, reportSecrets: () => [],
  };
  await runJsonTurn({ userMessage: "Test", chatId: "123", topicId: 7, agentName: "general",
    ...(route === "Motorfehler" ? { engine: "codex" as const } : {}),
    sink: { progress() {} }, onTools: tools => { reported = tools; }, deps });
  expect(reported).toMatchObject(fallbackTools);
  expect(await processTurnIntents("[REMEMBER: Fund]", own, target, gate)).toBe("staged");
});
