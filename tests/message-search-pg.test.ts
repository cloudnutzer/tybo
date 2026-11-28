/**
 * Issue #576: Prompt, Store, Function und ILIKE gegen echtes PostgreSQL.
 * Wegwerf-Datenbank aus pg-harness, nur erfundene Daten und feste Testvektoren.
 * Kein Zugriff auf ein Supabase-Projekt oder einen Embedding-Anbieter.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createClient } from "@supabase/supabase-js";
import type { SQL } from "bun";
import { buildPromptContext, buildResumePrompt, type PromptSources } from "../src/lib/prompt-builder";
import { getStore } from "../src/lib/store";
import { sessionKeyFor } from "../src/lib/store/message-rules";
import { searchChatChecked } from "../src/lib/store/supabase/message-reads";
import { containsPattern } from "../supabase/functions/_shared/like-pattern";
import { searchMemory } from "../supabase/functions/_shared/memory-search";
import { pgAvailable, respondViaPg, startPg, vec, type PgServer } from "./pg-harness";
import { FAKE_SUPABASE_URL, useFakeSupabase } from "./supabase-fixture";

const available = pgAvailable();
if (!available.ok && process.env.CI) test("PostgreSQL ist für die Nachrichtensuche eingerichtet", () => { throw new Error(available.reason); });
const CHAT = "111";
const QUESTION = "Wann war der Termin mit Müller?";
const VECTOR = JSON.parse(vec([1])) as number[];
const MODEL = "openai:text-embedding-3-small";
const quiet: Partial<PromptSources> = {
  agent: () => undefined, overrides: () => "", consultation: () => "",
  profile: async () => "", core: async () => "", memory: async () => "",
  knowledge: async () => "", claudeNotes: async () => "", memorySince: async () => "",
  now: () => new Date("2026-11-19T12:00:00Z"), timeZone: () => "UTC",
};
const section = (prompt: string) => prompt.split("\n\n---\n\n").find(part => part.startsWith("## SEMANTIC SEARCH RESULTS")) ?? "";
const opts = { userMessage: QUESTION, currentMessageId: "current", chatId: CHAT, agentName: "general", topicId: 7 };

describe.skipIf(!available.ok)("Nachrichtensuche gegen PostgreSQL", () => {
  let pg: PgServer;
  let service: SQL;
  let fake: ReturnType<typeof useFakeSupabase>;
  let mode: "edge" | "direct" | "legacy";
  let embedding: boolean;
  let embeddingCalls: number;
  const client = () => createClient(FAKE_SUPABASE_URL, "test-service-key");

  async function seed(content: string, options: { date?: string; topic?: number; chat?: string; vector?: boolean; metadata?: object } = {}) {
    const chat = options.chat ?? CHAT;
    const topic = options.topic ?? 7;
    const rows = await pg.admin.unsafe(
      "INSERT INTO public.messages (chat_id, role, content, created_at, topic_id, session_key, metadata, embedding, embedding_model) VALUES ($1, 'user', $2, $3::timestamptz, $4, $5, $6::text::jsonb, $7::vector, $8) RETURNING id",
      [chat, content, options.date ?? "2026-01-01T12:00:00Z", topic, sessionKeyFor(chat, topic),
        JSON.stringify({ topicId: topic, ...options.metadata }), options.vector ? vec([1]) : null, options.vector ? MODEL : null],
    );
    return String(rows[0].id);
  }
  async function recent(count = 10, vector = false) {
    for (let i = 0; i < count - 1; i++) await seed(`Jüngster Beitrag ${i}`, { date: `2026-11-18T12:${String(i).padStart(2, "0")}:00Z`, vector });
    return seed(QUESTION, { date: "2026-11-19T11:00:00Z", vector, metadata: { msgId: "current" } });
  }

  beforeAll(async () => {
    pg = await startPg();
    await pg.applySchema();
    service = await pg.connect("service_role");
  }, 60_000);
  afterAll(async () => { await pg?.close(); });
  beforeEach(async () => {
    await pg.admin.unsafe("TRUNCATE public.messages, public.memory, public.embedding_settings RESTART IDENTITY CASCADE");
    await pg.admin.unsafe("INSERT INTO public.embedding_settings (id, state, provider, model) VALUES (true, 'festgehalten', 'openai', 'text-embedding-3-small')");
    mode = "edge";
    embedding = false;
    embeddingCalls = 0;
    const rest = respondViaPg(service, FAKE_SUPABASE_URL);
    fake = useFakeSupabase({ respond: async request => {
      if (request.url.pathname === "/functions/v1/search-memory") {
        if (mode === "direct") return new Response("aus", { status: 503 });
        const body = JSON.parse(request.body);
        if (mode === "legacy") {
          // Alte Function ignoriert exclude_ids und min_terms und sucht den ganzen Text.
          const result = await client().from("messages").select("id,chat_id,role,content,created_at")
            .eq("chat_id", body.chat_id).ilike("content", containsPattern(body.query))
            .order("created_at", { ascending: false }).limit(body.limit);
          return Response.json(result.data);
        }
        return searchMemory.run({ body, db: client, background: () => false, embed: async () => {
          embeddingCalls++;
          return embedding ? { ok: true, vector: VECTOR, config: { provider: "openai", model: "text-embedding-3-small" } }
            : { ok: false, reason: "kein-zugang", message: "Test ohne Anbieter" };
        } });
      }
      return rest(request);
    } });
  });
  afterEach(() => fake?.restore());

  for (const path of ["edge", "direct", "legacy"] as const) {
    test(`${path}: wortgleiche ältere Frage außerhalb der letzten zehn, auch im Resume`, async () => {
      mode = path;
      await seed(QUESTION);
      await recent();
      const { fullPrompt, fallbackContext } = await buildPromptContext(opts, quiet);
      const resume = await buildResumePrompt({ ...opts, sinceMs: Date.parse("2026-11-18") }, quiet);
      for (const prompt of [fullPrompt, resume]) {
        const found = section(prompt);
        expect(found).toContain("Jan 1, 2026");
        expect(found).toContain(QUESTION);
        expect(found.match(/User:/g)).toHaveLength(1);
        expect(found).not.toContain("Nov 19, 2026");
        expect(found).not.toContain("Jüngster Beitrag");
      }
      expect(fallbackContext).toContain(section(fullPrompt));
      expect(fullPrompt.split(QUESTION)).toHaveLength(3); // ältere Suchstelle und aktuelle Frage
      expect(fallbackContext.split(QUESTION)).toHaveLength(2); // nur die ältere Suchstelle
    });
  }

  for (const path of ["edge", "direct"] as const) {
    test(`${path}: ohne Vektor findet die Frage den älteren Termin trotz Füllwörtern und vieler schwacher Treffer`, async () => {
      mode = path;
      const answer = "Der Termin mit Müller war am Dienstag um 14 Uhr.";
      await seed(answer);
      for (let i = 0; i < 60; i++) {
        await seed("Ein anderer Termin", { topic: 8, date: "2026-10-01" });
        await seed("Bitte nochmal sagen wann", { topic: 8, date: "2026-10-01" });
        await seed("Termin mit Müller als Meldung", { topic: 8, date: "2026-10-01", metadata: { display_only: true } });
        await seed("Termin mit Müller als Job-Bericht", { topic: 8, date: "2026-10-01", metadata: { job_report: { id: "test" } } });
      }
      await seed("Termin Müller aus anderem Chat", { chat: "999", date: "2026-11-01" });
      await recent();
      for (const userMessage of [QUESTION, "Kannst du mir bitte nochmal sagen ".repeat(20) + QUESTION]) {
        const { fullPrompt } = await buildPromptContext({ ...opts, userMessage }, quiet);
        expect(section(fullPrompt)).toContain(answer);
        expect(section(fullPrompt).match(/User:/g)).toHaveLength(1);
        expect(section(fullPrompt)).not.toContain("Meldung");
        expect(section(fullPrompt)).not.toContain("Job-Bericht");
        expect(section(fullPrompt)).not.toContain("anderem Chat");
      }
      const reads = fake.requests.filter(r => r.url.pathname === "/rest/v1/messages" && !r.url.searchParams.has("session_key"));
      expect(reads.length).toBeGreaterThan(0);
      for (const request of reads) {
        expect(request.url.searchParams.get("select")).toBe("id,chat_id,role,content,created_at,metadata");
        expect(request.url.searchParams.getAll("or")).toContain("(and(content.ilike.*Termin*,content.ilike.*Müller*))");
      }
    });

    test(`${path}: Kurztext bleibt wörtlich, auch beim geprüften Nachschlagen; Sonderzeichen sind maskiert`, async () => {
      mode = path;
      await seed("Die PIN steht auf dem Brief.");
      await seed("Wo ist VPN? Hier ist die Anleitung.");
      await seed("Code 50%_\\ ist wörtlich gemeint.");
      await seed("Code 500X ist etwas anderes.");
      for (const query of ["PIN", "VPN?", "50%_\\"]) {
        const hits = await getStore().messages.search(CHAT, query, 5);
        expect(hits).toHaveLength(1);
        expect(hits[0].content).toContain(query);
        expect(await searchChatChecked(client(), CHAT, query, 5)).toEqual(hits);
      }
    });

    test(`${path}: Treffer über mehrere Wörter mischen, meiste Wörter zuerst, dann neueste; höchstens fünf`, async () => {
      mode = path;
      await seed("Termin", { date: "2026-11-01" });
      await seed("Müller Termin", { date: "2026-02-01" });
      await seed("Termin Müller", { date: "2026-01-01" });
      const hits = await getStore().messages.search(CHAT, QUESTION, 5);
      expect(hits.map(hit => hit.content)).toEqual(["Müller Termin", "Termin Müller", "Termin"]);
      for (let i = 0; i < 10; i++) await seed(`Müller Termin ${i}`);
      expect(await getStore().messages.search(CHAT, QUESTION, 5)).toHaveLength(5);
    });
  }

  test("Vektorsuche enthält nur die eigene Frage: Function fällt nach dem Ausschluss auf Stichwörter zurück", async () => {
    embedding = true;
    await seed("Termin mit Müller war am Dienstag.");
    await recent(10, false);
    await pg.admin.unsafe("UPDATE public.messages SET embedding = $1::vector, embedding_model = $2 WHERE content = $3", [vec([1]), MODEL, QUESTION]);
    const { fullPrompt } = await buildPromptContext(opts, quiet);
    expect(section(fullPrompt)).toContain("Termin mit Müller war am Dienstag.");
    expect(section(fullPrompt)).not.toContain(QUESTION);
    expect(embeddingCalls).toBe(1);
  });

  test("Vektorsuche bei Übergabe: 30 Zeilen ohne Metadaten ausschließen, fünf ältere behalten", async () => {
    embedding = true;
    for (let i = 0; i < 5; i++) await seed(`Ältere Stelle ${i}: ${QUESTION}`, { vector: true });
    await recent(30, true);
    const { fullPrompt } = await buildPromptContext({ ...opts, handover: { fromLabel: "Claude Code", reason: "user", since: Date.parse("2026-11-18") } }, quiet);
    expect(section(fullPrompt).match(/Ältere Stelle/g)).toHaveLength(5);
    expect(section(fullPrompt)).not.toContain("Nov 18, 2026");
    expect(section(fullPrompt)).not.toContain("Nov 19, 2026");
    expect(section(fullPrompt)).not.toContain("Jüngster Beitrag");
  });
});
