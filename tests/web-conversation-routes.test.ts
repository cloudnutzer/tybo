/** Gegenproben zu den Modulgrenzen aus Issue #789, mit echten HTTP-Routen. */
import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ChatHub } from "../src/web/chat";
import { createConversationActionRoutes } from "../src/web/conversation-action-routes";
import { createConversationMessageRoutes } from "../src/web/conversation-message-routes";
import { createDemoEngines, createDemoSettings } from "../src/web/demo";
import type { GoalCard } from "../src/web/goals";
import { createWebServer, TELEGRAM_ACTIVITY_PATH, TELEGRAM_RIGHTS_PATH, type WebServer, type WebServerDeps } from "../src/web/server";
import { ConversationStore, webSessionKey } from "../src/web/store";
import { ACTIVITY_STREAM, createTopicRoutes } from "../src/web/topic-routes";
import { UploadStore } from "../src/web/uploads";
import { topicEnv, topicSource } from "./topic-fixture";

const cleanup: { server: WebServer; dir: string }[] = [];
afterEach(async () => {
  for (const { server, dir } of cleanup.splice(0)) {
    await server.stop();
    await rm(dir, { recursive: true, force: true });
  }
});

async function start(overrides: WebServerDeps = {}) {
  const dir = await mkdtemp(join(tmpdir(), "tybo-conversation-routes-"));
  const store = new ConversationStore({ dir: join(dir, "conversations") });
  await store.load();
  const deps: WebServerDeps = {
    sessionFile: join(dir, "sessions.json"), conversationStore: store,
    uiVersion: "test", log() {}, ...overrides,
  };
  const server = await createWebServer({ host: "127.0.0.1", port: 0, password: "test-passwort-lang", allowedHosts: [] }, deps);
  cleanup.push({ server, dir });
  const login = await fetch(`${server.url}/api/login`, {
    method: "POST", headers: { origin: server.url }, body: JSON.stringify({ password: "test-passwort-lang" }),
  });
  expect(login.status).toBe(200);
  const cookie = login.headers.get("set-cookie")!.split(";")[0]!;
  const api = (path: string, method = "GET", body?: unknown) => fetch(`${server.url}${path}`, {
    method, headers: { origin: server.url, cookie, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { dir, store, deps, api };
}

test("Topic-Schutz und fehlender Manager kommen vor jedem Nachschlagen, fremde Pfade bleiben 404", async () => {
  const ctx = await start();
  const lookups: string[] = [];
  ctx.deps.telegram = {
    listConversations: async () => ({ dm: null, topics: [] }),
    getConversation: async id => { lookups.push(id); return null; },
    history: async () => null,
  };
  for (const id of ["dm", "topic-1"]) {
    for (const [action, method] of [["", "PATCH"], ["", "DELETE"], ["/close", "POST"], ["/reopen", "GET"]]) {
      const res = await ctx.api(`/api/conversations/${id}${action}`, method, method === "GET" ? undefined : {});
      expect(res.status).toBe(405);
      expect(action ? res.headers.get("allow") ?? "" : res.headers.get("allow")).toBe(action ? "" : "GET");
    }
  }
  for (const [action, method] of [["", "PATCH"], ["", "DELETE"], ["/close", "POST"], ["/reopen", "GET"]]) {
    expect((await ctx.api(`/api/conversations/topic-7${action}`, method)).status).toBe(503);
  }
  expect(lookups).toEqual([]);
  const env = await topicEnv(ctx.dir);
  ctx.deps.topics = env.manager;
  expect((await ctx.api("/api/conversations/topic-7", "PATCH", {})).status).toBe(404);
  expect(lookups).toEqual(["topic-7"]);
  const unknown = await ctx.api("/api/conversations/topic-7/unbekannt");
  expect(unknown.status).toBe(404);
  expect(await unknown.json()).toEqual({ error: "Nicht gefunden" });
  expect(lookups).toEqual(["topic-7"]);
});

test("Liste, Neuanlage und Topic-Agent lesen aktuelle Ports und die aktuelle Agentenabfrage", async () => {
  const names = ["general"];
  const ctx = await start({ agents: () => names.map(name => ({ name, label: name })) });
  const before = await (await ctx.api("/api/conversations")).json();
  expect(before).toMatchObject({ telegramConfigured: false, storeBackend: "file", telegram: { dm: null, topics: [] } });
  expect((await ctx.api("/api/conversations", "POST", { agent: "custom" })).status).toBe(400);
  const env = await topicEnv(ctx.dir);
  ctx.deps.telegram = topicSource(env);
  ctx.deps.topics = env.manager;
  ctx.deps.telegramConfigured = true;
  ctx.deps.storeBackend = "supabase";
  ctx.deps.engines = createDemoEngines(createDemoSettings({ engine: { default: "codex" } }));
  names.push("custom");
  const created = await ctx.api("/api/conversations", "POST", { agent: "custom" });
  expect(created.status).toBe(201);
  const { conversation } = await created.json();
  expect(conversation.id).toMatch(/^topic-/);
  expect((await ctx.api(`/api/conversations/${conversation.id}`, "PATCH", { agent: "custom" })).status).toBe(200);
  names.pop();
  expect((await ctx.api(`/api/conversations/${conversation.id}`, "PATCH", { agent: "custom" })).status).toBe(400);
  const listed = await (await ctx.api("/api/conversations")).json();
  expect(listed).toMatchObject({ telegramConfigured: true, storeBackend: "supabase", engine: { default: "codex" } });
  expect(listed.telegram.topics).toContainEqual(expect.objectContaining({ id: conversation.id, agent: "custom", engine: "codex" }));
  expect((await ctx.api(TELEGRAM_RIGHTS_PATH)).status).toBe(200);
  ctx.deps.telegram = undefined;
  ctx.deps.topics = undefined;
  ctx.deps.engines = undefined;
  const web = await ctx.api("/api/conversations", "POST");
  expect(web.status).toBe(201);
  expect((await web.json()).conversation.id).not.toMatch(/^topic-/);
  expect(await (await ctx.api(TELEGRAM_RIGHTS_PATH)).json()).toEqual({ manageTopics: false, deleteMessages: false, group: false });
});

test("Befehle, Ziele, Choices und Reset behalten nach dem Start ausgetauschte Ports", async () => {
  const ctx = await start();
  const { id } = await ctx.store.createConversation("general");
  const base = `/api/conversations/${id}`;
  expect((await ctx.api("/api/commands")).status).toBe(503);
  expect((await ctx.api(`${base}/reset`, "POST")).status).toBe(503);
  expect((await ctx.api(`${base}/choices?ids=frage`)).status).toBe(503);
  expect(await (await ctx.api(`${base}/goal`)).json()).toEqual({ card: null });
  const seen: string[] = [];
  ctx.deps.commands = {
    list: source => [{ name: "probe", aliases: [], description: source, args: "none", argsHint: "" }],
    match: () => ({ name: "probe", whileBusy: false }),
    run: async request => { seen.push(`command:${request.conversationId}:${request.source}`); return {}; },
  };
  expect((await (await ctx.api("/api/commands")).json()).commands[0].description).toBe("web");
  const command = await ctx.api(`${base}/messages`, "POST", { text: "/probe" });
  expect(command.status).toBe(202);
  expect((await command.json()).command).toBe("probe");
  const card: GoalCard = { goalId: 17, goal: "Probe", agent: "general", status: "paused", running: false, turnsUsed: 1, maxTurns: 2, actions: ["stop"] };
  ctx.deps.goals = {
    get: async conversationId => { seen.push(`goal:${conversationId}`); return card; },
    act: async () => ({ status: "ok", card: null }), subscribe: () => () => {},
  };
  expect(await (await ctx.api(`${base}/goal`)).json()).toEqual({ card });
  const choice = { id: "frage", options: [], state: "expired" as const };
  ctx.deps.choices = {
    view: async (choiceId, conversationId) => { seen.push(`choice:${conversationId}:${choiceId}`); return choice; },
    decide: async () => ({ status: "expired", choice }), subscribe: () => () => {},
  };
  expect(await (await ctx.api(`${base}/choices?ids=frage`)).json()).toEqual({ choices: [choice] });
  ctx.deps.resetConversation = async conversationId => {
    seen.push(`reset:${conversationId}`);
    return { status: "done", reset: 1, sessionMode: true };
  };
  expect((await ctx.api(`${base}/reset`, "POST")).status).toBe(200);
  expect(seen).toEqual([`command:${id}:web`, `goal:${id}`, `choice:${id}:frage`, `reset:${id}`]);
  ctx.deps.commands = undefined;
  ctx.deps.goals = undefined;
  ctx.deps.choices = undefined;
  ctx.deps.resetConversation = undefined;
  expect((await ctx.api("/api/commands")).status).toBe(503);
  expect(await (await ctx.api(`${base}/goal`)).json()).toEqual({ card: null });
  expect((await ctx.api(`${base}/choices?ids=frage`)).status).toBe(503);
  expect((await ctx.api(`${base}/reset`, "POST")).status).toBe(503);
});

test("Löschen nutzt aktuelle Ablage- und Aufräumports und hält die Freigabe bis zum Ende", async () => {
  const ctx = await start();
  const { id } = await ctx.store.createConversation("general");
  const path = `/api/conversations/${id}`;
  expect((await ctx.api(path, "DELETE", { deleteHistory: true })).status).toBe(503);
  const calls: string[] = [];
  const key = webSessionKey(id);
  ctx.deps.storeBackend = "supabase";
  ctx.deps.prepareConversationDelete = async session => {
    expect(session).toBe(key);
    calls.push("sperren");
    return () => { calls.push("freigeben"); };
  };
  ctx.deps.deleteMessageHistory = async (chat, session) => {
    expect([chat, session]).toEqual([key, key]);
    calls.push("verlauf");
    throw new Error("Testfehler");
  };
  expect((await ctx.api(path, "DELETE", { deleteHistory: true })).status).toBe(503);
  expect(await ctx.store.getConversation(id)).not.toBeNull();
  expect(calls).toEqual(["sperren", "verlauf", "freigeben"]);
  calls.length = 0;
  ctx.deps.deleteMessageHistory = async () => { calls.push("verlauf"); };
  const uploads = new UploadStore({ dir: join(ctx.dir, "uploads") });
  uploads.removeConversation = async conversationId => {
    expect(conversationId).toBe(id);
    expect(await ctx.store.getConversation(id)).toBeNull();
    calls.push("anhaenge");
  };
  ctx.deps.uploads = uploads;
  ctx.deps.resetSession = async session => { expect(session).toBe(key); calls.push("session"); };
  expect((await ctx.api(path, "DELETE", { deleteHistory: true })).status).toBe(200);
  expect(calls).toEqual(["sperren", "verlauf", "anhaenge", "session", "freigeben"]);
});

test("Topic-Aktionen laden Aktivität nur für Abruf, Verwaltung ohne Unteraktion, close und reopen", async () => {
  const ctx = await start();
  const env = await topicEnv(ctx.dir);
  await env.names.saveTopicName(7, "Sieben");
  const source = topicSource(env);
  const lookups: (boolean | undefined)[] = [];
  ctx.deps.telegram = { ...source, getConversation: async (id, options) => {
    lookups.push(options?.activity);
    return source.getConversation(id, options);
  } };
  ctx.deps.topics = env.manager;
  const cases: [string, string, boolean, number][] = [
    ["", "GET", true, 200], ["", "PATCH", true, 400],
    ["/close", "POST", true, 200], ["/reopen", "POST", true, 200],
    ["/messages", "GET", false, 200], ["/goal", "GET", false, 200],
    ["/reset", "POST", false, 503], ["/stop", "POST", false, 200],
    ["/choices?ids=frage", "GET", false, 503],
  ];
  for (const [action, method, activity, status] of cases) {
    lookups.length = 0;
    expect((await ctx.api(`/api/conversations/topic-7${action}`, method)).status).toBe(status);
    expect(lookups).toEqual([activity]);
  }
});

test("beide Ereigniswege halten vor subscribe offen und prüfen die Anmeldung weiterhin live", async () => {
  const ctx = await start();
  const hub = new ChatHub({ store: ctx.store, log() {} });
  const calls: string[] = [];
  let authorized = true;
  let checkAuth = () => false;
  const auth = { session: "sitzung", isAuthorized: () => authorized, source: "web" as const, tunneled: false };
  hub.subscribe = (id, _signal, options) => {
    calls.push(id);
    if (!options?.isAuthorized) throw new Error("Anmeldeprüfung fehlt");
    expect(options.session).toBe("sitzung");
    expect(options.initialStatus).toBe(id === ACTIVITY_STREAM ? false : undefined);
    checkAuth = options.isAuthorized;
    return new Response(null);
  };
  const actions = createConversationActionRoutes({ deps: {}, store: ctx.store, log() {} });
  const messages = createConversationMessageRoutes({ deps: {}, log() {} });
  const topics = createTopicRoutes({ deps: {}, telegramHub: hub, agentNames: new Set(["general"]), messages, actions, decorateAll: async (_id, all) => all, log() {} });
  const req = new Request(`http://localhost${TELEGRAM_ACTIVITY_PATH}`);
  const keepOpen = () => { calls.push("offen"); };
  expect(actions.events({ target: hub, id: "dm", req, auth, keepOpen }).status).toBe(200);
  expect(calls).toEqual(["offen", "dm"]);
  expect(checkAuth()).toBe(true);
  authorized = false;
  expect(checkAuth()).toBe(false);
  authorized = true;
  calls.length = 0;
  expect((await topics.activity({ req, path: TELEGRAM_ACTIVITY_PATH, method: "GET", auth, keepOpen }))?.status).toBe(200);
  expect(calls).toEqual(["offen", ACTIVITY_STREAM]);
  authorized = false;
  expect(checkAuth()).toBe(false);
});
