/**
 * Issue #738 (Supabase-Egress): zwei Ursachen, je mit einem Test, der ohne die
 * Reparatur scheitert.
 *
 * 1. Fakten und Ziele kamen mit select=* aus der Tabelle memory, also samt
 *    embedding (1.536 Zahlen, rund 19 KB je Fakt). Bei 945 Fakten wog eine
 *    Faktenliste rund 19 MB, und jeder Prompt lädt sie.
 *    Issue #807 ergänzt Lesen per ID für die Auswahl bei /forget, /done und
 *    /cancel: auch dabei nur die benötigten Spalten, ohne Vektor.
 * 2. Die Jobs-Ansicht schlug je Job den Titel des Gesprächs nach und baute
 *    dafür jedes Mal die ganze Telegram-Liste samt letzter Aktivität aus der
 *    Datenbank. Der Browser lädt die Ansicht bei jeder neuen Telegram-Nachricht
 *    neu: bei 21 Jobs 42 Abfragen je Nachricht und offenem Tab.
 *
 * Kein Netz: supabase-js gegen die Attrappen aus memory-fixture.ts und
 * supabase-fixture.ts, die Telegram-Liste gegen einen nachgestellten
 * Supabase-Client, der Abrufe zählt.
 */
import { afterEach, describe, expect, test } from "bun:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import { writeStatus, type JobStatus } from "../src/lib/jobs/store";
import { getStore, resetStore } from "../src/lib/store";
import { activitySince } from "../src/lib/store/supabase/message-reads";
import { FACT_COLUMNS, GOAL_COLUMNS } from "../src/lib/store/supabase/memory";
import { createBotJobs } from "../src/web/bot-jobs";
import { createTelegramSource } from "../src/web/bot-telegram";
import type { WebServer } from "../src/web/server";
import { fakeDeps, tempRoot } from "./jobs-fixture";
import { pad, useMemoryTable, type Row } from "./memory-fixture";
import { FAKE_SUPABASE_URL, useFakeSupabase } from "./supabase-fixture";
import { topicServer } from "./topic-fixture";

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** Store neu wählen, damit die Umgebung der Attrappe gilt */
function freshMemory() {
  resetStore();
  return getStore().memory;
}

/** Spaltenliste, wie supabase-js sie schickt (ohne Leerzeichen) */
const sent = (columns: string) => columns.replace(/\s/g, "");

