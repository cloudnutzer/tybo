import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createWebServer, TELEGRAM_ACTIVITY_PATH } from "../src/web/server";
import { ConversationStore } from "../src/web/store";
import type { SavedMessageEvent } from "../src/lib/store/events";

test("Web-Aktivität: Antwort, übernommene Meldung und Ziel-Antwort, nie eigene Nachricht oder Inhalt", async () => {
  const dir = await mkdtemp(join(tmpdir(), "web-activity-"));
  const store = new ConversationStore({ dir });
  const conversation = await store.createConversation("general");
  let answer: ((reply: { text: string }) => void) | undefined;
  let noticeHook: ((event: SavedMessageEvent) => void | Promise<void>) | undefined;
  const server = await createWebServer({ host: "127.0.0.1", port: 0, password: "test-passwort-lang", allowedHosts: [] }, {
    conversationStore: store, dataDir: dir, sessionFile: join(dir, "sessions.json"),
    chat: { runTurn: () => new Promise(resolve => { answer = resolve; }), stop() {} },
    webNotices: { page: async () => [], onMessageSaved: hook => { noticeHook = hook; return () => {}; } },
    log: () => {},
  });
  const abort = new AbortController();
  const until = async (check: () => boolean) => {
    const end = Date.now() + 3000;
    while (!check()) { if (Date.now() > end) throw new Error("Aktivität fehlt"); await Bun.sleep(5); }
  };
  try {
    const origin = server.url;
    const login = await fetch(`${origin}/api/login`, { method: "POST", headers: { origin }, body: JSON.stringify({ password: "test-passwort-lang" }) });
    const headers = { origin, cookie: login.headers.get("set-cookie")!.split(";")[0] };
    const response = await fetch(`${origin}${TELEGRAM_ACTIVITY_PATH}`, { headers, signal: abort.signal });
    const reader = response.body!.getReader();
    let stream = "";
    const consume = (async () => { try { for (;;) { const part = await reader.read(); if (part.done) return; stream += new TextDecoder().decode(part.value); } } catch {} })();
    const activities = () => stream.split("\n\n").filter(e => e.startsWith("event: activity")).map(e => JSON.parse(e.split("data: ")[1]));
    await fetch(`${origin}/api/conversations/${conversation.id}/messages`, { method: "POST", headers, body: JSON.stringify({ text: "Eigene geheime Nachricht" }) });
    await until(() => !!answer);
    expect(activities()).toEqual([]);
    expect((await store.getConversation(conversation.id))?.lastActivity).toBeUndefined();
    answer!({ text: "Geheime Antwort" });
    await until(() => activities().length === 1);
    const notice: SavedMessageEvent = { chatId: `web:${conversation.id}`, role: "assistant", content: "Geheime Meldung", createdAt: new Date().toISOString(), metadata: { display_only: true, source: "ziel", msgId: crypto.randomUUID() } };
    await noticeHook!(notice);
    await until(() => activities().length === 2);
    await noticeHook!(notice);
    await server.postToConversation(conversation.id, { text: "Geheime Ziel-Antwort", agent: "general" });
    await until(() => activities().length === 3);
    expect(activities().every(a => a.id === conversation.id && Object.keys(a).sort().join() === "id,lastActivity")).toBe(true);
    expect(stream).not.toMatch(/Geheim|geheim|Nachricht|Antwort|ziel-meldung/);
    expect((await store.getConversation(conversation.id))?.lastActivity).toBe(activities().at(-1).lastActivity);
    const listed = await (await fetch(`${origin}/api/conversations`, { headers })).json();
    expect(listed.conversations[0].lastActivity).toBe(activities().at(-1).lastActivity);
    abort.abort();
    await consume;
  } finally {
    abort.abort();
    answer?.({ text: "" });
    await server.stop();
    await rm(dir, { recursive: true, force: true });
  }
});
