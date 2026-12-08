/**
 * Issue #311: Vertrag für Fakten und Ziele über Supabase. Hielt fest, was die
 * alten Einstiege in supabase.ts taten (entfallen mit Issue #382, es bleibt
 * der Weg über getStore().memory): Anlegen mit asynchronem Embedding
 * samt embedding_model (Rückfall ohne die Spalte), Lesen in fester
 * Reihenfolge, Löschen, Erledigen und Streichen per Teiltext (erster
 * Treffer), Ziele mit Frist, Delta nach created_at und leere bzw. falsche
 * Antworten ohne Supabase oder bei Fehlern (Fehler beim Ändern von Zielen werfen
 * seit #518). Das echte Schema prüft memory-goals-pg.test.ts. Jeder Fall läuft gegen
 * jeden Weg in WAYS; kein Netz, supabase-js gegen die Attrappe aus
 * memory-fixture.ts.
 * #578 ergänzt denselben Vertrag für Datei und Supabase: mehrdeutige Suche
 * und Änderungen per ID, einschließlich des echten Befehlsdienstes.
 */
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createBotCommandServices } from "../src/app/command-services";
import { commandRegistry } from "../src/lib/commands/builtin";
import { runTelegramCommand } from "../src/lib/commands/telegram";
import { decideChoice, listChoices } from "../src/lib/choices";
import { readJsonState } from "../src/lib/json-state";
import { FACT_DATE_NOTE, memoryDelta } from "../src/lib/memory/context";
import { getStore, resetStore } from "../src/lib/store";
import { fileMemory } from "../src/lib/store/file/memory";
import { resetMissingSimilaritiesReport, supabaseMemory } from "../src/lib/store/supabase/memory";
import type { MemoryItem } from "../src/lib/store/types";
import { pad, useMemoryTable, type MemoryTableOptions, type Row } from "./memory-fixture";
import { memoryCommandChoices } from "./memory-command-choices-fixture";

/** Ein Weg zu Fakten und Zielen, in der Sprache des Stores */
interface Way {
  name: string;
  addFact(content: string): Promise<boolean>;
  facts(): Promise<MemoryItem[]>;
  deleteFact(text: string): Promise<boolean>;
  addGoal(content: string, deadline?: Date): Promise<boolean>;
  activeGoals(): Promise<MemoryItem[]>;
  completeGoal(text: string): Promise<boolean>;
  cancelGoal(text: string): Promise<boolean>;
  /** Delta als Text im Format der Resume-Prompts */
  delta(since: Date): Promise<string>;
}

const WAYS: Way[] = [
  {
    name: "getStore().memory",
    addFact: c => freshMemory().addFact(c),
    facts: () => freshMemory().facts(),
    deleteFact: t => freshMemory().deleteFact(t),
    addGoal: (c, d) => freshMemory().addGoal(c, d),
    activeGoals: () => freshMemory().activeGoals(),
    completeGoal: t => freshMemory().completeGoal(t),
    cancelGoal: t => freshMemory().cancelGoal(t),
    delta: async since => memoryDelta(await freshMemory().changedSince(since)),
  },
];

/** Store neu wählen, damit die Umgebung der Attrappe gilt */
function freshMemory() {
  resetStore();
  const store = getStore();
  expect(store.backend).toBe("supabase");
  return store.memory;
}

const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
  resetStore();
});

function table(options: MemoryTableOptions = {}) {
  const fake = useMemoryTable(options);
  cleanups.push(() => fake.restore());
  return fake;
}

const SEED: Row[] = [
  { type: "fact", content: "Alex trinkt morgens Tee" },
  { type: "goal", content: "Steuererklärung abgeben", deadline: "2026-11-30T23:59:59.000Z" },
  { type: "fact", content: "Mia wohnt in Hamburg" },
  { type: "goal", content: "Fahrrad reparieren" },
  { type: "completed_goal", content: "Keller aufräumen" },
  { type: "fact", content: "Lieblingsfarbe ist Grün" },
];

