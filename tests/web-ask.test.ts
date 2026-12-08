/** Kurzbefehle: echter ChatHub und Push-Auslöser, Uhr und Motor unter Kontrolle des Tests. */
import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { askTimeoutMs, createAskRoute, type AskTiming } from "../src/web/ask";
import { ABORTED_TEXT, EMPTY_REPLY_TEXT, SAVE_FAILED_TEXT, TURN_FAILED_TEXT, ChatHub, type RunTurnOptions, type TurnResult, type WebChat } from "../src/web/chat";
import { startDemoServer } from "../src/web/demo";
import { ConversationStore } from "../src/web/store";
import { createTelegramMessageLog } from "../src/web/telegram";
import { createPushNotifier, type NotificationDevice, type TriggerMessage } from "../src/web/push-triggers";
import { defaultPushSettings } from "../src/web/push-store";
import { toSpeakable } from "../src/web/speakable";
import type { RequestAuth } from "../src/web/route-http";
import { createWebServer, MAX_BODY_BYTES, type WebServerDeps } from "../src/web/server";
import type { WebConfig } from "../src/web/config";
import { ACCESS, FakeCerts, validJwt } from "./access-fixture";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

class Clock implements AskTiming {
  time = 100_000;
  jobs = new Set<{ at: number; callback(): void }>();
  now = () => this.time;
  schedule = (callback: () => void, ms: number) => {
    const job = { at: this.time + ms, callback };
    this.jobs.add(job);
    return () => { this.jobs.delete(job); };
  };
  advance(ms: number, fire = true) {
    this.time += ms;
    if (fire) for (const job of [...this.jobs]) if (job.at <= this.time) { this.jobs.delete(job); job.callback(); }
  }
}

async function rig() {
  const dir = await mkdtemp(join(tmpdir(), "tybo-ask-"));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  const store = new ConversationStore({ dir });
  const conversation = await store.createConversation("general");
  const clock = new Clock();
  const started = deferred<RunTurnOptions>();
  const result = deferred<TurnResult>();
  const calls: RunTurnOptions[] = [];
  const chat: WebChat = {
    runTurn: opts => { calls.push(opts); started.resolve(opts); return result.promise; },
    stop: () => { result.resolve({ text: "", aborted: true }); },
  };
  const sent: { kind: string; message: TriggerMessage }[] = [];
  const deliveries: Promise<void>[] = [];
  const devices: NotificationDevice[] = [
    { kind: "webpush", id: "browser", name: "Browser", endpoint: "https://fcm.googleapis.com/test", keys: { p256dh: "x", auth: "y" }, createdAt: new Date().toISOString(), settings: defaultPushSettings(false) },
    { kind: "apns", id: "app", name: "Test-App", token: "ab".repeat(32), environment: "sandbox", appVersion: "1", createdAt: new Date().toISOString(), settings: defaultPushSettings(false) },
  ];
  let visible = false;
  // Frischer Benachrichtiger: kein Versand in den letzten 30 Sekunden. Gespräch ausdrücklich unsichtbar.
  const notifier = createPushNotifier({ devices: () => devices, isVisible: () => visible, now: clock.now,
    title: async () => "Testgespräch", send: async (device, message) => { sent.push({ kind: device.kind, message }); return { status: "ok", code: 200 }; } });
  const onReply = (event: { conversationId: string; text: string; source: "web" | "terminal" }) => {
    deliveries.push(notifier.reply({ ...event, origin: event.source }));
  };
  const hub = new ChatHub({ store, chat, onReply });
  const telegramHub = new ChatHub({ store: createTelegramMessageLog(), chat, onReply });
  const storage = { closing: () => false, busy: (_id: string) => false, reserve: (_id: string, _agent: string) => ({ value: "reserviert", release() {} }) };
  const route = createAskRoute({ target: async id => id === conversation.id ? conversation :
    ["dm", "topic-2", "topic-3"].includes(id) ? { id, agent: "general", closed: id === "topic-3" } : null,
    hubFor: id => id === conversation.id ? hub : telegramHub, storage, timing: clock, timeoutMs: 100 });
  cleanups.push(async () => { route.close(); await Promise.all([hub.shutdown({ graceMs: 0 }), telegramHub.shutdown({ graceMs: 0 })]); });
  const auth: RequestAuth = { session: "test", source: "device", tunneled: true, isAuthorized: () => true };
  const send = (body: unknown = { text: "Frage", conversationId: conversation.id }, signal?: AbortSignal) => {
    const req = new Request("http://localhost/api/ask", { method: "POST", signal });
    return route.handle({ req, method: "POST", body: JSON.stringify(body), auth, keepOpen() {} });
  };
  const finish = async (value: TurnResult) => { result.resolve(value); await Promise.all([hub.idle(), telegramHub.idle()]); await Promise.all(deliveries); };
  return { store, conversation, clock, started: started.promise, result, calls, hub, telegramHub, route, storage, auth, send, finish, sent, notifier, setVisible: (value: boolean) => { visible = value; } };
}

