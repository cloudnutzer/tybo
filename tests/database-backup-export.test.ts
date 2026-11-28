import { afterAll, expect, test } from "bun:test";
import { appendFile, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { BACKUP_TABLES } from "../src/setup/backup/tables";
import { runTybo } from "../scripts/tybo";
import { backupHarness, type Row } from "./database-backup-fixture";
import { cleanup } from "./setup-fixture";

afterAll(cleanup);
const rowsOf = async (dir: string, table: string): Promise<Row[]> => (await readFile(join(dir, "tabellen", `${table}.jsonl`), "utf8")).trim().split("\n").filter(Boolean).map(l => JSON.parse(l));
const complete = (dir: string) => stat(join(dir, "sicherung.txt")).then(() => true, () => false);

async function sqlSources(): Promise<string[]> {
  const db = join(import.meta.dir, "..", "db");
  const files = [join(db, "schema.sql"), ...(await readdir(join(db, "migrations"))).filter(n => n.endsWith(".sql")).map(n => join(db, "migrations", n))];
  return Promise.all(files.map(async file => (await readFile(file, "utf8")).replace(/--[^\n]*/g, "")));
}

test("Tabellenliste entspricht allen CREATE TABLE aus Schema und Migrationen", async () => {
  const tables = new Set<string>();
  for (const sql of await sqlSources()) {
    for (const m of sql.matchAll(/create\s+table\s+(?:if\s+not\s+exists\s+)?(?:public\.)?(\w+)\s*\(/gi)) tables.add(m[1]);
  }
  expect(BACKUP_TABLES.map(t => t.name).sort()).toEqual([...tables].sort());
  expect(tables.size).toBe(14);
});

test("explizite Spaltenlisten lassen außer embedding keine SQL-Spalte weg; Schlüssel passen zum Schema", async () => {
  const columns = new Map<string, Set<string>>();
  const keys = new Map<string, string[]>();
  for (const sql of await sqlSources()) {
    for (const m of sql.matchAll(/create\s+table\s+(?:if\s+not\s+exists\s+)?(?:public\.)?(\w+)\s*\(([\s\S]*?)\n\);/gi)) {
      const set = columns.get(m[1]) ?? new Set<string>();
      for (const line of m[2].split("\n")) {
        const column = /^\s*(\w+)\s+\w+/.exec(line)?.[1];
        if (column && !["constraint", "primary", "unique", "check", "foreign"].includes(column.toLowerCase())) {
          set.add(column);
          if (/primary key/i.test(line)) keys.set(m[1], [column]);
        }
      }
      const composite = /primary\s+key\s*\(([^)]+)\)/i.exec(m[2]);
      if (composite) keys.set(m[1], composite[1].split(",").map(k => k.trim()));
      columns.set(m[1], set);
    }
    for (const m of sql.matchAll(/alter\s+table\s+(?:public\.)?(\w+)\s+add\s+column\s+(?:if\s+not\s+exists\s+)?(\w+)/gi)) {
      const set = columns.get(m[1]) ?? new Set<string>();
      set.add(m[2]); columns.set(m[1], set);
    }
  }
  // Diese Migration legt embedding_model über dynamisches SQL an.
  for (const name of ["messages", "memory", "assets", "knowledge"]) columns.get(name)!.add("embedding_model");
  for (const table of BACKUP_TABLES) {
    expect(table.key).toEqual(keys.get(table.name)!);
    if (table.columns) expect(table.columns.split(",").sort()).toEqual([...columns.get(table.name)!].filter(c => c !== "embedding").sort());
  }
});

test("leere Tabellen erzeugen 14 leere JSONL-Dateien, nur lesende REST-Aufrufe, keine Docker-Befehle", async () => {
  const h = await backupHarness();
  expect(await h.run()).toBe(0);
  expect(await complete(h.dir)).toBe(true);
  for (const table of BACKUP_TABLES) {
    expect(await rowsOf(h.dir, table.name)).toEqual([]);
    expect((await stat(join(h.dir, "tabellen", `${table.name}.jsonl`))).mode & 0o777).toBe(0o600);
  }
  expect((await stat(h.dir)).mode & 0o777).toBe(0o700);
  expect(h.ctx.run.calls).toEqual([]);
  expect(h.calls.every(c => c.request?.method === "GET")).toBe(true);
  expect(h.out.at(-1)).toContain(".env");
});

test("mehrere gekürzte Seiten, neue Zeilen vor und hinter dem Cursor, Löschung einer schon gelesenen Zeile: jede Anfangszeile genau einmal", async () => {
  const h = await backupHarness({ assets: ["b", "d", "f", "h", "j"].map(id => ({ id, storage_path: `${id}.jpg` })) });
  let changed = false;
  h.before(url => {
    if (url.pathname.endsWith("/assets") && url.searchParams.getAll("id").some(v => v.startsWith("gt.")) && !changed) {
      changed = true;
      h.data.assets = h.data.assets.filter(r => r.id !== "b");
      h.data.assets.push({ id: "a", storage_path: "a.jpg" }, { id: "e", storage_path: "e.jpg" }, { id: "z", storage_path: "z.jpg" });
    }
  });
  expect(await h.run()).toBe(0);
  const ids = (await rowsOf(h.dir, "assets")).map(r => r.id);
  expect(ids).toEqual(["b", "d", "e", "f", "h", "j"]);
  expect(new Set(ids).size).toBe(ids.length);
  const pages = h.calls.filter(c => c.url.pathname.endsWith("/assets") && c.url.searchParams.get("order") === "id.asc");
  expect(pages.length).toBe(4); // einschließlich leerer Schlussseite
  expect(pages.every(p => !p.url.searchParams.has("offset"))).toBe(true);
});

for (const { table, key, values } of [
  { table: "knowledge", key: "id", values: [
    "10000000-0000-4000-8000-000000000001",
    "10000000-0000-4000-8000-000000000002",
    "10000000-0000-4000-8000-000000000003",
  ] },
  { table: "node_heartbeat", key: "node_id", values: ['a,("x")\\', 'b,("y")\\', 'c,("z")\\'] },
]) {
  test(`${table}: einfacher Filter überträgt UUID- oder Textschlüssel wörtlich über mehrere Seiten`, async () => {
    const rows = values.map(value => ({ [key]: value }));
    const h = await backupHarness({ [table]: rows });
    expect(await h.run()).toBe(0);
    expect(await rowsOf(h.dir, table)).toEqual(rows);
    const pages = h.calls.filter(c => c.url.pathname.endsWith(`/${table}`) && c.url.searchParams.get("order") === `${key}.asc`);
    expect(pages.map(p => p.url.searchParams.getAll(key))).toEqual([
      [`lte.${values[2]}`],
      [`lte.${values[2]}`, `gt.${values[1]}`],
      [`lte.${values[2]}`, `gt.${values[2]}`],
    ]);
  });
}

test("zusammengesetzte, boolesche und Text-Schlüssel mit PostgREST-Sonderzeichen", async () => {
  const data = {
    embedding_reindex_progress: [{ run_id: "a", tab: "assets" }, { run_id: "a", tab: "memory" }, { run_id: "b", tab: "assets" }],
    embedding_reindex_queue: [{ tab: "assets", row_id: '1,("x")\\' }, { tab: "assets", row_id: "2" }, { tab: "memory", row_id: "1" }],
    embedding_settings: [{ id: true }], embedding_reindex: [{ id: true }],
    node_heartbeat: [{ node_id: 'a,("x")' }, { node_id: "b" }, { node_id: "c" }],
  };
  const h = await backupHarness(data);
  expect(await h.run()).toBe(0);
  for (const [table, rows] of Object.entries(data)) expect(await rowsOf(h.dir, table)).toEqual(rows);
});

test("keine Vektoren angefordert oder gespeichert, alle übrigen Felder bleiben", async () => {
  const h = await backupHarness({ messages: [{ id: 1, content: "Text", embedding: "[0.1,0.2]", embedding_model: "test" }] });
  expect(await h.run()).toBe(0);
  expect(await rowsOf(h.dir, "messages")).toEqual([{ id: 1, content: "Text", embedding_model: "test" }]);
  for (const table of BACKUP_TABLES.filter(t => t.columns)) expect(table.columns!.split(",")).not.toContain("embedding");
  expect(await readFile(join(h.dir, "sicherung.txt"), "utf8")).toContain("Vektoren: embedding ausgelassen");
});

test("Fehler mitten im Lauf, unbestätigte halbe Zeile, Fortsetzen ohne doppelte Zeilen", async () => {
  const h = await backupHarness({ messages: [1, 2, 3, 4, 5].map(id => ({ id, content: `Zeile ${id}` })) });
  h.before(url => {
    if (url.pathname.endsWith("/messages") && url.searchParams.getAll("id").some(v => v.startsWith("gt."))) throw new Error(h.env.SUPABASE_SERVICE_ROLE_KEY);
  });
  expect(await h.run()).toBe(1);
  expect(await complete(h.dir)).toBe(false);
  expect(await rowsOf(h.dir, "messages")).toHaveLength(2);
  await appendFile(join(h.dir, "tabellen", "messages.jsonl"), '{"id":3,"content":"noch nicht bestätigt"}\n{"id":4,"cont');
  h.before(() => {});
  expect(await h.run(["sichern", "--fortsetzen", h.dir])).toBe(0);
  expect((await rowsOf(h.dir, "messages")).map(r => r.id)).toEqual([1, 2, 3, 4, 5]);
  expect(await complete(h.dir)).toBe(true);
  expect(h.out.join("\n") + h.err.join("\n")).not.toContain(h.env.SUPABASE_SERVICE_ROLE_KEY);
});

test("Abbruch und fehlende Berechtigung hinterlassen kein vollständig markiertes Ergebnis", async () => {
  const h = await backupHarness({ messages: [{ id: 1 }] });
  const controller = new AbortController();
  h.before(url => { if (url.searchParams.get("order") === "id.asc") controller.abort(); });
  expect(await h.run(["sichern"], controller.signal)).toBe(130);
  expect(await complete(h.dir)).toBe(false);
  h.ctx.fetch = async () => new Response("Geheimer Serverfehler", { status: 403 });
  expect(await h.run(["sichern", "--fortsetzen", h.dir])).toBe(1);
  expect(await complete(h.dir)).toBe(false);
  expect(h.err.at(-1)).toContain("HTTP 403");
  expect(h.err.join("\n")).not.toContain("Geheimer Serverfehler");
});

test("Zwischenstand einer anderen Datenbank und verkürzte Datei werden abgelehnt", async () => {
  const h = await backupHarness({ messages: [{ id: 1 }, { id: 2 }, { id: 3 }] });
  h.before(url => { if (url.searchParams.getAll("id").includes("gt.2")) throw new Error("Abbruch"); });
  expect(await h.run()).toBe(1);
  h.before(() => {});
  h.env.SUPABASE_URL = "https://anderes-testprojekt.supabase.co";
  expect(await h.run(["sichern", "--fortsetzen", h.dir])).toBe(1);
  h.env.SUPABASE_URL = "https://backup-test.supabase.co";
  await writeFile(join(h.dir, "tabellen", "messages.jsonl"), "");
  expect(await h.run(["sichern", "--fortsetzen", h.dir])).toBe(1);
  expect(await complete(h.dir)).toBe(false);
});

test("fehlende URL und fehlender Schlüssel werden klar gemeldet; eigener Server nutzt REST", async () => {
  const h = await backupHarness();
  h.env.SUPABASE_URL = "";
  expect(await h.run()).toBe(1);
  expect(h.err.at(-1)).toContain("SUPABASE_URL fehlt");
  h.env.SUPABASE_URL = "https://db.example.org";
  h.env.SUPABASE_SERVICE_ROLE_KEY = "";
  expect(await h.run()).toBe(1);
  expect(h.err.at(-1)).toContain("SUPABASE_SERVICE_ROLE_KEY fehlt");
  h.env.SUPABASE_SERVICE_ROLE_KEY = "test-eigener-server";
  expect(await h.run()).toBe(0);
  expect(h.calls.every(c => c.url.origin === "https://db.example.org")).toBe(true);
});

test("CLI-Einstieg nimmt die Projekt-.env, läuft gegen die HTTP-Attrappe und überschreibt keinen vollständigen Stand", async () => {
  const h = await backupHarness({ memory: [{ id: 1, content: "Merkdatum" }] });
  const code = await runTybo({ args: ["datenbank", "sichern"], root: h.ctx.root, env: { SUPABASE_URL: "https://falsches-projekt.example" }, out: s => h.out.push(s), err: s => h.err.push(s), setup: { ctx: h.ctx, onInterrupt: () => () => {} } });
  expect(code).toBe(0);
  expect(h.calls.every(c => c.url.origin === h.env.SUPABASE_URL)).toBe(true);
  const before = await readFile(join(h.dir, "sicherung.txt"), "utf8");
  expect(await h.run(["sichern", "--fortsetzen", h.dir])).toBe(1);
  expect(await readFile(join(h.dir, "sicherung.txt"), "utf8")).toBe(before);
});
