/** #843: echte Turn-, Outbox- und Job-Kerne; nur Modell, Transport und Prozesse als Attrappen. */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runStreamingTurn, type ChatTurnDeps } from "../src/lib/chat-turn";
import type { Engine, EngineRequest } from "../src/lib/engines";
import { resolveJobTarget, runJobCli } from "../src/lib/jobs/cli";
import { readAllStatuses, updateStatus } from "../src/lib/jobs/store";
import { type OutboxDeps } from "../src/lib/outbox";
import { buildPromptContext, buildResumePrompt, type PromptSources } from "../src/lib/prompt-builder";
import { setSettingsPath } from "../src/lib/settings";
import { isDisplayOnly } from "../src/lib/store/message-rules";
import type { Message } from "../src/lib/store/types";
import { finishTopicHandoff, type TopicHandoffDeps } from "../src/lib/topic-handoff";
import { createTurnFinish, createTurnStages } from "../src/lib/turn-finish";
import { createTelegramChat } from "../src/web/bot-turn";
import { fakeDeps } from "./jobs-fixture";

const GROUP = "-100843";
const SOURCE = 988;
const TARGET = 989;
const SUMMARY = "Der Nutzer möchte die Pipeline des Chat-Assistenten prüfen. Auftrag: Status und Testfehler ermitteln.";
const ANSWER = `Die Pipeline gehört ins Topic Werkstatt.\n\n[TOPIC_HANDOFF:${TARGET}|${SUMMARY}]`;
let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "tybo-topic-handoff-"));
  setSettingsPath(join(root, "settings.json"));
});
afterEach(() => {
  setSettingsPath();
  rmSync(root, { recursive: true, force: true });
});

function setup() {
  const recorded: Message[] = [];
  const sent: Record<string, unknown>[] = [];
  const outbox: OutboxDeps = {
    botToken: "123:test-token", userId: "4711", groupId: GROUP,
    outboxDir: join(root, "outbox"), newId: () => crypto.randomUUID(), log: () => {},
    fetch: async (_url, init) => {
      sent.push(JSON.parse(String(init.body)));
      return Response.json({ ok: true, result: { message_id: 42 } });
    },
    record: async message => { recorded.push(message); return true; },
  };
  const handoff: TopicHandoffDeps = {
    topicPurposes: (chat): Record<string, string> => chat === GROUP ? { [SOURCE]: "Gartenplaner: Bau und Veröffentlichung", [TARGET]: "Chat-Assistent: Entwicklung, Pipeline und Betrieb" } : { "990": "Andere Gruppe" },
    topicName: async id => id === TARGET ? "Werkstatt" : "Garten",
    outbox: () => outbox,
  };
  return { recorded, sent, outbox, handoff };
}
const turn = (reply = ANSWER) => ({ chatId: GROUP, topicId: SOURCE, reply });

