import { afterEach, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hashToken } from "../src/web/auth";
import { createWebServer, type WebServer } from "../src/web/server";
import { sessionRoutes } from "../src/web/session-routes";
import { ACCESS, FakeCerts, validJwt } from "./access-fixture";

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });
const password = "erfundenes-sitzungs-passwort";

async function start() {
  const dir = await mkdtemp(join(tmpdir(), "session-api-"));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  const server: WebServer = await createWebServer({ host: "127.0.0.1", port: 0, password, allowedHosts: [], publicOrigin: "https://app.example.org", access: ACCESS }, {
    sessionFile: join(dir, "sessions.json"), dataDir: join(dir, "web"), cliTokenFile: join(dir, "cli-token"),
    accessCerts: new FakeCerts().fetch, log: () => {},
  });
  cleanups.push(() => server.stop());
  const api = (path: string, method = "GET", cookie = "", body?: unknown, extra: Record<string, string> = {}) => fetch(server.url + path, {
    method, headers: { origin: server.url, cookie, ...extra }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  const login = async (extra: Record<string, string> = {}) => {
    const res = await api("/api/login", "POST", "", { password }, extra);
    expect(res.status).toBe(200);
    return res.headers.get("set-cookie")!.split(";")[0];
  };
  return { dir, server, api, login };
}

test("Liste und Widerruf: eigene Kennung, keine Hashes, Cookie und HTTP-Schutz", async () => {
  const c = await start();
  const own = await c.login();
  const other = await c.login();
  expect((await c.api("/api/sessions")).status).toBe(401);
  const { sessions } = await (await c.api("/api/sessions", "GET", own)).json();
  expect(sessions).toHaveLength(2);
  expect(sessions.filter((s: { current: boolean }) => s.current)).toHaveLength(1);
  for (const cookie of [own, other]) {
    expect(JSON.stringify(sessions)).not.toContain(hashToken(cookie.split("=")[1]));
    expect(JSON.stringify(sessions)).not.toContain(cookie.split("=")[1]);
  }
  expect(sessions[0].origin).toBe("loopback");
  const id = sessions.find((s: { current: boolean }) => !s.current).id;
  expect((await c.api("/api/sessions", "POST", own)).status).toBe(405);
  expect((await c.api(`/api/sessions/${id}`, "DELETE", own, undefined, { origin: "https://fremd.example" })).status).toBe(403);
  expect((await c.api(`/api/sessions/${id}`, "GET", own)).status).toBe(405);
  expect((await c.api(`/api/sessions/${id}`, "DELETE", own)).status).toBe(200);
  expect((await c.api("/api/me", "GET", other)).status).toBe(401);
  expect((await c.api(`/api/sessions/${id}`, "DELETE", own)).status).toBe(404);
  const self = sessions.find((s: { current: boolean }) => s.current).id;
  const res = await c.api(`/api/sessions/${self}`, "DELETE", own);
  expect(await res.json()).toEqual({ ok: true, loggedOut: true });
  expect(res.headers.get("set-cookie")).toContain("Max-Age=0");
  expect(JSON.parse(await readFile(join(c.dir, "sessions.json"), "utf8")).sessions).toEqual([]);
});

test("Geräte- und Terminal-Bearer dürfen keine Browser-Sitzungen verwalten", async () => {
  const c = await start();
  const cookie = await c.login();
  const device = await (await c.api("/api/devices", "POST", cookie, { name: "Test-App" })).json();
  for (const token of [device.token, await readFile(join(c.dir, "cli-token"), "utf8")]) {
    for (const [path, method] of [["/api/sessions", "GET"], ["/api/sessions/test", "DELETE"]]) {
      expect((await c.api(path, method, "", undefined, { authorization: `Bearer ${token}` })).status).toBe(403);
    }
  }
});

test("Tunnel-Herkunft und eigenes Abmelden mit Secure-Cookie", async () => {
  const c = await start();
  const headers = { host: "app.example.org", origin: "https://app.example.org", "cf-connecting-ip": "203.0.113.8", "cf-access-jwt-assertion": validJwt() };
  const cookie = await c.login(headers);
  const { sessions } = await (await c.api("/api/sessions", "GET", cookie, undefined, headers)).json();
  expect(sessions[0].origin).toBe("tunnel");
  const res = await c.api(`/api/sessions/${sessions[0].id}`, "DELETE", cookie, undefined, headers);
  expect(res.status).toBe(200);
  expect(res.headers.get("set-cookie")).toContain("Secure");
});

test("einzelner Widerruf schließt beide Hubs, Telefonhörer und Präsenz nur für den internen Hash", async () => {
  const calls: string[] = [];
  const response = await sessionRoutes({
    path: "/api/sessions/oeffentliche-kennung", method: "DELETE", secure: false,
    auth: { session: "eigener-hash", source: "web", tunneled: false, isAuthorized: () => true },
    sessions: { list: () => [], revokeId: async id => { expect(id).toBe("oeffentliche-kennung"); return "interner-hash"; } },
    hubs: [{ closeSession: hash => { calls.push(`web:${hash}`); } }, { closeSession: hash => { calls.push(`telegram:${hash}`); } }],
    presence: { clearSession: hash => { calls.push(`presence:${hash}`); } },
    callManager: { endSession: hash => { calls.push(`call:${hash}`); } },
  });
  expect(response?.status).toBe(200);
  expect(calls).toEqual(["web:interner-hash", "telegram:interner-hash", "call:interner-hash", "presence:interner-hash"]);
});

test("Einzelabmeldung schließt echte SSE-Verbindungen beider Hubs und räumt nur die fremde Präsenz auf", async () => {
  const c = await start();
  const own = await c.login();
  const other = await c.login();
  const created = await (await c.api("/api/conversations", "POST", own, { agent: "general" })).json();
  const id = created.conversation.id;
  expect(typeof id).toBe("string");
  const abort = new AbortController();
  cleanups.push(async () => { abort.abort(); });
  const readers = [];
  for (const path of [`/api/conversations/${id}/events`, "/api/telegram/events"]) {
    const response = await fetch(c.server.url + path, { headers: { cookie: other }, signal: abort.signal });
    expect(response.status).toBe(200);
    const reader = response.body!.getReader();
    await reader.read();
    readers.push(reader);
  }
  const survivor = await fetch(c.server.url + "/api/telegram/events", { headers: { cookie: own }, signal: abort.signal });
  expect(survivor.status).toBe(200);
  expect(c.server.eventStreamCount()).toBe(3);
  expect((await c.api("/api/presence", "POST", other, { tab: "other-tab-123", conversation: id, visible: true, seq: 1 })).status).toBe(204);
  expect(c.server.isConversationVisible(id)).toBe(true);
  const { sessions } = await (await c.api("/api/sessions", "GET", own)).json();
  const target = sessions.find((session: { current: boolean }) => !session.current);
  expect((await c.api(`/api/sessions/${target.id}`, "DELETE", own)).status).toBe(200);
  for (const reader of readers) while (!(await reader.read()).done) { /* Noch gepufferte Ereignisse lesen. */ }
  expect(c.server.eventStreamCount()).toBe(1);
  expect(c.server.isConversationVisible(id)).toBe(false);
  expect((await c.api("/api/me", "GET", own)).status).toBe(200);
});
