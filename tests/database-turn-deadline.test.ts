import { afterEach, expect, spyOn, test } from "bun:test";
import { createTelegramTextInbox } from "../src/channels/telegram/text-inbox";
import { createBotTurns } from "../src/app/bot-turns";
import { runStreamingTurn, type TurnOptions } from "../src/lib/chat-turn";
import { abortExecutions, currentExecution, isAbortError, resetAgentCapacity, runExecution } from "../src/lib/execution-context";
import { buildPromptContext } from "../src/lib/prompt-builder";
import { commandRegistry } from "../src/lib/commands/builtin";
import { getStore } from "../src/lib/store";
import { getMessageQueue } from "../src/lib/store/message-queue";
import { onMessageSaved, type SavedMessageEvent } from "../src/lib/store/events";
import type { Message } from "../src/lib/store/types";
import { supabaseFetch, supabaseUnavailable, withSupabaseTurnBudget } from "../src/lib/supabase-request";
import { createBotChat } from "../src/web/bot-turn";
import { PNG, OGG_OPUS } from "./media-fixture";
import { useFakeSupabase } from "./supabase-fixture";

const cleanups: (() => void)[] = [];
afterEach(() => { while (cleanups.length) cleanups.pop()!(); delete process.env.TYBO_SUPABASE_TIMEOUT_MS; });

function elapsedClock() {
  const now = performance.now.bind(performance);
  let elapsed = 0;
  const clock = spyOn(performance, "now").mockImplementation(() => now() + elapsed);
  cleanups.push(() => clock.mockRestore());
  return async (ms: number) => {
    await new Promise<void>(resolve => setImmediate(resolve));
    elapsed += ms;
  };
}

test("gestellte Uhr verbraucht eine aktive Datenbankfrist", async () => {
  process.env.TYBO_SUPABASE_TIMEOUT_MS = "500";
  const advance = elapsedClock();
  healthyDatabase("uhr");
  await withSupabaseTurnBudget(async () => {
    await supabaseFetch("http://supabase.test/rest/v1/messages");
    await advance(550);
    await expect(supabaseFetch("http://supabase.test/rest/v1/messages")).rejects.toThrow("Datenbankfrist abgelaufen");
  });
});

function healthyDatabase(chatId: string) {
  const history = "Die Lieblingsfarbe aus dem bisherigen Verlauf ist türkis.";
  const rows: Message[] = [{ id: 1, chat_id: chatId, role: "user", content: history, created_at: new Date().toISOString() }];
  const events: SavedMessageEvent[] = [];
  const f = useFakeSupabase({ rows: () => rows, edge: () => [], respond: request => {
    if (request.method === "POST" && (request.url.pathname.endsWith("/store-telegram-message") || request.url.pathname === "/rest/v1/messages")) {
      rows.push({ ...JSON.parse(request.body), id: rows.length + 1 });
      return Response.json({ ok: true, embedded: true });
    }
  } });
  cleanups.push(f.restore, onMessageSaved(event => events.push(event)));
  return { rows, events, history };
}

function streamingTurn(run: (prompt: string) => Promise<string>) {
  return (opts: TurnOptions) => runStreamingTurn({ ...opts, engine: "codex", deps: {
    isSessionModeEnabled: () => false, getSettings: () => ({}), getAgentConfig: () => undefined,
    sessionEpoch: () => 0, takeHandover: () => undefined, takeCallRecap: () => undefined,
    log: async () => {}, noteStageRun: async () => {}, reportSecrets: () => [],
    buildPromptContext: options => buildPromptContext(options, { profile: async () => "", core: async () => "", claudeNotes: async () => "" }),
    getEngine: () => ({ id: "codex", describe: () => "Testmotor", run: async request => ({
      engine: "codex", text: await run(request.prompt), isError: false,
    }) }),
  } });
}

function expectHealthy(events: SavedMessageEvent[]) {
  expect(supabaseUnavailable()).toBe(false);
  expect(events.some(event => event.metadata.database_notice)).toBe(false);
  expect(getMessageQueue().outage()).toBeNull();
  expect(getMessageQueue().entries()).toEqual([]);
}

