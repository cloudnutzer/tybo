/** Journal, Entdopplung und echte Adapter ohne externe Dienste. */
import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm, stat, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InboxStore, INBOX_TTL_MS, inboxMessage, type InboxEntry } from "../src/web/inbox-store";
import { ConversationStore } from "../src/web/store";
import { UploadStore } from "../src/web/uploads";
import { createBotInbox, inboxMemoryMessage } from "../src/web/bot-inbox";
import { historyCursor, historyBefore, compareHistory, withInboxHistory } from "../src/web/inbox-history";
import type { InboxInput } from "../src/web/inbox-types";
import type { InsertClient } from "../src/lib/store/supabase/messages";
import { PNG } from "./media-fixture";
const dirs: string[] = [];
const stores: InboxStore[] = [];
afterEach(async () => {
  for (const s of stores.splice(0)) s.close();
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});
async function fixture(limit = 10_000) {
  const dir = await mkdtemp(join(tmpdir(), "tybo-inbox-store-"));
  dirs.push(dir);
  let now = Date.now();
  const file = join(dir, "web-inbox.sqlite");
  const db = new InboxStore(file, { cacheLimit: limit, now: () => now });
  stores.push(db);
  return {
    dir,
    file,
    db,
    advance: (ms: number) => {
      now += ms;
    },
  };
}
function input(db: InboxStore, conversationId = "dm", fileOnly = false): InboxInput {
  const r = db.reserve("session", crypto.randomUUID());
  if (r.kind !== "new") throw Error("Voll");
  return {
    requestId: r.id,
    conversation: { id: conversationId, agent: "general" },
    text: "Notiz",
    attachments: [],
    fileOnly,
    source: "web",
  };
}

test("0600 für Journal, WAL und SHM; Erfolg über Neustart und vor HTTP-Antwort atomar", async () => {
  const f = await fixture();
  const key = crypto.randomUUID();
  const r = f.db.reserve("session", key);
  if (r.kind !== "new") throw Error();
  const accepted = f.db.accept({ ...input(f.db), requestId: r.id }, true)!;
  for (const suffix of ["", "-wal", "-shm"]) expect((await stat(f.file + suffix)).mode & 0o777).toBe(0o600);
  f.db.close();
  const reopened = new InboxStore(f.file);
  stores.push(reopened);
  await reopened.recoverUploads();
  const replay = reopened.reserve("session", key);
  expect(replay.kind).toBe("existing");
  if (replay.kind === "existing") expect(await replay.result).toEqual(accepted.result);
  expect(reopened.entries()[0].id).toBe(accepted.entry.id);
});

test("TTL ab Abschluss, Treffer verlängert nicht; Verlauf bleibt nach Cache-Ablauf", async () => {
  const f = await fixture();
  const key = crypto.randomUUID();
  const r = f.db.reserve("s", key);
  if (r.kind !== "new") throw Error();
  const accepted = f.db.accept({ ...input(f.db), requestId: r.id }, false)!;
  f.db.finish(r.id, accepted.result);
  f.advance(INBOX_TTL_MS - 1);
  expect(f.db.reserve("s", key).kind).toBe("existing");
  f.advance(1);
  expect(f.db.reserve("s", key).kind).toBe("new");
  expect(f.db.entries()).toHaveLength(1);
});

test("Begrenzte Merkliste zählt Reservierungen, trennt Sitzungen, behält endgültige 4xx", async () => {
  const f = await fixture(2);
  const key = crypto.randomUUID();
  const a = f.db.reserve("a", key),
    b = f.db.reserve("b", key);
  expect(a.kind).toBe("new");
  expect(b.kind).toBe("new");
  expect(f.db.reserve("c", key).kind).toBe("full");
  if (a.kind !== "new") throw Error();
  const parallel = f.db.reserve("a", key);
  f.db.finish(a.id, { status: 415, body: { error: "Art" } });
  if (parallel.kind !== "existing") throw Error();
  expect(await parallel.result).toEqual({ status: 415, body: { error: "Art" } });
  expect(f.db.reserve("a", key).kind).toBe("existing");
});

