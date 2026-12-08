import { afterAll, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  LoginLimiter,
  LOGIN_GLOBAL_MAX_FAILURES,
  LOGIN_WINDOW_MS,
  SESSION_TTL_MS,
  SessionStore,
  hashToken,
  isAllowedHost,
  isRemoteRequest,
  isSameOrigin,
  passwordMatches,
  requestOrigin,
} from "../src/web/auth";
import { remoteKind } from "../src/web/config";

const dir = await mkdtemp(join(tmpdir(), "tybo-web-auth-"));
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("passwordMatches", () => {
  test("vergleicht exakt, auch bei unterschiedlicher Länge", () => {
    expect(passwordMatches("richtig-langes-pw", "richtig-langes-pw")).toBe(true);
    expect(passwordMatches("richtig-langes-p", "richtig-langes-pw")).toBe(false);
    expect(passwordMatches("richtig-langes-pw-x", "richtig-langes-pw")).toBe(false);
    expect(passwordMatches("", "richtig-langes-pw")).toBe(false);
    expect(passwordMatches(undefined, "richtig-langes-pw")).toBe(false);
    expect(passwordMatches(123, "richtig-langes-pw")).toBe(false);
    expect(passwordMatches("", "")).toBe(false);
  });
});

describe("SessionStore", () => {
  const password = "erfundenes-passwort-a";
  const changedPassword = "erfundenes-passwort-b";

  test("Fingerabdruck mit zufälligem Salz, kein Passwort oder Token im Klartext", async () => {
    const file = join(dir, "fingerprint.json");
    const token = await new SessionStore({ file, password }).create();
    const raw = await readFile(file, "utf8");
    const data = JSON.parse(raw);
    expect(data.version).toBe(1);
    expect(data.passwordFingerprint).toEqual({ algorithm: "scrypt", salt: expect.stringMatching(/^[a-f0-9]{32}$/), hash: expect.stringMatching(/^[a-f0-9]{64}$/) });
    expect(raw).not.toContain(password);
    expect(raw).not.toContain(token);
    const otherFile = join(dir, "fingerprint-other.json");
    await new SessionStore({ file: otherFile, password }).create();
    expect(JSON.parse(await readFile(otherFile, "utf8")).passwordFingerprint.salt).not.toBe(data.passwordFingerprint.salt);
  });

  test("gleiches Passwort erhält Sitzungen, Wechsel A → B → A verwirft dauerhaft ohne Login", async () => {
    const file = join(dir, "password-change.json");
    const token = await new SessionStore({ file, password }).create();
    const same = new SessionStore({ file, password });
    await same.load();
    expect(same.isValid(token)).toBe(true);
    const logs: string[] = [];
    const changed = new SessionStore({ file, password: changedPassword, log: line => logs.push(line) });
    await changed.load();
    expect(changed.size).toBe(0);
    expect(changed.isValid(token)).toBe(false);
    expect(JSON.parse(await readFile(file, "utf8")).sessions).toEqual([]);
    expect(logs).toEqual(["Passwort-Fingerabdruck geändert: 1 WebUI-Sitzungen verworfen"]);
    const back = new SessionStore({ file, password });
    await back.load();
    expect(back.size).toBe(0);
    expect(back.isValid(token)).toBe(false);
  });

  test("alte Datei bekommt sofort Fingerabdruck, ohne Passwort bleibt er bei Schreibvorgängen erhalten", async () => {
    const file = join(dir, "legacy-password.json");
    const token = await new SessionStore({ file }).create();
    const upgraded = new SessionStore({ file, password });
    await upgraded.load();
    expect(upgraded.isValid(token)).toBe(true);
    const saved = JSON.parse(await readFile(file, "utf8")).passwordFingerprint;
    expect(saved.algorithm).toBe("scrypt");
    const offline = new SessionStore({ file });
    await offline.load();
    expect(offline.isValid(token)).toBe(true);
    await offline.create();
    expect(JSON.parse(await readFile(file, "utf8")).passwordFingerprint).toEqual(saved);
    const changed = new SessionStore({ file, password: changedPassword });
    await changed.load();
    expect(changed.size).toBe(0);
  });

  test("beschädigter Fingerabdruck ist kein Altbestand ohne Fingerabdruck", async () => {
    const file = join(dir, "broken-fingerprint.json");
    const token = await new SessionStore({ file, password }).create();
    const data = JSON.parse(await readFile(file, "utf8"));
    for (const invalid of [null, {}, { ...data.passwordFingerprint, hash: "kurz" }, { ...data.passwordFingerprint, salt: "kaputt" }]) {
      await writeFile(file, JSON.stringify({ ...data, passwordFingerprint: invalid }));
      const store = new SessionStore({ file, password });
      await store.load();
      expect(store.isValid(token)).toBe(false);
      expect(store.size).toBe(0);
    }
  });

  test("Token ist 32 Byte zufällig, auf der Platte liegt nur der Hash, Datei 0600", async () => {
    const file = join(dir, "a", "web-sessions.json");
    const store = new SessionStore({ file });
    const token = await store.create();
    expect(Buffer.from(token, "base64url").length).toBe(32);
    expect(await store.create()).not.toBe(token);
    const raw = await readFile(file, "utf8");
    expect(raw).not.toContain(token);
    expect(raw).toContain(hashToken(token));
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect(store.isValid(token)).toBe(true);
    expect(store.isValid("x".repeat(43))).toBe(false);
    expect(store.isValid(hashToken(token))).toBe(false);
    expect(store.isValid(null)).toBe(false);
  });

  test("gespeicherte Session gilt nach dem Neuladen noch", async () => {
    const file = join(dir, "b.json");
    const token = await new SessionStore({ file }).create();
    const reloaded = new SessionStore({ file });
    await reloaded.load();
    expect(reloaded.isValid(token)).toBe(true);
  });

  test("Session läuft nach 30 Tagen ab, auch nach dem Neuladen", async () => {
    const file = join(dir, "c.json");
    let now = 1_000_000;
    const store = new SessionStore({ file, now: () => now });
    const token = await store.create();
    const created = now;
    for (let day = 1; day < 30; day++) {
      now = created + day * 24 * 60 * 60 * 1000;
      expect(store.isValid(token)).toBe(true);
      await store.flush();
    }
    now = created + SESSION_TTL_MS - 1;
    expect(store.isValid(token)).toBe(true);
    await store.flush();
    const reloaded = new SessionStore({ file, now: () => now });
    await reloaded.load();
    expect(reloaded.isValid(token)).toBe(true);
    now += 1;
    expect(store.isValid(token)).toBe(false);
    await reloaded.load();
    expect(reloaded.isValid(token)).toBe(false);
  });

  test("Abmelden wirkt im Speicher und in der Datei", async () => {
    const file = join(dir, "d.json");
    const store = new SessionStore({ file });
    const keep = await store.create();
    const gone = await store.create();
    await store.revoke(gone);
    expect(store.isValid(gone)).toBe(false);
    const reloaded = new SessionStore({ file });
    await reloaded.load();
    expect(reloaded.isValid(gone)).toBe(false);
    expect(reloaded.isValid(keep)).toBe(true);
    expect(await readFile(file, "utf8")).not.toContain(hashToken(gone));
  });

  test("parallele Schreibvorgänge verlieren keine Session", async () => {
    const file = join(dir, "e.json");
    const store = new SessionStore({ file });
    const tokens = await Promise.all(Array.from({ length: 20 }, () => store.create()));
    const reloaded = new SessionStore({ file });
    await reloaded.load();
    expect(tokens.every(t => reloaded.isValid(t))).toBe(true);
    expect((await stat(file)).mode & 0o777).toBe(0o600);
  });

  test("kaputte oder fehlende Datei ermöglicht keine Anmeldung", async () => {
    const missing = new SessionStore({ file: join(dir, "fehlt.json") });
    await missing.load();
    expect(missing.size).toBe(0);

    const file = join(dir, "kaputt.json");
    const token = "A".repeat(43);
    for (const content of [
      "{nicht json",
      "null",
      JSON.stringify({ sessions: "x" }),
      JSON.stringify({ sessions: [{ hash: token, expires: Date.now() + 1e9 }] }),
      JSON.stringify({ sessions: [{ hash: hashToken(token), expires: "morgen" }] }),
      JSON.stringify({ sessions: [{ hash: hashToken(token), expires: Date.now() - 1 }] }),
    ]) {
      await writeFile(file, content);
      const store = new SessionStore({ file });
      await store.load();
      expect(store.isValid(token)).toBe(false);
    }
  });
});

