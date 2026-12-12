/**
 * Issue #1061: der Bauordner in der Statusseite der WebUI. Sie zeigt den Stand
 * nur an: gesäuberte Zeilen aus GET /api/status, feste Zeilen in der Demo, der
 * Stand des laufenden Prozesses aus createBotStatus und der Abschnitt
 * „Bauordner“ in settings.js.
 *
 * Alles in Temp-Ordnern: Das Home der Fälle ist nie das echte, kein Fall legt
 * ~/tybo-projekte an. Der Server lauscht auf einem zufälligen Port.
 *
 * Der aktive Stand nimmt immer ausgeschaltete Befehle (TYBO_BAUORDNER_BEFEHLE=aus
 * oder ein anderes Wort für Nein). So hängt er weder an der Sandbox des
 * Rechners noch an dessen Claude-Einstellungen: createBotStatus nimmt wie die
 * Chat-Aufrufe den Arbeitsordner des Prozesses als Projektordner, hier also
 * das Repo selbst, und in einem verlinkten Git-Arbeitsbaum läse die Suche nach
 * eigenen Freigaben die lokale Einstellungsdatei des Hauptklons mit. Mit
 * ausgeschalteten Befehlen kommt es zu dieser Suche nicht. Die anderen
 * Betriebsarten prüfen tests/pruefen-bauordner.test.ts und
 * tests/setup-bauordner.test.ts mit einem Wegwerf-Ordner als Projektordner.
 *
 * Die Statusseite wird ohne Browser gerendert: settings.js allein, mit einer
 * kleinen DOM-Attrappe, über createSettingsView().show("status"). So laufen
 * die echten Bausteine h und sectionNode und die Verdrahtung in statusPanel
 * mit (tests/web-app-settings.test.ts geht denselben Weg mit app.js und einer
 * größeren Attrappe).
 */

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describeBuildFolder, type BuildFolderState } from "../src/lib/bauordner";
import type { EngineId, EngineStatus } from "../src/lib/engines";
import { setSettingsPath } from "../src/lib/settings";
import { createBotStatus, type BotStatusDeps } from "../src/web/bot-status";
import { cleanBuildFolderStatus, type BuildFolderStatusLine } from "../src/web/build-folder-status";
import { createDemoStatus } from "../src/web/demo";
import type { WebServer } from "../src/web/server";
import { createStatusApi, type StatusPort } from "../src/web/status";
import { TYBO_BRAND } from "./brand-fixture";
import { topicServer } from "./topic-fixture";

