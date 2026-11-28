import { afterEach, expect, test } from "bun:test";
import { statSync } from "node:fs";
import { join } from "node:path";
import { getStore } from "../src/lib/store";
import { getSupabase } from "../src/lib/supabase";
import { supabaseUnavailable } from "../src/lib/supabase-request";
import { getMessageQueue, MessageQueue, messageQueuePath } from "../src/lib/store/message-queue";
import { startMessageRecovery } from "../src/lib/store/message-recovery";
import { writeMessage } from "../src/lib/store/supabase/messages";
import { onMessageSaved, type SavedMessageEvent } from "../src/lib/store/events";
import type { Message } from "../src/lib/store/types";
import { useFakeSupabase } from "./supabase-fixture";
import { deletionFixture } from "./deletion-fixture";
import { DATA_CONFIRMATION, runDataDelete } from "../src/lib/store/delete-data";

const cleanups: (() => void)[] = [];
afterEach(() => { while (cleanups.length) cleanups.pop()!(); });
const prepared = (id: string, chat = "42"): Message => ({ chat_id: chat, role: "user", content: id,
  metadata: { msgId: id }, created_at: "2026-01-01T00:00:00.000Z" });

for (const wasOffline of [false, true]) {
  for (const displayOnly of [false, true]) {
    test(`400 verwirft nur die abgelehnte Zeile und trägt folgende nach: Ausfall=${wasOffline}, Meldung=${displayOnly}`, async () => {
      let offline = wasOffline;
      const rows: Message[] = [];
      const events: SavedMessageEvent[] = [];
      const logs: string[] = [];
      const rejected = { ...prepared("abgelehnt"), content: "Privater Text\u0000", metadata: { msgId: "abgelehnt", display_only: displayOnly } };
      const f = useFakeSupabase({ rows: () => rows, respond: request => {
        if (offline) return new Response(null, { status: 503 });
        if (request.method !== "POST") return;
        const row = JSON.parse(request.body) as Message;
        if (row.metadata?.msgId === "abgelehnt") return Response.json({ code: "22P05", message: rejected.content }, { status: 400 });
        rows.push(row);
        return Response.json({ ok: true, embedded: true });
      } });
      cleanups.push(f.restore, onMessageSaved(event => events.push(event)));
      const messages = getStore().messages;
      const queue = new MessageQueue(messageQueuePath(), { log: line => logs.push(line) });
      queue.enqueue(rejected);
      queue.enqueue(prepared("danach-1"));
      queue.enqueue(prepared("danach-2"));
      const drain = () => queue.drain(message => writeMessage(message, getSupabase()!, true));
      if (wasOffline) {
        await drain();
        expect(queue.outage()).not.toBeNull();
        expect(queue.entries()[0].metadata?.msgId).toBe("abgelehnt");
        offline = false;
      }
      await drain();
      await drain();
      expect(rows.filter(row => !row.metadata?.database_notice).map(row => row.content)).toEqual(["danach-1", "danach-2"]);
      expect(queue.entries()).toEqual([]);
      expect(queue.outage()).toBeNull();
      expect(supabaseUnavailable()).toBe(false);
      expect((await messages.recent("42", 10)).map(row => row.content)).toContain("danach-2");
      expect(events.map(event => event.metadata.database_notice)).toEqual(wasOffline ? ["begin", "end"] : []);
      expect(logs).toEqual(["[Nachrichten] Datenbank hat einen Eintrag dauerhaft abgelehnt; verworfen."]);
      expect(logs.join()).not.toContain(rejected.content);
    });
  }
}

for (const status of [408, 429, 500]) {
  test(`vorübergehender Schreibfehler ${status} bleibt zum Nachtragen vorgemerkt`, async () => {
    let available = false;
    const rows: Message[] = [];
    const logs: string[] = [];
    const f = useFakeSupabase({ rows: () => rows, respond: request => {
      if (request.method !== "POST") return;
      if (!available) return Response.json({ message: "Später versuchen" }, { status });
      rows.push(JSON.parse(request.body));
      return Response.json({ ok: true, embedded: true });
    } });
    cleanups.push(f.restore);
    const queue = new MessageQueue(messageQueuePath(), { log: line => logs.push(line) });
    queue.enqueue(prepared("nachtragen"));
    const drain = () => queue.drain(message => writeMessage(message, getSupabase()!, true));
    await drain();
    expect(queue.entries()[0].content).toBe("nachtragen");
    expect(queue.outage()).not.toBeNull();
    available = true;
    await drain();
    expect(rows.filter(row => row.content === "nachtragen")).toHaveLength(1);
    expect(queue.entries()).toEqual([]);
    expect(queue.outage()).toBeNull();
    expect(logs).toEqual([]);
  });
}

