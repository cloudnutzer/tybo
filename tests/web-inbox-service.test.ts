/** Echte Server-Verdrahtung mit kontrollierbaren Turns, Dateien und Wiederanlauf. */
import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createWebServer, type WebServer, type WebServerDeps } from "../src/web/server";
import { createTelegramSource } from "../src/web/bot-telegram";
import { createDemoTopics } from "../src/web/demo";
import type { TelegramSource } from "../src/web/telegram";
import { ConversationStore } from "../src/web/store";
import { UploadStore } from "../src/web/uploads";
import { createBotInbox } from "../src/web/bot-inbox";
import { InboxStore } from "../src/web/inbox-store";
import { closeIntake } from "../src/lib/execution-context";
import type { RunTurnOptions, WebChat } from "../src/web/chat";
import { PNG } from "./media-fixture";
const servers: WebServer[] = [];
const dirs: string[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) await s.stop({ graceMs: 50 });
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});
const password = "inbox-test-passwort";
export async function waitFor(check: () => boolean | Promise<boolean>) {
  for (let n = 0; n < 400; n++) {
    if (await check()) return;
    await Bun.sleep(5);
  }
  throw Error("Erwarteter Zustand fehlt");
}
async function fixture(oldDir?: string, chat?: WebChat, ports: Partial<WebServerDeps> = {}) {
  const dir = oldDir ?? (await mkdtemp(join(tmpdir(), "tybo-inbox-service-")));
  if (!oldDir) dirs.push(dir);
  const store = new ConversationStore({ dir: join(dir, "web") });
  await store.load();
  const existing = await store.listConversations();
  const conv = existing[0] ?? (await store.createConversation("general"));
  const uploads = new UploadStore({ dir: join(dir, "uploads"), log: () => {} });
  const turns: RunTurnOptions[] = [];
  const releases = new Map<string, () => void>();
  const fake: WebChat = chat ?? {
    async runTurn(o) {
      turns.push(o);
      await o.accepted?.update(o.text, {});
      await new Promise<void>((resolve) => releases.set(o.conversationId, resolve));
      return { text: `Antwort: ${o.text}` };
    },
    stop(id) {
      releases.get(id)?.();
    },
  };
  const telegram = createTelegramSource({
    userId: "web",
    groupId: () => "-1009",
    topicNames: async () => ({ "42": "Thema", "43": "Zu" }),
    topicMapping: () => ({}),
    topicState: async () => new Map([[43, { closed: true }]]),
    history: async () => [],
    activity: async () => [],
    log: () => {},
  });
  const storage = createBotInbox({
    userId: "web",
    groupId: () => "-1009",
    agentForTopic: () => "general",
    sendPlain: async () => {},
    sendFile: async () => {},
    uploads,
    client: () => null,
  });
  const getMessages = store.getMessages;
  const deps: WebServerDeps = {
    conversationStore: store,
    sessionFile: join(dir, "sessions.json"),
    inboxFile: join(dir, "web-inbox.sqlite"),
    inboxStorage: storage,
    chat: fake,
    telegramChat: fake,
    telegram,
    uploads,
    log: () => {},
    ...ports,
  };
  const server = await createWebServer({ host: "127.0.0.1", port: 0, password, allowedHosts: [] }, deps);
  servers.push(server);
  const origin = server.url;
  const login = await fetch(origin + "/api/login", {
    method: "POST",
    headers: { origin },
    body: JSON.stringify({ password }),
  });
  const cookie = login.headers.get("set-cookie")!.split(";")[0];
  const api = (path: string, init: RequestInit = {}) =>
    fetch(origin + path, { ...init, headers: { origin, cookie, ...init.headers } });
  const send = (text: string, id = "dm", fileOnly = false, files = 0, key = crypto.randomUUID() as string) => {
    const body = new FormData();
    body.set("text", text);
    body.set("conversationId", id);
    if (fileOnly) body.set("fileOnly", "true");
    for (let i = 0; i < files; i++) body.append("files", new Blob([new Uint8Array(PNG)]), `bild-${i}.png`);
    return api("/api/inbox", { method: "POST", body, headers: { "idempotency-key": key } });
  };
  const history = async (id = "dm") =>
    (await (await api(`/api/conversations/${id}/messages`)).json()).messages as {
      id: string;
      role: string;
      text: string;
      kind?: string;
      attachments?: { url: string }[];
    }[];
  return { dir, server, origin, cookie, api, send, history, store, uploads, turns, releases, conv, storage, deps, telegram, getMessages };
}

