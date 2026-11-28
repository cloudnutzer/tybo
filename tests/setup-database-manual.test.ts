/** Issue #573: manuelle Einrichtung gegen PostgREST-Attrappen, ohne Netz. */
import { afterAll, describe, expect, test } from "bun:test";
import { sessionKeyFor } from "../src/lib/store/message-rules";
import type { SchemaFileName } from "../src/lib/schema-probe";
import { reportProviders, BlockedInReportError } from "../src/setup/checks/report";
import type { HttpFetch, HttpRequest } from "../src/setup/context";
import { createProviders } from "../src/setup/providers";
import { databaseStep } from "../src/setup/steps/database";
import { MESSAGE_PROBE_PREFIX, SCHEMA_SQL_GUIDE } from "../src/setup/supabase-manual";
import { SCHEMA_FILES } from "../src/setup/supabase-schema";
import { fakeDb, fakeFetch } from "./schema-probe-fixture";
import { cleanup, fakeProviders, fakeRun, makeCtx, SELF_DB_URL } from "./setup-fixture";
import { runWith, scripted } from "./setup-terminal-fixture";

afterAll(cleanup);
const KEY = "sb_secret_manuelle-probe-erfunden";
const VALUES = { DB_BACKEND: "supabase", SUPABASE_URL: SELF_DB_URL, SUPABASE_SERVICE_ROLE_KEY: KEY };
const MESSAGE_ID = 42;
const QUEUE = `/embedding_reindex_queue?tab=eq.messages&row_id=eq.${MESSAGE_ID}`;

function net(without: SchemaFileName[] = []) {
  const db = fakeDb(without);
  const schema = fakeFetch(db);
  const calls: { path: string; request: HttpRequest }[] = [];
  const fetch: HttpFetch = async (url, request = {}) => {
    const path = url.slice(`${SELF_DB_URL}/rest/v1`.length);
    calls.push({ path, request });
    if (path.startsWith("/embedding_reindex_queue?") && path.includes("row_id=")) return Response.json([]);
    if (request.method === "POST" || request.method === "DELETE") {
      return Response.json([{ id: path.startsWith("/memory") ? 41 : MESSAGE_ID }]);
    }
    // Die Leseprobe liest eine Zeile, die Schemaprobe keine. Beide benötigen
    // dieselben Tabellenrechte; das Grundschema hat seine Rechte schon.
    return schema(url.replace("&limit=1", "&limit=0"), { headers: request.headers ?? {}, signal: request.signal ?? AbortSignal.timeout(1000) });
  };
  const providers = createProviders({ fetch, run: fakeRun(), subprocessEnv: () => ({}) });
  return { db, calls, fetch, providers };
}

