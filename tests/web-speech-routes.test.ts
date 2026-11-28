/** Gegenproben zum Serverschnitt #790: gemeinsame Grenzen und aktuelle Ports. */
import { afterAll, afterEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCallProbeRoutes } from "../src/web/call-probe-routes";
import { createProbeLimiter } from "../src/web/call-probe";
import { createVoiceRoutes } from "../src/web/voice-routes";
import { createVoiceWizardRoutes } from "../src/web/voice-wizard-routes";
import { createWebServer, type WebServer, type WebServerDeps } from "../src/web/server";
import { createRateLimit, TTS_RATE_LIMIT, TTS_RATE_WINDOW_MS, type SpeechPort } from "../src/web/speech";
import { ConversationStore } from "../src/web/store";
import type { RequestAuth } from "../src/web/route-http";
import type { VoiceClonePort } from "../src/web/voice-clone";
import type { VoiceWizardPort } from "../src/web/voice-agent-wizard";
import { fakePort, gate } from "./call-fixture";
import { wavSilence } from "./speech-fixture";

const root = await mkdtemp(join(tmpdir(), "web-speech-routes-"));
const servers: WebServer[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) await server.stop({ graceMs: 50 });
});
afterAll(() => rm(root, { recursive: true, force: true }));

async function start(extra: WebServerDeps = {}) {
  const dir = await mkdtemp(join(root, "server-"));
  const store = new ConversationStore({ dir: join(dir, "web") });
  await store.load();
  const conversation = await store.createConversation("general");
  const deps: WebServerDeps = {
    sessionFile: join(dir, "sessions.json"), conversationStore: store, uiVersion: "test",
    chat: { runTurn: async () => ({ text: "Antwort" }), stop() {} }, log: () => {}, ...extra,
  };
  const server = await createWebServer({ host: "127.0.0.1", port: 0, allowedHosts: [], password: "test-passwort-lang" }, deps);
  servers.push(server);
  const login = async () => {
    const response = await fetch(server.url + "/api/login", {
      method: "POST", headers: { origin: server.url }, body: JSON.stringify({ password: "test-passwort-lang" }),
    });
    expect(response.status).toBe(200);
    return response.headers.get("set-cookie")!.split(";")[0]!;
  };
  const cookie = await login();
  const api = (path: string, method = "GET", body?: string | Uint8Array, session = cookie) =>
    fetch(server.url + path, { method, headers: { cookie: session, origin: server.url },
      body: body instanceof Uint8Array ? new Uint8Array(body) : body });
  return { deps, api, login, id: conversation.id, store };
}

function clonePort(): VoiceClonePort {
  return {
    list: async () => ({ voices: [], engine: { ready: false }, inUse: false,
      texts: { consent: "", reading: "", probe: "", minSeconds: 5, maxSeconds: 30 } }),
    create: async () => ({ ok: false, reason: "leer" }),
    probe: async () => ({ ok: true, audio: new Uint8Array([1, 2]), mime: "audio/wav" }),
    use: async () => ({ ok: true }), remove: async () => true,
  };
}

function wizardPort(): VoiceWizardPort {
  const ok = async () => ({ status: 200, body: { wizard: true } });
  return { propose: ok, list: ok, get: ok, put: ok, remove: ok, rename: ok, build: ok,
    progress: ok, addAttachment: ok, removeAttachment: ok, voices: ok, probe: ok };
}

test("TTS und Klonprobe teilen über Sitzungen und Portwechsel einen Zähler mit der Serveruhr", async () => {
  let now = 1_000;
  let synthesized = 0;
  let probed = 0;
  const ctx = await start({ now: () => now });
  const secondCookie = await ctx.login();
  const speech: SpeechPort = {
    recognize: async () => ({ ok: false, reason: "empty" }),
    synthesize: async () => {
      synthesized++;
      return { ok: false, reason: "browser" };
    },
  };
  expect((await ctx.api("/api/speech/tts", "POST", '{"text":"Probe"}')).status).toBe(503);
  ctx.deps.speech = speech;
  ctx.deps.voiceClone = { ...clonePort(), probe: async () => {
    probed++;
    return { ok: true, audio: new Uint8Array([1, 2]), mime: "audio/wav" };
  } };
  for (let i = 0; i < TTS_RATE_LIMIT - 1; i++) {
    expect((await ctx.api("/api/speech/tts", "POST", '{"text":"Probe"}')).status).toBe(409);
  }
  expect((await ctx.api("/api/speech/voices/test/probe", "POST", undefined, secondCookie)).status).toBe(200);
  ctx.deps.speech = { ...speech };
  for (const path of ["/api/speech/tts", "/api/speech/voices/test/probe"]) {
    const response = await ctx.api(path, "POST", '{"text":"Probe"}');
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("600");
    expect(await response.json()).toMatchObject({ reason: "zu-viele" });
  }
  expect(synthesized).toBe(TTS_RATE_LIMIT - 1);
  expect(probed).toBe(1);
  now += TTS_RATE_WINDOW_MS;
  expect((await ctx.api("/api/speech/voices/test/probe", "POST")).status).toBe(200);
  expect(probed).toBe(2);
  ctx.deps.voiceClone = undefined;
  expect((await ctx.api("/api/speech/voices")).status).toBe(503);
});