for (const status of [401, 403, 409, 429, 500, 503])
  test(`Status ${status} wird nicht gemerkt, paralleler Wartender bekommt ihn`, async () => {
    const f = await fixture();
    const key = crypto.randomUUID();
    const a = f.db.reserve("a", key);
    const b = f.db.reserve("a", key);
    if (a.kind !== "new" || b.kind !== "existing") throw Error();
    f.db.finish(a.id, { status, body: { error: "Fehler" } });
    expect((await b.result).status).toBe(status);
    expect(f.db.reserve("a", key).kind).toBe("new");
  });

test("100 offene insgesamt, 20 je Gespräch; Annahmefolge eindeutig und nichts verdrängt", async () => {
  const f = await fixture();
  for (let c = 0; c < 5; c++)
    for (let n = 0; n < 20; n++) expect(f.db.accept(input(f.db, `topic-${c + 2}`), true)).not.toBeNull();
  expect(f.db.accept(input(f.db, "topic-2"), true)).toBeNull();
  expect(f.db.accept(input(f.db, "dm"), true)).toBeNull();
  expect(f.db.entries().map((e) => e.sequence)).toEqual(Array.from({ length: 100 }, (_, i) => i + 1));
  const first = f.db.entries()[0];
  first.state = "done";
  f.db.update(first);
  expect(f.db.accept(input(f.db, "dm"), true)).not.toBeNull();
});

test("Absturz vor Annahme räumt nur registrierte IDs auf, auch geclaimte", async () => {
  const f = await fixture();
  const uploads = new UploadStore({ dir: join(f.dir, "uploads") });
  const other = await uploads.save("dm", PNG, "alt.png");
  if (!other.ok) throw Error();
  const i = input(f.db);
  const id = crypto.randomUUID();
  f.db.stageUpload(i.requestId, "dm", id);
  await uploads.save("dm", PNG, "neu.png", id);
  await uploads.claim("dm", [id]);
  f.db.close();
  const reopened = new InboxStore(f.file);
  stores.push(reopened);
  await reopened.recoverUploads(uploads);
  expect(await uploads.find("dm", id)).toBeNull();
  expect(await uploads.find("dm", other.attachment.id)).not.toBeNull();
  expect(await readdir(join(f.dir, "uploads", "dm"))).toHaveLength(1);
});

test("Feste Nutzer-ID im Dateiverlauf nach Neustart genau einmal", async () => {
  const f = await fixture();
  const web = new ConversationStore({ dir: join(f.dir, "web") });
  await web.load();
  const conversation = await web.createConversation("general");
  const entry = f.db.accept(input(f.db, conversation.id), false)!.entry;
  const message = inboxMessage(entry);
  await web.appendMessage(conversation.id, { ...message, at: message.createdAt });
  const reloaded = new ConversationStore({ dir: web.dir });
  await reloaded.load();
  await reloaded.appendMessage(conversation.id, { ...message, at: message.createdAt });
  expect(await reloaded.getMessages(conversation.id)).toEqual([message]);
});

test("Echter Port: dm mit/ohne Telegram, Topic, Web-UUID und Metadaten", async () => {
  const f = await fixture();
  const deps = { userId: "1234", groupId: () => "-1009", agentForTopic: () => "general" };
  for (const id of ["dm", "topic-42", crypto.randomUUID()]) {
    const entry = f.db.accept(input(f.db, id, true), false)!.entry;
    const message = inboxMemoryMessage(entry, deps);
    expect(message.metadata).toMatchObject({
      msgId: entry.id,
      channel: "web",
      webText: "Notiz",
      attachments: [],
      fileOnly: true,
    });
    expect(message.chat_id).toBe(id === "dm" ? "1234" : id.startsWith("topic") ? "-1009" : `web:${id}`);
    if (id.startsWith("topic")) expect(message.metadata?.topicId).toBe(42);
  }
  const entry = f.db.accept(input(f.db), false)!.entry;
  expect(inboxMemoryMessage(entry, { ...deps, userId: "web" }).chat_id).toBe("web");
});