describe("manueller Verbindungstest", () => {
  test("Terminal zeigt beim Grundschema den vollständigen ersten Dateinamen und die Reparatur", async () => {
    const n = net(SCHEMA_FILES.filter(f => f !== "db/schema.sql" && !f.endsWith("20261021_base_grants.sql")));
    const ctx = await makeCtx({ overrides: { providers: n.providers } });
    const input = scripted(["3", SELF_DB_URL, KEY, "", "ü"]);
    const result = await runWith({ mode: "step", step: "datenbank" }, ctx, input);
    expect(input.left()).toBe(0);
    const line = result.lines.find(l => l.includes("Verbindungstest: fehlgeschlagen"));
    expect(line).toContain("db/migrations/2026-07-02-fable-topics-memory.sql");
    expect(line).toContain("ab dieser Datei alle späteren");
    expect(line).toContain(SCHEMA_SQL_GUIDE);
    expect(result.out).not.toContain(KEY);
    expect(n.calls.every(c => !c.request.method)).toBe(true);
  });

  test("nur Grundschema: fail mit erster fehlender Datei, keine einzige Schreibanfrage", async () => {
    const missing = SCHEMA_FILES.filter(f => f !== "db/schema.sql" && !f.endsWith("20261021_base_grants.sql"));
    const n = net(missing);
    const ctx = await makeCtx({ overrides: { providers: n.providers } });
    const result = await databaseStep.test!(VALUES, ctx);
    expect(result.ok).toBe(false);
    expect(result.message).toContain(`${missing.length} Dateien`);
    expect(result.message).toContain(missing[0]);
    expect(result.message).toContain("ab dieser Datei alle späteren");
    expect(result.message).toContain(SCHEMA_SQL_GUIDE);
    expect(result.message).toContain("SQL-Editor");
    expect(result.message).not.toContain("tybo setup datenbank");
    expect(result.message).not.toContain("permission denied");
    expect(result.message).not.toContain(KEY);
    expect(result.message.length).toBeLessThanOrEqual(300);
    expect(n.calls[0].path).toBe("/messages?select=id&limit=1");
    expect(n.calls.every(c => !c.request.method || c.request.method === "GET")).toBe(true);
  });

  test("einzelne fehlende Migration nennt ihre Datei und stoppt vor memory", async () => {
    const file = "db/migrations/20261017_scheduled_tasks.sql";
    const n = net([file]);
    const result = await databaseStep.test!(VALUES, await makeCtx({ overrides: { providers: n.providers } }));
    expect(result.ok).toBe(false);
    expect(result.message).toContain(file);
    expect(n.calls.every(c => !c.request.method)).toBe(true);
  });

  test("vollständig: lesen, alle Schemaproben, memory, Nachricht und gezielte Bereinigung", async () => {
    const n = net();
    const result = await databaseStep.test!(VALUES, await makeCtx({ overrides: { providers: n.providers } }));
    expect(result.ok).toBe(true);
    expect(result.message).toContain("Nachrichten-Schreibprobe bestanden");
    const firstWrite = n.calls.findIndex(c => c.request.method === "POST");
    expect(firstWrite).toBeGreaterThan(1);
    expect(n.calls.slice(1, firstWrite).some(c => c.path.includes("select=topic_id,session_key"))).toBe(true);
    expect(n.calls.slice(0, firstWrite).every(c => !c.request.method)).toBe(true);
    expect(n.calls.slice(firstWrite).map(c => `${c.request.method ?? "GET"} ${c.path}`)).toEqual([
      "POST /memory", "DELETE /memory?id=eq.41", "POST /messages", `DELETE /messages?id=eq.${MESSAGE_ID}`,
      `DELETE ${QUEUE}`, `GET ${QUEUE}&select=row_id&limit=1`,
    ]);
    const insert = n.calls.find(c => c.path === "/messages")!.request;
    const body = JSON.parse(String(insert.body));
    expect(body).toMatchObject({ role: "user", content: MESSAGE_PROBE_PREFIX, topic_id: null, metadata: { display_only: true } });
    expect(body.chat_id).toStartWith("tybo-setup-probe:");
    expect(body.session_key).toBe(sessionKeyFor(body.chat_id));
    expect(insert.headers).toMatchObject({ apikey: KEY, Prefer: "return=representation" });
    expect(insert.headers!.Authorization).toBeUndefined();
  });

  test("nicht prüfbare Funktion: nur Hinweis, Schreibproben bleiben möglich", async () => {
    const n = net();
    n.db.noExecute.add("knowledge_context");
    const result = await databaseStep.test!(VALUES, await makeCtx({ overrides: { providers: n.providers } }));
    expect(result.ok).toBe(true);
    expect(result.message).toContain("Hinweis: Schema nicht vollständig prüfbar");
    expect(result.message).not.toContain("Der Datenbank fehlen");
    expect(result.message).not.toContain(".sql");
    expect(n.calls.some(c => c.path === "/messages" && c.request.method === "POST")).toBe(true);
  });

  test("fehlgeschlagene memory-Probe verhindert die zusätzliche Nachricht", async () => {
    const p = fakeProviders({ supabaseWriteProbe: { ok: false, message: "memory gesperrt" } });
    const result = await databaseStep.test!(VALUES, await makeCtx({ overrides: { providers: p } }));
    expect(result.ok).toBe(false);
    expect(p.calls.map(c => c.method)).toEqual(["supabaseQuery", "supabaseSchemaProbe", "supabaseWriteProbe"]);
  });

  test("gespeicherter eigener Server nutzt dieselben zusätzlichen Prüfungen", async () => {
    const ctx = await makeCtx({ env: `SUPABASE_URL=${SELF_DB_URL}\nSUPABASE_SERVICE_ROLE_KEY=${KEY}\n` });
    expect((await databaseStep.test!({}, ctx)).ok).toBe(true);
    expect(ctx.providers.calls.map(c => c.method)).toEqual(["supabaseQuery", "supabaseSchemaProbe", "supabaseWriteProbe", "supabaseMessageWriteProbe"]);
  });
});

