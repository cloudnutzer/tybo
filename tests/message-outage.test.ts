import { afterEach, expect, test } from "bun:test";
import { getStore, resetStore } from "../src/lib/store";
import { getSupabase } from "../src/lib/supabase";
import { getMessageQueue, MessageQueue, messageQueuePath, DATABASE_OUTAGE_TEXT, DATABASE_RECOVERED_TEXT } from "../src/lib/store/message-queue";
import { startMessageRecovery } from "../src/lib/store/message-recovery";
import { writeMessage } from "../src/lib/store/supabase/messages";
import { onMessageSaved, type SavedMessageEvent } from "../src/lib/store/events";
import { setEdgeFallbackNotifier, resetEdgeFallbackWarning } from "../src/lib/store/supabase/edge-warning";
import { sendAndRecord, defaultOutboxDeps } from "../src/lib/outbox";
import { resetSupabaseAvailability } from "../src/lib/supabase-request";
import type { Message } from "../src/lib/store/types";
import { useFakeSupabase } from "./supabase-fixture";

const cleanups: (() => void)[] = [];
afterEach(() => { while (cleanups.length) cleanups.pop()!(); setEdgeFallbackNotifier(null); });

function fixture() {
  let offline = true;
  const saved: Message[] = [];
  const events: SavedMessageEvent[] = [];
  const f = useFakeSupabase({ rows: () => saved, respond: request => {
    if (offline) return new Response(null, { status: 503 });
    if (request.method === "POST") {
      saved.push({ ...JSON.parse(request.body), id: saved.length + 1 });
      return request.url.pathname.includes("/functions/") ? Response.json({ ok: true }) : new Response(null, { status: 201 });
    }
  } });
  cleanups.push(f.restore, onMessageSaved(e => events.push(e)));
  const save = (content: string) => getStore().messages.save({ chat_id: "web", role: "user", content });
  const recover = async (queue = getMessageQueue()) => { offline = false; await queue.drain(m => writeMessage(m, getSupabase()!, true)); };
  return { f, saved, events, save, recover, down: () => { offline = true; } };
}

test("je Störung genau ein Beginn und Ende, Zustand übersteht den Neustart", async () => {
  const f = fixture();
  await f.save("eins"); await f.save("zwei"); await f.save("drei");
  expect(f.events.filter(e => e.metadata.database_notice).map(e => e.content)).toEqual([DATABASE_OUTAGE_TEXT]);
  resetSupabaseAvailability(); resetStore();
  await f.save("nach Neustart");
  const reopened = new MessageQueue(messageQueuePath());
  await f.recover(reopened); await f.recover(reopened);
  expect(f.events.filter(e => e.metadata.database_notice).map(e => e.content)).toEqual([DATABASE_OUTAGE_TEXT, DATABASE_RECOVERED_TEXT]);
  expect(f.saved.filter(m => m.metadata?.database_notice).map(m => m.content)).toEqual([DATABASE_OUTAGE_TEXT, DATABASE_RECOVERED_TEXT]);
  f.down(); await f.save("neue Störung"); await f.recover();
  expect(f.saved.filter(m => m.metadata?.database_notice)).toHaveLength(4);
});

test("ohne Telegram sind Störungsmeldung und gewöhnliche Outbox-Meldung sofort als Ereignis sichtbar", async () => {
  const f = fixture(); await f.save("Frage");
  const deps = defaultOutboxDeps({});
  const result = await sendAndRecord({ text: "Testmeldung", source: "test", format: "plain" }, { ...deps, fetch: async () => { throw new Error("Kein Telegram im Test"); } });
  expect(result.recorded).toBe(true);
  expect(result.sent).toBe(false);
  expect(f.events.filter(e => e.metadata.display_only).map(e => e.content)).toEqual([DATABASE_OUTAGE_TEXT, "Testmeldung"]);
  await f.recover();
  expect(f.events.filter(e => e.content === "Testmeldung")).toHaveLength(1);
  expect(f.saved.filter(m => m.content === "Testmeldung")).toHaveLength(1);
});

test("keine zusätzliche Warnung über fehlende Embeddings während des Ausfalls", async () => {
  const notices: string[] = []; resetEdgeFallbackWarning(); setEdgeFallbackNotifier(text => notices.push(text));
  const f = fixture(); await f.save("eins"); await f.save("zwei");
  expect(notices).toEqual([]);
  expect(f.events.filter(e => e.content === DATABASE_OUTAGE_TEXT)).toHaveLength(1);
});

test("Telegram-Meldeversuch wird vor Versand beansprucht, Neustart sendet ihn nicht doppelt", async () => {
  const f = fixture(); await f.save("eins");
  const sent: string[] = [];
  const queue = getMessageQueue();
  const notice = queue.takeNotice()!;
  sent.push(notice.content);
  // Absturz zwischen Versand und Abschluss: die dauerhafte Beanspruchung bleibt.
  const reopened = new MessageQueue(messageQueuePath());
  expect(reopened.takeNotice()).toBeNull();
  cleanups.push(startMessageRecovery({ queue: reopened, write: async () => true, every: () => () => {},
    notify: async message => { sent.push(message.content); } }));
  for (let i = 0; i < 30 && sent.length < 2; i++) await Bun.sleep(5);
  expect(sent).toEqual([DATABASE_OUTAGE_TEXT, DATABASE_RECOVERED_TEXT]);
});

test("echter Meldeweg über Outbox sendet Beginn und Ende ohne zweites Datenbankexemplar", async () => {
  const savedEnv = { TELEGRAM_BOT_TOKEN: process.env.TELEGRAM_BOT_TOKEN, TELEGRAM_USER_ID: process.env.TELEGRAM_USER_ID };
  cleanups.push(() => { for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  } });
  process.env.TELEGRAM_BOT_TOKEN = "123:test-token"; process.env.TELEGRAM_USER_ID = "42";
  let offline = true;
  const rows: Message[] = [], sent: string[] = [];
  const f = useFakeSupabase({ rows: () => rows, respond: request => {
    if (request.url.hostname === "api.telegram.org") {
      sent.push(JSON.parse(request.body).text);
      return Response.json({ ok: true, result: { message_id: sent.length } });
    }
    if (offline) return new Response(null, { status: 503 });
    if (request.method === "POST") {
      rows.push(JSON.parse(request.body));
      return request.url.pathname.includes("/functions/") ? Response.json({ ok: true }) : new Response(null, { status: 201 });
    }
  } });
  cleanups.push(f.restore);
  let tick!: () => void;
  cleanups.push(startMessageRecovery({ every: (_ms, run) => { tick = run; return () => {}; } }));
  await getStore().messages.save({ chat_id: "42", role: "user", content: "Frage" });
  for (let i = 0; i < 50 && sent.length < 1; i++) await Bun.sleep(5);
  expect(sent).toEqual([DATABASE_OUTAGE_TEXT]);
  offline = false; tick();
  for (let i = 0; i < 50 && (sent.length < 2 || getMessageQueue().entries().length); i++) await Bun.sleep(5);
  expect(sent).toEqual([DATABASE_OUTAGE_TEXT, DATABASE_RECOVERED_TEXT]);
  expect(rows.filter(m => m.metadata?.display_only).map(m => m.content)).toEqual(sent);
});
