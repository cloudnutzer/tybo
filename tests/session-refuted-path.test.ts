import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { userRefutedHelpPath } from "../src/lib/session-refuted-path";
import { distillSession, setPendingReviewsFileForTests, setReviewNotifier, shouldDistill } from "../src/lib/session-distill";
import { getSessionsForKey, normalizeSession, recordSessionTurn, resetSession, resetSessionOrThrow, setSessionsFileForTests, type BotSession } from "../src/lib/session-manager";
import { finalizeClaudeSession, prepareClaudeCall, runJsonTurn, type ChatTurnDeps } from "../src/lib/chat-turn";
import type { EngineId, EngineResult } from "../src/lib/engines";
import { createIdleSessionDistiller } from "../src/lib/session-idle-distill";
import { parseMemoryIntents } from "../src/lib/memory/intents";
import { createTelegramSessionReset } from "../src/lib/commands/telegram";
import { createConversationSessionReset } from "../src/web/session-reset";

const KEY = "dm:824";
let dir: string;
let file: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "tybo-refuted-"));
  file = join(dir, "sessions.json");
  setSessionsFileForTests(file);
});
afterEach(async () => {
  setReviewNotifier(null);
  setPendingReviewsFileForTests(null);
  setSessionsFileForTests(null);
  await rm(dir, { recursive: true, force: true });
});
const stored = async () => (await getSessionsForKey(KEY))[0];
const record = (id = "session", refuted?: boolean) => recordSessionTurn(KEY, "general", "test", "claude", id, undefined, undefined, undefined, undefined, refuted);

test.each([
  "Das habe ich nicht", "habe ich nicht", "hab ich nicht", "FINDE NICHTS", "finde ich nicht", "geht nicht",
  "gibt es nicht.", "I can't find this", "I can’t find this", "cannot find", "It doesn't exist", "It doesn’t work", "does not exist",
])("Muster im Nutzertext: %s", text => expect(userRefutedHelpPath(text)).toBe(true));

test.each(["Danke", "Ich habe es gefunden", "nicht schlecht", "can't finder", "ausgeht nicht", ""])(
  "ohne Muster: %s", text => expect(userRefutedHelpPath(text)).toBe(false),
);
test.each([
  '<job-bericht id="a">habe ich nicht</job-bericht>', "Du (Web): geht nicht", "Du (Terminal): can't find",
  "[Image attached: /tmp/geht nicht.jpg]\n(asset: gibt es nicht)\n\nUser says: Was zeigt das?",
  "[User sent a document saved at: /tmp/a.pdf, filename: habe ich nicht.pdf]\n\nUser sent a document: habe ich nicht.pdf",
  "[Image attached: /tmp/geht nicht.jpg]",
])("Bericht, Spiegel oder Medien-Vorspann zählt nie: %s", text => expect(userRefutedHelpPath(text)).toBe(false));

test("Bildunterschrift und eigenes Transkript zählen, Job-Kennzeichnung nie", () => {
  expect(userRefutedHelpPath("[Image attached: /tmp/bild.jpg]\n\nUser says: Habe ich nicht", "Foto")).toBe(true);
  expect(userRefutedHelpPath("[Voice message transcription]: Ich finde nichts")).toBe(true);
  expect(userRefutedHelpPath("Habe ich nicht", "Job-Bericht")).toBe(false);
});

test("ohne Merker sechs Turns, mit Merker mindestens zwei; Session-ID bleibt Pflicht", () => {
  const s = { engineSessionId: "session" } as BotSession;
  for (const count of [0, 1, 2, 4, 5, 6, 7]) {
    expect(shouldDistill({ ...s, messageCount: count })).toBe(count >= 6);
    expect(shouldDistill({ ...s, messageCount: count, refutedPathSeen: true })).toBe(count >= 2);
  }
  expect(shouldDistill({ ...s, engineSessionId: undefined, messageCount: 6, refutedPathSeen: true })).toBe(false);
});

