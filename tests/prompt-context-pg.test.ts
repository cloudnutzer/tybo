/** #935: direkter Suchweg und bisherige Function gegen Test-PostgreSQL, Anbieter als Attrappe. */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { createClient } from "@supabase/supabase-js";
import * as embeddings from "../src/lib/embedding";
import { buildPromptContext, buildResumePrompt, type PromptSources } from "../src/lib/prompt-builder";
import { followUpSearch } from "../src/lib/memory/follow-up";
import { getStore } from "../src/lib/store";
import { searchMemory } from "../supabase/functions/_shared/memory-search";
import { pgAvailable, respondViaPg, startPg, vec, type PgServer } from "./pg-harness";
import { FAKE_SUPABASE_URL, useFakeSupabase } from "./supabase-fixture";

const available = pgAvailable();
if (!available.ok && process.env.CI) test("Test-PostgreSQL für Kontextaufbau vorhanden", () => { throw new Error(available.reason); });
const VECTOR: embeddings.ConfiguredEmbedding = { vector: JSON.parse(vec([1])), config: { provider: "openai", model: "text-embedding-3-small" } };
const opts = { userMessage: "Garten Beet Plan", chatId: "test", topicId: 5, agentName: "general", currentMessageId: "current" };
const sources: Partial<PromptSources> = {
  agent: () => ({ name: "Test", systemPrompt: "Du planst einen erfundenen Garten.", model: "test" }),
  overrides: () => "", consultation: () => "", profile: async () => "", core: async () => "",
  claudeNotes: async () => "", agyRules: async () => "", topicPurposes: () => ({}), topicName: async () => "Garten",
  searchScope: () => "chat", ownChatIds: () => ["test", "other"],
  now: () => new Date("2026-11-20T12:00:00Z"), timeZone: () => "UTC",
};

describe.skipIf(!available.ok)("Kontextaufbau gegen PostgreSQL", () => {
  let pg: PgServer;
  let fake: ReturnType<typeof useFakeSupabase>;
  let embed: ReturnType<typeof spyOn<typeof embeddings, "embedWithConfig">>;
  let edgeEmbeddings: number;
  let saved: Record<string, string | undefined>;
  beforeAll(async () => {
    pg = await startPg(); await pg.applySchema();
    await pg.admin.unsafe("INSERT INTO public.embedding_settings (id, state, provider, model) VALUES (true, 'festgehalten', 'openai', 'text-embedding-3-small')");
    await pg.admin.unsafe("INSERT INTO public.memory (type, content, embedding, embedding_model, created_at) SELECT 'fact', 'Garten Beet Notiz ' || n, $1::vector, 'openai:text-embedding-3-small', '2026-11-01'::timestamptz + n * interval '1 minute' FROM generate_series(1,14) n", [vec([1])]);
    await pg.admin.unsafe("INSERT INTO public.memory (type, content) VALUES ('goal', 'Beet planen')");
    await pg.admin.unsafe("INSERT INTO public.knowledge (category, title, content, embedding, embedding_model) VALUES ('learning', 'Beetplan', 'Garten Beet Plan aus der Wissensbasis', $1::vector, 'openai:text-embedding-3-small')", [vec([1])]);
    await pg.admin.unsafe(`INSERT INTO public.messages (id, chat_id, topic_id, session_key, role, content, embedding, embedding_model, created_at, metadata) VALUES (1, 'test', 7, 'topic:test:7', 'assistant', 'Alter Garten Beet Plan', $1::vector, 'openai:text-embedding-3-small', '2026-11-01', '{}'), (2, 'test', 5, 'topic:test:5', 'user', 'Garten Beet Plan', $1::vector, 'openai:text-embedding-3-small', '2026-11-20', '{"msgId":"current","topicId":5}')`, [vec([1])]);
  }, 60_000);
  afterAll(async () => { await pg?.close(); });
  beforeEach(async () => {
    edgeEmbeddings = 0;
    saved = { USER_TIMEZONE: process.env.USER_TIMEZONE, MEMORY_CONTEXT_CHARS: process.env.MEMORY_CONTEXT_CHARS };
    process.env.USER_TIMEZONE = "UTC"; process.env.MEMORY_CONTEXT_CHARS = "200";
    const rest = respondViaPg(await pg.connect("service_role"), FAKE_SUPABASE_URL);
    fake = useFakeSupabase({ respond: async request => {
      if (request.url.pathname === "/functions/v1/search-memory") {
        return searchMemory.run({ body: JSON.parse(request.body), background: () => false,
          db: () => createClient(FAKE_SUPABASE_URL, "test-key"),
          embed: async () => { edgeEmbeddings++; return { ok: true, ...VECTOR }; },
        });
      }
      return await rest(request) ?? new Response("Unbekannte Testanfrage", { status: 404 });
    } });
    embed = spyOn(embeddings, "embedWithConfig").mockResolvedValue(VECTOR);
  });
  afterEach(() => {
    embed.mockRestore(); fake.restore();
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });

  for (const resume of [false, true]) for (const own of [false, true]) {
    test(`${resume ? "Resume" : "frisch"}, own=${own}: gleicher Prompt wie über die Function, genau ein lokaler Vektor`, async () => {
      const s: Partial<PromptSources> = { ...sources, searchScope: () => own ? "own" : "chat" };
      const direct = resume ? await buildResumePrompt(opts, s) : await buildPromptContext(opts, s);
      expect(embed).toHaveBeenCalledTimes(1); expect(edgeEmbeddings).toBe(0);
      const text = typeof direct === "string" ? direct : direct.fullPrompt;
      expect(text).toContain("Alter Garten Beet Plan");
      expect(text).toContain("Garten Beet Notiz");
      expect(text).toContain("Garten Beet Plan aus der Wissensbasis");
      const checked = fake.requests.filter(r => r.url.pathname.endsWith("_checked"));
      expect(checked.length).toBeGreaterThan(0);
      for (const request of checked) expect(JSON.parse(request.body)).toMatchObject({ p_provider: "openai", p_model: "text-embedding-3-small" });
      const old: Partial<PromptSources> = { ...s,
        similar: (chat, text, limit, options) => getStore().messages.search(chat, text, limit, options),
        followUp: (chat, text, limit, facts, options) => followUpSearch(chat, text, limit, facts, options),
      };
      expect(resume ? await buildResumePrompt(opts, old) : await buildPromptContext(opts, old)).toEqual(direct);
      expect(edgeEmbeddings).toBe(1);
    });
  }
  test("kein lokaler Zugang: Function erzeugt weiterhin selbst einen Vektor", async () => {
    embed.mockResolvedValue(null);
    const result = await buildResumePrompt(opts, sources);
    expect(embed).toHaveBeenCalledTimes(1); expect(edgeEmbeddings).toBe(1);
    expect(result).toContain("Alter Garten Beet Plan");
    expect(result).toContain("Garten Beet Notiz");
    expect(result).not.toContain("RELEVANT KNOWLEDGE");
  });
  test("Datenbank verweigert direkten Vergleich mit einem anderen Modell", async () => {
    const result = await getStore().messages.searchWithFacts("test", "zzzzxxxx", 5, { limit: 5, excludeIds: [] }, {
      embedding: { ...VECTOR, config: { ...VECTOR.config, model: "anderes-testmodell" } },
    });
    expect(result).toEqual({ messages: [], facts: [] });
    expect(edgeEmbeddings).toBe(0);
  });
});