describe("LoginLimiter", () => {
  test("nach 10 Fehlversuchen gesperrt, nach 15 Minuten wieder frei, pro IP", () => {
    let now = 0;
    const limiter = new LoginLimiter({ now: () => now });
    for (let i = 0; i < 10; i++) {
      expect(limiter.isBlocked("10.0.0.1")).toBe(false);
      limiter.recordFailure("10.0.0.1");
      now += 1000;
    }
    expect(limiter.isBlocked("10.0.0.1")).toBe(true);
    expect(limiter.isBlocked("10.0.0.2")).toBe(false);
    // erster Fehlversuch bei t=0 fällt bei t=15min aus dem Fenster
    now = 15 * 60 * 1000;
    expect(limiter.isBlocked("10.0.0.1")).toBe(false);
    limiter.recordFailure("10.0.0.1");
    expect(limiter.isBlocked("10.0.0.1")).toBe(true);
  });
});

describe("optionale globale Passwortsperre", () => {
  test("gleitendes Fenster zählt nur frische Passwort-Fehlversuche", () => {
    let now = 0;
    const limiter = new LoginLimiter({ now: () => now, globalMaxFailures: LOGIN_GLOBAL_MAX_FAILURES });
    for (let i = 0; i < 49; i++) expect(limiter.recordPasswordFailure(`alt-${i}`)).toBe(false);
    now = LOGIN_WINDOW_MS;
    expect(limiter.recordPasswordFailure("neu")).toBe(false);
    expect(limiter.isPasswordBlocked("frei")).toBe(false);
    for (let i = 0; i < 48; i++) expect(limiter.recordPasswordFailure(`neu-${i}`)).toBe(false);
    expect(limiter.recordPasswordFailure("fuenfzig")).toBe(true);
    expect(limiter.isPasswordBlocked("frei")).toBe(true);
    expect(limiter.isBlocked("frei")).toBe(false);
    expect(limiter.recordPasswordFailure("weiter")).toBe(false);
    now += LOGIN_WINDOW_MS;
    expect(limiter.isPasswordBlocked("frei")).toBe(false);
  });

  test("Einrichtungsmodus bleibt ohne Option bei der bisherigen Grenze je Adresse", () => {
    const limiter = new LoginLimiter({ now: () => 0 });
    for (let i = 0; i < 100; i++) expect(limiter.recordPasswordFailure(`adresse-${i}`)).toBe(false);
    expect(limiter.isPasswordBlocked("frei")).toBe(false);
    for (let i = 0; i < 10; i++) limiter.recordFailure("gesperrt");
    expect(limiter.isBlocked("gesperrt")).toBe(true);
  });
});