describe("Fakten und Ziele kommen ohne Vektor", () => {
  const VECTOR = JSON.stringify(pad([0.1, 0.2, 0.3]));
  const ROWS: Row[] = [
    { type: "fact", content: "wohnt in Köln", embedding: VECTOR, embedding_model: "openai:text-embedding-3-small", archived_at: null, revised_at: null, metadata: {}, priority: 0 },
    { type: "fact", content: "trinkt Tee", embedding: VECTOR, embedding_model: "openai:text-embedding-3-small", archived_at: null, revised_at: "2026-10-02T09:00:00.000Z", metadata: {}, priority: 0 },
    { type: "fact", content: "alte Adresse", embedding: VECTOR, archived_at: "2026-10-03T09:00:00.000Z", revised_at: null },
    { type: "goal", content: "Bericht schreiben", embedding: VECTOR, deadline: "2026-12-01T00:00:00.000Z", completed_at: null },
  ];

  function table() {
    const fake = useMemoryTable({ rows: ROWS.map(row => ({ ...row })) });
    cleanups.push(() => fake.restore());
    return fake;
  }

  /** Keine Abfrage auf memory holt alle Spalten oder den Vektor */
  function expectLean(fake: ReturnType<typeof table>, columns: string) {
    const selects = fake.tableRequests().map(r => r.url.searchParams.get("select"));
    expect(selects.length).toBeGreaterThan(0);
    for (const select of selects) expect(select).toBe(sent(columns));
  }

  test("Faktenliste: nur die Spalten eines Fakts, kein embedding in der Antwort", async () => {
    const fake = table();
    const facts = await freshMemory().facts();
    expect(facts.map(f => f.content)).toEqual(["trinkt Tee", "wohnt in Köln"]);
    expectLean(fake, FACT_COLUMNS);
    for (const fact of facts) expect(Object.keys(fact).sort()).toEqual(["content", "created_at", "id", "revised_at", "type"]);
    // Rund 19 KB je Fakt mit Vektor; ohne bleibt die Liste klein
    expect(JSON.stringify(facts).length).toBeLessThan(400);
    expect(JSON.stringify(fake.table).length).toBeGreaterThan(10_000);
  });

  test("Delta für Resume-Prompts, Suche per Teiltext und Archiv: ebenfalls ohne Vektor", async () => {
    const fake = table();
    const changed = await freshMemory().changedSince(new Date("2026-10-02T08:00:00.000Z"));
    expect(changed.map(f => f.content)).toEqual(["trinkt Tee"]);
    expect((await freshMemory().matchingFacts("Köln", 5)).map(f => f.content)).toEqual(["wohnt in Köln"]);
    for (const request of fake.tableRequests()) expect([sent(FACT_COLUMNS), sent(GOAL_COLUMNS)]).toContain(request.url.searchParams.get("select")!);
    const before = fake.tableRequests().length;
    const archived = await freshMemory().archivedFacts();
    expect(archived.map(f => [f.content, f.archived_at])).toEqual([["alte Adresse", "2026-10-03T09:00:00.000Z"]]);
    const [archiveRequest] = fake.tableRequests().slice(before);
    expect(archiveRequest.url.searchParams.get("select")).toBe(sent(`${FACT_COLUMNS}, archived_at`));
    expect(JSON.stringify([changed, archived])).not.toContain("embedding");
  });

  test("Ziele: offene Liste und Suche mit Frist, ohne Vektor", async () => {
    const fake = table();
    const goals = await freshMemory().activeGoals();
    expect(goals).toMatchObject([{ type: "goal", content: "Bericht schreiben", deadline: "2026-12-01T00:00:00.000Z" }]);
    expect((await freshMemory().matchingGoals("Bericht", 5)).map(g => g.content)).toEqual(["Bericht schreiben"]);
    expectLean(fake, GOAL_COLUMNS);
    expect(JSON.stringify(goals)).not.toContain("embedding");
  });

  test.each([
    ["fact", "2", FACT_COLUMNS],
    ["goal", "4", GOAL_COLUMNS],
  ] as const)("Lesen per ID (%s): nur die benötigten Spalten, ohne Vektor", async (type, id, columns) => {
    const fake = table();
    const entry = await freshMemory().entryById(type, id);
    expectLean(fake, columns);
    const row = fake.table.find(row => row.id === id)!;
    expect(entry).toMatchObject({ id, type, content: row.content, created_at: row.created_at });
    expect(entry).not.toHaveProperty("embedding");
    expect(Object.keys(entry!).sort()).toEqual(sent(columns).split(",").sort());
    expect(fake.tableRequests()).toHaveLength(1);
    const params = fake.tableRequests()[0].url.searchParams;
    expect(params.get("id")).toBe(`eq.${id}`);
    expect(params.get("type")).toBe(`eq.${type}`);
    expect(params.get("limit")).toBe("1");
    expect(params.get("archived_at")).toBe(type === "fact" ? "is.null" : null);
  });

  test.each(["Faktenliste", "Lesen per ID"])("Datenbank vor der Archiv-Migration: %s mit den Spalten von damals", async mode => {
    const selects: string[] = [];
    const fact = { id: "7", type: "fact", content: "wohnt in Köln", created_at: "2026-09-01T08:00:00.000Z" } as const;
    const fake = useFakeSupabase({
      respond(request) {
        if (request.url.origin !== FAKE_SUPABASE_URL || request.url.pathname !== "/rest/v1/memory") return undefined;
        const params = request.url.searchParams;
        const select = params.get("select") ?? "";
        selects.push(select);
        // Ohne die Migration kennt die Tabelle weder archived_at noch revised_at
        if (params.has("archived_at") || /archived_at|revised_at/.test(select)) {
          return new Response(JSON.stringify({ code: "42703", message: "column does not exist" }), { status: 400, headers: { "Content-Type": "application/json" } });
        }
        return new Response(JSON.stringify([fact]), { status: 200, headers: { "Content-Type": "application/json" } });
      },
    });
    cleanups.push(() => fake.restore());
    const memory = freshMemory();
    if (mode === "Lesen per ID") expect(await memory.entryById("fact", "7")).toEqual(fact);
    else expect(await memory.facts()).toEqual([fact]);
    expect(selects).toEqual([sent(FACT_COLUMNS), "id,type,content,created_at"]);
    const requests = fake.requests.filter(r => r.url.pathname === "/rest/v1/memory");
    expect(requests.map(r => r.url.searchParams.get("archived_at"))).toEqual(["is.null", null]);
    for (const { url } of requests) {
      expect(url.searchParams.get("type")).toBe("eq.fact");
      if (mode === "Lesen per ID") {
        expect(url.searchParams.get("id")).toBe("eq.7");
        expect(url.searchParams.get("limit")).toBe("1");
      }
    }
  });
});