test("Inbox-Verlauf liest ausgetauschte Telegram-Ports je Anfrage, ohne übergebene Ports zu überschreiben", async () => {
  const f = await fixture();
  expect(f.deps.telegram).toBe(f.telegram);
  expect(f.store.getMessages).toBe(f.getMessages);
  expect(f.deps.inbox).toBeUndefined();
  expect(f.deps.removeInboxConversation).toBeUndefined();
  expect(f.deps.suspendInboxConversation).toBeUndefined();
  expect(f.deps.reopenInboxConversation).toBeUndefined();
  expect((await f.send("Lokale Inbox", "dm", true)).status).toBe(202);
  await waitFor(async () => (await f.history()).some(m => m.text === "Lokale Inbox"));
  const replacement: TelegramSource = {
    ...f.telegram,
    async getConversation(id, options) {
      expect(this).toBe(replacement);
      return f.telegram.getConversation(id, options);
    },
    async history() {
      expect(this).toBe(replacement);
      return { messages: [{ id: "neuer-port", role: "user", text: "Neuer Port", createdAt: "2026-01-01T12:00:00.000Z" }], hasMore: false };
    },
  };
  f.deps.telegram = replacement;
  expect((await f.history()).map(m => m.text)).toEqual(["Neuer Port", "Lokale Inbox"]);
  f.deps.telegram = undefined;
  expect((await f.api("/api/conversations/dm/messages")).status).toBe(404);
  f.deps.telegram = f.telegram;
  expect((await f.history()).map(m => m.text)).toEqual(["Lokale Inbox"]);
});

test("Leere Demo: Inbox legt keinen Direktchat an, General bleibt ein gültiges Ziel", async () => {
  const f = await fixture(undefined, undefined, { telegram: createDemoTopics({ seed: false }).telegram });
  const body = new FormData();
  body.set("text", "Ohne Ziel");
  expect((await f.api("/api/inbox", { method: "POST", body, headers: { "idempotency-key": crypto.randomUUID() } })).status).toBe(404);
  expect((await f.send("Direktchat", "dm", true)).status).toBe(404);
  expect((await f.send("General", "topic-1", true)).status).toBe(202);
  await waitFor(async () => (await f.history("topic-1")).some(m => m.text === "General"));
  expect(f.turns).toHaveLength(0);
});

test("202 vor Modellantwort, normale Inbox sofort sichtbar; drei Wartende FIFO mit denselben Anhängen und IDs", async () => {
  const f = await fixture();
  const controller = new AbortController();
  const events = await f.api("/api/conversations/dm/events", { signal: controller.signal });
  const reader = events.body!.getReader();
  let live = "";
  const reading = (async () => {
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        live += new TextDecoder().decode(chunk.value);
      }
    } catch {}
  })();
  const first = await f.send("eins");
  expect(first.status).toBe(202);
  const a = await first.json();
  expect(a.queued).toBe(false);
  await waitFor(() => f.turns.length === 1);
  const accepted: { messageId: string; queued: boolean }[] = [];
  for (const text of ["zwei", "drei", "vier"]) {
    const r = await f.send(text, "dm", false, 1);
    expect(r.status).toBe(202);
    accepted.push(await r.json());
  }
  expect(accepted.map((x) => x.queued)).toEqual([true, true, true]);
  expect((await f.history()).filter((m) => m.role === "user")).toHaveLength(4);
  await waitFor(() => accepted.every(message => live.includes(message.messageId)));
  expect(f.turns).toHaveLength(1);
  for (let n = 1; n <= 3; n++) {
    f.releases.get("dm")!();
    await waitFor(() => f.turns.length === n + 1);
    expect(f.turns[n].messageId).toBe(accepted[n - 1].messageId);
    expect(f.turns[n].attachments).toHaveLength(1);
    expect(f.turns[n].noTelegram).toBeUndefined();
  }
  f.releases.get("dm")!();
  await Bun.sleep(25);
  expect(f.turns.map((o) => o.text)).toEqual(["eins", "zwei", "drei", "vier"]);
  expect((await f.history()).filter((m) => m.role === "user")).toHaveLength(4);
  for (const message of [a, ...accepted]) expect(live.split(`"id":"${message.messageId}"`)).toHaveLength(2);
  controller.abort();
  await reading;
});