test("drei Nachrichten: Ausfall, Neustart, Wiederkehr, ursprüngliche Reihenfolge und genau einmal", async () => {
  let offline = true;
  const rows: Message[] = [];
  const events: SavedMessageEvent[] = [];
  const f = useFakeSupabase({ rows: () => rows, respond: r => {
    if (offline) return new Response(null, { status: 503 });
    if (r.url.pathname.endsWith("/store-telegram-message")) {
      rows.push({ ...JSON.parse(r.body), id: rows.length + 1 });
      return Response.json({ ok: true, embedded: true });
    }
  } });
  cleanups.push(f.restore, onMessageSaved(e => events.push(e)));
  const messages = getStore().messages;
  for (let i = 1; i <= 3; i++) expect(await messages.save({ chat_id: "42", role: "user", content: `Beitrag ${i}` })).toBe(true);
  const pending = getMessageQueue().entries().filter(m => !m.metadata?.display_only);
  expect(pending).toHaveLength(3);
  expect(new Set(pending.map(m => m.metadata?.msgId)).size).toBe(3);
  expect(pending.every(m => Number.isFinite(Date.parse(m.created_at!)))).toBe(true);
  expect(events.filter(e => !e.metadata.display_only).map(e => e.content)).toEqual(["Beitrag 1", "Beitrag 2", "Beitrag 3"]);
  expect(events.filter(e => !e.metadata.display_only).map(e => e.createdAt)).toEqual(pending.map(m => m.created_at));
  expect(statSync(messageQueuePath()).mode & 0o777).toBe(0o600);
  const reopened = new MessageQueue(messageQueuePath());
  expect(reopened.outage()?.id).toBe(getMessageQueue().outage()?.id);
  offline = false;
  await reopened.drain(m => writeMessage(m, getSupabase()!, true));
  await reopened.drain(m => writeMessage(m, getSupabase()!, true));
  expect(rows.filter(m => !m.metadata?.display_only).map(m => m.content)).toEqual(["Beitrag 1", "Beitrag 2", "Beitrag 3"]);
  expect(rows.filter(m => !m.metadata?.display_only).map(m => m.created_at)).toEqual(pending.map(m => m.created_at));
  expect(new Set(rows.filter(m => !m.metadata?.display_only).map(m => m.metadata?.msgId)).size).toBe(3);
  expect(reopened.entries()).toEqual([]);
  expect(reopened.outage()).toBeNull();
  expect(events.filter(e => !e.metadata.display_only)).toHaveLength(3);
});

test("Höchstzahl und Bytegrenze: älteste Einträge fallen mit inhaltsfreier Logzeile heraus", () => {
  const logs: string[] = [];
  const queue = new MessageQueue(messageQueuePath(), { maxEntries: 2, maxBytes: 500, log: text => logs.push(text) });
  for (const id of ["eins", "zwei", "drei"]) queue.enqueue(prepared(id));
  expect(queue.entries().map(m => m.content)).toEqual(["zwei", "drei"]);
  expect(logs.join()).toContain("1 älteste Einträge");
  queue.enqueue({ ...prepared("vier"), content: "x".repeat(300) });
  expect(queue.entries()).toHaveLength(1);
  expect(queue.enqueue({ ...prepared("zu-gross"), content: "x".repeat(1_000) })).toBe(false);
  expect(logs.join()).not.toContain("zwei");
});

test("mehrere Prozesse reihen ein, nur einer trägt nach; derselbe Schlüssel wird nur einmal vorgemerkt", async () => {
  const children = ["a", "b", "c"].map(prefix => Bun.spawn([process.execPath, "--no-env-file", join(import.meta.dir, "message-queue-child.ts"), messageQueuePath(), prefix], { stdout: "pipe", stderr: "pipe" }));
  expect(await Promise.all(children.map(child => child.exited))).toEqual([0, 0, 0]);
  const a = new MessageQueue(messageQueuePath()), b = new MessageQueue(messageQueuePath());
  expect(a.entries()).toHaveLength(15);
  a.enqueue(prepared("a-0"));
  expect(a.entries()).toHaveLength(15);
  let release!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  const stored: string[] = [];
  const first = a.drain(async m => { await blocked; stored.push(m.content); return true; });
  await b.drain(async m => { stored.push(`doppelt:${m.content}`); return true; });
  release(); await first;
  expect(stored).toHaveLength(15);
  expect(new Set(stored).size).toBe(15);
  expect(stored.some(id => id.startsWith("doppelt:"))).toBe(false);
});

