/** Issue #829: Prompt bis PostgreSQL, ohne echte Nachrichten oder Anbieter. */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { createClient } from "@supabase/supabase-js";
import { buildPromptContext, buildResumePrompt, type PromptSources } from "../src/lib/prompt-builder";
import { getStore } from "../src/lib/store";
import { sessionKeyFor } from "../src/lib/store/message-rules";
import { searchChatChecked } from "../src/lib/store/supabase/message-reads";
import { memorySearchScope, resetMemorySearchWarningsForTests } from "../src/lib/memory-search-scope";
import { EXCERPT_CHARS } from "../supabase/functions/_shared/chunks";
import { searchMemory } from "../supabase/functions/_shared/memory-search";
import { MAX_SEARCH_CHATS } from "../supabase/functions/_shared/message-search";
import { pgAvailable, respondViaPg, startPg, vec, type PgServer } from "./pg-harness";
import { FAKE_SUPABASE_URL, useFakeSupabase } from "./supabase-fixture";

const available = pgAvailable();
if (!available.ok && process.env.CI) test("PostgreSQL für Prompt-Suchumfang vorhanden", () => { throw new Error(available.reason); });
const CHAT = "111";
const GROUP = "-100";
const WEB = "web:00000000-0000-4000-8000-000000000001";
const QUESTION = "Wie reparieren wir die Dateisuche im Suchindex?";
const HISTORY = "Mia hat die Dateisuche im Suchindex geprüft. Neuaufbau half nicht; nächster Schritt ist das Benutzerprofil.";
const opts = { chatId: CHAT, userMessage: QUESTION, agentName: "general" };
const section = (p: string) => p.split("\n\n---\n\n").find(s => s.startsWith("## SEMANTIC SEARCH RESULTS")) ?? "";
const quiet: Partial<PromptSources> = {
  topicName: async id => id === 7 ? "Werkstatt" : undefined,
  agent: () => undefined, overrides: () => "", consultation: () => "",
  profile: async () => "", core: async () => "", memory: async () => "",
  knowledge: async () => "", followUpKnowledge: async () => [], memorySince: async () => "",
  claudeNotes: async () => "", now: () => new Date("2026-11-22T12:00:00Z"), timeZone: () => "UTC",
};

