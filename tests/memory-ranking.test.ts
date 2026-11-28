/**
 * Issue #311: Auswahl der Fakten im Gedächtnis-Kontext über den Weg, den
 * der Betrieb nimmt: src/lib/memory (Dienst):getMemoryContext(userMessage) mit
 * Supabase. Liegen die Fakten über MEMORY_CONTEXT_CHARS, entscheidet bei
 * einem Suchtext der Vektor (geprüft über embedding_fact_vectors), sonst die
 * Wortüberlappung; mindestens zehn Fakten, Ziele immer vollständig. Kein
 * Netz: Tabelle, RPCs und OpenAI kommen aus memory-fixture.ts.
 *
 * Issue #742: Die Ähnlichkeit rechnet die Datenbank (embedding_fact_similarities),
 * die Vektoren aller Fakten kommen nur noch, wenn ihr die Funktion fehlt. Die
 * Fälle oben laufen über diesen Rückfall (die Attrappe kennt die Funktion ohne
 * Vorgabe nicht), der letzte Block prüft den neuen Weg und vergleicht beide.
 */
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { getMemoryContext } from "../src/lib/memory";
import { FACT_DATE_NOTE, memorySelection } from "../src/lib/memory/context";
import { getStore, resetStore } from "../src/lib/store";
import { resetMissingSimilaritiesReport } from "../src/lib/store/supabase/memory";
import { pad, useMemoryTable, type MemoryTableOptions, type Row } from "./memory-fixture";

const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
  resetStore();
});

/** Tabelle mit Fakten und Zielen; mit Schlüssel für Embeddings */
function table(options: MemoryTableOptions, withKey = true) {
  resetStore();
  const fake = useMemoryTable(options);
  cleanups.push(() => fake.restore());
  if (withKey) process.env.OPENAI_API_KEY = "sk-test-ranking";
  return fake;
}

/** Füllwort ohne Bezug zur Frage, damit jeder Fakt das Budget belastet */
const FILLER = "ipsum ".repeat(100).trim();
const QUESTION = "Wohin geht der Urlaub nach Italien?";
const GOALS: Row[] = [
  { type: "goal", content: "Sprachkurs abschließen", completed: false },
  { type: "goal", content: "Zwölf Bücher lesen", completed: false },
  { type: "goal", content: "Balkon bepflanzen", completed: false },
];

/** Zwölf Fakten, älteste zuerst angelegt; Fakt 02 passt wörtlich zur Frage */
function factRows(withVectors = false): Row[] {
  return Array.from({ length: 12 }, (_, i) => {
    const label = `Fakt ${String(i).padStart(2, "0")}`;
    const content = i === 2 ? `${label}: Urlaub in Italien, ${FILLER}` : `${label}: ${FILLER}`;
    const row: Row = { type: "fact", content };
    // Rohe Vektoren der Zeilen: Fakt 00 und 01 passen der Bedeutung nach
    if (withVectors) row.embedding = JSON.stringify(pad(i === 0 ? [1, 0] : i === 1 ? [0.9, 0.1] : [0, 1]));
    return row;
  });
}

/** Antwort der RPC embedding_fact_vectors: Vektoren je id wie PostgREST sie liefert */
function rpcVectors(vectors: Record<string, number[]>) {
  return () => new Response(JSON.stringify(Object.entries(vectors).map(([id, v]) => ({ id: Number(id), embedding: JSON.stringify(pad(v)) }))));
}

/** Labels der Fakten in der Reihenfolge des Kontexts */
function factOrder(context: string): string[] {
  return [...context.matchAll(/^- \[[^\]]+\] (Fakt \d\d):/gm)].map(m => m[1]);
}

const GOAL_SECTION = "**Active Goals:**\n1. Sprachkurs abschließen\n2. Zwölf Bücher lesen\n3. Balkon bepflanzen";
const NOTE = (shown: number, total: number) => `_(${shown} of ${total} facts shown — most relevant to the current message)_`;

/** Lexikalisch: Fakt 02 vorn, dann neueste zuerst; Fakt 01 und 00 fallen heraus */
const LEXICAL = ["Fakt 02", "Fakt 11", "Fakt 10", "Fakt 09", "Fakt 08", "Fakt 07", "Fakt 06", "Fakt 05", "Fakt 04", "Fakt 03"];
/** Nach Vektor: Fakt 00 und 01 vorn, der Rest (gleich weit weg) neueste zuerst */
const BY_VECTOR = ["Fakt 00", "Fakt 01", "Fakt 11", "Fakt 10", "Fakt 09", "Fakt 08", "Fakt 07", "Fakt 06", "Fakt 05", "Fakt 04"];

