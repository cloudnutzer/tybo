import { afterEach, describe, expect, test } from "bun:test";
import { getStore } from "../src/lib/store";
import { supabaseKnowledge } from "../src/lib/store/supabase/knowledge";
import { getSupabase } from "../src/lib/supabase";
import { deletionFixture } from "./deletion-fixture";
import { webSessionKey } from "../src/web/store";
import { topicSessionKey } from "../src/web/topics";

const cleanups: (() => void)[] = [];
afterEach(() => { while (cleanups.length) cleanups.pop()!(); });
function fixture() {
  const f = deletionFixture({
    messages: [
      { id: "1", chat_id: "-10042", session_key: topicSessionKey("-10042", 8), content: "vertraulicher Text", metadata: {} },
      { id: "2", chat_id: "-10042", session_key: topicSessionKey("-10042", 9), content: "anderes Topic", metadata: {} },
      { id: "3", chat_id: "-10043", session_key: topicSessionKey("-10042", 8), content: "anderer Chat", metadata: {} },
    ],
    message_chunks: [{ message_id: "1", content: "vertraulich" }, { message_id: "2" }],
    embedding_reindex_queue: [{ tab: "messages", row_id: "1" }, { tab: "messages", row_id: "2" }, { tab: "knowledge", row_id: "1" }],
  });
  cleanups.push(f.restore);
  return f;
}

describe("Nachrichten löschen", () => {
  test.each([true, false])("Topic verschwindet aus Verlauf und Gruppensuche, Bedeutungssuche: %s", async semantic => {
    const f = fixture();
    if (!semantic) f.intercept(r => r.url.pathname.includes("/functions/") ? new Response(null, { status: 503 }) : undefined);
    const store = getStore().messages;
    expect(await store.search("-10042", "vertraulich", 10)).toHaveLength(1);
    expect(await store.deleteSession("-10042", topicSessionKey("-10042", 8))).toBe(1);
    expect(await store.history("-10042", 8, { limit: 10 })).toEqual([]);
    expect(await store.recent("-10042", 10, 8)).toEqual([]);
    expect(await store.search("-10042", "vertraulich", 10)).toEqual([]);
    expect(await store.search("-10042", "anderes", 10)).toHaveLength(1);
    expect(f.tables.messages.map(r => r.id)).toEqual(["2", "3"]);
    expect(f.tables.message_chunks).toEqual([{ message_id: "2" }]);
    expect(f.tables.embedding_reindex_queue).toEqual([{ tab: "messages", row_id: "2" }, { tab: "knowledge", row_id: "1" }]);
    const removal = f.requests.find(r => r.method === "DELETE" && r.url.pathname.endsWith("/messages"))!;
    expect(removal.url.searchParams.get("chat_id")).toBe("eq.-10042");
    expect(removal.url.searchParams.get("session_key")).toBe("eq." + topicSessionKey("-10042", 8));
  });

  test("Web-Verlauf in mehreren kleinen Stapeln, danach nochmals zählen", async () => {
    const f = fixture();
    const key = webSessionKey("a");
    f.tables.messages = Array.from({ length: 205 }, (_, id) => ({ id: String(id), chat_id: key, session_key: key }));
    expect(await getStore().messages.deleteSession(key, key)).toBe(205);
    expect(f.requests.filter(r => r.method === "DELETE" && r.url.pathname.endsWith("/messages"))).toHaveLength(3);
    expect(f.requests.at(-1)?.method).toBe("HEAD");
  });

  test.each(["messages", "embedding_reindex_queue"])("stille DELETE-Verweigerung bei %s wirft", async table => {
    const f = fixture();
    f.intercept(r => r.method === "DELETE" && r.url.pathname.endsWith("/" + table) ? new Response(null, { status: 204 }) : undefined);
    await expect(getStore().messages.deleteSession("-10042", topicSessionKey("-10042", 8))).rejects.toThrow("nicht bestätigt");
    expect(f.tables.messages.some(r => r.id === "1")).toBe(true);
  });

  test("fehlende session_key-Migration wird genannt, fremde Fehlerdetails nicht", async () => {
    const f = fixture();
    f.intercept(() => Response.json({ code: "42703", message: "session_key fehlt GEHEIM" }, { status: 400 }));
    await expect(getStore().messages.deleteSession("-10042", topicSessionKey("-10042", 8))).rejects.toThrow("Migration 2026-07-02-fable-topics-memory.sql");
    expect(f.requests.some(r => r.method === "DELETE")).toBe(false);
  });

  test("späte Zeile beim letzten Nachzählen verhindert Erfolg", async () => {
    const f = fixture();
    f.intercept(r => r.method === "HEAD" ? new Response(null, { headers: { "content-range": "*/1" } }) : undefined);
    await expect(getStore().messages.deleteSession("-10042", topicSessionKey("-10042", 8))).rejects.toThrow("nicht bestätigt");
  });
});