test("Supabase unklar: kein Insert; paralleler Nachtrag und verlorene Insert-Antwort bleiben entdoppelt", async () => {
  const f = await fixture();
  const entry = f.db.accept(input(f.db), false)!.entry;
  let exists: boolean | null = null,
    inserts = 0;
  const client = {
    from: () => ({
      select() {
        return this;
      },
      eq() {
        return this;
      },
      limit: async () =>
        exists === null
          ? { error: { message: "offline" }, data: null }
          : { data: exists ? [{ id: "row" }] : [], error: null },
      insert: async () => {
        inserts++;
        exists = true;
        throw Error("Antwort verloren");
      },
    }),
  } as unknown as InsertClient;
  const port = createBotInbox({
    userId: "web",
    groupId: () => null,
    agentForTopic: () => "general",
    uploads: {
      read: async () => {
        throw Error();
      },
    },
    sendPlain: async () => {},
    client: () => client,
  });
  expect(await port.transfer(entry)).toBe(false);
  expect(inserts).toBe(0);
  exists = false;
  expect(await Promise.all([port.transfer(entry), port.transfer(entry)])).toEqual([false, false]);
  expect(inserts).toBe(1);
  expect(await port.transfer(entry)).toBe(true);
  expect(inserts).toBe(1);
  const local = createBotInbox({
    userId: "web",
    groupId: () => null,
    agentForTopic: () => "general",
    uploads: {
      read: async () => {
        throw Error();
      },
    },
    sendPlain: async () => {
      throw Error();
    },
    client: () => null,
  });
  expect(await local.transfer(entry)).toBe(false);
  await local.mirror(entry);
});

test("Lokaler/entfernter Verlauf: stabile ID-Cursor, gleiche Zeitpunkte, Übertragung ohne Dubletten", async () => {
  const f = await fixture();
  for (let i = 0; i < 65; i++) {
    const accepted = f.db.accept(input(f.db), false)!;
    accepted.entry.state = "done";
    f.db.update(accepted.entry);
  }
  const local = f.db.messages("dm");
  const remote = local.slice(0, 40);
  const source = withInboxHistory(
    {
      listConversations: async () => ({ dm: null, topics: [] }),
      getConversation: async () => ({ id: "dm", title: "Direktchat", agent: "general", lastActivity: null }),
      history: async (_id, before) => {
        const messages = remote.filter((m) => historyBefore(m, before)).sort(compareHistory);
        return { messages: messages.slice(-50), hasMore: messages.length > 50 };
      },
    },
    f.db,
  );
  const first = (await source.history("dm"))!;
  expect(first.messages).toHaveLength(50);
  expect(first.hasMore).toBe(true);
  const second = (await source.history("dm", historyCursor(first.messages[0])))!;
  expect(second.messages).toHaveLength(15);
  expect(second.hasMore).toBe(false);
  expect(new Set([...first.messages, ...second.messages].map((m) => m.id)).size).toBe(65);
  remote.push(...local.slice(40));
  expect((await source.history("dm"))!.messages).toEqual(first.messages);
});

test("Dauerhafter Hinweis genau einmal; Löschen entfernt Nachricht und Arbeit unabhängig vom Cache", async () => {
  const f = await fixture();
  const entry = f.db.accept(input(f.db), true)!.entry;
  f.db.notice(entry, "interrupted", "Unterbrochen");
  f.db.notice(entry, "interrupted", "Unterbrochen");
  expect(f.db.messages("dm")).toHaveLength(2);
  f.db.removeConversation("dm");
  expect(f.db.entries()).toEqual([]);
  expect(f.db.messages("dm")).toEqual([]);
});