const contents = (items: MemoryItem[]) => items.map(i => i.content);

for (const way of WAYS) {
  describe(`Gedächtnis-Vertrag: ${way.name}`, () => {
    test("Fakten neueste zuerst, aktive Ziele älteste zuerst, erledigte fehlen", async () => {
      table({ rows: SEED });
      expect(contents(await way.facts())).toEqual(["Lieblingsfarbe ist Grün", "Mia wohnt in Hamburg", "Alex trinkt morgens Tee"]);
      const goals = await way.activeGoals();
      expect(contents(goals)).toEqual(["Steuererklärung abgeben", "Fahrrad reparieren"]);
      expect(goals[0].deadline).toBe("2026-11-30T23:59:59.000Z");
      expect(goals.every(g => g.type === "goal" && typeof g.id === "string" && typeof g.created_at === "string")).toBe(true);
    });

    test("addFact legt den Fakt an und schreibt das Embedding danach samt embedding_model", async () => {
      let release!: () => void;
      const held = new Promise<void>(resolve => (release = resolve));
      cleanups.push(() => release());
      const fake = table({ embed: () => pad([0.25, 0.5]), holdEmbedding: held });
      process.env.OPENAI_API_KEY = "sk-test-gedaechtnis";
      // Solange der Anbieter nicht antwortet, muss addFact schon fertig sein
      const settled = await Promise.race([way.addFact("Alex mag Jazz"), Bun.sleep(2000).then(() => "wartet auf das Embedding")]);
      expect(settled).toBe(true);
      const insert = fake.tableRequests().find(r => r.method === "POST")!;
      expect(JSON.parse(insert.body)).toEqual({ type: "fact", content: "Alex mag Jazz" });
      await fake.until(() => fake.embeddingRequests().length === 1);
      expect(fake.tableRequests().some(r => r.method === "PATCH")).toBe(false);
      release();
      await fake.until(() => fake.tableRequests().some(r => r.method === "PATCH"));
      const patch = fake.tableRequests().find(r => r.method === "PATCH")!;
      expect(patch.url.searchParams.get("id")).toBe(`eq.${fake.table[0].id}`);
      expect(JSON.parse(patch.body)).toEqual({ embedding: pad([0.25, 0.5]), embedding_model: "openai:text-embedding-3-small" });
      expect(fake.embeddingRequests().map(r => JSON.parse(r.body).input)).toEqual(["Alex mag Jazz"]);
    });

    test("addFact: fehlt die Spalte embedding_model, nur embedding", async () => {
      const fake = table({ embed: () => pad([0.5, 0.5]), missingModelColumn: true });
      process.env.OPENAI_API_KEY = "sk-test-gedaechtnis";
      expect(await way.addFact("Mia spielt Cello")).toBe(true);
      await fake.until(() => fake.tableRequests().filter(r => r.method === "PATCH").length === 2);
      const patches = fake.tableRequests().filter(r => r.method === "PATCH").map(r => JSON.parse(r.body));
      expect(patches).toEqual([{ embedding: pad([0.5, 0.5]), embedding_model: "openai:text-embedding-3-small" }, { embedding: pad([0.5, 0.5]) }]);
      expect(fake.table[0].embedding).toEqual(pad([0.5, 0.5]));
    });

    test("addFact ohne Embedding-Schlüssel: Fakt gespeichert, kein Update", async () => {
      const fake = table();
      expect(await way.addFact("Alex fährt Rad")).toBe(true);
      await Bun.sleep(30);
      expect(fake.tableRequests().map(r => r.method)).toEqual(["POST"]);
      expect(fake.table.map(r => r.content)).toEqual(["Alex fährt Rad"]);
    });

    test("addGoal mit und ohne Frist", async () => {
      const fake = table();
      expect(await way.addGoal("Urlaub buchen", new Date("2026-12-01T10:00:00.000Z"))).toBe(true);
      expect(await way.addGoal("Mehr lesen")).toBe(true);
      const bodies = fake.tableRequests().filter(r => r.method === "POST").map(r => JSON.parse(r.body));
      expect(bodies).toEqual([
        { type: "goal", content: "Urlaub buchen", deadline: "2026-12-01T10:00:00.000Z" },
        { type: "goal", content: "Mehr lesen" },
      ]);
    });

    test("deleteFact löscht den ersten Treffer per Teiltext, ohne Groß- und Kleinschreibung", async () => {
      const fake = table({ rows: [{ type: "fact", content: "Tee am Morgen" }, { type: "fact", content: "Tee am Abend" }, { type: "goal", content: "Tee kaufen" }] });
      expect(await way.deleteFact("tee")).toBe(true);
      expect(fake.table.map(r => r.content)).toEqual(["Tee am Abend", "Tee kaufen"]);
      expect(await way.deleteFact("Kaffee")).toBe(false);
      expect(fake.table).toHaveLength(2);
    });

    test("completeGoal markiert den ersten offenen Treffer mit Zeitpunkt", async () => {
      const fake = table({ rows: [{ type: "completed_goal", content: "Bericht schreiben" }, { type: "goal", content: "Bericht lesen" }, { type: "fact", content: "Bericht ist lang" }] });
      expect(await way.completeGoal("bericht")).toBe(true);
      const done = fake.table.find(r => r.content === "Bericht lesen")!;
      expect(done.type).toBe("completed_goal");
      expect(Number.isNaN(Date.parse(String(done.completed_at)))).toBe(false);
      expect(fake.table.find(r => r.content === "Bericht ist lang")!.type).toBe("fact");
      expect(await way.completeGoal("bericht")).toBe(false);
    });

    test("cancelGoal löscht den ersten offenen Treffer, Fakten und erledigte Ziele bleiben", async () => {
      const fake = table({ rows: [{ type: "completed_goal", content: "Garten gießen" }, { type: "fact", content: "Garten ist groß" }, { type: "goal", content: "Garten mähen" }] });
      expect(await way.cancelGoal("Garten")).toBe(true);
      expect(fake.table.map(r => r.content)).toEqual(["Garten gießen", "Garten ist groß"]);
      expect(await way.cancelGoal("Garten")).toBe(false);
    });

    test("Delta: nur nach dem Zeitpunkt angelegte Fakten und aktive Ziele, Ziele mit Frist", async () => {
      table({
        rows: [
          { type: "fact", content: "alter Fakt", created_at: "2026-10-01T10:00:00.000Z" },
          { type: "fact", content: "neuer Fakt", created_at: "2026-10-02T10:00:00.000Z" },
          { type: "goal", content: "altes Ziel", created_at: "2026-10-01T09:00:00.000Z" },
          { type: "goal", content: "neues Ziel", deadline: "2026-12-24T18:00:00.000Z", created_at: "2026-10-03T10:00:00.000Z" },
          { type: "completed_goal", content: "neu und erledigt", created_at: "2026-10-03T11:00:00.000Z" },
          { type: "fact", content: "genau am Zeitpunkt", created_at: "2026-10-01T12:00:00.000Z" },
        ],
      });
      expect(await way.delta(new Date("2026-10-01T12:00:00.000Z"))).toBe(
        [FACT_DATE_NOTE, "- [fact] [2026-10-02] neuer Fakt", "- [goal] neues Ziel (due: 2026-12-24T18:00:00.000Z)"].join("\n"),
      );
      expect(await way.delta(new Date("2026-10-05T00:00:00.000Z"))).toBe("");
    });

    test("bei Fehlern der Datenbank: Lesen leer, Anlegen false, Ändern von Zielen wirft", async () => {
      const error = spyOn(console, "error").mockImplementation(() => {});
      cleanups.push(() => error.mockRestore());
      table({ failTable: true, rows: SEED });
      expect(await way.facts()).toEqual([]);
      expect(await way.activeGoals()).toEqual([]);
      expect(await way.addFact("x")).toBe(false);
      expect(await way.addGoal("x")).toBe(false);
      expect(await way.deleteFact("Tee")).toBe(false);
      await expect(way.completeGoal("Fahrrad")).rejects.toThrow("Supabase: Ziele suchen gescheitert");
      await expect(way.cancelGoal("Fahrrad")).rejects.toThrow("Supabase: Ziele suchen gescheitert");
      expect(await way.delta(new Date(0))).toBe("");
      // Prüfung vor einer Fäden-Erinnerung: „unbekannt“ darf nie als „keine erreichten Ziele“ gelten
      await expect(freshMemory().completedGoalsSince(new Date(0), 5)).rejects.toThrow("Supabase: Erreichte Ziele lesen gescheitert");
    });
  });
}

