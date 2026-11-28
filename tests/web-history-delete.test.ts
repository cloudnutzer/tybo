import { afterAll, afterEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { getStore } from "../src/lib/store";
import { setTopicMapping } from "../src/lib/topic-setup";
import { webSessionKey } from "../src/web/store";
import { topicSessionKey } from "../src/web/topics";
import type { WebServer } from "../src/web/server";
import { deletionFixture } from "./deletion-fixture";
import { GROUP, topicEnv, topicServer, telegramError, type ServerCtx } from "./topic-fixture";

const root = await mkdtemp(join(tmpdir(), "web-history-delete-"));
const servers: WebServer[] = [];
let restore: (() => void) | undefined;
afterEach(async () => { restore?.(); restore = undefined; for (const server of servers.splice(0)) await server.stop(); });
afterAll(() => rm(root, { recursive: true, force: true }));
// HTTP zum lokalen Testserver bleibt real, sämtliche Datenbankaufrufe gehen an die Attrappe.
const http = globalThis.fetch;
function request(ctx: ServerCtx, id: string, body?: unknown, method = "DELETE") {
  return http(`${ctx.origin}/api/conversations/${id}`, { method,
    headers: { cookie: ctx.cookie, origin: ctx.origin }, body: body === undefined ? undefined : JSON.stringify(body) });
}
function database(chatId: string, key: string) {
  const f = deletionFixture({ messages: [{ id: "1", chat_id: chatId, session_key: key, content: "vertraulich", metadata: {} }] });
  restore = f.restore;
  return f;
}

test.each([false, true])("Web-Gespräch: Verlauf ausdrücklich löschen = %s", async deleteHistory => {
  const order: string[] = [];
  let release = false;
  const ctx = await topicServer(root, servers, null, { storeBackend: "supabase",
    prepareConversationDelete: async () => { order.push("prepare"); return () => { release = true; }; },
    deleteMessageHistory: async (chat, key) => {
      expect(order).toEqual(["prepare"]);
      expect(await ctx.store.getConversation(id)).not.toBeNull();
      order.push("database");
      return getStore().messages.deleteSession(chat, key);
    },
  });
  const { id } = await ctx.store.createConversation("general");
  const key = webSessionKey(id);
  const f = database(key, key);
  expect((await request(ctx, id, deleteHistory ? { deleteHistory: true } : undefined)).status).toBe(200);
  expect(await ctx.store.getConversation(id)).toBeNull();
  expect(f.tables.messages).toHaveLength(deleteHistory ? 0 : 1);
  expect(release).toBe(true);
});

test("Datenbankfehler: lokaler Verlauf und Session bleiben, Sperre wird frei", async () => {
  let resets = 0;
  let releases = 0;
  const ctx = await topicServer(root, servers, null, { storeBackend: "supabase",
    prepareConversationDelete: async () => () => { releases++; },
    resetSession: async () => { resets++; },
    deleteMessageHistory: (chat, key) => getStore().messages.deleteSession(chat, key),
  });
  const { id } = await ctx.store.createConversation("general");
  await ctx.store.appendMessage(id, { role: "user", text: "vertraulich" });
  const f = database(webSessionKey(id), webSessionKey(id));
  f.intercept(r => r.method === "DELETE" ? new Response(null, { status: 204 }) : undefined);
  const res = await request(ctx, id, { deleteHistory: true });
  expect(res.status).toBe(503);
  expect((await res.json()).error).toContain("sichtbar");
  expect(await ctx.store.getConversation(id)).not.toBeNull();
  expect(await ctx.store.getMessages(id)).toHaveLength(1);
  expect(resets).toBe(0);
  expect(releases).toBe(1);
  expect((await request(ctx, id)).status).toBe(200);
});

test.each([false, true])("Topic: Verlauf löschen = %s, andere Topics bleiben auffindbar", async deleteHistory => {
  const env = await topicEnv(root, { deleteMessageHistory: async (chat, key) => {
    expect(env.executions.blocked).toEqual([topicSessionKey(GROUP, 7)]);
    expect(env.api.callsOf("deleteForumTopic")).toHaveLength(0);
    return getStore().messages.deleteSession(chat, key);
  } });
  await env.names.saveTopicName(7, "Sieben");
  await setTopicMapping(GROUP, 7, "general", env.mappingFile);
  const ctx = await topicServer(root, servers, env, { storeBackend: "supabase" });
  const f = database(GROUP, topicSessionKey(GROUP, 7));
  f.tables.messages.push({ id: "2", chat_id: GROUP, session_key: topicSessionKey(GROUP, 8), content: "anderes", metadata: {} });
  const res = await request(ctx, "topic-7", { confirm: "Sieben", deleteHistory });
  expect(res.status).toBe(200);
  expect(await getStore().messages.search(GROUP, "vertraulich", 10)).toHaveLength(deleteHistory ? 0 : 1);
  expect(await getStore().messages.search(GROUP, "anderes", 10)).toHaveLength(1);
  expect(env.api.callsOf("deleteForumTopic")).toHaveLength(1);
});

test.each(["database", "telegram"])("Topic: Fehler in %s nennt den tatsächlichen Stand", async failed => {
  const env = await topicEnv(root, { deleteMessageHistory: (chat, key) => getStore().messages.deleteSession(chat, key) });
  await env.names.saveTopicName(7, "Sieben");
  await setTopicMapping(GROUP, 7, "general", env.mappingFile);
  const ctx = await topicServer(root, servers, env, { storeBackend: "supabase" });
  const f = database(GROUP, topicSessionKey(GROUP, 7));
  if (failed === "database") f.intercept(r => r.method === "DELETE" ? new Response(null, { status: 403 }) : undefined);
  else env.api.fail.deleteForumTopic = telegramError("nicht möglich", 400, "deleteForumTopic");
  const res = await request(ctx, "topic-7", { confirm: "Sieben", deleteHistory: true });
  expect(res.status).toBe(failed === "database" ? 503 : 502);
  expect((await res.json()).error).toContain(failed === "database" ? "sichtbar" : "Verlauf gelöscht, Topic besteht noch");
  expect((await env.state.get(GROUP, 7)).deleted).not.toBe(true);
  expect(env.api.callsOf("deleteForumTopic")).toHaveLength(failed === "database" ? 0 : 1);
  expect(f.tables.messages).toHaveLength(failed === "database" ? 1 : 0);
});

test("ohne Datenbank und für Direktchat, General sowie fremde Schlüssel kein Verlaufslöschen", async () => {
  let deleted = 0;
  const env = await topicEnv(root, { deleteMessageHistory: async () => { deleted++; } });
  await setTopicMapping(GROUP, 7, "general", env.mappingFile);
  await env.names.saveTopicName(7, "Sieben");
  const ctx = await topicServer(root, servers, env, { storeBackend: "file", deleteMessageHistory: async () => { deleted++; } });
  const { id } = await ctx.store.createConversation("general");
  expect((await request(ctx, id, { deleteHistory: true })).status).toBe(503);
  expect((await request(ctx, "topic-7", { confirm: "Sieben", deleteHistory: true })).status).toBe(503);
  for (const id of ["dm", "topic-1"]) expect((await request(ctx, id, { deleteHistory: true })).status).toBe(405);
  for (const id of ["dm:42", "group:-100", "topic-999"]) expect((await request(ctx, id, { deleteHistory: true })).status).toBe(404);
  for (const deleteHistory of ["true", 1, null]) expect((await request(ctx, id, { deleteHistory })).status).toBe(400);
  expect(deleted).toBe(0);
});