test("fileOnly im belegten Web-Gespräch erst unter der vorausgehenden Antwort, live und nach Laden", async () => {
  const f = await fixture();
  const id = f.conv.id;
  const controller = new AbortController();
  const events = await f.api(`/api/conversations/${id}/events`, { signal: controller.signal });
  const reader = events.body!.getReader();
  let live = "";
  const reading = (async () => {
    try {
      for (;;) {
        const r = await reader.read();
        if (r.done) break;
        live += new TextDecoder().decode(r.value);
      }
    } catch {}
  })();
  await f.send("Auftrag", id);
  await waitFor(() => f.turns.length === 1);
  const r = await f.send("Ablage", id, true, 1);
  const accepted = await r.json();
  expect(accepted.queued).toBe(true);
  expect((await f.history(id)).some((m) => m.id === accepted.messageId)).toBe(false);
  expect(live).not.toContain(accepted.messageId);
  f.releases.get(id)!();
  await waitFor(async () => (await f.history(id)).some((m) => m.id === accepted.messageId));
  const messages = await f.history(id);
  expect(messages.map((m) => m.text)).toEqual(["Auftrag", "Antwort: Auftrag", "Ablage"]);
  await waitFor(() => live.includes(accepted.messageId));
  expect(live.indexOf("Antwort: Auftrag")).toBeLessThan(live.indexOf("Ablage"));
  expect(f.turns).toHaveLength(1);
  controller.abort();
  await reading;
});

test("fileOnly in dm, Topic und UUID überlebt Neustart mit Download, kein Turn", async () => {
  const f = await fixture();
  const ids = ["dm", "topic-42", f.conv.id];
  const messages: { messageId: string }[] = [];
  for (const id of ids) {
    const r = await f.send("Nur ablegen", id, true, 1);
    expect(r.status).toBe(202);
    messages.push(await r.json());
  }
  await Bun.sleep(40);
  expect(f.turns).toHaveLength(0);
  await f.server.stop();
  servers.splice(servers.indexOf(f.server), 1);
  const next = await fixture(f.dir);
  for (let i = 0; i < ids.length; i++) {
    const rows = await next.history(ids[i]);
    const row = rows.find((m) => m.id === messages[i].messageId)!;
    expect(row).toBeDefined();
    expect((await next.api(row.attachments![0].url)).status).toBe(200);
  }
  expect(next.turns).toHaveLength(0);
  await next.send("Später", "dm");
  await waitFor(() => next.turns.length === 1);
  expect(next.turns[0].attachments).toBeUndefined();
  next.releases.get("dm")!();
});

test("Neustart: wartende und gestartete Turns einmalig unterbrochen, ausstehendes fileOnly einmal veröffentlicht", async () => {
  const f = await fixture();
  await f.send("Läuft");
  await waitFor(() => f.turns.length === 1);
  await f.send("Wartet", "dm", false, 1);
  const only = await (await f.send("Späte Ablage", "dm", true, 1)).json();
  await f.server.stop();
  servers.splice(servers.indexOf(f.server), 1);
  const next = await fixture(f.dir);
  await waitFor(async () => (await next.history()).some((m) => m.id === only.messageId));
  expect(next.turns).toHaveLength(0);
  const rows = await next.history();
  expect(rows.filter((m) => m.kind === "notice" && m.text.includes("unterbrochen"))).toHaveLength(2);
  expect(rows.filter((m) => m.id === only.messageId)).toHaveLength(1);
  await next.server.stop();
  servers.splice(servers.indexOf(next.server), 1);
  const again = await fixture(f.dir);
  expect((await again.history()).filter((m) => m.kind === "notice" && m.text.includes("unterbrochen"))).toHaveLength(2);
});

test("Offene Rückfrage hält Inbox auf; geteiltes ja ist keine Entscheidung", async () => {
  let answer = 0,
    release!: () => void;
  const seen: string[] = [];
  const chat: WebChat = {
    async runTurn(o) {
      seen.push(o.text);
      if (o.text === "Frage") {
        await o.ask!("Erlauben?", "abc");
        await new Promise<void>((r) => (release = r));
      }
      return { text: "Fertig" };
    },
    stop() {
      release?.();
    },
    answer() {
      answer++;
      return true;
    },
  };
  const f = await fixture(undefined, chat);
  await f.send("Frage", f.conv.id);
  await waitFor(() => seen.length === 1);
  const res = await f.send("ja", f.conv.id);
  expect((await res.json()).queued).toBe(true);
  expect(answer).toBe(0);
  expect(seen).toEqual(["Frage"]);
  release();
  await waitFor(() => seen.length === 2);
  expect(seen).toEqual(["Frage", "ja"]);
});