describe("ohne Supabase: Adapter ohne Client", () => {
  test("getStore().memory-Adapter: false bzw. leer, keine Anfrage", async () => {
    const fake = table({ rows: SEED });
    const memory = supabaseMemory(() => null);
    expect(await memory.addFact("x")).toBe(false);
    expect(await memory.facts()).toEqual([]);
    expect(await memory.deleteFact("x")).toBe(false);
    expect(await memory.addGoal("x", new Date())).toBe(false);
    expect(await memory.activeGoals()).toEqual([]);
    expect(await memory.completeGoal("x")).toBe(false);
    expect(await memory.cancelGoal("x")).toBe(false);
    expect(await memory.changedSince(new Date(0))).toEqual([]);
    expect(await memory.factVectors({ vector: [1], config: { provider: "openai", model: "text-embedding-3-small" } })).toBeNull();
    expect(await memory.factSimilarities({ vector: [1], config: { provider: "openai", model: "text-embedding-3-small" } })).toBeNull();
    expect(fake.requests).toEqual([]);
  });
});

describe("Teiltext wörtlich (Maskierung, #311)", () => {
  const TRICKY = [
    { type: "fact", content: "Rabatt 50% auf alles" },
    { type: "fact", content: "Rabatt 50 auf alles" },
    { type: "fact", content: "Datei a_b.txt" },
    { type: "fact", content: "Datei axb.txt" },
    { type: "fact", content: "Pfad C:\\temp" },
  ];

  test("% , _ und \\ im Suchtext stehen maskiert im Request und treffen nur sich selbst", async () => {
    const fake = table({ rows: [...TRICKY].reverse() });
    const memory = freshMemory();
    expect(await memory.deleteFact("%")).toBe(true);
    expect(await memory.deleteFact("a_b")).toBe(true);
    expect(await memory.deleteFact("C:\\")).toBe(true);
    const patterns = fake.tableRequests().filter(r => r.method === "GET").map(r => r.url.searchParams.get("content"));
    expect(patterns).toEqual(["ilike.%\\%%", "ilike.%a\\_b%", "ilike.%C:\\\\%"]);
    expect(fake.table.map(r => r.content).sort()).toEqual(["Datei axb.txt", "Rabatt 50 auf alles"]);
  });

  test("gleiche Maskierung beim Erledigen und Streichen von Zielen", async () => {
    const fake = table({ rows: [{ type: "goal", content: "Quote 100% erreichen" }, { type: "goal", content: "Quote 1000 erreichen" }] });
    const memory = freshMemory();
    expect(await memory.completeGoal("0%")).toBe(true);
    expect(fake.table.find(r => r.content === "Quote 100% erreichen")!.type).toBe("completed_goal");
    expect(await memory.cancelGoal("_")).toBe(false);
    const patterns = fake.tableRequests().filter(r => r.method === "GET").map(r => r.url.searchParams.get("content"));
    expect(patterns).toEqual(["ilike.%0\\%%", "ilike.%\\_%"]);
  });
});

