/** Gegenproben für Nachrichtendekoration, späte Push-Bindung und die Server-Abos. */
import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ChatHub, toApiMessage } from "../src/web/chat";
import type { ChoiceChange, ChoicePort } from "../src/web/choices";
import { createServerConversations } from "../src/web/server-conversations";
import { createServerLifecycle } from "../src/web/server-lifecycle";
import { createReplyNotifier, type ServerPushState } from "../src/web/server-push";
import { createServerSubscriptions } from "../src/web/server-subscriptions";
import { ConversationStore } from "../src/web/store";
import type { TelegramLiveEvent } from "../src/web/telegram";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), "web-server-adapters-"));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  const store = new ConversationStore({ dir });
  await store.load();
  const conversation = await store.createConversation("general");
  const hub = new ChatHub({ store });
  cleanups.push(async () => { hub.close(); });
  return { store, conversation, hub };
}

async function waitFor(check: () => boolean) {
  const deadline = Date.now() + 2000;
  while (!check()) {
    if (Date.now() >= deadline) throw new Error("Erwartetes Ereignis fehlt");
    await Bun.sleep(5);
  }
}

test("Dekoration entfernt choice und choiceId wirklich, ohne die gespeicherte Nachricht zu ändern", async () => {
  const { store, conversation } = await fixture();
  const message = toApiMessage(await store.appendMessage(conversation.id, { role: "assistant", text: "Frage" }));
  const withChoice = { ...message, choiceId: "frage", choice: { id: "alt", state: "open" as const, options: [] } };
  const helpers = createServerConversations({ deps: {}, store, log() {} });
  const decorated = await helpers.decorateMessage(conversation.id, withChoice);
  expect(Object.hasOwn(decorated, "choice")).toBe(false);
  expect(Object.hasOwn(decorated, "choiceId")).toBe(false);
  expect(withChoice.choice.id).toBe("alt");
  expect(withChoice.choiceId).toBe("frage");
});

test("nicht lesbare Rückfrage behält nur choiceId; später eingesetzter Port wird frisch gelesen", async () => {
  const { store, conversation } = await fixture();
  const message = toApiMessage(await store.appendMessage(conversation.id, { role: "assistant", text: "Frage" }));
  const withChoice = { ...message, choiceId: "frage", choice: { id: "alt", state: "open" as const, options: [] } };
  const logs: string[] = [];
  const deps: { choices?: Pick<ChoicePort, "view"> } = {
    choices: { async view() { throw new TypeError("PRIVATE-FEHLERMELDUNG"); } },
  };
  const helpers = createServerConversations({ deps, store, log: line => logs.push(line) });
  const [failed] = await helpers.decorateAll(conversation.id, [withChoice]);
  expect(Object.hasOwn(failed, "choice")).toBe(false);
  expect(failed.choiceId).toBe("frage");
  expect(logs).toHaveLength(1);
  expect(logs.join()).not.toContain("PRIVATE-FEHLERMELDUNG");
  deps.choices = { view: async id => ({ id, state: "done", options: [] }) };
  expect(await helpers.decorateMessage(conversation.id, withChoice)).toMatchObject({ choice: { id: "frage", state: "done" } });
});

test("Antwort-Hook liest den später gesetzten Push und protokolliert nur den Fehlernamen", async () => {
  const state: ServerPushState = { notifier: null };
  const logs: string[] = [];
  const reply = createReplyNotifier({ state, log: line => logs.push(line) });
  reply({ conversationId: "dm", text: "vorher", source: "web" });
  expect(logs).toEqual([]);
  const sent: string[] = [];
  state.notifier = {
    async reply(event) { sent.push(event.text); throw new TypeError("PRIVATE-FEHLERMELDUNG"); },
    choice: async () => {}, notice: async () => {},
  };
  reply({ conversationId: "dm", text: "nachher", source: "web" });
  await waitFor(() => logs.length === 1);
  expect(sent).toEqual(["nachher"]);
  expect(logs).toEqual(["Antwort-Push fehlgeschlagen (TypeError)"]);
});

test("Abos starten und enden in bisheriger Reihenfolge; Meldungsimport bleibt bis Stopp flushbar", async () => {
  const { store, hub } = await fixture();
  const events: string[] = [];
  const subscribe = (name: string) => {
    events.push(name);
    return () => { events.push(`stop:${name}`); };
  };
  const subscriptions = createServerSubscriptions({
    deps: {
      choices: { subscribe: () => subscribe("choices") },
      goals: { subscribe: () => subscribe("goals") },
      telegramLive: { subscribe: () => subscribe("live"), subscribeTopicChanges: () => subscribe("topics") },
      webNotices: { page: async () => [], onMessageSaved: () => subscribe("notices-hook"), every: () => subscribe("notices-timer") },
      engines: { subscribe: () => subscribe("engines") },
      topics: { startAutoTitle: () => subscribe("auto-title") },
    },
    store, hub, telegramHub: hub, hubFor: () => hub, push: { notifier: null }, log() {},
  });
  cleanups.push(async () => { subscriptions.stop(); });
  expect(events).toEqual(["choices", "goals", "live", "notices-hook", "notices-timer", "topics", "engines", "auto-title"]);
  expect(await subscriptions.flushNotices()).toBe(true);
  events.length = 0;
  subscriptions.stop();
  expect(events).toEqual(["stop:live", "stop:notices-timer", "stop:notices-hook", "stop:goals", "stop:choices", "stop:topics", "stop:engines", "stop:auto-title"]);
  events.length = 0;
  subscriptions.stop();
  expect(subscriptions.flushNotices()).toBeUndefined();
  expect(events).toEqual([]);
});