/** Vektoren der RPC: Ids 1 bis 12 sind Fakt 00 bis 11 (Ziele kommen danach) */
const RPC_VECTORS = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [String(i + 1), i === 0 ? [1, 0] : i === 1 ? [0.9, 0.1] : [0, 1]]));

describe("Gedächtnis-Kontext über den Gedächtnis-Dienst mit Supabase", () => {
  // Vor dem Umbau rot (bis Checkbox 4 als test.failing): der Betriebsweg rankte immer nur lexikalisch (Issue #311)
  test("Fakten über Budget: Reihenfolge nach Vektor entgegen der lexikalischen, Ziele vollständig", async () => {
    const fake = table({ rows: [...factRows(), ...GOALS], embed: () => pad([1, 0]), factVectors: rpcVectors(RPC_VECTORS) });
    const context = await getMemoryContext(QUESTION);
    expect(factOrder(context)).toEqual(BY_VECTOR);
    expect(context).toContain(GOAL_SECTION);
    expect(context).toContain(NOTE(10, 12));
    expect(fake.embeddingRequests().map(r => JSON.parse(r.body).input)).toEqual([QUESTION]);
    expect(JSON.parse(fake.factVectorRequests()[0].body)).toEqual({ p_provider: "openai", p_model: "text-embedding-3-small" });
  });

  // Vor dem Umbau ebenso rot: rohe Vektoren wurden im Betrieb nie gelesen
  test("RPC meldet fehlende Migration: rohe Vektoren der Zeilen entscheiden", async () => {
    table({
      rows: [...factRows(true), ...GOALS],
      embed: () => pad([1, 0]),
      factVectors: () => new Response(JSON.stringify({ code: "PGRST202" }), { status: 404 }),
    });
    const context = await getMemoryContext(QUESTION);
    expect(factOrder(context)).toEqual(BY_VECTOR);
    expect(context).toContain(GOAL_SECTION);
  });

  for (const [name, answer] of [
    ["leere Antwort (Anbieterwechsel, laufende Umstellung)", () => new Response("[]")],
    ["Fehler", () => new Response("boom", { status: 503 })],
  ] as const) {
    test(`RPC ${name}: lexikalische Reihenfolge, rohe Vektoren bleiben unbeachtet`, async () => {
      table({ rows: [...factRows(true), ...GOALS], embed: () => pad([1, 0]), factVectors: answer });
      const context = await getMemoryContext(QUESTION);
      expect(factOrder(context)).toEqual(LEXICAL);
      expect(context).toContain(GOAL_SECTION);
      expect(context).toContain(NOTE(10, 12));
    });
  }

  test("ohne Embedding-Schlüssel: lexikalisch", async () => {
    table({ rows: [...factRows(true), ...GOALS], factVectors: rpcVectors(RPC_VECTORS) }, false);
    expect(factOrder(await getMemoryContext(QUESTION))).toEqual(LEXICAL);
  });

  test("unter Budget mit Suchtext: alle Fakten neueste zuerst, keine Embedding-Anfrage, kein Hinweis", async () => {
    const fake = table({
      rows: [{ type: "fact", content: "Alex mag Tee", created_at: "2026-03-01T12:00:00.000Z" }, { type: "fact", content: "Urlaub in Italien", created_at: "2026-04-01T12:00:00.000Z" }, ...GOALS],
      factVectors: rpcVectors({ "1": [1, 0] }),
    });
    const context = await getMemoryContext(QUESTION);
    expect(context).toBe(`**Known Facts:**\n${FACT_DATE_NOTE}\n- [2026-04-01] Urlaub in Italien\n- [2026-03-01] Alex mag Tee\n\n${GOAL_SECTION}`);
    expect(fake.embeddingRequests()).toEqual([]);
    expect(fake.factVectorRequests()).toEqual([]);
  });

  test("ohne Suchtext über Budget: gekürzt in Speicherreihenfolge, keine Embedding-Anfrage", async () => {
    const fake = table({ rows: [...factRows(true), ...GOALS], factVectors: rpcVectors(RPC_VECTORS) });
    const context = await getMemoryContext();
    expect(factOrder(context)).toEqual(["Fakt 11", "Fakt 10", "Fakt 09", "Fakt 08", "Fakt 07", "Fakt 06", "Fakt 05", "Fakt 04", "Fakt 03", "Fakt 02"]);
    expect(context).toContain(NOTE(10, 12));
    expect(context).toContain(GOAL_SECTION);
    expect(fake.embeddingRequests()).toEqual([]);
    expect(fake.factVectorRequests()).toEqual([]);
  });

  test("mindestens zehn Fakten, auch wenn schon einer das Budget sprengt; Hinweiszeile wortgleich", async () => {
    const big = "lang ".repeat(1400).trim();
    const rows: Row[] = Array.from({ length: 12 }, (_, i) => ({ type: "fact", content: `Fakt ${String(i).padStart(2, "0")}: ${big}` }));
    table({ rows }, false);
    const context = await getMemoryContext(QUESTION);
    expect(factOrder(context)).toHaveLength(10);
    expect(context.endsWith(`\n${NOTE(10, 12)}`)).toBe(true);
    expect(factOrder(context)[0]).toBe("Fakt 11");
    expect(context.startsWith(`**Known Facts:**\n${FACT_DATE_NOTE}\n- [`)).toBe(true);
  });

  test("nur Ziele: nur der Zielabschnitt; nichts gespeichert: leerer Text", async () => {
    table({ rows: GOALS });
    expect(await getMemoryContext(QUESTION)).toBe(GOAL_SECTION);
    cleanups.pop()!();
    table({ rows: [] });
    expect(await getMemoryContext(QUESTION)).toBe("");
  });
});

