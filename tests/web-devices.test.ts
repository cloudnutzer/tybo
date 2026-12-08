/** Issue #634: Gerätetokens, ausschließlich mit temporären Dateien und lokalen Servern. */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hashToken, LOGIN_WINDOW_MS } from "../src/web/auth";
import type { AccessReason } from "../src/web/access";
import { DeviceStore, DEVICE_USE_WRITE_MS, MAX_DEVICES, normalizeAppName } from "../src/web/devices";
import { ACCESS_DENIED_TEXT, createWebServer, type WebServer, type WebServerDeps } from "../src/web/server";
import type { WebConfig } from "../src/web/config";
import { ACCESS, claims, FakeCerts, signJwt, validJwt } from "./access-fixture";
import { readCliToken } from "../src/web/cli-token";
import { CALL_PATH, CALL_TEXT } from "../src/web/call";
import { VOICE_WIZARD_TEXT } from "../src/web/voice-agent-wizard";
import { VOICE_AGENT_ADMIN_TEXT } from "../src/web/voice-agent-admin";
import { VOICE_AGENT_SESSION_TEXT } from "../src/web/voice-agent-page";

const PASSWORD = "erfundenes-testpasswort";
const roots: string[] = [];
const servers: WebServer[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) await server.stop();
  for (const dir of roots.splice(0)) await rm(dir, { recursive: true, force: true });
});
async function folder() {
  const dir = await mkdtemp(join(tmpdir(), "tybo-devices-"));
  roots.push(dir);
  return dir;
}
async function start(config: Partial<WebConfig> = {}, deps: Partial<WebServerDeps> = {}) {
  const dir = await folder();
  const file = join(dir, "web-devices.json");
  const logs: string[] = [];
  const server = await createWebServer({ host: "127.0.0.1", port: 0, allowedHosts: [], password: PASSWORD, ...config }, {
    sessionFile: join(dir, "sessions.json"), deviceFile: file, dataDir: join(dir, "web"),
    cliTokenFile: join(dir, "cli-token"), keepaliveMs: 60_000, log: line => logs.push(line), ...deps,
  });
  servers.push(server);
  const login = await fetch(server.url + "/api/login", { method: "POST", headers: { origin: server.url }, body: JSON.stringify({ password: PASSWORD }) });
  expect(login.status).toBe(200);
  const cookie = login.headers.get("set-cookie")!.split(";")[0];
  const browser = { cookie, origin: server.url };
  const request = (path: string, method = "GET", headers: Record<string, string> = browser, body?: unknown) =>
    fetch(server.url + path, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const create = async (name = "Test-App") => {
    const res = await request("/api/devices", "POST", browser, { name });
    expect(res.status).toBe(201);
    return await res.json() as { id: string; token: string; name: string; createdAt: string };
  };
  return { dir, file, server, logs, cookie, browser, request, create };
}
function bearer(token: string): Record<string, string> { return { authorization: `Bearer ${token}` }; }

const PUBLIC_ORIGIN = "https://app.example.org";
const nativeAccessCases: Array<{ name: string; reason: AccessReason | null; jwt: (now: number) => string | null }> = [
  { name: "gültig", reason: null, jwt: validJwt },
  { name: "abgelaufen", reason: "abgelaufen", jwt: now => signJwt(claims(now, { exp: Math.floor(now / 1000) - 120 })) },
  { name: "fehlend", reason: "fehlt", jwt: () => null },
  { name: "falsche Zielgruppe", reason: "aud", jwt: now => signJwt(claims(now, { aud: ["andere-anwendung"] })) },
];

/** Anfrage nach der Cloudflare-Kante: Access-Kopfzeile und Bearer, ohne Browser-Cookie oder Origin. */
function nativeTunnel(token: string, jwt: string | null): Record<string, string> {
  return {
    host: new URL(PUBLIC_ORIGIN).host,
    "cf-connecting-ip": "203.0.113.7",
    ...bearer(token),
    ...(jwt === null ? {} : { "cf-access-jwt-assertion": jwt }),
  };
}

describe("Native Cloudflare-Aufrufe ohne Cookie und Origin (Issue #635)", () => {
  for (const access of nativeAccessCases) {
    for (const revoked of [false, true]) {
      test(`Access ${access.name}, Gerätetoken ${revoked ? "widerrufen" : "gültig"}: lesen und schreiben`, async () => {
        const now = Date.now();
        const c = await start({ publicOrigin: PUBLIC_ORIGIN, access: ACCESS }, { now: () => now, accessCerts: new FakeCerts().fetch });
        const d = await c.create();
        if (revoked) expect((await c.request(`/api/devices/${d.id}`, "DELETE")).status).toBe(200);
        const headers = nativeTunnel(d.token, access.jwt(now));
        expect(headers).not.toHaveProperty("cookie");
        expect(headers).not.toHaveProperty("origin");
        const deniedStatus = access.reason ? 403 : revoked ? 401 : null;
        const error = access.reason ? { error: ACCESS_DENIED_TEXT, reason: access.reason } : { error: "Nicht angemeldet" };
        const me = await c.request("/api/me", "GET", headers);
        expect(me.status).toBe(deniedStatus ?? 200);
        expect(await me.json()).toEqual(deniedStatus ? error : { authenticated: true });
        const created = await c.request("/api/conversations", "POST", headers, { agent: "general" });
        expect(created.status).toBe(deniedStatus ?? 201);
        if (deniedStatus) expect(await created.json()).toEqual(error);
        else expect((await created.json()).conversation.agent).toBe("general");
        if (access.reason && !revoked) {
          // Die Liste zeigt Nutzungen sofort: Access darf das gültige Gerät gar nicht prüfen.
          expect(await (await c.request("/api/devices")).json()).toEqual({
            devices: [{ id: d.id, name: d.name, createdAt: d.createdAt, lastUsedAt: null }],
          });
        }
        // Auch hinter Access darf ein widerrufenes Gerät nicht auf ein Browser-Cookie zurückfallen.
        if (revoked && !access.reason) {
          expect((await c.request("/api/me", "GET", { ...headers, cookie: c.cookie })).status).toBe(401);
        }
      });
    }
    if (access.reason) {
      test(`Access ${access.name}: zehn falsche Geräte-Bearer erreichen die Login-Bremse nicht`, async () => {
        const now = Date.now();
        const c = await start({ publicOrigin: PUBLIC_ORIGIN, access: ACCESS }, { now: () => now, accessCerts: new FakeCerts().fetch });
        const d = await c.create();
        const wrong = "tybo_dev_" + "x".repeat(43);
        const deniedHeaders = nativeTunnel(wrong, access.jwt(now));
        for (let i = 0; i < 10; i++) {
          const res = await c.request("/api/me", "GET", deniedHeaders);
          expect(res.status).toBe(403);
          expect(await res.json()).toEqual({ error: ACCESS_DENIED_TEXT, reason: access.reason });
        }
        expect(c.logs.some(line => line.includes("Geräte-Anmeldung"))).toBe(false);
        // Gleiche Adresse, jetzt mit Access: weiterhin 401 bzw. 200, niemals 429.
        const badDevice = await c.request("/api/me", "GET", nativeTunnel(wrong, validJwt(now)));
        expect(badDevice.status).toBe(401);
        expect(await badDevice.json()).toEqual({ error: "Nicht angemeldet" });
        const ok = await c.request("/api/me", "GET", nativeTunnel(d.token, validJwt(now)));
        expect(ok.status).toBe(200);
        expect(await ok.json()).toEqual({ authenticated: true });
        expect(await (await c.request("/api/devices")).json()).toEqual({
          devices: [{ id: d.id, name: d.name, createdAt: d.createdAt, lastUsedAt: new Date(now).toISOString() }],
        });
      });
    }
  }
});

describe("Gerätespeicher", () => {
  test("zufällige Kennung, nur SHA-256 auf der Platte, 0600 und kein Token in der Liste", async () => {
    const dir = await folder();
    const file = join(dir, "web-devices.json");
    const store = new DeviceStore({ file, password: PASSWORD });
    await store.load();
    const device = (await store.create("Test-App"))!;
    expect(device.token).toMatch(/^tybo_dev_[A-Za-z0-9_-]{43}$/);
    expect(device.id).not.toBe(hashToken(device.token));
    const raw = await readFile(file, "utf8");
    expect(raw).not.toContain(device.token);
    expect(raw).not.toContain("tybo_dev_");
    expect(raw).not.toContain(PASSWORD);
    expect(JSON.parse(raw).devices).toEqual([{ id: device.id, name: device.name, createdAt: device.createdAt, lastUsedAt: null, hash: hashToken(device.token) }]);
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect(await readdir(dir)).toEqual(["web-devices.json"]);
    expect(store.list()).toEqual([{ id: device.id, name: device.name, createdAt: device.createdAt, lastUsedAt: null }]);
    const reload = new DeviceStore({ file, password: PASSWORD });
    await reload.load();
    expect(await reload.authenticate(device.token)).toBe(device.id);
    expect(await reload.revoke(device.id)).toBe(true);
    expect(await reload.authenticate(device.token)).toBeNull();
    expect(await reload.revoke(device.id)).toBe(false);
  });

  test("höchstens 20 auch bei parallelem Anlegen; kein ältestes Gerät verdrängt", async () => {
    const store = new DeviceStore({ file: join(await folder(), "devices.json"), password: PASSWORD });
    const created = await Promise.all(Array.from({ length: MAX_DEVICES + 1 }, (_, i) => store.create(`App ${i}`)));
    expect(created.filter(Boolean)).toHaveLength(MAX_DEVICES);
    expect(created.at(-1)).toBeNull();
    expect(await store.authenticate(created[0]!.token)).toBe(created[0]!.id);
    expect(await store.revokeAll()).toHaveLength(MAX_DEVICES);
    expect(store.list()).toEqual([]);
  });

  test("Nutzung sofort sichtbar, pro Gerät höchstens minütlich gespeichert, auch bei Änderungen anderer Geräte", async () => {
    let now = Date.parse("2026-11-28T12:00:00Z");
    const file = join(await folder(), "devices.json");
    const store = new DeviceStore({ file, password: PASSWORD, now: () => now });
    const d = (await store.create("App"))!;
    expect(await store.authenticate(d.token)).toBe(d.id);
    const first = await readFile(file, "utf8");
    now += 1_000;
    await store.authenticate(d.token);
    expect(store.list()[0].lastUsedAt).toBe(new Date(now).toISOString());
    expect(await readFile(file, "utf8")).toBe(first);
    await store.create("Andere App");
    expect(JSON.parse(await readFile(file, "utf8")).devices[0].lastUsedAt).toBe(JSON.parse(first).devices[0].lastUsedAt);
    now += DEVICE_USE_WRITE_MS - 1_000;
    await Promise.all([store.authenticate(d.token), store.authenticate(d.token)]);
    expect(JSON.parse(await readFile(file, "utf8")).devices[0].lastUsedAt).toBe(new Date(now).toISOString());
  });

  test("Passwortwechsel A → B → A widerruft dauerhaft, ohne Ablaufdatum", async () => {
    const file = join(await folder(), "devices.json");
    const store = new DeviceStore({ file, password: PASSWORD, now: () => 1_000 });
    const d = (await store.create("App"))!;
    const later = new DeviceStore({ file, password: PASSWORD, now: () => Date.now() });
    await later.load();
    expect(await later.authenticate(d.token)).toBe(d.id);
    const changed = new DeviceStore({ file, password: "neues-erfundenes-passwort" });
    await changed.load();
    expect(await changed.authenticate(d.token)).toBeNull();
    const back = new DeviceStore({ file, password: PASSWORD });
    await back.load();
    expect(await back.authenticate(d.token)).toBeNull();
    expect(JSON.parse(await readFile(file, "utf8")).devices).toEqual([]);
  });

  test("fehlender Fingerabdruck gibt keinen Bestand frei; beschädigte Datei und ungültige Form geben keinen Zugang", async () => {
    const file = join(await folder(), "devices.json");
    const original = new DeviceStore({ file, password: PASSWORD });
    const d = (await original.create("App"))!;
    const data = JSON.parse(await readFile(file, "utf8"));
    delete data.passwordFingerprint;
    await writeFile(file, JSON.stringify(data));
    const store = new DeviceStore({ file, password: PASSWORD });
    await store.load();
    expect(await store.authenticate(d.token)).toBeNull();
    for (const token of [null, "", "tybo_dev_kaputt", d.token + "=", d.token + "a"]) expect(await store.authenticate(token)).toBeNull();
    await writeFile(file, "kaputt");
    await store.load();
    expect(store.list()).toEqual([]);
  });

  test("Schreibfehler veröffentlichen keine Geräte; ein späterer Versuch funktioniert", async () => {
    const dir = await folder();
    const file = join(dir, "devices.json");
    await mkdir(file);
    const store = new DeviceStore({ file, password: PASSWORD });
    await expect(store.create("App")).rejects.toThrow();
    expect(store.list()).toEqual([]);
    expect(await readdir(dir)).toEqual(["devices.json"]);
    await rm(file, { recursive: true });
    expect(await store.create("App")).not.toBeNull();
  });

  test("Name: Unicode-Zeichen zählen, Steuer- und Formatzeichen ablehnen", () => {
    expect(normalizeAppName("  Meine   App  ")).toBe("Meine App");
    expect(normalizeAppName("📱".repeat(40))).toBe("📱".repeat(40));
    for (const name of [null, "", " ", "x".repeat(41), "📱".repeat(41), "a\nb", "a\tb", "a\u200bb", "a\u0000b"]) expect(normalizeAppName(name)).toBeNull();
  });
});

describe("Geräterouten", () => {
  test("ganzer Durchlauf protokolliert weder Tokenwerte noch das Gerätepräfix", async () => {
    const c = await start();
    const d = await c.create();
    expect((await c.request("/api/me", "GET", bearer(d.token))).status).toBe(200);
    const wrong = d.token.slice(0, -1) + (d.token.endsWith("A") ? "B" : "A");
    expect((await c.request("/api/me", "GET", bearer(wrong))).status).toBe(401);
    expect((await c.request(`/api/devices/${d.id}`, "DELETE", bearer(d.token))).status).toBe(200);
    expect((await c.request("/api/me", "GET", bearer(d.token))).status).toBe(401);
    const other = await c.create();
    expect((await c.request("/api/logout-all", "POST", c.browser, {})).status).toBe(200);
    expect((await c.request("/api/me", "GET", bearer(other.token))).status).toBe(401);
    await c.server.stop();
    expect(c.logs.join("\n")).toContain("Geräte-Anmeldung abgelehnt");
    for (const secret of ["tybo_dev_", d.token, other.token, wrong]) expect(c.logs.join("\n")).not.toContain(secret);
  });

  test("Geräte erhalten keine Browser-Rechte für eigene Stimmen, Wizard oder Sprachagenten", async () => {
    const forbidden = async (): Promise<never> => { throw new Error("Browser-Port darf nicht aufgerufen werden"); };
    const c = await start({}, {
      voiceClone: { list: forbidden, create: forbidden, probe: forbidden, use: forbidden, remove: forbidden },
      voiceAgentWizard: {
        propose: forbidden, list: forbidden, get: forbidden, put: forbidden, remove: forbidden, rename: forbidden,
        build: forbidden, progress: forbidden, addAttachment: forbidden, removeAttachment: forbidden, voices: forbidden, probe: forbidden,
      },
      voiceAgentAdmin: { list: forbidden, detail: forbidden, test: forbidden, link: forbidden, remove: forbidden },
      voiceAgentSessions: { page: forbidden, info: forbidden, start: forbidden, end: forbidden },
    });
    const d = await c.create();
    const cases = [
      ["/api/speech/voices", "POST", "Nur aus der WebUI"],
      ["/api/voice-agents/wizard/vorschlag", "POST", VOICE_WIZARD_TEXT.browserOnly],
      ["/api/voice-agents/wizard/entwurf", "PUT", VOICE_WIZARD_TEXT.browserOnly],
      ["/api/voice-agents/wizard/entwurf", "DELETE", VOICE_WIZARD_TEXT.browserOnly],
      ["/api/voice-agents/wizard/entwurf/anhaenge", "POST", VOICE_WIZARD_TEXT.browserOnly],
      ["/api/voice-agents/test/test", "POST", VOICE_AGENT_ADMIN_TEXT.browserOnly],
      ["/api/voice-agents/test/link", "POST", VOICE_AGENT_ADMIN_TEXT.browserOnly],
      ["/api/voice-agents/test/loeschen", "POST", VOICE_AGENT_ADMIN_TEXT.browserOnly],
      ["/api/voice-agents/test/session", "POST", VOICE_AGENT_SESSION_TEXT.browserOnly],
      ["/api/voice-agents/test/session/end", "POST", VOICE_AGENT_SESSION_TEXT.browserOnly],
    ];
    for (const [path, method, error] of cases) {
      const res = await c.request(path, method, bearer(d.token), {});
      expect(res.status).toBe(403);
      expect((await res.json()).error).toBe(error);
    }
  });

  test("Token genau einmal bei POST, GET und DELETE ohne Token oder Prüfwert", async () => {
    const c = await start();
    const d = await c.create();
    expect(Object.keys(d).sort()).toEqual(["createdAt", "id", "name", "token"]);
    const list = await c.request("/api/devices");
    expect(list.status).toBe(200);
    expect(await list.json()).toEqual({ devices: [{ id: d.id, name: d.name, createdAt: d.createdAt, lastUsedAt: null }] });
    expect((await c.request("/api/devices", "POST", c.browser, { name: "a\u200bb" })).status).toBe(400);
    expect(await (await c.request(`/api/devices/${d.id}`, "DELETE")).json()).toEqual({ ok: true });
    expect(await (await c.request("/api/devices")).json()).toEqual({ devices: [] });
    expect(await readFile(c.file, "utf8")).not.toContain(d.token);
  });

  for (const remote of ["lokal", "tailscale"] as const) {
    test(`Bearer ohne Cookie, Widerruf und kein Rückfall auf Cookie: ${remote}`, async () => {
      const publicOrigin = "https://test.example.ts.net";
      const c = await start(remote === "lokal" ? {} : { publicOrigin });
      const d = await c.create();
      const headers: Record<string, string> = { ...bearer(d.token), ...(remote === "lokal" ? {} : {
        host: new URL(publicOrigin).host,
        "x-forwarded-for": "100.64.0.9",
      }) };
      const res = await c.request("/api/me", "GET", headers);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ authenticated: true });
      expect((await c.request(`/api/devices/${d.id}`, "DELETE")).status).toBe(200);
      expect((await c.request("/api/me", "GET", headers)).status).toBe(401);
      expect((await c.request("/api/me", "GET", { ...headers, cookie: c.cookie })).status).toBe(401);
    });
  }

  test("Widerruf schließt beide Live-Ströme sofort, Browser bleibt verbunden", async () => {
    const c = await start();
    const d = await c.create();
    const created = await c.request("/api/conversations", "POST", c.browser, { agent: "general" });
    expect(created.status).toBe(201);
    const { conversation } = await created.json();
    const abort = new AbortController();
    try {
      const readers = [];
      for (const path of ["/api/telegram/events", `/api/conversations/${conversation.id}/events`]) {
        const res = await fetch(c.server.url + path, { headers: bearer(d.token), signal: abort.signal });
        expect(res.status).toBe(200);
        const reader = res.body!.getReader();
        expect((await reader.read()).done).toBe(false);
        readers.push(reader);
      }
      const browserStream = await fetch(c.server.url + "/api/telegram/events", { headers: c.browser, signal: abort.signal });
      expect((await browserStream.body!.getReader().read()).done).toBe(false);
      expect(c.server.eventStreamCount()).toBe(3);
      expect((await c.request(`/api/devices/${d.id}`, "DELETE")).status).toBe(200);
      for (const reader of readers) expect((await reader.read()).done).toBe(true);
      expect(c.server.eventStreamCount()).toBe(1);
    } finally { abort.abort(); }
  });

  test("Gerät schreibt ohne oder mit fremdem Origin; Cookie nur mit gleichem Origin, Nachrichten bleiben web", async () => {
    const sources: unknown[] = [];
    const c = await start({}, { chat: { async runTurn(opts) { sources.push(opts.source); return { text: "Testantwort" }; }, stop() {} } });
    const d = await c.create();
    for (const origin of [undefined, "https://fremd.example.org"]) {
      const extra: Record<string, string> = origin ? { origin } : {};
      const created = await c.request("/api/conversations", "POST", { ...bearer(d.token), ...extra }, { agent: "general" });
      expect(created.status).toBe(201);
      expect((await c.request("/api/conversations", "POST", { cookie: c.cookie, ...extra }, { agent: "general" })).status).toBe(403);
      const { conversation } = await created.json();
      expect((await c.request(`/api/conversations/${conversation.id}/messages`, "POST", { ...bearer(d.token), ...extra }, { text: "Hallo" })).status).toBe(202);
      // Auf die abgeschlossene Antwort warten, damit kein Turn nach dem Test weiterläuft.
      for (let i = 0; i < 100; i++) {
        const history = await (await c.request(`/api/conversations/${conversation.id}/messages`)).json();
        if (!history.running) break;
        await Bun.sleep(10);
      }
    }
    expect(sources).toEqual(["web", "web"]);
    expect((await c.request("/api/conversations", "POST", c.browser, { agent: "general" })).status).toBe(201);
  });

  test("zehn falsche Geräte-Bearer sperren vor der Prüfung auch gültige Tokens und Passwort-Login, getrennt nach Adresse", async () => {
    let now = Date.now();
    const c = await start({ publicOrigin: "https://app.example.org", access: ACCESS }, { now: () => now, accessCerts: new FakeCerts().fetch });
    const d = await c.create();
    const tunnel = (ip: string) => ({ host: "app.example.org", origin: "https://app.example.org", "cf-connecting-ip": ip, "cf-access-jwt-assertion": validJwt(now) });
    const from = tunnel("127.0.0.1");
    // Auch kaputte Geräte-Bearer zählen, andere Bearer dagegen nie.
    for (let i = 0; i < 10; i++) {
      const authorization = i % 2 ? "Bearer tybo_dev_kaputt extra" : "Bearer tybo_dev_kaputt";
      expect((await c.request("/api/me", "GET", { ...from, authorization })).status).toBe(401);
    }
    for (const token of [d.token, "tybo_dev_kaputt"]) {
      const res = await c.request("/api/me", "GET", { ...from, ...bearer(token) });
      expect(res.status).toBe(429);
      expect(res.headers.get("retry-after")).toBe("900");
    }
    expect((await c.request("/api/login", "POST", from, { password: PASSWORD })).status).toBe(429);
    expect((await c.request("/api/me", "GET", { ...tunnel("203.0.113.8"), ...bearer(d.token) })).status).toBe(200);
    expect((await c.request("/api/me", "GET", bearer(d.token))).status).toBe(200);
    expect((await c.request("/api/login", "POST", c.browser, { password: PASSWORD })).status).toBe(200);
    for (let i = 0; i < 12; i++) expect((await c.request("/api/me", "GET", bearer("alter-terminal-schluessel"))).status).toBe(401);
    expect((await c.request("/api/login", "POST", c.browser, { password: PASSWORD })).status).toBe(200);
    for (let i = 0; i < 10; i++) expect((await c.request("/api/me", "GET", bearer("tybo_dev_kaputt"))).status).toBe(401);
    expect((await c.request("/api/me", "GET", bearer(d.token))).status).toBe(429);
    expect((await c.request("/api/login", "POST", c.browser, { password: PASSWORD })).status).toBe(429);
    now += LOGIN_WINDOW_MS;
    expect((await c.request("/api/me", "GET", { ...tunnel("127.0.0.1"), ...bearer(d.token) })).status).toBe(200);
    expect((await c.request("/api/me", "GET", bearer(d.token))).status).toBe(200);
  });

  test("Rechte: Cookie verwaltet, Terminal verwaltet keine Geräte, Gerät darf nur sich selbst widerrufen", async () => {
    const c = await start();
    const own = await c.create("Eigene App");
    const other = await c.create("Andere App");
    const terminal = (await readCliToken(join(c.dir, "cli-token")))!;
    for (const headers of [bearer(own.token), bearer(terminal), { ...c.browser, ...bearer(own.token) }, { ...c.browser, ...bearer(terminal) }]) {
      expect((await c.request("/api/devices", "GET", headers)).status).toBe(403);
      expect((await c.request("/api/devices", "POST", headers, { name: "Unzulässig" })).status).toBe(403);
      expect((await c.request(`/api/devices/${other.id}`, "DELETE", headers)).status).toBe(403);
    }
    for (const path of ["/api/logout", "/api/logout-all"]) {
      const res = await c.request(path, "POST", bearer(own.token));
      expect(res.status).toBe(403);
      if (path === "/api/logout") expect((await res.json()).error).toContain("DELETE /api/devices/<eigene id>");
    }
    expect((await c.request("/api/me", "GET", bearer(other.token))).status).toBe(200);
    expect((await c.request("/api/me")).status).toBe(200);
    expect((await c.request(`/api/devices/${own.id}`, "DELETE", bearer(own.token))).status).toBe(200);
    expect((await c.request("/api/me", "GET", bearer(own.token))).status).toBe(401);
    expect((await c.request(`/api/devices/${other.id}`, "DELETE")).status).toBe(200);
    expect((await c.request("/api/devices", "GET", {})).status).toBe(401);
  });

  test("21. App wird mit klarer 409-Meldung abgelehnt", async () => {
    const c = await start();
    const first = await c.create();
    for (let i = 1; i < MAX_DEVICES; i++) await c.create(`App ${i}`);
    const over = await c.request("/api/devices", "POST", c.browser, { name: "Eine zu viel" });
    expect(over.status).toBe(409);
    expect((await over.json()).error).toContain("20");
    expect((await c.request("/api/me", "GET", bearer(first.token))).status).toBe(200);
  });

  test("API-Schlüssel für Geräte auch lokal nur lesbar; Push und Präsenz bleiben Browsern vorbehalten", async () => {
    const env: Record<string, string> = { WEB_ALLOW_KEY_EDIT: "true" };
    let changes = 0;
    const c = await start({}, { keys: {
      read: async () => env, running: () => env, editEnabledAtStart: () => true,
      set: async () => { changes++; }, remove: async () => { changes++; return true; },
    } });
    const d = await c.create();
    const headers = bearer(d.token);
    const keys = await c.request("/api/keys", "GET", headers);
    expect(keys.status).toBe(200);
    expect(await keys.json()).toMatchObject({ editAllowed: false, readOnlyReason: "tunnel" });
    expect((await c.request("/api/keys/OPENAI_API_KEY", "PUT", headers, { value: "erfundener-wert" })).status).toBe(403);
    expect((await c.request("/api/keys/OPENAI_API_KEY", "DELETE", headers)).status).toBe(403);
    expect(changes).toBe(0);
    for (const [path, method] of [["/api/push", "GET"], ["/api/push/subscriptions", "POST"], ["/api/presence", "POST"]]) {
      const res = await c.request(path, method, headers, method === "POST" ? {} : undefined);
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ error: "Nur im Browser" });
    }
  });

  for (const keepCurrent of [true, false]) {
    test(`Alle Geräte abmelden widerruft Apps, schließt ihre Verbindung und erhält Terminal, keepCurrent=${keepCurrent}`, async () => {
      const c = await start();
      const d = await c.create();
      const other = await c.create();
      const abort = new AbortController();
      try {
        const res = await fetch(c.server.url + "/api/telegram/events", { headers: bearer(d.token), signal: abort.signal });
        const reader = res.body!.getReader();
        expect((await reader.read()).done).toBe(false);
        const logout = await c.request("/api/logout-all", "POST", c.browser, { keepCurrent });
        expect(logout.status).toBe(200);
        expect(await logout.json()).toEqual({ ok: true, revoked: keepCurrent ? 0 : 1, revokedDevices: 2, loggedOut: !keepCurrent });
        expect((await reader.read()).done).toBe(true);
        for (const token of [d.token, other.token]) expect((await c.request("/api/me", "GET", bearer(token))).status).toBe(401);
        expect((await c.request("/api/me")).status).toBe(keepCurrent ? 200 : 401);
        const terminal = (await readCliToken(join(c.dir, "cli-token")))!;
        expect((await c.request("/api/me", "GET", bearer(terminal))).status).toBe(200);
        expect(JSON.parse(await readFile(c.file, "utf8")).devices).toEqual([]);
      } finally { abort.abort(); }
    });
  }

  test("Telefonhörer lehnt gültige Geräte ausdrücklich als browserOnly ab, vor Origin und Upgrade", async () => {
    const c = await start();
    const d = await c.create();
    for (const origin of [c.server.url, "https://fremd.example.org", ""]) {
      const res = await c.request(CALL_PATH, "GET", { ...bearer(d.token), origin, upgrade: "websocket" });
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ error: CALL_TEXT.browserOnly });
    }
  });
});