async function httpRig(extra: Partial<WebServerDeps> = {}, config: Partial<WebConfig> = {}) {
  const dir = await mkdtemp(join(tmpdir(), "tybo-ask-http-"));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  const store = new ConversationStore({ dir: join(dir, "web") });
  const conversation = await store.createConversation("general");
  const calls: RunTurnOptions[] = [], logs: string[] = [];
  const server = await createWebServer({ host: "127.0.0.1", port: 0, password: "test-passwort-lang", allowedHosts: [], ...config }, {
    conversationStore: store, sessionFile: join(dir, "sessions.json"), deviceFile: join(dir, "devices.json"),
    chat: { runTurn: async opts => { calls.push(opts); return { text: "**Antwort**" }; }, stop() {} },
    log: line => logs.push(line), ...extra,
  });
  cleanups.push(() => server.stop());
  const origin = server.url;
  const login = await fetch(server.url + "/api/login", { method: "POST", headers: { origin }, body: JSON.stringify({ password: "test-passwort-lang" }) });
  const cookie = login.headers.get("set-cookie")!.split(";")[0];
  const browser = { cookie, origin };
  const request = (body: unknown = { text: "Frage", conversationId: conversation.id }, headers: Record<string, string> = browser, method = "POST") =>
    fetch(server.url + "/api/ask", { method, headers, ...(method === "GET" ? {} : { body: JSON.stringify(body) }) });
  return { server, conversation, store, browser, request, calls, logs };
}

