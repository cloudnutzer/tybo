/** Start- und Stoppreihenfolge sowie späte CLI-Bindung des Server-Schnitts. */
import { afterEach, expect, spyOn, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionStore } from "../src/web/auth";
import { ChatHub } from "../src/web/chat";
import type { CliToken } from "../src/web/cli-token";
import { generateVapidKeys } from "../src/web/push";
import { PushSubscriptionStore } from "../src/web/push-store";
import { createWebServer, type WebServer } from "../src/web/server";
import { createServerLifecycle } from "../src/web/server-lifecycle";
import { ConversationStore } from "../src/web/store";
import { UploadStore } from "../src/web/uploads";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function root() {
  const dir = await mkdtemp(join(tmpdir(), "web-server-lifecycle-"));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test("Start: Sessions, Speicher, Web-Hub, Push-Abos, Telegram-Hub, Abos, Listener, Uploads, CLI-Schlüssel", async () => {
  const dir = await root();
  const events: string[] = [];
  const cliTokenFile = join(dir, "cli-token");
  await writeFile(cliTokenFile, "vorher");
  const loadSessions = SessionStore.prototype.load;
  const sessionSpy = spyOn(SessionStore.prototype, "load").mockImplementation(async function(this: SessionStore) {
    events.push("sessions");
    await loadSessions.call(this);
  });
  const loadStore = ConversationStore.prototype.load;
  const storeSpy = spyOn(ConversationStore.prototype, "load").mockImplementation(async function(this: ConversationStore) {
    events.push("store");
    await loadStore.call(this);
  });
  const loadPush = PushSubscriptionStore.prototype.load;
  const pushSpy = spyOn(PushSubscriptionStore.prototype, "load").mockImplementation(async function(this: PushSubscriptionStore) {
    events.push("push");
    await loadPush.call(this);
  });
  const serve = Bun.serve;
  const serveSpy = spyOn(Bun, "serve").mockImplementation(options => {
    events.push("listen");
    return serve(options);
  });
  const uploads = new UploadStore({ dir: join(dir, "uploads") });
  const uploadSpy = spyOn(uploads, "start").mockImplementation(() => {
    events.push("uploads");
    expect(readFileSync(cliTokenFile, "utf8")).toBe("vorher");
  });
  let server: WebServer | undefined;
  try {
    server = await createWebServer({ host: "127.0.0.1", port: 0, password: "test-passwort-123", allowedHosts: [] }, {
      sessionFile: join(dir, "sessions.json"), dataDir: join(dir, "web"), cliTokenFile, uploads,
      uiVersion: "test", log() {},
      get chat() { events.push("web-hub"); return undefined; },
      get telegramChat() { events.push("telegram-hub"); return undefined; },
      push: { keys: await generateVapidKeys(), subject: "mailto:test@example.com" },
      telegramLive: { subscribe() { events.push("live"); return () => {}; } },
    });
    expect(events).toEqual(["sessions", "store", "web-hub", "push", "telegram-hub", "live", "listen", "uploads"]);
    const token = readFileSync(cliTokenFile, "utf8");
    expect(token).not.toBe("vorher");
    // Port 0 und CLI-Schlüssel werden erst nach dem Listener gebunden und gelten dann für Anfragen.
    const response = await fetch(`${server.url}/api/me`, { headers: { authorization: `Bearer ${token}` } });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ authenticated: true });
    await server.stop();
    expect(existsSync(cliTokenFile)).toBe(false);
  } finally {
    await server?.stop();
    for (const spy of [sessionSpy, storeSpy, pushSpy, serveSpy, uploadSpy]) spy.mockRestore();
  }
});