describe("isAllowedHost", () => {
  const config = { port: 3100, allowedHosts: ["mac.local", "[fd00::5]"] };
  const ifaces = ["192.168.1.20", "fe80::1"];

  test("erlaubt lokale Namen, eigene IPs und Einträge, jeweils mit Port", () => {
    for (const host of [
      "localhost:3100", "LOCALHOST:3100", "127.0.0.1:3100", "[::1]:3100",
      "192.168.1.20:3100", "[fe80::1]:3100", "mac.local:3100", "Mac.Local:3100", "[fd00::5]:3100",
    ]) expect(isAllowedHost(host, config, ifaces)).toBe(true);
  });

  test("lehnt fremde Namen, falsche Ports und Unsinn ab", () => {
    for (const host of [
      null, "", "evil.example:3100", "localhost", "localhost:80", "localhost:3101",
      "127.0.0.1:3100.evil", "localhost.:3100", "192.168.1.21:3100", "mac.local.evil.example:3100",
      "localhost:3100@evil", "user@localhost:3100", "[::1:3100",
    ]) expect(isAllowedHost(host, config, ifaces)).toBe(false);
  });

  test("ohne Port nur, wenn der Server auf Port 80 läuft", () => {
    expect(isAllowedHost("localhost", { port: 80, allowedHosts: [] }, [])).toBe(true);
  });
});