test("Schnell: vollständiger Klartext, vorlesbare Fassung, Verlauf und keinerlei Antwort-Push", async () => {
  const f = await rig();
  const response = f.send();
  expect(await f.started).toMatchObject({ source: "web", via: "app", noTelegram: true, reservation: "reserviert" });
  const text = "## Titel\n\n**Antwort** mit [Link](https://example.com). " + "Ein ganzer Satz. ".repeat(180) + "\n[REMEMBER: unsichtbar]";
  await f.finish({ text });
  const res = await response;
  expect(res.status).toBe(200);
  const body = await res.json();
  expect(body).toMatchObject({ status: "fertig", conversationId: f.conversation.id, speakable: toSpeakable(text).speakable });
  expect(body.text.length).toBeGreaterThan(2000);
  expect(body.text).toStartWith("Titel Antwort mit Link.");
  expect(body.text).not.toMatch(/REMEMBER|\*\*|##|https/);
  expect([...body.speakable].length).toBeLessThanOrEqual(2000);
  expect(f.sent).toEqual([]);
  expect(await f.store.getMessages(f.conversation.id)).toMatchObject([{ role: "user", via: "app" }, { role: "assistant", text }]);
  expect(f.clock.jobs.size).toBe(0);
});

test("Übernahme benutzt stored.text und geschieht vor einer langen INVOKE-Nacharbeit", async () => {
  const f = await rig();
  let released = 0;
  f.storage.reserve = () => ({ value: "reserviert", release() { released++; } });
  const append = f.store.appendMessage.bind(f.store);
  f.store.appendMessage = (id, message) => append(id, message.role === "assistant" ? { ...message, text: "Gespeichert" } : message);
  const follow = deferred<void>();
  const response = f.send();
  await f.started;
  f.result.resolve({ text: "Rohantwort", followUp: async output => { await follow.promise; await output.answer("Nacharbeit"); } });
  expect(await (await response).json()).toMatchObject({ status: "fertig", text: "Gespeichert" });
  expect(f.hub.isRunning(f.conversation.id)).toBe(true);
  expect(released).toBe(0);
  expect(f.sent).toEqual([]);
  follow.resolve();
  await f.hub.idle();
  expect(released).toBe(1);
  expect(f.sent).toEqual([]);
});

test("Klartext behält Tabellen- und Codeinhalt, entfernt auch Referenzlinks und Setext-Überschriften", async () => {
  const f = await rig();
  const response = f.send();
  await f.started;
  const text = "Titel\n=====\n\n| Name | Wert |\n| --- | --- |\n| **Probe** | 3 |\n\n[Mehr][quelle]\n\n[quelle]: https://example.org\n\n~~~ts\na_b * 2 < 4\n~~~\n\n- [x] **Fertig**\n- *Zweiter* Punkt\n\n![Bild &amp; Text](https://example.org/bild)\n\n&gt; &#65; &amp; `literal_*`\n\n<script>unsichtbar</script>";
  await f.finish({ text });
  expect(await (await response).json()).toMatchObject({ status: "fertig", text: "Titel Name Wert Probe 3 Mehr a_b * 2 < 4 Fertig Zweiter Punkt Bild & Text > A & literal_*", speakable: toSpeakable(text).speakable });
  expect(f.sent).toEqual([]);
});

test("Direktchat ohne Ziel und Topic wählen den Telegram-Hub, Web-UUID den Web-Hub", async () => {
  for (const id of [undefined, "topic-2"]) {
    const f = await rig();
    const response = f.send({ text: "Frage", ...(id ? { conversationId: id } : {}) });
    expect((await f.started).conversationId).toBe(id ?? "dm");
    expect(f.telegramHub.isRunning(id ?? "dm")).toBe(true);
    expect(f.hub.isRunning(id ?? "dm")).toBe(false);
    await f.finish({ text: "Antwort" });
    expect(await (await response).json()).toMatchObject({ status: "fertig", conversationId: id ?? "dm" });
    expect(f.sent).toEqual([]);
  }
});

test("Eine werfende Übernahme im ChatHub erhält den normalen Antwort-Push", async () => {
  const f = await rig();
  await f.hub.send(f.conversation, "Frage", undefined, "web", [], { claimReply() { throw Error("nicht übernommen"); } });
  await f.started;
  await f.finish({ text: "Antwort" });
  expect(f.sent.map(s => s.kind)).toEqual(["webpush", "apns"]);
});

test("Langsam: läuft, später genau eine Antwort im Verlauf und je ein Web-Push/APNs-Versand", async () => {
  const f = await rig();
  const response = f.send();
  await f.started;
  f.clock.advance(100);
  expect(await (await response).json()).toEqual({ status: "läuft", conversationId: f.conversation.id });
  expect(await f.store.getMessages(f.conversation.id)).toHaveLength(1);
  await f.finish({ text: "Späte Antwort" });
  expect(await f.store.getMessages(f.conversation.id)).toMatchObject([{ role: "user" }, { role: "assistant", text: "Späte Antwort" }]);
  expect(f.sent.map(s => s.kind)).toEqual(["webpush", "apns"]);
  expect(f.sent.every(s => s.message.category === "reply" && s.message.conversationId === f.conversation.id)).toBe(true);
  expect(f.clock.jobs.size).toBe(0);
});

for (const [ms, fire, status] of [[99, false, "fertig"], [100, false, "läuft"], [100, true, "läuft"], [101, false, "läuft"]] as const)
  test(`Zeitgrenze ${ms} ms, Timer ${fire ? "zuerst" : "noch ausstehend"}: ${status}`, async () => {
    const f = await rig();
    const response = f.send();
    await f.started;
    f.clock.advance(ms, fire);
    await f.finish({ text: "Antwort an der Grenze" });
    expect(await (await response).json()).toHaveProperty("status", status);
    expect(f.sent).toHaveLength(status === "fertig" ? 0 : 2);
  });

test("Verbindungsabbruch während des Wartens verliert weder Turn noch Antwort-Mitteilung", async () => {
  const f = await rig();
  const controller = new AbortController();
  const response = f.send(undefined, controller.signal);
  await f.started;
  controller.abort();
  expect(await (await response).json()).toHaveProperty("status", "läuft");
  expect(f.hub.isRunning(f.conversation.id)).toBe(true);
  await f.finish({ text: "Trotz Abriss gespeichert" });
  expect((await f.store.getMessages(f.conversation.id)).at(-1)?.text).toBe("Trotz Abriss gespeichert");
  expect(f.sent).toHaveLength(2);
});

for (const error of ["Fehler", "Abbruch", "leer", "Ausnahme", "Speicher"])
  test(`${error} vor der Frist: fehler sofort, kein Antwort-Push`, async () => {
    const f = await rig();
    const response = f.send();
    await f.started;
    let expected = TURN_FAILED_TEXT;
    if (error === "Ausnahme") f.result.reject(Error("darf nicht als Text erscheinen"));
    else if (error === "Speicher") {
      f.store.appendMessage = async () => { throw Error("Ablage defekt"); };
      expected = SAVE_FAILED_TEXT;
      f.result.resolve({ text: "Antwort" });
    } else {
      expected = error === "Abbruch" ? ABORTED_TEXT : error === "leer" ? EMPTY_REPLY_TEXT : TURN_FAILED_TEXT;
      f.result.resolve({ text: "", aborted: error === "Abbruch", failed: error === "Fehler" });
    }
    expect(await (await response).json()).toEqual({ status: "fehler", text: expected, conversationId: f.conversation.id });
    await f.hub.idle();
    expect(f.sent).toEqual([]);
    expect(f.clock.jobs.size).toBe(0);
  });

test("Fehler nach läuft bleibt ein Fehler im Web-Verlauf ohne Antwort-Mitteilung", async () => {
  const f = await rig();
  const response = f.send();
  await f.started;
  f.clock.advance(100);
  expect(await (await response).json()).toHaveProperty("status", "läuft");
  await f.finish({ text: "Nicht gelungen", failed: true });
  expect((await f.store.getMessages(f.conversation.id)).at(-1)).toMatchObject({ role: "error", text: "Nicht gelungen" });
  expect(f.sent).toEqual([]);
});

test("Beenden während des Wartens liefert 503 und lässt eine bereits verbindliche Antwort normal melden", async () => {
  const f = await rig();
  const response = f.send();
  await f.started;
  f.route.close();
  expect((await response).status).toBe(503);
  await f.finish({ text: "Verbindlich gespeichert" });
  expect(f.sent).toHaveLength(2);
});

test("Neustart-Eingang während des Wartens verhindert die Übernahme auch vor dem Timer", async () => {
  const f = await rig();
  const response = f.send();
  await f.started;
  f.storage.closing = () => true;
  await f.finish({ text: "Antwort beim Beenden" });
  expect((await response).status).toBe(503);
  expect(f.sent).toHaveLength(2);
});

test("Sichtbares Gespräch und 30-Sekunden-Sperre gelten auch für langsame App-Antworten", async () => {
  for (const reason of ["sichtbar", "Sperre"]) {
    const f = await rig();
    if (reason === "sichtbar") f.setVisible(true);
    else {
      await f.notifier.reply({ conversationId: f.conversation.id, text: "Vorher", origin: "web" });
      f.sent.length = 0;
    }
    const response = f.send();
    await f.started;
    f.clock.advance(100);
    expect(await (await response).json()).toHaveProperty("status", "läuft");
    await f.finish({ text: "Antwort" });
    expect(f.sent).toEqual([]);
  }
});

test("Wartezeit: 20 Sekunden als Standard, gültig einstellbar, höchstens 60 Sekunden", () => {
  for (const value of [undefined, "", "falsch", NaN, Infinity, -1, 0]) expect(askTimeoutMs(value)).toBe(20_000);
  expect(askTimeoutMs("50")).toBe(50);
  expect(askTimeoutMs(100.8)).toBe(100);
  expect(askTimeoutMs(120_000)).toBe(60_000);
});

test("Zwei gleichzeitige Anfragen starten nur einen Turn, die zweite bekommt 409 besetzt", async () => {
  const f = await rig();
  const first = f.send();
  const second = f.send();
  await f.started;
  const refused = await second;
  expect(refused.status).toBe(409);
  expect(await refused.json()).toEqual({ status: "besetzt" });
  expect(f.calls).toHaveLength(1);
  expect(await f.store.getMessages(f.conversation.id)).toHaveLength(1);
  await f.finish({ text: "Nur eine Antwort" });
  expect(await (await first).json()).toHaveProperty("status", "fertig");
});

test("Inbox ohne laufenden Hub-Turn und externe Telegram-Belegung ergeben besetzt", async () => {
  for (const reason of ["Inbox", "Telegram"]) {
    const f = await rig();
    const hold = deferred<void>();
    if (reason === "Inbox") f.hub.enqueueInbox(f.conversation.id, () => hold.promise, async () => {});
    else f.storage.busy = () => true;
    expect(f.hub.isRunning(f.conversation.id)).toBe(false);
    const response = await f.send();
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ status: "besetzt" });
    expect(f.calls).toEqual([]);
    expect(await f.store.getMessages(f.conversation.id)).toEqual([]);
    hold.resolve();
  }
});

