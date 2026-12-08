/** Issue #584: CLI gegen temporäre Dateien, HTTP-Attrappen und einen echten Web-Server. */
import { afterEach, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { access, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { runTybo, type TyboOptions } from "../scripts/tybo";
import { createProcessLock, type ProcessLock } from "../src/app/lifecycle";
import { DeviceStore } from "../src/web/devices";
import { ApnsStore } from "../src/web/apns-store";
import { SessionStore } from "../src/web/auth";
import { readCliToken } from "../src/web/cli-token";
import { createWebServer, type WebServer } from "../src/web/server";

const PASSWORD = "erfundenes-cli-passwort";
const roots: string[] = [];
const locks: ProcessLock[] = [];
const servers: WebServer[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) await s.stop();
  for (const lock of locks.splice(0)) await lock.release();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function fixture(running = false) {
  const root = await mkdtemp(join(tmpdir(), "tybo-web-cli-"));
  roots.push(root);
  const file = join(root, "data", "web-sessions.json");
  const sessions = new SessionStore({ file, password: PASSWORD });
  const browser = await sessions.create();
  const deviceFile = join(root, "data", "web-devices.json");
  const devices = new DeviceStore({ file: deviceFile, password: PASSWORD });
  const device = (await devices.create("Test-App"))!;
  const cli = randomBytes(32).toString("base64url");
  await writeFile(join(root, "data", "cli-token"), cli, { mode: 0o600 });
  if (running) {
    const lock = createProcessLock({ path: join(root, "bot.lock"), root, pid: process.pid });
    expect((await lock.tryAcquire()).ok).toBe(true);
    locks.push(lock);
  }
  const out: string[] = [];
  const err: string[] = [];
  const env = { WEB_ENABLED: "true", WEB_PASSWORD: PASSWORD, WEB_HOST: "127.0.0.1", WEB_PORT: "3198" };
  const run = (overrides: Partial<TyboOptions> = {}) => runTybo({
    root, env, args: ["web", "abmelden"], out: text => out.push(text), err: text => err.push(text), ...overrides,
  });
  return { root, file, deviceFile, device, sessions, browser, cli, out, err, env, run };
}

describe("tybo web abmelden", () => {
  test("ohne Bot: Datei sofort leer, Fingerabdruck und Terminal-Schlüssel erhalten, Rechte 0600", async () => {
    const c = await fixture();
    const apnsFile = ApnsStore.fileIn(join(c.root, "data", "web"));
    const apns = new ApnsStore({ file: apnsFile, hasDevice: id => id === c.device.id });
    await apns.upsert({ id: c.device.id, token: randomBytes(32).toString("hex"), environment: "sandbox", name: "Test-App", appVersion: "1.0" });
    const before = JSON.parse(await readFile(c.file, "utf8"));
    expect(await c.run({ env: {}, fetch: (() => { throw new Error("Kein Netz ohne Bot"); }) as unknown as typeof fetch })).toBe(0);
    expect(JSON.parse(await readFile(apnsFile, "utf8"))).toEqual([]);
    const after = JSON.parse(await readFile(c.file, "utf8"));
    expect(after).toEqual({ ...before, sessions: [] });
    const reloaded = new SessionStore({ file: c.file, password: PASSWORD });
    await reloaded.load();
    expect(reloaded.isValid(c.browser)).toBe(false);
    const devices = new DeviceStore({ file: c.deviceFile, password: PASSWORD });
    await devices.load();
    expect(await devices.authenticate(c.device.token)).toBeNull();
    expect((await stat(c.deviceFile)).mode & 0o777).toBe(0o600);
    expect((await stat(c.file)).mode & 0o777).toBe(0o600);
    expect(await readFile(join(c.root, "data", "cli-token"), "utf8")).toBe(c.cli);
    expect(await access(join(c.root, "bot.lock")).then(() => true, () => false)).toBe(false);
    expect(c.out).toEqual(["Alle WebUI-Geräte abgemeldet (1 Sitzung, 1 gekoppelte App). Der Terminal-Zugang bleibt gültig."]);
    expect(c.err).toEqual([]);
    for (const secret of [PASSWORD, c.browser, c.cli, before.passwordFingerprint.hash]) expect(c.out.join("\n")).not.toContain(secret);
    expect(await c.run({ env: {} })).toBe(0);
    expect(c.out.at(-1)).toContain("0 Sitzungen");
  });

  test("fehlende oder alte Datei ohne Fingerabdruck lässt sich auch ohne WebUI-Konfiguration leeren", async () => {
    const c = await fixture();
    const legacy = JSON.parse(await readFile(c.file, "utf8"));
    delete legacy.passwordFingerprint;
    await writeFile(c.file, JSON.stringify(legacy));
    expect(await c.run({ env: {} })).toBe(0);
    expect(JSON.parse(await readFile(c.file, "utf8"))).toEqual({ version: 1, sessions: [] });
    await rm(c.file);
    expect(await c.run({ env: {} })).toBe(0);
    expect(JSON.parse(await readFile(c.file, "utf8")).sessions).toEqual([]);
  });

  test("Schreibfehler offline ergeben Exit 1, keinen Erfolg", async () => {
    const c = await fixture();
    await rm(c.file);
    await mkdir(c.file);
    expect(await c.run({ env: {} })).toBe(1);
    expect(c.out).toEqual([]);
    expect(c.err.join("\n")).toContain("nicht dauerhaft abgemeldet");
    expect(await access(join(c.root, "bot.lock")).then(() => true, () => false)).toBe(false);
  });

  test("Gerätedatei offline nicht schreibbar: kein Erfolg, Sperre wird freigegeben", async () => {
    const c = await fixture();
    await rm(c.deviceFile);
    await mkdir(c.deviceFile);
    expect(await c.run({ env: {} })).toBe(1);
    expect(c.out).toEqual([]);
    expect(c.err.join("\n")).toContain("nicht dauerhaft abgemeldet");
    expect(await access(join(c.root, "bot.lock")).then(() => true, () => false)).toBe(false);
  });

  test("Online-Zählung enthält Apps, ungültige Gerätezählung bestätigt keine Abmeldung", async () => {
    const c = await fixture(true);
    for (const revokedDevices of [2, -1, 1.5, "2"]) {
      c.out.length = 0;
      const code = await c.run({ fetch: (async url => Response.json(String(url).endsWith("/api/me")
        ? { authenticated: true } : { ok: true, revoked: 3, revokedDevices })) as typeof fetch });
      expect(code).toBe(revokedDevices === 2 ? 0 : 1);
      if (revokedDevices === 2) expect(c.out[0]).toContain("3 Sitzungen, 2 gekoppelte Apps");
      else expect(c.out).toEqual([]);
    }
  });

  test("laufender Bot: ApiClient mit Bearer, POST und Projekt-.env, keine direkte Dateiänderung", async () => {
    const c = await fixture(true);
    await writeFile(join(c.root, ".env"), `WEB_ENABLED=true\nWEB_PASSWORD=${PASSWORD}\nWEB_PORT=3197\n`);
    const before = await readFile(c.file, "utf8");
    const calls: { url: string; init: RequestInit }[] = [];
    expect(await c.run({ fetch: (async (url, init) => {
      calls.push({ url: String(url), init: init! });
      return Response.json(String(url).endsWith("/api/me") ? { authenticated: true } : { ok: true, revoked: 3 });
    }) as typeof fetch })).toBe(0);
    expect(calls.map(c => c.url)).toEqual(["http://127.0.0.1:3197/api/me", "http://127.0.0.1:3197/api/logout-all"]);
    for (const call of calls) {
      expect(new Headers(call.init.headers).get("authorization")).toBe(`Bearer ${c.cli}`);
      expect(call.init.redirect).toBe("manual");
      expect(call.init.signal).toBeDefined();
    }
    expect(calls[1].init.method).toBe("POST");
    expect(JSON.parse(String(calls[1].init.body))).toEqual({ keepCurrent: false });
    expect(await readFile(c.file, "utf8")).toBe(before);
    expect(c.out[0]).toContain("3 Sitzungen");
  });

  for (const failure of ["net-login", "net-post", "401-login", "401-post", "403", "404", "500", "redirect", "invalid"]) {
    test(`laufender Bot: ${failure} ergibt Exit 1 und ändert die Datei nie`, async () => {
      const c = await fixture(true);
      const before = await readFile(c.file, "utf8");
      const rawSecret = "erfundener-geheimer-fehler";
      expect(await c.run({ fetch: (async (url) => {
        const login = String(url).endsWith("/api/me");
        if ((failure === "net-login" && login) || (failure === "net-post" && !login)) throw new Error(rawSecret);
        if (failure === "401-login" && login) return Response.json({ error: rawSecret }, { status: 401 });
        if (login) return Response.json({ authenticated: true });
        const status = failure === "401-post" ? 401 : failure === "redirect" ? 302 : failure === "invalid" ? 200 : Number(failure);
        return Response.json({ error: rawSecret }, { status });
      }) as typeof fetch })).toBe(1);
      expect(await readFile(c.file, "utf8")).toBe(before);
      expect(c.out).toEqual([]);
      expect(c.err.length).toBeGreaterThan(0);
      for (const secret of [PASSWORD, c.browser, c.cli, rawSecret]) expect(c.err.join("\n")).not.toContain(secret);
    });
  }

  test("fehlender Schlüssel, ausgeschaltete WebUI und unklare Bot-Sperre geben keine Dateiänderung frei", async () => {
    const c = await fixture();
    await writeFile(join(c.root, "bot.lock"), "nicht-lesbarer-zustand");
    const before = await readFile(c.file, "utf8");
    expect(await c.run({ env: {} })).toBe(1);
    await rm(join(c.root, "data", "cli-token"));
    expect(await c.run()).toBe(1);
    expect(await readFile(c.file, "utf8")).toBe(before);
  });

  test("--dev verwendet nur Entwicklungsschlüssel und Port aus Umgebung, selbst ohne Bot-Sperre", async () => {
    const c = await fixture();
    const devToken = randomBytes(32).toString("base64url");
    await mkdir(join(c.root, "data", "web-dev"));
    await writeFile(join(c.root, "data", "web-dev", "cli-token"), devToken);
    await writeFile(join(c.root, ".env"), `WEB_PORT=3100\nTYBO_DEV_PORT=3100\n`);
    const before = await readFile(c.file, "utf8");
    for (const port of [undefined, "3299"]) {
      const urls: string[] = [];
      expect(await c.run({ args: ["web", "abmelden", "--dev"], env: port ? { TYBO_DEV_PORT: port } : {}, fetch: (async (url, init) => {
        urls.push(String(url));
        expect(new Headers(init!.headers).get("authorization")).toBe(`Bearer ${devToken}`);
        return Response.json(String(url).endsWith("/api/me") ? { authenticated: true } : { ok: true, revoked: 1 });
      }) as typeof fetch })).toBe(0);
      expect(urls).toEqual([`http://127.0.0.1:${port ?? "3199"}/api/me`, `http://127.0.0.1:${port ?? "3199"}/api/logout-all`]);
    }
    expect(await c.run({ args: ["web", "abmelden", "--dev"], env: {}, fetch: (() => { throw new Error("offline"); }) as unknown as typeof fetch })).toBe(1);
    expect(await c.run({ args: ["web", "abmelden", "--dev"], env: { TYBO_DEV_PORT: "kein-port" } })).toBe(2);
    expect(await readFile(c.file, "utf8")).toBe(before);
  });

  test("echter Server mit Terminal-Schlüssel: CLI widerruft Browser-Token und schließt seinen SSE-Strom", async () => {
    const c = await fixture(true);
    const server = await createWebServer(
      { host: "127.0.0.1", port: 0, password: PASSWORD, allowedHosts: [] },
      { sessionFile: c.file, cliTokenFile: join(c.root, "data", "cli-token"), dataDir: join(c.root, "data", "web"), keepaliveMs: 60_000, log: line => c.out.push(line) },
    );
    servers.push(server);
    const cookie = `tybo_web=${c.browser}`;
    const abort = new AbortController();
    try {
      const sse = await fetch(server.url + "/api/telegram/events", { headers: { cookie }, signal: abort.signal });
      expect(sse.status).toBe(200);
      const reader = sse.body!.getReader();
      expect((await reader.read()).done).toBe(false);
      expect(await c.run({ env: { ...c.env, WEB_PORT: new URL(server.url).port } })).toBe(0);
      expect((await reader.read()).done).toBe(true);
      expect(server.eventStreamCount()).toBe(0);
      expect((await fetch(server.url + "/api/me", { headers: { authorization: `Bearer ${c.device.token}` } })).status).toBe(401);
      expect(JSON.parse(await readFile(c.deviceFile, "utf8")).devices).toEqual([]);
      expect(c.out.some(line => line.includes("1 gekoppelte App"))).toBe(true);
      expect((await fetch(server.url + "/api/me", { headers: { cookie } })).status).toBe(401);
      const token = (await readCliToken(join(c.root, "data", "cli-token")))!;
      expect((await fetch(server.url + "/api/me", { headers: { authorization: `Bearer ${token}` } })).status).toBe(200);
      expect(JSON.parse(await readFile(c.file, "utf8")).sessions).toEqual([]);
      for (const secret of [PASSWORD, c.browser, token, c.device.token]) expect(c.out.concat(c.err).join("\n")).not.toContain(secret);
    } finally { abort.abort(); }
  });

  test("Hilfe und falsche Argumente verändern keine Sitzungen", async () => {
    const c = await fixture();
    const before = await readFile(c.file, "utf8");
    for (const args of [["help"], ["web"], ["web", "help"], ["web", "--help"]]) expect(await c.run({ args })).toBe(0);
    for (const args of [["web", "falsch"], ["web", "abmelden", "--yes"], ["web", "abmelden", "--dev", "extra"]]) expect(await c.run({ args })).toBe(2);
    expect(c.out.join("\n")).toContain("tybo web abmelden");
    expect(await readFile(c.file, "utf8")).toBe(before);
  });

  test("echter CLI-Prozess nutzt TYBO_ROOT im temporären Ordner und beendet sich mit Exit 0", async () => {
    const c = await fixture();
    const child = Bun.spawn([process.execPath, "--no-env-file", resolve(import.meta.dir, "../scripts/tybo.ts"), "web", "abmelden"], {
      cwd: tmpdir(), env: { PATH: process.env.PATH, TYBO_ROOT: c.root }, stdout: "pipe", stderr: "pipe",
    });
    const [code, out, err] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    expect(code).toBe(0);
    expect(out).toContain("Alle WebUI-Geräte abgemeldet");
    expect(err).toBe("");
    expect(JSON.parse(await readFile(c.file, "utf8")).sessions).toEqual([]);
  });
});
