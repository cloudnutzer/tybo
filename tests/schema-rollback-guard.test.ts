/** Ab 02.12.2026 braucht jede neue Migration einen Rückweg im ersten Kommentarblock. */
import { expect, test } from "bun:test";
import { readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { SCHEMA_FILES } from "../src/setup/supabase-schema";

const ROOT = resolve(import.meta.dir, "..");
// Fester Altbestand, keine Ausnahme nach Dateidatum: auch rückdatierte neue Dateien brauchen den Kopf.
const LEGACY = new Set([
  "db/migrations/2026-07-02-fable-topics-memory.sql",
  "db/migrations/20260909_security_knowledge.sql",
  "db/migrations/20260927_embedding_provider.sql",
  "db/migrations/20260928_embedding_reindex.sql",
  "db/migrations/20261015_message_chunks.sql",
  "db/migrations/20261017_knowledge_context.sql",
  "db/migrations/20261017_scheduled_tasks.sql",
  "db/migrations/20261018_scheduled_tasks_lease.sql",
  "db/migrations/20261021_base_grants.sql",
  "db/migrations/20261031_memory_archive.sql",
  "db/migrations/20261031_memory_facts_search.sql",
  "db/migrations/20261119_message_identity.sql",
  "db/migrations/20261122_fact_similarities.sql",
  "db/migrations/20261125_message_search_scope.sql",
]);

function hasRollbackHeader(file: string, sql: string): boolean {
  if (LEGACY.has(file)) return true;
  const head = sql.trimStart().match(/^(?:--[^\r\n]*(?:\r?\n|$))+/)?.[0] ?? "";
  const declarations = head.split(/\r?\n/).filter(line => /^-- Umkehrbar:/.test(line));
  return declarations.length === 1 && /^-- Umkehrbar: (?:ja|nein|teilweise); \S.*$/.test(declarations[0]);
}

test("SCHEMA_FILES und alle Migrationsdateien verlangen den Rückweg oder gehören zum festen Altbestand", async () => {
  const migrations = (await readdir(join(ROOT, "db/migrations"))).filter(name => name.endsWith(".sql")).map(name => `db/migrations/${name}`);
  const registered: string[] = [...SCHEMA_FILES];
  expect(registered.filter(file => file.startsWith("db/migrations/")).sort()).toEqual(migrations.sort());
  expect(LEGACY.size).toBe(14);
  for (const file of LEGACY) expect(migrations).toContain(file);
  for (const file of SCHEMA_FILES.filter(file => file.startsWith("db/migrations/"))) {
    expect({ file, header: hasRollbackHeader(file, await readFile(join(ROOT, file), "utf8")) }).toEqual({ file, header: true });
  }
});

test("ja, nein und teilweise brauchen jeweils eine Erklärung im ersten Block", () => {
  for (const value of ["ja", "nein", "teilweise"]) {
    expect(hasRollbackHeader("db/migrations/neu.sql", `-- Zweck der Migration\n-- Umkehrbar: ${value}; Rückweg und Grenzen hier beschrieben.\n\nSELECT 1;`)).toBe(true);
  }
  expect(hasRollbackHeader("db/migrations/neu.sql", "\r\n-- Umkehrbar: ja; SELECT 1 ändert keine Daten.\r\nSELECT 1;")).toBe(true);
});

test("fehlend, leer, unklar, doppelt, nach SQL oder in späterem Kommentarblock zählt nicht", () => {
  for (const sql of [
    "SELECT 1;", "-- Umkehrbar: ja;\nSELECT 1;", "-- Umkehrbar: ja;   \nSELECT 1;",
    "-- Umkehrbar: vielleicht; Nachsehen.\nSELECT 1;", "SELECT 1;\n-- Umkehrbar: ja; SELECT 1 ändert keine Daten.",
    "-- Zweck\n\n-- Umkehrbar: ja; SELECT 1 ändert keine Daten.",
    "/* -- Umkehrbar: ja; SELECT 1 ändert keine Daten. */\nSELECT 1;",
    "-- Umkehrbar: ja; Rückweg.\n-- Umkehrbar: nein; Datenverlust.",
  ]) expect(hasRollbackHeader("db/migrations/neu.sql", sql)).toBe(false);
});

test("ein altes Datum oder umbenannter Altbestand umgeht den Wächter nicht", () => {
  expect(hasRollbackHeader("db/migrations/20000101_neu.sql", "SELECT 1;")).toBe(false);
  expect(hasRollbackHeader("db/migrations/2026-07-02-fable-topics-memory-kopie.sql", "SELECT 1;")).toBe(false);
});