test("Wartende Rückfrage ergibt 409: ja beantwortet weder die Frage noch startet es einen Turn", async () => {
  const f = await rig();
  await f.hub.send(f.conversation, "Vorher");
  const turn = await f.started;
  await turn.ask!("Erlauben?", "Frage1");
  expect(f.hub.isAwaiting(f.conversation.id)).toBe(true);
  const response = await f.send({ text: "ja", conversationId: f.conversation.id });
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({ status: "besetzt" });
  expect(f.hub.isAwaiting(f.conversation.id)).toBe(true);
  expect(f.calls).toHaveLength(1);
  await f.finish({ text: "Abgebrochen", aborted: true });
  expect((await f.store.getMessages(f.conversation.id)).some(m => m.text === "ja")).toBe(false);
});

test("Neue Rückfrage während ask: läuft nach Frist, Antwort später über den normalen Push-Weg", async () => {
  const f = await rig();
  const response = f.send();
  const turn = await f.started;
  await turn.ask!("Erlauben?", "Frage2");
  f.clock.advance(100);
  expect(await (await response).json()).toHaveProperty("status", "läuft");
  expect(f.sent).toEqual([]);
  turn.endAsk!("Frage2");
  await f.finish({ text: "Antwort nach Entscheidung" });
  expect(f.sent).toHaveLength(2);
});

