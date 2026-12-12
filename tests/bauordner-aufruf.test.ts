/**
 * Issue #1061 (Bauordner): Schalter und Umgebung am Aufruf von Claude Code.
 *
 * Die Rechte für den Bauordner gehen nur an Aufrufe, die sie ausdrücklich
 * freigeben (EngineRequest.buildFolder), und nur bei eingeschaltetem,
 * eingerichtetem Bauordner: dann bekommt der Chat-Aufruf `--settings <json>`
 * und im Sandbox-Betrieb CLAUDE_ENV_FILE. Ohne Freigabe fragt der Motor die
 * Quelle gar nicht, und ohne eingeschalteten Bauordner bleiben Befehl und
 * Umgebung, wie sie vor dem Bauordner waren (Abnahme 3 des Issues).
 * Hilfsaufrufe (lean) bekommen beides nie, auch wenn sie am Ende doch voll
 * laufen (Fortsetzen einer Session, gescheiterte Probe der schlanken Schalter).
 *
 * Geprüft wird, was tatsächlich an den Prozessstart geht: Befehl, Umgebung,
 * Arbeitsordner und Eingabe. Der Start ist eine Attrappe (setSpawnForTests),
 * es läuft kein echtes claude.
 *
 * Kein Test arbeitet im Arbeitsordner des Testlaufs oder im echten Home. Die
 * Standard-Quelle gilt nur, wenn der Arbeitsordner der Anfrage process.cwd()
 * ist, und schreibt im Sandbox-Betrieb die Umgebungsdatei darunter
 * (data/bauordner/umgebung.sh). Deshalb wechselt jeder Test in einen frischen,
 * leeren Projektordner im Temp-Ordner (zurück in afterEach, auch nach einem
 * Fehler), und HOME zeigt für die ganze Datei auf ein Home im Temp-Ordner.
 *
 * Über die Umgebung eingeschaltet wird der Bauordner hier nur in zwei
 * Betriebsarten: „nur Dateien“ (TYBO_BAUORDNER_BEFEHLE=aus) und ausdrücklich
 * verlangte Sandbox. Beide lesen keine Claude-Einstellungen. Ohne Angabe läse
 * tybo auch die verwalteten Einstellungen des Rechners; diesen Weg nimmt der
 * vorletzte Abschnitt über die austauschbare Quelle mit einem Rechner aus
 * Temp-Ordnern, auf jedem System gleich. Die Sandbox über die Standard-Quelle
 * läuft nur, wo der Rechner sie hat (macOS; Linux mit bubblewrap und socat),
 * sonst sind diese Tests übersprungen.
 *
 * Ohne Gegenprobe wäre ein null der Quelle auf jedem Rechner ohne
 * eingerichteten Bauordner wahr, egal was die Quelle prüft. Deshalb steht
 * neben jedem „bleibt, wie es war“ ein Fall, in dem die Schalter ankommen.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";
import {
  BUILD_FOLDER_COMMANDS,
  BUILD_FOLDER_ENABLED,
  BUILD_FOLDER_ENV_NAMES,
  BUILD_FOLDER_PATH,
  BUILD_FOLDER_STATE_DIR,
  buildFolderCall,
  chatBuildFolderCall,
  resolveBuildFolder,
  type BuildFolderCall,
  type BuildFolderContext,
} from "../src/lib/bauordner";
import {
  callClaude,
  callClaudeStreaming,
  runClaudeWithTimeout,
  setSpawnForTests,
  type ClaudeOptions,
  type ClaudeResult,
  type ClaudeStreamOptions,
} from "../src/lib/claude";
import { LEAN_CLI_FLAGS } from "../src/lib/claude/lean";
import { claudeOptionsFor, createClaudeEngine } from "../src/lib/engines/claude";
import type { EngineRequest } from "../src/lib/engines/types";
import {
  NO_BACKGROUND_TASKS,
  PRINT_MODE_DISALLOWED_TOOLS,
  SUBPROCESS_MARKER,
  setMcpReaderForTests,
  setSubprocessEnvLoggerForTests,
} from "../src/lib/subprocess-env";
import { isolateShellEnv } from "./shell-env";

// Echter Pfad: unter macOS ist der Temp-Ordner ein Symlink, der Bauordner soll ohne zweite Schreibweise auskommen
const base = realpathSync(mkdtempSync(join(tmpdir(), "tybo-bauordner-aufruf-")));
/** Arbeitsordner, der nicht der Projektordner ist und keine config/claude-chat.json hat */
const dir = join(base, "arbeit");
/** Home und eingerichteter Bauordner für alle Tests */
const home = join(base, "home");
const folder = join(home, "bau");
mkdirSync(dir);
// Der Unterordner ist das Zeichen, dass die Einrichtung den Bauordner angelegt hat
mkdirSync(join(folder, BUILD_FOLDER_STATE_DIR), { recursive: true });
afterAll(() => rmSync(base, { recursive: true, force: true }));

// Diese Variablen bestimmen Befehl oder Umgebung. Die Preload-Datei entfernt sie; ohne sie sorgt die Datei selbst dafür.
isolateShellEnv(Object.fromEntries(BUILD_FOLDER_ENV_NAMES.map(name => [name, undefined])));
isolateShellEnv({
  // Kein Test liest im echten Home, auch nicht bei ausgeschaltetem Bauordner
  HOME: home,
  CLAUDE_AUTH: "subscription", ANTHROPIC_API_KEY: undefined, CLAUDE_EFFORT: undefined, CLAUDE_ENV_FILE: undefined,
  CLAUDE_CONFIG_DIR: undefined, GO_PROJECT_ROOT: undefined, TYBO_SUBPROCESS_ENV_ALLOW: undefined,
  TYBO_SUBPROCESS: undefined, [NO_BACKGROUND_TASKS]: undefined,
});

/** JSON mit Leerzeichen und Anführungszeichen: es muss als ein Argument unverändert ankommen */
const SETTINGS = '{"permissions": {"allow": ["Read(//Users/demo/Mein Bauordner/**)", "Edit(//Users/demo/Mein Bauordner/**)"]}, "hinweis": "sagt \\"hallo\\""}';
/** Steht nur in SETTINGS: in keinem anderen Schalter und in keiner Log-Zeile */
const SETTINGS_MARK = "Mein Bauordner";
const ENV_FILE = "/tmp/x/umgebung.sh";
/** Ein Geheimnis und eine gewöhnliche Einstellung in der Umgebung des Bots */
const SECRET = "geheim-123";
const NOTE = "notiz-456";
const PLANTED = { DEMO_SECRET_TOKEN: SECRET, DEMO_NOTIZ: NOTE };

/**
 * Hat dieser Rechner die Sandbox, wenn TYBO_BAUORDNER_BEFEHLE=sandbox sie verlangt? macOS bringt sandbox-exec mit,
 * unter Linux braucht es bubblewrap und socat im PATH, mit dem der Prozess gestartet ist; sonst gibt es keine.
 */
const SANDBOX_HERE = process.platform === "darwin"
  ? existsSync("/usr/bin/sandbox-exec")
  : process.platform === "linux" && !!Bun.which("bwrap") && !!Bun.which("socat");

/** Was an den Prozessstart ging: Befehl, Umgebung, Arbeitsordner und die Eingabe über stdin */
type Start = { cmd: string[]; env: Record<string, string>; cwd: string; input: string };