/**
 * Nachgestellter Supabase-Client für die Aktivitätsabfrage der Telegram-Liste
 * (messages, session_key und created_at ab einem Zeitpunkt): zählt jeden Abruf
 * und antwortet mit den Zeilen des Chats ab `since`, neueste zuerst.
 */
function countingClient(rows: { chat_id: string; session_key: string; created_at: string }[]) {
  const calls: { table: string; columns: string; chatId: string; since: string; limit: number }[] = [];
  const client = {
    from(table: string) {
      const call = { table, columns: "", chatId: "", since: "", limit: 0 };
      const query = {
        select(columns: string) { call.columns = columns; return query; },
        eq(_column: string, value: string) { call.chatId = value; return query; },
        gte(_column: string, value: string) { call.since = value; return query; },
        order() { return query; },
        limit(limit: number) {
          call.limit = limit;
          calls.push(call);
          const data = rows
            .filter(row => row.chat_id === call.chatId && row.created_at >= call.since)
            .sort((a, b) => b.created_at.localeCompare(a.created_at))
            .slice(0, limit)
            .map(({ session_key, created_at }) => ({ session_key, created_at }));
          return Promise.resolve({ data, error: null });
        },
      };
      return query;
    },
  };
  return { client: client as unknown as SupabaseClient, calls };
}