test("Neustart-Eingang 503 wird nicht gemerkt; Gerät ohne Origin, Widerruf und Herkunft bleiben zentral", async () => {
  const f = await fixture();
  const key = crypto.randomUUID();
  const reopen = closeIntake();
  try {
    expect((await f.send("x", "dm", true, 0, key)).status).toBe(503);
  } finally {
    reopen();
  }
  expect((await f.send("x", "dm", true, 0, key)).status).toBe(202);
  const created = await f.api("/api/devices", { method: "POST", body: JSON.stringify({ name: "Test-App" }) });
  expect(created.status).toBe(201);
  const device = await created.json();
  const body = new FormData();
  body.set("text", "App");
  body.set("fileOnly", "true");
  const deviceKey = crypto.randomUUID();
  const native = () =>
    fetch(f.origin + "/api/inbox", {
      method: "POST",
      body,
      headers: { authorization: `Bearer ${device.token}`, "idempotency-key": deviceKey },
    });
  expect((await native()).status).toBe(202);
  expect((await f.api(`/api/devices/${device.id}`, { method: "DELETE" })).status).toBe(200);
  expect((await native()).status).toBe(401);
  expect(
    (
      await fetch(f.origin + "/api/inbox", {
        method: "POST",
        body,
        headers: { origin: f.origin, "idempotency-key": crypto.randomUUID() },
      })
    ).status,
  ).toBe(401);
  expect(
    (
      await fetch(f.origin + "/api/inbox", {
        method: "POST",
        body,
        headers: { cookie: f.cookie, "idempotency-key": crypto.randomUUID() },
      })
    ).status,
  ).toBe(403);
});

test("Fehlendes Ziel, geschlossenes Topic und volles Gespräch hinterlassen keine Teilnachricht", async () => {
  const f = await fixture();
  expect((await f.send("x", "topic-43", true)).status).toBe(409);
  expect((await f.send("x", "topic-99")).status).toBe(404);
  await f.send("Blockiert");
  await waitFor(() => f.turns.length === 1);
  for (let n = 0; n < 19; n++) expect((await f.send(`Wartet ${n}`)).status).toBe(202);
  expect((await f.send("Übervoll", "dm", false, 1)).status).toBe(503);
  expect((await f.history()).filter((m) => m.role === "user")).toHaveLength(20);
});

test("Löschen eines Web-Gesprächs entfernt Inbox und verhindert Wiederherstellung", async () => {
  const f = await fixture();
  await f.send("Ablage", f.conv.id, true);
  await Bun.sleep(20);
  const res = await f.api(`/api/conversations/${f.conv.id}`, { method: "DELETE" });
  expect(res.status).toBe(200);
  await f.server.stop();
  servers.splice(servers.indexOf(f.server), 1);
  const db = new InboxStore(join(f.dir, "web-inbox.sqlite"));
  expect(db.entries(f.conv.id)).toEqual([]);
  db.close();
  const next = await fixture(f.dir);
  expect((await next.api(`/api/conversations/${f.conv.id}`)).status).toBe(404);
});

test("Gleichzeitige Web-Annahme bleibt FIFO trotz langsamer Dateiprojektion", async () => {
  const f = await fixture();
  let releaseProjection!: () => void;
  const gate = new Promise<void>((resolve) => {
    releaseProjection = resolve;
  });
  const append = f.store.appendMessage.bind(f.store);
  let writing = false;
  f.store.appendMessage = async (id, message) => {
    if (message.role === "user" && message.text === "eins") {
      writing = true;
      await gate;
    }
    return append(id, message);
  };
  const first = f.send("eins", f.conv.id);
  await waitFor(() => writing);
  const second = await f.send("zwei", f.conv.id);
  expect(second.status).toBe(202);
  expect((await second.json()).queued).toBe(true);
  const filed = await f.send("drei abgelegt", f.conv.id, true);
  expect((await filed.json()).queued).toBe(true);
  await waitFor(() => f.turns.length > 0);
  expect(f.turns.map((t) => t.text)).toEqual(["eins"]);
  releaseProjection();
  expect((await first).status).toBe(202);
  f.releases.get(f.conv.id)!();
  await waitFor(() => f.turns.length === 2);
  expect(f.turns.map((t) => t.text)).toEqual(["eins", "zwei"]);
  expect((await f.history(f.conv.id)).some((m) => m.text === "drei abgelegt")).toBe(false);
  f.releases.get(f.conv.id)!();
  await waitFor(async () => (await f.history(f.conv.id)).some((m) => m.text === "drei abgelegt"));
  expect((await f.history(f.conv.id)).at(-1)?.text).toBe("drei abgelegt");
});