const root = realpathSync(mkdtempSync(join(tmpdir(), "tybo-bo-web-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const servers: WebServer[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) await server.stop({ graceMs: 50 });
});

const SECRET = "sk-test-Bauordner-Status-4e5f6a7b";
const DEMO_PATH = "/Users/demo/tybo-projekte";
const FILES_TEXT = "Claude Code darf dort in Antworten im Gespräch Dateien lesen, anlegen und ändern, ohne Rückfrage. Ausgenommen: Agenten mit eigener Werkzeugliste, befragte Agenten, /board und Hintergrund-Jobs.";
const OFF_LINE: BuildFolderStatusLine = { label: "Bauordner", level: "off", text: "Aus. Einschalten: `tybo setup bauordner`." };
const COMMANDS_OFF_LINE: BuildFolderStatusLine = { label: "Bauordner: Befehle", level: "ok", text: "Für Befehle gibt tybo im Bauordner nichts frei, nur für Dateien. Befehle sind ausgeschaltet (TYBO_BAUORDNER_BEFEHLE)." };
const UNKNOWN_TEXT = "Der Stand des Bauordners ist gerade nicht ermittelbar.";
/** Drei Zeilen, eine je Stufe */
const LINES: BuildFolderStatusLine[] = [
  { label: "Bauordner", level: "ok", text: `${DEMO_PATH}. ${FILES_TEXT}` },
  { label: "Bauordner: Befehle", level: "warn", text: "Für Befehle gibt tybo im Bauordner nichts frei, nur für Dateien. Der Schalter „Pakete nachladen“ wirkt dann nicht." },
  OFF_LINE,
];

/** Namen in einem Ordner, sortiert */
const readDirNames = (dir: string) => readdirSync(dir).sort();

let counter = 0;
/** Eigener Ordner je Fall, mit einem Home darin */
function caseDir() {
  const dir = join(root, `fall-${++counter}`);
  const home = join(dir, "home");
  mkdirSync(home, { recursive: true });
  return { dir, home };
}

// ---------------------------------------------------------------------------
// Säubern
// ---------------------------------------------------------------------------

describe("cleanBuildFolderStatus", () => {
  test("gültige Zeilen bleiben, alle drei Stufen", () => {
    const input = structuredClone(LINES);
    expect(cleanBuildFolderStatus(input)).toEqual(LINES);
    // Die Eingabe bleibt, wie sie war
    expect(input).toEqual(LINES);
    expect(cleanBuildFolderStatus([OFF_LINE])).toEqual([OFF_LINE]);
  });

  test("null bei Nicht-Liste und leerer Liste", () => {
    for (const value of [null, undefined, "Bauordner", 7, true, {}, { 0: LINES[0], length: 1 }, LINES[0], []]) {
      expect(cleanBuildFolderStatus(value)).toBeNull();
    }
  });

  test("ein Eintrag ohne label oder text oder mit unbekannter Stufe verwirft die ganze Angabe", () => {
    const broken: unknown[] = [
      null,
      "Bauordner: an",
      7,
      [],
      {},
      { label: "Bauordner", level: "ok" },
      { level: "ok", text: "Text" },
      { label: 7, level: "ok", text: "Text" },
      { label: "Bauordner", level: "ok", text: ["Text"] },
      { label: "", level: "ok", text: "Text" },
      { label: " \n\t ", level: "ok", text: "Text" },
      { label: "Bauordner", level: "ok", text: "   " },
      { label: "Bauordner", text: "Text" },
      { label: "Bauordner", level: "fehler", text: "Text" },
      { label: "Bauordner", level: "OK", text: "Text" },
      { label: "Bauordner", level: 1, text: "Text" },
      { label: "Bauordner", level: null, text: "Text" },
    ];
    for (const entry of broken) {
      expect(cleanBuildFolderStatus([entry])).toBeNull();
      expect(cleanBuildFolderStatus([LINES[0], entry])).toBeNull();
      expect(cleanBuildFolderStatus([entry, LINES[0]])).toBeNull();
    }
  });

  test("Steuerzeichen werden zu Leerzeichen, Ränder fallen weg", () => {
    const result = cleanBuildFolderStatus([{ label: "\tBau\u0000ordner\n", level: "warn", text: "\r\nZeile 1\nZeile 2\u007f\u001b[31m rot \u0007" }]);
    expect(result).toEqual([{ label: "Bau ordner", level: "warn", text: "Zeile 1 Zeile 2  [31m rot" }]);
    expect(result![0].label + result![0].text).not.toMatch(/[\u0000-\u001f\u007f]/);
    // Umlaute und Anführungszeichen bleiben
    const text = "Nach den eigenen Claude-Freigaben; der Schalter „Pakete nachladen“ wirkt hier nicht. Größe: 3 × 4 `tybo setup bauordner`";
    expect(cleanBuildFolderStatus([{ label: "Bauordner: Netz", level: "ok", text }])).toEqual([{ label: "Bauordner: Netz", level: "ok", text }]);
  });

  test("label höchstens 60, text höchstens 700 Zeichen", () => {
    const exact: BuildFolderStatusLine = { label: "L".repeat(60), level: "ok", text: "T".repeat(700) };
    expect(cleanBuildFolderStatus([exact])).toEqual([exact]);
    const result = cleanBuildFolderStatus([{ label: `${"L".repeat(60)}zu lang`, level: "ok", text: `${"T".repeat(700)}zu lang` }]);
    expect(result).toEqual([exact]);
    expect(result![0].label).toHaveLength(60);
    expect(result![0].text).toHaveLength(700);
  });

  test("höchstens 8 Zeilen", () => {
    const many = Array.from({ length: 12 }, (_, i): BuildFolderStatusLine => ({ label: `Zeile ${i + 1}`, level: "ok", text: `Text ${i + 1}` }));
    expect(cleanBuildFolderStatus(many.slice(0, 8))).toEqual(many.slice(0, 8));
    const result = cleanBuildFolderStatus(many);
    expect(result).toHaveLength(8);
    expect(result).toEqual(many.slice(0, 8));
  });

  test("unbekannte Felder fallen weg", () => {
    const result = cleanBuildFolderStatus([{ ...LINES[0], path: "/Users/demo/privat", secret: SECRET, html: "<b>fett</b>", alias: "~/bau", level: "ok" }]);
    expect(result).toEqual([LINES[0]]);
    expect(Object.keys(result![0]).sort()).toEqual(["label", "level", "text"]);
    expect(JSON.stringify(result)).not.toContain(SECRET);
    expect(JSON.stringify(result)).not.toContain("privat");
  });
});

// ---------------------------------------------------------------------------
// GET /api/status
// ---------------------------------------------------------------------------

/** Port wie in tests/web-status-api.test.ts: Attrappen für Git, Supervisor und Motoren, nichts vom Rechner */
function botStatus(overrides: Partial<BotStatusDeps> = {}): StatusPort {
  const { dir, home } = caseDir();
  return createBotStatus({}, {
    projectRoot: dir,
    home,
    gitHead: async () => "0fe4c19",
    readPackageJson: () => '{"version":"2.21.0"}',
    startedAt: Date.now() - 3_000,
    detectSupervisor: async () => "launchd",
    listSessions: async () => [],
    sessionMode: () => false,
    activeExecutions: () => 0,
    activeClaudeCalls: () => 0,
    restartMarker: join(dir, "data", "restart-requested"),
    requestRestart: async () => {
      throw new Error("Kein Neustart in diesem Test");
    },
    toolParity: () => {
      throw new Error("Test ohne Werkzeug-Quelle");
    },
    // Nie ein echtes claude oder codex: Prüf-Attrappe
    inspectEngine: async (id: EngineId): Promise<EngineStatus> => ({ engine: id, checked: true, installed: true, loggedIn: true, version: "1.0.0" }),
    ...overrides,
  });
}

/** Der Rest der Antwort ist da, unabhängig vom Bauordner */
function expectRestOfStatus(body: Record<string, unknown>) {
  expect(Object.keys(body)).toContain("buildFolder");
  expect(body.version).toEqual({ app: "2.21.0", commit: "0fe4c19" });
  expect(body.supervisor).toBe("launchd");
  expect(body.running).toEqual({ executions: 0, claudeCalls: 0 });
  expect(body.restartRequested).toBe(false);
  expect(Array.isArray(body.keys)).toBe(true);
  expect(Array.isArray(body.engines)).toBe(true);
}

describe("GET /api/status: Feld buildFolder", () => {
  test("null, wenn der Port die Methode nicht hat", async () => {
    const port: StatusPort = { ...botStatus() };
    delete port.buildFolder;
    const ctx = await topicServer(root, servers, null, { status: port });
    const res = await ctx.api("/api/status");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.buildFolder).toBeNull();
    expectRestOfStatus(body);
    expect(ctx.logs.join(" ")).not.toContain("Bauordner");
  });

  test("liefert die gesäuberten Zeilen, wenn er sie hat", async () => {
    const raw = [
      { ...LINES[0], path: "/Users/demo/privat", secret: SECRET },
      { label: "Bauordner: Befehle\n", level: "warn", text: `Keine Befehle\tim Bauordner. ${"x".repeat(800)}` },
      OFF_LINE,
    ];
    const ctx = await topicServer(root, servers, null, { status: botStatus({ buildFolder: async () => raw as unknown as BuildFolderStatusLine[] }) });
    const res = await ctx.api("/api/status");
    expect(res.status).toBe(200);
    const text = await res.text();
    const body = JSON.parse(text);
    expect(body.buildFolder).toEqual([
      LINES[0],
      { label: "Bauordner: Befehle", level: "warn", text: `Keine Befehle im Bauordner. ${"x".repeat(800)}`.slice(0, 700) },
      OFF_LINE,
    ]);
    expect(body.buildFolder).toEqual(cleanBuildFolderStatus(raw));
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain("/Users/demo/privat");
    expectRestOfStatus(body);
  });

  test("ohne eigene Methode nimmt der Port den Stand des Prozesses: ohne TYBO_BAUORDNER eine Zeile, aus", async () => {
    const ctx = await topicServer(root, servers, null, { status: botStatus() });
    const body = await (await ctx.api("/api/status")).json();
    expect(body.buildFolder).toEqual([OFF_LINE]);
    expectRestOfStatus(body);
  });

  test("wirft die Methode, ist das Feld null und der Rest der Antwort kommt trotzdem", async () => {
    const ctx = await topicServer(root, servers, null, {
      status: botStatus({
        buildFolder: async () => {
          throw new Error(`${SECRET} /Users/demo/privat`);
        },
      }),
    });
    const res = await ctx.api("/api/status");
    expect(res.status).toBe(200);
    const text = await res.text();
    const body = JSON.parse(text);
    expect(body.buildFolder).toBeNull();
    expectRestOfStatus(body);
    // Ins Log geht nur die Art des Fehlers, nie sein Text
    expect(ctx.logs).toContain("Status: Bauordner nicht ermittelbar (Error)");
    for (const out of [text, ctx.logs.join(" ")]) {
      expect(out).not.toContain(SECRET);
      expect(out).not.toContain("privat");
    }
  });

  test("unpassende Angaben des Ports werden zu null, nie zu halben Zeilen", async () => {
    for (const value of [[], [{ ...LINES[0], level: "fehler" }], [LINES[0], { label: "Bauordner: Befehle" }], "kaputt"]) {
      const api = createStatusApi(botStatus({ buildFolder: async () => value as unknown as BuildFolderStatusLine[] }), () => undefined);
      const response = await api.get();
      expect(response.status).toBe(200);
      expect(response.body.buildFolder).toBeNull();
      expectRestOfStatus(response.body);
    }
  });
});

