/**
 * Issue #742: Die Rangfolge der Fakten für den Prompt rechnet die Datenbank
 * (embedding_fact_similarities aus db/migrations/20261122_fact_similarities.sql).
 * Hier gegen echtes PostgreSQL mit pgvector und das echte Schema
 * (tests/pg-harness.ts): Für dieselben Fakten und dieselbe Nachricht wählt
 * der neue Weg dieselben Fakten wie der alte, der die Vektoren aller Fakten
 * holte, und er überträgt keine Vektoren mehr. Ersetzt ist nur der
 * Embedding-Anbieter. Alle Daten sind erfunden.
 *
 * Zwei Dinge sind benannt und hingenommen:
 * - Gleichstand: Gleich ähnliche Fakten behalten auf beiden Wegen die
 *   gespeicherte Reihenfolge (neuere zuerst).
 * - Vier-Byte-Abweichung: pgvector rechnet mit vier Byte je Zahl, der Bot
 *   rechnete mit acht. Die Ähnlichkeit weicht darum ab etwa der siebten
 *   Stelle ab. Liegen zwei Fakten enger beieinander, kann an der Grenze des
 *   Budgets der andere gewinnen (durchgespielt in tests/memory-ranking.test.ts).
 *
 * Braucht TEST_PG_URL oder TEST_PG_BIN; ohne beide übersprungen, in der CI ein
 * Fehler.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import type { SQL } from "bun";
import { clearRegistryCache } from "../supabase/functions/_shared/embedding";
import { embedWithConfig, factSimilaritiesFor, factVectorsFor } from "../src/lib/embedding";
import { memorySelection } from "../src/lib/memory/context";
import { getStore, resetStore } from "../src/lib/store";
import { resetMissingSimilaritiesReport } from "../src/lib/store/supabase/memory";
import { resetSupabaseClient } from "../src/lib/supabase";
import { pgAvailable, pgErrno, postgrestFetch, respondViaPg, startPg, vec, type PgServer } from "./pg-harness";
import { FAKE_SUPABASE_URL, useFakeSupabase } from "./supabase-fixture";

const available = pgAvailable();

if (!available.ok && process.env.CI) {
  test("PostgreSQL für die Rangfolge der Fakten ist in der CI eingerichtet", () => {
    throw new Error(`${available.reason}: der Dienst pgvector in .github/workflows/check.yml fehlt`);
  });
}

const DIMENSIONS = 1536;
const MODEL = "openai:text-embedding-3-small";
const OPENAI = { provider: "openai" as const, model: "text-embedding-3-small" };
const QUESTION = "Was weißt du über die Werkstatt am Hafen?";

/** Fester Zufall (mulberry32): dieselben Vektoren in jedem Lauf */
function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const dot = (a: number[], b: number[]) => a.reduce((sum, value, i) => sum + value * b[i], 0);
const scaled = (a: number[], factor: number) => a.map(value => value * factor);
const unit = (a: number[]) => scaled(a, 1 / Math.sqrt(dot(a, a)));

/** Kosinus wie im Bot (src/lib/memory/context.ts): mit acht Byte je Zahl */
function cosine(a: number[], b: number[]): number {
  const scale = Math.sqrt(dot(a, a) * dot(b, b));
  return scale === 0 ? 0 : dot(a, b) / scale;
}

/** Suchvektor mit 1536 krummen Werten, wie ein Anbieter ihn liefert */
const QUERY = (() => {
  const next = random(742);
  return unit(Array.from({ length: DIMENSIONS }, () => next() - 0.5));
})();

/**
 * Vektor mit der Ähnlichkeit `similarity` zum Suchvektor: Anteil des
 * Suchvektors plus Rauschen, das zu ihm senkrecht steht. So ist der Abstand
 * zweier Fakten gewählt und liegt weit über der Rechengenauigkeit
 */
function vectorWith(similarity: number, seed: number): number[] {
  const next = random(seed);
  const noise = Array.from({ length: DIMENSIONS }, () => next() - 0.5);
  const along = dot(noise, QUERY);
  const across = unit(noise.map((value, i) => value - along * QUERY[i]));
  const rest = Math.sqrt(1 - similarity * similarity);
  return QUERY.map((value, i) => similarity * value + rest * across[i]);
}

