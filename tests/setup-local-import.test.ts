/** #575: Einrichtung und Prüfbericht prüfen den lokalen Bestand nur lesend, im Projektordner. */
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { databaseStep } from "../src/setup/steps/database";
import { databaseCheck } from "../src/setup/checks/specials";
import { collectReport, reportExitCode } from "../src/setup/checks/report";
import { fileMemory } from "../src/lib/store/file/memory";
import { readJsonState, updateJsonState } from "../src/lib/json-state";
import { localImportPaths, type ImportProgress } from "../src/lib/store/local-import-state";
import { cleanup, FAKE, makeCtx, SELF_DB_URL } from "./setup-fixture";
import { runWith, scripted } from "./setup-terminal-fixture";

afterAll(cleanup);
const SUPABASE = `SUPABASE_URL=${SELF_DB_URL}\nSUPABASE_SERVICE_ROLE_KEY=${FAKE.serviceKey}\n`;
const CHANNEL = `WEB_ENABLED=true\nWEB_PASSWORD=${FAKE.webPassword}\n`;
const marker: ImportProgress = { sourceId: "quelle", startedAt: "2026-11-19T08:00:00Z", completedAt: "2026-11-19T08:01:00Z", completedEntries: 2, entries: { "fact:f1": "added", "goal:g1": "existing" } };

function seed(root: string, relative = "memory.json") {
  const paths = localImportPaths({ MEMORY_FILE_PATH: relative }, root);
  mkdirSync(join(root, "eigenes"), { recursive: true });
  mkdirSync(join(root, "data"), { recursive: true });
  writeFileSync(paths.memory, JSON.stringify({ facts: [{ id: "f1", text: "Privater Fakt" }], goals: [{ id: "g1", text: "Privates Ziel" }] }));
  writeFileSync(paths.reminders, JSON.stringify({ tasks: [{ id: "00000000-0000-0000-0000-000000000001", kind: "action", chatId: "web", text: "Privater Auftrag", status: "pending", dueAt: "2026-12-01T08:00:00Z" }] }));
  return paths;
}

const report = (ctx: Awaited<ReturnType<typeof makeCtx>>) => collectReport({ ctx, steps: [], specials: [databaseCheck] });

describe("lokaler Bestand in setup datenbank", () => {
  test.each(["", SUPABASE, `SUPABASE_URL=${FAKE.supabaseUrl}\nSUPABASE_SERVICE_ROLE_KEY=${FAKE.serviceKey}\n`, `SUPABASE_URL=http://127.0.0.1:54321\nSUPABASE_SERVICE_ROLE_KEY=${FAKE.serviceKey}\n`])("Hinweis vor Einrichtung und für alle Wege: %s", async env => {
    const ctx = await makeCtx({ env: CHANNEL + env });
    const paths = seed(ctx.root);
    const before = readFileSync(paths.memory);
    const result = await runWith({ mode: "step", step: "datenbank" }, ctx, scripted([]));
    expect(result.out).toContain("3 lokale Einträge werden beim nächsten Start mit Supabase übernommen");
    expect(result.out).not.toContain("Privater");
    expect(readFileSync(paths.memory)).toEqual(before);
    expect(existsSync(paths.memory + ".sqlite")).toBe(false);
    expect(existsSync(paths.reminders + ".sqlite")).toBe(false);
  });

  test("auch nach manuellem Speichern der Datenbankwerte, noch keine Übernahme", async () => {
    const ctx = await makeCtx({ env: CHANNEL });
    const paths = seed(ctx.root);
    const result = await databaseStep.apply!({ DB_BACKEND: "supabase", SUPABASE_URL: SELF_DB_URL, SUPABASE_SERVICE_ROLE_KEY: FAKE.serviceKey }, ctx);
    expect(result.ok).toBe(true);
    expect(result.message).toContain("3 lokale Einträge");
    expect(existsSync(paths.memory + ".sqlite")).toBe(false);
  });
});