test("Unbekanntes Ziel 404, geschlossenes Topic 409 closed, Beenden 503", async () => {
  const f = await rig();
  for (const id of ["", "unbekannt", "../dm", crypto.randomUUID()])
    expect((await f.send({ text: "Frage", conversationId: id })).status).toBe(404);
  const closed = await f.send({ text: "Frage", conversationId: "topic-3" });
  expect(closed.status).toBe(409);
  const body = await closed.json();
  expect(body.closed).toBe(true);
  expect(body.status).toBeUndefined();
  f.storage.closing = () => true;
  expect((await f.send()).status).toBe(503);
  expect(f.calls).toEqual([]);
});

test("Leerer, fehlender, typfalscher oder zu langer Text wird vor jeder Speicherung abgelehnt", async () => {
  const f = await rig();
  for (const text of [undefined, null, false, 1, {}, [], "", " \n\t ", "😀".repeat(200_001)]) {
    const response = await f.send({ text, conversationId: f.conversation.id });
    expect(response.status).toBe(400);
    expect(await response.json()).toHaveProperty("error");
  }
  expect(f.calls).toEqual([]);
  expect(await f.store.getMessages(f.conversation.id)).toEqual([]);
});

test("Nur text und conversationId: keine Freigaben, Anhänge, Zeitlimits oder Kanalwerte aus dem Body", async () => {
  const f = await rig();
  for (const body of [null, [], {}, { text: "ja", approvalId: "Frage1" }, { text: "x", conversationId: 1 },
    { text: "x", attachments: [] }, { text: "x", timeoutMs: 10 }, { text: "x", source: "terminal" }, { text: "x", noTelegram: false }])
    expect((await f.send(body)).status).toBe(400);
  const req = new Request("http://localhost/api/ask");
  expect((await f.route.handle({ req, method: "POST", body: "{", auth: f.auth, keepOpen() {} })).status).toBe(400);
  expect(f.calls).toEqual([]);
});