/** Arbeitsordner des Testlaufs, also das Repo: jeder Test verlässt ihn und kehrt danach zurück */
const origin = process.cwd();
/** Projektordner des laufenden Tests: frisch, leer und zugleich process.cwd() */
let project: string;
let starts: Start[];
let logs: string[];
/** Antwort der Attrappe auf --help: die Schalter, die die CLI kennt */
let help: string;
/** Exit-Code der Attrappe für --help */
let helpExit: number;
/** Gesetzt: der Prozessstart scheitert mit diesem Fehler */
let startError: Error | null;
let consoleSpies: { mockRestore(): void }[] = [];

/** Was im Arbeitsordner des Testlaufs für den Bauordner liegt: Namen und der Inhalt der Umgebungsdatei; null ohne den Ordner */
function originState(): { names: string[]; envFile: string | null } | null {
  const stateDir = join(origin, "data", "bauordner");
  if (!existsSync(stateDir)) return null;
  const envFile = join(stateDir, "umgebung.sh");
  return { names: readdirSync(stateDir).sort(), envFile: existsSync(envFile) ? readFileSync(envFile, "utf8") : null };
}
let originBefore: ReturnType<typeof originState>;
beforeAll(() => {
  originBefore = originState();
});

function stream(text: string): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      if (text) controller.enqueue(new TextEncoder().encode(text));
      controller.close();
    },
  });
}

/** Prozessattrappe: merkt sich, was an den Start ging, und antwortet wie die CLI */
function fakeSpawn(o: Omit<Start, "input">) {
  const start: Start = { cmd: [...o.cmd], env: { ...o.env }, cwd: o.cwd, input: "" };
  starts.push(start);
  if (startError) throw startError;
  const probe = o.cmd.includes("--help");
  const result = { type: "result", subtype: "success", is_error: false, result: "fertig", session_id: "sitzung-neu" };
  const output = probe ? help : JSON.stringify(o.cmd.includes("stream-json") ? result : [result]);
  return {
    pid: 0,
    stdin: { write: (text: string) => { start.input += text; }, end: () => undefined },
    stdout: stream(output + "\n"),
    stderr: stream(""),
    exited: Promise.resolve(probe ? helpExit : 0),
    kill: () => undefined,
  };
}

beforeEach(() => {
  process.chdir(mkdtempSync(join(base, "projekt-")));
  project = process.cwd();
  starts = [];
  logs = [];
  help = LEAN_CLI_FLAGS.join("\n");
  helpExit = 0;
  startError = null;
  // Nie die echte ~/.claude.json lesen (Issue #54)
  setMcpReaderForTests(() => new Set());
  setSubprocessEnvLoggerForTests(line => logs.push(line));
  setSpawnForTests(fakeSpawn as unknown as typeof Bun.spawn);
  consoleSpies = (["log", "warn", "error"] as const).map(method => spyOn(console, method).mockImplementation((...args) => {
    logs.push(args.map(String).join(" "));
  }));
});
afterEach(() => {
  // Auch nach einem gescheiterten Test zurück in den Arbeitsordner des Testlaufs
  process.chdir(origin);
  for (const spy of consoleSpies) spy.mockRestore();
  setSpawnForTests(null);
  setMcpReaderForTests(null);
  setSubprocessEnvLoggerForTests(null);
});

/** Setzt Variablen für die Dauer von run und stellt danach den alten Zustand wieder her */
async function withEnv<T>(values: Record<string, string | undefined>, run: () => T | Promise<T>): Promise<T> {
  const saved = Object.keys(values).map(name => [name, process.env[name]] as const);
  const apply = (name: string, value: string | undefined) => {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  };
  try {
    for (const [name, value] of Object.entries(values)) apply(name, value);
    return await run();
  } finally {
    for (const [name, value] of saved) apply(name, value);
  }
}

/**
 * Eingeschaltet und eingerichtet, Betrieb „nur Dateien“: so entsteht keine Umgebungsdatei, und tybo liest keine
 * Claude-Einstellungen. Das Home dazu ist für die ganze Datei das im Temp-Ordner (isolateShellEnv oben).
 */
const enabled = (): Record<string, string | undefined> => ({
  [BUILD_FOLDER_ENABLED]: "true", [BUILD_FOLDER_PATH]: folder, [BUILD_FOLDER_COMMANDS]: "aus",
});

/** Führt genau einen Aufruf aus und liefert, was an den Prozessstart ging */
async function startOf(call: () => Promise<unknown>): Promise<Start> {
  starts = [];
  await call();
  expect(starts).toHaveLength(1);
  return starts[0];
}

/** Schalter ab -p: davor stehen nur das Programm und unter macOS das Wachhalten */
const args = (start: Start) => start.cmd.slice(start.cmd.indexOf("-p"));

/** Der Befehl ohne das Paar --settings <json> */
function withoutSettings(cmd: string[]): string[] {
  const at = cmd.indexOf("--settings");
  return at < 0 ? cmd : [...cmd.slice(0, at), ...cmd.slice(at + 2)];
}

/**
 * Befehl zum Vergleich zweier Aufrufe mit eigener Serverliste (config/claude-chat.json im Projektordner): jeder
 * Aufruf schreibt sie in eine eigene Datei unter data/. Deren Name wechselt je Aufruf und zählt beim Vergleich nicht.
 */
function comparable(cmd: string[]): string[] {
  const at = cmd.indexOf("--mcp-config");
  return at < 0 ? cmd : [...cmd.slice(0, at + 1), "<serverliste>", ...cmd.slice(at + 2)];
}

/** Die Umgebung ohne die Variablen des Bauordners: eingeschaltet stehen sie wie jede Einstellung aus der .env in der Umgebung des Bots */
const withoutSwitches = (env: Record<string, string>): Record<string, string> =>
  Object.fromEntries(Object.entries(env).filter(([name]) => !BUILD_FOLDER_ENV_NAMES.includes(name)));

/** Die zwei Merker, die jeder Aufruf über die Umgebung des Bots hinaus setzt */
const MARKERS = [...Object.keys(SUBPROCESS_MARKER), NO_BACKGROUND_TASKS].sort();

/** Was der Aufruf über die Umgebung des Bots hinaus setzt oder ändert; HOME und PATH gibt er immer selbst vor */
const added = (start: Start): string[] =>
  Object.keys(start.env).filter(name => name !== "HOME" && name !== "PATH" && process.env[name] !== start.env[name]).sort();

/** Die zwei Regeln der Dateiwerkzeuge für einen Ordner; //… ist in Rechte-Regeln ein absoluter Pfad */
const fileRules = (path: string) => [`Read(/${path}/**)`, `Edit(/${path}/**)`];

/** Form des JSON für --settings, soweit diese Datei sie prüft; Feld für Feld steht sie in tests/bauordner-settings.test.ts */
interface Settings {
  permissions: { allow: string[]; deny?: string[] };
  sandbox?: {
    enabled: boolean;
    filesystem: { allowWrite: string[]; allowRead: string[] };
    credentials?: { envVars: { name: string; mode: string }[] };
  };
}

/** Das JSON hinter --settings: genau einmal im Befehl und gültig */
function settingsOf(start: Start): Settings {
  expect(start.cmd.filter(arg => arg === "--settings")).toHaveLength(1);
  return JSON.parse(start.cmd[start.cmd.indexOf("--settings") + 1]) as Settings;
}

/** Alle Zeichenketten eines JSON-Werts, auch in Listen und verschachtelten Objekten */
function strings(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(strings);
  return value !== null && typeof value === "object" ? Object.values(value).flatMap(strings) : [];
}