describe("Wissen löschen", () => {
  test("Eintrag und mehrstufige Vorgänger fehlen danach in recent, search und context", async () => {
    const f = fixture();
    f.tables.knowledge = [
      { id: "a", status: "active", title: "Vertrag", category: "project", content: "vertraulich" },
      { id: "b", status: "superseded", superseded_by: "a", title: "Alt", content: "vertraulich" },
      { id: "c", status: "superseded", superseded_by: "b", title: "Älter", content: "vertraulich" },
      { id: "d", status: "active", title: "Kaffee", category: "reference", content: "Espresso" },
    ];
    f.tables.embedding_reindex_queue.push({ tab: "knowledge", row_id: "a" });
    const store = supabaseKnowledge(getSupabase, { embed: async () => null });
    expect((await store.recent(10)).map(r => r.id)).toEqual(["a", "d"]);
    expect(await store.deleteById("a")).toBe(3);
    expect((await store.recent(10)).map(r => r.id)).toEqual(["d"]);
    expect(await store.search("vertraulich", 10)).toEqual([]);
    expect(await store.context({ terms: ["vertraulich"], perCategory: 10, perTerm: 10, matches: 10, strict: true })).toEqual([]);
    expect(await store.byId("a")).toBeNull();
    expect(f.tables.knowledge.map(r => r.id)).toEqual(["d"]);
    expect(await store.deleteById("a")).toBe(0);
  });
});

describe("Bild löschen", () => {
  test.each([false, true])("Datei vor Zeile; Speicherfehler: %s", async failed => {
    const f = fixture();
    f.tables.assets = [{ id: "a", storage_path: "images/test.png", description: "vertraulich" }];
    f.files.add("images/test.png");
    if (failed) f.intercept(r => r.url.pathname.startsWith("/storage/") ? Response.json({ message: "kaputt" }, { status: 403 }) : undefined);
    if (failed) {
      await expect(getStore().assets.deleteById("a")).rejects.toThrow();
      expect(f.tables.assets).toHaveLength(1);
      expect(f.files.size).toBe(1);
    } else {
      expect(await getStore().assets.deleteById("a")).toBe(true);
      expect(await getStore().assets.byId("a")).toBeNull();
      expect(await getStore().assets.recent(10)).toEqual([]);
      expect(await getStore().assets.search("vertraulich", 10)).toEqual([]);
      expect(f.files.size).toBe(0);
      const deletes = f.requests.filter(r => r.method === "DELETE");
      expect(deletes[0].url.pathname).toContain("/storage/");
      expect(deletes.at(-1)?.url.pathname).toBe("/rest/v1/assets");
    }
  });

  test("stille Speicherverweigerung lässt die Zeile stehen", async () => {
    const f = fixture();
    f.tables.assets = [{ id: "a", storage_path: "images/test.png" }];
    f.files.add("images/test.png");
    f.intercept(r => r.method === "DELETE" && r.url.pathname.startsWith("/storage/") ? Response.json([]) : undefined);
    await expect(getStore().assets.deleteById("a")).rejects.toThrow();
    expect(f.tables.assets).toHaveLength(1);
  });

  test("Dateiprüfung erreicht auch die zweite Seite mit ähnlichen Namen", async () => {
    const f = fixture();
    f.tables.assets = [{ id: "a", storage_path: "images/test.png" }];
    f.files.add("images/test.png");
    for (let n = 0; n < 110; n++) f.files.add(`images/aaa-${n}-test.png`);
    f.intercept(r => r.method === "DELETE" && r.url.pathname.startsWith("/storage/") ? Response.json([]) : undefined);
    await expect(getStore().assets.deleteById("a")).rejects.toThrow();
    expect(f.tables.assets).toHaveLength(1);
    expect(f.requests.some(r => r.url.pathname.includes("/list/") && JSON.parse(r.body).offset === 100)).toBe(true);
  });
});


test("Verlaufslöschen wartet auf bereits unterwegs befindliche Edge-Speicherung", async () => {
  const f = fixture();
  let finish!: () => void;
  const gate = new Promise<void>(resolve => { finish = resolve; });
  f.intercept(r => r.url.pathname.endsWith("/store-telegram-message") ? gate.then(() => {
    f.tables.messages.push({ id: "late", ...JSON.parse(r.body) });
    return Response.json({ ok: true });
  }) : undefined);
  const store = getStore().messages;
  const saving = store.save({ chat_id: "-10042", role: "assistant", content: "spät", metadata: { topicId: 8 } });
  const deleting = store.deleteSession("-10042", topicSessionKey("-10042", 8));
  await Bun.sleep(5);
  expect(f.requests.some(r => r.method === "DELETE")).toBe(false);
  finish();
  expect(await saving).toBe(true);
  expect(await deleting).toBe(2);
  expect(f.tables.messages.some(r => r.id === "late")).toBe(false);
});