test.each(["telegram", "web"] as const)("%s: Modell-Attrappe übergibt über die Outbox, gestarteter Job meldet sich im Ziel", async channel => {
  const s = setup();
  const jobDeps = fakeDeps(root);
  let watcher: Promise<unknown> | undefined;
  jobDeps.spawnWatcher = id => {
    const pid = jobDeps.procs.spawn(41000);
    watcher = updateStatus(root, id, status => ({ ...status, phase: "running", watcher: { pid, identity: `start-${pid}` }, startedAt: new Date().toISOString() }));
    return { pid };
  };
  const requests: EngineRequest[] = [];
  const model: Engine = {
    id: "claude", describe: () => "Attrappe",
    run: async request => {
      requests.push(request);
      expect(request.prompt).toContain("Fester Zweck dieses Topics (988): Gartenplaner");
      expect(request.prompt).toContain("Werkstatt (ID 989): Chat-Assistent");
      expect(request.prompt).toContain("bun run job start --title <titel> --brief <datei> --topic <ziel-id>");
      expect(request.prompt).toContain("[TOPIC_HANDOFF:<ziel-id>|");
      const code = await runJobCli(["start", "--title", "Pipeline prüfen", "--text", SUMMARY, "--topic", String(TARGET)], {
        cwd: root, callerEnv: { TYBO_TOPIC_ID: String(SOURCE), TYBO_CHAT_ID: GROUP },
        deps: jobDeps, outbox: s.outbox, out: () => {}, err: () => {},
        defaultModel: "claude-test", defaultEffort: () => undefined,
      });
      expect(code).toBe(0);
      await watcher;
      return { engine: "claude", text: ANSWER, isError: false, tools: { uses: [] } };
    },
  };
  const sources: PromptSources = {
    ...s.handoff,
    searchScope: () => "chat", ownChatIds: () => [],
    agent: () => ({ name: "General", systemPrompt: "Du hilfst.", model: "test" }),
    consultation: () => "", overrides: () => "", profile: async () => "", core: async () => "",
    memory: async () => "", knowledge: async () => "", followUpKnowledge: async () => [], claudeNotes: async () => "", agyRules: async () => "", buildFolder: () => "",
    openThreads: async () => [],
    recent: async () => [], recentIds: async () => [], similar: async () => [],
    followUp: async () => ({ messages: [], facts: [] }), memorySince: async () => "",
    now: () => new Date("2026-11-27T12:00:00Z"), timeZone: () => "UTC",
  };
  const core: Partial<ChatTurnDeps> = {
    getEngine: () => model,
    resolveEngine: async () => ({ kind: "stage", engine: "claude", requested: "claude", source: "code", stage: { engine: "claude" }, stageId: "claude", order: [{ engine: "claude" }], skipped: [] }),
    getAgentConfig: sources.agent, getSettings: () => ({}), isSessionModeEnabled: () => false,
    buildPromptContext: opts => buildPromptContext(opts, sources), buildResumePrompt: opts => buildResumePrompt(opts, sources),
    reportSecrets: () => [], log: async () => {}, setTimer: () => 0, clearTimer: () => {},
    runFallbackChain: async () => { throw new Error("Keine Ersatzstufe erwartet"); },
  };
  const saved: Message[] = [];
  const shown: string[] = [];
  const intents: string[] = [];
  const saveMessage = async (m: Message) => { saved.push(m); return true; };
  const sink = { progress: () => {}, notice: () => {} };
  const userMessage = "Prüfe die Pipeline des Chat-Assistenten als Hintergrund-Job.";
  let response: string;
  if (channel === "web") {
    const web = createTelegramChat({
      userId: "4711", groupId: () => GROUP, agentForTopic: () => "general",
      runStreamingTurn: opts => runStreamingTurn({ ...opts, deps: core }), saveMessage,
      processIntents: async text => { intents.push(text); },
      finishStages: deps => createTurnStages({ ...deps, topicHandoff: s.handoff }),
      sendPlain: async () => {}, sendAsAgent: async (_agent, _chat, text) => { shown.push(text); },
      abortEngineCalls: () => 0, isShuttingDown: () => false, scheduleRestartCheck: () => {}, log: () => {},
    });
    response = (await web.runTurn({ conversationId: `topic-${SOURCE}`, agent: "general", text: userMessage, messageId: "web-aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee", sink })).text;
  } else {
    const reply = await runStreamingTurn({ userMessage, chatId: GROUP, topicId: SOURCE, agentName: "general", sink, deps: core });
    await createTurnFinish({
      topicHandoff: s.handoff, saveMessage, processIntents: async text => { intents.push(text); },
      onGoalTurn: () => {}, invokeBudget: 0, noteThreads: () => {},
    })({ ...turn(reply), agentName: "general", metadata: { topicId: SOURCE }, send: async text => { shown.push(text); } });
    response = shown[0]!;
  }
  expect(requests).toHaveLength(1);
  expect(s.sent).toHaveLength(1);
  expect(s.sent[0]).toMatchObject({ chat_id: GROUP, message_thread_id: TARGET });
  expect(s.recorded).toHaveLength(1);
  expect(s.recorded[0]).toMatchObject({ chat_id: GROUP, content: `Übergabe aus Garten (ID 988):\n\n${SUMMARY}`, metadata: { topicId: TARGET, display_only: true, source: "topic-handoff" } });
  expect(isDisplayOnly(s.recorded[0]!.metadata)).toBe(true);
  expect(saved.filter(m => m.role === "assistant")).toHaveLength(1);
  expect(saved.every(m => m.metadata?.topicId === SOURCE)).toBe(true);
  expect(response).toContain("Übergabe an Werkstatt (ID 989) gesendet.");
  expect(shown[0]).toBe(response);
  expect(intents).toEqual([response]);
  expect(response).not.toContain("TOPIC_HANDOFF");
  expect(saved.at(-1)!.content).toBe(response);
  const jobs = await readAllStatuses(root);
  expect(jobs).toHaveLength(1);
  expect(jobs[0]).toMatchObject({ phase: "running", target: { topicId: TARGET } });
  expect(resolveJobTarget(TARGET, { TYBO_TOPIC_ID: String(SOURCE), TYBO_CHAT_ID: GROUP })).toEqual({ topicId: TARGET });
});

