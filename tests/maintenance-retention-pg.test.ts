/** Issue #579: echter Supabase-Client über den PG-Harness, ausschließlich Wegwerf-Daten. */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import type { SQL } from "bun";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { defaultMaintenanceConfig } from "../src/lib/maintenance/config";
import { MAINTENANCE_ITEMS } from "../src/lib/maintenance/items";
import { reportText, runMaintenance } from "../src/lib/maintenance/run";
import { pgAvailable, respondViaPg, startPg, vec, type PgServer } from "./pg-harness";
import { FAKE_SUPABASE_URL, useFakeSupabase, type FakeRequest } from "./supabase-fixture";
import { makeFixture, type Fixture } from "./maintenance-fixture";

const available = pgAvailable();
if (!available.ok && process.env.CI) test("PostgreSQL für Aufbewahrung muss in CI bereitstehen", () => { throw new Error(available.reason); });
const NOW = Date.parse("2026-11-19T12:00:00Z");
const CUTOFF = new Date(NOW - 90 * 86_400_000).toISOString();
const items = MAINTENANCE_ITEMS.filter(i => ["messages", "scheduled-tasks"].includes(i.id));

describe.skipIf(!available.ok)("Aufbewahrung gegen echtes PostgreSQL mit pgvector", () => {
  let pg: PgServer;
  let svc: SQL;
  let f: Fixture;
  let fake: ReturnType<typeof useFakeSupabase>;
  let intercept: (r: FakeRequest) => Promise<Response | undefined>;
  beforeAll(async () => {
    pg = await startPg(); await pg.applySchema(); svc = await pg.connect("service_role");
    await pg.admin.unsafe("INSERT INTO public.embedding_settings (id, state, provider, model) VALUES (true, 'festgehalten', 'openai', 'text-embedding-3-small')");
  }, 60_000);
  afterAll(async () => { await pg?.close(); });
  beforeEach(async () => {
    await pg.admin.unsafe("TRUNCATE public.message_chunks, public.messages, public.memory, public.scheduled_tasks, public.embedding_reindex_queue RESTART IDENTITY");
    f = makeFixture("linux"); f.deps.now = () => NOW;
    f.deps.env = { SUPABASE_URL: FAKE_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY: "nur-test-aufbewahrung" };
    intercept = async () => undefined;
    const forward = respondViaPg(svc, FAKE_SUPABASE_URL);
    fake = useFakeSupabase({ respond: async r => await intercept(r) ?? forward(r) });
    // Zugang muss aus deps.env kommen, nicht aus dem globalen Client oder process.env.
    process.env.SUPABASE_URL = "https://nicht-benutzen.invalid";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "nicht-benutzen";
  });
  afterEach(() => { fake?.restore(); f?.cleanup(); });
  const history = (value: string) => writeFileSync(join(f.root, "config/settings.json"), JSON.stringify({ retention: { history: value } }));
  const run = (dry = false) => runMaintenance(f.deps, defaultMaintenanceConfig(), dry, items);
  const count = async (table: string) => Number((await pg.admin.unsafe(`SELECT count(*) AS n FROM public.${table}`))[0].n);
  async function seed() {
    await pg.admin.unsafe("INSERT INTO public.messages (id, chat_id, role, content, created_at, embedding, embedding_model) SELECT n, 'test-chat', 'user', 'Erfundener Verlauf ' || n, $1::timestamptz - interval '1 millisecond', $2::vector, 'openai:text-embedding-3-small' FROM generate_series(1, 205) n", [CUTOFF, vec([1])]);
    await pg.admin.unsafe("INSERT INTO public.messages (id, chat_id, role, content, created_at) VALUES (206, 'test-chat', 'user', 'Am Stichtag', $1::timestamptz), (207, 'test-chat', 'user', 'Jung', $1::timestamptz + interval '1 day')", [CUTOFF]);
    await pg.admin.unsafe("INSERT INTO public.message_chunks (message_id, chat_id, chunk_index, content, embedding, embedding_model) SELECT id, chat_id, 0, 'Abschnitt', $1::vector, 'openai:text-embedding-3-small' FROM public.messages", [vec([1])]);
    await pg.admin.unsafe("INSERT INTO public.memory (type, content, created_at) VALUES ('fact', 'Erfundene Vorliebe', '2020-01-01'), ('goal', 'Erfundenes Ziel', '2020-01-01')");
    await pg.admin.unsafe("INSERT INTO public.embedding_reindex_queue (tab, row_id, seq) SELECT 'messages', id::text, id FROM public.messages");
    await pg.admin.unsafe("INSERT INTO public.embedding_reindex_queue (tab, row_id, seq) SELECT 'memory', id::text, id FROM public.memory");
    for (const status of ["pending", "running", "done", "failed", "cancelled"]) {
      await pg.admin.unsafe("INSERT INTO public.scheduled_tasks (chat_id, text, due_at, status, created_at, updated_at, recurrence) VALUES ('test-chat', $1, '2020-01-01', $1, '2020-01-01', $2::timestamptz - interval '1 day', NULL), ('test-chat', 'Wiederkehrend ' || $1, '2020-01-01', $1, '2020-01-01', $2::timestamptz - interval '1 day', 'daily 08:00')", [status, CUTOFF]);
    }
    await pg.admin.unsafe("INSERT INTO public.scheduled_tasks (chat_id, text, due_at, status, created_at, updated_at) VALUES ('test-chat', 'Am Stichtag', '2020-01-01', 'done', '2020-01-01', $1::timestamptz), ('test-chat', 'Kürzlich erledigt', '2020-01-01', 'failed', '2020-01-01', $1::timestamptz + interval '1 second')", [CUTOFF]);
  }
  test.each(["unlimited", "ungültig"])("%s: keine Abfrage oder Löschung, Fakten und Ziele bleiben", async choice => {
    await seed(); history(choice);
    expect((await run()).status).toBe("ok");
    expect(fake.requests).toEqual([]);
    expect(await count("messages")).toBe(207);
    expect(await count("message_chunks")).toBe(207);
    expect(await count("scheduled_tasks")).toBe(12);
    expect(await count("memory")).toBe(2);
  });
  test("90 Tage: Stapel, exakte Grenze, Kaskade, Vektoren, Warteschlange und unverändertes Gedächtnis", async () => {
    await seed(); history("90d");
    const before = [...await pg.admin.unsafe("SELECT * FROM public.memory ORDER BY id")];
    expect(Number((await pg.admin.unsafe("SELECT count(*) n FROM public.message_chunks WHERE embedding IS NOT NULL"))[0].n)).toBe(207);
    const r = await run();
    expect(r.status).toBe("ok");
    expect(r.items.map(i => i.count)).toEqual([205, 3]);
    expect(reportText(r)).toContain("Nachrichten: 205 gelöscht\n");
    expect([...await pg.admin.unsafe("SELECT id::int FROM public.messages ORDER BY id")]).toEqual([{ id: 206 }, { id: 207 }]);
    expect(await count("message_chunks")).toBe(2);
    expect(await count("embedding_reindex_queue")).toBe(4);
    expect([...await pg.admin.unsafe("SELECT * FROM public.memory ORDER BY id")]).toEqual(before);
    expect(await count("memory")).toBe(2);
    expect(await count("scheduled_tasks")).toBe(9);
    const deletes = fake.requests.filter(r => r.method === "DELETE" && r.url.pathname.endsWith("/messages"));
    expect(deletes).toHaveLength(3);
    for (const request of fake.requests) {
      if (request.method === "GET") expect(["id", "row_id"]).toContain(request.url.searchParams.get("select"));
      expect(request.url.origin).toBe(FAKE_SUPABASE_URL);
      expect(request.headers.get("apikey")).toBe("nur-test-aufbewahrung");
    }
  });
  test("Probelauf liest nur IDs und ändert keine Tabelle", async () => {
    await seed(); history("90d");
    expect((await run(true)).items.map(i => i.count)).toEqual([205, 3]);
    expect(fake.requests.every(r => r.method === "GET")).toBe(true);
    expect(await count("messages")).toBe(207);
    expect(await count("message_chunks")).toBe(207);
    expect(await count("embedding_reindex_queue")).toBe(209);
    expect(await count("scheduled_tasks")).toBe(12);
  });
  test("365 Tage: 90 Tage alter Verlauf bleibt", async () => {
    await seed(); history("365d");
    expect((await run()).items.map(i => i.count)).toEqual([0, 0]);
    expect(await count("messages")).toBe(207);
  });
  test.each(["messages", "embedding_reindex_queue"])("stille DELETE-Verweigerung bei %s ist Fehler", async table => {
    await seed(); history("90d");
    intercept = async r => r.method === "DELETE" && r.url.pathname.endsWith(`/${table}`) ? new Response(null, { status: 204 }) : undefined;
    const r = await run();
    expect(r.status).toBe("fehler");
    expect(r.items[0].count).toBe(0);
    expect(await count("messages")).toBe(207);
  });
  test("geänderte Aufgaben bleiben auch bei Änderung unmittelbar vor DELETE", async () => {
    await seed(); history("90d");
    let changed = false;
    intercept = async r => {
      if (!changed && r.method === "DELETE" && r.url.pathname.endsWith("/scheduled_tasks")) {
        changed = true;
        await pg.admin.unsafe("UPDATE public.scheduled_tasks SET status='pending' WHERE recurrence IS NULL AND status='done'");
      }
      return undefined;
    };
    const r = await run();
    expect(r.status).toBe("fehler"); // der Stapel wurde nicht vollständig entfernt
    expect(Number((await pg.admin.unsafe("SELECT count(*) n FROM public.scheduled_tasks WHERE text='done'"))[0].n)).toBe(1);
    expect(await count("memory")).toBe(2);
  });
});