for (const channel of ["telegram", "web"] as const) {
  for (const waitFor of ["session", "platz"] as const) {
    test(`${channel}: Warten auf ${waitFor} verbraucht keine Datenbankfrist`, async () => {
      const advance = elapsedClock();
      const timeout = 500;
      process.env.TYBO_SUPABASE_TIMEOUT_MS = String(timeout);
      const previousCapacity = process.env.MAX_AGENT_PROCESSES;
      process.env.MAX_AGENT_PROCESSES = "1";
      resetAgentCapacity();
      cleanups.push(() => {
        if (previousCapacity === undefined) delete process.env.MAX_AGENT_PROCESSES;
        else process.env.MAX_AGENT_PROCESSES = previousCapacity;
        resetAgentCapacity();
      });
      const secondId = waitFor === "session" ? "42" : "43";
      const { rows, events, history } = healthyDatabase(channel === "web" ? `web:${secondId}` : secondId);
      const firstStarted = Promise.withResolvers<void>();
      const secondSaved = Promise.withResolvers<void>();
      const releaseFirst = Promise.withResolvers<void>();
      const prompts: string[] = [];
      const core = streamingTurn(async prompt => {
        expect(currentExecution()?.sessionLock).toBe(true);
        prompts.push(prompt);
        if (prompts.length === 1) {
          firstStarted.resolve();
          await releaseFirst.promise;
          return "Erste Testantwort";
        }
        return "Zweite Testantwort";
      });
      const saveMessage = async (message: Message) => {
        const saved = await getStore().messages.save(message);
        if (message.content === "Zweite Frage") secondSaved.resolve();
        return saved;
      };
      const turns = createBotTurns({
        runJson: core, runStreaming: core, runExecution, isAbort: isAbortError,
        allowedTools: () => undefined, rememberSession: async () => {}, sendAsAgent: async () => {},
        progressSink: () => ({ progress() {}, notice() {} }),
      });
      const inbox = createTelegramTextInbox({
        captureTopicName: async () => {}, saveMessage,
        matchCommand: () => null, runCommand: async () => {}, agentForMention: () => null,
        isActiveAgent: () => true, topicAgent: () => "general", claimTopicQuestion: async () => false,
        askTopicAgent: async () => false, agentNames: () => ["general"],
        reply: async ({ ctx, chatId, userMessage, agentName, topicId }) => {
          const content = await turns.askWithProgress(ctx, userMessage, chatId, agentName, topicId);
          await saveMessage({ chat_id: chatId, role: "assistant", content });
        },
      });
      const chat = createBotChat({
        runStreamingTurn: core, saveMessage, processIntents: async () => {},
        abortEngineCalls: abortExecutions, isShuttingDown: () => false, scheduleRestartCheck: () => {},
      });
      const send = (id: string, text: string) => channel === "telegram"
        ? inbox({ chat: { id }, message: { text, message_id: text === "Erste Frage" ? 1 : 2 }, reply: async () => ({}) })
        : chat.runTurn({ conversationId: id, agent: "general", text, sink: { progress() {}, notice() {} } });
      const first = send("42", "Erste Frage");
      let second: ReturnType<typeof send> | undefined;
      try {
        await firstStarted.promise;
        second = send(secondId, "Zweite Frage");
        await secondSaved.promise;
        // Der Vorgänger hält die echte Sperre länger als die gesamte Frist.
        await advance(timeout + 50);
        expect(prompts).toHaveLength(1);
      } finally {
        releaseFirst.resolve();
        await Promise.all([first, second]);
      }
      expect(prompts).toHaveLength(2);
      expect(prompts[1]).toContain(history);
      expectHealthy(events);
      expect(rows.filter(row => row.role === "assistant").map(row => row.content)).toEqual(["Erste Testantwort", "Zweite Testantwort"]);
    });
  }
}