test("Merker bleibt über Folgeturn, Knopf-Antwort und Neustart, endet mit neuer Session", async () => {
  await record("session", true);
  await record();
  expect((await stored()).refutedPathSeen).toBe(true);
  setSessionsFileForTests(file);
  expect((await stored()).refutedPathSeen).toBe(true);
  await finalizeClaudeSession(KEY, "general", { engine: "claude", sessionId: "session", text: "Knopf-Antwort" }, undefined, undefined, { isSessionModeEnabled: () => true });
  expect((await stored()).refutedPathSeen).toBe(true);
  await record("neue-session");
  expect((await stored()).refutedPathSeen).toBeUndefined();
  expect(shouldDistill(await stored())).toBe(false);
  await record("neue-session", true);
  await resetSession(KEY);
  await record();
  expect((await stored()).refutedPathSeen).toBeUndefined();
});

test("fehlender oder ungültiger Altmerker gibt keine Ausnahme frei", async () => {
  await record();
  const s = await stored();
  for (const raw of [undefined, false, "true", 1]) {
    expect(normalizeSession({ ...s, refutedPathSeen: raw } as BotSession).refutedPathSeen).toBeUndefined();
  }
});

function refutedTurnDeps(engine: EngineId = "claude", result: Partial<EngineResult> = {}): Partial<ChatTurnDeps> {
  return {
    getEngine: () => ({ id: engine, describe: () => "Attrappe", run: async request => ({ engine, text: "Antwort", isError: false, sessionId: request.resumeSessionId ?? "session", ...result }) }),
    isSessionModeEnabled: () => true,
    buildPromptContext: async () => ({ fullPrompt: "Prompt", fallbackContext: "" }),
    buildResumePrompt: async () => "Folgenachricht",
    getAgentConfig: () => ({ model: "test" }) as ReturnType<ChatTurnDeps["getAgentConfig"]>,
    getSettings: () => ({}),
    runFallbackChain: async () => ({ text: "Ersatz", source: "none" }),
    log: async () => {},
  };
}

test.each(["claude", "codex", "opencode", "api"] as const)("echter Chat-Kern %s speichert nur den Merker, keinen Nutzertext", async engine => {
  for (const userMessage of ["Hilfe", "habe ich nicht", "Noch ein Versuch", "habe ich nicht"]) {
    await runJsonTurn({ userMessage, chatId: "824", agentName: "general", engine,
      sink: { progress() {}, notice() {}, start() {}, finish() {} }, deps: refutedTurnDeps(engine) });
  }
  const s = await stored();
  expect(s.messageCount).toBe(4);
  expect(s.refutedPathSeen).toBe(true);
  expect(shouldDistill(s)).toBe(true);
  expect(JSON.stringify(s)).not.toContain("habe ich nicht");
});

test.each([
  ["<job-bericht>geht nicht</job-bericht>", "Job-Bericht"],
  ["Du (Web): habe ich nicht", undefined],
  ["[Image attached: /tmp/geht nicht.jpg]\n\nUser says: User sent a photo. Describe and respond to it.", "Foto"],
])("Chat-Kern setzt aus fremdem Text keinen Merker: %s", async (userMessage, foreignInput) => {
  await runJsonTurn({ userMessage, foreignInput, chatId: "824", agentName: "general", engine: "claude",
    sink: { progress() {}, notice() {}, start() {}, finish() {} }, deps: refutedTurnDeps() });
  expect((await stored()).refutedPathSeen).toBeUndefined();
});

test("abgebrochener Turn speichert keinen Merker", async () => {
  await record();
  await runJsonTurn({ userMessage: "habe ich nicht", chatId: "824", agentName: "general", engine: "claude",
    sink: { progress() {}, notice() {}, start() {}, finish() {} }, deps: refutedTurnDeps("claude", { aborted: true, text: "" }) });
  expect((await stored()).refutedPathSeen).toBeUndefined();
});