test("Fehler im Meldungsimport bleibt über flush sichtbar und wird nach Erholung erneut geprüft", async () => {
  const { store, hub } = await fixture();
  let failing = true;
  const logs: string[] = [];
  const subscriptions = createServerSubscriptions({
    deps: { webNotices: { async page() { if (failing) throw new TypeError("PRIVATE-FEHLERMELDUNG"); return []; }, every: () => () => {} } },
    store, hub, telegramHub: hub, hubFor: () => hub, push: { notifier: null }, log: line => logs.push(line),
  });
  cleanups.push(async () => { subscriptions.stop(); });
  expect(await subscriptions.flushNotices()).toBe(false);
  failing = false;
  expect(await subscriptions.flushNotices()).toBe(true);
  expect(logs.some(line => line.includes("TypeError"))).toBe(true);
  expect(logs.join()).not.toContain("PRIVATE-FEHLERMELDUNG");
});

test("Push-Fehler aus Choices, Telegram und importierter Meldung lassen die Nachricht erhalten", async () => {
  const { store, conversation, hub } = await fixture();
  let choice: (change: ChoiceChange) => void = () => {};
  let live: (event: TelegramLiveEvent) => void = () => {};
  const logs: string[] = [];
  const fail = async () => { throw new TypeError("PRIVATE-FEHLERMELDUNG"); };
  const push: ServerPushState = { notifier: { reply: fail, choice: fail, notice: fail } };
  const at = new Date().toISOString();
  const subscriptions = createServerSubscriptions({
    deps: {
      choices: { subscribe(listener) { choice = listener; return () => {}; } },
      telegramLive: { subscribe(listener) { live = listener; return () => {}; } },
      webNotices: { every: () => () => {}, page: async () => [{ id: "1", chat_id: `web:${conversation.id}`, role: "assistant", content: "Meldung bleibt",
        created_at: at, metadata: { display_only: true, source: "job", msgId: "12345678-1234-4234-8234-123456789abc" } }] },
    },
    store, hub, telegramHub: hub, hubFor: () => hub, push, log: line => logs.push(line),
  });
  cleanups.push(async () => { subscriptions.stop(); });
  choice({ conversationId: "dm", choice: { id: "frage", state: "open", options: [] }, created: true, copyInDm: false });
  const message = toApiMessage(await store.appendMessage(conversation.id, { role: "assistant", text: "Live-Meldung", kind: "notice" }));
  live({ conversationId: "dm", at, message });
  expect(await subscriptions.flushNotices()).toBe(true);
  await waitFor(() => logs.length >= 3);
  expect(logs.filter(line => line === "Rückfragen-Push fehlgeschlagen (TypeError)")).toHaveLength(1);
  expect(logs.filter(line => line === "Meldungs-Push fehlgeschlagen (TypeError)")).toHaveLength(2);
  expect(logs.join()).not.toContain("PRIVATE-FEHLERMELDUNG");
  expect((await store.getMessages(conversation.id)).map(m => m.text)).toContain("Meldung bleibt");
});

test("Meldung nach einem Turn bleibt trotz Push-Fehler abgelegt", async () => {
  const { store, conversation, hub } = await fixture();
  const logs: string[] = [];
  const lifecycle = createServerLifecycle({
    config: { host: "127.0.0.1" }, deps: {}, store, hub, telegramHub: hub, hubs: [hub], hubFor: () => hub,
    presence: { isVisible: () => false }, onReply() {},
    push: { notifier: { reply: async () => {}, choice: async () => {}, async notice() { throw new TypeError("PRIVATE-FEHLERMELDUNG"); } } },
    subscriptions: { flushNotices: () => undefined, stop() {} }, accessState: { cliToken: null, sessions: { flush: async () => {} } }, callManager: null,
    server: { port: 3199, stop: async () => {} }, log: line => logs.push(line),
  });
  cleanups.push(() => lifecycle.stop());
  expect(await lifecycle.postToConversation(conversation.id, { text: "Meldung bleibt", kind: "notice", source: "job" })).toBe(true);
  await waitFor(() => logs.length > 0);
  expect(logs).toEqual(["Meldungs-Push fehlgeschlagen (TypeError)"]);
  expect((await store.getMessages(conversation.id)).map(m => m.text)).toEqual(["Meldung bleibt"]);
});
