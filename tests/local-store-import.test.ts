/** #575: echte Datei- und Supabase-Adapter, ausschließlich Temp-Dateien und Fetch-Attrappen. */
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { updateJsonState } from "../src/lib/json-state";
import * as jsonState from "../src/lib/json-state";
import { importLocalStores, localImportNotice } from "../src/lib/store/local-import";
import { inspectLocalImport, localImportPaths, readLocalMemory, readLocalReminders } from "../src/lib/store/local-import-state";
import { fileMemory } from "../src/lib/store/file/memory";
import { supabaseMemory } from "../src/lib/store/supabase/memory";
import { fileScheduleStore } from "../src/lib/schedule/file";
import { supabaseScheduleStore } from "../src/lib/schedule/supabase";
import { createReminderPlanner } from "../src/lib/schedule/planner";
import { DELIVERY_NOTICE_PREFIX } from "../src/lib/schedule/delivery-notice";
import { getSupabase } from "../src/lib/supabase";
import { useTaskTables, type TaskTablesOptions } from "./tasks-fixture";
import { getStore } from "../src/lib/store";
import { getScheduleStore, resetScheduleStore, scheduleStoreFor } from "../src/lib/schedule/store";

const OLD = "2026-10-01T08:00:00.000Z";
const REVISED = "2026-10-02T08:00:00.000Z";
const DUE = "2026-11-19T08:00:00.000Z";
const NOW = Date.parse("2026-11-19T09:00:00.000Z");
const UUID = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
const task = (n: number, extra = {}) => ({ id: UUID(n), chatId: "web", topicId: null, kind: "reminder", text: `Termin ${n}`, dueAt: DUE, recurrence: null, status: "pending", ...extra });
const memorySeed = () => ({
  facts: [
    { id: "f1", text: "Alex mag Tee", createdAt: OLD, revisedAt: REVISED },
    { id: "f2", text: "Mia fährt Rad", createdAt: OLD },
    { id: "f3", text: "Farbe ist Grün", createdAt: OLD },
  ],
  goals: [{ id: "g1", text: "Buch lesen", createdAt: OLD, revisedAt: REVISED, deadline: DUE }],
  completedGoals: [{ id: "g2", text: "Keller aufräumen", completedAt: OLD }],
});

let root: string;
let paths: ReturnType<typeof localImportPaths>;
let fake: ReturnType<typeof useTaskTables> | undefined;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "tybo-local-import-"));
  paths = localImportPaths({}, root);
});
afterEach(() => { fake?.restore(); fake = undefined; rmSync(root, { recursive: true, force: true }); });
function table(options: TaskTablesOptions = {}) { return fake = useTaskTables(options); }
function seed(memory = memorySeed(), tasks = [task(1), task(2)]) {
  writeFileSync(paths.memory, JSON.stringify(memory));
  mkdirSync(join(root, "data"), { recursive: true });
  writeFileSync(paths.reminders, JSON.stringify({ tasks }));
}
const run = () => importLocalStores({ paths, client: getSupabase, schedule: supabaseScheduleStore(getSupabase), now: () => NOW });