test("Web: Medienvorbereitung vor dem Speichern verbraucht keine Turn-Frist", async () => {
  const advance = elapsedClock();
  const timeout = 500;
  process.env.TYBO_SUPABASE_TIMEOUT_MS = String(timeout);
  const { rows, events, history } = healthyDatabase("web:medien");
  let prompt = "";
  const attachments = [
    { id: "bild", name: "bild.png", size: PNG.length, mime: "image/png", kind: "image" as const },
    { id: "sprache", name: "sprache.ogg", size: OGG_OPUS.length, mime: "audio/ogg", kind: "audio" as const },
  ];
  const chat = createBotChat({
    runStreamingTurn: streamingTurn(async text => { prompt = text; return "Medienantwort"; }),
    saveMessage: message => getStore().messages.save(message), processIntents: async () => {},
    abortEngineCalls: abortExecutions, isShuttingDown: () => false, scheduleRestartCheck: () => {},
    uploads: { read: async (_id, attachmentId) => ({
      attachment: attachments.find(attachment => attachment.id === attachmentId)!,
      bytes: attachmentId === "bild" ? PNG : OGG_OPUS,
    }) },
    media: {
      mkdir: async () => {}, writeFile: async () => {}, unlink: async () => {},
      uploadAssetQuick: async () => {
        await supabaseFetch("http://supabase.test/rest/v1/assets");
        return null;
      },
      transcribeAudio: async () => { await advance(timeout + 50); return "Frage aus der Sprachaufnahme"; },
    },
  });
  expect((await chat.runTurn({ conversationId: "medien", agent: "general", text: "Frage zum Bild", attachments,
    sink: { progress() {}, notice() {} } })).text).toBe("Medienantwort");
  expect(prompt).toContain(history);
  expect(prompt).toContain("Frage aus der Sprachaufnahme");
  expectHealthy(events);
  expect(rows.some(row => row.role === "user" && row.content.includes("Frage zum Bild"))).toBe(true);
  expect(rows.some(row => row.role === "assistant" && row.content === "Medienantwort")).toBe(true);
});

for (const failure of ["vorpruefung", "edge", "lesen-nach-langsamem-schreiben"] as const) {
  test(`Telegram-Eingang bis Motor.run einschließlich echter Lesepfade: ${failure}`, async () => {
    const timeout = 800;
    process.env.TYBO_SUPABASE_TIMEOUT_MS = String(timeout);
    const f = useFakeSupabase({ respond: async request => {
      if (request.url.searchParams.has("metadata->>msgId")) {
        if (failure === "vorpruefung") return new Promise<Response>(() => {});
        return Response.json([]);
      }
      if (request.url.pathname.endsWith("/store-telegram-message")) {
        if (failure === "edge") return new Promise<Response>(() => {});
        await Bun.sleep(600);
        return Response.json({ ok: true });
      }
      return new Promise<Response>(() => {});
    } });
    cleanups.push(f.restore);
    let started = 0;
    let prompt = "";
    const inbox = createTelegramTextInbox({
      captureTopicName: async () => {}, saveMessage: message => getStore().messages.save(message),
      matchCommand: () => null, runCommand: async () => {}, agentForMention: () => null,
      isActiveAgent: () => true, topicAgent: () => "general", claimTopicQuestion: async () => false,
      askTopicAgent: async () => false, agentNames: () => ["general"],
      reply: async ({ chatId, userMessage, agentName }) => {
        expect(await runStreamingTurn({ chatId, userMessage, agentName, engine: "codex",
          sink: { progress: () => {}, notice: () => {} }, deps: {
            isSessionModeEnabled: () => false, getSettings: () => ({}), getAgentConfig: () => undefined,
            sessionEpoch: () => 0, takeHandover: () => undefined, takeCallRecap: () => undefined,
            log: async () => {}, noteStageRun: async () => {}, reportSecrets: () => [],
            buildPromptContext: opts => buildPromptContext(opts, { profile: async () => "", core: async () => "", claudeNotes: async () => "" }),
            getEngine: () => ({ id: "codex", describe: () => "Testmotor", run: async request => {
              started = performance.now(); prompt = request.prompt;
              return { engine: "codex", text: "Testantwort", isError: false };
            } }),
          } })).toBe("Testantwort");
      },
    });
    const start = performance.now();
    await inbox({ chat: { id: 42 }, message: { text: "Frage an den Testmotor", message_id: 1 }, reply: async () => ({}) });
    expect(started).toBeGreaterThan(start);
    // Erfolgreiches Speichern hat eine eigene Frist vor dem Chat-Kern.
    // Bei einer hängenden Schreibanfrage überspringt dieser die Lesezugriffe.
    const saveDelayMs = failure === "lesen-nach-langsamem-schreiben" ? 600 : 0;
    expect(started - start).toBeLessThan(saveDelayMs + timeout + 350);
    expect(prompt).toContain("Frage an den Testmotor");
    expect(f.requests.some(request => request.signal?.aborted)).toBe(true);
  });
}

