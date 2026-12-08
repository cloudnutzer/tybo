import { afterEach, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { startDemoServer, type DemoServer } from "../src/web/demo";
import { REVIEW_REPLY, REVIEW_REPLY_EN } from "../src/web/review-chat";
import { REVIEW_WELCOME, REVIEW_WELCOME_EN } from "../src/web/review-data";
import { REVIEW_PASSWORD, reviewConfig, tunnelHeaders, waitForReview } from "./web-review-fixture";

const demos: DemoServer[] = [];
afterEach(async () => { for (const demo of demos.splice(0)) await demo.stop(); });

async function fixture() {
  const logs: string[] = [];
  const demo = await startDemoServer(reviewConfig(), { review: true, askTimeoutMs: 500, log: line => logs.push(line) });
  demos.push(demo);
  const request = (path: string, headers: Record<string, string>, body?: unknown, method = body === undefined ? "GET" : "POST") =>
    fetch(demo.server.url + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const login = await request("/api/login", tunnelHeaders(), { password: REVIEW_PASSWORD });
  expect(login.status).toBe(200);
  const cookie = login.headers.get("set-cookie")!.split(";")[0];
  const browser = tunnelHeaders({ cookie });
  const paired = await request("/api/devices", browser, { name: "Prüfgerät" });
  expect(paired.status).toBe(201);
  const device = await paired.json() as { id: string; token: string };
  const bearer = tunnelHeaders({ authorization: `Bearer ${device.token}` });
  delete (bearer as Record<string, string>).origin;
  const messages = async (): Promise<{ text: string; attachments?: { id: string }[] }[]> =>
    (await (await request("/api/conversations/dm/messages", bearer)).json()).messages;
  return { demo, request, browser, bearer, device, logs, cookie, messages };
}

test("Koppeln und Fragen über den Tunnel: kurze Antwort und läuft je Anfrage, danach im Verlauf", async () => {
  const f = await fixture();
  const raw = await readFile(join(f.demo.dir, "web-devices.json"), "utf8");
  expect(raw).not.toContain(f.device.token);
  expect((await f.request("/api/devices", f.bearer)).status).toBe(403);
  const quick = await f.request("/api/ask", f.bearer, { text: "Kurze Prüffrage" });
  expect(quick.status).toBe(200);
  expect(await quick.json()).toMatchObject({ status: "fertig", text: REVIEW_REPLY, speakable: REVIEW_REPLY, conversationId: "dm" });
  const slow = await f.request("/api/ask", f.bearer, { text: "[slow] Lange Prüffrage" });
  expect(await slow.json()).toEqual({ status: "läuft", conversationId: "dm" });
  const busy = await f.request("/api/ask", f.bearer, { text: "Noch eine Frage" });
  expect(busy.status).toBe(409);
  await waitForReview(async () => (await f.messages()).filter(m => m.text === REVIEW_REPLY).length >= 2);
  const history = await (await f.request("/api/conversations/dm/messages", f.bearer)).json();
  expect(history.messages.some((m: { text: string }) => m.text === "[slow] Lange Prüffrage")).toBe(true);
  expect(history.messages.filter((m: { text: string }) => m.text === REVIEW_REPLY).length).toBeGreaterThanOrEqual(2);
  expect((await (await f.request("/api/ask", f.bearer, { text: "Wieder kurz" })).json()).status).toBe("fertig");
});

test("Teilen nutzt die bestehende Inbox: Datei, nur ablegen, Idempotenz und anschließende Attrappen-Antwort", async () => {
  const f = await fixture();
  const marker = `geteilte-notiz-${crypto.randomUUID()}`;
  const form = new FormData();
  form.set("text", marker);
  form.set("url", "https://example.com/review");
  form.set("fileOnly", "true");
  form.append("files", new Blob(["Erfundener Text für die App-Prüfung."]), "beispiel.txt");
  const headers = { ...f.bearer, "idempotency-key": crypto.randomUUID() };
  const send = () => fetch(f.demo.server.url + "/api/inbox", { method: "POST", headers, body: form });
  const first = await send();
  expect(first.status).toBe(202);
  const receipt = await first.json();
  expect(await (await send()).json()).toEqual(receipt);
  await waitForReview(async () => (await f.messages()).some(m => m.text.includes(marker)));
  const history = await (await f.request("/api/conversations/dm/messages", f.bearer)).json();
  const entries = history.messages.filter((m: { text: string }) => m.text.includes(marker));
  expect(entries).toHaveLength(1);
  expect(entries[0].attachments).toHaveLength(1);
  expect(history.messages.some((m: { text: string }) => m.text === REVIEW_REPLY)).toBe(false);
  const file = await f.request(`/api/conversations/dm/attachments/${entries[0].attachments[0].id}`, f.bearer);
  expect(file.status).toBe(200);
  expect(await file.text()).toBe("Erfundener Text für die App-Prüfung.");
  const normal = new FormData();
  normal.set("text", "Bitte die Demo-Antwort zeigen");
  const accepted = await fetch(f.demo.server.url + "/api/inbox", { method: "POST", headers: { ...f.bearer, "idempotency-key": crypto.randomUUID() }, body: normal });
  expect(accepted.status).toBe(202);
  await waitForReview(async () => (await f.messages()).some(m => m.text === REVIEW_REPLY));
  const answered = await (await f.request("/api/conversations/dm/messages", f.bearer)).json();
  expect(answered.messages.some((m: { text: string }) => m.text === REVIEW_REPLY)).toBe(true);
});

test("APNs und Web Push sind aus, Demo-Mitschnitt verborgen; Widerruf beendet den Gerätezugang", async () => {
  const f = await fixture();
  const apnsToken = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex");
  const result = await f.request("/api/push/apns", f.bearer, { token: apnsToken, name: "Prüfgerät", environment: "sandbox", appVersion: "1" });
  expect(result.status).toBe(503);
  expect((await f.request("/api/demo/apns", f.browser)).status).toBe(404);
  expect((await (await f.request("/api/push", f.browser)).json()).available).toBe(false);
  expect((await f.request(`/api/devices/${f.device.id}`, f.bearer, undefined, "DELETE")).status).toBe(200);
  expect((await f.request("/api/me", f.bearer)).status).toBe(401);
  for (const value of [apnsToken, f.device.token, f.cookie, REVIEW_PASSWORD]) expect(f.logs.join("\n")).not.toContain(value);
});

test("deutscher und englischer Startbestand kennzeichnen die Attrappe, keine Motor- oder echten Betriebsangaben", async () => {
  const f = await fixture();
  const list = await (await f.request("/api/conversations", f.bearer)).json();
  expect(list.conversations.map((c: { title: string }) => c.title).sort()).toEqual(["Demo: Deutsch", "Demo: English"]);
  expect(list.engine).toBeUndefined();
  expect(list.telegram.topics.map((c: { id: string }) => c.id)).toEqual(["topic-1"]);
  const all = [...await f.messages()];
  expect(all.map(m => m.text)).toEqual([REVIEW_WELCOME, REVIEW_WELCOME_EN]);
  for (const conversation of list.conversations) {
    const history = await (await f.request(`/api/conversations/${conversation.id}/messages`, f.bearer)).json();
    expect(history.messages).toHaveLength(3);
    all.push(...history.messages);
    const english = conversation.title === "Demo: English";
    expect(history.messages[0].text).toBe(english ? REVIEW_WELCOME_EN : REVIEW_WELCOME);
    const answer = await (await f.request("/api/ask", f.bearer, { conversationId: conversation.id, text: english ? "[en] Hello" : "Hallo" })).json();
    expect(answer).toMatchObject({ status: "fertig", text: english ? REVIEW_REPLY_EN : REVIEW_REPLY });
  }
  expect(JSON.stringify(all)).not.toMatch(/REMEMBER|gpt-|claude-|Codex|VPS|Mac|supabase/i);
  const models = await (await f.request("/api/models", f.browser)).json();
  expect(models.claude.models).toEqual([]);
  expect(models.openrouter.models).toEqual([]);
  expect((await f.request("/api/status", f.browser)).status).toBe(503);
});

test("Nachrichten im eingebetteten Browser bleiben bis zum Neustart im Demo-Verlauf", async () => {
  const f = await fixture();
  const marker = `browser-${crypto.randomUUID()}`;
  const sent = await f.request("/api/conversations/dm/messages", f.browser, { text: marker });
  expect(sent.status).toBe(202);
  await waitForReview(async () => (await f.messages()).some(m => m.text === REVIEW_REPLY));
  expect((await f.messages()).filter(m => m.text === marker)).toHaveLength(1);
});