test("eigene, fremde, unbekannte oder mehrdeutige Ziele und ungültige Zusammenfassungen lösen keine Übergabe aus", async () => {
  const s = setup();
  for (const reply of [
    `[TOPIC_HANDOFF:${SOURCE}|Eigenes Topic]`, "[TOPIC_HANDOFF:990|Andere Gruppe]", "[TOPIC_HANDOFF:1|General]",
    "[TOPIC_HANDOFF:99999|Unbekannt]", "[TOPIC_HANDOFF:989| ]", `[TOPIC_HANDOFF:989|${"x".repeat(2001)}]`,
    `${ANSWER}\n[TOPIC_HANDOFF:989|Doppelt]`, "[TOPIC_HANDOFF:989|[REMEMBER: likes | Tee]]",
  ]) {
    const text = await finishTopicHandoff(turn(reply), s.handoff);
    expect(text).toContain("Übergabe nicht gesendet");
    expect(text).not.toContain("[TOPIC_HANDOFF:");
  }
  expect(s.sent).toEqual([]);
  expect(s.recorded).toEqual([]);
});

test("kein eigener Zweck, General und bloß erwähnte Tags ändern nichts", async () => {
  const s = setup();
  for (const reply of ["Normale Antwort", "`[TOPIC_HANDOFF:989|Beispiel]`", `\n\n\`\`\`\n${ANSWER}\n\`\`\``, "> [TOPIC_HANDOFF:989|Zitat]", '"[TOPIC_HANDOFF:989|Zitat]"']) {
    expect(await finishTopicHandoff(turn(reply), s.handoff)).toBe(reply);
  }
  expect(await finishTopicHandoff(turn(), { ...s.handoff, topicPurposes: () => ({}) })).toBe(ANSWER);
  expect(await finishTopicHandoff({ ...turn(), topicId: undefined }, s.handoff)).toBe(ANSWER);
  expect(s.sent).toEqual([]);
});

test("ohne Telegram, bei anderer aktiver Gruppe und bei noTelegram bleibt nur der Zielhinweis", async () => {
  for (const over of [{ botToken: "" }, { groupId: "-100999" }, { noTelegram: true }]) {
    const s = setup();
    Object.assign(s.outbox, over);
    const result = await finishTopicHandoff({ ...turn(), ...("noTelegram" in over ? { noTelegram: {} } : {}) }, s.handoff);
    expect(result).toContain("Das Thema gehört in Werkstatt (ID 989)");
    expect(result).toContain("nicht bestätigt");
    expect(s.sent).toEqual([]);
    expect(s.recorded).toEqual([]);
  }
});

test("Versandfehler wird sichtbar und nie automatisch wiederholt", async () => {
  const s = setup();
  let attempts = 0;
  s.outbox.fetch = async () => { attempts++; throw new Error("Netz fehlt"); };
  expect(await finishTopicHandoff(turn(), s.handoff)).toContain("nicht bestätigt");
  expect(attempts).toBe(1);
  expect(s.recorded).toEqual([]);
});