describe("Lokale Ablagen nach Supabase", () => {
  test("fehlende und leere Ablagen: kein Netz, keine neuen Dateien", async () => {
    const db = table();
    expect((await run()).complete).toBe(true);
    expect(existsSync(paths.memory + ".sqlite")).toBe(false);
    expect(existsSync(join(root, "data"))).toBe(false);
    seed({ facts: [], goals: [], completedGoals: [] }, []);
    expect((await run()).facts.added).toBe(0);
    expect(db.requests).toHaveLength(0);
    expect(existsSync(paths.memory + ".sqlite")).toBe(false);
  });

  test.each([false, true])("3 Fakten, 1 Ziel, 2 Erinnerungen genau einmal, aus SQLite: %s", async sqlite => {
    seed();
    if (sqlite) {
      await fileMemory(() => paths.memory).facts();
      await fileScheduleStore(() => paths.reminders).list();
      // Die JSON-Kopie ist danach veraltet und darf die maßgebliche SQLite-Datei nicht ersetzen.
      seed({ facts: [], goals: [], completedGoals: [] }, []);
    }
    const db = table();
    const first = await run();
    expect(first).toMatchObject({ facts: { added: 3 }, goals: { added: 1 }, reminders: { added: 2 }, complete: true });
    await run();
    expect(db.tables.memory).toHaveLength(4);
    expect(db.tables.scheduled_tasks).toHaveLength(2);
    expect(db.tables.memory[0]).toMatchObject({ created_at: OLD, revised_at: REVISED, metadata: { local_import: { id: "f1" } } });
    expect(db.tables.memory[3]).toMatchObject({ type: "goal", created_at: OLD, revised_at: REVISED, deadline: DUE });
    expect(db.tables.scheduled_tasks.map(t => t.id)).toEqual([UUID(1), UUID(2)]);
    expect(await supabaseMemory(getSupabase).changedSince(new Date(REVISED))).toEqual([]);
    expect(db.requestsTo("memory").filter(r => r.method === "POST")).toHaveLength(4);
  });

  test("Dubletten auch hinter mehreren Antwortseiten, im Archiv und unter erledigten Zielen", async () => {
    seed();
    const db = table({ maxRows: 1, rows: { memory: [
      { type: "fact", content: "anderer Fakt" },
      { type: "fact", content: "Alex mag Tee", archived_at: OLD },
      { type: "completed_goal", content: "Buch lesen", completed_at: OLD },
    ], scheduled_tasks: [{ id: UUID(1), chat_id: "web", text: "bereits abgesagt", due_at: DUE, status: "cancelled" }] } });
    const report = await run();
    expect(report).toMatchObject({ facts: { added: 2, existing: 1 }, goals: { added: 0, existing: 1 }, reminders: { added: 1, existing: 1 } });
    expect(db.tables.memory).toHaveLength(5);
    expect(db.tables.memory[1].archived_at).toBe(OLD);
    expect(db.tables.memory[2].type).toBe("completed_goal");
    expect(db.tables.scheduled_tasks[0].status).toBe("cancelled");
  });

  test("verlorene Antwort nach Insert: Herkunft erkennt inzwischen umgeschriebenen Fakt", async () => {
    seed();
    const db = table();
    await run();
    updateJsonState<any, void>(paths.memory, () => ({}), s => { delete s.supabaseImport.entries["fact:f1"]; });
    db.tables.memory[0].content = "Alex mag inzwischen Kaffee";
    expect((await run()).facts.existing).toBe(1);
    expect(db.tables.memory).toHaveLength(4);
  });

  test("Abbruch nach einzelnen Einträgen, später gelöscht: zweiter Lauf belebt sie nicht wieder", async () => {
    seed();
    let fail = true;
    const db = table({ respond: r => fail && r.method === "POST" && r.url.pathname.endsWith("scheduled_tasks")
      ? Response.json({ code: "42P01" }, { status: 400 }) : undefined });
    const first = await run();
    expect(first.complete).toBe(false);
    expect(first.reminders.failed).toBe(2);
    expect(Object.keys(readLocalMemory(paths.memory)!.supabaseImport!.entries)).toHaveLength(4);
    db.tables.memory.splice(0); // Nutzer vergisst die Fakten und streicht das Ziel vor dem Neustart.
    fail = false;
    expect((await run()).complete).toBe(true);
    expect(db.tables.memory).toHaveLength(0);
    expect(db.tables.scheduled_tasks).toHaveLength(2);
  });

  test("harter Abbruch mitten im Lauf: schon bestätigte Fakten bleiben nach Vergessen verschwunden", async () => {
    seed();
    const db = table();
    const original = jsonState.updateJsonState;
    let writes = 0;
    const interruption = spyOn(jsonState, "updateJsonState").mockImplementation((...args) => {
      const result = original(...args);
      if (args[0] === paths.memory && ++writes === 3) throw new Error("Abbruch nach dem zweiten Fakt");
      return result;
    });
    try { await expect(run()).rejects.toThrow("Abbruch nach dem zweiten Fakt"); }
    finally { interruption.mockRestore(); }
    expect(db.tables.memory).toHaveLength(2);
    expect(readLocalMemory(paths.memory)?.supabaseImport?.completedAt).toBeUndefined();
    db.tables.memory.splice(0);
    await run();
    expect(db.tables.memory.map(r => r.content)).toEqual(["Farbe ist Grün", "Buch lesen"]);
    expect(db.tables.scheduled_tasks).toHaveLength(2);
  });

  test("ein fehlgeschlagener Fakt verhindert Abschluss, zweiter Lauf holt nur ihn nach", async () => {
    seed();
    let fail = true;
    const db = table({ respond: r => fail && r.method === "POST" && r.url.pathname.endsWith("memory") && JSON.parse(r.body).content === "Mia fährt Rad"
      ? Response.json({ code: "42703" }, { status: 400 }) : undefined });
    expect((await run()).facts.failed).toBe(1);
    expect(readLocalMemory(paths.memory)?.supabaseImport?.completedAt).toBeUndefined();
    expect(readLocalReminders(paths.reminders)?.supabaseImport?.completedAt).toBeUndefined();
    expect(db.tables.memory).toHaveLength(3);
    fail = false;
    expect((await run()).facts.added).toBe(3);
    expect(db.tables.memory).toHaveLength(4);
    expect(readLocalMemory(paths.memory)?.supabaseImport?.completedAt).toBe(new Date(NOW).toISOString());
  });

  test.each([0, 1])("Lesefehler auf Seite %s: nie als keine Dubletten behandeln", async successfulPages => {
    seed();
    let reads = 0;
    const db = table({ maxRows: 1, rows: { memory: [{ type: "fact", content: "Alex mag Tee" }] }, respond: r =>
      r.method === "GET" && r.url.pathname.endsWith("memory") && reads++ >= successfulPages ? Response.json({ code: "42P01" }, { status: 400 }) : undefined });
    await expect(run()).rejects.toThrow("Dublettenprüfung");
    expect(db.requests.filter(r => r.method === "POST")).toHaveLength(0);
    expect(readLocalMemory(paths.memory)?.supabaseImport?.entries).toEqual({});
  });

  test("Alttexte ohne Datum, Archiv, Geheimnisse und erledigte Ziele", async () => {
    seed();
    writeFileSync(paths.memory, JSON.stringify({ facts: ["Alttext", { id: "archive", text: "Früherer Wohnort", archivedAt: OLD, createdAt: OLD }, "Passwort: Sommer77!"], goals: [], completedGoals: [{ text: "erledigt" }] }));
    const db = table();
    const report = await run();
    expect(report).toMatchObject({ facts: { added: 2, rejected: 1, failed: 0 }, complete: true });
    expect(db.tables.memory[0].created_at).toBeNull();
    expect(db.tables.memory[1]).toMatchObject({ archived_at: OLD, created_at: OLD });
    expect(JSON.stringify(db.requests)).not.toContain("Sommer77");
    await run();
    expect(db.tables.memory).toHaveLength(2);
  });

  test("pending und running vor Versand, beide Arten, Serie und Nachmeldung; unbekannter Versand bleibt liegen", async () => {
    seed(memorySeed(), [task(1, { status: "running" }), task(2, { kind: "action", recurrence: "daily 08:00", lastError: DELIVERY_NOTICE_PREFIX + "unklar" }),
      task(3, { status: "running", sendStartedAt: OLD }), task(4, { status: "done" }), task(5, { status: "failed" }), task(6, { status: "cancelled" })]);
    const db = table();
    expect((await run()).reminders.added).toBe(2);
    expect(db.tables.scheduled_tasks[0]).toMatchObject({ status: "pending", send_started_at: null });
    expect(db.tables.scheduled_tasks[1]).toMatchObject({ kind: "action", recurrence: "daily 08:00", last_error: DELIVERY_NOTICE_PREFIX + "unklar" });
    expect(readLocalReminders(paths.reminders)?.tasks).toHaveLength(6);
  });

  test("nach Übernahme stellt der Planer die fällige Erinnerung genau einmal mit verspätet zu", async () => {
    seed(memorySeed(), [task(1)]);
    table();
    await run();
    const sent: string[] = [];
    const planner = createReminderPlanner({ store: () => supabaseScheduleStore(getSupabase), now: () => NOW, timeZone: () => "Europe/Berlin", send: async (_task, text) => (sent.push(text), "delivered") });
    expect((await planner.tick()).sent).toBe(1);
    await run();
    await planner.tick();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain("verspätet");
  });

  test("Abschluss mit Datum, Kopien unverändert; zweiter Start schreibt und meldet nichts", async () => {
    seed();
    const original = readFileSync(paths.memory, "utf8");
    table();
    const first = await run();
    expect(localImportNotice(first)).toBe("Übernommen aus der lokalen Ablage: 3 Fakten, 1 Ziel, 2 Erinnerungen.");
    const state = readLocalMemory(paths.memory)!;
    expect(state.facts).toEqual(memorySeed().facts);
    expect(state.goals).toEqual(memorySeed().goals);
    expect(state.supabaseImport).toMatchObject({ completedAt: new Date(NOW).toISOString(), completedEntries: 4 });
    expect(readLocalReminders(paths.reminders)?.supabaseImport).toMatchObject({ completedAt: new Date(NOW).toISOString(), completedEntries: 2 });
    const before = statSync(paths.memory + ".sqlite").mtimeMs;
    expect(localImportNotice(await run())).toBeNull();
    expect(statSync(paths.memory + ".sqlite").mtimeMs).toBe(before);
    expect(readFileSync(paths.memory, "utf8")).toBe(original);
  });

  test("Geheimnisse zählen getrennt und blockieren die Markierung nicht, Meldung ohne Inhalte", async () => {
    seed();
    const memory = memorySeed();
    memory.facts.push({ id: "secret", text: "Passwort: Sommer77!", createdAt: OLD });
    writeFileSync(paths.memory, JSON.stringify(memory));
    table();
    const report = await run();
    expect(report.complete).toBe(true);
    expect(readLocalMemory(paths.memory)?.supabaseImport?.completedAt).toBeDefined();
    expect(localImportNotice(report)).toBe("Übernommen aus der lokalen Ablage: 3 Fakten, 1 Ziel, 2 Erinnerungen. 1 nicht übernommen (Geheimnisse).");
  });

  test("neue IDs nach zwischenzeitlichem Dateibetrieb werden nachgeholt, bestätigte bleiben bestätigt", async () => {
    seed();
    const db = table();
    await run();
    db.tables.memory.splice(0);
    await fileMemory(() => paths.memory).addFact("Neuer Fakt aus der Datei");
    expect(inspectLocalImport({}, root)).toMatchObject({ facts: 1, total: 1 });
    expect((await run()).completedNow).toBe(true);
    expect(db.tables.memory.map(row => row.content)).toEqual(["Neuer Fakt aus der Datei"]);
    expect(inspectLocalImport({}, root).total).toBe(0);
  });

  test("Adapterwahl von Bot, Routinen und CLI übernimmt nichts", () => {
    seed();
    const db = table();
    resetScheduleStore();
    expect(getStore().backend).toBe("supabase");
    expect(getScheduleStore().backend).toBe("supabase");
    expect(scheduleStoreFor(process.env, root).backend).toBe("supabase");
    expect(db.requests).toHaveLength(0);
    expect(existsSync(paths.memory + ".sqlite")).toBe(false);
    resetScheduleStore();
  });

  test("Fakt-Vektoren werden vor dem nächsten Fakt nacheinander nachgetragen", async () => {
    seed();
    const db = table({ respond: request => {
      if (request.url.hostname === "api.openai.com") return Response.json({ data: [{ embedding: Array(1536).fill(0.1) }] });
      if (request.url.pathname.endsWith("embedding_provider_status")) return Response.json({ state: "leer", vectors: false });
      if (request.url.pathname.endsWith("claim_embedding_provider")) return Response.json({ state: "festgehalten", provider: "openai", model: "text-embedding-3-small" });
    } });
    process.env.OPENAI_API_KEY = "sk-test-uebernahme";
    await run();
    expect(db.requestsTo("memory").filter(r => r.method !== "GET").map(r => r.method)).toEqual(["POST", "PATCH", "POST", "PATCH", "POST", "PATCH", "POST"]);
    expect(db.tables.memory.filter(row => row.embedding)).toHaveLength(3);
  });

  test("Fortschritt ist schon während eines langsamen Embedding-Aufrufs gesichert", async () => {
    seed();
    let release!: (response: Response) => void;
    let entered!: () => void;
    const embeddingStarted = new Promise<void>(resolve => { entered = resolve; });
    const embedding = new Promise<Response>(resolve => { release = resolve; });
    table({ respond: r => {
      if (r.url.hostname === "api.openai.com") { entered(); return embedding.then(r => r.clone()); }
      if (r.url.pathname.endsWith("embedding_provider_status")) return Response.json({ state: "leer", vectors: false });
      if (r.url.pathname.endsWith("claim_embedding_provider")) return Response.json({ state: "festgehalten", provider: "openai", model: "text-embedding-3-small" });
    } });
    process.env.OPENAI_API_KEY = "sk-test-uebernahme";
    const importing = run();
    try {
      await embeddingStarted;
      expect(readLocalMemory(paths.memory)?.supabaseImport?.entries["fact:f1"]).toBe("added");
      expect(readLocalMemory(paths.memory)?.supabaseImport?.completedAt).toBeUndefined();
    } finally { release(Response.json({ data: [{ embedding: Array(1536).fill(0.1) }] })); await importing; }
  });
});

