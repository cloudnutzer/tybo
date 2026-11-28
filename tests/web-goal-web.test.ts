// Issue #609: echte Goal-Engine, Outbox, Register und Web-Server, ohne Bot-Import.
import { expect, spyOn, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createGoalOutput } from "../src/app/bot-goal-output";
import { createBotTurns, goalAgentCall } from "../src/app/bot-turns";
import * as aux from "../src/lib/aux-model";
import { createBotNotices } from "../src/lib/bot-notices";
import { onChoiceDecided, setChoicesFileForTests } from "../src/lib/choices";
import { commandRegistry } from "../src/lib/commands/builtin";
import type { CommandServices } from "../src/lib/commands/types";
import { abortExecutions, currentExecution, isAbortError, runExecution } from "../src/lib/execution-context";
import { runGoalAction } from "../src/lib/goal-actions";
import { createGoalChoices } from "../src/lib/goal-choices";
import { clearGoal, configureGoalStore, formatGoalStatus, getGoal, initGoalEngine, isGoalLoopRunning, onAgentTurnForGoal, onGoalChange, setGoal, startGoalWork, updateGoal } from "../src/lib/goal-engine";
import { sendAndRecord, type OutboxDeps } from "../src/lib/outbox";
import type { SavedMessageEvent } from "../src/lib/store/events";
import type { Message } from "../src/lib/store/types";
import { createTelegramChoices } from "../src/lib/telegram-choices";
import { turnInfoCollector } from "../src/lib/turn-collector";
import { createBotCommands } from "../src/web/bot-commands";
import { createConversationDeleteGuard } from "../src/web/bot-conversation-delete";
import { createBotGoals } from "../src/web/bot-goals";
import { createBotSessionReset } from "../src/web/bot-session-reset";
import { createBotChat } from "../src/web/bot-turn";
import { generateVapidKeys } from "../src/web/push";
import { createWebServer, type WebServer } from "../src/web/server";
import { ConversationStore } from "../src/web/store";
import type { WebNoticeRow } from "../src/web/web-notices";
import { testChoices } from "./choices-fixture";
import { decryptPush, receiverSubscription } from "./push-fixture";

async function until(check: () => boolean | Promise<boolean>) {
  const end = Date.now() + 4000;
  while (!(await check())) {
    if (Date.now() >= end) throw new Error("Erwarteter Zustand fehlt");
    await Bun.sleep(5);
  }
}