test("#818: vier Turns, zweimal habe ich nicht, 19 Stunden still, genau ein KNOWLEDGE-Vorschlag", async () => {
  const deps = refutedTurnDeps();
  for (const userMessage of ["Hilfe zur Suche auf Atlas Tablet OS 4", "habe ich nicht", "Wo sonst?", "habe ich nicht"]) {
    await runJsonTurn({ userMessage, chatId: "824", agentName: "general", engine: "claude",
      sink: { progress() {}, notice() {}, start() {}, finish() {} }, deps });
  }
  const before = await stored();
  expect(before.messageCount).toBe(4);
  expect(before.refutedPathSeen).toBe(true);
  let now = Date.parse("2026-11-25T12:00:00Z");
  await writeFile(file, JSON.stringify({ [before.key]: { ...before, lastActivity: now - 19 * 3_600_000 } }));
  setSessionsFileForTests(file);
  const proposals: unknown[] = [];
  const reviewsFile = join(dir, "reviews.json");
  setPendingReviewsFileForTests(reviewsFile);
  setReviewNotifier(async p => { proposals.push(p); });
  let modelCalls = 0;
  const tags = "[KNOWLEDGE: reference | Suche Atlas Tablet OS 4 | Ohne Lösung; 2026-11-24: beide vorgeschlagenen Schalter fehlen.]";
  const runner = createIdleSessionDistiller({ now: () => now, env: () => ({ SESSION_MODE: "resume" }),
    conversationGone: async () => false, blocked: () => false,
    distill: s => distillSession(s, {
      getSettings: () => ({}),
      callAux: async (_purpose, prompt, options) => {
        modelCalls++;
        expect(prompt).toContain("Hilfe-Gespraeche ohne Loesung");
        expect(options?.resumeSessionId).toBe(before.engineSessionId);
        return { text: tags, isError: false };
      },
      processIntents: async () => { throw new Error("Vorschlag darf nicht direkt schreiben"); },
    }, { requireNotifier: true }),
  });
  expect(await runner.tick()).toBe(1);
  expect(proposals).toHaveLength(1);
  const reviews = Object.values(JSON.parse(await readFile(reviewsFile, "utf8"))) as { tags: string }[];
  expect(reviews).toHaveLength(1);
  expect(reviews[0].tags).toBe(tags);
  expect(parseMemoryIntents(reviews[0].tags)).toEqual([expect.objectContaining({ type: "knowledge", category: "reference" })]);
  expect(await stored()).toBeUndefined();
  now += 3_600_000;
  expect(await runner.tick()).toBe(0);
  expect(modelCalls).toBe(1);
});

test.each(["Telegram /new", "Web-Reset", "nächste Nachricht"])("kurze Ausnahme wirkt auch bei %s", async route => {
  await record("session", true);
  await record();
  await record();
  await record();
  const distilled: BotSession[] = [];
  const distill = async (s: BotSession) => { distilled.push(s); };
  const common = { isActive: () => false, block: () => () => {}, sessionsForKey: getSessionsForKey,
    shouldDistill, distill, sessionModeEnabled: () => true };
  if (route === "Telegram /new") {
    await createTelegramSessionReset(KEY, { ...common, reset: key => resetSession(key) })();
  } else if (route === "Web-Reset") {
    await createConversationSessionReset({ ...common, sessionKey: () => KEY, reset: resetSessionOrThrow })("dm");
  } else {
    // Modellwechsel beendet die alte Session wie Leerlauf bei der nächsten Nachricht.
    await prepareClaudeCall("weiter", "824", "general", undefined, "neues-modell", {
      ...refutedTurnDeps(), shouldDistill, distillSession: distill,
    }, "claude");
  }
  expect(distilled).toHaveLength(1);
  expect(distilled[0]).toMatchObject({ messageCount: 4, refutedPathSeen: true });
  expect(await stored()).toBeUndefined();
});
