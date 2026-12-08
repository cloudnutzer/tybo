/** Gemeinsame Sperre und Herkunft mit echten Turn-Adaptern, ohne Modell oder Telegram-Aufruf. */
import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { abortAllExecutions, abortExecutions, isExecutionActive, runExecution } from "../src/lib/execution-context";
import type { TurnOptions } from "../src/lib/chat-turn";
import { createBotChat, createTelegramChat, conversationSessionKey, type WebSavedMessage } from "../src/web/bot-turn";
import { toTelegramApiMessage } from "../src/web/bot-telegram";
import { createBotInbox } from "../src/web/bot-inbox";
import { ChatHub } from "../src/web/chat";
import { ConversationStore } from "../src/web/store";
import { createTelegramMessageLog } from "../src/web/telegram";
import { UploadStore } from "../src/web/uploads";
import { createAskRoute } from "../src/web/ask";

const dirs: string[] = [];
afterEach(async () => { abortAllExecutions(); for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true }); });
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { resolve, promise };
}

async function rig(id: string) {
  const dir = await mkdtemp(join(tmpdir(), "tybo-ask-adapter-"));
  dirs.push(dir);
  const store = new ConversationStore({ dir });
  const conversation = id === "web" ? await store.createConversation("general") : { id, agent: "general" };
  const saved: WebSavedMessage[] = [];
  const calls: TurnOptions[] = [];
  const mirrors: string[] = [];
  const deps = {
    userId: "1234", groupId: () => "-1009", agentForTopic: () => "general",
    uploads: new UploadStore({ dir: join(dir, "uploads") }),
    runStreamingTurn: async (input: TurnOptions) => { calls.push(input); return "Antwort"; },
    saveMessage: async (message: WebSavedMessage) => { saved.push(message); return true; },
    processIntents: async () => {}, abortEngineCalls: abortExecutions,
    isShuttingDown: () => false, scheduleRestartCheck() {},
    sendPlain: async (_id: string, text: string) => { mirrors.push(text); },
    sendAsAgent: async () => { mirrors.push("Antwort"); }, log() {},
  };
  const hub = new ChatHub({ store: id === "web" ? store : createTelegramMessageLog(), chat: id === "web" ? createBotChat(deps) : createTelegramChat(deps) });
  const storage = createBotInbox(deps);
  const route = createAskRoute({ target: async () => conversation, hubFor: () => hub, storage });
  const send = () => route.handle({ req: new Request("http://localhost/api/ask"), method: "POST", body: JSON.stringify({ text: "/stop", conversationId: conversation.id }),
    auth: { source: "device", session: "test", tunneled: true, isAuthorized: () => true }, keepOpen() {} });
  return { conversation, key: conversationSessionKey(conversation.id, deps)!, hub, store, route, send, saved, calls, mirrors, storage };
}

for (const id of ["web", "dm", "topic-42"])
  test(`${id}: Quelle web und via app dauerhaft, Slash-Text an Motor, keine Telegram-Spiegelung`, async () => {
    const f = await rig(id);
    expect(await (await f.send()).json()).toMatchObject({ status: "fertig", text: "Antwort" });
    await f.hub.idle();
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0].userMessage).toBe("/stop");
    expect(f.saved.filter(m => m.role === "user")).toMatchObject([{ metadata: { channel: "web", via: "app" } }]);
    expect(f.mirrors).toEqual([]);
    expect(isExecutionActive(f.key)).toBe(false);
    if (id !== "web") {
      const message = f.saved.find(m => m.role === "user")!;
      expect(toTelegramApiMessage({ ...message, id: "1", metadata: message.metadata ?? null, created_at: message.created_at ?? new Date().toISOString() }, new Set(), f.conversation.id)).toMatchObject({ via: "app", role: "user" });
    }
  });

for (const id of ["dm", "topic-42", "web"])
  test(`${id}: bereits laufende gemeinsame Ausführung blockiert ask vor Speichern und Motor`, async () => {
    const f = await rig(id);
    const started = deferred(), release = deferred();
    const telegram = runExecution(f.key, "general", async () => { started.resolve(); await release.promise; });
    await started.promise;
    expect(f.hub.isRunning(f.conversation.id)).toBe(false);
    const response = await f.send();
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ status: "besetzt" });
    expect(f.saved).toEqual([]);
    expect(f.calls).toEqual([]);
    release.resolve();
    await telegram;
  });

test("Vormerkung vor langsamer Ablage: späterer Telegram-Turn wartet auf den App-Turn", async () => {
  const f = await rig("web");
  const saving = deferred(), release = deferred();
  const append = f.store.appendMessage.bind(f.store);
  f.store.appendMessage = async (id, message) => {
    if (message.role === "user") { saving.resolve(); await release.promise; }
    return append(id, message);
  };
  const response = f.send();
  await saving.promise;
  expect(isExecutionActive(f.key)).toBe(true);
  const order: string[] = [];
  const telegram = runExecution(f.key, "general", async () => { order.push("Telegram"); });
  await Bun.sleep(10);
  expect(order).toEqual([]);
  release.resolve();
  expect((await response).status).toBe(200);
  await f.hub.idle();
  await telegram;
  expect(f.calls).toHaveLength(1);
  expect(order).toEqual(["Telegram"]);
  expect(isExecutionActive(f.key)).toBe(false);
});