describe("Nachrichten-Schreibprobe: unsichere Antworten", () => {
  async function probe(answer: HttpFetch) {
    return createProviders({ fetch: answer, run: fakeRun() }).supabaseMessageWriteProbe(SELF_DB_URL, KEY);
  }

  test("fehlende oder mehrdeutige id: kein DELETE und eindeutiger Hinweis auf den eigenen Chat", async () => {
    for (const data of [[], [{}], [{ id: -1 }], [{ id: "abc" }], [{ id: Number.MAX_SAFE_INTEGER + 1 }], [{ id: 1 }, { id: 2 }]]) {
      const requests: HttpRequest[] = [];
      const result = await probe(async (_url, request = {}) => { requests.push(request); return Response.json(data); });
      expect(result.ok).toBe(false);
      expect(requests).toHaveLength(1);
      const body = JSON.parse(String(requests[0].body));
      expect(result.message).toContain(body.chat_id);
      expect(result.message).toContain("keine id");
    }
  });

  test("DELETE muss genau die zurückgegebene id bestätigen; nie fremde oder pauschale Löschungen", async () => {
    for (const data of [[], [{ id: 43 }], null]) {
      const paths: string[] = [];
      const result = await probe(async (url, request) => {
        paths.push(url);
        return Response.json(request?.method === "POST" ? [{ id: "42" }] : data);
      });
      expect(result.ok).toBe(false);
      expect(result.message).toContain("Löschen der Testnachricht (id 42) nicht bestätigt");
      expect(paths).toEqual([`${SELF_DB_URL}/rest/v1/messages`, `${SELF_DB_URL}/rest/v1/messages?id=eq.42`]);
    }
  });

  test("HTTP-Fehler und Netzabbruch beim Schreiben oder Löschen geben keinen Anbietertext weiter", async () => {
    for (const stage of ["POST", "DELETE"]) for (const failure of ["http", "net"]) {
      const result = await probe(async (_url, request) => {
        if (request?.method === stage) {
          if (failure === "net") throw new Error(`geheimer Anbietertext ${KEY}`);
          return new Response(`geheimer Anbietertext ${KEY}`, { status: 403 });
        }
        return Response.json([{ id: MESSAGE_ID }]);
      });
      expect(result.ok).toBe(false);
      expect(result.message).not.toContain(KEY);
      expect(result.message).not.toContain("geheimer Anbietertext");
      if (stage === "DELETE" || failure === "net") expect(result.message).toContain("von Hand löschen");
    }
  });

  test("Queue-DELETE ohne Wirkung oder ohne lesbare Bestätigung meldet den Rest", async () => {
    for (const response of [() => Response.json([{ row_id: "42" }]), () => Response.json({}), () => new Response("", { status: 403 })]) {
      const result = await probe(async (url, request) => {
        if (url.includes("embedding_reindex_queue")) return request?.method === "DELETE" ? Response.json([]) : response();
        return Response.json([{ id: MESSAGE_ID }]);
      });
      expect(result.ok).toBe(false);
      expect(result.message).toContain("Suchwarteschlange nicht bestätigt");
      expect(result.message).toContain("tab=messages und row_id=42");
    }
  });

  test("Fehler beim Entfernen der Queue wird ebenfalls gemeldet", async () => {
    for (const failure of ["http", "net"]) {
      const result = await probe(async url => {
        if (url.includes("embedding_reindex_queue")) {
          if (failure === "net") throw new Error(KEY);
          return new Response(KEY, { status: 500 });
        }
        return Response.json([{ id: MESSAGE_ID }]);
      });
      expect(result.ok).toBe(false);
      expect(result.message).toContain("Testnachricht gelöscht");
      expect(result.message).toContain("row_id=42");
      expect(result.message).not.toContain(KEY);
    }
  });
});

test("tybo pruefen: Schemaprobe zwischengespeichert, jede schreibende Probe gesperrt", async () => {
  const original = fakeProviders();
  const providers = reportProviders(original);
  await providers.supabaseSchemaProbe(SELF_DB_URL, KEY);
  await providers.supabaseSchemaProbe(SELF_DB_URL, KEY);
  expect(original.calls.map(c => c.method)).toEqual(["supabaseSchemaProbe"]);
  await expect(providers.supabaseWriteProbe(SELF_DB_URL, KEY)).rejects.toBeInstanceOf(BlockedInReportError);
  await expect(providers.supabaseMessageWriteProbe(SELF_DB_URL, KEY)).rejects.toBeInstanceOf(BlockedInReportError);
  expect(original.calls.map(c => c.method)).toEqual(["supabaseSchemaProbe"]);
});
