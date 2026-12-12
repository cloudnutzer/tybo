/**
 * Issue #1061, Bauordner (src/lib/bauordner.ts): was ein Chat-Aufruf von
 * Claude Code mitbekommt und wie tybo es beschreibt. Das JSON für
 * `claude --settings`, die Umgebungsdatei für Befehle, der Aufruf selbst,
 * dazu der Abschnitt im Prompt und die Zeilen für Prüfbericht und Status.
 * Maßstab ist die beabsichtigte Wirkung: Dateiwerkzeuge nur im Bauordner; im
 * Sandbox-Betrieb schreiben Befehle nur dort, lesen weder Home noch
 * Projektordner und kommen an der Sandbox nicht vorbei; tybo selbst legt im
 * Bauordner nichts an.
 *
 * Jeder Test baut sich einen Rechner aus Temp-Ordnern: Home und Projektordner
 * nebeneinander, dazu ein freier Platz. Was außerhalb davon liegt (/Users,
 * /home, sandbox-exec), beantwortet der Test selbst; der echte Rechner wird
 * dort nicht gefragt. Pfadprüfung und Stand aus der .env: tests/bauordner.test.ts.
 */

import { afterEach, describe, expect, test } from "bun:test";
import {
  chmodSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, statSync,
  symlinkSync, unlinkSync, utimesSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import {
  PACKAGE_REGISTRIES, buildFolderCall, buildFolderEngineText, buildFolderEnvFile, buildFolderEnvFileContent, buildFolderHome, buildFolderPromptSection,
  buildFolderSettings, describeBuildFolder, resolveBuildFolder, rulePath, sandboxSupport, sharedGitDir,
  type BuildFolderCall, type BuildFolderContext, type BuildFolderState,
} from "../src/lib/bauordner";

/** Home und Projektordner nebeneinander, dazu ein freier Platz außerhalb von beiden */
interface Machine { base: string; home: string; root: string; free: string }

/** Was außerhalb der Temp-Ordner als vorhanden gilt; ohne Angabe nur die Sandbox von macOS */
interface Outside { present?: readonly string[]; programs?: readonly string[] }

/** Form des JSON für `claude --settings` */
interface SandboxBlock {
  enabled: boolean;
  autoAllowBashIfSandboxed: boolean;
  allowUnsandboxedCommands: boolean;
  failIfUnavailable: boolean;
  filesystem: { allowWrite: string[]; denyWrite: string[]; denyRead: string[]; allowRead: string[] };
  network: { allowedDomains: string[]; strictAllowlist: boolean };
  credentials: { envVars: { name: string; mode: string }[] };
}
interface Settings { permissions: { allow: string[]; deny?: string[] }; sandbox?: SandboxBlock }

const SANDBOX_EXEC = "/usr/bin/sandbox-exec";
/** Bauordner für Tests, die keine Dateien brauchen */
const DEMO = "/Users/demo/tybo-projekte";
/** Geheimnisse im Projektordner, die auch das Werkzeug Read nicht lesen darf */
const SECRETS = [".env", ".env.*", "config/.google-tokens.json", "data/backups/**", ".elevenlabs-*"];
/** Werkzeug-Ordner im Home, die Befehle lesen dürfen (Node, Bun, Python, Rust); die Liste im Modul ist nicht exportiert */
const TOOLS = [
  ".bun", ".nvm", ".volta", ".fnm", ".asdf", ".pyenv", ".deno", ".rustup", ".cargo/bin",
  ".local/share/mise", ".local/share/fnm", ".local/share/uv", ".local/share/pnpm", "Library/pnpm",
];
/** Die Apple-Werkzeuge, die die Umgebungsdatei im PATH vor /usr/bin stellt, wenn es sie gibt */
const APPLE_TOOLS = "/Library/Developer/CommandLineTools/usr/bin";
/** Die eine Log-Zeile, wenn die Umgebungsdatei nicht entsteht; code: Fehlercode des Dateisystems */
const envFileLog = (code: string) => `[Bauordner] Umgebung für Befehle nicht angelegt (${code}); dieser Aufruf läuft ohne Befehle im Bauordner`;
/** Hinweis, wenn die Sandbox an den Pfaden von Home oder Projektordner scheitert */
const SANDBOX_PATH_NOTE = "Der Pfad deines Home-Ordners oder des Ordners von tybo enthält Zeichen mit Sonderbedeutung; die Sandbox ließe sich damit nicht sicher zuschneiden.";
/** Als root greift ein entzogenes Schreibrecht nicht */
const isRoot = process.getuid?.() === 0;
const bases: string[] = [];

afterEach(() => {
  for (const base of bases.splice(0)) rmSync(base, { recursive: true, force: true });
});

function machine(): Machine {
  // realpath: unter macOS ist der Temp-Ordner nur über einen Symlink erreichbar
  const base = realpathSync(mkdtempSync(join(tmpdir(), "bauordner-test-")));
  bases.push(base);
  const m = { base, home: join(base, "heim", "demo"), root: join(base, "code", "tybo"), free: join(base, "frei") };
  for (const dir of [m.home, m.root, m.free]) mkdirSync(dir, { recursive: true });
  return m;
}

/** Echte Dateien in den Temp-Ordnern; außerhalb gilt nur, was der Test in outside angibt */
function context(m: Machine, overrides: Partial<BuildFolderContext> = {}, outside: Outside = {}): BuildFolderContext {
  const inside = (path: string) => path === m.base || path.startsWith(m.base + sep);
  const present = outside.present ?? [SANDBOX_EXEC];
  return {
    home: m.home, root: m.root, platform: "darwin",
    which: cmd => (outside.programs?.includes(cmd) ? `/usr/bin/${cmd}` : null),
    exists: path => (inside(path) ? existsSync(path) : present.includes(path)),
    realpath: path => realpathSync(path),
    readText: path => {
      if (!inside(path)) return null;
      try {
        return readFileSync(path, "utf8");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw error;
      }
    },
    ...overrides,
  };
}

/** Was `tybo setup bauordner` anlegt: den Ordner mit dem Unterordner .tybo */
function setUp(folder: string): string {
  mkdirSync(join(folder, ".tybo"), { recursive: true });
  return folder;
}

/** Gültiger Stand von Hand, ohne den Weg über die .env; Sandbox-Betrieb, wenn nicht anders angegeben */
function stateFor(path: string, overrides: Partial<BuildFolderState> = {}): BuildFolderState {
  return {
    enabled: true, active: true, problem: null, path, alias: null,
    commands: "sandbox", commandsOff: false, commandsReason: "", packages: false, platform: "darwin", ...overrides,
  };
}

function settingsOf(state: BuildFolderState, ctx: BuildFolderContext): Settings {
  const settings = buildFolderSettings(state, ctx);
  if (!settings) throw new Error("keine Einstellungen, erwartet war ein gültiger Stand");
  return settings as unknown as Settings;
}

function sandboxOf(state: BuildFolderState, ctx: BuildFolderContext): SandboxBlock {
  const { sandbox } = settingsOf(state, ctx);
  if (!sandbox) throw new Error("kein sandbox-Block, erwartet war der Sandbox-Betrieb");
  return sandbox;
}

function callOf(state: BuildFolderState, ctx: BuildFolderContext, logs: string[] = []): BuildFolderCall {
  const call = buildFolderCall(state, ctx, line => { logs.push(line); });
  if (!call) throw new Error("kein Aufruf, erwartet war ein gültiger Stand");
  return call;
}

/** Die zwei Regeln der Dateiwerkzeuge für einen Ordner; //… ist in Rechte-Regeln ein absoluter Pfad */
const fileRules = (folder: string) => [`Read(/${folder}/**)`, `Edit(/${folder}/**)`];
const secretRules = (folder: string) => SECRETS.map(pattern => `Read(/${folder}/${pattern})`);
const sorted = (list: readonly string[]) => [...list].sort();
const within = (child: string, parent: string) => child === parent || child.startsWith(parent + sep);
/** Echter Pfad, wenn es den Eintrag gibt: ein Symlink zählt mit seinem Ziel */
const real = (path: string) => (existsSync(path) ? realpathSync(path) : path);

/** Alle Einträge unter dir, ohne Symlinks zu folgen: Art, Ziel, Änderungszeit und Inhalt */
function snapshot(dir: string): Map<string, string> {
  const entries = new Map<string, string>();
  const walk = (current: string) => {
    for (const name of readdirSync(current).sort()) {
      const path = join(current, name);
      const info = lstatSync(path);
      const key = relative(dir, path);
      if (info.isSymbolicLink()) entries.set(key, `Symlink auf ${readlinkSync(path)}`);
      else if (info.isDirectory()) {
        entries.set(key, `Ordner ${info.mtimeMs}`);
        walk(path);
      } else entries.set(key, `Datei ${info.mtimeMs} ${readFileSync(path, "utf8")}`);
    }
  };
  walk(dir);
  return entries;
}

/** Verlinkter Git-Arbeitsbaum, wie `git worktree add` ihn anlegt; liefert das gemeinsame .git des Hauptklons */
function linkWorktree(m: Machine, folder: string, name: string, pointer?: string): string {
  const own = join(m.base, "code", "haupt", ".git", "worktrees", name);
  mkdirSync(own, { recursive: true });
  writeFileSync(join(own, "commondir"), "../..\n");
  writeFileSync(join(folder, ".git"), `gitdir: ${pointer ?? own}\n`);
  return join(m.base, "code", "haupt", ".git");
}

describe("rulePath", () => {
  test("posix: zwei Schrägstriche vor dem absoluten Pfad", () => {
    expect(rulePath("/Users/demo/x", "darwin")).toBe("//Users/demo/x");
    expect(rulePath("/home/demo/x", "linux")).toBe("//home/demo/x");
  });

  test("Windows: Laufwerk klein, Schrägstriche statt Rückstrichen", () => {
    expect(rulePath("C:\\Users\\demo\\x", "win32")).toBe("//c/Users/demo/x");
  });
});

describe("sharedGitDir", () => {
  test("kein Git und gewöhnlicher Klon: null", () => {
    const m = machine();
    expect(sharedGitDir(m.root, context(m))).toBeNull();
    mkdirSync(join(m.root, ".git", "objects"), { recursive: true });
    writeFileSync(join(m.root, ".git", "HEAD"), "ref: refs/heads/master\n");
    expect(sharedGitDir(m.root, context(m))).toBeNull();
  });

  test("verlinkter Arbeitsbaum: der echte Pfad des gemeinsamen .git", () => {
    const m = machine();
    const shared = linkWorktree(m, m.root, "x");
    expect(sharedGitDir(m.root, context(m))).toBe(shared);
    // Relativer Verweis (git mit worktree.useRelativePaths)
    linkWorktree(m, m.root, "x", "../haupt/.git/worktrees/x");
    expect(sharedGitDir(m.root, context(m))).toBe(shared);
    // Der Hauptklon ist über einen Symlink genannt: es zählt sein echter Pfad
    symlinkSync(join(m.base, "code", "haupt"), join(m.free, "haupt"));
    linkWorktree(m, m.root, "x", join(m.free, "haupt", ".git", "worktrees", "x"));
    expect(sharedGitDir(m.root, context(m))).toBe(shared);
  });

  test("gemeinsames Verzeichnis im Projektordner selbst: null", () => {
    const m = machine();
    const own = join(m.root, ".bare", "worktrees", "x");
    mkdirSync(own, { recursive: true });
    writeFileSync(join(own, "commondir"), "../..\n");
    writeFileSync(join(m.root, ".git"), `gitdir: ${own}\n`);
    expect(sharedGitDir(m.root, context(m))).toBeNull();
  });
});

describe("Umgebungsdatei für Befehle", () => {
  const bash = Bun.which("bash");

  test("Pfade: die Datei im Datenordner des Projekts, HOME der Befehle im Bauordner", () => {
    expect(buildFolderEnvFile("/Users/demo/tybo")).toBe("/Users/demo/tybo/data/bauordner/umgebung.sh");
    expect(buildFolderHome(DEMO)).toBe("/Users/demo/tybo-projekte/.tybo/home");
    // Die Datei hängt allein am Projektordner: Sie liegt nie im Bauordner, auch nicht in dessen Unterordner .tybo
    expect(within(buildFolderEnvFile("/Users/demo/tybo"), DEMO)).toBe(false);
    expect(within(buildFolderHome(DEMO), DEMO)).toBe(true);
  });

  test("Inhalt: HOME in einfachen Anführungszeichen, Ordner anlegen, XDG_* leeren", () => {
    const lines = buildFolderEnvFileContent(DEMO).split("\n");
    expect(lines).toContain("export HOME='/Users/demo/tybo-projekte/.tybo/home'");
    expect(lines.some(line => line.includes('mkdir -p "$HOME"'))).toBe(true);
    const unset = (lines.find(line => line.startsWith("unset ")) ?? "").split(" ");
    for (const name of ["XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME"]) expect(unset).toContain(name);
    expect(lines.at(-1)).toBe("");
  });

  test("Inhalt im Wortlaut: Hinweis, HOME, Ordner anlegen, XDG_* leeren, Apple-Werkzeuge im PATH, sonst nichts", () => {
    expect(buildFolderEnvFileContent(DEMO).split("\n")).toEqual([
      "# Von tybo erzeugt und bei jedem Aufruf erneuert. Änderungen gehen verloren.",
      "export HOME='/Users/demo/tybo-projekte/.tybo/home'",
      '[ -d "$HOME" ] || mkdir -p "$HOME" 2>/dev/null',
      "unset XDG_CONFIG_HOME XDG_CACHE_HOME XDG_DATA_HOME XDG_STATE_HOME",
      `if [ -d ${APPLE_TOOLS} ]; then PATH=":$PATH"; PATH="\${PATH/:\\/usr\\/bin/:${APPLE_TOOLS}:/usr/bin}"; PATH="\${PATH#:}"; fi`,
      "",
    ]);
    // Nur die Zeile mit HOME hängt am Bauordner
    const other = buildFolderEnvFileContent("/Users/demo/anderer ordner").split("\n");
    expect(other[1]).toBe("export HOME='/Users/demo/anderer ordner/.tybo/home'");
    expect(other.filter((_, index) => index !== 1)).toEqual(buildFolderEnvFileContent(DEMO).split("\n").filter((_, index) => index !== 1));
  });

  test.skipIf(!bash)("in bash eingelesen: HOME zeigt in den Bauordner und entsteht dort, XDG_* sind leer", () => {
    const m = machine();
    // Leerzeichen im Namen: die Anführungszeichen müssen halten
    const folder = setUp(join(m.free, "bau ordner"));
    const file = join(m.free, "umgebung.sh");
    writeFileSync(file, buildFolderEnvFileContent(folder));
    const script = 'source "$1" && printf "%s\\n" "$HOME" "${XDG_CONFIG_HOME:-leer}" "${XDG_CACHE_HOME:-leer}" "${XDG_DATA_HOME:-leer}" "${XDG_STATE_HOME:-leer}"';
    const run = Bun.spawnSync([bash ?? "bash", "-c", script, "bash", file], {
      env: {
        PATH: "/usr/bin:/bin", HOME: m.home,
        XDG_CONFIG_HOME: join(m.home, ".config"), XDG_CACHE_HOME: join(m.home, ".cache"),
        XDG_DATA_HOME: join(m.home, ".local", "share"), XDG_STATE_HOME: join(m.home, ".local", "state"),
      },
    });
    expect(run.stderr.toString()).toBe("");
    expect(run.exitCode).toBe(0);
    expect(run.stdout.toString().trimEnd().split("\n")).toEqual([join(folder, ".tybo", "home"), "leer", "leer", "leer", "leer"]);
    expect(existsSync(join(folder, ".tybo", "home"))).toBe(true);
    // Im bisherigen Home ist nichts entstanden
    expect(readdirSync(m.home)).toEqual([]);
  });

  // Die Zeile fragt den echten Rechner nach den Apple-Werkzeugen; der Test erwartet deshalb, was dieser Rechner hergibt
  test.skipIf(!bash)("in bash eingelesen: die Apple-Werkzeuge stehen im PATH direkt vor /usr/bin, wo es sie gibt; sonst bleibt der PATH", () => {
    const m = machine();
    const file = join(m.free, "umgebung.sh");
    writeFileSync(file, buildFolderEnvFileContent(setUp(join(m.free, "bau"))));
    const path = "/opt/demo/bin:/usr/local/bin:/usr/bin:/bin";
    const run = Bun.spawnSync([bash ?? "bash", "-c", 'source "$1" && printf "%s\\n" "$PATH"', "bash", file], { env: { PATH: path, HOME: m.home } });
    expect(run.stderr.toString()).toBe("");
    expect(run.exitCode).toBe(0);
    expect(run.stdout.toString().trimEnd()).toBe(existsSync(APPLE_TOOLS) ? `/opt/demo/bin:/usr/local/bin:${APPLE_TOOLS}:/usr/bin:/bin` : path);
  });

  test.skipIf(!bash)("in bash eingelesen: auch ein PATH, der mit /usr/bin beginnt oder es nicht enthält, bleibt heil", () => {
    const m = machine();
    const file = join(m.free, "umgebung.sh");
    writeFileSync(file, buildFolderEnvFileContent(setUp(join(m.free, "bau"))));
    const tools = existsSync(APPLE_TOOLS);
    const cases: [string, string][] = [
      // Am Anfang: die Apple-Werkzeuge kommen davor, ohne führenden Doppelpunkt
      ["/usr/bin:/bin", tools ? `${APPLE_TOOLS}:/usr/bin:/bin` : "/usr/bin:/bin"],
      // Nur der erste Treffer wird ersetzt
      ["/usr/bin:/opt/demo/bin:/usr/bin", tools ? `${APPLE_TOOLS}:/usr/bin:/opt/demo/bin:/usr/bin` : "/usr/bin:/opt/demo/bin:/usr/bin"],
      // Ohne /usr/bin ändert sich nichts, auch kein Doppelpunkt bleibt hängen
      ["/opt/demo/bin:/bin", "/opt/demo/bin:/bin"],
      // Ein Ordner, der nur so anfängt, zählt als Treffer: harmlos, die Apple-Werkzeuge stehen dann davor
      ["/opt/demo/bin:/usr/binx", tools ? `/opt/demo/bin:${APPLE_TOOLS}:/usr/binx` : "/opt/demo/bin:/usr/binx"],
    ];
    for (const [path, expected] of cases) {
      const run = Bun.spawnSync([bash ?? "bash", "-c", 'source "$1" && printf "%s\\n" "$PATH"', "bash", file], { env: { PATH: path, HOME: m.home } });
      expect(run.stderr.toString(), path).toBe("");
      expect(run.stdout.toString().trimEnd(), path).toBe(expected);
    }
  });

  test.skipIf(!bash)("in bash eingelesen: lässt sich der Ordner für HOME nicht anlegen, läuft der Befehl trotzdem, ohne Fehlerzeile", () => {
    const m = machine();
    // Wo der Bauordner läge, liegt eine Datei
    const blocked = join(m.free, "kein-ordner");
    writeFileSync(blocked, "x");
    const file = join(m.free, "umgebung.sh");
    writeFileSync(file, buildFolderEnvFileContent(blocked));
    const run = Bun.spawnSync([bash ?? "bash", "-c", 'source "$1"; printf "%s\\n" "$?" "$HOME"', "bash", file], { env: { PATH: "/usr/bin:/bin", HOME: m.home } });
    expect(run.stderr.toString()).toBe("");
    expect(run.stdout.toString().trimEnd().split("\n")).toEqual(["0", join(blocked, ".tybo", "home")]);
  });
});

describe("ohne gültigen Bauordner", () => {
  test("aus, ungültiger Pfad oder nicht eingerichtet: keine Einstellungen, kein Aufruf, nichts geschrieben", () => {
    const m = machine();
    setUp(join(m.free, "bau"));
    setUp(join(m.root, "bau"));
    mkdirSync(join(m.home, "tybo-projekte"));
    const ctx = context(m);
    const states = [
      resolveBuildFolder({}, ctx),
      resolveBuildFolder({ TYBO_BAUORDNER: "false", TYBO_BAUORDNER_PFAD: join(m.free, "bau"), TYBO_BAUORDNER_BEFEHLE: "sandbox" }, ctx),
      // Ordner im Projektordner: ungültig, obwohl eingerichtet
      resolveBuildFolder({ TYBO_BAUORDNER: "true", TYBO_BAUORDNER_PFAD: join(m.root, "bau") }, ctx),
      // ~/tybo-projekte ohne .tybo: die Variable allein gibt nichts frei
      resolveBuildFolder({ TYBO_BAUORDNER: "true" }, ctx),
      // Stand von Hand: ein Pfad ohne active zählt nicht
      stateFor(join(m.free, "bau"), { active: false }),
    ];
    const before = [...snapshot(m.base)];
    const logs: string[] = [];
    for (const state of states) {
      expect(state.active).toBe(false);
      expect(buildFolderSettings(state, ctx)).toBeNull();
      expect(buildFolderCall(state, ctx, line => { logs.push(line); })).toBeNull();
    }
    expect([...snapshot(m.base)]).toEqual(before);
    expect(logs).toEqual([]);
  });
});

describe("buildFolderSettings: nur Dateien (files und own)", () => {
  test("genau die zwei Regeln für den Bauordner, sonst nichts", () => {
    const m = machine();
    const folder = setUp(join(m.home, "tybo-projekte"));
    const other = join(m.base, "daten");
    mkdirSync(join(m.home, ".bun"));
    mkdirSync(other);
    linkWorktree(m, m.root, "x");
    for (const commands of ["files", "own"] as const) {
      for (const packages of [false, true]) {
        for (const platform of ["darwin", "linux"] as const) {
          const settings = settingsOf(stateFor(folder, { commands, packages, platform }), context(m, { platform, alsoProtected: [other] }));
          expect(settings).toStrictEqual({ permissions: { allow: fileRules(folder) } });
          expect(settings).not.toHaveProperty("sandbox");
          for (const key of ["deny", "defaultMode", "additionalDirectories"]) expect(settings.permissions).not.toHaveProperty(key);
        }
      }
    }
  });

  test("abweichende Schreibweise: dasselbe Paar für alias", () => {
    const m = machine();
    const folder = setUp(join(m.free, "bau"));
    symlinkSync(folder, join(m.home, "projekte"));
    const state = resolveBuildFolder({ TYBO_BAUORDNER: "true", TYBO_BAUORDNER_PFAD: "~/projekte", TYBO_BAUORDNER_BEFEHLE: "aus" }, context(m));
    expect(state).toMatchObject({ active: true, commands: "files", path: folder, alias: join(m.home, "projekte") });
    const both = { permissions: { allow: [...fileRules(folder), ...fileRules(join(m.home, "projekte"))] } };
    expect(settingsOf(state, context(m))).toStrictEqual(both);
    expect(settingsOf({ ...state, commands: "own" }, context(m))).toStrictEqual(both);
  });
});

describe("buildFolderSettings: Sandbox", () => {
  test("aus der .env bis zum JSON: das ganze Objekt, Feld für Feld (macOS)", () => {
    const m = machine();
    const folder = setUp(join(m.home, "tybo-projekte"));
    const other = join(m.base, "daten", "ablage");
    mkdirSync(other, { recursive: true });
    mkdirSync(join(m.home, ".bun"));
    const ctx = context(m, { alsoProtected: [other] });
    const state = resolveBuildFolder({ TYBO_BAUORDNER: "true" }, ctx);
    expect(state).toMatchObject({ active: true, commands: "sandbox", path: folder, alias: null, packages: false });
    const settings = settingsOf(state, ctx);
    expect(sorted(Object.keys(settings))).toEqual(["permissions", "sandbox"]);
    expect(sorted(Object.keys(settings.permissions))).toEqual(["allow", "deny"]);
    expect(settings.permissions.allow).toEqual(fileRules(folder));
    expect(sorted(settings.permissions.deny ?? [])).toEqual(sorted([...secretRules(m.root), ...secretRules(other)]));

    const sandbox = sandboxOf(state, ctx);
    expect(sorted(Object.keys(sandbox))).toEqual(["allowUnsandboxedCommands", "autoAllowBashIfSandboxed", "credentials", "enabled", "failIfUnavailable", "filesystem", "network"]);
    expect(sandbox.enabled).toBe(true);
    expect(sandbox.autoAllowBashIfSandboxed).toBe(true);
    // Kein zweiter Versuch ohne Sandbox; startet sie nicht, läuft kein Befehl
    expect(sandbox.allowUnsandboxedCommands).toBe(false);
    expect(sandbox.failIfUnavailable).toBe(true);

    expect(sorted(Object.keys(sandbox.filesystem))).toEqual(["allowRead", "allowWrite", "denyRead", "denyWrite"]);
    expect(sandbox.filesystem.allowWrite).toEqual([folder]);
    for (const path of [m.root, other]) expect(sandbox.filesystem.denyWrite).toContain(path);
    for (const path of [m.home, "/Users", "/Volumes", m.root, other]) expect(sandbox.filesystem.denyRead).toContain(path);
    // Lesen: der Bauordner, der Ordner mit der Umgebungsdatei im Projektordner, dann die Werkzeug-Ordner
    expect(sandbox.filesystem.allowRead).toEqual([folder, join(m.root, "data", "bauordner"), join(m.home, ".bun")]);

    expect(sandbox.network).toStrictEqual({ allowedDomains: [], strictAllowlist: true });
    // Befehle sehen keine Variablen der Claude-Anmeldung (Probe o1 gegen o2 am echten Claude Code)
    expect(sandbox.credentials.envVars).toContainEqual({ name: "ANTHROPIC_API_KEY", mode: "deny" });
    for (const entry of sandbox.credentials.envVars) expect(entry.mode).toBe("deny");
  });

  test("Netz: mit Paketen genau die Paketquellen, sonst keine Adresse", () => {
    const m = machine();
    const folder = setUp(join(m.home, "tybo-projekte"));
    expect([...PACKAGE_REGISTRIES]).toEqual(["registry.npmjs.org", "pypi.org", "files.pythonhosted.org"]);
    expect(sandboxOf(stateFor(folder, { packages: true }), context(m)).network).toStrictEqual({ allowedDomains: [...PACKAGE_REGISTRIES], strictAllowlist: true });
    expect(sandboxOf(stateFor(folder, { packages: false }), context(m)).network).toStrictEqual({ allowedDomains: [], strictAllowlist: true });
  });

  test("Linux: denyRead nennt nur die vorhandenen Ordner mit Nutzerdaten", () => {
    const m = machine();
    const folder = setUp(join(m.home, "tybo-projekte"));
    const ctx = context(m, { platform: "linux" }, { present: ["/home", "/srv", "/run/media"], programs: ["bwrap", "socat"] });
    const { denyRead, allowWrite } = sandboxOf(stateFor(folder, { platform: "linux" }), ctx).filesystem;
    for (const path of [m.home, m.root, "/home", "/srv", "/run/media"]) expect(denyRead).toContain(path);
    // bubblewrap bindet nur vorhandene Pfade
    for (const path of ["/root", "/mnt", "/media", "/Users", "/Volumes"]) expect(denyRead).not.toContain(path);
    expect(allowWrite).toEqual([folder]);
    const all = ["/home", "/root", "/mnt", "/media", "/run/media", "/srv"];
    const everywhere = sandboxOf(stateFor(folder, { platform: "linux" }), context(m, { platform: "linux" }, { present: all })).filesystem;
    for (const path of all) expect(everywhere.denyRead).toContain(path);
  });

  test("verlinkter Git-Arbeitsbaum: das gemeinsame .git ist für Schreiben und Lesen gesperrt", () => {
    const m = machine();
    const folder = setUp(join(m.home, "tybo-projekte"));
    const other = join(m.base, "daten", "ablage");
    mkdirSync(other, { recursive: true });
    const plain = sandboxOf(stateFor(folder), context(m, { alsoProtected: [other] })).filesystem;
    const shared = linkWorktree(m, m.root, "tybo");
    expect(plain.denyWrite).not.toContain(shared);
    const linked = sandboxOf(stateFor(folder), context(m, { alsoProtected: [other] })).filesystem;
    for (const path of [m.root, other, shared]) {
      expect(linked.denyWrite).toContain(path);
      expect(linked.denyRead).toContain(path);
    }
    // Hängt auch der zweite geschützte Ordner an einem Hauptklon, gilt für ihn dasselbe
    linkWorktree(m, other, "ablage");
    const both = sandboxOf(stateFor(folder), context(m, { alsoProtected: [other] })).filesystem;
    for (const entry of both.denyWrite) expect(both.denyRead).toContain(entry);
    expect(both.denyWrite).toContain(shared);
    expect(both.allowWrite).toEqual([folder]);
  });

  test("allowRead: nur vorhandene Werkzeug-Ordner, keine Ablagen für Schlüssel", () => {
    const m = machine();
    const folder = setUp(join(m.home, "tybo-projekte"));
    for (const dir of [".bun", ".cargo/bin", ".local/share/mise"]) mkdirSync(join(m.home, dir), { recursive: true });
    // Es fehlen .nvm, .volta und alle anderen. Vorhanden, aber kein Werkzeug-Ordner:
    for (const dir of [".ssh", ".aws", ".config/gh", ".claude", ".local/share/keyrings", "Library/Keychains", "Documents"]) mkdirSync(join(m.home, dir), { recursive: true });
    writeFileSync(join(m.home, ".npmrc"), "//registry.npmjs.org/:_authToken=geheim");
    writeFileSync(join(m.home, ".cargo", "credentials.toml"), "geheim");
    const { allowRead } = sandboxOf(stateFor(folder), context(m)).filesystem;
    const expected = [folder, join(m.root, "data", "bauordner"), join(m.home, ".bun"), join(m.home, ".cargo", "bin"), join(m.home, ".local", "share", "mise")];
    expect(allowRead).toEqual(expected);
    for (const missing of [".nvm", ".volta", ".cargo"]) expect(allowRead).not.toContain(join(m.home, missing));
    // Home und Projektordner über Symlinks genannt: dieselben Einträge, mit den echten Pfaden
    symlinkSync(m.home, join(m.base, "h"));
    symlinkSync(m.root, join(m.base, "r"));
    expect(sandboxOf(stateFor(folder), context(m, { home: join(m.base, "h"), root: join(m.base, "r") })).filesystem.allowRead).toEqual(expected);
  });

  test("allowRead: Der Ordner mit der Umgebungsdatei steht immer darin, auch ohne Werkzeug-Ordner und ehe es ihn gibt", () => {
    const m = machine();
    const folder = setUp(join(m.free, "bau"));
    const data = join(m.root, "data", "bauordner");
    for (const platform of ["darwin", "linux"] as const) {
      for (const packages of [false, true]) {
        const fs = sandboxOf(stateFor(folder, { platform, packages }), context(m, { platform })).filesystem;
        expect(fs.allowRead).toEqual([folder, data]);
        // Lesen ja, schreiben nein: Der Ordner liegt im gesperrten Projektordner
        expect(fs.allowWrite).toEqual([folder]);
        expect(fs.denyWrite.some(entry => within(data, entry))).toBe(true);
      }
    }
    expect(data).toBe(dirname(buildFolderEnvFile(m.root)));
    // Ohne Sandbox gibt es die Ausnahme nicht
    for (const commands of ["files", "own"] as const) expect(JSON.stringify(settingsOf(stateFor(folder, { commands }), context(m)))).not.toContain(data);
    // buildFolderSettings selbst legt nichts an
    expect(existsSync(join(m.root, "data"))).toBe(false);
  });

  test("alle bekannten Werkzeug-Ordner vorhanden: kein Eintrag gibt eine Ablage für Schlüssel frei", () => {
    const m = machine();
    const folder = setUp(join(m.home, "tybo-projekte"));
    const secrets = [".ssh", ".aws", ".gnupg", ".config", ".claude", ".npmrc", ".netrc", ".cargo/credentials.toml", ".local/share/keyrings", "Library/Keychains", "Library/Application Support"];
    // Auch die Ablagen gibt es: stünde eine von ihnen in der Liste des Moduls, käme sie in allowRead
    for (const dir of [...TOOLS, ...secrets]) mkdirSync(join(m.home, dir), { recursive: true });
    for (const platform of ["darwin", "linux"] as const) {
      const { allowRead } = sandboxOf(stateFor(folder, { platform }), context(m, { platform })).filesystem;
      expect(allowRead.length).toBeGreaterThan(2);
      for (const entry of allowRead) {
        for (const secret of secrets) expect(within(join(m.home, secret), entry), `${entry} gibt ${secret} frei`).toBe(false);
      }
    }
  });

  test("abweichende Schreibweise: Regeln für beide, geschrieben wird nur im echten Ordner", () => {
    const m = machine();
    const folder = setUp(join(m.free, "bau"));
    symlinkSync(folder, join(m.home, "projekte"));
    const state = resolveBuildFolder({ TYBO_BAUORDNER: "true", TYBO_BAUORDNER_PFAD: "~/projekte", TYBO_BAUORDNER_PAKETE: "true" }, context(m));
    expect(state).toMatchObject({ commands: "sandbox", path: folder, alias: join(m.home, "projekte") });
    const settings = settingsOf(state, context(m));
    expect(settings.permissions.allow).toEqual([...fileRules(folder), ...fileRules(join(m.home, "projekte"))]);
    expect(settings.sandbox?.filesystem.allowWrite).toEqual([folder]);
    expect(settings.sandbox?.network.allowedDomains).toEqual([...PACKAGE_REGISTRIES]);
  });

  test("Werkzeug-Ordner als Symlink kommt nicht in allowRead, wohin er auch zeigt", () => {
    const m = machine();
    const folder = setUp(join(m.home, "tybo-projekte"));
    mkdirSync(join(m.home, ".ssh"));
    const outside = join(m.free, "werkzeug");
    for (const dir of ["bin", "mise"]) mkdirSync(join(outside, dir), { recursive: true });
    // Auf Projektordner, Home und Schlüssel, aber auch auf einen harmlosen Ordner außerhalb
    symlinkSync(m.root, join(m.home, ".bun"));
    symlinkSync(m.home, join(m.home, ".nvm"));
    symlinkSync(join(m.home, ".ssh"), join(m.home, ".volta"));
    symlinkSync(outside, join(m.home, ".deno"));
    // Der Symlink liegt weiter oben: Auch .cargo/bin und .local/share/mise sind dann keine gewöhnlichen Ordner
    symlinkSync(outside, join(m.home, ".cargo"));
    mkdirSync(join(m.home, ".local"));
    symlinkSync(outside, join(m.home, ".local", "share"));
    // Symlink ohne Ziel
    symlinkSync(join(m.free, "fehlt"), join(m.home, ".pyenv"));
    // Gegenprobe: Ein gewöhnlicher Ordner daneben bleibt
    mkdirSync(join(m.home, ".rustup"));
    for (const dir of [".bun", ".nvm", ".volta", ".deno", ".cargo/bin", ".local/share/mise"]) expect(existsSync(join(m.home, dir)), dir).toBe(true);
    for (const platform of ["darwin", "linux"] as const) {
      const { allowRead } = sandboxOf(stateFor(folder, { platform }), context(m, { platform })).filesystem;
      expect(allowRead).toEqual([folder, join(m.root, "data", "bauordner"), join(m.home, ".rustup")]);
      for (const entry of allowRead) {
        for (const guarded of [m.home, m.root, join(m.home, ".ssh")]) expect(within(guarded, real(entry)), entry).toBe(false);
      }
    }
    // Wird aus dem Symlink ein gewöhnlicher Ordner, zählt er wieder
    unlinkSync(join(m.home, ".deno"));
    mkdirSync(join(m.home, ".deno"));
    expect(sandboxOf(stateFor(folder), context(m)).filesystem.allowRead).toEqual([folder, join(m.root, "data", "bauordner"), join(m.home, ".deno"), join(m.home, ".rustup")]);
  });

  // Ob ein Pfad mit Sonderzeichen die Sandbox ausschließt, gilt auch für das gemeinsame .git eines verlinkten
  // Git-Arbeitsbaums: Liegt der Hauptklon unter einem Namen mit Sonderzeichen (hier eckige Klammern, in Sandbox-Pfaden
  // ein Suchmuster), wäre nicht sicher, ob die Sperre noch das gemeinsame .git trifft. Dann gibt es keine Sandbox.
  test("gemeinsames .git unter einem Pfad mit Sonderzeichen: kein solcher Pfad im sandbox-Block", () => {
    const m = machine();
    setUp(join(m.home, "tybo-projekte"));
    const own = join(m.base, "code", "haupt [alt]", ".git", "worktrees", "tybo");
    mkdirSync(own, { recursive: true });
    writeFileSync(join(own, "commondir"), "../..\n");
    writeFileSync(join(m.root, ".git"), `gitdir: ${own}\n`);
    const ctx = context(m);
    for (const commands of [undefined, "sandbox"]) {
      const state = resolveBuildFolder({ TYBO_BAUORDNER: "true", TYBO_BAUORDNER_BEFEHLE: commands }, ctx);
      expect(state.active).toBe(true);
      expect(state.commands).toBe("files");
      expect(state.commandsReason).toContain("Zeichen mit Sonderbedeutung");
      // Entweder gibt es keine Sandbox, oder ihre Pfade sind frei von Sonderzeichen
      const fs = settingsOf(state, ctx).sandbox?.filesystem;
      for (const path of fs ? [...fs.allowWrite, ...fs.denyWrite, ...fs.denyRead, ...fs.allowRead] : []) {
        expect(path).not.toMatch(/[*?[\](){}!$;&|<>"'`\\]/);
      }
    }
  });
});

interface Scene { ctx: BuildFolderContext; folder: string; state?: Partial<BuildFolderState> }

/** Lagen, in denen die Invarianten gelten müssen */
const SCENES: [string, (m: Machine) => Scene][] = [
  ["macOS, Bauordner im Home", m => ({ ctx: context(m), folder: setUp(join(m.home, "tybo-projekte")) })],
  ["macOS, Bauordner außerhalb des Homes, Pakete an", m => ({ ctx: context(m), folder: setUp(join(m.free, "bau")), state: { packages: true } })],
  ["Linux", m => ({
    ctx: context(m, { platform: "linux" }, { present: ["/home", "/root", "/mnt"], programs: ["bwrap", "socat"] }),
    folder: setUp(join(m.home, "tybo-projekte")),
    state: { platform: "linux" },
  })],
  ["Projektordner im Home, alle Werkzeug-Ordner vorhanden", m => {
    const root = join(m.home, "git", "tybo");
    mkdirSync(root, { recursive: true });
    for (const dir of TOOLS) mkdirSync(join(m.home, dir), { recursive: true });
    return { ctx: context(m, { root }), folder: setUp(join(m.home, "tybo-projekte")) };
  }],
  ["geschützte Ordner in und über Werkzeug-Ordnern", m => {
    const root = join(m.home, ".asdf", "plugins", "tybo");
    mkdirSync(root, { recursive: true });
    for (const dir of TOOLS) mkdirSync(join(m.home, dir), { recursive: true });
    return { ctx: context(m, { root, alsoProtected: [join(m.home, ".local", "share")] }), folder: setUp(join(m.home, "tybo-projekte")) };
  }],
  ["zweiter geschützter Ordner, beide Git-Arbeitsbäume", m => {
    const other = join(m.base, "daten", "ablage");
    mkdirSync(other, { recursive: true });
    linkWorktree(m, m.root, "tybo");
    linkWorktree(m, other, "ablage");
    return { ctx: context(m, { alsoProtected: [other] }), folder: setUp(join(m.home, "tybo-projekte")) };
  }],
  ["Home und Projektordner über Symlinks genannt, Bauordner mit zweiter Schreibweise", m => {
    symlinkSync(m.home, join(m.base, "h"));
    symlinkSync(m.root, join(m.base, "r"));
    return {
      ctx: context(m, { home: join(m.base, "h"), root: join(m.base, "r") }),
      folder: setUp(join(m.home, "tybo-projekte")),
      state: { alias: join(m.base, "h", "tybo-projekte") },
    };
  }],
  ["Werkzeug-Ordner als Symlinks auf Projektordner, Home, den Ordner darüber und Schlüssel", m => {
    mkdirSync(join(m.home, ".ssh"));
    symlinkSync(m.root, join(m.home, ".bun"));
    symlinkSync(m.home, join(m.home, ".nvm"));
    symlinkSync(dirname(m.home), join(m.home, ".volta"));
    symlinkSync(join(m.home, ".ssh"), join(m.home, ".deno"));
    return { ctx: context(m), folder: setUp(join(m.home, "tybo-projekte")) };
  }],
];

for (const [name, build] of SCENES) {
  describe(`Sicherheits-Invarianten: ${name}`, () => {
    /** Die Lage samt den geschützten Ordnern mit echtem Pfad */
    function scene() {
      const { ctx, folder, state } = build(machine());
      const roots = [ctx.root, ...(ctx.alsoProtected ?? [])].map(path => realpathSync(path));
      return { folder, home: realpathSync(ctx.home), roots, fs: sandboxOf(stateFor(folder, state), ctx).filesystem };
    }

    test("Projektordner und Home stehen nie in allowWrite und nie in allowRead, auch kein Ordner darüber", () => {
      const { folder, home, roots, fs } = scene();
      expect(fs.allowWrite).toEqual([folder]);
      for (const entry of [...fs.allowWrite, ...fs.allowRead]) {
        for (const guarded of [home, ...roots]) expect(within(guarded, real(entry)), entry).toBe(false);
      }
      // In den geschützten Ordnern ist allein der Ordner mit der Umgebungsdatei lesbar
      expect(fs.allowRead.filter(entry => roots.some(root => within(real(entry), root)))).toEqual([join(roots[0], "data", "bauordner")]);
    });

    test("der Projektordner steht immer in denyWrite und denyRead", () => {
      const { roots, fs } = scene();
      for (const root of roots) {
        expect(fs.denyWrite).toContain(root);
        expect(fs.denyRead).toContain(root);
      }
    });

    test("das Home steht immer in denyRead", () => {
      const { home, fs } = scene();
      expect(fs.denyRead).toContain(home);
    });

    test("die Umgebungsdatei liegt, wo Befehle lesen, aber nicht schreiben dürfen, und nie im Bauordner", () => {
      const { ctx, folder, state } = build(machine());
      const before = [...snapshot(folder)];
      const call = callOf(stateFor(folder, state), ctx);
      const file = call.shellEnvFile ?? "";
      const fs = (JSON.parse(call.settings) as Settings).sandbox?.filesystem;
      expect(readFileSync(file, "utf8")).toBe(buildFolderEnvFileContent(folder));
      expect(file).toBe(join(realpathSync(ctx.root), "data", "bauordner", "umgebung.sh"));
      expect(fs?.allowRead).toContain(dirname(file));
      expect(fs?.allowWrite.some(entry => within(file, entry) || within(entry, file))).toBe(false);
      expect(fs?.denyWrite.some(entry => within(file, entry))).toBe(true);
      expect(within(file, folder)).toBe(false);
      expect([...snapshot(folder)]).toEqual(before);
    });
  });
}

describe("buildFolderCall", () => {
  test("files und own: nur die Regeln, keine Umgebungsdatei, nichts wird geschrieben", () => {
    const m = machine();
    const folder = setUp(join(m.home, "tybo-projekte"));
    const before = [...snapshot(m.base)];
    const logs: string[] = [];
    for (const commands of ["files", "own"] as const) {
      const call = callOf(stateFor(folder, { commands, packages: true }), context(m), logs);
      expect(Object.keys(call)).toEqual(["settings"]);
      expect(JSON.parse(call.settings)).toEqual({ permissions: { allow: fileRules(folder) } });
    }
    expect([...snapshot(m.base)]).toEqual(before);
    expect(logs).toEqual([]);
  });

  test("Sandbox: schreibt die Umgebungsdatei in den Datenordner des Projekts und nennt genau diesen Pfad", () => {
    const m = machine();
    const folder = setUp(join(m.home, "tybo-projekte"));
    const state = stateFor(folder, { packages: true });
    const before = snapshot(m.base);
    const logs: string[] = [];
    const call = callOf(state, context(m), logs);
    const file = join(m.root, "data", "bauordner", "umgebung.sh");
    expect(sorted(Object.keys(call))).toEqual(["settings", "shellEnvFile"]);
    expect(call.shellEnvFile).toBe(file);
    expect(readFileSync(file, "utf8")).toBe(buildFolderEnvFileContent(folder));
    expect(readFileSync(file, "utf8")).toContain(`export HOME='${join(folder, ".tybo", "home")}'`);
    const settings: Settings = JSON.parse(call.settings);
    expect(settings).toEqual(settingsOf(state, context(m)));
    expect(settings.sandbox?.enabled).toBe(true);
    expect(settings.sandbox?.filesystem.allowWrite).toEqual([folder]);
    // Sonst ist nichts entstanden, auch keine Entwurfsdatei
    const data = relative(m.base, join(m.root, "data"));
    expect([...snapshot(m.base).keys()].filter(key => !before.has(key))).toEqual([data, join(data, "bauordner"), join(data, "bauordner", "umgebung.sh")]);
    expect(logs).toEqual([]);
  });

  test("Sandbox: im Bauordner entsteht nichts und ändert sich nichts", () => {
    const m = machine();
    const folder = setUp(join(m.home, "tybo-projekte"));
    mkdirSync(join(folder, "webseite"));
    writeFileSync(join(folder, "webseite", "index.html"), "<h1>Hallo</h1>");
    writeFileSync(join(folder, ".tybo", "notiz"), "bleibt");
    const before = [...snapshot(folder)];
    callOf(stateFor(folder), context(m));
    callOf(stateFor(folder, { packages: true, alias: join(m.free, "andere-schreibweise") }), context(m));
    expect([...snapshot(folder)]).toEqual(before);
    // Das HOME der Befehle legt erst die Umgebungsdatei an, in der Sandbox
    expect(existsSync(join(folder, ".tybo", "home"))).toBe(false);
  });

  test("Sandbox: Symlinks im Bauordner führen den Aufruf nicht nach außen", () => {
    const m = machine();
    const folder = setUp(join(m.home, "tybo-projekte"));
    const file = join(m.free, "aussen.txt");
    const dir = join(m.free, "aussen");
    writeFileSync(file, "unverändert");
    mkdirSync(dir);
    // Ein Befehl darf im Bauordner schreiben und könnte beides dort hingelegt haben
    symlinkSync(file, join(folder, ".tybo", "umgebung.sh"));
    symlinkSync(dir, join(folder, ".tybo", "home"));
    const outside = [...snapshot(m.free)];
    const inside = [...snapshot(folder)];
    const call = callOf(stateFor(folder), context(m));
    expect(readFileSync(file, "utf8")).toBe("unverändert");
    expect(readdirSync(dir)).toEqual([]);
    expect([...snapshot(m.free)]).toEqual(outside);
    expect([...snapshot(folder)]).toEqual(inside);
    expect(call.shellEnvFile).toBe(join(m.root, "data", "bauordner", "umgebung.sh"));

    // Auch wenn .tybo selbst nach außen zeigt, entsteht dort nichts
    const n = machine();
    const target = join(n.free, "ziel");
    mkdirSync(target);
    mkdirSync(join(n.home, "tybo-projekte"));
    symlinkSync(target, join(n.home, "tybo-projekte", ".tybo"));
    callOf(stateFor(join(n.home, "tybo-projekte")), context(n));
    expect(readdirSync(target)).toEqual([]);
  });

  test("zweiter Aufruf mit gleichem Inhalt schreibt nicht neu; abweichender Inhalt wird ersetzt", () => {
    const m = machine();
    const folder = setUp(join(m.home, "tybo-projekte"));
    const file = join(m.root, "data", "bauordner", "umgebung.sh");
    callOf(stateFor(folder), context(m));
    const old = new Date("2020-01-01T00:00:00Z");
    utimesSync(file, old, old);
    const inode = statSync(file).ino;
    callOf(stateFor(folder, { packages: true }), context(m));
    expect(statSync(file).mtimeMs).toBe(old.getTime());
    expect(statSync(file).ino).toBe(inode);

    writeFileSync(file, "export HOME='/Users/demo'\n");
    callOf(stateFor(folder), context(m));
    expect(readFileSync(file, "utf8")).toBe(buildFolderEnvFileContent(folder));
    // Anderer Bauordner, anderes HOME
    const second = setUp(join(m.free, "bau"));
    callOf(stateFor(second), context(m));
    expect(readFileSync(file, "utf8")).toBe(buildFolderEnvFileContent(second));
    expect(readdirSync(join(m.root, "data", "bauordner"))).toEqual(["umgebung.sh"]);
  });

  test("abweichender Inhalt: Die Datei wird ersetzt, nicht überschrieben, und kein Entwurf bleibt liegen", () => {
    const m = machine();
    const folder = setUp(join(m.home, "tybo-projekte"));
    const dir = join(m.root, "data", "bauordner");
    const file = join(dir, "umgebung.sh");
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, "export HOME='/Users/demo'\n");
    // Zweiter Name für dieselbe Datei: Wer sie gerade liest, behält die alte Fassung ganz
    const old = join(m.free, "alte-fassung");
    linkSync(file, old);
    const logs: string[] = [];
    const call = callOf(stateFor(folder), context(m), logs);
    expect(call.shellEnvFile).toBe(file);
    expect(readFileSync(file, "utf8")).toBe(buildFolderEnvFileContent(folder));
    expect(readFileSync(old, "utf8")).toBe("export HOME='/Users/demo'\n");
    expect(statSync(file).ino).not.toBe(statSync(old).ino);
    expect(readdirSync(dir)).toEqual(["umgebung.sh"]);
    expect(logs).toEqual([]);
    // Ein Entwurf, der von einem abgebrochenen Lauf liegen blieb, stört nicht
    writeFileSync(file, "veraltet\n");
    writeFileSync(`${file}.${process.pid}.neu`, "halb geschrieben");
    callOf(stateFor(folder), context(m), logs);
    expect(readFileSync(file, "utf8")).toBe(buildFolderEnvFileContent(folder));
    expect(readdirSync(dir)).toEqual(["umgebung.sh"]);
    expect(logs).toEqual([]);
  });

  test("Projektordner über einen Symlink genannt: Umgebungsdatei und Leserecht liegen im echten Projektordner", () => {
    const m = machine();
    const folder = setUp(join(m.home, "tybo-projekte"));
    symlinkSync(m.root, join(m.base, "r"));
    const call = callOf(stateFor(folder), context(m, { root: join(m.base, "r") }));
    const file = join(m.root, "data", "bauordner", "umgebung.sh");
    expect(call.shellEnvFile).toBe(file);
    expect(readFileSync(file, "utf8")).toBe(buildFolderEnvFileContent(folder));
    const settings: Settings = JSON.parse(call.settings);
    expect(settings.sandbox?.filesystem.allowRead).toEqual([folder, dirname(file)]);
    expect(settings.sandbox?.filesystem.denyWrite).toEqual([m.root]);
    expect(settings.sandbox?.filesystem.denyRead).toContain(m.root);
  });

  test("Schreiben scheitert: eine Log-Zeile, nur die Datei-Regeln, keine Umgebungsdatei", () => {
    const m = machine();
    const folder = setUp(join(m.home, "tybo-projekte"));
    // Wo der Datenordner läge, liegt eine Datei
    writeFileSync(join(m.root, "data"), "kein Ordner");
    const before = [...snapshot(m.base)];
    const logs: string[] = [];
    const call = callOf(stateFor(folder, { packages: true }), context(m), logs);
    expect(logs).toEqual([envFileLog("ENOTDIR")]);
    expect(Object.keys(call)).toEqual(["settings"]);
    expect(JSON.parse(call.settings)).toEqual({ permissions: { allow: fileRules(folder) } });
    expect([...snapshot(m.base)]).toEqual(before);
    // Die Log-Zeile nennt keinen Pfad des Rechners
    expect(logs[0]).not.toContain(m.base);
    // Dasselbe, wenn das Lesen „fehlt“ meldet und erst das Anlegen des Ordners scheitert
    const second: string[] = [];
    const retry = callOf(stateFor(folder, { alias: join(m.free, "andere-schreibweise") }), context(m, { readText: () => null }), second);
    expect(second).toHaveLength(1);
    expect(second[0]).toMatch(/^\[Bauordner\] Umgebung für Befehle nicht angelegt \(E[A-Z]+\); dieser Aufruf läuft ohne Befehle im Bauordner$/);
    expect(Object.keys(retry)).toEqual(["settings"]);
    expect(JSON.parse(retry.settings)).toEqual({ permissions: { allow: [...fileRules(folder), ...fileRules(join(m.free, "andere-schreibweise"))] } });
    expect([...snapshot(m.base)]).toEqual(before);
  });

  test("Umbenennen scheitert: der Entwurf bleibt nicht liegen", () => {
    const m = machine();
    const folder = setUp(join(m.home, "tybo-projekte"));
    // Wo die Umgebungsdatei läge, liegt ein nicht leerer Ordner: schreiben daneben geht, umbenennen nicht
    mkdirSync(join(m.root, "data", "bauordner", "umgebung.sh", "belegt"), { recursive: true });
    const logs: string[] = [];
    const call = callOf(stateFor(folder), context(m, { readText: () => null }), logs);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatch(/^\[Bauordner\] Umgebung für Befehle nicht angelegt \(E[A-Z]+\); dieser Aufruf läuft ohne Befehle im Bauordner$/);
    expect(Object.keys(call)).toEqual(["settings"]);
    expect(readdirSync(join(m.root, "data", "bauordner"))).toEqual(["umgebung.sh"]);
  });

  test.skipIf(isRoot)("Datenordner ohne Schreibrecht: Log-Zeile, nur die Datei-Regeln, die alte Datei bleibt und wird nicht benutzt", () => {
    const m = machine();
    const folder = setUp(join(m.home, "tybo-projekte"));
    const dir = join(m.root, "data", "bauordner");
    mkdirSync(dir, { recursive: true });
    // Eine ältere Fassung für einen anderen Bauordner liegt schon da: Ihr HOME gälte für diesen Aufruf nicht
    const stale = buildFolderEnvFileContent(join(m.free, "frueher"));
    writeFileSync(join(dir, "umgebung.sh"), stale);
    chmodSync(dir, 0o555);
    try {
      const before = [...snapshot(m.base)];
      const logs: string[] = [];
      const call = callOf(stateFor(folder, { packages: true }), context(m), logs);
      expect(logs).toEqual([envFileLog("EACCES")]);
      expect(Object.keys(call)).toEqual(["settings"]);
      expect(JSON.parse(call.settings)).toEqual({ permissions: { allow: fileRules(folder) } });
      expect([...snapshot(m.base)]).toEqual(before);
      expect(readFileSync(join(dir, "umgebung.sh"), "utf8")).toBe(stale);
    } finally {
      chmodSync(dir, 0o755);
    }
  });

  test("Fehler ohne Fehlercode: dieselbe Log-Zeile mit „Fehler“, nichts wird angelegt", () => {
    const m = machine();
    const folder = setUp(join(m.home, "tybo-projekte"));
    const before = [...snapshot(m.base)];
    const logs: string[] = [];
    const call = callOf(stateFor(folder), context(m, { readText: () => { throw new Error("kaputt"); } }), logs);
    expect(logs).toEqual([envFileLog("Fehler")]);
    expect(Object.keys(call)).toEqual(["settings"]);
    expect(JSON.parse(call.settings)).toEqual({ permissions: { allow: fileRules(folder) } });
    expect([...snapshot(m.base)]).toEqual(before);
  });

  test("Sonderzeichen im Pfad von Home oder Projektordner: von der .env bis zum Aufruf nur die Datei-Regeln, nichts wird geschrieben", () => {
    const places: [string, (m: Machine) => Partial<BuildFolderContext>][] = [
      ["Home", m => ({ home: join(m.base, "heim", "o'neil") })],
      ["Projektordner", m => ({ root: join(m.base, "code", "tybo (kopie)") })],
    ];
    for (const [name, place] of places) {
      const m = machine();
      const overrides = place(m);
      for (const dir of [overrides.home, overrides.root]) if (dir) mkdirSync(dir, { recursive: true });
      const folder = setUp(join(m.free, "bau"));
      const ctx = context(m, overrides);
      // Ohne Angabe und ausdrücklich verlangt
      for (const commands of [undefined, "sandbox"]) {
        const state = resolveBuildFolder({ TYBO_BAUORDNER: "true", TYBO_BAUORDNER_PFAD: folder, TYBO_BAUORDNER_PAKETE: "true", TYBO_BAUORDNER_BEFEHLE: commands }, ctx);
        expect(state, name).toMatchObject({ active: true, path: folder, commands: "files", commandsOff: false, commandsReason: SANDBOX_PATH_NOTE });
        const before = [...snapshot(m.base)];
        const logs: string[] = [];
        const call = callOf(state, ctx, logs);
        expect(Object.keys(call), name).toEqual(["settings"]);
        expect(JSON.parse(call.settings), name).toEqual({ permissions: { allow: fileRules(folder) } });
        expect([...snapshot(m.base)]).toEqual(before);
        expect(logs).toEqual([]);
        // Im Status steht es als Einschränkung, mit dem Grund
        expect(describeBuildFolder(state, { sandboxAvailable: false })[1]).toEqual({
          label: "Bauordner: Befehle", level: "warn", text: `Für Befehle gibt tybo im Bauordner nichts frei, nur für Dateien. ${SANDBOX_PATH_NOTE}`,
        });
        expect(buildFolderPromptSection(state)).toContain("Befehle (Bash) stehen im Bauordner nicht zur Verfügung");
      }
    }
  });
});

describe("buildFolderPromptSection", () => {
  const section = (overrides: Partial<BuildFolderState> = {}) => buildFolderPromptSection(stateFor(DEMO, overrides));

  test("leer, solange der Bauordner nicht gilt", () => {
    expect(section({ enabled: false, active: false, path: null })).toBe("");
    expect(section({ active: false, path: null, problem: "Der Pfad fehlt." })).toBe("");
    expect(section({ active: false })).toBe("");
  });

  test("Überschrift, Pfad und der Tag für Dateien in jeder Betriebsart", () => {
    for (const commands of ["sandbox", "own", "files"] as const) {
      const text = section({ commands });
      expect(text.split("\n")[0]).toBe("## BAUORDNER");
      expect(text).toContain(DEMO);
      expect(text).toContain("[DATEI: <absoluter Pfad>]");
    }
  });

  test("Sandbox: Befehle in der Sandbox; Netz nur zu den Paketquellen oder gar nicht", () => {
    const offline = section({ commands: "sandbox", packages: false });
    const online = section({ commands: "sandbox", packages: true });
    for (const text of [offline, online]) {
      expect(text).toMatch(/Befehle \(Bash\) laufen ohne Rückfrage in einer Sandbox/);
      expect(text).toContain("Schreiben geht nur im Bauordner");
    }
    expect(offline).toContain("Befehle haben kein Netz");
    expect(online).toMatch(/nur zu den Paketquellen npm und PyPI/);
    expect(online).not.toContain("kein Netz");
    for (const domain of PACKAGE_REGISTRIES) {
      expect(online).toContain(domain);
      expect(offline).not.toContain(domain);
    }
  });

  test("eigene Freigaben: Befehle ohne Sandbox, kein Versprechen zum Netz", () => {
    for (const packages of [false, true]) {
      const text = section({ commands: "own", packages });
      expect(text).toMatch(/Befehle \(Bash\) laufen nach den Claude-Freigaben dieses Rechners, ohne Sandbox/);
      for (const phrase of ["in einer Sandbox", "Paketquellen", "kein Netz"]) expect(text).not.toContain(phrase);
    }
  });

  test("nur Dateien: Befehle stehen nicht zur Verfügung", () => {
    for (const [packages, commandsOff] of [[false, false], [true, false], [false, true]] as const) {
      const text = section({ commands: "files", packages, commandsOff });
      expect(text).toMatch(/Befehle \(Bash\) stehen im Bauordner nicht zur Verfügung/);
      for (const phrase of ["Sandbox", "Paketquellen", "kein Netz"]) expect(text).not.toContain(phrase);
    }
  });
});

describe("describeBuildFolder", () => {
  const labels = (state: BuildFolderState) => describeBuildFolder(state, { sandboxAvailable: true }).map(line => line.label);
  /** Die erste Zeile für den Bauordner DEMO, in jeder Betriebsart dieselbe */
  const FIRST_LINE = `${DEMO}. Claude Code darf dort in Antworten im Gespräch Dateien lesen, anlegen und ändern, ohne Rückfrage. Ausgenommen: Agenten mit eigener Werkzeugliste, befragte Agenten, /board und Hintergrund-Jobs.`;

  test("aus: eine Zeile mit dem Weg zum Einschalten", () => {
    const lines = describeBuildFolder(stateFor(DEMO, { enabled: false, active: false, path: null }), { sandboxAvailable: true });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ label: "Bauordner", level: "off" });
    expect(lines[0].text).toContain("tybo setup bauordner");
  });

  test("eingeschaltet und ungültig: eine Warnung mit dem Grund", () => {
    const problem = "Der Pfad muss absolut sein oder mit ~/ beginnen.";
    const lines = describeBuildFolder(stateFor(DEMO, { active: false, path: null, problem }), { sandboxAvailable: true });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ label: "Bauordner", level: "warn" });
    expect(lines[0].text).toContain(problem);
  });

  test("Sandbox: drei Zeilen ok, Ordner mit Pfad, Befehle, Netz mit Paketen an oder aus", () => {
    for (const packages of [false, true]) {
      const lines = describeBuildFolder(stateFor(DEMO, { commands: "sandbox", packages }), { sandboxAvailable: true });
      expect(lines.map(line => line.label)).toEqual(["Bauordner", "Bauordner: Befehle", "Bauordner: Netz"]);
      expect(lines.map(line => line.level)).toEqual(["ok", "ok", "ok"]);
      expect(lines[0].text).toContain(DEMO);
      expect(lines[1].text).toContain("Sandbox");
      expect(lines[2].text).toContain(packages ? "Pakete nachladen: an" : "Pakete nachladen: aus");
      expect(lines[2].text).toMatch(packages ? /npm und PyPI/ : /kein Netz/);
    }
  });

  test("erste Zeile im Wortlaut: der Pfad, was Claude Code dort darf, und wo der Bauordner nicht gilt", () => {
    for (const commands of ["sandbox", "own", "files"] as const) {
      for (const packages of [false, true]) {
        const lines = describeBuildFolder(stateFor(DEMO, { commands, packages }), { sandboxAvailable: true });
        expect(lines[0]).toEqual({ label: "Bauordner", level: "ok", text: FIRST_LINE });
      }
    }
    // Genannt ist der echte Pfad, nicht die zweite Schreibweise
    const aliased = describeBuildFolder(stateFor(DEMO, { alias: "/Users/demo/projekte" }), { sandboxAvailable: true });
    expect(aliased[0].text).toBe(FIRST_LINE);
  });

  test("eigene Freigaben: Befehle danach, ohne Sandbox, mit dem Befund und dem Hinweis, ob es die Sandbox hier gäbe", () => {
    const reason = "Gefunden: eigene Freigaben für Befehle (Projekt (lokal)).";
    const state = stateFor(DEMO, { commands: "own", commandsReason: reason });
    for (const [sandboxAvailable, available] of [[true, "verfügbar"], [false, "nicht verfügbar"]] as const) {
      for (const packages of [false, true]) {
        const lines = describeBuildFolder({ ...state, packages }, { sandboxAvailable });
        expect(lines.map(line => line.label)).toEqual(["Bauordner", "Bauordner: Befehle", "Bauordner: Netz"]);
        expect(lines.map(line => line.level)).toEqual(["ok", "ok", "ok"]);
        expect(lines[0].text).toBe(FIRST_LINE);
        expect(lines[1].text).toBe(
          `Nach den eigenen Claude-Freigaben, ohne Sandbox. ${reason} Die Sandbox gälte für alle Befehle und nähme diese Freigaben weg; tybo lässt sie deshalb aus (sie wäre hier ${available}).`,
        );
        // Kein Versprechen zum Netz: Der Schalter für Pakete wirkt ohne Sandbox nicht
        expect(lines[2].text).toContain("eigenen Claude-Freigaben");
        expect(lines[2].text).not.toMatch(/Pakete nachladen: (an|aus)/);
      }
    }
  });

  test("eigene Freigaben, von den Einstellungsdateien bis zur Zeile: Der Befund aus resolveBuildFolder steht im Satz", () => {
    const m = machine();
    const folder = setUp(join(m.home, "tybo-projekte"));
    mkdirSync(join(m.root, ".claude"));
    writeFileSync(join(m.root, ".claude", "settings.local.json"), JSON.stringify({ permissions: { allow: ["Bash(git status)"] } }));
    // [Kontext, ob es die Sandbox dort gäbe]
    const machines: [BuildFolderContext, string][] = [[context(m), "verfügbar"], [context(m, {}, { present: [] }), "nicht verfügbar"]];
    for (const [ctx, available] of machines) {
      const state = resolveBuildFolder({ TYBO_BAUORDNER: "true" }, ctx);
      expect(state).toMatchObject({ active: true, path: folder, commands: "own", commandsReason: "Gefunden: eigene Freigaben für Befehle (Projekt (lokal))." });
      const lines = describeBuildFolder(state, { sandboxAvailable: sandboxSupport(ctx, "auto").available });
      expect(lines.map(line => line.label)).toEqual(["Bauordner", "Bauordner: Befehle", "Bauordner: Netz"]);
      expect(lines[1].text).toBe(
        `Nach den eigenen Claude-Freigaben, ohne Sandbox. Gefunden: eigene Freigaben für Befehle (Projekt (lokal)). Die Sandbox gälte für alle Befehle und nähme diese Freigaben weg; tybo lässt sie deshalb aus (sie wäre hier ${available}).`,
      );
      // Der Aufruf bekommt nur die Regeln für Dateien, und der Prompt verspricht keine Sandbox
      expect(JSON.parse(callOf(state, ctx).settings)).toEqual({ permissions: { allow: fileRules(folder) } });
      expect(buildFolderPromptSection(state)).toContain("Befehle (Bash) laufen nach den Claude-Freigaben dieses Rechners, ohne Sandbox.");
    }
  });

  test("nur Dateien: Warnung mit dem Grund; ausdrücklich ausgeschaltet ist in Ordnung", () => {
    const missing = stateFor(DEMO, { commands: "files", commandsReason: "Die Sandbox von macOS (sandbox-exec) fehlt auf diesem Rechner." });
    const off = stateFor(DEMO, { commands: "files", commandsOff: true, commandsReason: "Befehle sind ausgeschaltet (TYBO_BAUORDNER_BEFEHLE)." });
    for (const [state, level] of [[missing, "warn"], [off, "ok"]] as const) {
      const lines = describeBuildFolder(state, { sandboxAvailable: false });
      expect(lines.map(line => line.label)).toEqual(["Bauordner", "Bauordner: Befehle"]);
      expect(lines[0]).toMatchObject({ level: "ok" });
      expect(lines[0].text).toContain(DEMO);
      expect(lines[1].level).toBe(level);
      expect(lines[1].text).toContain("Für Befehle gibt tybo im Bauordner nichts frei, nur für Dateien.");
      expect(lines[1].text).toContain(state.commandsReason);
    }
  });

  test("engineNote: zusätzliche Warnung „Bauordner: Motor“ am Ende", () => {
    const note = buildFolderEngineText("Codex");
    expect(note).toContain("Codex");
    expect(note).toContain("nur mit Claude Code");
    for (const commands of ["sandbox", "own", "files"] as const) {
      const state = stateFor(DEMO, { commands });
      const lines = describeBuildFolder(state, { sandboxAvailable: true, engineNote: note });
      expect(lines.at(-1)).toEqual({ label: "Bauordner: Motor", level: "warn", text: note });
      expect(lines.map(line => line.label)).toEqual([...labels(state), "Bauordner: Motor"]);
      // Ohne Hinweis keine Zeile zum Motor
      expect(labels(state)).not.toContain("Bauordner: Motor");
      expect(describeBuildFolder(state, { sandboxAvailable: true, engineNote: null }).map(line => line.label)).toEqual(labels(state));
    }
  });
});
