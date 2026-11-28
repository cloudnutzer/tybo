/** Issue #573: echte Trigger und Löschkaskade, nur im Wegwerf-Postgres. */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { SQL } from "bun";
import { createProviders } from "../src/setup/providers";
import type { HttpFetch } from "../src/setup/context";
import { pgAvailable, postgrestFetch, startPg, type PgServer } from "./pg-harness";

const available = pgAvailable();
if (!available.ok && process.env.CI) {
  test("Test-Postgres ist in der CI verfügbar", () => { throw new Error(available.reason); });
}

describe.skipIf(!available.ok)("Nachrichten-Probe mit echtem SQL", () => {
  let pg: PgServer;
  let service: SQL;
  beforeAll(async () => {
    pg = await startPg({ defaultGrants: "keine" });
    await pg.applySchema();
    service = await pg.connect("service_role");
  }, 120_000);
  afterAll(async () => { await pg?.close(); });

  for (const active of [false, true]) {
    test(`keine Reste in messages, message_chunks oder embedding_reindex_queue (Umstellung ${active ? "läuft" : "aus"})`, async () => {
      if (active) {
        const [row] = await service.unsafe("SELECT public.embedding_reindex_start('gemini', 'gemini-embedding-2') AS result");
        expect(row.result.state).toBe("umstellung");
      }
      const base = "https://datenbank.example";
      const rest = postgrestFetch(service, base);
      let id: string | undefined;
      let queueCount: number | undefined;
      const fetch: HttpFetch = async (url, request) => {
        const res = await rest(url, request);
        if (request?.method === "POST") {
          expect(res.ok).toBe(true);
          const rows = await res.clone().json() as { id: number }[];
          id = String(rows[0].id);
          const [count] = await pg.admin.unsafe("SELECT count(*)::int AS n FROM public.embedding_reindex_queue WHERE tab = 'messages' AND row_id = $1", [id]);
          queueCount = count.n;
          expect((await pg.admin.unsafe("SELECT 1 FROM public.message_chunks WHERE message_id = $1", [id]))).toHaveLength(0);
          // Auch ein zwischenzeitlich angelegter Abschnitt muss mit der
          // Nachricht verschwinden; die Probe selbst legt keinen an.
          await service.unsafe("INSERT INTO public.message_chunks (message_id, chat_id, chunk_index, content) SELECT id, chat_id, 0, content FROM public.messages WHERE id = $1", [id]);
        }
        return res;
      };
      const providers = createProviders({ fetch, run: async () => { throw new Error("Keine Befehle in diesem Test"); } });
      const result = await providers.supabaseMessageWriteProbe(base, "sb_secret_sql-attrappe");
      expect(result).toMatchObject({ ok: true });
      expect(id).toBeDefined();
      expect(queueCount).toBe(active ? 1 : 0);
      expect(await pg.admin.unsafe("SELECT 1 FROM public.messages WHERE id = $1", [id!])).toHaveLength(0);
      expect(await pg.admin.unsafe("SELECT 1 FROM public.message_chunks WHERE message_id = $1", [id!])).toHaveLength(0);
      expect(await pg.admin.unsafe("SELECT 1 FROM public.embedding_reindex_queue WHERE tab = 'messages' AND row_id = $1", [id!])).toHaveLength(0);
    });
  }
});