describe("lokaler Bestand in pruefen", () => {
  test.each([false, true])("Warnung nur mit aktivem Supabase; Status warn ändert Exit-Code nicht, aktiv: %s", async active => {
    const ctx = await makeCtx({ env: CHANNEL + (active ? SUPABASE : ""), overrides: { fetch: async () => Response.json([]) } });
    const paths = seed(ctx.root);
    const r = await report(ctx);
    const local = r.lines.filter(l => l.label === "Lokale Ablage");
    expect(local).toHaveLength(active ? 1 : 0);
    if (active) expect(local[0]).toMatchObject({ status: "warn", detail: expect.stringContaining("3 lokale Einträge") });
    expect(reportExitCode(r)).toBe(0);
    expect(existsSync(paths.memory + ".sqlite")).toBe(false);
    expect(JSON.stringify(r)).not.toContain("Privater");
  });

  test("nur anon reicht nicht für die Übernahme-Warnung", async () => {
    const ctx = await makeCtx({ env: CHANNEL + `SUPABASE_URL=${SELF_DB_URL}\nSUPABASE_ANON_KEY=${FAKE.anonKey}\n`, overrides: { fetch: async () => Response.json([]) } });
    seed(ctx.root);
    expect((await report(ctx)).lines.some(l => l.label === "Lokale Ablage")).toBe(false);
  });

  test(".env und ctx.root gewinnen gegen Umgebung und Aufrufordner, relativer MEMORY_FILE_PATH", async () => {
    const ctx = await makeCtx({ env: CHANNEL + SUPABASE + "MEMORY_FILE_PATH=eigenes/gedaechtnis.json\n", overrides: { fetch: async () => Response.json([]) } });
    const paths = seed(ctx.root, "eigenes/gedaechtnis.json");
    const other = await makeCtx();
    const saved = { MEMORY_FILE_PATH: process.env.MEMORY_FILE_PATH, GO_PROJECT_ROOT: process.env.GO_PROJECT_ROOT };
    const cwd = process.cwd();
    try {
      process.env.MEMORY_FILE_PATH = join(other.root, "fremde-datei.json");
      process.env.GO_PROJECT_ROOT = other.root;
      process.chdir(other.root);
      expect((await databaseStep.status(ctx)).detail).toContain("3 lokale Einträge");
      expect((await report(ctx)).lines.find(l => l.label === "Lokale Ablage")?.detail).toContain("3 lokale Einträge");
      expect(existsSync(paths.memory + ".sqlite")).toBe(false);
      expect(existsSync(join(other.root, "data"))).toBe(false);
    } finally {
      process.chdir(cwd);
      for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    }
  });

  test("SQLite samt Fortschritt bleibt unverändert, nur unbestätigte IDs zählen", async () => {
    const ctx = await makeCtx({ env: CHANNEL + SUPABASE, overrides: { fetch: async () => Response.json([]) } });
    const paths = seed(ctx.root);
    await fileMemory(() => paths.memory).facts();
    updateJsonState<any, void>(paths.memory, () => ({}), s => { s.supabaseImport = marker; });
    const db = paths.memory + ".sqlite";
    const before = { bytes: readFileSync(db), stat: statSync(db), files: readdirSync(ctx.root) };
    expect((await databaseStep.status(ctx)).detail).toContain("1 lokale Einträge");
    expect((await report(ctx)).lines.find(l => l.label === "Lokale Ablage")?.detail).toContain("1 lokale Einträge");
    expect(readFileSync(db)).toEqual(before.bytes);
    expect(statSync(db).mtimeMs).toBe(before.stat.mtimeMs);
    expect(statSync(db).mode).toBe(before.stat.mode);
    expect(readdirSync(ctx.root)).toEqual(before.files);
    updateJsonState<any, void>(paths.reminders, () => ({}), s => { s.supabaseImport = { ...marker, entries: { "reminder:00000000-0000-0000-0000-000000000001": "added" } }; });
    expect((await databaseStep.status(ctx)).detail).not.toContain("lokale Einträge");
    expect((await report(ctx)).lines.some(l => l.label === "Lokale Ablage")).toBe(false);
    expect(readJsonState<any>(paths.memory).supabaseImport).toEqual(marker);
  });

  test("ohne Dateien keine neuen Ordner; beschädigt nur feste Warnung ohne Inhalte", async () => {
    const ctx = await makeCtx({ env: CHANNEL + SUPABASE, overrides: { fetch: async () => Response.json([]) } });
    await databaseStep.status(ctx);
    await report(ctx);
    expect(existsSync(join(ctx.root, "data"))).toBe(false);
    writeFileSync(join(ctx.root, "memory.json"), '{Privater Inhalt');
    expect((await databaseStep.status(ctx)).detail).toContain("Lokale Ablage nicht lesbar");
    const r = await report(ctx);
    expect(r.lines.find(l => l.label === "Lokale Ablage")?.status).toBe("warn");
    expect(JSON.stringify(r)).not.toContain("Privater Inhalt");
    expect(reportExitCode(r)).toBe(0);
  });
});
