/**
 * Issue #324, umgestellt in Issue #372: die Datenbankprüfung von tybo
 * pruefen (databaseCheck in src/setup/checks/specials.ts) mit den echten
 * Anbietern gegen eine Netz-Attrappe. Ein HTTP-Fehler bei messages, auch mit
 * unlesbarem Antwortkörper, ist ein Fehler und bricht den Bericht nicht ab;
 * memory wird dann nicht mehr gelesen (keine Folgeprüfung auf einer
 * Datenbank, die schon scheitert). Ein Fehler bei memory ist eine Warnung.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { collectReport, formatReport, reportExitCode } from "../src/setup/checks/report";
import { databaseCheck } from "../src/setup/checks/specials";
import type { HttpFetch } from "../src/setup/context";
import { LOCAL_SUPABASE_URL } from "../src/setup/local-supabase";
import type { SetupStep } from "../src/setup/model";
import { createProviders } from "../src/setup/providers";
import { databaseStep } from "../src/setup/steps/database";
import { FULL_SCHEMA_SQL_HINT } from "../src/setup/supabase-manual";
import { cleanup, FAKE, fakeRun, leakedSecrets, makeCtx, SELF_DB_URL } from "./setup-fixture";
import { fakeDb, fakeFetch } from "./schema-probe-fixture";

afterAll(cleanup);

const ANON = "sb_publishable_attrappe456geheim";
const ENV = `WEB_ENABLED=true\nWEB_PASSWORD=${FAKE.webPassword}\nSUPABASE_URL=${FAKE.supabaseUrl}\nSUPABASE_ANON_KEY=${ANON}\n`;

const SERVICE_ENV = `WEB_ENABLED=true\nWEB_PASSWORD=${FAKE.webPassword}\nSUPABASE_URL=${FAKE.supabaseUrl}\nSUPABASE_SERVICE_ROLE_KEY=${FAKE.serviceKey}\n`;

async function report(respond: (path: string, url: string) => Response | Promise<Response>, env = ENV, steps: readonly SetupStep[] = []) {
  const paths: string[] = [];
  const requests: { url: string; method: string }[] = [];
  const fetch: HttpFetch = async (url, init) => {
    const path = new URL(url).pathname;
    paths.push(path);
    requests.push({ url, method: init?.method ?? "GET" });
    return respond(path, url);
  };
  const ctx = await makeCtx({ env, overrides: { fetch } });
  const providers = createProviders({ fetch, run: fakeRun(), subprocessEnv: () => ({}) });
  const realCtx = { ...ctx, providers };
  const r = await collectReport({ ctx: realCtx, steps, specials: [databaseCheck] });
  return { ctx: realCtx, report: r, setup: r.lines.find(l => l.section === "Einrichtung" && l.label === "Datenbank"), requests, paths,
    lines: r.lines.filter(l => l.section === "Datenbank").map(l => ({ label: l.label, status: l.status, detail: l.detail })), exit: reportExitCode(r) };
}

describe("Datenbank im Prüfbericht", () => {
  test("HTTP-Fehler für messages mit unlesbarem Körper: Fehler, memory wird nicht gelesen, Bericht entsteht", async () => {
    const r = await report(path =>
      path === "/rest/v1/messages"
        ? ({ ok: false, status: 500, text: () => Promise.reject(new Error("Verbindung beim Lesen abgerissen")), body: null } as unknown as Response)
        : Response.json([]),
    );
    // Danach nur die erste Frage der Schemaprobe (messages, limit=0): HTTP 500 heißt nicht prüfbar, keine weitere Anfrage, keine Zeile „Schema“
    expect(r.paths).toEqual(["/rest/v1/messages", "/rest/v1/messages"]);
    expect(r.lines).toEqual([{ label: "Verbindung", status: "fail", detail: "Das Projekt antwortet nicht (HTTP 500). Ist es pausiert? Im Dashboard von Supabase „Restore project“ bzw. „Resume project“ wählen." }]);
    expect(r.exit).toBe(1);
  });

  test("messages lesbar, memory mit HTTP-Fehler: Warnung mit Status, Exit 0", async () => {
    const r = await report(path => (path === "/rest/v1/messages" ? Response.json([]) : new Response("", { status: 500 })));
    expect(r.paths.slice(0, 2)).toEqual(["/rest/v1/messages", "/rest/v1/memory"]);
    expect(r.lines.slice(0, 2)).toEqual([
      { label: "Verbindung", status: "pass", detail: "Supabase erreichbar, Tabelle messages lesbar." },
      { label: "Tabelle memory", status: "warn", detail: "nicht lesbar (HTTP 500)" },
    ]);
    // Schemaprobe (Issue #560): HTTP 500 heißt nicht prüfbar, nie „Migration fehlt“
    expect(r.lines[2]).toMatchObject({ label: "Schema", status: "warn" });
    expect(r.lines[2].detail).toContain("nicht prüfbar");
    expect(r.exit).toBe(0);
  });

  test("memory nicht erreichbar: Warnung nur mit Fehlerart", async () => {
    const r = await report(path => {
      if (path === "/rest/v1/memory") throw new TypeError(`fetch failed ${ANON}`);
      return Response.json([]);
    });
    expect(r.lines[1]).toEqual({ label: "Tabelle memory", status: "warn", detail: "nicht erreichbar (TypeError)" });
  });

  test("memory fehlt: Hinweis auf die vollständige SQL-Folge bleibt auch im gekürzten Bericht erhalten", async () => {
    const r = await report(path => path === "/rest/v1/memory" ? new Response("", { status: 404 }) : Response.json([]));
    expect(r.lines[1]).toEqual({ label: "Tabelle memory", status: "warn", detail: `fehlt: das Gedächtnis (Fakten, Ziele) ist nicht verfügbar. ${FULL_SCHEMA_SQL_HINT}` });
  });
  // Issue #560: Schemazeile auch, wenn schon messages scheitert; echte Anbieter-Logik (createProviders), Netz-Attrappe von PostgREST
  describe("Schemaprobe, wenn messages scheitert", () => {
    const viaDb = (db: ReturnType<typeof fakeDb>) => {
      const inner = fakeFetch(db);
      return (_path: string, url: string) => inner(url, { headers: {}, signal: new AbortController().signal });
    };

    test("fehlende Leserechte (20261021_base_grants.sql): Verbindung und Schema als Fehler, Datei und Befehl genannt, Exit 1", async () => {
      const r = await report(viaDb(fakeDb(["db/migrations/20261021_base_grants.sql"])), SERVICE_ENV);
      expect(r.lines[0].label).toBe("Verbindung");
      expect(r.lines[0].status).toBe("fail");
      expect(r.lines[0].detail).toContain("permission denied for table messages");
      expect(r.lines[1]).toEqual({ label: "Schema", status: "fail", detail: "Nachholen mit tybo setup datenbank. Es fehlt 1 Datei: 20261021_base_grants.sql" });
      expect(r.lines.slice(2).every(l => l.label === "Schema (weiter)" && l.status === "warn")).toBe(true);
      // memory liest nur die Schemaprobe (Struktur), die Prüfung „Tabelle memory“ entfällt wie bisher
      expect(r.lines.some(l => l.label === "Tabelle memory")).toBe(false);
      expect(r.exit).toBe(1);
    });

    test("fehlende Grundtabelle messages: Schema nennt db/schema.sql und den Befehl", async () => {
      const db = fakeDb();
      db.tables.delete("messages");
      const r = await report(viaDb(db), SERVICE_ENV);
      expect(r.lines[0]).toEqual({ label: "Verbindung", status: "fail", detail: `Die Tabelle messages fehlt. ${FULL_SCHEMA_SQL_HINT}` });
      const schema = r.lines.find(l => l.label === "Schema");
      expect(schema?.status).toBe("fail");
      expect(schema?.detail).toStartWith("Nachholen mit tybo setup datenbank.");
      expect(schema?.detail).toContain("schema.sql");
      expect(r.exit).toBe(1);
    });

    test("Netzfehler: nur die Zeile Verbindung, keine Schemazeile, keine weitere Anfrage", async () => {
      const r = await report(() => {
        throw new TypeError("fetch failed");
      }, SERVICE_ENV);
      expect(r.lines).toHaveLength(1);
      expect(r.lines[0].label).toBe("Verbindung");
      expect(r.lines[0].detail).toContain("Supabase ist nicht erreichbar");
      expect(r.paths).toEqual(["/rest/v1/messages", "/rest/v1/messages"]);
    });

    test("abgelehnter Schlüssel (401 ohne Rechte-Code): nur die Zeile Verbindung", async () => {
      const r = await report(() => Response.json({ message: "Invalid API key" }, { status: 401 }), SERVICE_ENV);
      expect(r.lines).toEqual([{ label: "Verbindung", status: "fail", detail: expect.stringContaining("Supabase lehnt den Schlüssel ab") }]);
      expect(r.paths).toEqual(["/rest/v1/messages", "/rest/v1/messages"]);
    });
  });
});

describe.each([
  ["Cloud", FAKE.supabaseUrl],
  ["selbst eingetragen", SELF_DB_URL],
])("Einrichtung und Verbindung im selben Bericht: %s", (_name, url) => {
  const env = SERVICE_ENV.replace(FAKE.supabaseUrl, url);

  const failures = [
    ...[540, 500, 503, 544, 401, 403, 404, 406, 429].map(status => ({
      name: `HTTP ${status}`,
      respond: () => new Response(`Rohantwort ${FAKE.serviceKey}`, { status }),
    })),
    { name: "Zeitüberschreitung", respond: () => { throw new DOMException(`Zeitlimit ${FAKE.serviceKey}`, "TimeoutError"); } },
    { name: "DNS-Fehler", respond: () => { throw new TypeError(`ENOTFOUND ${FAKE.serviceKey}`); } },
    { name: "Verbindung abgelehnt", respond: () => { throw new TypeError(`ECONNREFUSED ${FAKE.serviceKey}`); } },
  ];

  test.each(failures)("$name: Einrichtung warnt mit Verweis, Verbindung scheitert, Exit 1", async ({ respond }) => {
    const r = await report(respond, env, [databaseStep]);
    expect(r.setup?.status).toBe("warn");
    expect(r.setup?.detail).toContain("Datenbank / Verbindung");
    expect(r.setup?.detail).not.toContain("ist eingerichtet");
    expect(r.lines[0]).toMatchObject({ label: "Verbindung", status: "fail" });
    expect(r.exit).toBe(1);
    const text = formatReport(r.report).join("\n");
    expect(text).toContain("~ Datenbank:");
    expect(text).toContain("✗ Verbindung:");
    expect(leakedSecrets(r.report)).toEqual([]);
    expect(text).not.toContain("Rohantwort");
    // Die Schemaprobe darf Strukturen lesen, aber weder eine zweite Leseprobe noch eine Schreibprobe auslösen.
    expect(r.requests.filter(r => r.url.endsWith("/messages?select=id&limit=1"))).toHaveLength(1);
    expect(r.requests.filter(r => r.url.endsWith("/memory?select=id&limit=1"))).toHaveLength(0);
    expect(r.requests.every(r => r.method === "GET")).toBe(true);
    // Die Übersicht der Einrichtung bleibt erledigt und fragt weiterhin nicht das Netz ab.
    const requestCount = r.requests.length;
    expect((await databaseStep.status(r.ctx)).state).toBe("erledigt");
    expect(r.requests).toHaveLength(requestCount);
  });

  test.each([540, 503, 544])("HTTP %i: Restore-Hinweis nur in der Cloud, nach der Kürzung vollständig", async status => {
    const r = await report(() => new Response("", { status }), env, [databaseStep]);
    const detail = r.lines[0].detail;
    if (url === FAKE.supabaseUrl) {
      expect(detail).toContain("pausiert");
      expect(detail).toContain("Restore project");
      expect(detail).toContain("Resume project");
      expect(detail).toEndWith("wählen.");
    } else {
      expect(detail).not.toContain("pausiert");
      expect(detail).not.toContain("Restore project");
    }
    expect(detail.length).toBeLessThanOrEqual(300);
  });

  test("lesbare messages: Einrichtung bleibt bestanden, auch bei einer Warnung für memory", async () => {
    const r = await report(path => path === "/rest/v1/memory" ? new Response("", { status: 500 }) : Response.json([]), env, [databaseStep]);
    expect(r.setup?.status).toBe("pass");
    expect(r.lines[0]).toMatchObject({ label: "Verbindung", status: "pass" });
    expect(r.lines[1]).toMatchObject({ label: "Tabelle memory", status: "warn" });
    expect(r.exit).toBe(0);
  });

  test("ohne Schlüssel: Einrichtung bleibt Fehler, Verbindung übersprungen, keine Anfrage", async () => {
    const r = await report(() => Response.json([]), env.replace(`SUPABASE_SERVICE_ROLE_KEY=${FAKE.serviceKey}\n`, ""), [databaseStep]);
    expect(r.setup?.status).toBe("fail");
    expect(r.lines[0]).toMatchObject({ label: "Verbindung", status: "skip" });
    expect(r.requests).toEqual([]);
    expect(r.exit).toBe(1);
  });
});

test("lokale Supabase mit HTTP 500: Einrichtung und Verbindung bleiben Fehler, Leseprobe nur einmal", async () => {
  const env = SERVICE_ENV.replace(FAKE.supabaseUrl, LOCAL_SUPABASE_URL);
  const r = await report(() => new Response("", { status: 500 }), env, [databaseStep]);
  expect(r.setup?.status).toBe("fail");
  expect(r.lines[0]).toEqual({ label: "Verbindung", status: "fail", detail: "Supabase antwortet mit einem Fehler (HTTP 500)." });
  expect(formatReport(r.report).join("\n")).not.toMatch(/pausiert|Restore project/);
  expect(r.requests.filter(r => r.url.endsWith("/messages?select=id&limit=1"))).toHaveLength(1);
  expect(r.exit).toBe(1);
});