describe.skipIf(!available.ok)("Rangfolge der Fakten gegen das echte Schema (#742)", () => {
  let pg: PgServer;
  let service: SQL;
  let fake: ReturnType<typeof useFakeSupabase>;
  /** Antworten der Datenbank-Schnittstelle: Pfad, Spaltenauswahl und Größe des Körpers in Bytes */
  let answers: { path: string; select: string | null; bytes: number }[];
  const undo: (() => void)[] = [];

  beforeAll(async () => {
    pg = await startPg();
    await pg.applySchema();
    service = await pg.connect("service_role");
  }, 60_000);

  afterAll(async () => {
    await pg?.close();
  });

  beforeEach(async () => {
    await pg.admin.unsafe("TRUNCATE public.memory RESTART IDENTITY CASCADE");
    answers = [];
    const viaPg = respondViaPg(service, FAKE_SUPABASE_URL);
    fake = useFakeSupabase({
      respond(request) {
        if (request.url.origin === "https://api.openai.com") return new Response(JSON.stringify({ data: [{ embedding: QUERY }] }));
        return viaPg(request)?.then(async answer => {
          const body = await answer.text();
          answers.push({ path: request.url.pathname, select: request.url.searchParams.get("select"), bytes: Buffer.byteLength(body) });
          return new Response(body, { status: answer.status, headers: answer.headers });
        });
      },
    });
    process.env.OPENAI_API_KEY = "sk-test-rangfolge";
    clearRegistryCache();
    resetMissingSimilaritiesReport();
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    undo.push(() => warn.mockRestore());
    // Anbieter festhalten, sonst liefern beide Funktionen nichts
    expect(await embedWithConfig("Anbieter festhalten")).not.toBeNull();
    answers = [];
  });

  afterEach(async () => {
    while (undo.length) undo.pop()!();
    fake.restore();
    clearRegistryCache();
    resetStore();
    resetSupabaseClient();
    await pg.admin.unsafe("DO $$ BEGIN IF to_regprocedure('public.fact_similarities_weg(text, text, vector)') IS NOT NULL THEN ALTER FUNCTION public.fact_similarities_weg(text, text, vector) RENAME TO embedding_fact_similarities; END IF; END $$");
  });

  const memory = () => getStore().memory;
  let seeded = 0;
  /** Fakt anlegen; jeder eine Minute jünger als der vorige, damit die gespeicherte Reihenfolge feststeht */
  const seed = async (content: string, vector: number[] | null, options: { model?: string; archived?: boolean } = {}): Promise<string> => {
    const createdAt = new Date(Date.parse("2026-10-01T08:00:00.000Z") + ++seeded * 60_000).toISOString();
    const model = options.model ?? MODEL;
    // Ein fremdes Modell ließe der Schreibschutz nicht zu; solche Zeilen gibt es nur als Altbestand
    if (model !== MODEL) await pg.admin.unsafe("SET session_replication_role = replica");
    try {
      const rows = await pg.admin.unsafe(
        "INSERT INTO public.memory (type, content, embedding, embedding_model, created_at, archived_at) VALUES ('fact', $1, $2::vector, $3, $4::timestamptz, $5::timestamptz) RETURNING id",
        [content, vector ? vec(vector) : null, vector ? model : null, createdAt, options.archived ? createdAt : null],
      );
      return String(rows[0].id);
    } finally {
      if (model !== MODEL) await pg.admin.unsafe("SET session_replication_role = DEFAULT");
    }
  };
  /** Die neue Funktion aus dem Weg nehmen: wie eine Datenbank ohne die Migration */
  const withoutFunction = async <T>(run: () => Promise<T>): Promise<T> => {
    await pg.admin.unsafe("ALTER FUNCTION public.embedding_fact_similarities(text, text, vector) RENAME TO fact_similarities_weg");
    try {
      return await run();
    } finally {
      await pg.admin.unsafe("ALTER FUNCTION public.fact_similarities_weg(text, text, vector) RENAME TO embedding_fact_similarities");
    }
  };
  const select = async (budget: number) => {
    answers = [];
    resetStore();
    const selection = await memorySelection(memory(), QUESTION, { budget });
    return { selection, answers: [...answers] };
  };
  const rpc = (name: string) => `/rest/v1/rpc/${name}`;

  /** 60 Fakten mit gestaffelter Ähnlichkeit (Abstand 0,02), dazu Sonderfälle; liefert die Kennungen */
  async function seedFacts() {
    const ids: Record<string, string> = {};
    for (let i = 0; i < 60; i++) {
      // Reihenfolge der Ähnlichkeit quer zur Reihenfolge des Alters
      const rank = (i * 23) % 60;
      ids[`fakt-${i}`] = await seed(`Fakt ${String(i).padStart(2, "0")}: erfundener Inhalt Nummer ${i} über die Werkstatt am Hafen, mit genug Text dahinter, damit alle Fakten zusammen das Budget sprengen.`, vectorWith(0.91 - 0.02 * rank, 1000 + i));
    }
    ids.ohneVektor = await seed("Fakt ohne Vektor: noch nicht gerechnet.", null);
    ids.archiviert = await seed("Archivierter Fakt: wäre der ähnlichste.", vectorWith(0.99, 2001), { archived: true });
    ids.fremdesModell = await seed("Fakt eines anderen Modells: wäre fast der ähnlichste.", vectorWith(0.98, 2002), { model: "gemini:gemini-embedding-2" });
    ids.nullvektor = await seed("Fakt mit Nullvektor: hat keine Richtung.", Array.from({ length: DIMENSIONS }, () => 0));
    return ids;
  }

  test("gleiche Auswahl wie über die Vektoren aller Fakten, für dieselben Fakten und dieselbe Nachricht", async () => {
    const ids = await seedFacts();
    for (const budget of [1, 900, 2500, 6000]) {
      const before = await withoutFunction(() => select(budget));
      const after = await select(budget);
      // Der alte Weg lief wirklich über die Vektoren, der neue nicht
      expect(before.answers.map(a => a.path)).toContain(rpc("embedding_fact_vectors"));
      expect(after.answers.map(a => a.path)).toContain(rpc("embedding_fact_similarities"));
      expect(after.answers.map(a => a.path)).not.toContain(rpc("embedding_fact_vectors"));
      expect(after.selection.factIds.length).toBeGreaterThanOrEqual(10);
      expect(after.selection.factIds.length).toBeLessThan(64);
      expect(after.selection.factIds).toEqual(before.selection.factIds);
      expect(after.selection.context).toBe(before.selection.context);
      expect(after.selection.factIds).not.toContain(ids.archiviert);
    }
    // Der ähnlichste Fakt steht vorn: Rang 0 hat i = 0
    expect((await select(1)).selection.factIds[0]).toBe(ids["fakt-0"]);
  });

  test("der neue Weg überträgt keine Vektoren: je Fakt nur Kennung und Zahl, ein Bruchteil der alten Antwort", async () => {
    await seedFacts();
    const before = await withoutFunction(() => select(1));
    const after = await select(1);
    const old = before.answers.find(a => a.path === rpc("embedding_fact_vectors"))!;
    const neu = after.answers.find(a => a.path === rpc("embedding_fact_similarities"))!;
    // 61 Fakten mit Vektor des Modells: alt rund 19 KB je Fakt, neu unter 60 Bytes
    expect(old.bytes).toBeGreaterThan(61 * 10_000);
    expect(neu.bytes).toBeLessThan(61 * 60);
    // Keine andere Antwort des neuen Wegs trägt Vektoren: keine Spalte embedding, kein select=*, nichts Großes
    for (const answer of after.answers) {
      expect(answer.path).not.toBe(rpc("embedding_fact_vectors"));
      if (answer.path === "/rest/v1/memory") {
        expect(answer.select).not.toBeNull();
        expect(answer.select).not.toBe("*");
        expect(answer.select!.split(",").map(column => column.trim())).not.toContain("embedding");
      }
    }
    expect(after.answers.reduce((sum, a) => sum + a.bytes, 0)).toBeLessThan(old.bytes / 20);
    const rows = (await (await postgrestFetch(service, FAKE_SUPABASE_URL)(`${FAKE_SUPABASE_URL}${rpc("embedding_fact_similarities")}`, { method: "POST", body: JSON.stringify({ p_provider: "openai", p_model: "text-embedding-3-small", query_embedding: QUERY }) })).json()) as Record<string, unknown>[];
    expect(rows).toHaveLength(61);
    for (const row of rows) expect(Object.keys(row).sort()).toEqual(["id", "similarity"]);
  });

  test("dieselben Filter wie embedding_fact_vectors: gleiches Modell, nicht archiviert, nur mit Vektor; Nullvektor zählt 0", async () => {
    const ids = await seedFacts();
    const target = { url: FAKE_SUPABASE_URL, key: "test-service-key" };
    const rest = postgrestFetch(service, FAKE_SUPABASE_URL);
    const vectors = (await factVectorsFor(OPENAI, target, rest)) as Map<string, number[]>;
    const similarities = (await factSimilaritiesFor({ vector: QUERY, config: OPENAI }, target, rest)) as Map<string, number>;
    expect([...similarities.keys()].sort()).toEqual([...vectors.keys()].sort());
    expect(similarities.size).toBe(61);
    for (const absent of [ids.ohneVektor, ids.archiviert, ids.fremdesModell]) expect(similarities.has(absent)).toBe(false);
    // pgvector liefert für den Nullvektor NaN; die Funktion gibt wie bisher der Bot 0 zurück
    expect(similarities.get(ids.nullvektor)).toBe(0);
    expect(cosine(vectors.get(ids.nullvektor)!, QUERY)).toBe(0);

    // Anderer Anbieter als festgehalten: beide Funktionen liefern nichts
    const gemini = { provider: "gemini" as const, model: "gemini-embedding-2" };
    expect(await factSimilaritiesFor({ vector: QUERY, config: gemini }, target, rest)).toEqual(new Map());
    expect(await factVectorsFor(gemini, target, rest)).toEqual(new Map());
  });

  test("Vier-Byte-Abweichung: Datenbank und Bot weichen je Fakt um weniger als ein Millionstel ab", async () => {
    await seedFacts();
    const target = { url: FAKE_SUPABASE_URL, key: "test-service-key" };
    const rest = postgrestFetch(service, FAKE_SUPABASE_URL);
    const vectors = (await factVectorsFor(OPENAI, target, rest)) as Map<string, number[]>;
    const similarities = (await factSimilaritiesFor({ vector: QUERY, config: OPENAI }, target, rest)) as Map<string, number>;
    let largest = 0;
    for (const [id, vector] of vectors) largest = Math.max(largest, Math.abs(cosine(vector, QUERY) - similarities.get(id)!));
    // Benannt und hingenommen: Fakten, die enger als das beieinanderliegen, können die Plätze tauschen.
    // Die 60 Fakten hier liegen 0,02 auseinander, darum ist ihre Reihenfolge auf beiden Wegen dieselbe.
    expect(largest).toBeLessThan(1e-6);
  });

  test("Gleichstand: Fakten mit demselben Vektor behalten auf beiden Wegen die gespeicherte Reihenfolge (neuere zuerst)", async () => {
    const shared = vectorWith(0.5, 3001);
    const ids: string[] = [];
    for (let i = 0; i < 14; i++) ids.push(await seed(`Zwilling ${String(i).padStart(2, "0")}: gleicher Vektor, anderes Alter, mit etwas Text dahinter.`, shared));
    const top = await seed("Der ähnlichste Fakt, älter angelegt als gedacht.", vectorWith(0.9, 3002));
    const newestFirst = [top, ...[...ids].reverse().slice(0, 9)];
    const before = await withoutFunction(() => select(1));
    const after = await select(1);
    expect(before.selection.factIds).toEqual(newestFirst);
    expect(after.selection.factIds).toEqual(newestFirst);
  });

  test("Datenbank ohne die Funktion: der bisherige Weg läuft, mit einer Zeile im Log; nach der Migration der neue", async () => {
    await seedFacts();
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    undo.push(() => warn.mockRestore());
    const fallback = await withoutFunction(async () => {
      const first = await select(900);
      const second = await select(900);
      expect(second.selection.context).toBe(first.selection.context);
      return first;
    });
    expect(fallback.answers.map(a => a.path)).toContain(rpc("embedding_fact_vectors"));
    expect(fallback.selection.context).toContain("facts shown");
    expect(warn.mock.calls.map(call => String(call[0])).filter(line => line.includes("20261122_fact_similarities.sql"))).toHaveLength(1);
    const after = await select(900);
    expect(after.answers.map(a => a.path)).not.toContain(rpc("embedding_fact_vectors"));
    expect(after.selection.context).toBe(fallback.selection.context);
  });

  test("Rechte: nur der Server-Schlüssel darf die Funktion ausführen", async () => {
    const call = `SELECT count(*) AS n FROM public.embedding_fact_similarities('openai', 'text-embedding-3-small', '${vec([1])}'::vector)`;
    expect(Number((await service.unsafe(call))[0].n)).toBe(0);
    for (const role of ["anon", "authenticated"]) {
      const client = await pg.connect(role);
      // Direkt awaited, nie über expect().rejects (#744, #746)
      expect(await pgErrno(() => client.unsafe(call))).toBe("42501");
    }
  });
});