test("Sprechen liest Port und Zeitlimit je Anfrage; ein spätes Ergebnis startet keinen Turn", async () => {
  const ctx = await start({ speechSttTimeoutMs: 30_000 });
  const path = `/api/conversations/${ctx.id}/speech`;
  expect((await ctx.api(path)).status).toBe(503);
  const heard = gate<{ ok: true; text: string }>();
  let timeoutMs = 0;
  ctx.deps.speech = {
    recognize: async (_audio, _mime, options) => {
      timeoutMs = options.timeoutMs;
      return heard.promise;
    },
    synthesize: async () => ({ ok: false, reason: "browser" }),
  };
  ctx.deps.speechSttTimeoutMs = 5;
  expect(await (await ctx.api(path)).json()).toEqual({ busy: false });
  const response = await ctx.api(path, "POST", wavSilence(0.1));
  expect(response.status).toBe(504);
  expect(timeoutMs).toBe(5);
  heard.open({ ok: true, text: "Eine verspätete Antwort" });
  expect(await (await ctx.api(path)).json()).toEqual({ busy: false });
  expect(await ctx.store.getMessages(ctx.id)).toEqual([]);
  ctx.deps.speech = { ...ctx.deps.speech, isBusy: () => true };
  expect(await (await ctx.api(path)).json()).toEqual({ busy: true });
});

test("beide Call-Proben lesen neue Ports und Zeitlimits und erhalten ihre this-Bindung", async () => {
  const ctx = await start({ callProbeTimeoutMs: 30_000, callVoiceProbeTimeoutMs: 30_000 });
  const signals: AbortSignal[] = [];
  let bound = 0;
  const port = {
    ...fakePort().port,
    probe(options?: { signal?: AbortSignal }) {
      if (this === port) bound++;
      signals.push(options!.signal!);
      return new Promise<never>(() => {});
    },
    voiceProbe(options?: { signal?: AbortSignal }) {
      if (this === port) bound++;
      signals.push(options!.signal!);
      return new Promise<never>(() => {});
    },
  };
  expect((await ctx.api("/api/voice/call/probe", "POST")).status).toBe(503);
  ctx.deps.call = port;
  ctx.deps.callProbeTimeoutMs = 5;
  ctx.deps.callVoiceProbeTimeoutMs = 5;
  for (const path of ["/api/voice/call/probe", "/api/voice/call/voice-probe"]) {
    expect((await ctx.api(path, "POST")).status).toBe(504);
  }
  expect(bound).toBe(2);
  expect(signals.map(signal => signal.aborted)).toEqual([true, true]);
});

test("Besetzt und Rate-Limit kommen vor keepOpen und Anbieter; die Proben haben getrennte Zähler", async () => {
  const events: string[] = [];
  let active = 1;
  const routes = createCallProbeRoutes({
    deps: { call: {
      probe: async () => { events.push("probe"); return { ok: false, reason: "Probe" }; },
      voiceProbe: async () => { events.push("voice"); return { ok: false, reason: "Stimme" }; },
    } },
    activeCalls: () => active,
    probeLimiter: createProbeLimiter({ limit: 1 }),
    voiceProbeLimiter: createProbeLimiter({ limit: 1 }),
  });
  const request = { method: "POST", keepOpen: () => { events.push("keepOpen"); } };
  expect((await routes.probe(request)).status).toBe(409);
  expect((await routes.voiceProbe(request)).status).toBe(409);
  expect(events).toEqual([]);
  active = 0;
  expect((await routes.probe(request)).status).toBe(200);
  expect((await routes.probe(request)).status).toBe(429);
  expect((await routes.voiceProbe(request)).status).toBe(422);
  expect((await routes.voiceProbe(request)).status).toBe(429);
  expect(events).toEqual(["keepOpen", "probe", "keepOpen", "voice"]);
});

