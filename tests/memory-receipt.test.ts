import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { processTurnIntents } from "../src/lib/intent-gate";
import { setMemoryFailureNotice, type ProcessedIntents } from "../src/lib/memory";
import { memoryReceiptText } from "../src/lib/memory/receipt";
import { createMemoryChoices } from "../src/lib/memory/choices";
import { sendAndRecord, type OutboxDeps } from "../src/lib/outbox";
import { createTurnFinish } from "../src/lib/turn-finish";
import { createBotChat, type BotChatDeps } from "../src/web/bot-turn";
import { callIntents, callMemoryNotice } from "../src/web/bot-call";
import { createStyle } from "../src/terminal/render";
import { formatMessage } from "../src/terminal/view";
import { renderMarkdown } from "../src/web/markdown";
import { distillSession } from "../src/lib/session-distill";
import type { Message } from "../src/lib/store/types";

const EMPTY: ProcessedIntents = { factsAdded: [], factsRemoved: [], goalsAdded: [], goalsCompleted: [], goalsCancelled: [] };
const ALL: ProcessedIntents = { factsAdded: ["Mag Tee"], factsRemoved: ["alte Vorliebe"], goalsAdded: ["Garten planen"],
  goalsCompleted: ["Aufräumen"], goalsCancelled: ["altes Vorhaben"], knowledgeAdded: ["Pflanzenliste"],
  remindersAdded: [{ text: "Gießen", dueAt: "2030-01-01T10:00:00Z" }] };
const TAGS = "[REMEMBER: Mag Tee] [FORGET: alte Vorliebe] [GOAL: Garten planen] [DONE: Aufräumen] [CANCEL: altes Vorhaben] [KNOWLEDGE: reference|Pflanzenliste|Text] [REMIND: morgen 9 Uhr|Gießen]";
const WEB = "0b8f2a3c-1d2e-4f50-8a6b-7c8d9e0f1a2b";
let dir: string;
let steps: string[];
let recorded: Message[];
let displayed: string[];
let noticeArrived: Promise<void>;
let arrived: () => void;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "tybo-receipt-")); steps = []; recorded = []; displayed = [];
  noticeArrived = new Promise(resolve => { arrived = resolve; });
  const outbox: OutboxDeps = { botToken: "123:fake-token", userId: "123", groupId: "-123", outboxDir: dir,
    fetch: async (_url, init) => { steps.push("quittung-telegram"); displayed.push(JSON.parse(String(init.body)).text); arrived(); return new Response("{}"); },
    record: async message => { recorded.push(message); return true; }, log() {}, newId: () => crypto.randomUUID() };
  setMemoryFailureNotice(createMemoryChoices({ sendAndRecord: input => sendAndRecord(input, outbox), dmChatId: () => undefined,
    postWeb: async (id, message) => { expect(id).toBe(WEB); steps.push("quittung-web"); displayed.push(message.text); arrived(); return true; } }).failureNotice);
});
afterEach(() => { setMemoryFailureNotice(null); rmSync(dir, { recursive: true, force: true }); });

const gate = { processIntents: async () => ALL, log() {}, dmChatId: () => "123" };

test("Telegram: sieben Änderungen in einer Outbox-Meldung nach der Antwort, nur zur Anzeige", async () => {
  const finish = createTurnFinish({ saveMessage: async () => {}, processIntents: (text, tools, target) => processTurnIntents(text, tools, target, gate),
    onGoalTurn() {}, noteThreads() {}, invokeBudget: 0 });
  await finish({ chatId: "-123", topicId: 7, agentName: "general", reply: `Antwort ${TAGS}`, tools: { uses: [] }, metadata: {},
    send: async () => { steps.push("antwort"); } });
  expect(steps).toEqual(["antwort", "quittung-telegram"]);
  expect(displayed).toHaveLength(1);
  expect(displayed[0].split("\n")).toHaveLength(7);
  expect(recorded).toHaveLength(1);
  expect(recorded[0]).toMatchObject({ chat_id: "-123", metadata: { display_only: true, source: "gedaechtnis", topicId: 7 } });
  expect(displayed[0]).toBe(memoryReceiptText(ALL)!);
});