for (const telegram of [false, true]) {
  test(`Web-Ziel ${telegram ? "mit" : "ohne"} Telegram ohne Forum: Verlauf, Karte, Outbox, Budget, Reset und Löschen`, async () => {
    const judge = spyOn(aux, "callAux").mockResolvedValue({ text: JSON.stringify({ verdict: "wait", reason: "Rückfrage offen" }), isError: false });
    const dir = await mkdtemp(join(tmpdir(), "web-goal-web-"));
    const goalsFile = join(dir, "goals.json");
    configureGoalStore({ file: goalsFile });
    const store = new ConversationStore({ dir: join(dir, "web") });
    await store.load();
    const conversation = await store.createConversation("general");
    const id = conversation.id;
    const key = `web:${id}`;
    const userId = telegram ? "4711" : "web";
    const target = { userId, groupId: () => null, agentForTopic: () => undefined };
    const choices = testChoices(join(dir, "choices.json"), { userId });
    const telegramCalls: unknown[] = [];
    const rows: WebNoticeRow[] = [];
    const hooks = new Set<(event: SavedMessageEvent) => void | Promise<void>>();
    const save = async (m: Message) => {
      const metadata = { ...m.metadata, msgId: crypto.randomUUID() };
      const at = new Date().toISOString();
      rows.push({ id: crypto.randomUUID(), chat_id: m.chat_id, role: m.role, content: m.content, metadata, created_at: at });
      for (const hook of hooks) await hook({ chatId: m.chat_id, role: m.role as "assistant", content: m.content, metadata, createdAt: at });
      return true;
    };
    const outbox: OutboxDeps = {
      botToken: telegram ? "123:test" : "", userId: telegram ? userId : "", groupId: null,
      outboxDir: join(dir, "outbox"), record: save, newId: () => crypto.randomUUID(), log: () => {},
      fetch: async (...args) => { telegramCalls.push(args); throw new Error("Unerlaubter Telegram-Aufruf"); },
    };
    const notices = createBotNotices({
      telegram: () => telegram, dmChatId: () => userId, send: input => sendAndRecord(input, outbox),
      sendStatusMessage: async (...args) => void telegramCalls.push(args), log: () => {},
    });
    const tgChoices = createTelegramChoices({ telegram: () => telegram, send: input => sendAndRecord(input, outbox), log: () => {} });
    const goalChoices = createGoalChoices({ getGoal, abort: abortExecutions, sendChoice: tgChoices.sendChoice, log: () => {} });
    const offChoice = onChoiceDecided("goal", goalChoices.handler);
    const offGoal = onGoalChange(goalChoices.listener);
    let server: WebServer | null = null;
    let releaseTurn: (() => void) | undefined;
    let turnCalls = 0;
    let goalChecks = 0;
    const turns = createBotTurns({
      runJson: async options => {
        turnCalls++;
        expect(options.channel).toBe("web");
        expect(options.chatId).toBe(key);
        await options.sink.notice("Die Prüfung läuft noch.");
        const signal = currentExecution()!.controller.signal;
        await new Promise<void>(resolve => { releaseTurn = resolve; if (signal.aborted) resolve(); else signal.addEventListener("abort", () => resolve(), { once: true }); });
        if (signal.aborted) throw new DOMException("Abgebrochen", "AbortError");
        return "Die erste Recherche ist fertig.";
      },
      runStreaming: async () => "Antwort", runExecution, isAbort: isAbortError,
      allowedTools: () => [], rememberSession: async () => {}, notifyWeb: notices.notifyUser,
      sendAsAgent: async (...args) => void telegramCalls.push(args),
      progressSink: () => ({ progress() {}, notice() {} }),
    });
    initGoalEngine({
      callAgent: goalAgentCall(turns, turnInfoCollector),
      sendAsAgent: createGoalOutput({ web: () => server, sendTelegram: async (...args) => void telegramCalls.push(args) }),
      sendStatus: notices.goalStatus({ ask: goalChoices.ask }), saveMessage: save,
    });
    const resetConversation = createBotSessionReset(target);
    const base = {
      runStreamingTurn: async () => "Nutzerantwort verstanden.", saveMessage: save,
      processIntents: async () => {}, abortEngineCalls: abortExecutions, isShuttingDown: () => false,
      scheduleRestartCheck: () => {}, log: () => {},
      onAgentTurn: (sessionKey: string, agent: string, response: string) => { goalChecks++; void onAgentTurnForGoal(sessionKey, agent, response); },
    };
    const commands = createBotCommands({
      ...base, ...target, registry: commandRegistry, resetConversation,
      sendPlain: async (...args) => void telegramCalls.push(args), sendAsAgent: async (...args) => void telegramCalls.push(args),
      services: {
        isSessionModeEnabled: () => true, getGoal, pauseGoal: async () => {}, abortEngineCalls: abortExecutions,
        goals: { get: getGoal, set: setGoal, update: updateGoal, formatStatus: formatGoalStatus,
          start: key => void startGoalWork(key), action: (key, action) => runGoalAction(key, action, { abort: abortExecutions }) },
      } as CommandServices,
    });
    const pushed: Promise<any>[] = [];
    const abortStream = new AbortController();
    try {
      server = await createWebServer({ host: "127.0.0.1", port: 0, password: "test-passwort-lang", allowedHosts: [] }, {
        dataDir: store.dir, conversationStore: store, sessionFile: join(dir, "sessions.json"), chat: createBotChat(base), commands,
        resetConversation, prepareConversationDelete: createConversationDeleteGuard(),
        resetSession: async sessionKey => { expect(sessionKey).toBe(key); },
        goals: createBotGoals({ ...target, get: getGoal, isRunning: isGoalLoopRunning, onChange: onGoalChange,
          action: (key, action, goalId, onlyIf) => runGoalAction(key, action, { goalId, onlyIf, abort: abortExecutions }), decideBudget: goalChoices.decideFromCard, log: () => {} }),
        choices: choices.port,
        webNotices: { page: async ids => rows.filter(r => ids.includes(r.chat_id)), onMessageSaved: hook => { hooks.add(hook); return () => void hooks.delete(hook); } },
        push: { keys: await generateVapidKeys(), subject: "https://tybo.example", telegram,
          fetch: (async (_url: unknown, init: RequestInit) => { pushed.push(decryptPush(init.body as Uint8Array).then(JSON.parse)); return new Response(null, { status: 201 }); }) as typeof fetch },
        log: () => {},
      });
      const origin = server.url;
      const login = await fetch(`${origin}/api/login`, { method: "POST", headers: { origin }, body: JSON.stringify({ password: "test-passwort-lang" }) });
      const headers = { origin, cookie: login.headers.get("set-cookie")!.split(";")[0] };
      const api = (path: string, method = "GET", body?: unknown) => fetch(`${origin}${path}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      const route = `/api/conversations/${id}`;
      const events: string[] = [];
      const stream = await fetch(`${origin}${route}/events`, { headers, signal: abortStream.signal });
      const reader = stream.body!.getReader();
      const consume = (async () => { try { for (;;) { const part = await reader.read(); if (part.done) return; events.push(new TextDecoder().decode(part.value)); } } catch {} })();
      expect((await api("/api/push/subscriptions", "POST", { subscription: receiverSubscription(1) })).status).toBe(201);
      expect((await api(`${route}/messages`, "POST", { text: "/goal Recherche fertig machen" })).status).toBe(202);
      await until(() => turnCalls === 1 && !!releaseTurn);
      expect(await (await api(`${route}/goal`)).json()).toMatchObject({ card: { goal: "Recherche fertig machen", running: true } });
      await until(() => events.join("").includes("event: goal"));
      expect((await api(`${route}/reset`, "POST")).status).toBe(409);
      expect((await api(`${route}/messages`, "POST", { text: "/new" })).status).toBe(202);
      await until(async () => (await store.getMessages(id)).some(m => m.text.includes("Erst /stop")));
      releaseTurn!();
      await until(() => !isGoalLoopRunning(key));
      await until(async () => (await store.getMessages(id)).some(m => m.text === "Die erste Recherche ist fertig."));
      const answer = (await store.getMessages(id)).find(m => m.text === "Die erste Recherche ist fertig.")!;
      expect(answer).toMatchObject({ role: "assistant", agent: "general" });
      expect(answer.kind).toBeUndefined();
      await until(() => events.join("").includes(answer.text));
      await until(async () => (await Promise.all(pushed)).some(p => p.body === "Antwort von General" && p.url.includes(id)));
      expect(rows.some(r => r.chat_id === key && (r.metadata as any)?.type === "goal_turn")).toBe(true);
      await until(async () => (await store.getMessages(id)).some(m => m.kind === "notice" && m.source === "ziel" && m.text === "Die Prüfung läuft noch."));

      // Nach einer Nutzerantwort laufen Gate und Judge im selben Web-Gespräch.
      const gateFile = join(dir, "gate.txt");
      const quotedGateFile = "'" + gateFile.replaceAll("'", "'\"'\"'") + "'";
      await updateGoal(key, { status: "active", gates: [`printf geprüft > ${quotedGateFile}`] });
      const judgedBefore = judge.mock.calls.length;
      expect((await api(`${route}/messages`, "POST", { text: "Danke" })).status).toBe(202);
      await until(async () => goalChecks === 1 && !isGoalLoopRunning(key));
      expect(await readFile(gateFile, "utf8")).toBe("geprüft");
      expect(judge.mock.calls.length).toBe(judgedBefore + 1);
      expect(judge.mock.calls.at(-1)![1]).toContain("Nutzerantwort verstanden.");
      await updateGoal(key, { status: "active", turnsUsed: 1, maxTurns: 1 });
      await startGoalWork(key);
      await goalChoices.settled();
      await until(async () => (await store.getMessages(id)).some(m => !!m.choiceId));
      const history = await (await api(`${route}/messages`)).json();
      const question = history.messages.find((m: any) => m.choice);
      expect(question).toMatchObject({ kind: "notice", source: "ziel", choice: { state: "open" } });
      expect(question.choice.options.map((o: any) => o.key)).toEqual(["more", "stop"]);
      expect(question.text).not.toContain("Knöpfe gerade nicht verfügbar");
      expect(rows.filter(r => (r.metadata as any)?.choiceId).map(r => r.chat_id)).toEqual([key]);
      const goal = (await getGoal(key))!;
      expect((await api(`${route}/goal`, "POST", { action: "more", goalId: goal.createdAt })).status).toBe(200);
      await until(() => turnCalls === 2);
      expect((await getGoal(key))?.maxTurns).toBe(6);
      expect((await api(route, "DELETE")).status).toBe(200);
      await until(() => !isGoalLoopRunning(key));
      expect(await getGoal(key)).toBeUndefined();
      expect(await store.getConversation(id)).toBeNull();
      expect(await store.getMessages(id)).toEqual([]);
      expect(await readFile(goalsFile, "utf8")).not.toContain(key);
      expect((await api(`${route}/goal`)).status).toBe(404);
      expect(telegramCalls).toEqual([]);
      abortStream.abort();
      await consume;
    } finally {
      abortStream.abort();
      await clearGoal(key);
      abortExecutions(key);
      releaseTurn?.();
      await until(() => !isGoalLoopRunning(key));
      await goalChoices.settled();
      offGoal(); offChoice();
      await server?.stop();
      judge.mockRestore();
      setChoicesFileForTests(null);
      await rm(dir, { recursive: true, force: true });
    }
  });
}