/** Weder der Schalter noch ein Stück des JSON, kein Pfad des Bauordners, keine Umgebungsdatei */
function expectNoBuildFolder(start: Start): void {
  expect(start.cmd).not.toContain("--settings");
  expect(start.cmd.join(" ")).not.toContain(SETTINGS_MARK);
  expect(start.cmd.join(" ")).not.toContain(folder);
  expect(Object.keys(start.env)).not.toContain("CLAUDE_ENV_FILE");
}

/** Gegenstück für Aufrufe mit SETTINGS und ENV_FILE: beides ist am Prozess angekommen */
function expectBuildFolder(start: Start): void {
  expect(start.cmd.filter(arg => arg === "--settings")).toHaveLength(1);
  expect(start.cmd[start.cmd.indexOf("--settings") + 1]).toBe(SETTINGS);
  expect(start.env.CLAUDE_ENV_FILE).toBe(ENV_FILE);
}

/** tybo legt im Bauordner und im Home nichts an: dort liegt nur, was die Einrichtung angelegt hat */
function expectFolderUntouched(): void {
  expect(readdirSync(home)).toEqual(["bau"]);
  expect(readdirSync(folder)).toEqual([BUILD_FOLDER_STATE_DIR]);
  expect(readdirSync(join(folder, BUILD_FOLDER_STATE_DIR))).toEqual([]);
}

/** Sandbox-Betrieb am Prozessstart: Regeln und Sandbox im JSON, die Umgebungsdatei im Datenordner des Projektordners */
function expectSandboxCall(start: Start): void {
  const envFile = join(project, "data", "bauordner", "umgebung.sh");
  const settings = settingsOf(start);
  expect(settings.permissions.allow).toEqual(fileRules(folder));
  expect(settings.sandbox?.enabled).toBe(true);
  expect(settings.sandbox?.filesystem.allowWrite).toEqual([folder]);
  // Befehle dürfen die Umgebungsdatei lesen, obwohl der Projektordner für sie gesperrt ist
  expect(settings.sandbox?.filesystem.allowRead).toContain(dirname(envFile));
  expect(start.env.CLAUDE_ENV_FILE).toBe(envFile);
  // Die Datei gibt es, und sie schickt die Befehle in ein Home im Bauordner
  expect(readFileSync(envFile, "utf8")).toContain(`export HOME='${join(folder, BUILD_FOLDER_STATE_DIR, "home")}'`);
  // Angelegt ist nur diese eine Datei, und zwar im Projektordner; im Bauordner nichts
  expect(readdirSync(dirname(envFile))).toEqual(["umgebung.sh"]);
  expectFolderUntouched();
}

/**
 * Mit PLANTED in der Umgebung des Bots: Das JSON hinter --settings besteht nur aus Pfaden und Regeln über Pfade,
 * und kein Wert aus der Umgebung steht im Befehl.
 */