describe("nur lesende Prüfung", () => {
  test("fehlend, nur JSON und SQLite: Bestand und Dateirechte bleiben gleich", async () => {
    expect(inspectLocalImport({}, root).total).toBe(0);
    expect(existsSync(join(root, "data"))).toBe(false);
    seed();
    const json = readFileSync(paths.memory, "utf8");
    expect(inspectLocalImport({}, root)).toEqual({ facts: 3, goals: 1, reminders: 2, total: 6 });
    expect(existsSync(paths.memory + ".sqlite")).toBe(false);
    expect(readFileSync(paths.memory, "utf8")).toBe(json);
    await fileMemory(() => paths.memory).facts();
    const db = paths.memory + ".sqlite";
    const before = { bytes: readFileSync(db), stat: statSync(db) };
    inspectLocalImport({}, root);
    expect(readFileSync(db)).toEqual(before.bytes);
    expect(statSync(db).mtimeMs).toBe(before.stat.mtimeMs);
    expect(statSync(db).mode).toBe(before.stat.mode);
  });

  test.each(['{"facts":"kaputt"}', 'null', '{kaputt']) ("kaputte Quelle %s ist ein Fehler und wird nicht überschrieben", async content => {
    writeFileSync(paths.memory, content);
    table();
    await expect(run()).rejects.toThrow("Lokale Ablage nicht lesbar");
    expect(existsSync(paths.memory + ".sqlite")).toBe(false);
    expect(readFileSync(paths.memory, "utf8")).toBe(content);
  });
});