describe("Jobs-Ansicht: Titel ohne Datenbank", () => {
  const GROUP = "-1001234567890";
  const USER = "4242";
  const NOW = Date.parse("2026-11-18T19:40:00.000Z");
  const servers: WebServer[] = [];

  async function setup() {
    const { root, cleanup } = tempRoot("egress-738-");
    cleanups.push(async () => {
      for (const server of servers.splice(0)) await server.stop({ graceMs: 50 });
      cleanup();
    });
    // 21 Jobs wie am 18.11.2026: einer läuft, 20 beendete, alle aus Telegram-Gesprächen
    const targets = [...Array.from({ length: 16 }, (_, i) => ({ chatId: GROUP, topicId: 400 + (i % 6) })), ...Array.from({ length: 5 }, () => ({}))];
    for (const [i, target] of targets.entries()) {
      const running = i === 0;
      const status: JobStatus = {
        version: 1, id: `20261118-1${String(i).padStart(2, "0")}000-00${String(i).padStart(4, "0")}`, title: `Auftrag ${i}`, run: 1,
        createdAt: "2026-11-18T10:00:00Z", startedAt: "2026-11-18T10:00:05Z", phase: running ? "running" : "ended", maxHours: 2, fullAccess: false,
        target, ...(running ? { claude: { pid: 70000, identity: "start-70000" } } : { outcome: "done", endedAt: `2026-11-18T1${i % 10}:30:00Z`, notice: { state: "sent", attempts: 1 } }),
      } as JobStatus;
      await writeStatus(root, status);
    }
    const rows = [
      { chat_id: USER, session_key: `dm:${USER}`, created_at: "2026-11-18T19:20:00.000000+00:00" },
      ...Array.from({ length: 6 }, (_, i) => ({ chat_id: GROUP, session_key: `topic:${GROUP}:${400 + i}`, created_at: `2026-11-18T19:3${i}:00.000000+00:00` })),
    ];
    const db = countingClient(rows);
    let titleReads = 0;
    const telegram = createTelegramSource({
      userId: USER,
      groupId: () => GROUP,
      topicNames: async () => {
        titleReads++;
        return Object.fromEntries(Array.from({ length: 6 }, (_, i) => [String(400 + i), `Projekt ${i}`]));
      },
      topicMapping: () => ({}),
      history: async () => [],
      activity: async () => [],
      activitySince: (chatId, since) => activitySince(db.client, chatId, since),
      now: () => NOW,
      log: () => {},
    });
    const deps = fakeDeps(root, { now: () => new Date(NOW) });
    const jobs = createBotJobs({ deps, userId: USER, groupId: () => GROUP, home: "/Users/alex" });
    const ctx = await topicServer(root, servers, null, { telegram, jobs });
    return { ctx, db, titleReads: () => titleReads };
  }

  test("Start, Tabs, viele Gespräche: die Liste fragt die Datenbank, die Jobs-Ansicht nicht", async () => {
    const { ctx, db, titleReads } = await setup();
    // Start des Web-Servers: noch kein Abruf
    expect(db.calls).toEqual([]);

    // Erster Tab lädt die Gesprächsliste: je Chat einmal der ganze Zeitraum
    const first = await (await ctx.api("/api/conversations")).json();
    expect(first.telegram.topics.map((t: { title: string }) => t.title).slice(0, 2)).toEqual(["Projekt 5", "Projekt 4"]);
    expect(db.calls.map(c => c.chatId).sort()).toEqual([GROUP, USER].sort());
    expect(db.calls.every(c => c.table === "messages" && c.columns === "session_key, created_at" && c.since.startsWith("2026-09-19"))).toBe(true);

    // Ein Tab, der sich neu verbindet, lädt die Liste erneut: je Chat nur das Fortschreiben
    await ctx.api("/api/conversations");
    expect(db.calls).toHaveLength(4);
    expect(db.calls.slice(2).every(c => c.since.startsWith("2026-11-18T19:"))).toBe(true);

    // Jobs-Ansicht: 21 Jobs, jeder mit Gesprächstitel. Vor der Reparatur 42 Abrufe je Laden
    const before = db.calls.length;
    const readsBefore = titleReads();
    const body = await (await ctx.api("/api/jobs")).json();
    expect(body.jobs).toHaveLength(21);
    expect(body.jobs.map((j: { conversation: { name: string } }) => j.conversation.name).sort().slice(0, 7)).toEqual(
      ["Direktchat", "Direktchat", "Direktchat", "Direktchat", "Direktchat", "Projekt 0", "Projekt 0"],
    );
    expect(db.calls.length - before).toBe(0);
    // Sieben verschiedene Gespräche (sechs Topics, Direktchat), jeder Titel einmal nachgeschlagen statt 21-mal
    expect(titleReads() - readsBefore).toBe(7);

    // Der Browser lädt die Ansicht bei jeder neuen Telegram-Nachricht neu: zehn Nachrichten, kein Abruf
    for (let i = 0; i < 10; i++) expect((await ctx.api("/api/jobs")).status).toBe(200);
    expect(db.calls.length - before).toBe(0);
  });
});