function expectOnlyPaths(start: Start): void {
  const settings = settingsOf(start);
  // Die Sperrliste für Befehle nennt Namen von Variablen (sandbox.credentials), nie ihre Werte
  const { credentials, ...sandbox } = settings.sandbox ?? {};
  for (const entry of credentials?.envVars ?? []) {
    expect(entry).toStrictEqual({ name: expect.stringMatching(/^[A-Za-z_][A-Za-z0-9_]*$/), mode: "deny" });
  }
  if (settings.sandbox) expect(credentials?.envVars).toContainEqual({ name: "DEMO_SECRET_TOKEN", mode: "deny" });
  const texts = strings({ ...settings, ...(settings.sandbox ? { sandbox } : {}) });
  expect(texts.length).toBeGreaterThan(0);
  for (const text of texts) expect(text).toMatch(/^(?:\/|(?:Read|Edit)\(\/\/)/);
  expect(start.cmd.filter(arg => arg.includes(SECRET) || arg.includes(NOTE))).toEqual([]);
  // Das Geheimnis erbt der Prozess auch über die Umgebung nicht, die gewöhnliche Einstellung schon
  expect(Object.values(start.env).filter(value => value.includes(SECRET))).toEqual([]);
  expect(start.env.DEMO_NOTIZ).toBe(NOTE);
}

// ---------------------------------------------------------------------------
// 1. Optionen des Chat-Aufrufs
// ---------------------------------------------------------------------------

describe("claudeOptionsFor mit einer Quelle für den Bauordner", () => {
  const onToolStart = () => undefined;
  const onFirstText = () => undefined;
  /** Chat-Anfrage; ohne extra fehlt die Freigabe für den Bauordner */
  const request = (streaming: boolean, extra: Partial<EngineRequest> = {}): EngineRequest => ({
    prompt: "Bau mir eine Seite", streaming, cwd: dir, timeoutMs: 5_000, model: "claude-test", effort: "low",
    resumeSessionId: "sitzung-alt", abortKey: "dm:4711", maxTurns: 7, idleTimeoutMs: 1_000, onToolStart, onFirstText, ...extra,
  });
  /** Dieselbe Anfrage aus einem Turn, der den Bauordner freigibt */
  const released = (streaming: boolean) => request(streaming, { buildFolder: true });
  /** Was claudeOptionsFor für diese Anfrage vor dem Bauordner lieferte; die Freigabe selbst steht nie in den Optionen */
  const before = (streaming: boolean): ClaudeStreamOptions => streaming
    ? { prompt: "Bau mir eine Seite", resumeSessionId: "sitzung-alt", model: "claude-test", effort: "low", cwd: dir,
        abortKey: "dm:4711", maxTurns: "7", timeoutMs: 5_000, idleTimeoutMs: 1_000, onToolStart, onFirstText }
    : { prompt: "Bau mir eine Seite", outputFormat: "json", resumeSessionId: "sitzung-alt", model: "claude-test", effort: "low",
        cwd: dir, abortKey: "dm:4711", maxTurns: "7", timeoutMs: 5_000 };

  for (const streaming of [false, true]) {
    const name = streaming ? "Strom" : "JSON";

    test(`${name}: ohne Freigabe (buildFolder fehlt oder ist false) wird die Quelle nicht gefragt, die Optionen bleiben, wie sie waren`, () => {
      let asked = 0;
      // Würde sie gefragt, kämen Schalter und Umgebungsdatei in die Optionen
      const source = () => {
        asked++;
        return { settings: SETTINGS, shellEnvFile: ENV_FILE };
      };
      for (const extra of [{}, { buildFolder: false }, { buildFolder: undefined }]) {
        const options = claudeOptionsFor(request(streaming, extra), source);
        // toStrictEqual: auch ein Schlüssel mit undefined wäre ein Unterschied
        expect(options).toStrictEqual(before(streaming));
        expect("settings" in options).toBe(false);
        expect("shellEnvFile" in options).toBe(false);
      }
      expect(asked).toBe(0);
    });

    test(`${name}: mit Freigabe, aber die Quelle liefert null: die Optionen bleiben, wie sie waren`, () => {
      let asked = 0;
      const options = claudeOptionsFor(released(streaming), () => {
        asked++;
        return null;
      });
      expect(asked).toBe(1);
      expect(options).toStrictEqual(before(streaming));
      expect("settings" in options).toBe(false);
      expect("shellEnvFile" in options).toBe(false);
    });

    test(`${name}: mit Freigabe, ohne zweite Angabe und ohne ${BUILD_FOLDER_ENABLED} dasselbe`, () => {
      expect(claudeOptionsFor(released(streaming))).toStrictEqual(before(streaming));
    });

    test(`${name}: mit Freigabe nur settings (Betrieb ohne Sandbox), shellEnvFile fehlt`, () => {
      const options = claudeOptionsFor(released(streaming), () => ({ settings: '{"permissions":{"allow":[]}}' }));
      expect(options.settings).toBe('{"permissions":{"allow":[]}}');
      expect("shellEnvFile" in options).toBe(false);
      // alle übrigen Felder unverändert
      expect(options).toStrictEqual({ ...before(streaming), settings: '{"permissions":{"allow":[]}}' });
    });

    test(`${name}: mit Freigabe settings und shellEnvFile (Sandbox-Betrieb)`, () => {
      const options = claudeOptionsFor(released(streaming), () => ({ settings: SETTINGS, shellEnvFile: ENV_FILE }));
      expect(options).toStrictEqual({ ...before(streaming), settings: SETTINGS, shellEnvFile: ENV_FILE });
    });
  }

  test("mit Freigabe wird die Quelle je Aufruf genau einmal gefragt und bekommt cwd und allowedTools der Anfrage", () => {
    const seen: { cwd: string; allowedTools: string[] | undefined }[] = [];
    const source = (req: Pick<EngineRequest, "cwd" | "allowedTools">) => {
      seen.push({ cwd: req.cwd, allowedTools: req.allowedTools });
      return { settings: SETTINGS };
    };
    const allowedTools = ["WebSearch", "Read"];
    // Ob die Werkzeugliste den Bauordner ausschließt, entscheidet die Quelle: claudeOptionsFor reicht sie nur durch
    expect(claudeOptionsFor(request(false, { buildFolder: true, allowedTools }), source).settings).toBe(SETTINGS);
    expect(seen).toHaveLength(1);
    expect(seen[0].cwd).toBe(dir);
    expect(seen[0].allowedTools).toBe(allowedTools);
    expect(claudeOptionsFor(released(true), source).settings).toBe(SETTINGS);
    expect(seen).toHaveLength(2);
    expect(seen[1]).toEqual({ cwd: dir, allowedTools: undefined });
    // false zählt wie ohne Angabe: kein weiterer Aufruf der Quelle
    claudeOptionsFor(request(false, { buildFolder: false, allowedTools }), source);
    claudeOptionsFor(request(true), source);
    expect(seen).toHaveLength(2);
  });
});

// ---------------------------------------------------------------------------
// 2. Standard-Quelle
// ---------------------------------------------------------------------------

describe("Standard-Quelle chatBuildFolderCall", () => {
  test(`ohne ${BUILD_FOLDER_ENABLED}=true: null`, async () => {
    expect(process.env[BUILD_FOLDER_ENABLED]).toBeUndefined();
    expect(chatBuildFolderCall({ cwd: project })).toBeNull();
    // auch nicht, wenn alles andere für einen eingerichteten Bauordner spricht
    await withEnv({ ...enabled(), [BUILD_FOLDER_ENABLED]: undefined }, () => {
      expect(chatBuildFolderCall({ cwd: project })).toBeNull();
    });
    await withEnv({ ...enabled(), [BUILD_FOLDER_ENABLED]: "false" }, () => {
      expect(chatBuildFolderCall({ cwd: project })).toBeNull();
    });
  });

  test("Gegenprobe: eingeschaltet, eingerichtet, im Projektordner und ohne Werkzeugliste gibt es die Schalter", async () => {
    expect(process.cwd()).toBe(project);
    await withEnv(enabled(), () => {
      const call = chatBuildFolderCall({ cwd: project });
      // genau die zwei Regeln für den Bauordner
      expect(JSON.parse(call?.settings ?? "null")).toEqual({ permissions: { allow: fileRules(folder) } });
      // nur Dateien: keine Umgebungsdatei für Befehle
      expect(call !== null && "shellEnvFile" in call).toBe(false);
      // eine leere Werkzeugliste ist keine eigene Liste
      expect(chatBuildFolderCall({ cwd: project, allowedTools: [] })).toEqual(call);
    });
    // angelegt hat die Gegenprobe nichts: weder im Projektordner noch im Bauordner
    expect(readdirSync(project)).toEqual([]);
    expectFolderUntouched();
  });

  test("mit eigener Werkzeugliste (Agent): null", async () => {
    await withEnv(enabled(), () => {
      expect(chatBuildFolderCall({ cwd: project, allowedTools: ["WebSearch"] })).toBeNull();
    });
  });

  test("mit einem anderen Arbeitsordner als dem Projektordner: null", async () => {
    await withEnv(enabled(), () => {
      expect(chatBuildFolderCall({ cwd: dir })).toBeNull();
      expect(chatBuildFolderCall({ cwd: join(project, "src") })).toBeNull();
      expect(chatBuildFolderCall({ cwd: origin })).toBeNull();
    });
  });

  test("eingeschaltet, aber der Ordner ist nicht eingerichtet: null", async () => {
    await withEnv({ ...enabled(), [BUILD_FOLDER_PATH]: join(home, "nicht-eingerichtet") }, () => {
      expect(chatBuildFolderCall({ cwd: project })).toBeNull();
    });
    expectFolderUntouched();
  });

  test("eingeschaltet, aber ohne Home in der Umgebung: null", async () => {
    await withEnv({ ...enabled(), HOME: undefined, USERPROFILE: undefined }, () => {
      expect(chatBuildFolderCall({ cwd: project })).toBeNull();
    });
  });

  test("claudeOptionsFor fragt ohne zweite Angabe diese Quelle, und nur mit Freigabe", async () => {
    const req: EngineRequest = { prompt: "Bau mir eine Seite", streaming: false, cwd: project, timeoutMs: 5_000 };
    await withEnv(enabled(), () => {
      const options = claudeOptionsFor({ ...req, buildFolder: true });
      expect(JSON.parse(options.settings ?? "null")).toEqual({ permissions: { allow: fileRules(folder) } });
      expect("shellEnvFile" in options).toBe(false);
      // ohne Freigabe nichts, obwohl sonst alles passt
      expect("settings" in claudeOptionsFor(req)).toBe(false);
      expect("settings" in claudeOptionsFor({ ...req, buildFolder: false })).toBe(false);
      // mit Freigabe gelten weiter die Bedingungen der Quelle: keine eigene Werkzeugliste, Arbeitsordner gleich Projektordner
      expect("settings" in claudeOptionsFor({ ...req, buildFolder: true, allowedTools: ["WebSearch"] })).toBe(false);
      expect("settings" in claudeOptionsFor({ ...req, buildFolder: true, cwd: dir })).toBe(false);
    });
    // ausgeschaltet hilft auch die Freigabe nicht
    expect("settings" in claudeOptionsFor({ ...req, buildFolder: true })).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// 3. Befehl und Umgebung am Prozessstart
// ---------------------------------------------------------------------------

interface Way {
  name: string;
  /** Schalter des Ausgabeformats, wie der Aufrufweg sie setzt */
  format: string[];
  call(options: ClaudeOptions): Promise<ClaudeResult>;
}

/** Die beiden Wege des Chats: Ergebnis am Ende (JSON) und Strom */
const WAYS: Way[] = [
  { name: "callClaude (JSON)", format: ["--output-format", "json", "--verbose"],
    call: options => callClaude({ ...options, outputFormat: "json" }) },
  { name: "callClaudeStreaming", format: ["--output-format", "stream-json", "--verbose", "--include-partial-messages"],
    call: options => callClaudeStreaming(options) },
];
const formatOf = (streaming: boolean) => WAYS[streaming ? 1 : 0].format;

/** Feste Anfrage mit fortgesetzter Session */
const fixed = (): ClaudeOptions => ({
  prompt: "Bau mir eine Seite", model: "claude-test", effort: "low", cwd: dir, timeoutMs: 5_000,
  resumeSessionId: "sitzung-alt", maxTurns: "7",
});

/** Schalter der festen Anfrage, wie sie vor dem Bauordner waren */
const fixedArgs = (format: string[]): string[] => [
  "-p", ...format, "--model", "claude-test", "--effort", "low",
  "--disallowedTools", PRINT_MODE_DISALLOWED_TOOLS.join(","), "--resume", "sitzung-alt", "--max-turns", "7",
];

/** Hilfsaufruf, wie ihn Nebenaufgaben stellen */
const aux = (): ClaudeOptions => ({
  prompt: "Nur die übergebenen Daten prüfen", model: "claude-test", effort: "low", cwd: dir, timeoutMs: 5_000, lean: true,
});

/** Derselbe Hilfsaufruf, dem jemand die Schalter des Bauordners mitgibt */
const helper = (): ClaudeOptions => ({ ...aux(), settings: SETTINGS, shellEnvFile: ENV_FILE });

/** Schalter des Hilfsaufrufs, wenn er nicht schlank läuft: wie vor dem Bauordner */
const auxArgs = (format: string[]): string[] => [
  "-p", ...format, "--model", "claude-test", "--effort", "low", "--disallowedTools", PRINT_MODE_DISALLOWED_TOOLS.join(","),
];

/** Zwei Wege, auf denen die Probe der schlanken Schalter scheitert; danach läuft der Hilfsaufruf voll */
const FAILED_PROBES: { name: string; arrange(): void }[] = [
  { name: "die Hilfe nennt --safe-mode nicht", arrange: () => { help = LEAN_CLI_FLAGS.filter(flag => flag !== "--safe-mode").join("\n"); } },
  { name: "die Hilfe endet mit einem Fehler", arrange: () => { helpExit = 1; } },
];

/** Start des Modells bei einem Aufruf, vor dem eine Probe der schlanken Schalter (--help) liegen kann */
async function lastStartOf(call: () => Promise<unknown>): Promise<Start> {
  starts = [];
  await call();
  expect(starts.length).toBeGreaterThan(0);
  return starts[starts.length - 1];
}

describe("Befehl und Umgebung am Prozessstart", () => {
  for (const way of WAYS) {
    test(`${way.name}: ohne settings der Befehl wie vor dem Bauordner, Umgebung ohne CLAUDE_ENV_FILE`, async () => {
      const start = await startOf(() => way.call(fixed()));
      expect(args(start)).toEqual(fixedArgs(way.format));
      expectNoBuildFolder(start);
      expect(start.cwd).toBe(dir);
      // Über die Umgebung des Bots hinaus setzt der Aufruf nur seine zwei Merker
      expect(added(start)).toEqual(MARKERS);
    });

    test(`${way.name}: mit settings genau um das Paar --settings <json> länger, sonst gleich`, async () => {
      const plain = await startOf(() => way.call(fixed()));
      const built = await startOf(() => way.call({ ...fixed(), settings: SETTINGS }));
      expect(built.cmd).toEqual([...plain.cmd, "--settings", SETTINGS]);
      expect(args(built)).toEqual([...fixedArgs(way.format), "--settings", SETTINGS]);
      // settings allein ändert weder die Umgebung noch den Arbeitsordner noch die Eingabe
      expect(built.env).toEqual(plain.env);
      expect(built.cwd).toBe(plain.cwd);
      expect(built.input).toBe(plain.input);
      // neben einer eigenen MCP-Liste: das Paar steht vor deren Schalter, der Rest bleibt
      const strict = await startOf(() => way.call({ ...fixed(), mcpServers: {} }));
      const both = await startOf(() => way.call({ ...fixed(), mcpServers: {}, settings: SETTINGS }));
      expect(args(strict)).toEqual([...fixedArgs(way.format), "--strict-mcp-config"]);
      expect(args(both)).toEqual([...fixedArgs(way.format), "--settings", SETTINGS, "--strict-mcp-config"]);
    });

    test(`${way.name}: --settings genau einmal, das JSON unverändert als ein Argument`, async () => {
      const values = [
        SETTINGS,
        '{"a": "mit \'einfachen\' und \\"doppelten\\" Zeichen"}',
        '{"a": "$(echo nein) `nein` ; && | > ~ *",\n  "b": "--resume anders"}',
      ];
      for (const json of values) {
        const { cmd } = await startOf(() => way.call({ ...fixed(), settings: json }));
        expect(cmd.filter(arg => arg === "--settings")).toHaveLength(1);
        expect(cmd[cmd.indexOf("--settings") + 1]).toBe(json);
        // nirgends sonst ein Stück davon: nicht zerlegt, nicht doppelt
        expect(cmd.filter(arg => arg.includes('"a"') || arg.includes("permissions"))).toEqual([json]);
        expect(cmd[cmd.indexOf("--resume") + 1]).toBe("sitzung-alt");
      }
    });

    test(`${way.name}: mit shellEnvFile steht CLAUDE_ENV_FILE in der Umgebung, sonst bleibt alles gleich`, async () => {
      const plain = await startOf(() => way.call({ ...fixed(), settings: SETTINGS }));
      const sandbox = await startOf(() => way.call({ ...fixed(), settings: SETTINGS, shellEnvFile: ENV_FILE }));
      expect(Object.keys(plain.env)).not.toContain("CLAUDE_ENV_FILE");
      expect(sandbox.env.CLAUDE_ENV_FILE).toBe(ENV_FILE);
      const rest = { ...sandbox.env };
      delete rest.CLAUDE_ENV_FILE;
      expect(rest).toEqual(plain.env);
      // die Datei steht nur in der Umgebung, der Befehl bleibt
      expect(sandbox.cmd).toEqual(plain.cmd);
    });

    test(`${way.name}: Hilfsaufruf (lean) bekommt weder --settings noch CLAUDE_ENV_FILE`, async () => {
      await way.call(helper());
      // erst die Probe der schlanken Schalter (--help), dann der Hilfsaufruf selbst
      expect(starts).toHaveLength(2);
      const [probe, slim] = starts;
      expect(probe.cmd).toContain("--help");
      for (const flag of LEAN_CLI_FLAGS) expect(slim.cmd).toContain(flag);
      for (const start of [probe, slim]) expectNoBuildFolder(start);
      // genau der Start, der ohne die Schalter des Bauordners entsteht
      expect(await lastStartOf(() => way.call(aux()))).toEqual(slim);
    });

    // Der Schutz hängt an der Anfrage (lean), nicht daran, ob der Aufruf am Ende schlank läuft: leanOptions in
    // src/lib/claude.ts nimmt settings und shellEnvFile aus jeder Anfrage mit lean. Voll läuft ein Hilfsaufruf in
    // zwei Fällen: Die Probe der schlanken Schalter scheitert, oder lean kommt zusammen mit resumeSessionId.
    for (const failed of FAILED_PROBES) {
      test(`${way.name}: Hilfsaufruf (lean), dessen Probe scheitert (${failed.name}), läuft voll und bekommt trotzdem weder --settings noch CLAUDE_ENV_FILE`, async () => {
        failed.arrange();
        await way.call(helper());
        expect(starts).toHaveLength(2);
        const [probe, full] = starts;
        expect(probe.cmd).toContain("--help");
        // der Aufruf läuft wie bisher, also nicht schlank
        for (const flag of LEAN_CLI_FLAGS) expect(full.cmd).not.toContain(flag);
        for (const start of [probe, full]) expectNoBuildFolder(start);
        expect(args(full)).toEqual(auxArgs(way.format));
        // genau der Start, der ohne die Schalter des Bauordners entsteht
        expect(await lastStartOf(() => way.call(aux()))).toEqual(full);
        // Gegenprobe: dieselbe Anfrage ohne lean bekommt beides
        expectBuildFolder(await startOf(() => way.call({ ...helper(), lean: false })));
      });
    }

    test(`${way.name}: Hilfsaufruf (lean) mit resumeSessionId läuft voll und bekommt trotzdem weder --settings noch CLAUDE_ENV_FILE`, async () => {
      // mit Resume gibt es keine Probe: genau ein Start
      const start = await startOf(() => way.call({ ...helper(), resumeSessionId: "sitzung-alt" }));
      for (const flag of LEAN_CLI_FLAGS) expect(start.cmd).not.toContain(flag);
      expectNoBuildFolder(start);
      expect(args(start)).toEqual([...auxArgs(way.format), "--resume", "sitzung-alt"]);
      // genau der Start, der ohne die Schalter des Bauordners entsteht
      expect(await startOf(() => way.call({ ...aux(), resumeSessionId: "sitzung-alt" }))).toEqual(start);
      // Gegenprobe: dieselbe fortgesetzte Session ohne lean bekommt beides
      const chat = await startOf(() => way.call({ ...helper(), lean: false, resumeSessionId: "sitzung-alt" }));
      expectBuildFolder(chat);
      expect(chat.cmd[chat.cmd.indexOf("--resume") + 1]).toBe("sitzung-alt");
    });
  }

  for (const streaming of [false, true]) for (const resumeSessionId of [undefined, "sitzung-alt"]) {
    const name = `${streaming ? "Strom" : "JSON"}, ${resumeSessionId ? "fortgesetzte Session" : "frisch"}`;

    test(`Chat-Anfrage über claudeOptionsFor (${name}): mit Freigabe erreichen die Schalter des Bauordners den Prozess, ohne nicht`, async () => {
      const req: EngineRequest = { prompt: "Mach weiter", streaming, cwd: dir, timeoutMs: 5_000, model: "claude-test", effort: "low",
        ...(resumeSessionId ? { resumeSessionId } : {}) };
      const source = () => ({ settings: SETTINGS, shellEnvFile: ENV_FILE });
      const call = (options: ClaudeStreamOptions) => (streaming ? callClaudeStreaming(options) : callClaude(options));
      const start = await startOf(() => call(claudeOptionsFor({ ...req, buildFolder: true }, source)));
      expectBuildFolder(start);
      // Sessions laufen mit den neuen Schaltern weiter: --resume und --settings im selben Befehl
      if (resumeSessionId) expect(start.cmd[start.cmd.indexOf("--resume") + 1]).toBe(resumeSessionId);
      else expect(start.cmd).not.toContain("--resume");
      // dieselbe Anfrage ohne Freigabe: der Befehl ist genau um das Paar kürzer, die Umgebung ohne die Datei
      const plain = await startOf(() => call(claudeOptionsFor(req, source)));
      expectNoBuildFolder(plain);
      expect(plain.cmd).toEqual(withoutSettings(start.cmd));
      expect(start.env).toEqual({ ...plain.env, CLAUDE_ENV_FILE: ENV_FILE });
    });
  }

  test("ein CLAUDE_ENV_FILE aus der Umgebung des Bots bleibt ohne Bauordner, wie es ist; mit Bauordner gilt dessen Datei", async () => {
    await withEnv({ CLAUDE_ENV_FILE: "/Users/demo/eigene-umgebung.sh" }, async () => {
      const plain = await startOf(() => callClaude(fixed()));
      expect(plain.env.CLAUDE_ENV_FILE).toBe("/Users/demo/eigene-umgebung.sh");
      const sandbox = await startOf(() => callClaude({ ...fixed(), settings: SETTINGS, shellEnvFile: ENV_FILE }));
      expect(sandbox.env.CLAUDE_ENV_FILE).toBe(ENV_FILE);
      // ein Hilfsaufruf behält die Datei des Bots: die des Bauordners erreicht ihn auch so nicht
      const lean = await lastStartOf(() => callClaude(helper()));
      expect(lean.env.CLAUDE_ENV_FILE).toBe("/Users/demo/eigene-umgebung.sh");
    });
  });

  test("das JSON steht in keiner Log-Zeile und in keinem Fehlertext", async () => {
    const request = { ...fixed(), settings: SETTINGS, shellEnvFile: ENV_FILE };
    await callClaude({ ...request, outputFormat: "json" });
    await callClaudeStreaming(request);
    // Gescheiterter Start, dessen Fehlermeldung den ganzen Befehl nennt
    startError = Object.assign(new Error(`Start gescheitert: claude --settings ${SETTINGS}`), { code: "EACCES" });
    const failed = [await callClaude({ ...request, outputFormat: "json" }), await callClaudeStreaming(request)];
    for (const result of failed) {
      expect(result.isError).toBe(true);
      expect(result.text).not.toContain(SETTINGS_MARK);
      expect(result.text).not.toContain("permissions");
    }
    // Es wurde wirklich protokolliert (Ergebnis des Stroms, zwei gescheiterte Starts), sonst prüfte die Schleife nichts
    expect(logs.filter(line => line.startsWith("[Claude")).length).toBeGreaterThanOrEqual(3);
    for (const line of logs) {
      expect(line).not.toContain(SETTINGS_MARK);
      expect(line).not.toContain("permissions");
    }
  });
});

// ---------------------------------------------------------------------------
// 4. Motor mit der Standard-Quelle: von der Chat-Anfrage bis zum Prozessstart
// ---------------------------------------------------------------------------

describe("Motor mit der Standard-Quelle bis zum Prozessstart", () => {
  /** Chat-Anfrage im Projektordner; ohne extra fehlt die Freigabe für den Bauordner */
  const chat = (extra: Partial<EngineRequest> = {}): EngineRequest => ({
    prompt: "Bau mir eine Seite", streaming: false, cwd: project, timeoutMs: 5_000, model: "claude-test", effort: "low", ...extra,
  });
  const run = (req: EngineRequest) => createClaudeEngine().run(req);

  /** Schalter dieser Chat-Anfrage, wie sie vor dem Bauordner waren */
  const chatArgs = (streaming: boolean, resumeSessionId?: string): string[] => [
    "-p", ...formatOf(streaming), "--model", "claude-test", "--effort", "low",
    "--disallowedTools", PRINT_MODE_DISALLOWED_TOOLS.join(","), ...(resumeSessionId ? ["--resume", resumeSessionId] : []),
  ];

  /** Stand ohne das Feature: der direkte Aufruf mit den Optionen, die claudeOptionsFor vor dem Bauordner für chat() lieferte */
  const direct = (streaming: boolean, resumeSessionId?: string): Promise<ClaudeResult> => {
    const options: ClaudeOptions = {
      prompt: "Bau mir eine Seite", ...(resumeSessionId ? { resumeSessionId } : {}), model: "claude-test", effort: "low",
      cwd: project, timeoutMs: 5_000,
    };
    return streaming ? callClaudeStreaming(options) : callClaude({ ...options, outputFormat: "json" });
  };

  for (const streaming of [false, true]) for (const resumeSessionId of [undefined, "sitzung-alt"]) {
    const name = `${streaming ? "Strom" : "JSON"}, ${resumeSessionId ? "fortgesetzte Session" : "frisch"}`;
    const session = resumeSessionId ? { resumeSessionId } : {};

    test(`Abnahme 3 (${name}): ohne eingeschalteten Bauordner oder ohne Freigabe sind Befehl und Umgebung wie vor dem Bauordner`, async () => {
      const cases: [string, Record<string, string | undefined>, Partial<EngineRequest>][] = [
        ["aus, mit Freigabe", {}, { buildFolder: true }],
        ["aus, ohne Freigabe", {}, {}],
        ["aus, Freigabe false", {}, { buildFolder: false }],
        ["eingeschaltet, ohne Freigabe", enabled(), {}],
        ["eingeschaltet, Freigabe false", enabled(), { buildFolder: false }],
      ];
      for (const [label, env, extra] of cases) {
        await withEnv(env, async () => {
          const start = await startOf(() => run(chat({ streaming, ...session, ...extra })));
          // der Befehl: Schalter für Schalter in der bisherigen Reihenfolge, nichts dazu
          expect(args(start), label).toEqual(chatArgs(streaming, resumeSessionId));
          expectNoBuildFolder(start);
          // die Umgebung: über die des Bots hinaus nur die zwei Merker
          expect(added(start), label).toEqual(MARKERS);
          expect(start.cwd, label).toBe(project);
          expect(start.input, label).toBe("Bau mir eine Seite");
          // Befehl, Umgebung, Arbeitsordner und Eingabe gleichen dem Aufruf mit den Optionen von vor dem Bauordner
          expect(start, label).toEqual(await startOf(() => direct(streaming, resumeSessionId)));
        });
      }
      // angelegt wurde dabei nichts
      expect(readdirSync(project)).toEqual([]);
      expectFolderUntouched();
    });

    test(`${name}: eingeschaltet und freigegeben steht --settings mit den Regeln für den Bauordner im Befehl`, async () => {
      const req = () => chat({ streaming, ...session, buildFolder: true });
      const off = await startOf(() => run(req()));
      await withEnv(enabled(), async () => {
        const on = await startOf(() => run(req()));
        // gültiges JSON mit genau den zwei Regeln für den Bauordner
        expect(settingsOf(on)).toEqual({ permissions: { allow: fileRules(folder) } });
        // sonst derselbe Befehl im selben Arbeitsordner: kein --add-dir, kein Wechsel in den Bauordner
        const json = on.cmd[on.cmd.indexOf("--settings") + 1];
        expect(args(on)).toEqual([...chatArgs(streaming, resumeSessionId), "--settings", json]);
        expect(withoutSettings(on.cmd)).toEqual(off.cmd);
        expect(on.cwd).toBe(project);
        expect(on.input).toBe(off.input);
        // Sessions laufen mit den neuen Schaltern weiter: --resume und --settings im selben Befehl
        if (resumeSessionId) expect(on.cmd[on.cmd.indexOf("--resume") + 1]).toBe(resumeSessionId);
        else expect(on.cmd).not.toContain("--resume");
        // nur Dateien: keine Umgebungsdatei für Befehle; die Umgebung ist die des Bots mit eingeschaltetem Bauordner
        expect(Object.keys(on.env)).not.toContain("CLAUDE_ENV_FILE");
        expect(withoutSwitches(on.env)).toEqual(off.env);
        expect(added(on)).toEqual(MARKERS);
      });
      expect(readdirSync(project)).toEqual([]);
      expectFolderUntouched();
    });
  }

  for (const streaming of [false, true]) {
    const name = streaming ? "Strom" : "JSON";

    test(`${name}: eingeschaltet und freigegeben, aber Agent mit eigener Werkzeugliste oder anderer Arbeitsordner: Befehl unverändert`, async () => {
      const agentReq = () => chat({ streaming, buildFolder: true, allowedTools: ["WebSearch"] });
      const elsewhereReq = () => chat({ streaming, buildFolder: true, cwd: dir });
      const agentOff = await startOf(() => run(agentReq()));
      const elsewhereOff = await startOf(() => run(elsewhereReq()));
      await withEnv(enabled(), async () => {
        const agent = await startOf(() => run(agentReq()));
        expectNoBuildFolder(agent);
        expect(agent.cmd).toEqual(agentOff.cmd);
        expect(agent.cmd[agent.cmd.indexOf("--allowedTools") + 1]).toBe("WebSearch");
        const elsewhere = await startOf(() => run(elsewhereReq()));
        expectNoBuildFolder(elsewhere);
        expect(elsewhere.cmd).toEqual(elsewhereOff.cmd);
        expect(elsewhere.cwd).toBe(dir);
        // Gegenprobe: in derselben Umgebung, ohne Werkzeugliste und im Projektordner, gilt der Bauordner
        const on = await startOf(() => run(chat({ streaming, buildFolder: true })));
        expect(settingsOf(on).permissions.allow).toEqual(fileRules(folder));
      });
    });

    test.skipIf(!SANDBOX_HERE)(`${name}: Sandbox verlangt (${BUILD_FOLDER_COMMANDS}=sandbox) auf einem Rechner, der sie hat: CLAUDE_ENV_FILE zeigt in den Datenordner des Projektordners`, async () => {
      const off = await startOf(() => run(chat({ streaming, buildFolder: true })));
      await withEnv({ ...enabled(), [BUILD_FOLDER_COMMANDS]: "sandbox" }, async () => {
        // ohne Freigabe fragt der Motor die Quelle nicht: es entsteht auch keine Umgebungsdatei
        expectNoBuildFolder(await startOf(() => run(chat({ streaming }))));
        expect(readdirSync(project)).toEqual([]);
        const on = await startOf(() => run(chat({ streaming, buildFolder: true })));
        expectSandboxCall(on);
        // sonst derselbe Befehl und dieselbe Umgebung
        expect(withoutSettings(on.cmd)).toEqual(off.cmd);
        expect(withoutSwitches(on.env)).toEqual({ ...off.env, CLAUDE_ENV_FILE: join(project, "data", "bauordner", "umgebung.sh") });
        expect(on.cwd).toBe(project);
        expect(readdirSync(project)).toEqual(["data"]);
      });
    });
  }

  test("mit eigener Serverliste im Projektordner: --settings steht vor deren Schaltern, der Rest bleibt bis auf den Dateinamen der Liste", async () => {
    mkdirSync(join(project, "config"));
    writeFileSync(join(project, "config", "claude-chat.json"), JSON.stringify({ mcpServers: { demo: { command: "demo-server" } } }));
    const list = ["--strict-mcp-config", "--mcp-config", "<serverliste>"];
    const off = await startOf(() => run(chat({ buildFolder: true })));
    expect(comparable(args(off))).toEqual([...chatArgs(false), ...list]);
    // die Datei mit der Liste lag im Projektordner des Tests, nicht im Arbeitsordner des Testlaufs
    expect(off.cmd[off.cmd.indexOf("--mcp-config") + 1].startsWith(join(project, "data") + sep)).toBe(true);
    await withEnv(enabled(), async () => {
      const on = await startOf(() => run(chat({ buildFolder: true })));
      const json = on.cmd[on.cmd.indexOf("--settings") + 1];
      expect(settingsOf(on)).toEqual({ permissions: { allow: fileRules(folder) } });
      expect(comparable(args(on))).toEqual([...chatArgs(false), "--settings", json, ...list]);
      expect(comparable(withoutSettings(on.cmd))).toEqual(comparable(off.cmd));
      // Abnahme 3 mit Serverliste: ohne Freigabe derselbe Befehl wie ausgeschaltet
      const plain = await startOf(() => run(chat()));
      expectNoBuildFolder(plain);
      expect(comparable(plain.cmd)).toEqual(comparable(off.cmd));
    });
  });

  test("direkte Aufrufe (Hilfsaufruf, Fallback-Kette, Dienst) fragen den Bauordner nicht ab, auch wenn er eingeschaltet ist", async () => {
    await withEnv(enabled(), async () => {
      // ohne cwd laufen sie im Projektordner: an Ort und Werkzeugliste läge es nicht
      await callClaude({ prompt: "Hilfsfrage", model: "claude-test", lean: true, timeoutMs: 5_000 });
      await callClaude({ prompt: "Fallback", model: "claude-test", outputFormat: "json", timeoutMs: 5_000 });
      await callClaudeStreaming({ prompt: "Rückblick", model: "claude-test", resumeSessionId: "sitzung-alt", timeoutMs: 5_000 });
      await runClaudeWithTimeout("Check-in", 5_000);
      const direct = starts.filter(start => !start.cmd.includes("--help"));
      expect(direct).toHaveLength(4);
      for (const start of starts) {
        expect(start.cwd).toBe(project);
        expectNoBuildFolder(start);
      }
      // Gegenprobe: in derselben Umgebung bekommt die freigegebene Chat-Anfrage die Schalter
      const on = await startOf(() => run(chat({ buildFolder: true })));
      expect(settingsOf(on).permissions.allow).toEqual(fileRules(folder));
    });
  });

  test("Geheimnisse: --settings enthält nur Regeln über Pfade, kein Wert aus der Umgebung steht im Befehl", async () => {
    await withEnv({ ...enabled(), ...PLANTED }, async () => {
      for (const streaming of [false, true]) {
        const start = await startOf(() => run(chat({ streaming, buildFolder: true, resumeSessionId: "sitzung-alt" })));
        expect(settingsOf(start)).toEqual({ permissions: { allow: fileRules(folder) } });
        expectOnlyPaths(start);
      }
    });
  });
});

// ---------------------------------------------------------------------------
// 5. Sandbox-Betrieb über die austauschbare Quelle
// ---------------------------------------------------------------------------

describe("Sandbox-Betrieb über die austauschbare Quelle: Rechner aus Temp-Ordnern", () => {
  /**
   * macOS mit Sandbox und ohne eigene Claude-Einstellungen. Gelesen wird nur unter base; was außerhalb liegt
   * (sandbox-exec, verwaltete Einstellungen), beantwortet der Test selbst, der echte Rechner wird nicht gefragt.
   */
  const machine = (root: string): BuildFolderContext => {
    const inside = (path: string) => path === base || path.startsWith(base + sep);
    return {
      home, root, platform: "darwin",
      which: () => null,
      exists: path => (inside(path) ? existsSync(path) : path === "/usr/bin/sandbox-exec"),
      realpath: path => realpathSync(path),
      readText: path => (inside(path) && existsSync(path) ? readFileSync(path, "utf8") : null),
      // Wie defaultBuildFolderContext: die Namen aus der Umgebung des Bots, für die Sperrliste der Befehle
      envNames: Object.keys(process.env),
    };
  };
  /**
   * Wie chatBuildFolderCall: Stand aus process.env, Projektordner ist der Arbeitsordner der Anfrage. Dessen
   * Bedingungen an Werkzeugliste und Arbeitsordner prüft der Abschnitt zur Standard-Quelle.
   */
  const source = (request: Pick<EngineRequest, "cwd">): BuildFolderCall | null => {
    const ctx = machine(request.cwd);
    return buildFolderCall(resolveBuildFolder(process.env, ctx), ctx);
  };
  /** Eingeschaltet ohne Angabe zu Befehlen: auf diesem Rechner heißt das Sandbox */
  const sandboxEnv = (): Record<string, string | undefined> => ({ ...enabled(), [BUILD_FOLDER_COMMANDS]: undefined });
  const request = (streaming: boolean, resumeSessionId?: string): EngineRequest => ({
    prompt: "Mach weiter", streaming, cwd: project, timeoutMs: 5_000, model: "claude-test", effort: "low", buildFolder: true,
    ...(resumeSessionId ? { resumeSessionId } : {}),
  });
  const call = (req: EngineRequest) => {
    const options = claudeOptionsFor(req, source);
    return req.streaming ? callClaudeStreaming(options) : callClaude(options);
  };

  for (const streaming of [false, true]) for (const resumeSessionId of [undefined, "sitzung-alt"]) {
    const name = `${streaming ? "Strom" : "JSON"}, ${resumeSessionId ? "fortgesetzte Session" : "frisch"}`;

    test(`${name}: mit Freigabe stehen --settings mit der Sandbox im Befehl und CLAUDE_ENV_FILE in der Umgebung`, async () => {
      await withEnv(sandboxEnv(), async () => {
        const start = await startOf(() => call(request(streaming, resumeSessionId)));
        expectSandboxCall(start);
        expect(start.env.CLAUDE_ENV_FILE.startsWith(project + sep)).toBe(true);
        expect(start.cwd).toBe(project);
        // Sessions laufen mit den neuen Schaltern weiter: --resume und --settings im selben Befehl
        if (resumeSessionId) expect(start.cmd[start.cmd.indexOf("--resume") + 1]).toBe(resumeSessionId);
        else expect(start.cmd).not.toContain("--resume");
        // der zweite Aufruf nimmt dieselbe Datei
        expect((await startOf(() => call(request(streaming, resumeSessionId)))).env.CLAUDE_ENV_FILE).toBe(start.env.CLAUDE_ENV_FILE);
        expect(readdirSync(project)).toEqual(["data"]);
      });
    });
  }

  test("ohne Freigabe fragt der Motor die Quelle nicht: es entsteht auch keine Umgebungsdatei", async () => {
    await withEnv(sandboxEnv(), async () => {
      for (const streaming of [false, true]) {
        expectNoBuildFolder(await startOf(() => call({ ...request(streaming, "sitzung-alt"), buildFolder: false })));
      }
      expect(readdirSync(project)).toEqual([]);
      // Gegenprobe: mit Freigabe legt dieselbe Quelle die Datei an
      expectSandboxCall(await startOf(() => call(request(false, "sitzung-alt"))));
    });
  });

  test("Geheimnisse: auch im Sandbox-Betrieb stehen im JSON und in der Umgebungsdatei nur Pfade", async () => {
    await withEnv({ ...sandboxEnv(), ...PLANTED }, async () => {
      for (const streaming of [false, true]) {
        const start = await startOf(() => call(request(streaming, "sitzung-alt")));
        expect(settingsOf(start).sandbox?.enabled).toBe(true);
        expectOnlyPaths(start);
        const envFile = readFileSync(start.env.CLAUDE_ENV_FILE, "utf8");
        expect(envFile).not.toContain(SECRET);
        expect(envFile).not.toContain(NOTE);
      }
    });
  });
});

// ---------------------------------------------------------------------------
// Wächter: der Arbeitsordner des Testlaufs
// ---------------------------------------------------------------------------

describe("Arbeitsordner des Testlaufs", () => {
  test("für den Bauordner ist dort nichts entstanden und nichts geändert", () => {
    // jeder Test dieser Datei läuft in seinem eigenen Projektordner im Temp-Ordner
    expect(process.cwd()).toBe(project);
    expect(project.startsWith(base + sep)).toBe(true);
    expect(originState()).toEqual(originBefore);
  });
});