test.each(["web", "terminal"] as const)("%s: Quittung erst nach veröffentlichter Antwort, genau einmal", async source => {
  const deps: BotChatDeps = {
    runStreamingTurn: async options => { options.onTools?.({ uses: [] }); return `Antwort ${TAGS}`; },
    saveMessage: async () => true,
    processIntents: (text, turn) => processTurnIntents(text, turn.tools, turn, gate),
    abortEngineCalls: () => 0, isShuttingDown: () => false, scheduleRestartCheck() {}, log() {},
  };
  const result = await createBotChat(deps).runTurn({ conversationId: WEB, agent: "general", text: "Merken", source, sink: { progress() {} } });
  expect(displayed).toEqual([]);
  steps.push("antwort");
  result.afterReply?.();
  await noticeArrived;
  result.afterReply?.();
  expect(steps).toEqual(["antwort", "quittung-web"]);
  expect(displayed).toHaveLength(1);
  const rendered = source === "terminal"
    ? formatMessage({ id: "receipt", role: "assistant", kind: "notice", source: "gedaechtnis", text: displayed[0], createdAt: "2026-11-19T12:00:00Z" }, createStyle(false))
    : renderMarkdown(displayed[0]);
  for (const label of ["Gemerkt:", "Vergessen (Suchtext):", "Ziel angelegt:", "Ziel erledigt (Suchtext):", "Ziel gestrichen (Suchtext):", "Wissen gespeichert:", "Erinnerung angelegt:"]) expect(rendered).toContain(label);
});

test("keine Quittung für Vorschlag, Auswahlfrage oder nicht gespeicherten Eintrag", async () => {
  const target = { chatId: "123", origin: "Test" };
  await processTurnIntents(TAGS, { uses: [] }, target, { ...gate, processIntents: async () => ({ ...EMPTY, asked: [{ action: "forget", query: "Vorliebe" }] }) });
  await processTurnIntents(TAGS, { uses: [] }, target, { ...gate, processIntents: async () => EMPTY });
  await processTurnIntents(TAGS, { uses: [{ name: "WebFetch" }] }, target, { ...gate, stageMemoryReview: async () => "vorschlag" });
  expect(displayed).toEqual([]);
});

test("Telefonhörer: nur bestehende Abschlussmeldung, keine zweite Quittung", async () => {
  const outcome = await callIntents(gate)(TAGS, { chatId: `web:${WEB}`, origin: "Telefonhörer" });
  expect(outcome.outcome).toBe("applied");
  expect(displayed).toEqual([]);
  expect(callMemoryNotice([outcome.processed!], 0)).toContain("Mag Tee");
});

test("automatisch übernommener eigener Session-Rückblick bekommt dieselbe Quittung", async () => {
  const before = process.env.DISTILL_AUTO_APPLY;
  process.env.DISTILL_AUTO_APPLY = "true";
  try {
    await distillSession({ key: "topic:-123:7:general", engine: "claude", engineSessionId: "test", agentName: "general",
      model: "test", startedAt: 0, lastActivity: 0, messageCount: 6, foreignSeen: false }, {
      callAux: async () => ({ text: TAGS, isError: false }), processIntents: async () => ALL, getSettings: () => ({}),
    });
    expect(displayed).toEqual([memoryReceiptText(ALL)!]);
    expect(recorded[0]?.metadata?.display_only).toBe(true);
  } finally {
    if (before === undefined) delete process.env.DISTILL_AUTO_APPLY; else process.env.DISTILL_AUTO_APPLY = before;
  }
});

test("Quittung kürzt erst nach Maskierung und nennt keine abgelehnten Geheimnisse", () => {
  const text = memoryReceiptText({ ...EMPTY, factsAdded: ["a ".repeat(200)], factsRemoved: ["Passwort: erfundener-wert-4321"], factsRefused: 1 });
  expect(text).not.toContain("erfundener-wert-4321");
  expect(text).toContain("[maskiert]");
  expect(text).toContain("nicht gespeichert");
  expect(text!.split("\n")[0].length).toBeLessThanOrEqual(170);
});