test("belegter Port: Abos laufen bereits, Uploads starten nicht und der alte CLI-Schlüssel bleibt", async () => {
  const dir = await root();
  const occupied = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("belegt") });
  const cliTokenFile = join(dir, "cli-token");
  await writeFile(cliTokenFile, "vorher");
  const events: string[] = [];
  const uploads = new UploadStore({ dir: join(dir, "uploads") });
  const uploadSpy = spyOn(uploads, "start").mockImplementation(() => { events.push("uploads"); });
  try {
    await expect(createWebServer({ host: "127.0.0.1", port: occupied.port!, password: "test-passwort-123", allowedHosts: [] }, {
      sessionFile: join(dir, "sessions.json"), dataDir: join(dir, "web"), cliTokenFile, uploads,
      uiVersion: "test", log() {}, telegramLive: { subscribe() { events.push("live"); return () => {}; } },
    })).rejects.toThrow();
    expect(events).toEqual(["live"]);
    expect(readFileSync(cliTokenFile, "utf8")).toBe("vorher");
  } finally {
    uploadSpy.mockRestore();
    await occupied.stop(true);
  }
});

test("Stopp sperrt sofort neue Aufrufe, widerruft den spät gesetzten Schlüssel und wartet erst dann auf Hubs", async () => {
  const dir = await root();
  const store = new ConversationStore({ dir });
  await store.load();
  const conversation = await store.createConversation("general");
  const hub = new ChatHub({ store });
  const events: string[] = [];
  let releaseToken!: () => void;
  const tokenRemoved = new Promise<void>(resolve => { releaseToken = resolve; });
  let releaseHub!: () => void;
  const hubStopped = new Promise<void>(resolve => { releaseHub = resolve; });
  const accessState: { cliToken: CliToken | null; sessions: { flush: () => Promise<void> } } = { cliToken: null, sessions: { flush: async () => {} } };
  const lifecycle = createServerLifecycle({
    config: { host: "127.0.0.1" }, deps: { uploads: { stop() { events.push("uploads"); } } },
    store, hub, telegramHub: hub, hubFor: () => hub,
    hubs: [{ async shutdown(options) { events.push("hubs"); expect(options).toEqual({ graceMs: 25 }); await hubStopped; } }],
    presence: { isVisible: () => false }, push: { notifier: null }, onReply() {},
    subscriptions: { flushNotices: () => undefined, stop() { events.push("subscriptions"); } },
    accessState, callManager: { stopAll() { events.push("calls"); } },
    askRoute: { close() { events.push("ask"); } },
    server: { port: 3199, async stop(force) { expect(force).toBe(true); events.push("server"); } }, log() {},
  });
  accessState.cliToken = {
    sessionId: "test", matches: () => true, isActive: () => true,
    async remove() { events.push("token"); await tokenRemoved; },
  };
  const stopping = lifecycle.stop({ graceMs: 25 });
  try {
    expect(events).toEqual(["ask", "token"]);
    expect(await lifecycle.postToConversation(conversation.id, { text: "zu spät" })).toBe(false);
    expect(await lifecycle.postLive("dm", { text: "zu spät" })).toBe(false);
    releaseToken();
    await Bun.sleep(0);
    expect(events).toEqual(["ask", "token", "subscriptions", "uploads", "calls", "hubs"]);
    releaseHub();
    await stopping;
    expect(events).toEqual(["ask", "token", "subscriptions", "uploads", "calls", "hubs", "server"]);
  } finally {
    releaseToken();
    releaseHub();
    await stopping;
    hub.close();
  }
});

test("ein nicht auflösender Bun-Stopp endet begrenzt und gibt keine neuen Nachrichten frei", async () => {
  const dir = await root();
  const store = new ConversationStore({ dir });
  const hub = new ChatHub({ store });
  const lifecycle = createServerLifecycle({
    config: { host: "::1" }, deps: {}, store, hub, telegramHub: hub, hubs: [hub], hubFor: () => hub,
    presence: { isVisible: () => false }, push: { notifier: null }, onReply() {},
    subscriptions: { flushNotices: () => undefined, stop() {} }, accessState: { cliToken: null, sessions: { flush: async () => {} } }, callManager: null,
    server: { port: 3199, stop: () => new Promise<void>(() => {}) }, log() {},
  });
  expect(lifecycle.url).toBe("http://[::1]:3199");
  const started = Date.now();
  await lifecycle.stop();
  expect(Date.now() - started).toBeGreaterThanOrEqual(1900);
  expect(Date.now() - started).toBeLessThan(5000);
  expect(await lifecycle.postLive("dm", { text: "zu spät" })).toBe(false);
});
