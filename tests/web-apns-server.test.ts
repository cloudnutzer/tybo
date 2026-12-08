/** Voller Serverweg, ausschließlich temporäre Daten und ersetzter APNs-Versand. */
import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ApnsMessage, ApnsResult, ApnsSender, ApnsTarget } from "../src/web/apns";
import { readCliToken } from "../src/web/cli-token";
import { createWebServer, type WebServer, type WebServerDeps } from "../src/web/server";

const root = await mkdtemp(join(tmpdir(), "tybo-apns-server-"));
const servers: WebServer[] = [];
afterAll(async () => { for (const server of servers) await server.stop(); await rm(root, { recursive: true, force: true }); });
const password = "test-passwort-lang";
let counter = 0;

async function start(options: { enabled?: boolean; dir?: string; password?: string; deps?: WebServerDeps } = {}) {
  const dir = options.dir ?? join(root, String(++counter));
  const sent: { target: ApnsTarget; message: ApnsMessage }[] = [];
  const logs: string[] = [];
  const reply: { result: ApnsResult; hold?: Promise<void> } = { result: { status: "ok", code: 200 } };
  let closed = false;
  const sender: ApnsSender = {
    defaultEnvironment: "production",
    async send(target, message, current) {
      if (current && !current()) return { status: "error", reason: "Closed" };
      sent.push({ target, message });
      if (reply.hold) await reply.hold;
      return reply.result;
    },
    close() { closed = true; },
  };
  const server = await createWebServer({ host: "127.0.0.1", port: 0, password: options.password ?? password, allowedHosts: [], publicOrigin: null, access: null }, {
    dataDir: join(dir, "web"), sessionFile: join(dir, "sessions.json"), cliTokenFile: join(dir, "cli-token"),
    ...(options.enabled === false ? {} : { apns: sender }), telegramConfigured: false,
    log: line => logs.push(line), ...options.deps,
  });
  servers.push(server);
  const login = await fetch(`${server.url}/api/login`, { method: "POST", headers: { origin: server.url }, body: JSON.stringify({ password: options.password ?? password }) });
  expect(login.status).toBe(200);
  const cookie = login.headers.get("set-cookie")!.split(";")[0];
  const browser = (path: string, method = "GET", body?: unknown) => fetch(server.url + path, {
    method, headers: { cookie, origin: server.url }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const paired = await browser("/api/devices", "POST", { name: "Test-App" });
  expect(paired.status).toBe(201);
  const device: { id: string; token: string } = await paired.json();
  const native = (path: string, method = "GET", body?: unknown, token = device.token) => fetch(server.url + path, {
    method, headers: { authorization: `Bearer ${token}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const address = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex");
  const registration = { token: address, environment: "sandbox", name: "Test-App", appVersion: "1.0 (1)" };
  const register = () => native("/api/push/apns", "POST", registration);
  const cliToken = (await readCliToken(join(dir, "cli-token")))!;
  return { server, dir, device, address, registration, register, browser, native, sent, logs, reply, cliToken, closed: () => closed };
}

test("ohne APNs und ohne VAPID startet der Server; APNs-Anmeldung bleibt aus", async () => {
  const ctx = await start({ enabled: false });
  expect((await ctx.register()).status).toBe(503);
  expect((await (await ctx.browser("/api/push")).json()).devices).toEqual([]);
});

test("APNs arbeitet ohne VAPID und wird beim Serverstopp geschlossen", async () => {
  const ctx = await start();
  expect((await ctx.register()).status).toBe(201);
  const created = await ctx.browser("/api/conversations", "POST", { agent: "general" });
  const { conversation } = await created.json();
  expect(created.status).toBe(201);
  expect(await ctx.server.postToConversation(conversation.id, { text: "Nur Testinhalt" })).toBe(true);
  await waitFor(() => ctx.sent.length === 1);
  expect(ctx.sent[0].message.category).toBe("reply");
  await ctx.server.stop();
  expect(ctx.closed()).toBe(true);
});

async function waitFor(condition: () => boolean) {
  for (let i = 0; i < 200; i++) { if (condition()) return; await Bun.sleep(5); }
  throw new Error("Bedingung nicht erreicht");
}

test("Umgebung je Anmeldung überschreibt die Vorgabe, fehlt sie gilt production", async () => {
  const ctx = await start();
  const push = await ctx.register();
  expect(push.status).toBe(201);
  const { conversation } = await (await ctx.browser("/api/conversations", "POST", { agent: "general" })).json();
  await ctx.server.postToConversation(conversation.id, { kind: "notice", source: "pipeline", text: "Fertig" });
  await waitFor(() => ctx.sent.length === 1);
  expect(ctx.sent[0].target.environment).toBe("sandbox");
  const { environment: _environment, ...registration } = ctx.registration;
  expect((await ctx.native("/api/push/apns", "POST", registration)).status).toBe(200);
  await ctx.server.postToConversation(conversation.id, { kind: "notice", source: "pipeline", text: "Fertig" });
  await waitFor(() => ctx.sent.length === 2);
  expect(ctx.sent[1].target.environment).toBe("production");
  expect((await ctx.native("/api/push/apns", "POST", { ...registration, environment: "falsch" })).status).toBe(400);
});

test.each([{ code: 410, reason: "Unregistered" }, { code: 400, reason: "BadDeviceToken" }])("$reason entfernt nur die gesendete Anmeldung", async ({ code, reason }) => {
  const ctx = await start(); await ctx.register();
  ctx.reply.result = { status: "gone", code, reason };
  const { conversation } = await (await ctx.browser("/api/conversations", "POST", { agent: "general" })).json();
  await ctx.server.postToConversation(conversation.id, { kind: "notice", source: "pipeline", text: "Fertig" });
  await waitFor(() => ctx.logs.some(line => line.includes(reason)));
  expect((await (await ctx.browser("/api/push")).json()).devices).toEqual([]);
  expect((await ctx.native("/api/me")).status).toBe(200);
  expect(ctx.logs.join()).not.toContain(ctx.address);
  expect(ctx.logs.join()).not.toContain("Fertig");
});

test("verspätetes Unregistered lässt inzwischen erneuerte Anmeldung stehen", async () => {
  const ctx = await start(); await ctx.register();
  let release!: () => void;
  ctx.reply.hold = new Promise<void>(resolve => { release = resolve; });
  ctx.reply.result = { status: "gone", code: 410, reason: "Unregistered" };
  const { conversation } = await (await ctx.browser("/api/conversations", "POST", { agent: "general" })).json();
  try {
    await ctx.server.postToConversation(conversation.id, { kind: "notice", source: "pipeline", text: "Fertig" });
    await waitFor(() => ctx.sent.length === 1);
    expect((await ctx.native("/api/push/apns", "POST", { ...ctx.registration, token: "ef".repeat(32) })).status).toBe(200);
  } finally { release(); }
  await waitFor(() => ctx.logs.some(line => line.includes("Unregistered")));
  expect((await (await ctx.browser("/api/push")).json()).devices).toHaveLength(1);
});

test.each(["own", "browser", "all", "terminal"])("Widerruf über %s löscht APNs sofort", async via => {
  const ctx = await start(); await ctx.register();
  let result: Response;
  if (via === "own") result = await ctx.native(`/api/devices/${ctx.device.id}`, "DELETE");
  else if (via === "browser") result = await ctx.browser(`/api/devices/${ctx.device.id}`, "DELETE");
  else if (via === "all") result = await ctx.browser("/api/logout-all", "POST", {});
  else result = await fetch(ctx.server.url + "/api/logout-all", { method: "POST", headers: { authorization: `Bearer ${ctx.cliToken}` }, body: "{}" });
  expect(result.status).toBe(200);
  const { readFile } = await import("node:fs/promises");
  expect(JSON.parse(await readFile(join(ctx.dir, "web", "apns-subscriptions.json"), "utf8"))).toEqual([]);
  expect((await ctx.native("/api/me")).status).toBe(401);
});

test("Passwortwechsel beim Start räumt bestehende APNs-Anmeldungen weg", async () => {
  const ctx = await start(); await ctx.register(); await ctx.server.stop();
  const restarted = await start({ dir: ctx.dir, password: "anderes-passwort-lang" });
  expect((await (await restarted.browser("/api/push")).json()).devices).toEqual([]);
  const { readFile } = await import("node:fs/promises");
  expect(JSON.parse(await readFile(join(ctx.dir, "web", "apns-subscriptions.json"), "utf8"))).toEqual([]);
});

test("Knopfantwort per Gerätetoken entscheidet genau einmal, auch bei gleichzeitigen Antworten", async () => {
  const { testChoices } = await import("./choices-fixture");
  const { getChoice, onChoiceDecided, setChoicesFileForTests } = await import("../src/lib/choices");
  const choices = testChoices(join(root, "choice-contract.json"));
  const ctx = await start({ deps: { choices: choices.port } });
  let decisions = 0;
  const unlisten = onChoiceDecided("tool", () => { decisions++; });
  try {
    await ctx.register();
    await ctx.browser(`/api/push/subscriptions/${ctx.device.id}`, "PATCH", { settings: { preview: true } });
    const { conversation } = await (await ctx.browser("/api/conversations", "POST", { agent: "general" })).json();
    const { conversation: other } = await (await ctx.browser("/api/conversations", "POST", { agent: "general" })).json();
    const choice = await choices.create({ conversation: { type: "web", conversationId: conversation.id } });
    await waitFor(() => ctx.sent.length === 1);
    expect(ctx.sent[0].message).toMatchObject({ category: "choice", conversationId: conversation.id, choiceId: choice.id,
      buttons: [{ key: "ok", label: "Erlauben" }, { key: "no", label: "Ablehnen" }], requiresUnlock: true });
    const route = `/api/conversations/${conversation.id}/choices/${choice.id}`;
    expect((await ctx.native(`/api/conversations/${other.id}/choices/${choice.id}`, "POST", { option: "ok" })).status).toBe(404);
    expect((await ctx.native(route, "POST", { option: "unknown" })).status).toBe(400);
    const responses = await Promise.all([ctx.native(route, "POST", { option: "ok" }), ctx.native(route, "POST", { option: "no" })]);
    expect(responses.map(r => r.status).sort()).toEqual([200, 409]);
    const winner = await responses.find(r => r.status === 200)!.json();
    const loser = await responses.find(r => r.status === 409)!.json();
    expect(winner.choice.result.via).toBe("web");
    expect(loser).toMatchObject({ already: true, choice: winner.choice });
    expect(decisions).toBe(1);
    expect((await getChoice(choice.id))!.result!.key).toBe(winner.choice.result.key);
    const repeat = await ctx.browser(route, "POST", { option: "ok" });
    expect(repeat.status).toBe(409);
    expect(await repeat.json()).toEqual(loser);
    expect(ctx.sent).toHaveLength(1);
    await ctx.native(`/api/devices/${ctx.device.id}`, "DELETE");
    expect((await ctx.native(route, "POST", { option: "ok" })).status).toBe(401);
    expect(decisions).toBe(1);
  } finally { unlisten(); await ctx.server.stop(); setChoicesFileForTests(null); }
});

test("APNs-Ausnahme nur für die eigene Geräte-Anmeldung; Browser verwaltet beide Arten", async () => {
  const ctx = await start();
  expect((await ctx.browser("/api/push/apns", "POST", ctx.registration)).status).toBe(403);
  expect((await ctx.native("/api/push/apns", "POST", ctx.registration, ctx.cliToken)).status).toBe(403);
  expect((await ctx.native("/api/push/apns")).status).toBe(405);
  expect((await ctx.register()).status).toBe(201);
  expect((await ctx.register()).status).toBe(200);
  for (const [path, method, body] of [
    ["/api/push", "GET", undefined], ["/api/push/subscriptions", "POST", {}],
    [`/api/push/subscriptions/${ctx.device.id}`, "PATCH", { settings: { preview: true } }],
    [`/api/push/subscriptions/${ctx.device.id}`, "DELETE", undefined],
    ["/api/push/test", "POST", {}], ["/api/presence", "POST", {}],
  ] as const) expect((await ctx.native(path, method, body)).status).toBe(403);
  const listed = await (await ctx.browser("/api/push")).json();
  expect(listed.available).toBe(false);
  expect(listed.devices).toHaveLength(1);
  expect(listed.devices[0]).toMatchObject({ id: ctx.device.id, kind: "apns", name: ctx.registration.name });
  expect(JSON.stringify(listed)).not.toContain(ctx.address);
  expect(JSON.stringify(listed)).not.toContain(ctx.device.token);
  const updated = await ctx.browser(`/api/push/subscriptions/${ctx.device.id}`, "PATCH", { settings: { preview: true, notices: false }, name: "App neu" });
  expect(updated.status).toBe(200);
  expect((await updated.json()).device).toMatchObject({ name: "App neu", settings: { preview: true, notices: false } });
  expect((await ctx.browser(`/api/push/subscriptions/${ctx.device.id}`, "DELETE")).status).toBe(200);
  expect((await ctx.native("/api/me")).status).toBe(200);
  expect((await (await ctx.browser("/api/push")).json()).devices).toEqual([]);
  await ctx.register();
  expect((await ctx.native("/api/push/apns", "DELETE")).status).toBe(200);
  expect((await (await ctx.browser("/api/push")).json()).devices).toEqual([]);
});

test("Anmeldung prüft Felder; dieselbe Zustelladresse unter anderem Gerät ersetzt den Eintrag", async () => {
  const ctx = await start();
  for (const patch of [{ token: "xyz" }, { token: "abc" }, { token: "ab".repeat(101) }, { environment: "test" }, { name: "" }, { appVersion: "" }, { extra: true }]) {
    expect((await ctx.native("/api/push/apns", "POST", { ...ctx.registration, ...patch })).status).toBe(400);
  }
  await ctx.register();
  const second = await (await ctx.browser("/api/devices", "POST", { name: "App zwei" })).json();
  expect((await ctx.native("/api/push/apns", "POST", ctx.registration, second.token)).status).toBe(201);
  const list = (await (await ctx.browser("/api/push")).json()).devices;
  expect(list).toHaveLength(1);
  expect(list[0].id).toBe(second.id);
  expect((await ctx.native("/api/push/apns", "DELETE")).status).toBe(404);
  expect((await (await ctx.browser("/api/push")).json()).devices).toHaveLength(1);
});

test("Demo-Testweg bleibt im normalen Server 404, selbst mit injiziertem Leser", async () => {
  const ctx = await start({ deps: { demoApns: () => [] } });
  expect((await ctx.browser("/api/demo/apns")).status).toBe(404);
  expect((await ctx.native("/api/demo/apns")).status).toBe(404);
});