describe.skipIf(!available.ok)("Prompt-Suchumfang gegen PostgreSQL", () => {
  let pg: PgServer;
  let oldPg: PgServer;
  let fake: ReturnType<typeof useFakeSupabase>;
  let mode: "normal" | "old-function" | "old-db" | "offline" | "offline-old-db";
  let embedding: boolean;
  let embeddings: number;
  let own: string[];
  let edgeAnswers: Record<string, unknown>[];
  let warnings: ReturnType<typeof spyOn>;
  const client = () => createClient(FAKE_SUPABASE_URL, "test-service-key");
  const sources = (): Partial<PromptSources> => ({ ...quiet, ownChatIds: () => [...own] });
  const database = () => mode.includes("old-db") ? oldPg : pg;
  const edgeRequests = () => fake.requests.filter(r => r.url.pathname === "/functions/v1/search-memory");
  beforeAll(async () => {
    pg = await startPg();
    await pg.applySchema();
    oldPg = await startPg();
    await oldPg.applySchema("20261122_fact_similarities.sql");
  }, 60_000);
  afterAll(async () => { await pg?.close(); await oldPg?.close(); });
  beforeEach(async () => {
    mode = "normal"; embedding = true; embeddings = 0; own = [CHAT, GROUP, WEB]; edgeAnswers = [];
    process.env.MEMORY_SEARCH_SCOPE = "own";
    resetMemorySearchWarningsForTests();
    warnings = spyOn(console, "warn").mockImplementation(() => {});
    for (const db of [pg, oldPg]) {
      await db.admin.unsafe("TRUNCATE public.messages CASCADE");
      await db.admin.unsafe("INSERT INTO public.embedding_settings (id, state, provider, model) VALUES (true, 'festgehalten', 'openai', 'text-embedding-3-small') ON CONFLICT (id) DO NOTHING");
    }
    const rest = respondViaPg(await pg.connect("service_role"), FAKE_SUPABASE_URL);
    const oldRest = respondViaPg(await oldPg.connect("service_role"), FAKE_SUPABASE_URL);
    fake = useFakeSupabase({ respond: async request => {
      if (request.url.pathname === "/functions/v1/search-memory") {
        if (mode.startsWith("offline")) return new Response("aus", { status: 503 });
        const body = JSON.parse(request.body);
        // Vorherige Function ignoriert das unbekannte Feld; chat_id bleibt Pflicht.
        if (mode === "old-function") delete body.chat_ids;
        const response = await searchMemory.run({ body, db: client, background: () => false, embed: async () => {
          embeddings++;
          return embedding ? { ok: true, vector: JSON.parse(vec([1])), config: { provider: "openai", model: "text-embedding-3-small" } }
            : { ok: false, reason: "kein-zugang", message: "Test ohne Anbieter" };
        } });
        edgeAnswers.push(await response.clone().json());
        return response;
      }
      return await (mode.includes("old-db") ? oldRest(request) : rest(request)) ?? new Response("unbekannte Testanfrage", { status: 404 });
    } });
  });
  afterEach(() => { fake?.restore(); warnings?.mockRestore(); delete process.env.MEMORY_SEARCH_SCOPE; resetMemorySearchWarningsForTests(); });

  async function seed(id: number, chat: string, content: string, topic: number | null = null, vector = true, date = "2026-10-01", metadata = {}) {
    await database().admin.unsafe("INSERT INTO public.messages (id, chat_id, topic_id, session_key, role, content, metadata, embedding, embedding_model, created_at) VALUES ($1, $2, $3, $4, 'user', $5, $6::text::jsonb, $7::vector, 'openai:text-embedding-3-small', $8::timestamptz)",
      [id, chat, topic, sessionKeyFor(chat, topic), content, JSON.stringify({ ...metadata, ...(topic == null ? {} : { topicId: topic }) }), vector ? vec([1]) : null, date]);
  }

  for (const vector of [true, false]) for (const setting of [undefined, "chat", "own"]) {
    test(`erfundener Fall aus #818 mit ${setting ?? "ohne Wert"}, Vektor ${vector}: frischer Prompt, Resume, Fallback`, async () => {
      embedding = vector;
      if (setting === undefined) delete process.env.MEMORY_SEARCH_SCOPE;
      else process.env.MEMORY_SEARCH_SCOPE = setting;
      await seed(1, GROUP, HISTORY, 7);
      await seed(2, "wa:111", "WhatsApp Dateisuche Suchindex");
      await seed(3, "-999", "Unbekannte Gruppe Dateisuche Suchindex");
      await seed(4, "guest:42", "Gast Dateisuche Suchindex");
      await seed(5, "voice-agent:test", "Sprachagent Dateisuche Suchindex");
      const fresh = await buildPromptContext(opts, sources());
      const resume = await buildResumePrompt(opts, sources());
      for (const prompt of [fresh.fullPrompt, fresh.fallbackContext, resume]) {
        expect(prompt.includes(HISTORY)).toBe(setting === "own");
        expect(prompt.includes("[aus der Gruppe, Topic Werkstatt]")).toBe(setting === "own");
        expect(prompt).not.toContain("WhatsApp Dateisuche");
        expect(prompt).not.toContain("Unbekannte Gruppe Dateisuche");
        expect(prompt).not.toContain("Gast Dateisuche");
        expect(prompt).not.toContain("Sprachagent Dateisuche");
        expect(prompt).not.toContain("## RECENT CONVERSATION");
      }
      expect(edgeRequests()).toHaveLength(2);
      expect(embeddings).toBe(2);
      for (const request of edgeRequests()) {
        const body = JSON.parse(request.body);
        expect(body.chat_id).toBe(CHAT);
        if (setting === "own") expect(body.chat_ids).toEqual(own);
        else expect(body).not.toHaveProperty("chat_ids");
      }
    });
  }

  for (const chatId of ["wa:111", "-999", "guest:42", "voice-agent:test"]) {
    test(`${chatId} sucht mit own nur bei sich, im frischen und fortgesetzten Prompt`, async () => {
      await seed(1, GROUP, HISTORY, 7);
      await seed(2, chatId, "Eigener älterer Beitrag Dateisuche Suchindex");
      for (let i = 0; i < 10; i++) await seed(10 + i, chatId, "Jüngster Beitrag", null, false, "2026-11-21");
      const fresh = await buildPromptContext({ ...opts, chatId }, sources());
      const resume = await buildResumePrompt({ ...opts, chatId }, sources());
      for (const p of [fresh.fullPrompt, fresh.fallbackContext, resume]) {
        expect(p).not.toContain(HISTORY);
        expect(p).toContain("Eigener älterer Beitrag");
      }
      for (const request of edgeRequests()) expect(JSON.parse(request.body)).not.toHaveProperty("chat_ids");
    });
  }

  for (const path of ["normal", "offline"] as const) {
    test(`${path}: rund 200 Web-Gespräche als POST, SQL sortiert vor dem Limit`, async () => {
      mode = path; embedding = false;
      own = [CHAT, GROUP, ...Array.from({ length: 200 }, (_, i) => `web:00000000-0000-4000-8000-${String(i).padStart(12, "0")}`)];
      await seed(1, own.at(-1)!, "Dateisuche Suchindex Benutzerprofil", null, false);
      for (let i = 0; i < 70; i++) await seed(10 + i, CHAT, "Dateisuche Suchindex", 9, false, "2026-11-21");
      const hits = await getStore().messages.search(CHAT, "Dateisuche Suchindex Benutzerprofil", 5, { chatIds: own, minTerms: 2 });
      expect(hits).toHaveLength(5);
      expect(String(hits[0].id)).toBe("1");
      const rpc = fake.requests.filter(r => r.url.pathname.endsWith("/search_messages_in_chats"));
      expect(rpc).toHaveLength(1);
      expect(rpc[0].method).toBe("POST");
      expect(rpc[0].url.search).toBe("");
      expect(JSON.parse(rpc[0].body).p_chat_ids).toEqual(own);
      expect(fake.requests.every(r => r.url.href.length < 1000)).toBe(true);
    });
  }

  for (const path of ["old-function", "old-db", "offline-old-db"] as const) {
    for (const vector of [true, false]) {
      test(`${path}, Vektor ${vector}: Rückfall im Einzelchat und eine Log-Zeile je Prozess`, async () => {
        mode = path; embedding = vector;
        await seed(1, GROUP, HISTORY, 7);
        await seed(2, CHAT, "Eigener älterer Beitrag Dateisuche Suchindex");
        const options = { chatIds: own, minTerms: 2 as const };
        for (let i = 0; i < 2; i++) {
          const hits = await getStore().messages.search(CHAT, QUESTION, 5, options);
          expect(hits.map(r => String(r.id))).toEqual(["2"]);
          const combined = await getStore().messages.searchWithFacts(CHAT, QUESTION, 5, { limit: 5, excludeIds: [] }, options);
          expect(combined.messages.map(r => String(r.id))).toEqual(["2"]);
        }
        expect(warnings).toHaveBeenCalledTimes(1);
        expect(warnings.mock.calls[0][0]).toContain("Suche bleibt beim aktuellen Chat");
        expect(edgeRequests().every(r => JSON.parse(r.body).chat_id === CHAT)).toBe(true);
        if (path === "offline-old-db") {
          expect(fake.requests.some(r => r.url.pathname.endsWith("/search_messages_in_chats"))).toBe(true);
          expect(fake.requests.filter(r => r.url.pathname === "/rest/v1/messages").every(r => r.url.searchParams.get("chat_id") === `eq.${CHAT}`)).toBe(true);
        }
      });
    }
  }

  test("alter Bot mit neuer Function: nackte Liste bzw. messages/facts, kein Umfangsfeld", async () => {
    embedding = false;
    await seed(1, CHAT, "Dateisuche Suchindex");
    const body = { chat_id: CHAT, query: QUESTION, limit: 5 };
    const run = (body: Record<string, unknown>) => searchMemory.run({ body, db: client, background: () => false,
      embed: async () => ({ ok: false, reason: "kein-zugang", message: "Test" }) });
    const plain = await (await run(body)).json();
    expect(Array.isArray(plain)).toBe(true);
    expect(plain).toHaveLength(1);
    const combined = await (await run({ ...body, facts: { limit: 5 } })).json();
    expect(Object.keys(combined).sort()).toEqual(["facts", "messages"]);
    expect(combined.messages).toEqual(plain);
    expect(await searchChatChecked(client(), CHAT, QUESTION, 5)).toEqual(plain);
  });

  test("ungültige Listen fallen auf chat_id zurück, nie ungefiltert", async () => {
    await seed(1, GROUP, HISTORY, 7);
    await seed(2, CHAT, "Dateisuche Suchindex");
    for (const ids of [null, [], "111", [GROUP], [CHAT, 7], [CHAT, ""], Array(MAX_SEARCH_CHATS + 1).fill(CHAT)]) {
      const response = await searchMemory.run({ body: { chat_id: CHAT, chat_ids: ids, query: QUESTION, limit: 5 }, db: client,
        background: () => false, embed: async () => ({ ok: false, reason: "kein-zugang", message: "Test" }) });
      const body = await response.json();
      expect(body.memory_scope).toBe("chat");
      expect(body.messages.map((r: { id: number }) => String(r.id))).toEqual(["2"]);
    }
  });

  test("Liste wird je Suche frisch gelesen; ein Aufruf, ein Vektor, maximal fünf Treffer ohne Vektorspalte", async () => {
    own = [CHAT];
    await seed(1, GROUP, HISTORY, 7);
    expect(section((await buildPromptContext(opts, sources())).fullPrompt)).toBe("");
    own.push(GROUP);
    for (let i = 0; i < 8; i++) await seed(10 + i, GROUP, HISTORY, 7);
    const fresh = await buildPromptContext(opts, sources());
    expect(section(fresh.fullPrompt).match(/User:/g)).toHaveLength(5);
    expect(edgeRequests()).toHaveLength(2);
    expect(embeddings).toBe(2);
    expect(fake.requests.filter(r => r.url.pathname.endsWith("/match_messages_in_chats_checked"))).toHaveLength(2);
    const result = await getStore().messages.search(CHAT, QUESTION, 5, { chatIds: own });
    expect(result).toHaveLength(5);
    for (const hit of result) expect(hit).not.toHaveProperty("embedding");
    expect(fake.requests.every(r => !r.url.searchParams.get("select")?.includes("embedding"))).toBe(true);
    // Die Obergrenze gilt schon für die Function-Antwort, vor jedem Bot-Filter.
    for (const answer of edgeAnswers) {
      expect(answer.memory_scope).toBe("own");
      const messages = answer.messages as Record<string, unknown>[];
      expect(messages.length).toBeLessThanOrEqual(5);
      for (const row of messages) expect(Object.keys(row).some(key => key.includes("embedding"))).toBe(false);
    }
  });

  for (const vector of [true, false]) {
    test(`Herkunft aus beiden RPCs bis zum Prompt, Vektor ${vector}, Ausschlüsse nur im eigenen Topic`, async () => {
      embedding = vector;
      await seed(1, GROUP, "Dateisuche Suchindex im anderen Topic", 7);
      await seed(2, GROUP, "Dateisuche Suchindex in General", null);
      await seed(3, CHAT, "Dateisuche Suchindex im Direktchat");
      await seed(4, WEB, "Dateisuche Suchindex im Web");
      await seed(5, GROUP, "Dateisuche Suchindex im eigenen Topic", 8);
      const fresh = await buildPromptContext({ ...opts, chatId: GROUP, topicId: 8 }, sources());
      const resume = await buildResumePrompt({ ...opts, chatId: GROUP, topicId: 8 }, sources());
      for (const p of [fresh.fullPrompt, fresh.fallbackContext, resume]) {
        for (const label of ["aus der Gruppe, Topic Werkstatt", "aus der Gruppe, General", "aus dem Direktchat", "aus einem Web-Gespräch"]) expect(p).toContain(`[${label}]`);
      }
      for (const request of edgeRequests()) expect(JSON.parse(request.body).exclude_ids).toEqual(["5"]);
      expect(section(fresh.fullPrompt)).not.toContain("im eigenen Topic");
    });
  }

  test("bereits gekürzte Texttreffer behalten den SQL-Rang und ihre Herkunft ohne zweite Abfrage", async () => {
    embedding = false;
    await seed(1, GROUP, "Dateisuche " + "Zwischenraum ".repeat(1000) + " Suchindex", 7, false);
    const fresh = await buildPromptContext(opts, sources());
    expect(section(fresh.fullPrompt)).toContain("[aus der Gruppe, Topic Werkstatt]");
    expect(section(fresh.fullPrompt)).toContain("Dateisuche");
    expect(fake.requests.filter(r => r.url.pathname.endsWith("/search_messages_in_chats"))).toHaveLength(1);
    const rows = edgeAnswers[0].messages as { excerpt: boolean; topic_id: string; content: string }[];
    expect(rows).toHaveLength(1);
    expect(rows[0].excerpt).toBe(true);
    expect(Number(rows[0].topic_id)).toBe(7);
    expect(rows[0].content.length).toBeLessThanOrEqual(EXCERPT_CHARS + 2);
  });

  test("ein fremder Bedeutungstreffer verhindert bewusst den Stichwort-Rückfall, voice_call bleibt suchbar", async () => {
    await seed(1, GROUP, "Ein anderer Gegenstand, aber passender Testvektor", 7, true, "2026-10-01", { type: "voice_call" });
    await seed(2, CHAT, "Dateisuche Suchindex Benutzerprofil", null, false);
    const hits = await getStore().messages.search(CHAT, QUESTION, 5, { chatIds: own, minTerms: 2 });
    expect(hits.map(r => String(r.id))).toEqual(["1"]);
    expect(fake.requests.filter(r => r.url.pathname.endsWith("/search_messages_in_chats"))).toHaveLength(0);
    expect(fake.requests.filter(r => r.url.pathname === "/rest/v1/messages")).toHaveLength(0);
  });

  test("ungültiger Schalter: Standard chat, eine Warnung, Wert bleibt geheim", () => {
    for (const value of [undefined, "", " chat ", "CHAT"]) expect(memorySearchScope({ MEMORY_SEARCH_SCOPE: value })).toBe("chat");
    expect(memorySearchScope({ MEMORY_SEARCH_SCOPE: " own " })).toBe("own");
    expect(warnings).not.toHaveBeenCalled();
    for (let i = 0; i < 3; i++) expect(memorySearchScope({ MEMORY_SEARCH_SCOPE: "geheimer-testwert" })).toBe("chat");
    expect(warnings).toHaveBeenCalledTimes(1);
    expect(warnings.mock.calls[0][0]).not.toContain("geheimer-testwert");
  });
});
