import { afterEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { startDemoServer, type DemoServer } from "../src/web/demo";
import { createWebServer } from "../src/web/server";
import { loadReviewConfig, reviewEnvironmentError } from "../src/web/review-config";
import { REVIEW_PASSWORD, reviewConfig, reviewProject, tunnelHeaders } from "./web-review-fixture";

const demos: DemoServer[] = [];
afterEach(async () => { for (const demo of demos.splice(0)) await demo.stop(); });
async function start(review = true) {
  const logs: string[] = [];
  const demo = await startDemoServer(reviewConfig(), { review, log: line => logs.push(line) });
  demos.push(demo);
  const request = (path: string, headers: Record<string, string> = tunnelHeaders(), body?: unknown, method = body === undefined ? "GET" : "POST") =>
    fetch(demo.server.url + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), redirect: "manual" });
  return { demo, request, logs };
}

test("Prüf-Server verlangt explizit Demo, Loopback, Cloudflare-Origin und langes Passwort vor jeder Dateianlage", async () => {
  await expect(createWebServer(reviewConfig(), { review: true })).rejects.toThrow("demo: true");
  for (const extra of [
    { password: "" }, { password: "zu-kurz" }, { password: " ".repeat(24) }, { host: "0.0.0.0" },
    { publicOrigin: null }, { publicOrigin: "http://review.example" }, { publicOrigin: "https://test.tail.ts.net" },
    { access: { team: "test", aud: "a".repeat(64) } }, { allowedHosts: ["extra.example"] },
  ]) {
    await expect(createWebServer(reviewConfig(extra), { demo: true, review: true })).rejects.toThrow();
    await expect(startDemoServer(reviewConfig(extra), { review: true })).rejects.toThrow();
  }
});

test("auch Loopback, Ask, Geräte und geschützte Dateien haben keine automatische Demo-Sitzung", async () => {
  const { demo, request, logs } = await start();
  for (const headers of [tunnelHeaders(), { origin: demo.server.url }]) {
    for (const path of ["/api/me", "/api/conversations", "/api/devices"]) expect((await request(path, headers)).status).toBe(401);
    expect((await request("/api/ask", headers, { text: "Hallo" })).status).toBe(401);
    expect((await request("/api/inbox", headers, { text: "Hallo" })).status).toBe(401);
    expect((await request("/api/devices", headers, { name: "Prüfgerät" })).status).toBe(401);
    expect((await request("/app.js", headers)).status).toBe(302);
    expect((await request("/", headers)).headers.get("location")).toBe("/login");
    expect((await request("/login", headers)).status).toBe(200);
  }
  expect((await request("/api/ask", {}, { text: "Hallo" })).status).toBe(401);
  expect(logs.some(line => line.includes("ohne Anmeldung") || line.includes("werden abgelehnt"))).toBe(false);
  expect(existsSync(join(demo.dir, "web-sessions.json"))).toBe(false);
});

test("ohne review bleibt Cloudflare ohne Access gesperrt", async () => {
  const { request } = await start(false);
  const result = await request("/api/login", tunnelHeaders(), { password: REVIEW_PASSWORD });
  expect(result.status).toBe(403);
  expect((await result.json()).reason).toBe("nicht-eingerichtet");
});

test("Passwort funktioniert ohne Access; Host, Origin, Abmeldung und Bremse bleiben wirksam", async () => {
  const { demo, request } = await start();
  expect((await request("/login", tunnelHeaders({ host: "fremd.example" }))).status).toBe(421);
  expect((await request("/login", { host: "review.example" })).status).toBe(421);
  expect((await request("/api/login", tunnelHeaders({ origin: "https://fremd.example" }), { password: REVIEW_PASSWORD })).status).toBe(403);
  const login = await request("/api/login", tunnelHeaders(), { password: REVIEW_PASSWORD });
  expect(login.status).toBe(200);
  expect(login.headers.get("set-cookie")).toContain("Secure");
  const cookie = login.headers.get("set-cookie")!.split(";")[0];
  const headers = tunnelHeaders({ cookie });
  expect((await request("/api/me", headers)).status).toBe(200);
  expect((await request("/api/logout", headers, {})).status).toBe(200);
  expect((await request("/api/me", headers)).status).toBe(401);
  const bad = crypto.randomUUID();
  for (let n = 0; n < 10; n++) expect((await request("/api/login", tunnelHeaders(), { password: bad })).status).toBe(401);
  expect((await request("/api/login", tunnelHeaders(), { password: REVIEW_PASSWORD })).status).toBe(429);
  expect((await request("/api/login", tunnelHeaders({ "cf-connecting-ip": "203.0.113.19" }), { password: REVIEW_PASSWORD })).status).toBe(200);
  expect((await request("/api/login", { origin: demo.server.url }, { password: REVIEW_PASSWORD })).status).toBe(200);
});

test("Startprüfung verweigert fremde Geheimnisse, Dev-Schalter und alle .env-Varianten", async () => {
  const p = await reviewProject();
  try {
    expect(reviewEnvironmentError(p.env, p.cwd, p.project)).toBeNull();
    expect(loadReviewConfig(p.env).port).toBe(3199);
    for (const name of ["TELEGRAM_BOT_TOKEN", "TELEGRAM_USER_ID", "SUPABASE_URL", "SUPABASE_ANON_KEY", "CONVEX_URL", "ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GEMINI_API_KEY", "CUSTOM_TOKEN", "CUSTOM_SECRET", "CUSTOM_KEY", "APNS_KEY_ID", "WEB_DEV_DEMO", "WEB_DEV_SPEECH", "WEB_DEV_PUSH", "WEB_PUSH_PRIVATE_KEY", "WEB_ACCESS_TEAM"]) {
      const marker = crypto.randomUUID();
      const result = Bun.spawnSync([process.execPath, p.script], { cwd: p.cwd, env: { ...p.env, [name]: marker }, timeout: 10_000 });
      expect({ name, exit: result.exitCode }).toEqual({ name, exit: 1 });
      expect(result.stderr.toString()).not.toContain(marker);
    }
    for (const dir of [p.cwd, p.project]) {
      for (const name of [".env", ".env.local", ".env.production", ".env.example"]) {
        const file = join(dir, name);
        await writeFile(file, "# Auch eine leere Umgebungsdatei ist hier verboten\n");
        const result = Bun.spawnSync([process.execPath, "--no-env-file", p.script], { cwd: p.cwd, env: p.env, timeout: 10_000 });
        expect({ name, exit: result.exitCode }).toEqual({ name, exit: 1 });
        expect(result.stderr.toString()).toContain(".env");
        await rm(file);
      }
    }
    // Ohne --no-env-file lädt Bun die Datei selbst, noch vor dem Startskript.
    await writeFile(join(p.cwd, ".env"), "TELEGRAM_BOT_TOKEN=x\n");
    const result = Bun.spawnSync([process.execPath, p.script], { cwd: p.cwd, env: p.env, timeout: 10_000 });
    expect(result.exitCode).toBe(1);
    expect(result.stderr.toString()).toContain("fremde Zugangsdaten");
    expect(existsSync(join(p.project, "data"))).toBe(false);
    expect(existsSync(join(p.cwd, "data"))).toBe(false);
  } finally { await rm(p.root, { recursive: true, force: true }); }
});
