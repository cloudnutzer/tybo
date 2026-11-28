/** Keine echte Datenbank: CLI-Verteilung, Bestätigung und Löschung gegen Supabase-Attrappe. */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runTybo } from "../scripts/tybo";
import { DATA_CONFIRMATION, DATA_REMAINS, DATA_TABLES, type DataDeleteDeps } from "../src/lib/store/delete-data";
import { getSupabase } from "../src/lib/supabase";
import { deletionFixture } from "./deletion-fixture";

describe("tybo daten loeschen", () => {
  let root: string;
  let f: ReturnType<typeof deletionFixture>;
  let output: string[];
  let questions: string[];
  const kept = [".env", "config/reminders.json", "data/web/conversations.json", "data/threads.json", "data/choices.json", "data/jobs/log.txt"];
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "tybo-daten-"));
    for (const path of kept) {
      mkdirSync(join(root, path, ".."), { recursive: true });
      writeFileSync(join(root, path), "bleibt\n");
    }
    f = deletionFixture({
      messages: Array.from({ length: 205 }, (_, id) => ({ id: String(id), content: "vertraulich" })),
      message_chunks: [{ id: "chunk", message_id: "0" }], memory: [{ id: "fact" }, { id: "goal" }],
      knowledge: [{ id: "a" }, { id: "b", superseded_by: "a" }, { id: "c", superseded_by: "b" }],
      assets: [{ id: "bild", storage_path: "images/2026/bild.png" }],
      embedding_reindex_queue: [{ tab: "messages", row_id: "0" }, { tab: "knowledge", row_id: "a" }, { tab: "assets", row_id: "bild" }, { tab: "memory", row_id: "waise" }],
      reminders: [{ id: "bleibt" }],
    });
    f.files.add("images/2026/bild.png");
    for (let n = 0; n < 101; n++) f.files.add(`waisen/bild-${n}.png`);
    output = []; questions = [];
  });
  afterEach(() => { f.restore(); rmSync(root, { recursive: true, force: true }); });
  const run = (over: Partial<DataDeleteDeps> = {}, args = ["daten", "loeschen"]) => runTybo({ root, env: {}, args, out: text => output.push(text),
    dataDelete: { client: getSupabase, bucket: "test-bilder", isTTY: true, ask: async text => (questions.push(text), DATA_CONFIRMATION), ...over } });

  test("zeigt alle Zeilenzahlen vor der Rückfrage, leert nur vereinbarte Tabellen und Bucket, prüft Ergebnis", async () => {
    expect(await run({ ask: async question => {
      questions.push(question);
      expect(output).toContain("messages: 205 Zeilen");
      expect(output).toContain("message_chunks: 1 Zeilen");
      expect(output).toContain("memory: 2 Zeilen");
      expect(output).toContain("knowledge: 3 Zeilen");
      expect(output).toContain("assets: 1 Zeilen");
      expect(output).toContain("embedding_reindex_queue: 4 Zeilen");
      expect(output).toContain("Dateien im privaten Speicherordner: 102");
      expect(output).toContain(DATA_REMAINS);
      expect(output.join("\n")).toContain("alte Aktivitätszeiten");
      expect(f.requests.some(r => r.method === "DELETE")).toBe(false);
      return DATA_CONFIRMATION;
    } })).toBe(0);
    expect(questions[0]).toContain(DATA_CONFIRMATION);
    for (const table of DATA_TABLES) expect(f.tables[table]).toEqual([]);
    expect(f.tables.reminders).toEqual([{ id: "bleibt" }]);
    for (const path of kept) expect(readFileSync(join(root, path), "utf8")).toBe("bleibt\n");
    expect(f.files.size).toBe(0);
    expect(f.requests.filter(r => r.method === "DELETE" && r.url.pathname.endsWith("/messages"))).toHaveLength(3);
    expect(f.requests.filter(r => r.url.pathname.startsWith("/storage/")).every(r => r.url.pathname.endsWith("/test-bilder"))).toBe(true);
    expect(output.at(-1)).toContain("alle genannten Tabellen und der private Speicherordner sind leer");
  });

  test.each(["", "ja", "DATEN LOESCHEN ", "daten loeschen"])("abweichende Eingabe %j bricht ohne DELETE ab", async answer => {
    expect(await run({ ask: async () => answer })).toBe(0);
    expect(f.requests.some(r => r.method === "DELETE")).toBe(false);
    expect(output.at(-1)).toBe("Abgebrochen. Nichts gelöscht.");
  });

  test("ohne Terminal, ohne Datenbank und falsche Argumente weder Frage noch Löschung", async () => {
    const unexpected = () => { throw new Error("Nicht aufrufen"); };
    expect(await run({ isTTY: false, client: unexpected, ask: unexpected })).toBe(2);
    expect(output.at(-1)).toContain("Ohne interaktives Terminal");
    expect(await run({ client: () => null, ask: unexpected })).toBe(2);
    expect(output.at(-1)).toContain("lokale Gedächtnis bleibt");
    expect(await run({ client: unexpected, ask: unexpected }, ["daten", "loeschen", "--yes"])).toBe(2);
    expect(await run({ client: unexpected, ask: unexpected }, ["daten", "help"])).toBe(0);
    expect(f.requests).toHaveLength(0);
    expect(questions).toHaveLength(0);
  });

  test.each(["count", "storage"])("%s nicht lesbar: vor Rückfrage abbrechen", async failure => {
    f.intercept(r => (failure === "count" ? r.method === "HEAD" : r.url.pathname.includes("/list/"))
      ? Response.json({ message: "GEHEIM" }, { status: 403 }) : undefined);
    expect(await run()).toBe(1);
    expect(questions).toHaveLength(0);
    expect(f.requests.some(r => r.method === "DELETE")).toBe(false);
    expect(output.join("\n")).not.toContain("GEHEIM");
  });

  test.each(["messages", "embedding_reindex_queue", "storage"])("stilles DELETE ohne Wirkung bei %s ist Fehler", async target => {
    f.intercept(r => r.method === "DELETE" && (target === "storage" ? r.url.pathname.startsWith("/storage/") : r.url.pathname.endsWith("/" + target))
      ? (target === "storage" ? Response.json([]) : new Response(null, { status: 204 })) : undefined);
    expect(await run()).toBe(1);
    expect(output.at(-1)).toContain("nicht vollständig bestätigt");
    if (target === "storage") expect(f.tables.assets).toHaveLength(1);
  });

  test("nicht kaskadierte Abschnitte und späte Zeilen verhindern Erfolg", async () => {
    f.tables.message_chunks.push({ id: "waise", message_id: "fehlt" });
    expect(await run()).toBe(1);
    expect(output.at(-1)).toContain("nicht vollständig bestätigt");
    f.tables.message_chunks = [];
    let counts = 0;
    f.intercept(r => r.method === "HEAD" && ++counts > DATA_TABLES.length
      ? new Response(null, { headers: { "content-range": "*/1" } }) : undefined);
    expect(await run()).toBe(1);
    expect(output.at(-1)).toContain("nicht vollständig bestätigt");
  });

  test("echter CLI-Prozess mit Pipe lehnt Bestätigung ab", () => {
    const result = Bun.spawnSync([process.execPath, "--no-env-file", join(import.meta.dir, "../scripts/tybo.ts"), "daten", "loeschen"],
      { cwd: root, env: { PATH: process.env.PATH, TYBO_ROOT: root }, stdin: Buffer.from(DATA_CONFIRMATION + "\n"), stdout: "pipe", stderr: "pipe" });
    expect(result.exitCode).toBe(2);
    expect(result.stdout.toString()).toContain("Ohne interaktives Terminal");
    expect(result.stderr.toString()).toBe("");
  });

  test("CLI verwendet Datenbank und Speicherordner des gewählten Projekts", async () => {
    writeFileSync(join(root, ".env"), "SUPABASE_URL=http://supabase.test\nSUPABASE_SERVICE_ROLE_KEY=test-service-key\nSUPABASE_ASSETS_BUCKET=projekt-bilder\n");
    const code = await runTybo({ root, env: { SUPABASE_URL: "http://falsches-projekt.test" }, args: ["daten", "loeschen"],
      out: text => output.push(text), dataDelete: { isTTY: true, ask: async () => "Abbrechen" } });
    expect(code).toBe(0);
    expect(f.requests.every(r => r.url.origin === "http://supabase.test")).toBe(true);
    expect(f.requests.filter(r => r.url.pathname.includes("/storage/")).every(r => r.url.pathname.endsWith("/projekt-bilder"))).toBe(true);
    expect(f.requests.some(r => r.method === "DELETE")).toBe(false);
  });
});