// ---------------------------------------------------------------------------
// Demo
// ---------------------------------------------------------------------------

describe("Demo", () => {
  test("feste Zeilen mit dem erfundenen Pfad /Users/demo/tybo-projekte, nie ein Pfad dieses Rechners", async () => {
    const demo = createDemoStatus();
    const lines = await demo.buildFolder!();
    expect(lines.map(line => [line.label, line.level])).toEqual([["Bauordner", "ok"], ["Bauordner: Befehle", "ok"], ["Bauordner: Netz", "ok"]]);
    expect(lines[0].text).toBe(`${DEMO_PATH}. ${FILES_TEXT}`);
    // Der einzige Pfad in allen Zeilen ist der erfundene; /board ist ein Befehl aus der Liste der Ausnahmen, kein Pfad
    expect(lines.flatMap(line => line.text.match(/\/[^\s"„“]+/g) ?? [])).toEqual([`${DEMO_PATH}.`, "/board"]);
    expect(JSON.stringify(lines)).not.toContain(process.cwd());
    expect(JSON.stringify(lines)).not.toContain(root);
    // Jede Abfrage liefert dieselben Zeilen: nichts davon stammt vom Rechner
    expect(await demo.buildFolder!()).toEqual(lines);
    expect(await createDemoStatus({ supervisor: null }).buildFolder!()).toEqual(lines);
  });

  test("die Zeilen bestehen die Säuberung unverändert und lauten wie die des Bots mit Sandbox und Paketquellen", async () => {
    const demo = createDemoStatus();
    const lines = await demo.buildFolder!();
    expect(cleanBuildFolderStatus(lines)).toEqual(lines);
    expect((await createStatusApi(demo, () => undefined).get()).body.buildFolder).toEqual(lines);
    const state: BuildFolderState = {
      enabled: true,
      active: true,
      problem: null,
      path: DEMO_PATH,
      alias: null,
      commands: "sandbox",
      commandsOff: false,
      commandsReason: "Befehle laufen in der Sandbox von Claude Code.",
      packages: true,
      platform: "darwin",
    };
    expect(lines).toEqual(describeBuildFolder(state, { sandboxAvailable: true }));
  });
});

// ---------------------------------------------------------------------------
// Stand des laufenden Prozesses
// ---------------------------------------------------------------------------

describe("createBotStatus: buildFolder", () => {
  /** Nur was createBotStatus beim Anlegen sofort braucht; der Rest bleibt Standard und wird nicht aufgerufen */
  const base = (dir: string): Partial<BotStatusDeps> => ({
    projectRoot: dir,
    // Eigener Arbeitsordner neben dem Home: sonst läse der Stand die Claude-Einstellungen des Ordners, in dem die Tests laufen
    chatDir: join(dir, "projekt"),
    gitHead: async () => "0fe4c19",
    readPackageJson: () => "{}",
    detectSupervisor: async () => null,
    listSessions: async () => [],
  });

  /** config/settings.json des Rechners spielt nicht hinein: eigene Datei je Fall (fehlt sie, gilt Claude Code) */
  async function withSettings<T>(file: string, fn: () => Promise<T>): Promise<T> {
    setSettingsPath(file);
    try {
      return await fn();
    } finally {
      setSettingsPath();
    }
  }

  test("ohne TYBO_BAUORDNER: genau eine Zeile, aus", async () => {
    const { dir, home } = caseDir();
    await withSettings(join(dir, "settings.json"), async () => {
      expect(await createBotStatus({}, { ...base(dir), home }).buildFolder!()).toEqual([OFF_LINE]);
      expect(await createBotStatus({ HOME: home }, base(dir)).buildFolder!()).toEqual([OFF_LINE]);
      // Nur „true“ schaltet ein; ein übrig gebliebener Ordner ändert nichts
      mkdirSync(join(home, "bau", ".tybo"), { recursive: true });
      for (const value of ["false", "ja", "1", ""]) {
        const env = { HOME: home, TYBO_BAUORDNER: value, TYBO_BAUORDNER_PFAD: join(home, "bau") };
        expect(await createBotStatus(env, base(dir)).buildFolder!()).toEqual([OFF_LINE]);
      }
    });
  });

  test("eingeschaltet ohne .tybo: eine Warnzeile, ohne den Pfad", async () => {
    const { dir, home } = caseDir();
    await withSettings(join(dir, "settings.json"), async () => {
      const env = { HOME: home, TYBO_BAUORDNER: "true", TYBO_BAUORDNER_PFAD: join(home, "bau") };
      const lines = await createBotStatus(env, base(dir)).buildFolder!();
      expect(lines).toEqual([{
        label: "Bauordner",
        level: "warn",
        text: "Eingeschaltet, gilt aber nicht: Der Ordner ist nicht eingerichtet (es fehlt der Unterordner .tybo). Bitte `tybo setup bauordner` ausführen.",
      }]);
      expect(JSON.stringify(lines)).not.toContain(home);
      // Die Anzeige legt nichts an
      expect(readDirNames(home)).toEqual([]);
    });
  });

  test("aktiv mit Temp-Ordnern: die erste Zeile nennt den Pfad", async () => {
    const { dir, home } = caseDir();
    const folder = join(home, "bau");
    mkdirSync(join(folder, ".tybo"), { recursive: true });
    await withSettings(join(dir, "settings.json"), async () => {
      const env = { HOME: home, TYBO_BAUORDNER: "true", TYBO_BAUORDNER_PFAD: folder, TYBO_BAUORDNER_BEFEHLE: "aus" };
      const lines = await createBotStatus(env, base(dir)).buildFolder!();
      expect(lines).toEqual([{ label: "Bauordner", level: "ok", text: `${folder}. ${FILES_TEXT}` }, COMMANDS_OFF_LINE]);
      // So geht der Stand auch durch die Status-API
      expect(cleanBuildFolderStatus(lines)).toEqual(lines);
      // Schreibweise mit ~/ und das Home aus den Abhängigkeiten statt aus der Umgebung
      const tilde = { TYBO_BAUORDNER: "true", TYBO_BAUORDNER_PFAD: "~/bau", TYBO_BAUORDNER_BEFEHLE: "aus" };
      expect(await createBotStatus(tilde, { ...base(dir), home }).buildFolder!()).toEqual(lines);
      // Auch die üblichen Wörter für Nein schalten die Befehle aus; die Zeile nennt immer die Schreibweise „aus“
      for (const value of ["false", "nein", "no", "off", "0"]) {
        expect(await createBotStatus({ ...env, TYBO_BAUORDNER_BEFEHLE: value }, base(dir)).buildFolder!()).toEqual(lines);
      }
      // Nichts geschrieben: im Bauordner liegt weiter nur .tybo
      expect(readDirNames(folder)).toEqual([".tybo"]);
      expect(readDirNames(home)).toEqual(["bau"]);
    });
  });

  test("aktiv mit anderem Standard-Motor: zusätzliche Warnzeile zum Motor", async () => {
    const { dir, home } = caseDir();
    const folder = join(home, "bau");
    mkdirSync(join(folder, ".tybo"), { recursive: true });
    const settings = join(dir, "settings.json");
    writeFileSync(settings, '{"engine":{"default":"codex"}}');
    await withSettings(settings, async () => {
      const env = { HOME: home, TYBO_BAUORDNER: "true", TYBO_BAUORDNER_PFAD: folder, TYBO_BAUORDNER_BEFEHLE: "aus" };
      const lines = await createBotStatus(env, base(dir)).buildFolder!();
      expect(lines.map(line => [line.label, line.level])).toEqual([["Bauordner", "ok"], ["Bauordner: Befehle", "ok"], ["Bauordner: Motor", "warn"]]);
      expect(lines[2].text).toBe("Der Bauordner gilt in dieser Version nur mit Claude Code. Eingestellt ist Codex: dort bleibt alles wie bisher.");
      // Ohne gültigen Ordner gibt es den Hinweis nicht
      const off = await createBotStatus({ HOME: home }, base(dir)).buildFolder!();
      expect(off).toEqual([OFF_LINE]);
    });
  });

  test("eigene Freigaben im Arbeitsordner der Chat-Aufrufe: die Zeile nennt sie", async () => {
    const { dir, home } = caseDir();
    const folder = join(home, "bau");
    mkdirSync(join(folder, ".tybo"), { recursive: true });
    mkdirSync(join(dir, "projekt", ".claude"), { recursive: true });
    writeFileSync(join(dir, "projekt", ".claude", "settings.local.json"), '{"permissions":{"allow":["Bash(*)"]}}');
    const found = "eigene Freigaben für Befehle (Projekt (lokal))";
    await withSettings(join(dir, "settings.json"), async () => {
      const env = { HOME: home, TYBO_BAUORDNER: "true", TYBO_BAUORDNER_PFAD: folder };
      const lines = await createBotStatus(env, base(dir)).buildFolder!();
      expect(lines.map(line => [line.label, line.level])).toEqual([["Bauordner", "ok"], ["Bauordner: Befehle", "ok"], ["Bauordner: Netz", "ok"]]);
      expect(lines[1].text.startsWith(`Nach den eigenen Claude-Freigaben, ohne Sandbox. Gefunden: ${found}.`)).toBe(true);
      // Ausgeschaltet gibt tybo nichts frei; die eigenen Freigaben gelten weiter, und die Zeile sagt das
      const off = await createBotStatus({ ...env, TYBO_BAUORDNER_BEFEHLE: "aus" }, base(dir)).buildFolder!();
      expect(off[1]).toEqual({ ...COMMANDS_OFF_LINE, text: `${COMMANDS_OFF_LINE.text} Deine eigenen Claude-Freigaben gelten weiter: ${found}.` });
      // Ohne die Datei im Arbeitsordner steht davon nichts da
      rmSync(join(dir, "projekt", ".claude"), { recursive: true });
      expect((await createBotStatus({ ...env, TYBO_BAUORDNER_BEFEHLE: "aus" }, base(dir)).buildFolder!())[1]).toEqual(COMMANDS_OFF_LINE);
    });
  });

  test("GO_PROJECT_ROOT neben dem Arbeitsordner ist mit geschützt", async () => {
    const { dir, home } = caseDir();
    const other = join(dir, "anderswo");
    const folder = join(other, "bau");
    mkdirSync(join(folder, ".tybo"), { recursive: true });
    await withSettings(join(dir, "settings.json"), async () => {
      const env = { HOME: home, TYBO_BAUORDNER: "true", TYBO_BAUORDNER_PFAD: folder, TYBO_BAUORDNER_BEFEHLE: "aus" };
      // Ohne die Variable ist der Ordner ein gewöhnlicher Ort
      expect((await createBotStatus(env, base(dir)).buildFolder!())[0]).toEqual({ label: "Bauordner", level: "ok", text: `${folder}. ${FILES_TEXT}` });
      const lines = await createBotStatus({ ...env, GO_PROJECT_ROOT: other }, base(dir)).buildFolder!();
      expect(lines).toEqual([{
        label: "Bauordner",
        level: "warn",
        text: "Eingeschaltet, gilt aber nicht: Der Bauordner darf nicht der Ordner von tybo sein, nicht darin und nicht darüber liegen.",
      }]);
    });
  });

  test("ohne Home im Kontext: kein Stand, die Status-API meldet null", async () => {
    const { dir } = caseDir();
    const port = createBotStatus({ TYBO_BAUORDNER: "true" }, base(dir));
    await expect(port.buildFolder!()).rejects.toThrow("Benutzerordner für den Bauordner unbekannt");
    // Über die Status-API: alles andere aus dem Port mit Attrappen, damit kein Motor geprüft wird
    const logs: string[] = [];
    const api = createStatusApi({ ...botStatus(), buildFolder: port.buildFolder }, text => logs.push(text));
    const response = await api.get();
    expect(response.body.buildFolder).toBeNull();
    expectRestOfStatus(response.body);
    expect(logs).toEqual(["Status: Bauordner nicht ermittelbar (Error)"]);
  });
});

// ---------------------------------------------------------------------------
// Statusseite
// ---------------------------------------------------------------------------

const settingsSource = readFileSync(new URL("../src/web/public/settings.js", import.meta.url), "utf8");

/** Alle Zuweisungen an innerHTML, über alle Knoten */
let htmlWrites: string[] = [];

interface FakeNode {
  tagName: string;
  children: FakeNode[];
  attributes: Record<string, string>;
  listeners: Record<string, Array<(event: unknown) => void>>;
  className: string;
  textContent: string;
  hidden: boolean;
  fragment: boolean;
  appendChild(child: FakeNode): FakeNode;
  replaceChildren(...list: FakeNode[]): void;
  setAttribute(name: string, value: string): void;
  getAttribute(name: string): string | undefined;
  addEventListener(type: string, fn: (event: unknown) => void): void;
  dispatch(type: string): void;
}

function fakeNode(tag: string, fragment = false): FakeNode {
  const node: FakeNode = {
    tagName: tag.toUpperCase(),
    children: [],
    attributes: {},
    listeners: {},
    className: "",
    textContent: "",
    hidden: false,
    fragment,
    appendChild(child) {
      this.children.push(child);
      return child;
    },
    replaceChildren(...list) {
      this.children = list.flatMap(child => (child.fragment ? child.children : [child]));
    },
    setAttribute(name, value) {
      this.attributes[name] = String(value);
    },
    getAttribute(name) {
      return this.attributes[name];
    },
    addEventListener(type, fn) {
      (this.listeners[type] ??= []).push(fn);
    },
    dispatch(type) {
      for (const fn of this.listeners[type] ?? []) fn({});
    },
  };
  Object.defineProperty(node, "innerHTML", {
    set(value: string) {
      htmlWrites.push(value);
    },
    get() {
      return "";
    },
  });
  return node;
}

async function settle() {
  for (let i = 0; i < 40; i++) await Bun.sleep(0);
}

/**
 * Reiter „Status“ mit der Antwort der Status-API auf den Demo-Stand;
 * override ersetzt deren Feld buildFolder (ohne: die Zeilen der Demo).
 */
async function openStatus(override?: { buildFolder: unknown }) {
  htmlWrites = [];
  const fixed: Record<string, FakeNode> = {
    settings: fakeNode("div"),
    "settings-tabs": fakeNode("div"),
    "settings-notice": fakeNode("div"),
    "settings-panel": fakeNode("div"),
  };
  const document = {
    activeElement: null,
    getElementById: (id: string) => fixed[id] ?? null,
    createElement: (tag: string) => fakeNode(tag),
    createDocumentFragment: () => fakeNode("fragment", true),
  };
  const { createSettingsView } = new Function("document", "window", `${settingsSource}\nreturn { createSettingsView };`)(document, { TYBO_BRAND });
  const demo = (await createStatusApi(createDemoStatus(), () => undefined).get()).body;
  const server = { status: override ? { ...demo, ...override } : demo };
  const requests: string[] = [];
  const view = createSettingsView({
    api: async (method: string, path: string) => {
      requests.push(`${method} ${path}`);
      return path === "/api/status" ? { ok: true, status: 200, data: server.status } : { ok: false, status: 404, data: { error: "unbekannt" } };
    },
    agentLabel: (name: string) => name,
    // Kein Nachfragen im Hintergrund: Timer laufen in diesen Tests nie ab
    setTimeout: () => 0,
    clearTimeout: () => undefined,
    logout: () => undefined,
  });
  view.show("status");
  await settle();

  const all = () => {
    const out: FakeNode[] = [];
    const walk = (node: FakeNode) => {
      out.push(node);
      node.children.forEach(walk);
    };
    walk(fixed["settings-panel"]);
    return out;
  };
  const section = () => {
    const found = all().filter(node => node.attributes["aria-labelledby"] === "settings-g-title-build-folder");
    expect(found).toHaveLength(1);
    return found[0];
  };
  return {
    server,
    requests,
    all,
    section,
    /** Überschriften der Abschnitte in der Reihenfolge der Seite */
    labels: () => all().filter(node => node.className === "settings-label").map(node => node.textContent),
    /** Die Zeilen zum Stand: alles hinter Überschrift und Hinweistext; level fehlt (undefined) ohne das Attribut */
    rows: () => section().children.slice(2).map(node => ({ tag: node.tagName, className: node.className, level: node.getAttribute("data-build-folder-level"), text: node.textContent })),
    async refresh() {
      all().find(node => node.attributes["data-focus-key"] === "status-refresh")!.dispatch("click");
      await settle();
    },
  };
}

describe("Statusseite: Abschnitt „Bauordner“", () => {
  test("erscheint mit je einer Zeile, zwischen Claude-Dateirechten und Motoren", async () => {
    const page = await openStatus();
    const lines = await createDemoStatus().buildFolder!();
    expect(page.labels().slice(0, 3)).toEqual(["Claude-Dateirechte", "Bauordner", "Motoren"]);
    const [title, hint] = page.section().children;
    expect(page.section().tagName).toBe("SECTION");
    expect({ tag: title.tagName, className: title.className, id: title.attributes.id, text: title.textContent })
      .toEqual({ tag: "H3", className: "settings-label", id: "settings-g-title-build-folder", text: "Bauordner" });
    expect(page.rows()).toEqual(lines.map(line => ({ tag: "P", className: "actions-hint", level: "ok", text: `${line.label}: ${line.text}` })));
    expect(page.rows()[0].text).toStartWith(`Bauordner: ${DEMO_PATH}. `);
    // Der Hinweistext nennt den Weg zum Einschalten
    expect(hint.className).toBe("actions-hint");
    expect(hint.textContent).toContain("tybo setup bauordner");
    expect(hint.textContent).toContain("nur am Rechner");
    expect(hint.textContent).not.toContain("\u2014");
  });

  test("Warnzeilen beginnen mit „Hinweis: “ und tragen data-build-folder-level=\"warn\"", async () => {
    const page = await openStatus({ buildFolder: LINES });
    expect(page.rows()).toEqual([
      { tag: "P", className: "actions-hint", level: "ok", text: `Bauordner: ${LINES[0].text}` },
      { tag: "P", className: "actions-question settings-permission-warning", level: "warn", text: `Hinweis: Bauordner: Befehle: ${LINES[1].text}` },
      { tag: "P", className: "actions-hint", level: "off", text: "Bauordner: Aus. Einschalten: `tybo setup bauordner`." },
    ]);
    // Nur Warnzeilen beginnen so
    expect(page.rows().filter(row => row.text.startsWith("Hinweis: ")).map(row => row.level)).toEqual(["warn"]);
  });

  test("fehlt die Angabe, steht dort, dass der Stand gerade nicht ermittelbar ist", async () => {
    for (const value of [null, undefined, [], "kaputt", {}, 7]) {
      const page = await openStatus({ buildFolder: value });
      expect(page.rows()).toEqual([{ tag: "P", className: "actions-hint", level: undefined, text: UNKNOWN_TEXT }]);
      // Überschrift und Hinweis auf die Einrichtung bleiben
      expect(page.labels()).toContain("Bauordner");
      expect(page.section().children[1].textContent).toContain("tybo setup bauordner");
      expect(page.all().some(node => node.attributes["data-build-folder-level"] !== undefined)).toBe(false);
    }
  });

  test("kommt eine Liste ohne brauchbare Zeile, steht dort derselbe Satz: nie ein leerer Abschnitt", async () => {
    const useless: unknown[][] = [
      [null],
      ["kaputt"],
      [7],
      [[]],
      [{}],
      [{ label: "Bauordner", level: "ok" }],
      [{ level: "ok", text: "Text ohne Label" }],
      [{ label: 7, level: "ok", text: "Text" }],
      [{ label: "Bauordner", level: "ok", text: ["Text"] }],
      [null, { label: "Bauordner", level: "warn" }, "kaputt", { text: "Text" }],
    ];
    for (const value of useless) {
      const page = await openStatus({ buildFolder: value });
      expect(page.rows()).toEqual([{ tag: "P", className: "actions-hint", level: undefined, text: UNKNOWN_TEXT }]);
      // Überschrift und Hinweis auf die Einrichtung bleiben
      expect(page.labels()).toContain("Bauordner");
      expect(page.section().children[1].textContent).toContain("tybo setup bauordner");
      expect(page.all().some(node => node.attributes["data-build-folder-level"] !== undefined)).toBe(false);
    }
    // Ist eine brauchbare Zeile dabei, steht nur sie da, ohne den Satz
    const mixed = await openStatus({ buildFolder: [null, { label: "Bauordner", level: "warn" }, OFF_LINE, "kaputt"] });
    expect(mixed.rows()).toEqual([{ tag: "P", className: "actions-hint", level: "off", text: "Bauordner: Aus. Einschalten: `tybo setup bauordner`." }]);
    expect(mixed.all().map(node => node.textContent)).not.toContain(UNKNOWN_TEXT);
  });

  test("Texte nur als Textknoten, begrenzte Länge und Anzahl", async () => {
    const markup = "<img src=x onerror=alert(1)>";
    const many = Array.from({ length: 12 }, (_, i) => ({ label: `Zeile ${i + 1}`, level: "ok", text: `Text ${i + 1}` }));
    const page = await openStatus({ buildFolder: [{ label: `${markup}${"L".repeat(80)}`, level: "warn", text: `${markup}${"T".repeat(800)}`, secret: SECRET }, ...many] });
    const rows = page.rows();
    expect(rows).toHaveLength(8);
    expect(rows[0].text).toBe(`Hinweis: ${`${markup}${"L".repeat(80)}`.slice(0, 60)}: ${`${markup}${"T".repeat(800)}`.slice(0, 700)}`);
    expect(rows.slice(1).map(row => row.text)).toEqual(many.slice(0, 7).map(line => `${line.label}: ${line.text}`));
    expect(page.all().some(node => node.tagName === "IMG")).toBe(false);
    expect(htmlWrites.join(" ")).not.toContain(markup);
    expect(page.all().map(node => node.textContent).join(" ")).not.toContain(SECRET);
  });

  test("nur Anzeige: Aktualisieren liest neu, keine Anfrage schreibt", async () => {
    const page = await openStatus({ buildFolder: LINES });
    expect(page.rows()).toHaveLength(3);
    // Kein Knopf und kein Eingabefeld im Abschnitt
    const inside: FakeNode[] = [];
    const walk = (node: FakeNode) => {
      inside.push(node);
      node.children.forEach(walk);
    };
    walk(page.section());
    expect(inside.filter(node => ["BUTTON", "INPUT", "SELECT", "TEXTAREA", "A", "FORM"].includes(node.tagName))).toEqual([]);

    const before = page.requests.filter(request => request === "GET /api/status").length;
    page.server.status = { ...page.server.status, buildFolder: [OFF_LINE] };
    await page.refresh();
    expect(page.requests.filter(request => request === "GET /api/status")).toHaveLength(before + 1);
    expect(page.rows()).toEqual([{ tag: "P", className: "actions-hint", level: "off", text: "Bauordner: Aus. Einschalten: `tybo setup bauordner`." }]);
    page.server.status = { ...page.server.status, buildFolder: null };
    await page.refresh();
    expect(page.rows().map(row => row.text)).toEqual([UNKNOWN_TEXT]);
    expect(page.requests.every(request => request.startsWith("GET "))).toBe(true);
  });
});