test("Wizard und Admin bleiben vor der Session-API, aktuelle Ports und Antwortheader bleiben erreichbar", async () => {
  const ctx = await start();
  expect((await ctx.api("/api/voice-agents/wizard/entwuerfe")).status).toBe(503);
  ctx.deps.voiceAgentWizard = wizardPort();
  ctx.deps.voiceAgentAdmin = {
    list: async () => ({ status: 200, body: { admin: true } }),
    detail: async (id, version) => ({ status: 200, body: { id, version } }),
    test: async () => ({ status: 202, body: {} }),
    link: async () => ({ status: 200, body: {} }),
    remove: async () => ({ status: 200, body: {} }),
  };
  ctx.deps.voiceAgentSessions = {
    page: async () => "ok",
    info: async id => ({ status: 200, body: { session: id } }),
    start: async () => ({ status: 429, body: { reason: "zu-viele" }, headers: { "Retry-After": "42" } }),
    end: async () => ({ status: 200, body: {} }),
  };
  expect(await (await ctx.api("/api/voice-agents/wizard/entwuerfe")).json()).toEqual({ wizard: true });
  expect(await (await ctx.api("/api/voice-agents")).json()).toEqual({ admin: true });
  expect(await (await ctx.api("/api/voice-agents/wizard/rezept?version=2")).json()).toEqual({ id: "wizard", version: 2 });
  expect(await (await ctx.api("/api/voice-agents/wizard")).json()).toEqual({ session: "wizard" });
  const response = await ctx.api("/api/voice-agents/wizard/session", "POST");
  expect(response.status).toBe(429);
  expect(response.headers.get("retry-after")).toBe("42");
  for (const path of ["/api/voice-agents/%ZZ/session", "/api/voice-agents/%ZZ/rezept", "/api/voice-agents/wizard/%ZZ"]) {
    expect((await ctx.api(path, path.endsWith("/session") ? "POST" : "GET")).status).toBe(404);
  }
  expect((await ctx.api("/api/speech/voices/test/unbekannt")).status).toBe(404);
  const wrongMethod = await ctx.api("/api/speech/voices", "PUT");
  expect(wrongMethod.status).toBe(405);
  expect(wrongMethod.headers.get("allow")).toBe("GET, POST");
});

test("frühe Ablehnungen von Stimme und Wizard verwerfen den Body ohne Aufruf des Schreibports", async () => {
  let writes = 0;
  const voice = createVoiceRoutes({ deps: { voiceClone: { ...clonePort(), create: async () => {
    writes++;
    return { ok: false, reason: "leer" };
  } } }, ttsLimit: createRateLimit(1, 1_000), log: () => {} });
  const wizard = createVoiceWizardRoutes({ deps: { voiceAgentWizard: { ...wizardPort(), addAttachment: async () => {
    writes++;
    return { status: 200, body: {} };
  } } } });
  const auth: RequestAuth = { session: "test", source: "web", tunneled: false, isAuthorized: () => true };
  const raw = () => new Request("http://localhost/upload", { method: "POST", body: new Uint8Array(100_000), headers: { "content-type": "audio/wav" } });
  const noConsent = raw();
  expect((await voice.create({ req: noConsent, params: new URLSearchParams(), auth })).status).toBe(400);
  expect(noConsent.bodyUsed).toBe(true);
  const terminalVoice = raw();
  expect((await voice.create({ req: terminalVoice, params: new URLSearchParams("consent=ja"), auth: { ...auth, source: "terminal" } })).status).toBe(403);
  expect(terminalVoice.bodyUsed).toBe(true);
  const terminalWizard = raw();
  expect((await wizard.upload({ req: terminalWizard, segment: "test", auth: { ...auth, source: "terminal" } })).status).toBe(403);
  expect(terminalWizard.bodyUsed).toBe(true);
  const malformed = raw();
  expect((await wizard.upload({ req: malformed, segment: "%ZZ", auth })).status).toBe(404);
  expect(malformed.bodyUsed).toBe(true);
  expect(writes).toBe(0);
});