test("Reguläre Nachricht darf vor einer noch nicht reservierten Inbox-Ausführung übernehmen", async () => {
  const f = await fixture();
  const reserve = f.storage.reserve;
  let allow = false;
  f.storage.reserve = (id, agent) => (allow ? reserve(id, agent) : null);
  await f.send("Inbox");
  await Bun.sleep(25);
  expect(f.turns).toHaveLength(0);
  const res = await f.api("/api/conversations/dm/messages", {
    method: "POST",
    body: JSON.stringify({ text: "Browser" }),
  });
  expect(res.status).toBe(202);
  await waitFor(() => f.turns.length === 1);
  expect(f.turns[0].text).toBe("Browser");
  allow = true;
  f.releases.get("dm")!();
  await waitFor(() => f.turns.length === 2);
  expect(f.turns[1].text).toBe("Inbox");
  f.releases.get("dm")!();
});

test("fileOnly-Spiegelfehler ist dauerhaft, HTTP-Wiederholung spiegelt nicht erneut", async () => {
  const f = await fixture();
  let mirrored = 0;
  f.storage.mirror = async () => {
    mirrored++;
    throw Error("Zustellung unklar");
  };
  const key = crypto.randomUUID();
  const a = await f.send("Ablage", "dm", true, 1, key);
  expect(a.status).toBe(202);
  await waitFor(async () => (await f.history()).some((m) => m.kind === "notice"));
  const b = await f.send("anderer Inhalt", "dm", true, 0, key);
  expect(await b.json()).toEqual(await a.json());
  expect(mirrored).toBe(1);
  await f.server.stop();
  servers.splice(servers.indexOf(f.server), 1);
  const next = await fixture(f.dir);
  expect((await next.history()).filter((m) => m.kind === "notice" && m.text.includes("Telegram"))).toHaveLength(1);
  expect(next.turns).toHaveLength(0);
});

test("HTTP-Wiederholung nach Server-Neustart verwendet ursprüngliche Cookie-Sitzung und Antwort", async () => {
  const f = await fixture();
  const key = crypto.randomUUID();
  const original = await (await f.send("Ablage", "dm", true, 1, key)).json();
  await f.server.stop();
  servers.splice(servers.indexOf(f.server), 1);
  const next = await fixture(f.dir);
  const response = await fetch(next.origin + "/api/inbox", {
    method: "POST",
    body: "kein Multipart",
    headers: {
      origin: next.origin,
      cookie: f.cookie,
      "idempotency-key": key,
    },
  });
  expect(response.status).toBe(202);
  expect(await response.json()).toEqual(original);
  expect((await next.history()).filter((m) => m.role === "user")).toHaveLength(1);
  expect(next.turns).toHaveLength(0);
});

test("Löschen wartet laufenden Nachtrag ab und sperrt zwischenzeitliche Inbox-Annahmen", async () => {
  const f = await fixture();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let transferring = false;
  f.storage.transfer = async () => {
    transferring = true;
    await gate;
    return true;
  };
  expect((await f.send("Ablage", f.conv.id, true)).status).toBe(202);
  await waitFor(() => transferring);
  let deleted = false;
  const removal = f.api(`/api/conversations/${f.conv.id}`, { method: "DELETE" }).then((res) => {
    deleted = true;
    return res;
  });
  await Bun.sleep(25);
  expect(deleted).toBe(false);
  expect((await f.send("Zu spät", f.conv.id, true)).status).toBe(503);
  release();
  expect((await removal).status).toBe(200);
  expect((await f.api(`/api/conversations/${f.conv.id}`)).status).toBe(404);
});

test("Absturzmarke einer unklaren Telegram-Zustellung wird nach Wiederanlauf nur gemeldet", async () => {
  const f = await fixture();
  await f.server.stop();
  servers.splice(servers.indexOf(f.server), 1);
  const db = new InboxStore(join(f.dir, "web-inbox.sqlite"));
  const r = db.reserve("s", crypto.randomUUID());
  if (r.kind !== "new") throw Error();
  const entry = db.accept(
    {
      requestId: r.id,
      conversation: { id: "dm", agent: "general" },
      text: "Ablage",
      source: "web",
      fileOnly: true,
      attachments: [],
    },
    true,
  )!.entry;
  entry.mirror = "sending";
  db.update(entry);
  db.close();
  const next = await fixture(f.dir);
  await waitFor(async () => (await next.history()).some((m) => m.id === entry.id));
  expect(next.turns).toHaveLength(0);
  expect((await next.history()).filter((m) => m.kind === "notice" && m.text.includes("unklar"))).toHaveLength(1);
  const history = await next.history();
  expect(history.findIndex(m => m.id === entry.id)).toBeLessThan(history.findIndex(m => m.kind === "notice"));
});
