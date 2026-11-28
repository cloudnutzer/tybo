import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { stripOuterTransaction } from "../src/setup/supabase-schema";
import { pgAvailable, pgErrno, startPg, type PgServer } from "./pg-harness";

const available = pgAvailable();
if (!available.ok && process.env.CI) test("PostgreSQL für Nachrichtenkennungen eingerichtet", () => { throw new Error(available.reason); });

describe.skipIf(!available.ok)("Nachrichtenkennungen in Wegwerf-PostgreSQL", () => {
  let pg: PgServer;
  let migration: string;
  beforeAll(async () => {
    pg = await startPg({ defaultGrants: "keine" });
    await pg.applySchema("20261031_memory_facts_search.sql");
    migration = stripOuterTransaction(await readFile(join(import.meta.dir, "../db/migrations/20261119_message_identity.sql"), "utf8"));
  }, 60_000);
  afterAll(async () => { await pg?.close(); });
  beforeEach(async () => {
    await pg.admin.unsafe("DROP INDEX IF EXISTS public.messages_chat_msg_id_unique; TRUNCATE public.messages RESTART IDENTITY CASCADE");
  });
  const apply = () => pg.admin.begin(tx => tx.unsafe(migration));
  const insert = (chat: string, metadata: object, content = "Test") => pg.admin.unsafe(
    "INSERT INTO public.messages(chat_id,role,content,metadata) VALUES($1,'user',$2,$3::text::jsonb)", [chat, content, JSON.stringify(metadata)]);

  test("alte Dubletten ohne Textverlust bereinigt, Migration wiederholbar, Teilindex und Rechte", async () => {
    await insert("42", { msgId: "gleich" }, "früh"); await insert("42", { msgId: "gleich" }, "spät");
    await insert("42", {}); await insert("42", {}); await insert("42", { msgId: "" });
    await apply(); await apply();
    const rows = await pg.admin.unsafe("SELECT content, metadata FROM public.messages ORDER BY id");
    expect(rows).toHaveLength(5);
    expect(rows[0].metadata).toEqual({ msgId: "gleich" });
    expect(rows[1]).toEqual({ content: "spät", metadata: { duplicate_msgId: "gleich" } });
    const service = await pg.connect("service_role");
    expect((await service.unsafe("SELECT public.message_identity_ready() AS ready"))[0].ready).toBe(true);
    for (const role of ["anon", "authenticated"]) {
      const client = await pg.connect(role);
      // Direkt awaited: expect(<Bun-SQL-Abfrage>).rejects schickt die Abfrage unter Bun 1.3.10 (CI) nie ab,
      // der Test läuft ins Zeitlimit und der ganze Testlauf endet danach nicht mehr (#744, #746)
      expect(await pgErrno(() => client.unsafe("SELECT public.message_identity_ready()"))).toBe("42501");
    }
    await insert("43", { msgId: "gleich" });
    await insert("42", {}); await insert("42", { msgId: null }); await insert("42", { msgId: "" });
    try { await insert("42", { msgId: "gleich" }); throw new Error("Dubletten zugelassen"); }
    catch (error) { expect((error as { errno?: string }).errno).toBe("23505"); }
  });

  test("zwei unabhängige Schreiber: gleiche Kennung im selben Chat ergibt nur eine Zeile", async () => {
    await apply();
    const a = await pg.connect("service_role"), b = await pg.connect("service_role");
    const sql = "INSERT INTO public.messages(chat_id,role,content,metadata) VALUES('42','user','Test','{\"msgId\":\"rennen\"}')";
    const results = await Promise.allSettled([a.unsafe(sql), b.unsafe(sql)]);
    expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
    expect((await pg.admin.unsafe("SELECT count(*)::int AS count FROM public.messages"))[0].count).toBe(1);
  });
});
