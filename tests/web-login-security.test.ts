/** Anmeldewege mit echten HTTP-Anfragen, temporären Schlüsseln und injizierter Uhr. */
import { afterEach, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { createWebServer } from "../src/web/server";
import { TUNNEL_MARKER_HEADERS } from "../src/web/auth";
import { TOOL_SESSION_TTL_MS } from "../src/web/session-data";
import { ACCESS, FakeCerts, validJwt } from "./access-fixture";

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });
const password = "erfundenes-werkzeug-passwort";

async function start(kind?: "cloudflare" | "tailscale", host = "127.0.0.1", notifyLoginLock?: () => Promise<unknown>) {
  const dir = await mkdtemp(join(tmpdir(), "web-login-security-"));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  let now = Date.now();
  const logs: string[] = [];
  let notices = 0;
  const publicOrigin = kind === "cloudflare" ? "https://app.example.org" : kind === "tailscale" ? "https://test.tail.example.ts.net" : null;
  const server = await createWebServer({ host, port: 0, password, allowedHosts: [], publicOrigin, ...(kind === "cloudflare" ? { access: ACCESS } : {}) }, {
    sessionFile: join(dir, "sessions.json"), cliTokenFile: join(dir, "cli-token"), dataDir: join(dir, "web"),
    notifyLoginLock: async () => { notices++; await notifyLoginLock?.(); },
    now: () => now, accessCerts: new FakeCerts().fetch, log: line => logs.push(line),
  });
  cleanups.push(() => server.stop());
  const token = await readFile(join(dir, "cli-token"), "utf8");
  const url = `http://127.0.0.1:${new URL(server.url).port}`;
  const login = (headers: Record<string, string>, body?: unknown, base = url) => fetch(base + "/api/login", {
    method: "POST", headers, body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { dir, url, token, publicOrigin, logs, login, notices: () => notices, advance: (ms: number) => { now += ms; } };
}

test("Terminal-Schlüssel erzeugt ohne Passwort oder Origin ein HttpOnly-Cookie für genau 24 Stunden", async () => {
  const c = await start();
  const response = await c.login({ authorization: `Bearer ${c.token}` });
  expect(response.status).toBe(200);
  const cookie = response.headers.get("set-cookie")!;
  for (const attr of ["HttpOnly", "SameSite=Strict", "Max-Age=86400", "Path=/"]) expect(cookie).toContain(attr);
  expect(cookie).not.toContain(c.token);
  const api = (path: string) => fetch(c.url + path, { headers: { cookie: cookie.split(";")[0] } });
  const { sessions } = await (await api("/api/sessions")).json();
  expect(sessions).toHaveLength(1);
  expect(sessions[0]).toMatchObject({ origin: "werkzeug", current: true });
  expect(sessions[0].expires - sessions[0].createdAt).toBe(TOOL_SESSION_TTL_MS);
  c.advance(TOOL_SESSION_TTL_MS - 1);
  expect((await api("/api/me")).status).toBe(200);
  c.advance(1);
  expect((await api("/api/me")).status).toBe(401);
  expect(c.logs.join(" ")).not.toContain(c.token);
});

test("keine Werkzeug-Anmeldung mit Weiterleitungs-Kopfzeilen, auch ohne Fernzugang", async () => {
  const c = await start();
  for (const header of TUNNEL_MARKER_HEADERS) {
    const response = await c.login({ authorization: `Bearer ${c.token}`, [header]: "203.0.113.8" });
    expect(response.status).toBe(401);
    expect(response.headers.get("set-cookie")).toBeNull();
  }
});

for (const kind of ["cloudflare", "tailscale"] as const) test(`Werkzeug-Anmeldung über ${kind} abgelehnt, trotz gültigem Schlüssel`, async () => {
  const c = await start(kind);
  const headers: Record<string, string> = { host: new URL(c.publicOrigin!).host, authorization: `Bearer ${c.token}` };
  if (kind === "cloudflare") {
    headers["cf-connecting-ip"] = "203.0.113.8";
    headers["cf-access-jwt-assertion"] = validJwt();
  } else headers["x-forwarded-for"] = "100.64.0.8";
  expect((await c.login(headers)).status).toBe(401);
  expect((await c.login({ authorization: `Bearer ${c.token}` })).status).toBe(200);
});

const lan = Object.values(networkInterfaces()).flat().find(address => address?.family === "IPv4" && !address.internal)?.address;
test.skipIf(!lan)("Werkzeug-Anmeldung von echter Heimnetz-Adresse ist 401", async () => {
  const c = await start(undefined, "0.0.0.0");
  const base = `http://${lan}:${new URL(c.url).port}`;
  expect((await c.login({ authorization: `Bearer ${c.token}` }, undefined, base)).status).toBe(401);
});

test("ungültiger Schlüssel zählt als Fehlversuch, kein Rückfall auf Cookie oder Passwort", async () => {
  const c = await start();
  const browser = await c.login({ origin: c.url }, { password });
  const cookie = browser.headers.get("set-cookie")!.split(";")[0];
  for (let i = 0; i < 10; i++) {
    expect((await c.login({ authorization: "Bearer ungueltig", cookie, origin: c.url }, { password })).status).toBe(401);
  }
  expect((await c.login({ origin: c.url }, { password })).status).toBe(429);
  expect((await c.login({ authorization: `Bearer ${c.token}` })).status).toBe(200);
});

test("20 Browser verdrängen keine Nutzersitzung für ein Werkzeug: verständliche 429-Antwort", async () => {
  const c = await start();
  for (let i = 0; i < 20; i++) expect((await c.login({ origin: c.url }, { password })).status).toBe(200);
  const response = await c.login({ authorization: `Bearer ${c.token}` });
  expect(response.status).toBe(429);
  expect((await response.json()).error).toContain("Alle Sitzungsplätze");
  expect(response.headers.get("set-cookie")).toBeNull();
});


function remoteHeaders(c: { publicOrigin: string | null }, ip: string): Record<string, string> {
  return { host: new URL(c.publicOrigin!).host, origin: c.publicOrigin!, "x-forwarded-for": ip };
}

test("50 Passwort-Fehlversuche sperren alle Adressen für genau 15 Minuten, eine Meldung je Fenster", async () => {
  const c = await start("tailscale");
  const own = (await c.login({ origin: c.url }, { password })).headers.get("set-cookie")!.split(";")[0];
  const device = await (await fetch(c.url + "/api/devices", { method: "POST", headers: { origin: c.url, cookie: own }, body: JSON.stringify({ name: "Test-App" }) })).json();
  for (let window = 0; window < 2; window++) {
    for (let i = 1; i <= 50; i++) {
      expect((await c.login(remoteHeaders(c, `100.64.0.${i}`), { password: "falsch" })).status).toBe(401);
    }
    expect(c.notices()).toBe(window + 1);
    for (const headers of [{ origin: c.url }, remoteHeaders(c, "100.64.1.1")]) {
      const blocked = await c.login(headers, { password });
      expect(blocked.status).toBe(429);
      expect(blocked.headers.get("retry-after")).toBe("900");
    }
    expect((await fetch(c.url + "/api/me", { headers: { cookie: own } })).status).toBe(200);
    for (const token of [c.token, device.token]) {
      expect((await fetch(c.url + "/api/me", { headers: { authorization: `Bearer ${token}` } })).status).toBe(200);
    }
    expect((await c.login({ authorization: `Bearer ${c.token}` })).status).toBe(200);
    c.advance(15 * 60_000 - 1);
    expect((await c.login({ origin: c.url }, { password })).status).toBe(429);
    expect(c.notices()).toBe(window + 1);
    c.advance(1);
    expect((await c.login({ origin: c.url }, { password })).status).toBe(200);
  }
});

test("Geräte- und Werkzeug-Fehlversuche lösen keine globale Passwortsperre aus", async () => {
  const c = await start("tailscale");
  for (let i = 1; i <= 60; i++) {
    const headers = remoteHeaders(c, `100.64.0.${i}`);
    expect((await c.login({ ...headers, authorization: "Bearer ungueltig" })).status).toBe(401);
    expect((await fetch(c.url + "/api/me", { headers: { ...headers, authorization: "Bearer tybo_dev_ungueltig" } })).status).toBe(401);
    expect((await c.login(headers, { password: 123 })).status).toBe(400);
  }
  expect(c.notices()).toBe(0);
  expect((await c.login({ origin: c.url }, { password })).status).toBe(200);
});

test("gescheiterte Meldung lockert die Sperre nicht und verrät keine Fehlerdetails", async () => {
  const c = await start("tailscale", "127.0.0.1", async () => { throw new Error("PRIVATE-VERSANDDATEN"); });
  for (let i = 1; i <= 50; i++) expect((await c.login(remoteHeaders(c, `100.64.0.${i}`), { password: "falsch" })).status).toBe(401);
  expect((await c.login({ origin: c.url }, { password })).status).toBe(429);
  expect(c.notices()).toBe(1);
  expect(c.logs.join(" ")).toContain("konnte nicht an den Nutzer zugestellt werden");
  expect(c.logs.join(" ")).not.toContain("PRIVATE-VERSANDDATEN");
});