/** Kosinus wie im Bot: mit acht Byte je Zahl */
function cosine(a: number[], b: number[]): number {
  let product = 0;
  let lengthA = 0;
  let lengthB = 0;
  a.forEach((value, i) => {
    product += value * b[i];
    lengthA += value * value;
    lengthB += b[i] * b[i];
  });
  return product / Math.sqrt(lengthA * lengthB);
}

/**
 * Antwort der RPC embedding_fact_similarities aus denselben Vektoren, die der
 * alte Weg überträgt: je Fakt nur id und Zahl. precise: die Zahl wie der Bot
 * sie rechnet; sonst auf vier Byte gerundet, so genau wie pgvector rechnet
 */
function rpcSimilarities(vectors: Record<string, number[]>, precise = true) {
  return (query: number[]) =>
    new Response(
      JSON.stringify(
        Object.entries(vectors).map(([id, v]) => {
          const similarity = cosine(pad(v), query);
          return { id: Number(id), similarity: precise ? similarity : Math.fround(similarity) };
        }),
      ),
    );
}

describe("Rangfolge aus der Datenbank (#742)", () => {
  /** Auswahl über den alten Weg (Funktion fehlt) und den neuen, für dieselben Fakten und dieselbe Nachricht */
  async function bothWays(rows: Row[], vectors: Record<string, number[]>, query: number[], budget?: number, precise = true) {
    const run = async (options: MemoryTableOptions) => {
      const fake = table({ rows, embed: () => pad(query), ...options });
      const selection = await memorySelection(getStore().memory, QUESTION, budget === undefined ? {} : { budget });
      cleanups.pop()!();
      return { selection, fake };
    };
    // Der alte Weg meldet die fehlende Funktion einmal im Log; hier still
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    cleanups.push(() => warn.mockRestore());
    const before = await run({ factVectors: rpcVectors(vectors) });
    const after = await run({ factVectors: rpcVectors(vectors), factSimilarities: rpcSimilarities(vectors, precise) });
    return { before, after };
  }

  test("Reihenfolge nach der Ähnlichkeit aus der Datenbank, Ziele vollständig, Anfrage mit Anbieter, Modell und Suchvektor", async () => {
    const fake = table({ rows: [...factRows(), ...GOALS], embed: () => pad([1, 0]), factVectors: rpcVectors(RPC_VECTORS), factSimilarities: rpcSimilarities(RPC_VECTORS) });
    const context = await getMemoryContext(QUESTION);
    expect(factOrder(context)).toEqual(BY_VECTOR);
    expect(context).toContain(GOAL_SECTION);
    expect(context).toContain(NOTE(10, 12));
    expect(fake.embeddingRequests().map(r => JSON.parse(r.body).input)).toEqual([QUESTION]);
    expect(fake.factSimilarityRequests()).toHaveLength(1);
    expect(JSON.parse(fake.factSimilarityRequests()[0].body)).toEqual({ p_provider: "openai", p_model: "text-embedding-3-small", query_embedding: pad([1, 0]) });
  });

  test("der neue Weg überträgt keine Vektoren: kein Abruf von embedding_fact_vectors, keine Spalte embedding aus der Tabelle", async () => {
    // Rohe Vektoren in den Zeilen und eine antwortende RPC der Vektoren: Beides bliebe nicht unbemerkt
    const fake = table({ rows: [...factRows(true), ...GOALS], embed: () => pad([1, 0]), factVectors: rpcVectors(RPC_VECTORS), factSimilarities: rpcSimilarities(RPC_VECTORS) });
    expect(factOrder(await getMemoryContext(QUESTION))).toEqual(BY_VECTOR);
    expect(fake.factVectorRequests()).toEqual([]);
    const selects = fake.tableRequests().map(r => r.url.searchParams.get("select") ?? "*");
    expect(selects.length).toBeGreaterThan(0);
    for (const select of selects) {
      expect(select).not.toBe("*");
      expect(select.split(",").map(column => column.trim())).not.toContain("embedding");
    }
    // Die Antwort der neuen Funktion trägt je Fakt zwei Felder; die der alten je Fakt 1536 Zahlen
    const answer = await rpcSimilarities(RPC_VECTORS)(pad([1, 0])).text();
    expect(Object.keys(JSON.parse(answer)[0])).toEqual(["id", "similarity"]);
    expect(answer.length).toBeLessThan(12 * 60);
    expect((await rpcVectors(RPC_VECTORS)().text()).length).toBeGreaterThan(12 * 1536);
  });

  test("gleiche Auswahl wie über die Vektoren: dieselben Fakten in derselben Reihenfolge, derselbe Kontext", async () => {
    // 40 Fakten, Ähnlichkeit klar gestaffelt (Abstand weit über der Rechengenauigkeit), dazu drei ohne Vektor
    const rows: Row[] = Array.from({ length: 40 }, (_, i) => ({ type: "fact", content: `Fakt ${String(i).padStart(2, "0")}: ${FILLER}` }));
    const vectors: Record<string, number[]> = {};
    for (let i = 0; i < 40; i++) {
      if (i % 13 === 5) continue;
      const angle = (((i * 17) % 40) / 40) * Math.PI;
      vectors[String(i + 1)] = [Math.cos(angle), Math.sin(angle), ((i * 7) % 5) / 10];
    }
    for (const precise of [true, false]) {
      const { before, after } = await bothWays([...rows, ...GOALS], vectors, [0.6, 0.8, 0.1], 6000, precise);
      expect(before.fake.factVectorRequests()).toHaveLength(1);
      expect(after.fake.factVectorRequests()).toEqual([]);
      expect(after.selection.factIds.length).toBeGreaterThanOrEqual(10);
      expect(after.selection.factIds).toEqual(before.selection.factIds);
      expect(after.selection.context).toBe(before.selection.context);
    }
  });

  test("Gleichstand: gleich ähnliche Fakten behalten auf beiden Wegen die gespeicherte Reihenfolge (neuere zuerst)", async () => {
    // Fakt 00 bis 11 mit demselben Vektor: alle gleich ähnlich, die Auswahl folgt allein dem Alter
    const same = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [String(i + 1), [0.6, 0.8]]));
    const { before, after } = await bothWays([...factRows(), ...GOALS], same, [1, 0]);
    const newestFirst = ["Fakt 11", "Fakt 10", "Fakt 09", "Fakt 08", "Fakt 07", "Fakt 06", "Fakt 05", "Fakt 04", "Fakt 03", "Fakt 02"];
    expect(factOrder(before.selection.context)).toEqual(newestFirst);
    expect(factOrder(after.selection.context)).toEqual(newestFirst);
  });

  test("Vier-Byte-Abweichung: unterscheiden sich zwei Fakten erst jenseits der siebten Stelle, kann an der Grenze des Budgets der andere gewinnen", async () => {
    // Bekannt und hingenommen (Issue #742). Fakt 00 ist um ein Milliardstel ähnlicher als Fakt 01. Der Bot rechnet
    // mit acht Byte je Zahl und sieht den Unterschied; pgvector rechnet mit vier Byte, dort sind beide gleich, und
    // bei Gleichstand gewinnt der neuere (Fakt 01). Neun klar ähnlichere Fakten füllen die übrigen Plätze.
    const vectors: Record<string, number[]> = { "1": [0.800000001, 0.6], "2": [0.8, 0.6] };
    for (let i = 2; i < 11; i++) vectors[String(i + 1)] = [1, 0];
    vectors["12"] = [0, 1];
    const a = cosine(pad(vectors["1"]), pad([1, 0]));
    const b = cosine(pad(vectors["2"]), pad([1, 0]));
    expect(a).toBeGreaterThan(b);
    expect(a - b).toBeLessThan(1e-7);
    expect(Math.fround(a)).toBe(Math.fround(b));

    const { before, after } = await bothWays([...factRows(), ...GOALS], vectors, [1, 0], 1, false);
    const shared = ["Fakt 10", "Fakt 09", "Fakt 08", "Fakt 07", "Fakt 06", "Fakt 05", "Fakt 04", "Fakt 03", "Fakt 02"];
    expect(factOrder(before.selection.context)).toEqual([...shared, "Fakt 00"]);
    expect(factOrder(after.selection.context)).toEqual([...shared, "Fakt 01"]);
    // Mit der Zahl in voller Genauigkeit wählt auch der neue Weg wie der alte: Der Unterschied liegt nur an der Rechengenauigkeit
    const exact = await bothWays([...factRows(), ...GOALS], vectors, [1, 0], 1, true);
    expect(exact.after.selection.factIds).toEqual(exact.before.selection.factIds);
  });

  test("Fakten ohne Ähnlichkeit (kein Vektor, anderes Modell) stehen hinten, in gespeicherter Reihenfolge", async () => {
    table({ rows: [...factRows(), ...GOALS], embed: () => pad([1, 0]), factSimilarities: rpcSimilarities({ "3": [1, 0], "1": [0.5, 0.5] }) });
    process.env.MEMORY_CONTEXT_CHARS = "1";
    cleanups.push(() => delete process.env.MEMORY_CONTEXT_CHARS);
    expect(factOrder(await getMemoryContext(QUESTION))).toEqual(["Fakt 02", "Fakt 00", "Fakt 11", "Fakt 10", "Fakt 09", "Fakt 08", "Fakt 07", "Fakt 06", "Fakt 05", "Fakt 04"]);
  });

  for (const [name, answer] of [
    ["leere Antwort (Anbieterwechsel, laufende Umstellung)", () => new Response("[]")],
    ["Fehler", () => new Response("boom", { status: 503 })],
  ] as const) {
    test(`neue Funktion ${name}: lexikalische Reihenfolge, die Vektoren werden nicht nachgeladen`, async () => {
      const fake = table({ rows: [...factRows(true), ...GOALS], embed: () => pad([1, 0]), factVectors: rpcVectors(RPC_VECTORS), factSimilarities: answer });
      const context = await getMemoryContext(QUESTION);
      expect(factOrder(context)).toEqual(LEXICAL);
      expect(context).toContain(NOTE(10, 12));
      expect(fake.factVectorRequests()).toEqual([]);
    });
  }

  test("Datenbank ohne die Funktion: der bisherige Weg über die Vektoren, kein Fehler im Kontext, eine Zeile im Log", async () => {
    resetMissingSimilaritiesReport();
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    cleanups.push(() => warn.mockRestore());
    const fake = table({ rows: [...factRows(), ...GOALS], embed: () => pad([1, 0]), factVectors: rpcVectors(RPC_VECTORS) });
    const context = await getMemoryContext(QUESTION);
    const again = await getMemoryContext(QUESTION);
    expect(factOrder(context)).toEqual(BY_VECTOR);
    expect(again).toBe(context);
    expect(context).toContain(GOAL_SECTION);
    expect(context).toContain(NOTE(10, 12));
    expect(context).not.toMatch(/fehlt|Migration|PGRST/);
    expect(fake.factSimilarityRequests()).toHaveLength(2);
    expect(fake.factVectorRequests()).toHaveLength(2);
    const lines = warn.mock.calls.map(call => String(call[0])).filter(line => line.includes("20261122_fact_similarities.sql"));
    expect(lines).toHaveLength(1);
  });

  test("unter Budget oder ohne Suchtext: keine Anfrage an die neue Funktion", async () => {
    const fake = table({ rows: [{ type: "fact", content: "Alex mag Tee" }, ...GOALS], factSimilarities: rpcSimilarities({ "1": [1, 0] }) });
    process.env.OPENAI_API_KEY = "sk-test-ranking";
    await getMemoryContext(QUESTION);
    cleanups.pop()!();
    const over = table({ rows: [...factRows(), ...GOALS], factSimilarities: rpcSimilarities(RPC_VECTORS) });
    await getMemoryContext();
    expect(fake.factSimilarityRequests()).toEqual([]);
    expect(over.factSimilarityRequests()).toEqual([]);
    expect(over.embeddingRequests()).toEqual([]);
  });
});