for (const route of ["kein-motor", "drei-versuche", "befehl", "job-antwort"] as const) {
  test(`gesunde Datenbank nach langer Antwort ohne engine.run: ${route}`, async () => {
    const advance = elapsedClock();
    const timeout = 500;
    process.env.TYBO_SUPABASE_TIMEOUT_MS = String(timeout);
    const rows: Message[] = [];
    const events: SavedMessageEvent[] = [];
    const f = useFakeSupabase({ rows: () => rows, respond: request => {
      if (request.method === "POST" && (request.url.pathname.endsWith("/store-telegram-message") || request.url.pathname === "/rest/v1/messages")) {
        rows.push({ ...JSON.parse(request.body), id: rows.length + 1 });
        return Response.json({ ok: true, embedded: true });
      }
    } });
    cleanups.push(f.restore, onMessageSaved(event => events.push(event)));
    const saveAnswer = async (text: string) => {
      expect(await getStore().messages.save({ chat_id: "42", role: "assistant", content: text })).toBe(true);
    };
    const slowAnswer = async () => {
      await advance(timeout + 50);
      await saveAnswer("Lange Testantwort");
    };
    let engineRuns = 0;
    const inbox = createTelegramTextInbox({
      captureTopicName: async () => {}, saveMessage: message => getStore().messages.save(message),
      jobReply: async ctx => {
        if (route !== "job-antwort") return false;
        await getStore().messages.save({ chat_id: "42", role: "user", content: ctx.message!.text! });
        await slowAnswer();
        return true;
      },
      matchCommand: text => commandRegistry.match(text, "telegram"), runCommand: slowAnswer,
      agentForMention: () => null, isActiveAgent: () => true, topicAgent: () => "general",
      claimTopicQuestion: async () => false, askTopicAgent: async () => false, agentNames: () => ["general"],
      reply: async ({ chatId, userMessage, agentName }) => {
        const answer = await runStreamingTurn({ chatId, userMessage, agentName,
          ...(route === "drei-versuche" ? { engine: "codex" as const, priorAttempts: Array.from({ length: 3 }, () => ({
            stage: { engine: "codex" as const }, result: { engine: "codex" as const, text: "", isError: true },
          })) } : {}),
          sink: { progress: () => {}, notice: () => {} }, deps: {
            getSettings: () => ({}), getAgentConfig: () => undefined, sessionEpoch: () => 0,
            takeCallRecap: () => undefined, reportSecrets: () => [],
            resolveEngine: async () => ({ kind: "none", requested: "codex", source: "settings", order: [], skipped: [] }),
            buildPromptContext: opts => buildPromptContext(opts, { profile: async () => "", core: async () => "", claudeNotes: async () => "" }),
            getEngine: () => ({ id: "codex", describe: () => "Testmotor", run: async () => {
              engineRuns++;
              throw new Error("Dieser Weg darf keinen Motor starten");
            } }),
            runFallbackChain: async () => {
              // Auch innerhalb der Ersatzkette gilt die Vorbereitungsfrist nicht mehr.
              await slowAnswer();
              return { text: "Lange Testantwort", source: "openrouter" };
            },
          } });
        await saveAnswer(answer);
      },
    });
    await inbox({ chat: { id: 42 }, message: { text: route === "befehl" ? "/help" : "Testfrage", message_id: 1 }, reply: async () => ({}) });
    expect(engineRuns).toBe(0);
    expect(events.some(event => event.metadata.database_notice)).toBe(false);
    expect(getMessageQueue().outage()).toBeNull();
    expect(getMessageQueue().entries()).toEqual([]);
    expect(supabaseUnavailable()).toBe(false);
    expect(rows.some(row => row.role === "assistant" && row.content === "Lange Testantwort")).toBe(true);
    expect(rows.at(-1)?.role).toBe("assistant");
  });
}