describe("isSameOrigin", () => {
  const req = (headers: Record<string, string>) =>
    new Request("http://localhost:3100/api/logout", { method: "POST", headers });

  test("gleicher Origin passt", () => {
    expect(isSameOrigin(req({ host: "localhost:3100", origin: "http://localhost:3100" }))).toBe(true);
    expect(isSameOrigin(req({ host: "192.168.1.20:3100", origin: "http://192.168.1.20:3100" }))).toBe(true);
  });

  test("fremder, fehlender oder null-Origin wird abgelehnt", () => {
    for (const origin of [
      undefined, "null", "http://evil.example", "http://localhost:3101", "https://localhost:3100",
      "http://127.0.0.1:3100", "http://localhost:3100/", "kein-url",
    ]) {
      const headers: Record<string, string> = { host: "localhost:3100" };
      if (origin !== undefined) headers.origin = origin;
      expect(isSameOrigin(req(headers))).toBe(false);
    }
  });
});

describe("Eigener Reverse-Proxy: Belege für die Doku (Issue #570)", () => {
  const config = { port: 3100, allowedHosts: ["tybo.example.org"] };

  test("WEB_ALLOWED_HOSTS erlaubt die Domain nur mit dem WebUI-Port", () => {
    expect(isAllowedHost("tybo.example.org", config, [])).toBe(false);
    expect(isAllowedHost("tybo.example.org:443", config, [])).toBe(false);
    expect(isAllowedHost("tybo.example.org:3100", config, [])).toBe(true);
  });

  test("HTTPS-Origin scheitert auch bei gleichem Namen und Port", () => {
    const req = (scheme: string) => new Request("http://127.0.0.1:3100/api/login", {
      method: "POST",
      headers: { host: "tybo.example.org:3100", origin: `${scheme}://tybo.example.org:3100` },
    });
    expect(isSameOrigin(req("https"))).toBe(false);
    expect(isSameOrigin(req("http"))).toBe(true);
  });

  test("Loopback ohne Weiterleitungs-Kopfzeilen gilt trotz HTTPS-Origin als lokal", () => {
    const headers = { host: "127.0.0.1:3100", origin: "https://tybo.example.org" };
    const req = new Request("http://127.0.0.1:3100/api/me", { headers });
    for (const publicOrigin of [null, "https://tybo.example.org"]) {
      const origin = requestOrigin(req, "127.0.0.1", publicOrigin);
      expect(origin).toEqual({ local: true, tunneled: false, via: null, clientIp: "127.0.0.1" });
      expect(isAllowedHost(req.headers.get("host"), config, [])).toBe(true);
      expect(isRemoteRequest(req, "127.0.0.1", origin)).toBe(false);
      expect(isSameOrigin(req)).toBe(false);

      const forwarded = new Request(req.url, { headers: { ...headers, "X-Forwarded-For": "203.0.113.7" } });
      const forwardedOrigin = requestOrigin(forwarded, "127.0.0.1", publicOrigin);
      expect(forwardedOrigin.local).toBe(false);
      expect(isRemoteRequest(forwarded, "127.0.0.1", forwardedOrigin)).toBe(true);
      expect(requestOrigin(req, "192.168.1.20", publicOrigin).local).toBe(false);
    }
  });

  test("eigene Domain in WEB_PUBLIC_ORIGIN wählt Cloudflare, erst CF-Connecting-IP erkennt den Tunnel", () => {
    const publicOrigin = "https://tybo.example.org";
    const kind = remoteKind({ publicOrigin });
    expect(kind).toBe("cloudflare");
    const headers = { host: "tybo.example.org", "X-Forwarded-For": "203.0.113.7" };
    const req = new Request("http://127.0.0.1:3100/", { headers });
    expect(requestOrigin(req, "127.0.0.1", publicOrigin, kind!)).toEqual({
      local: false, tunneled: false, via: null, clientIp: "127.0.0.1",
    });
    const cloudflare = new Request(req.url, { headers: { ...headers, "CF-Connecting-IP": "203.0.113.7" } });
    expect(requestOrigin(cloudflare, "127.0.0.1", publicOrigin, kind!)).toEqual({
      local: false, tunneled: true, via: "cloudflare", clientIp: "203.0.113.7",
    });
  });
});
