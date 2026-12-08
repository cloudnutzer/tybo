/** Alle Geräte abmelden: echte HTTP- und SSE-Verbindungen, ausschließlich temporäre Daten. */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionStore, hashToken } from "../src/web/auth";
import { readCliToken } from "../src/web/cli-token";
import { createWebServer, type WebServer } from "../src/web/server";
import { ConversationStore } from "../src/web/store";
import { ACCESS, FakeCerts, validJwt } from "./access-fixture";

const PASSWORD = "erfundenes-abmelde-passwort";
const PUBLIC = "https://app.example.org";
const servers: WebServer[] = [];
const dirs: string[] = [];
const aborts: AbortController[] = [];

afterEach(async () => {
  for (const a of aborts.splice(0)) a.abort();
  for (const s of servers.splice(0)) await s.stop();
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function start(options: { demo?: boolean; tunnel?: boolean } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "tybo-logout-all-"));
  dirs.push(dir);
  const sessionFile = join(dir, "sessions.json");
  const store = new ConversationStore({ dir: join(dir, "web") });
  const own = await store.createConversation("general");
  const other = await store.createConversation("general");
  const logs: string[] = [];
  const server = await createWebServer(
    { host: "127.0.0.1", port: 0, password: PASSWORD, allowedHosts: [], ...(options.tunnel ? { publicOrigin: PUBLIC, access: ACCESS } : {}) },
    {
      sessionFile, conversationStore: store, demo: options.demo,
      cliTokenFile: join(dir, "cli-token"), keepaliveMs: 60_000,
      accessCerts: new FakeCerts().fetch, log: line => logs.push(line),
    },
  );
  servers.push(server);
  const api = (cookie: string, path: string, method = "GET", body?: unknown, extra: Record<string, string> = {}) =>
    fetch(server.url + path, {
      method, headers: { origin: server.url, cookie, ...extra },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const login = async () => {
    const res = await api("", "/api/login", "POST", { password: PASSWORD });
    expect(res.status).toBe(200);
    return res.headers.get("set-cookie")!.split(";")[0];
  };
  return { server, api, login, sessionFile, own: own.id, other: other.id, logs, cliToken: (await readCliToken(join(dir, "cli-token")))! };
}

async function stream(url: string, headers: Record<string, string>) {
  const abort = new AbortController();
  aborts.push(abort);
  const res = await fetch(url, { headers, signal: abort.signal });
  expect(res.status).toBe(200);
  const reader = res.body!.getReader();
  expect((await reader.read()).done).toBe(false);
  let closed = false;
  const done = (async () => {
    try { while (!(await reader.read()).done) {} closed = true; }
    catch { /* Aufräumen der erhaltenen Verbindung nach dem Test. */ }
  })();
  return { done, isClosed: () => closed };
}

describe("POST /api/logout-all", () => {
  test("nur angemeldet, nur POST, passender Origin und gültiger Body", async () => {
    const c = await start();
    const cookie = await c.login();
    expect((await c.api("", "/api/logout-all", "POST")).status).toBe(401);
    for (const method of ["GET", "PUT", "DELETE"]) {
      const r = await c.api(cookie, "/api/logout-all", method);
      expect(r.status).toBe(405);
      expect(r.headers.get("allow")).toBe("POST");
    }
    for (const origin of ["https://fremd.example", "null", ""]) {
      expect((await c.api(cookie, "/api/logout-all", "POST", {}, { origin })).status).toBe(403);
    }
    expect((await fetch(c.server.url + "/api/logout-all", { method: "POST", headers: { cookie } })).status).toBe(403);
    for (const body of [null, [], 3, { keepCurrent: "false" }, { keepCurrent: null }, { all: true }]) {
      expect((await c.api(cookie, "/api/logout-all", "POST", body)).status).toBe(400);
    }
    expect((await fetch(c.server.url + "/api/logout-all", {
      method: "POST", headers: { cookie, origin: c.server.url }, body: "{kaputt",
    })).status).toBe(400);
    expect((await c.api(cookie, "/api/me")).status).toBe(200);
  });

  test("Standard erhält eigene Sitzung, schließt fremde SSE-Ströme beider Hubs und räumt Anwesenheit auf", async () => {
    const c = await start();
    const own = await c.login();
    const other = await c.login();
    const third = await c.login();
    const streams = [];
    for (const cookie of [own, other, third]) {
      for (const path of [`/api/conversations/${c.own}/events`, "/api/telegram/events"]) {
        streams.push(await stream(c.server.url + path, { cookie }));
      }
    }
    const presence = (cookie: string, tab: string, conversation: string) => c.api(cookie, "/api/presence", "POST", { tab, conversation, visible: true, seq: 1 });
    expect((await presence(own, "own-tab-123", c.own)).status).toBe(204);
    expect((await presence(other, "other-tab-123", c.other)).status).toBe(204);
    expect(c.server.isConversationVisible(c.own)).toBe(true);
    expect(c.server.isConversationVisible(c.other)).toBe(true);
    expect(c.server.eventStreamCount()).toBe(6);
    const res = await c.api(own, "/api/logout-all", "POST");
    expect(await res.json()).toEqual({ ok: true, revoked: 2, loggedOut: false, revokedDevices: 0 });
    expect(res.headers.get("set-cookie")).toBeNull();
    await Promise.all(streams.slice(2).map(s => s.done));
    expect(streams.map(s => s.isClosed())).toEqual([false, false, true, true, true, true]);
    expect(c.server.eventStreamCount()).toBe(2);
    expect(c.server.isConversationVisible(c.own)).toBe(true);
    expect(c.server.isConversationVisible(c.other)).toBe(false);
    expect((await c.api(own, "/api/me")).status).toBe(200);
    for (const cookie of [other, third]) expect((await c.api(cookie, "/api/me")).status).toBe(401);
    const reloaded = new SessionStore({ file: c.sessionFile, password: PASSWORD });
    await reloaded.load();
    expect(reloaded.size).toBe(1);
    expect(reloaded.isValid(own.split("=")[1])).toBe(true);
    for (const cookie of [other, third]) expect(reloaded.isValid(cookie.split("=")[1])).toBe(false);
    const raw = await readFile(c.sessionFile, "utf8");
    expect(raw).not.toContain(PASSWORD);
    for (const cookie of [own, other, third]) {
      const token = cookie.split("=")[1];
      expect(raw).not.toContain(token);
      expect(c.logs.join("\n")).not.toContain(token);
      expect(c.logs.join("\n")).not.toContain(hashToken(token));
    }
  });

  test("keepCurrent false beendet auch den eigenen Strom und löscht das Cookie", async () => {
    const c = await start();
    const cookie = await c.login();
    const events = await stream(c.server.url + "/api/telegram/events", { cookie });
    const res = await c.api(cookie, "/api/logout-all", "POST", { keepCurrent: false });
    expect(await res.json()).toEqual({ ok: true, revoked: 1, loggedOut: true, revokedDevices: 0 });
    expect(res.headers.get("set-cookie")).toContain("Max-Age=0");
    await events.done;
    expect(events.isClosed()).toBe(true);
    expect((await c.api(cookie, "/api/me")).status).toBe(401);
  });

  test("Terminal beendet alle Browser-Sitzungen und erhält seinen eigenen Ereignisstrom", async () => {
    const c = await start();
    const cookie = await c.login();
    const authorization = `Bearer ${c.cliToken}`;
    const terminal = await stream(c.server.url + "/api/telegram/events", { authorization });
    const browser = await stream(c.server.url + "/api/telegram/events", { cookie });
    // Auch mit mitgegebenem Cookie darf der Terminal-Schlüssel keinen Browser ausnehmen.
    const res = await c.api(cookie, "/api/logout-all", "POST", { keepCurrent: true }, { authorization });
    expect(await res.json()).toEqual({ ok: true, revoked: 1, loggedOut: false, revokedDevices: 0 });
    await browser.done;
    expect(browser.isClosed()).toBe(true);
    expect(terminal.isClosed()).toBe(false);
    expect(c.server.eventStreamCount()).toBe(1);
    expect((await c.api(cookie, "/api/me")).status).toBe(401);
    expect((await c.api("", "/api/me", "GET", undefined, { authorization })).status).toBe(200);
  });

  test("Demo-Sitzung bleibt mit und ohne Cookie sowie mit keepCurrent false erhalten", async () => {
    const c = await start({ demo: true });
    const cookie = await c.login();
    const demo = await stream(c.server.url + "/api/telegram/events", {});
    expect((await c.api(cookie, "/api/logout-all", "POST", { keepCurrent: false })).status).toBe(200);
    const res = await c.api("", "/api/logout-all", "POST", { keepCurrent: false });
    expect(await res.json()).toEqual({ ok: true, revoked: 0, loggedOut: false, revokedDevices: 0 });
    expect(demo.isClosed()).toBe(false);
    expect((await c.api("", "/api/me")).status).toBe(200);
    expect(c.server.eventStreamCount()).toBe(1);
  });

  test("über den Tunnel nur mit Access und öffentlichem Origin, Cookie beim Selbstabmelden Secure", async () => {
    const c = await start({ tunnel: true });
    const cookie = await c.login();
    const other = await c.login();
    const tunnel = { host: new URL(PUBLIC).host, origin: PUBLIC, "cf-connecting-ip": "203.0.113.7" };
    expect((await c.api(cookie, "/api/logout-all", "POST", {}, tunnel)).status).toBe(403);
    const allowed = { ...tunnel, "cf-access-jwt-assertion": validJwt() };
    expect((await c.api(cookie, "/api/logout-all", "POST", {}, { ...allowed, origin: c.server.url })).status).toBe(403);
    expect((await c.api(cookie, "/api/logout-all", "POST", {}, allowed)).status).toBe(200);
    expect((await c.api(other, "/api/me")).status).toBe(401);
    const res = await c.api(cookie, "/api/logout-all", "POST", { keepCurrent: false }, allowed);
    expect(res.status).toBe(200);
    expect(res.headers.get("set-cookie")).toContain("Secure");
    expect(res.headers.get("set-cookie")).toContain("Max-Age=0");
  });
});