describe("factVectors (#311)", () => {
  const query = { vector: pad([1, 0]), config: { provider: "openai" as const, model: "text-embedding-3-small" } };

  test("geprüfte Vektoren aus der RPC für Anbieter und Modell des Suchvektors", async () => {
    const fake = table({
      rows: [{ type: "fact", content: "a", embedding: "[9]" }],
      factVectors: () => new Response(JSON.stringify([{ id: 1, embedding: "[0.5,0.5]" }])),
    });
    const vectors = await freshMemory().factVectors(query);
    expect([...vectors!]).toEqual([["1", [0.5, 0.5]]]);
    expect(JSON.parse(fake.factVectorRequests()[0].body)).toEqual({ p_provider: "openai", p_model: "text-embedding-3-small" });
    expect(fake.tableRequests()).toEqual([]);
  });

  test("leere Antwort oder Fehler: null, die Zeilen werden nicht gelesen", async () => {
    for (const answer of [() => new Response("[]"), () => new Response("x", { status: 500 })]) {
      const fake = table({ rows: [{ type: "fact", content: "a", embedding: "[9]" }], factVectors: answer });
      expect(await freshMemory().factVectors(query)).toBeNull();
      expect(fake.tableRequests()).toEqual([]);
      cleanups.pop()!();
    }
  });

  test("fehlende Migration: rohe Vektoren der Fakten aus der Tabelle", async () => {
    const fake = table({
      rows: [{ type: "fact", content: "a", embedding: "[1,2]" }, { type: "fact", content: "b" }, { type: "goal", content: "c", embedding: "[3]" }],
      factVectors: () => new Response(JSON.stringify({ code: "PGRST202" }), { status: 404 }),
    });
    const vectors = await freshMemory().factVectors(query);
    expect([...vectors!]).toEqual([["1", [1, 2]]]);
    expect(fake.tableRequests()[0].url.searchParams.get("select")).toBe("id,embedding");
  });
});