test("Start und einstellbarer Timer tragen ohne neue Nachricht nach", async () => {
  const queue = getMessageQueue(); queue.enqueue(prepared("eins"));
  let tick!: () => void;
  let available = false;
  let attempts = 0;
  let done!: () => void;
  const stored = new Promise<void>(resolve => { done = resolve; });
  cleanups.push(startMessageRecovery({ queue, every: (_ms, fn) => { tick = fn; return () => {}; },
    write: async () => { attempts++; if (available) done(); return available; } }));
  for (let i = 0; i < 20 && !queue.outage(); i++) await Bun.sleep(5);
  expect(attempts).toBe(1);
  available = true; tick(); await stored;
  for (let i = 0; i < 20 && queue.entries().length; i++) await Bun.sleep(5);
  expect(queue.entries()).toEqual([]);
});

test("Gespräch löschen entfernt wartende Zeilen dieses Chats, andere bleiben", async () => {
  const f = deletionFixture({ messages: [] }); cleanups.push(f.restore);
  const queue = getMessageQueue();
  queue.enqueue(prepared("weg", "web:weg")); queue.enqueue(prepared("bleibt", "web:bleibt"));
  await getStore().messages.deleteSession("web:weg", "web:weg");
  expect(queue.entries().map(m => m.content)).toEqual(["bleibt"]);
});

test("Löschen wartet auf laufendes Nachtragen, dann keine Wiederauferstehung", async () => {
  const queue = getMessageQueue(); queue.enqueue(prepared("weg"));
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const remote: string[] = [];
  const drain = queue.drain(async m => { await pending; remote.push(m.content); return true; });
  const deletion = queue.removeWhile(async () => { remote.length = 0; });
  release(); await drain; await deletion;
  await queue.drain(async m => { remote.push(m.content); return true; });
  expect(remote).toEqual([]); expect(queue.entries()).toEqual([]);
});

test("tybo daten loeschen entfernt auch die lokale Warteschlange, Abbrechen lässt sie stehen", async () => {
  const f = deletionFixture({ messages: [] }); cleanups.push(f.restore);
  const queue = getMessageQueue(); queue.enqueue(prepared("weg"));
  const deps = { client: getSupabase, bucket: "tybo-assets", isTTY: true, out: () => {}, ask: async () => "nein" };
  expect(await runDataDelete(["loeschen"], deps)).toBe(0);
  expect(queue.entries()).toHaveLength(1);
  expect(await runDataDelete(["loeschen"], { ...deps, ask: async () => DATA_CONFIRMATION })).toBe(0);
  expect(queue.entries()).toEqual([]);
});

test("Function speichert vor Zeitlimit, Antwort fehlt: Nachtragen prüft die Kennung vor dem nächsten Edge-Aufruf", async () => {
  const previous = process.env.TYBO_SUPABASE_TIMEOUT_MS;
  process.env.TYBO_SUPABASE_TIMEOUT_MS = "60";
  cleanups.push(() => { if (previous === undefined) delete process.env.TYBO_SUPABASE_TIMEOUT_MS; else process.env.TYBO_SUPABASE_TIMEOUT_MS = previous; });
  let available = true;
  const rows: Message[] = [];
  const f = useFakeSupabase({ rows: () => rows, respond: request => {
    if (request.url.pathname.endsWith("/store-telegram-message")) {
      rows.push({ ...JSON.parse(request.body), id: 1 });
      available = false;
    }
    // Auch eine Kennungsabfrage in der Restfrist bleibt unklar bis zum Nachtragen.
    if (!available) return new Promise<Response>(() => {});
  } });
  cleanups.push(f.restore);
  expect(await getStore().messages.save(prepared("einmal"))).toBe(true);
  expect(getMessageQueue().entries().some(m => m.content === "einmal")).toBe(true);
  available = true;
  // Nur die Ausfallphase braucht die kurze Frist; Nachtragen nutzt den Standard.
  delete process.env.TYBO_SUPABASE_TIMEOUT_MS;
  await getMessageQueue().drain(message => writeMessage(message, getSupabase()!, true));
  expect(rows.filter(m => m.content === "einmal")).toHaveLength(1);
  expect(getMessageQueue().entries()).toEqual([]);
  expect(f.requests.filter(r => r.url.pathname.endsWith("/store-telegram-message"))).toHaveLength(1);
});