test("HTTP: 64-KiB-Body-Grenze bleibt bestehen, auch ohne Content-Length", async () => {
  const f = await httpRig();
  expect((await f.request({ text: "", conversationId: f.conversation.id })).status).toBe(400);
  const tooLarge = { text: "x".repeat(MAX_BODY_BYTES), conversationId: f.conversation.id };
  expect((await f.request(tooLarge)).status).toBe(413);
  const bytes = new TextEncoder().encode(JSON.stringify(tooLarge));
  const stream = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(bytes); controller.close(); } });
  expect((await fetch(f.server.url + "/api/ask", { method: "POST", headers: f.browser, body: stream })).status).toBe(413);
  expect(f.calls).toEqual([]);
  expect((await f.request({ text: "x".repeat(64_000), conversationId: f.conversation.id })).status).toBe(200);
  expect(f.calls[0].text).toHaveLength(64_000);
});

test("HTTP: nur POST, ohne Demo-Seed kein dm, kein neuer Direktchat", async () => {
  const f = await httpRig();
  const method = await f.request(undefined, f.browser, "GET");
  expect(method.status).toBe(405);
  expect(method.headers.get("allow")).toBe("POST");
  expect((await f.request({ text: "Frage" })).status).toBe(404);
  expect(await f.store.listConversations()).toHaveLength(1);
  expect(f.calls).toEqual([]);
});

test("Schon vor dem Start abgebrochene Anfrage startet nichts", async () => {
  const f = await rig();
  expect((await f.send(undefined, AbortSignal.abort())).status).toBe(499);
  expect(f.calls).toEqual([]);
});

test("HTTP-Anmeldung: ohne Anmeldung 401, Cookie mit fremdem/fehlendem Origin 403", async () => {
  const f = await httpRig();
  const anonymous: Record<string, string>[] = [{}, { origin: f.server.url }];
  for (const headers of anonymous) expect((await f.request(undefined, headers)).status).toBe(401);
  for (const headers of [{ cookie: f.browser.cookie }, { ...f.browser, origin: "https://fremd.example" }])
    expect((await f.request(undefined, headers)).status).toBe(403);
  expect(f.calls).toEqual([]);
  expect(await (await f.request()).json()).toMatchObject({ status: "fertig", text: "Antwort" });
});