describe("factSimilarities (#742)", () => {
  const query = { vector: pad([1, 0]), config: { provider: "openai" as const, model: "text-embedding-3-small" } };
  const warnings = () => {
    resetMissingSimilaritiesReport();
    const spy = spyOn(console, "warn").mockImplementation(() => {});
    cleanups.push(() => spy.mockRestore());
    return spy;
  };

  test("Ähnlichkeit je Fakt aus der RPC, mit Anbieter, Modell und Suchvektor; die Tabelle wird nicht gelesen", async () => {
    const fake = table({
      rows: [{ type: "fact", content: "a", embedding: "[9]" }],
      factSimilarities: () => new Response(JSON.stringify([{ id: 1, similarity: 0.75 }, { id: 2, similarity: 0 }, { id: 3, similarity: -0.5 }])),
    });
    const similarities = await freshMemory().factSimilarities(query);
    expect(similarities).not.toBe("fehlt");
    expect([...(similarities as Map<string, number>)]).toEqual([["1", 0.75], ["2", 0], ["3", -0.5]]);
    expect(JSON.parse(fake.factSimilarityRequests()[0].body)).toEqual({ p_provider: "openai", p_model: "text-embedding-3-small", query_embedding: pad([1, 0]) });
    expect(fake.factVectorRequests()).toEqual([]);
    expect(fake.tableRequests()).toEqual([]);
  });

  test("Zeilen ohne id oder ohne endliche Zahl zählen nicht", async () => {
    table({
      factSimilarities: () => new Response('[{"id":1,"similarity":0.5},{"id":2,"similarity":"NaN"},{"id":3,"similarity":null},{"similarity":0.9},{"id":null,"similarity":0.9},{"id":4}]'),
    });
    expect([...((await freshMemory().factSimilarities(query)) as Map<string, number>)]).toEqual([["1", 0.5]]);
  });

  test("leere Antwort, Fehler oder unlesbare Antwort: null, kein Rückgriff auf die Vektoren", async () => {
    const spy = warnings();
    for (const answer of [() => new Response("[]"), () => new Response("x", { status: 500 }), () => new Response("kein json"), () => new Response('{"id":1}'), () => new Response("x", { status: 404 })]) {
      const fake = table({ rows: [{ type: "fact", content: "a", embedding: "[9]" }], factSimilarities: answer });
      expect(await freshMemory().factSimilarities(query)).toBeNull();
      expect(fake.factVectorRequests()).toEqual([]);
      expect(fake.tableRequests()).toEqual([]);
      cleanups.pop()!();
    }
    expect(spy).not.toHaveBeenCalled();
  });

  test("Datenbank ohne die Funktion (PGRST202 oder 42883): „fehlt“, eine Zeile im Log je Prozess, ohne Inhalte", async () => {
    const spy = warnings();
    for (const code of ["PGRST202", "42883"]) {
      table({ rows: [{ type: "fact", content: "geheimer Fakt", embedding: "[9]" }], factSimilarities: () => new Response(JSON.stringify({ code }), { status: 404 }) });
      expect(await freshMemory().factSimilarities(query)).toBe("fehlt");
      expect(await freshMemory().factSimilarities(query)).toBe("fehlt");
      cleanups.pop()!();
    }
    expect(spy).toHaveBeenCalledTimes(1);
    const line = String(spy.mock.calls[0][0]);
    expect(line).toContain("20261122_fact_similarities.sql");
    expect(line).toContain("tybo setup datenbank");
    expect(line).not.toContain("geheimer Fakt");
  });

  test("Datei-Ablage: „fehlt“, ohne Anfrage und ohne Zeile im Log", async () => {
    const spy = warnings();
    const dir = mkdtempSync(join(tmpdir(), "tybo-similarities-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const memory = fileMemory(() => join(dir, "memory.json"));
    expect(await memory.factSimilarities(query)).toBe("fehlt");
    expect(await memory.factVectors(query)).toBeNull();
    expect(spy).not.toHaveBeenCalled();
  });
});

/** Ein Datensatz in Anlage-Reihenfolge; Supabase darf ihn in beliebiger Tabellenreihenfolge ablegen. */
function searchFixture(backend: "file" | "supabase", rows: Row[]) {
  const seeded = rows.map((row, i) => ({
    id: String(i + 1), created_at: new Date(Date.UTC(2026, 0, i + 1)).toISOString(), ...row,
  }));
  if (backend === "supabase") {
    const fake = table({ rows: [...seeded].reverse() });
    return { memory: freshMemory(), rows: () => fake.table };
  }
  const dir = mkdtempSync(join(tmpdir(), "tybo-suchvertrag-"));
  const file = join(dir, "memory.json");
  const previous = process.env.MEMORY_FILE_PATH;
  process.env.MEMORY_FILE_PATH = file;
  cleanups.push(() => {
    if (previous === undefined) delete process.env.MEMORY_FILE_PATH;
    else process.env.MEMORY_FILE_PATH = previous;
    rmSync(dir, { recursive: true, force: true });
  });
  const converted = seeded.map(row => ({ id: row.id, text: row.content, createdAt: row.created_at,
    ...(row.archived_at ? { archivedAt: row.archived_at } : {}),
    ...(row.deadline ? { deadline: row.deadline } : {}),
    ...(row.completed_at ? { completedAt: row.completed_at } : {}),
  }));
  const ofType = (type: string) => converted.filter((_, i) => seeded[i].type === type);
  writeFileSync(file, JSON.stringify({ facts: ofType("fact"), goals: ofType("goal"), completedGoals: ofType("completed_goal") }));
  resetStore();
  expect(getStore().backend).toBe("file");
  return {
    memory: getStore().memory,
    rows: (): Row[] => {
      const stored = readJsonState<{ facts: Row[]; goals: Row[]; completedGoals: Row[] }>(file)!;
      return [
        ...stored.facts.map(row => ({ ...row, type: "fact", content: row.text })),
        ...stored.goals.map(row => ({ ...row, type: "goal", content: row.text })),
        ...stored.completedGoals.map(row => ({ ...row, type: "completed_goal", content: row.text, completed_at: row.completedAt })),
      ];
    },
  };
}

describe.each(["file", "supabase"] as const)("Suchvertrag #578: %s", backend => {
  test("Suche: nur aktive Fakten und offene Ziele, ohne Groß-/Kleinschreibung, älteste zuerst und limit", async () => {
    const { memory } = searchFixture(backend, [
      { type: "fact", content: "Auto archiviert", archived_at: "2026-03-01T00:00:00Z" },
      { type: "completed_goal", content: "Auto schon erledigt" },
      { type: "fact", content: "Rechnungen automatisch an Steuerberater" },
      { type: "goal", content: "Auto prüfen" },
      { type: "fact", content: "Ich fahre ein altes Auto" },
      { type: "goal", content: "Auto verkaufen" },
      { type: "fact", content: "Fahrrad behalten" },
    ]);
    expect(contents(await memory.matchingFacts("aUtO", 10))).toEqual(["Rechnungen automatisch an Steuerberater", "Ich fahre ein altes Auto"]);
    expect(contents(await memory.matchingGoals("aUtO", 10))).toEqual(["Auto prüfen", "Auto verkaufen"]);
    expect(contents(await memory.matchingFacts("auto", 1))).toEqual(["Rechnungen automatisch an Steuerberater"]);
    expect(contents(await memory.matchingGoals("auto", 1))).toEqual(["Auto prüfen"]);
    expect(await memory.matchingFacts("auto", 0)).toEqual([]);
    expect(await memory.matchingGoals("auto", 0)).toEqual([]);
    expect(await memory.matchingFacts("Motorrad", 10)).toEqual([]);
    expect(await memory.matchingGoals("Motorrad", 10)).toEqual([]);
  });

  test("completedGoalsSince: nur ab dem Zeitpunkt erreichte Ziele, zuletzt erreichte zuerst, mit limit", async () => {
    const { memory } = searchFixture(backend, [
      { type: "completed_goal", content: "Keller aufräumen", completed_at: "2026-11-20T10:00:00.000Z" },
      { type: "completed_goal", content: "nota.win live", completed_at: "2026-11-24T10:00:00.000Z" },
      { type: "goal", content: "Regelzeit entscheiden" },
      { type: "completed_goal", content: "Opus umstellen", completed_at: "2026-11-21T20:00:00.000Z" },
      { type: "fact", content: "Fakt", completed_at: "2026-11-25T10:00:00.000Z" },
    ]);
    const since = new Date("2026-11-21T19:00:00.000Z");
    const goals = await memory.completedGoalsSince(since, 10);
    expect(contents(goals)).toEqual(["nota.win live", "Opus umstellen"]);
    expect(goals.every(g => g.type === "goal" && g.completed === true && typeof g.completed_at === "string")).toBe(true);
    expect(contents(await memory.completedGoalsSince(since, 1))).toEqual(["nota.win live"]);
    expect(await memory.completedGoalsSince(new Date("2026-11-30T00:00:00.000Z"), 10)).toEqual([]);
  });

  for (const type of ["fact", "goal"] as const) {
    test(`${type}: Prozent, Unterstrich und Backslash sind wörtlich`, async () => {
      const { memory } = searchFixture(backend, [
        { type, content: "Quote 100%" }, { type, content: "Quote 1000" },
        { type, content: "Datei a_b" }, { type, content: "Datei axb" },
        { type, content: "Pfad C:\\temp" }, { type, content: "Pfad C:temp" },
      ]);
      const matching = type === "fact" ? memory.matchingFacts : memory.matchingGoals;
      expect(contents(await matching("%", 10))).toEqual(["Quote 100%"]);
      expect(contents(await matching("a_b", 10))).toEqual(["Datei a_b"]);
      expect(contents(await matching("\\", 10))).toEqual(["Pfad C:\\temp"]);
    });
  }

  test("Lesen per ID: Originaltext, richtige Art, kein Archiv oder erledigtes Ziel", async () => {
    const secret = `Auto Zugang ghp_${"Ab3dE6gH9k".repeat(4)}`;
    const { memory } = searchFixture(backend, [
      { type: "fact", content: secret }, { type: "goal", content: "Auto prüfen" },
      { type: "fact", content: "Auto archiviert", archived_at: "2026-03-01T00:00:00Z" },
      { type: "completed_goal", content: "Auto erledigt" },
    ]);
    expect(await memory.entryById("fact", "1")).toMatchObject({ content: secret, type: "fact" });
    expect(await memory.entryById("goal", "2")).toMatchObject({ content: "Auto prüfen", type: "goal" });
    for (const [type, id] of [["goal", "1"], ["fact", "2"], ["fact", "3"], ["goal", "4"], ["fact", "999"], ["goal", "999"]] as const) {
      expect(await memory.entryById(type, id)).toBeNull();
    }
  });

  for (const action of ["forget", "done", "cancel"] as const) {
    const type = action === "forget" ? "fact" : "goal";
    test(`${action}: genau gewählte ID, gleiche Texte bleiben unterscheidbar, zweiter Aufruf wirkt nicht`, async () => {
      const fixture = searchFixture(backend, [
        { type, content: "Auto prüfen" }, { type, content: "Auto prüfen" },
        { type: "fact", content: "Archiv bleibt", archived_at: "2026-03-01T00:00:00Z" },
        { type: "completed_goal", content: "Erledigt bleibt" },
        { type: type === "fact" ? "goal" : "fact", content: "Andere Art bleibt" },
      ]);
      const memory = fixture.memory;
      const apply = action === "forget" ? memory.deleteFactById : action === "done" ? memory.completeGoalById : memory.cancelGoalById;
      const before = fixture.rows().map(row => [row.id, row.type, row.content]);
      for (const id of ["3", "4", "5", "999"]) expect(await apply(id)).toBe(false);
      expect(fixture.rows().map(row => [row.id, row.type, row.content])).toEqual(before);
      expect(await apply("2")).toBe(true);
      expect(await apply("2")).toBe(false);
      expect(await memory.entryById(type, "2")).toBeNull();
      expect(await memory.entryById(type, "1")).not.toBeNull();
      const changed = fixture.rows().find(row => row.id === "2");
      if (action === "done") {
        expect(changed?.type).toBe("completed_goal");
        expect(Number.isFinite(Date.parse(String(changed?.completed_at)))).toBe(true);
      } else expect(changed).toBeUndefined();
    });

    test(`${action}: echter Befehlsdienst fragt, Auswahl per ID und Bestätigung mit Text`, async () => {
      const { memory } = searchFixture(backend, [
        { type, content: "Rechnungen automatisch an Steuerberater" },
        { type, content: "Ich fahre ein altes Auto" },
      ]);
      const choices = memoryCommandChoices();
      cleanups.push(() => choices.restore());
      const replies: string[] = [];
      const services = createBotCommandServices({ routineMenu: async () => { throw new Error("unerwartet"); } });
      const text = `/${action} Auto`;
      await runTelegramCommand({
        chat: { reply: async text => void replies.push(text) }, chatId: "4711", sessionKey: "dm:4711", agent: "general", text,
        match: commandRegistry.match(text, "telegram")!, services,
        working: () => () => {}, resetSession: async () => ({ status: "unavailable" }),
        agentTurn: async () => undefined, boardMeeting: async () => {},
      });
      const matching = type === "fact" ? memory.matchingFacts : memory.matchingGoals;
      expect(await matching("Auto", 10)).toHaveLength(2);
      expect(replies).toEqual(["Mehrere Treffer, bitte wähle einen Eintrag in der Auswahl."]);
      const [choice] = await listChoices();
      expect(JSON.parse(choice.ref!)).toEqual(["1", "2"]);
      await decideChoice(choice.id, "e1", "telegram");
      expect(contents(await matching("Auto", 10))).toEqual(["Rechnungen automatisch an Steuerberater"]);
      const title = { forget: "Vergessen", done: "Ziel erledigt", cancel: "Ziel gestrichen" }[action];
      expect(choices.notes.map(n => n.text)).toEqual([`${title}: „Ich fahre ein altes Auto".`]);
    });
  }
});
