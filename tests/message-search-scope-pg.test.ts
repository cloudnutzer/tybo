/** Issue #829: ausschließlich erfundene Daten in einem Wegwerf-PostgreSQL. */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { SQL } from "bun";
import { readFile } from "node:fs/promises";
import { containsPattern } from "../supabase/functions/_shared/like-pattern";
import { messageTextQuery, MESSAGE_SEARCH_COLUMNS, rankMessageTextHits } from "../supabase/functions/_shared/message-search";
import { searchTerms } from "../supabase/functions/_shared/knowledge-terms";
import { pgAvailable, pgErrno, postgrestFetch, startPg, vec, type PgServer } from "./pg-harness";

const available = pgAvailable();
if (!available.ok && process.env.CI) test("PostgreSQL für Chatlisten vorhanden", () => { throw new Error(available.reason); });
const MODEL = "openai:text-embedding-3-small";
const migration = new URL("../db/migrations/20261125_message_search_scope.sql", import.meta.url);

describe.skipIf(!available.ok)("Chatlisten-RPCs gegen PostgreSQL", () => {
  let pg: PgServer;
  let svc: SQL;
  let db: SupabaseClient;
  beforeAll(async () => {
    pg = await startPg();
    await pg.applySchema();
    svc = await pg.connect("service_role");
    const fetchPg = postgrestFetch(svc);
    db = createClient("https://projekt.supabase.co", "test-key", { global: {
      fetch: ((url, init) => fetchPg(String(url), init)) as typeof fetch,
    } });
  }, 60_000);
  afterAll(async () => { await pg?.close(); });
  beforeEach(async () => {
    await pg.admin.unsafe("TRUNCATE public.messages CASCADE");
    await pg.admin.unsafe("DELETE FROM public.embedding_reindex");
    await pg.admin.unsafe("DELETE FROM public.embedding_settings");
    await pg.admin.unsafe("INSERT INTO public.embedding_settings (id, state, provider, model) VALUES (true, 'festgehalten', 'openai', 'text-embedding-3-small')");
  });

  async function seed(id: number, chat: string, content: string, meta = {}, vector: number[] | null = [1], date = "2026-01-01") {
    await pg.admin.unsafe("INSERT INTO public.messages (id, chat_id, topic_id, role, content, metadata, embedding, embedding_model, created_at) VALUES ($1, $2, 7, 'user', $3, $4::text::jsonb, $5::vector, $6, $7::timestamptz)",
      [id, chat, content, JSON.stringify(meta), vector ? vec(vector) : null, MODEL, date]);
  }
  const meaning = (ids: string[] | null, provider = "openai") => db.rpc("match_messages_in_chats_checked", {
    p_provider: provider, p_model: "text-embedding-3-small", query_embedding: JSON.parse(vec([1])),
    filter_chat_ids: ids, match_threshold: 0.5, match_count: 5,
  });
  const text = (ids: string[] | null, query: string, excludeIds: string[] = [], minTerms = 2) => db.rpc("search_messages_in_chats", {
    p_chat_ids: ids, p_terms: searchTerms(query), p_pattern: containsPattern(query),
    p_min_terms: minTerms, p_exclude_ids: excludeIds, p_limit: 5,
  });

  test("NULL und leere Listen liefern in beiden Suchen nichts", async () => {
    await seed(1, "111", "Index Suche");
    for (const ids of [null, []]) {
      expect(await meaning(ids)).toMatchObject({ error: null, data: [] });
      expect(await text(ids, "Index Suche")).toMatchObject({ error: null, data: [] });
    }
  });

  test("beide Vektorzweige filtern Chats, Modelle und Schwellen; Topic, Ausschnitt, keine Vektoren", async () => {
    await seed(1, "-100", "Index Suche ".repeat(1000));
    await seed(2, "111", "Nachricht unterhalb der Schwelle", {}, [0.4, Math.sqrt(0.84)]);
    await seed(3, "wa:111", "Fremd");
    await seed(4, "-999", "Fremd");
    await seed(5, "111", "Abschnitt statt Nachricht", {}, null);
    await seed(6, "111", "Nur Anzeige", { display_only: true }, null);
    await pg.admin.unsafe("INSERT INTO public.message_chunks (message_id, chat_id, chunk_index, content, embedding, embedding_model) VALUES (1, '-100', 0, 'Index Suche Abschnitt', $1::vector, $3), (5, '111', 0, 'Schwacher Abschnitt', $2::vector, $3), (6, '111', 0, 'Anzeige Abschnitt', $1::vector, $3), (3, 'wa:111', 0, 'Fremder Abschnitt', $1::vector, $3)", [vec([1]), vec([0.4, Math.sqrt(0.84)]), MODEL]);
    const result = await meaning(["111", "-100"]);
    expect(result.error).toBeNull();
    expect(result.data!.map((r: { id: number }) => Number(r.id))).toEqual([1, 5]);
    for (const row of result.data!) {
      expect(Number(row.topic_id)).toBe(7);
      expect(row.content.length).toBeLessThanOrEqual(8000);
      expect(row).not.toHaveProperty("embedding");
    }
    expect(result.data![0].content_length).toBe(12000);
    expect(result.data![1].similarity).toBeCloseTo(0.4, 6);
    expect((await meaning(["111"])).data!.map((r: { id: number }) => Number(r.id))).toEqual([5]);
    expect((await meaning(["111", "-100"], "gemini")).data).toEqual([]);
    await pg.admin.unsafe("INSERT INTO public.embedding_reindex (id, run_id, provider, model, write_after) VALUES (true, gen_random_uuid(), 'gemini', 'gemini-embedding-2', now())");
    expect((await meaning(["111", "-100"])).data).toEqual([]);
  });

  test("mehr als 50 jüngere Zweier-Treffer verdrängen den älteren Dreier-Treffer nicht", async () => {
    await seed(1, "-100", "Index Suche Reparatur");
    await pg.admin.unsafe("INSERT INTO public.messages (id, chat_id, role, content, created_at) SELECT i + 10, '111', 'user', 'Index Suche ' || i, '2026-11-01'::timestamptz FROM generate_series(1, 70) i");
    const result = await text(["111", "-100"], "Index Suche Reparatur");
    expect(result.error).toBeNull();
    expect(result.data).toHaveLength(5);
    expect(Number(result.data![0].id)).toBe(1);
  });

  test("Stichwort-Parität mit einem Chat: Paare, Meldungen, Job-Berichte, Ausschlüsse und Kurztext", async () => {
    await seed(1, "111", "Index Suche Reparatur", {}, null, "2026-01-01");
    await seed(2, "111", "Index Suche", { topicId: 7 }, null, "2026-01-02");
    await seed(3, "111", "Index allein", {}, null, "2026-01-03");
    await seed(4, "111", "Index Suche Reparatur", { display_only: true });
    await seed(5, "111", "Index Suche Reparatur", { job_report: {} });
    await seed(6, "111", "PIN VPN? 50%_\\", {}, null);
    await seed(7, "111", "500X", {}, null);
    await seed(8, "-999", "Index Suche Reparatur");
    for (const query of ["Index Suche Reparatur", "PIN", "VPN?", "50%_\\"]) {
      for (const minTerms of [1, 2] as const) {
        const options = { excludeIds: ["1"], minTerms };
        const old = await messageTextQuery(db.from("messages").select(MESSAGE_SEARCH_COLUMNS).eq("chat_id", "111"), query, 5, options);
        const result = await text(["111"], query, options.excludeIds, minTerms);
        expect(result.error).toBeNull();
        expect(result.data!.map((r: { id: number }) => String(r.id))).toEqual(rankMessageTextHits(old.data ?? [], query, 5, options).map(r => String(r.id)));
        expect(result.data!.length).toBeGreaterThan(0);
      }
    }
  });

  test("Migration wiederholbar, SECURITY INVOKER und nur service_role darf ausführen", async () => {
    await pg.admin.unsafe(await readFile(migration, "utf8"));
    const rows = await pg.admin.unsafe("SELECT proname, prosecdef, has_function_privilege('service_role', oid, 'EXECUTE') AS svc, has_function_privilege('anon', oid, 'EXECUTE') AS anon, has_function_privilege('authenticated', oid, 'EXECUTE') AS authenticated FROM pg_proc WHERE proname IN ('match_messages_in_chats_checked', 'search_messages_in_chats')");
    expect(rows).toHaveLength(2);
    for (const row of rows) expect(row).toMatchObject({ prosecdef: false, svc: true, anon: false, authenticated: false });
    const anon = await pg.connect("anon");
    expect(await pgErrno(() => anon.unsafe("SELECT * FROM public.search_messages_in_chats()"))).toBe("42501");
    // Die Schemaprobe scheitert bereits am Argument, bevor irgendein Inhalt gelesen wird.
    expect(await pgErrno(() => svc.unsafe("SELECT * FROM public.match_messages_in_chats_checked('probe', 'probe', 'tybo-schemaprobe'::vector)"))).toBe("22P02");
    expect(await pgErrno(() => svc.unsafe("SELECT * FROM public.search_messages_in_chats('tybo-schemaprobe'::text[])"))).toBe("22P02");
  });
});