test("HTTP-Gerätetoken: ohne Origin erlaubt, via app im Verlauf, Widerruf ohne Cookie-Rückfall", async () => {
  const f = await httpRig();
  const deviceResponse = await fetch(f.server.url + "/api/devices", { method: "POST", headers: f.browser, body: JSON.stringify({ name: "Test-App" }) });
  expect(deviceResponse.status).toBe(201);
  const device = await deviceResponse.json();
  const headers = { authorization: `Bearer ${device.token}` };
  for (const origin of [undefined, "https://fremd.example"]) {
    const response = await f.request(undefined, { ...headers, ...(origin ? { origin } : {}) });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ status: "fertig", text: "Antwort" });
  }
  expect(f.calls.every(c => c.source === "web" && c.via === "app")).toBe(true);
  expect((await f.store.getMessages(f.conversation.id)).filter(m => m.role === "user").every(m => m.via === "app")).toBe(true);
  expect((await fetch(f.server.url + `/api/devices/${device.id}`, { method: "DELETE", headers })).status).toBe(200);
  expect((await f.request(undefined, { ...f.browser, ...headers })).status).toBe(401);
  expect((await f.request(undefined, { ...f.browser, authorization: "Bearer tybo_dev_" + "x".repeat(43) })).status).toBe(401);
  expect(f.calls).toHaveLength(2);
  expect(f.logs.join("\n")).not.toMatch(/Frage|\*\*Antwort\*\*/);
  expect(f.logs.join("\n")).not.toContain(device.token);
});

test("Widerruf während des Wartens: 401 ohne Antwortinhalt, normaler Push bleibt erhalten", async () => {
  const f = await rig();
  const response = f.send();
  await f.started;
  f.auth.isAuthorized = () => false;
  await f.finish({ text: "Geschützte Antwort" });
  const refused = await response;
  expect(refused.status).toBe(401);
  expect(await refused.json()).toEqual({ error: "Nicht angemeldet" });
  expect(f.sent).toHaveLength(2);
});

test("HTTP-Geräte-Bearer umgeht weder Host-Prüfung noch Cloudflare Access", async () => {
  const f = await httpRig({ accessCerts: new FakeCerts().fetch }, { publicOrigin: "https://app.example.org", access: ACCESS });
  const device = await (await fetch(f.server.url + "/api/devices", { method: "POST", headers: f.browser, body: JSON.stringify({ name: "Test-App" }) })).json();
  const headers = { authorization: `Bearer ${device.token}` };
  expect((await f.request(undefined, { ...headers, host: "fremd.example" })).status).toBe(421);
  const tunnel = { ...headers, host: "app.example.org", "cf-connecting-ip": "203.0.113.7" };
  expect((await f.request(undefined, tunnel)).status).toBe(403);
  expect(f.calls).toEqual([]);
  expect((await f.request(undefined, { ...tunnel, "cf-access-jwt-assertion": validJwt() })).status).toBe(200);
});

for (const [delay, timeout, status] of [[0, 1000, "fertig"], [80, 10, "läuft"]] as const)
  test(`Demo über HTTP: Antwortdauer ${delay} ms ergibt ${status}, bleibt im Direktchat`, async () => {
    const demo = await startDemoServer({ host: "127.0.0.1", port: 0, password: "test-passwort-lang", allowedHosts: [] },
      { chatDelayMs: delay, askTimeoutMs: timeout, log() {} });
    cleanups.push(() => demo.stop());
    const response = await fetch(demo.server.url + "/api/ask", { method: "POST", headers: { origin: demo.server.url }, body: JSON.stringify({ text: "Kurzbefehlsfrage" }) });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ status, conversationId: "dm" });
    const deadline = Date.now() + 2000;
    let messages;
    do {
      messages = (await (await fetch(demo.server.url + "/api/conversations/dm/messages")).json()).messages;
      if (messages.some((m: { text: string }) => m.text.includes("Antwort der Attrappe"))) break;
      await Bun.sleep(5);
    } while (Date.now() < deadline);
    expect(messages).toEqual(expect.arrayContaining([expect.objectContaining({ role: "user", text: "Kurzbefehlsfrage", via: "app" }), expect.objectContaining({ role: "assistant", text: expect.stringContaining("Antwort der Attrappe") })]));
  });
