/**
 * Issue #1061, Bauordner (src/lib/bauordner.ts): Pfadprüfung, eigene Freigaben
 * für Befehle, Verfügbarkeit der Sandbox und der Stand aus der .env. Maßstab
 * ist die beabsichtigte Wirkung: Der Bauordner liegt nie im Home selbst, nie
 * im oder über dem Projektordner und nie bei Einstellungen und Schlüsseln, und
 * eine von Hand gesetzte Variable allein gibt nichts frei.
 *
 * Jeder Test baut sich einen Rechner aus Temp-Ordnern: Home und Projektordner
 * nebeneinander, dazu ein freier Platz. Was außerhalb davon liegt
 * (sandbox-exec, verwaltete Einstellungen, bwrap), beantwortet der Test
 * selbst; der echte Rechner wird dort nicht gefragt. Ob ein Symlink ein Ziel
 * hat, liest das Modul am Dateisystem selbst und nicht über den Kontext:
 * Auch diese Symlinks liegen deshalb alle in den Temp-Ordnern. Einstellungen
 * für `claude --settings`, Aufruf und Texte: tests/bauordner-settings.test.ts.
 */

import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, sep } from "node:path";
import {
  BUILD_FOLDER_ENV_NAMES, DEFAULT_BUILD_FOLDER, buildFolderApplies, buildFolderFreshProblem, checkBuildFolderPath, commandSetting,
  currentBuildFolder, defaultBuildFolderContext, expandHome, isShellRule, ownCommandRights, resolveBuildFolder, sandboxSupport,
  type BuildFolderContext,
} from "../src/lib/bauordner";

/** Home und Projektordner nebeneinander, dazu ein freier Platz außerhalb von beiden */
interface Machine { base: string; home: string; root: string; free: string }

/** Was außerhalb der Temp-Ordner als vorhanden gilt: Pfade (ohne Angabe nur die Sandbox von macOS), Dateien mit Inhalt, Programme im PATH */
interface Outside { present?: readonly string[]; files?: Readonly<Record<string, string>>; programs?: readonly string[] }

const SANDBOX_EXEC = "/usr/bin/sandbox-exec";
/** Verwaltete Einstellungen von Claude Code je Plattform */
const MANAGED = { darwin: "/Library/Application Support/ClaudeCode/managed-settings.json", linux: "/etc/claude-code/managed-settings.json" } as const;
const ON = { TYBO_BAUORDNER: "true" };
/** Jeder dieser Werte in TYBO_BAUORDNER_BEFEHLE schaltet Befehle aus */
const OFF_WORDS = ["aus", "false", "nein", "no", "off", "0"];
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
      if (!inside(path)) return outside.files?.[path] ?? null;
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

function writeSettings(file: string, settings: unknown): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(settings));
}

/** Legt den Ordner an und gibt seinen Pfad zurück */
function folderAt(path: string): string {
  mkdirSync(path, { recursive: true });
  return path;
}

/**
 * Macht aus folder einen verlinkten Git-Arbeitsbaum, wie `git worktree add` ihn anlegt, und liefert den Hauptklon.
 * pointer: abweichender Verweis in der Datei .git (relativ oder über einen Symlink).
 */
function linkWorktree(m: Machine, folder: string, pointer?: string): string {
  const main = join(m.base, "code", "haupt");
  const own = join(main, ".git", "worktrees", "tybo");
  mkdirSync(own, { recursive: true });
  writeFileSync(join(own, "commondir"), "../..\n");
  writeFileSync(join(folder, ".git"), `gitdir: ${pointer ?? own}\n`);
  return main;
}

/** Unterscheidet das Dateisystem der Temp-Ordner Groß- und Kleinschreibung nicht (Standard unter macOS)? */
const caseInsensitive = (() => {
  const probe = mkdtempSync(join(tmpdir(), "bauordner-Probe-"));
  try {
    return existsSync(join(dirname(probe), basename(probe).toUpperCase())) && existsSync(join(dirname(probe), basename(probe).toLowerCase()));
  } finally {
    rmSync(probe, { recursive: true, force: true });
  }
})();

/**
 * Woran der Grund einer Ablehnung zu erkennen ist. Sonderzeichen gibt es zweimal: in dem Pfad, wie er eingegeben
 * wurde (chars; auch ausgeschrieben, mit dem Home statt ~), und erst im Ziel eines Symlinks (targetChars).
 */
const REASON = {
  missing: /fehlt/, relative: /absolut/, chars: /^Der Pfad enthält Zeichen mit Sonderbedeutung/, top: /zu weit oben/,
  home: /Home-Ordner/, project: /nicht darin und nicht darüber/, hidden: /versteckten Ordner oder in Library/,
  dangling: /Symlink ohne Ziel/, targetChars: /^Der Ordner, auf den der Pfad zeigt, enthält Zeichen mit Sonderbedeutung/,
};

/** Wortlaut der Ablehnungen und Hinweise, die der Nutzer im Prüfbericht und im Status liest */
const TEXT = {
  missing: "Der Pfad fehlt.",
  dangling: "Der Pfad führt über einen Symlink ohne Ziel. Bitte einen gewöhnlichen Ordner wählen.",
  targetChars: "Der Ordner, auf den der Pfad zeigt, enthält Zeichen mit Sonderbedeutung. Bitte einen Ordner mit einfachem Namen wählen.",
  commandsOff: "Befehle sind ausgeschaltet (TYBO_BAUORDNER_BEFEHLE).",
  sandboxPath: "Der Pfad deines Home-Ordners oder des Ordners von tybo enthält Zeichen mit Sonderbedeutung; die Sandbox ließe sich damit nicht sicher zuschneiden.",
};

/** Grund der Ablehnung; scheitert, wenn der Pfad angenommen wurde */
function problemOf(raw: string, ctx: BuildFolderContext): string {
  const result = checkBuildFolderPath(raw, ctx);
  if (result.ok) throw new Error(`angenommen statt abgelehnt: ${JSON.stringify(raw)}`);
  return result.problem;
}

/** Kein Text an den Nutzer nennt die Eingabe oder einen Ordner des Rechners */
function expectNoPath(text: string, m: Machine, ...more: string[]): void {
  for (const path of [m.base, ...more]) {
    const needle = path.trim();
    if (needle.length > 1) expect(text).not.toContain(needle);
  }
}

/** Abgelehnt mit dem erwarteten Grund, und der Text nennt keinen Pfad */
function expectRejected(m: Machine, ctx: BuildFolderContext, raw: string, reason: RegExp): void {
  const problem = problemOf(raw, ctx);
  expect(problem).toMatch(reason);
  expectNoPath(problem, m, raw);
}

describe("Namen und Zugriff auf den Rechner", () => {
  test("Variablen der .env und der vorgeschlagene Ordner", () => {
    expect([...BUILD_FOLDER_ENV_NAMES].sort()).toEqual(["TYBO_BAUORDNER", "TYBO_BAUORDNER_BEFEHLE", "TYBO_BAUORDNER_PAKETE", "TYBO_BAUORDNER_PFAD"]);
    expect(DEFAULT_BUILD_FOLDER).toBe("~/tybo-projekte");
  });

  test("expandHome: ~ und ~/… werden zum Home, alles andere bleibt", () => {
    expect(expandHome("~", "/Users/demo")).toBe("/Users/demo");
    expect(expandHome("~/tybo-projekte", "/Users/demo")).toBe("/Users/demo/tybo-projekte");
    expect(expandHome("~/a/b", "/home/demo")).toBe("/home/demo/a/b");
    expect(expandHome("/opt/bau", "/Users/demo")).toBe("/opt/bau");
    expect(expandHome("bau", "/Users/demo")).toBe("bau");
    // ~name wäre das Home eines anderen Nutzers; eine Tilde mitten im Pfad ist ein gewöhnlicher Name
    expect(expandHome("~gast/bau", "/Users/demo")).toBe("~gast/bau");
    expect(expandHome("/opt/~/bau", "/Users/demo")).toBe("/opt/~/bau");
  });

  test("defaultBuildFolderContext: fehlende Datei ist null, andere Lesefehler werfen, Überschreibungen gelten", () => {
    const m = machine();
    const ctx = defaultBuildFolderContext({ home: m.home, root: m.root, platform: "linux", which: () => null });
    expect([ctx.home, ctx.root, ctx.platform]).toEqual([m.home, m.root, "linux"]);
    writeFileSync(join(m.root, "da.txt"), "Inhalt");
    expect(ctx.readText(join(m.root, "da.txt"))).toBe("Inhalt");
    expect(ctx.readText(join(m.root, "fehlt.txt"))).toBeNull();
    expect(() => ctx.readText(m.root)).toThrow();
    expect([ctx.exists(m.home), ctx.exists(join(m.home, "fehlt"))]).toEqual([true, false]);
    symlinkSync(m.free, join(m.home, "link"));
    expect(ctx.realpath(join(m.home, "link"))).toBe(m.free);
    expect(() => ctx.realpath(join(m.home, "fehlt"))).toThrow();
  });
});

describe("checkBuildFolderPath: in Ordnung", () => {
  test("~/tybo-projekte, auch wenn es den Ordner noch nicht gibt", () => {
    const m = machine();
    const folder = join(m.home, "tybo-projekte");
    expect(checkBuildFolderPath("~/tybo-projekte", context(m))).toEqual({ ok: true, path: folder, realPath: folder });
    mkdirSync(folder);
    expect(checkBuildFolderPath("  ~/tybo-projekte/  ", context(m))).toEqual({ ok: true, path: folder, realPath: folder });
  });

  test("absoluter Pfad außerhalb von Home und Projektordner", () => {
    const m = machine();
    const folder = join(m.free, "bau");
    for (const platform of ["darwin", "linux"] as const) {
      expect(checkBuildFolderPath(folder, context(m, { platform }))).toEqual({ ok: true, path: folder, realPath: folder });
    }
    // Ein Nachbar, dessen Name mit dem des Projektordners oder des Homes beginnt, liegt nicht darin
    expect(checkBuildFolderPath(`${m.root}-projekte`, context(m)).ok).toBe(true);
    expect(checkBuildFolderPath(`${m.home}-projekte`, context(m)).ok).toBe(true);
    // Leerzeichen, Umlaute, Punkt, Binde- und Unterstrich sind gewöhnliche Zeichen
    for (const name of ["bau ordner", "bäu-ördner_2.0"]) {
      expect(checkBuildFolderPath(join(m.free, name), context(m))).toEqual({ ok: true, path: join(m.free, name), realPath: join(m.free, name) });
    }
  });

  test("Symlink: path bleibt die Schreibweise, realPath ist das Ziel", () => {
    const m = machine();
    const target = join(m.free, "platte", "bau");
    mkdirSync(target, { recursive: true });
    symlinkSync(target, join(m.home, "projekte"));
    expect(checkBuildFolderPath("~/projekte", context(m))).toEqual({ ok: true, path: join(m.home, "projekte"), realPath: target });
    // Symlink mitten im Pfad, der Rest fehlt noch
    symlinkSync(join(m.free, "platte"), join(m.home, "extern"));
    expect(checkBuildFolderPath("~/extern/neu", context(m))).toEqual({ ok: true, path: join(m.home, "extern", "neu"), realPath: join(m.free, "platte", "neu") });
  });
});

describe("checkBuildFolderPath: abgelehnt", () => {
  test("leer", () => {
    const m = machine();
    for (const raw of ["", "   ", "\t\n"]) {
      expectRejected(m, context(m), raw, REASON.missing);
      expect(problemOf(raw, context(m))).toBe(TEXT.missing);
    }
  });

  test("relativ", () => {
    const m = machine();
    for (const raw of ["bau-relativ", "./bau-relativ", "../bau-relativ", "~gast/bau-relativ"]) expectRejected(m, context(m), raw, REASON.relative);
  });

  test("Zeichen mit Sonderbedeutung in Rechte-Regeln und Shell", () => {
    const m = machine();
    const chars = ["*", "?", "[", "]", "(", ")", "{", "}", "!", "$", ";", "&", "|", "<", ">", '"', "'", "`", "\n", "\r", "\t", "\u0000", "\u001f"];
    for (const platform of ["darwin", "linux", "win32"] as const) {
      for (const char of chars) {
        expectRejected(m, context(m, { platform }), join(m.free, `bau${char}ordner`), REASON.chars);
        expectRejected(m, context(m, { platform }), `~/bau${char}ordner`, REASON.chars);
      }
    }
  });

  test("Rückstrich: Sonderzeichen überall außer unter Windows, in der Eingabe, im Home und im Ziel eines Symlinks", () => {
    const m = machine();
    const raw = join(m.free, "bau\\ordner");
    for (const platform of ["darwin", "linux"] as const) expectRejected(m, context(m, { platform }), raw, REASON.chars);
    const windows = checkBuildFolderPath(raw, context(m, { platform: "win32" }));
    expect(windows.ok ? "" : windows.problem).not.toMatch(REASON.chars);
    // ~ steht für ein Home mit Rückstrich im Namen, und ein Symlink mit einfachem Namen zeigt auf einen Ordner mit Rückstrich
    const home = folderAt(join(m.base, "heim", "de\\mo"));
    symlinkSync(folderAt(join(m.free, "ziel\\alt")), join(m.free, "glatt"));
    for (const platform of ["darwin", "linux"] as const) {
      expectRejected(m, context(m, { platform, home }), "~/tybo-projekte", REASON.chars);
      expectRejected(m, context(m, { platform }), join(m.free, "glatt"), REASON.targetChars);
    }
    expect(checkBuildFolderPath("~/tybo-projekte", context(m, { platform: "win32", home })).ok).toBe(true);
    expect(checkBuildFolderPath(join(m.free, "glatt"), context(m, { platform: "win32" })).ok).toBe(true);
  });

  test("Reihenfolge der Prüfungen: Eingabe, Symlink ohne Ziel, Name des Ziels, Ort des Ziels, Ort der Schreibweise", () => {
    const m = machine();
    const ctx = context(m);
    symlinkSync(join(m.free, "fehlt"), join(m.free, "haengt"));
    // Sonderzeichen in der Eingabe zählen vor allem anderen: vor relativ, vor dem Symlink ohne Ziel, vor dem Ort
    for (const raw of ["bau*relativ", join(m.free, "haengt", "bau*"), join(m.root, "bau*"), "~/.ssh/bau*"]) expectRejected(m, ctx, raw, REASON.chars);
    // Ein Symlink ohne Ziel zählt vor seinem Ort und vor dem Namen, den sein Ziel hätte
    symlinkSync(join(m.free, "fehlt (alt)"), join(m.root, "haengt"));
    expectRejected(m, ctx, join(m.root, "haengt"), REASON.dangling);
    // Sonderzeichen im Ziel zählen vor dem Ort des Ziels
    symlinkSync(folderAt(join(m.root, "src (alt)")), join(m.free, "ins-projekt"));
    expectRejected(m, ctx, join(m.free, "ins-projekt"), REASON.targetChars);
    // Der Ort des Ziels zählt vor dem Ort der Schreibweise
    symlinkSync(folderAt(join(m.home, ".ssh")), join(m.root, "zu-ssh"));
    expectRejected(m, ctx, join(m.root, "zu-ssh"), REASON.hidden);
    symlinkSync(m.root, join(folderAt(join(m.home, ".config")), "zum-projekt"));
    expectRejected(m, ctx, "~/.config/zum-projekt", REASON.project);
  });

  test("/ und ein Ordner direkt unter /", () => {
    const m = machine();
    expectRejected(m, context(m), "/", REASON.top);
    expect(problemOf("/", context(m))).not.toContain("/");
    expectRejected(m, context(m), "/bauordner-test-1061", REASON.top);
  });

  test("das Home selbst und ein Ordner darüber", () => {
    const m = machine();
    for (const raw of ["~", "~/", m.home, `${m.home}/`, `${m.home}/projekte/..`, dirname(m.home)]) expectRejected(m, context(m), raw, REASON.home);
    // Über Home und Projektordner zugleich
    expect(checkBuildFolderPath(m.base, context(m)).ok).toBe(false);
  });

  test("Projektordner, ein Ordner darin, ein Ordner darüber", () => {
    const m = machine();
    mkdirSync(join(m.root, "data"));
    for (const raw of [m.root, join(m.root, "projekte"), join(m.root, "data", "bau"), `${m.free}/../code/tybo/bau`, dirname(m.root)]) {
      expectRejected(m, context(m), raw, REASON.project);
    }
  });

  test("dasselbe für alsoProtected", () => {
    const m = machine();
    const other = join(m.base, "daten", "ablage");
    mkdirSync(other, { recursive: true });
    symlinkSync(other, join(m.free, "ablage"));
    const candidates = [other, join(other, "bau"), dirname(other), join(m.free, "ablage"), join(m.free, "ablage", "bau")];
    // Gegenprobe: ohne alsoProtected sind dieselben Pfade in Ordnung
    for (const raw of candidates) expect(checkBuildFolderPath(raw, context(m)).ok).toBe(true);
    for (const raw of candidates) expectRejected(m, context(m, { alsoProtected: [other] }), raw, REASON.project);
    // Auch wenn der geschützte Ordner selbst über einen Symlink genannt ist
    expectRejected(m, context(m, { alsoProtected: [join(m.free, "ablage")] }), join(other, "bau"), REASON.project);
  });

  test("versteckte Ordner im Home und Library", () => {
    const m = machine();
    for (const raw of ["~/.config/bau", "~/.ssh", "~/.tybo-projekte", "~/Library/bau", "~/Library", "~/projekte/../.ssh/bau", join(m.home, ".local", "share", "bau")]) {
      expectRejected(m, context(m), raw, REASON.hidden);
    }
  });

  test("Symlink zählt mit seinem Ziel: Home, Projektordner, versteckter Ordner", () => {
    const m = machine();
    const ctx = context(m);
    mkdirSync(join(m.home, ".ssh"));
    mkdirSync(join(m.root, "src"));
    const links: [string, string, RegExp][] = [
      ["zum-home", m.home, REASON.home],
      ["ueber-home", dirname(m.home), REASON.home],
      ["zum-projekt", m.root, REASON.project],
      ["ins-projekt", join(m.root, "src"), REASON.project],
      ["ueber-projekt", dirname(m.root), REASON.project],
      ["zu-ssh", join(m.home, ".ssh"), REASON.hidden],
    ];
    for (const [name, target, reason] of links) {
      symlinkSync(target, join(m.free, name));
      expectRejected(m, ctx, join(m.free, name), reason);
    }
    // Auch ein Ordner, der hinter dem Symlink erst entstehen soll, liegt am verbotenen Ort
    expectRejected(m, ctx, join(m.free, "zum-projekt", "neu"), REASON.project);
    expectRejected(m, ctx, join(m.free, "zum-home", ".config", "bau"), REASON.hidden);
    // Gegenprobe: ein gewöhnlicher Ordner im Home bleibt auch über den Symlink erlaubt
    expect(checkBuildFolderPath(join(m.free, "zum-home", "projekte"), ctx)).toEqual({ ok: true, path: join(m.free, "zum-home", "projekte"), realPath: join(m.home, "projekte") });
  });

  test("Projektordner über einen Symlink genannt: der echte Ordner ist geschützt", () => {
    const m = machine();
    symlinkSync(m.root, join(m.base, "r"));
    const ctx = context(m, { root: join(m.base, "r") });
    for (const raw of [m.root, join(m.root, "bau"), join(m.base, "r"), join(m.base, "r", "bau")]) expectRejected(m, ctx, raw, REASON.project);
  });

  test("Home über einen Symlink genannt: der Symlink und der echte Ordner sind beide das Home", () => {
    const m = machine();
    symlinkSync(m.home, join(m.base, "h"));
    const ctx = context(m, { home: join(m.base, "h") });
    for (const raw of ["~", join(m.base, "h"), m.home, dirname(m.home)]) expectRejected(m, ctx, raw, REASON.home);
    for (const raw of ["~/.ssh", join(m.base, "h", ".config", "bau"), join(m.home, "Library", "bau")]) expectRejected(m, ctx, raw, REASON.hidden);
    expect(checkBuildFolderPath("~/tybo-projekte", ctx)).toEqual({ ok: true, path: join(m.base, "h", "tybo-projekte"), realPath: join(m.home, "tybo-projekte") });
  });

  test("Symlink im Projektordner, der nach außen zeigt: die Schreibweise liegt am verbotenen Ort", () => {
    const m = machine();
    const ctx = context(m);
    const target = folderAt(join(m.free, "ziel"));
    symlinkSync(target, join(m.root, "bau"));
    symlinkSync(target, join(folderAt(join(m.root, "data")), "bau"));
    // Auch ein Ordner, der hinter dem Symlink erst entstehen soll, und eine Eingabe mit Umweg
    for (const raw of [join(m.root, "bau"), join(m.root, "data", "bau"), join(m.root, "bau", "neu"), `${m.free}/../code/tybo/bau`]) {
      expectRejected(m, ctx, raw, REASON.project);
    }
    // Dasselbe im zweiten geschützten Ordner
    const other = folderAt(join(m.base, "daten", "ablage"));
    symlinkSync(target, join(other, "bau"));
    expect(checkBuildFolderPath(join(other, "bau"), ctx)).toEqual({ ok: true, path: join(other, "bau"), realPath: target });
    expectRejected(m, context(m, { alsoProtected: [other] }), join(other, "bau"), REASON.project);
    // Projektordner über einen Symlink genannt: Der Symlink darin ist über beide Schreibweisen abgelehnt
    symlinkSync(m.root, join(m.base, "r"));
    for (const raw of [join(m.base, "r", "bau"), join(m.root, "bau")]) expectRejected(m, context(m, { root: join(m.base, "r") }), raw, REASON.project);
    // Gegenprobe: dasselbe Ziel, direkt oder über einen Symlink an freiem Ort genannt, ist in Ordnung
    symlinkSync(target, join(m.free, "bau"));
    expect(checkBuildFolderPath(target, ctx)).toEqual({ ok: true, path: target, realPath: target });
    expect(checkBuildFolderPath(join(m.free, "bau"), ctx)).toEqual({ ok: true, path: join(m.free, "bau"), realPath: target });
  });

  test("Symlink in einem versteckten Ordner oder in Library, der nach außen zeigt", () => {
    const m = machine();
    const ctx = context(m);
    const target = folderAt(join(m.free, "ziel"));
    for (const dir of [".config", "Library", join(".local", "share")]) symlinkSync(target, join(folderAt(join(m.home, dir)), "bau"));
    // Auch ein Symlink, der selbst versteckt ist
    symlinkSync(target, join(m.home, ".bau"));
    for (const raw of ["~/.config/bau", "~/Library/bau", "~/.local/share/bau", "~/.bau", "~/.config/bau/neu", join(m.home, ".config", "bau")]) {
      expectRejected(m, ctx, raw, REASON.hidden);
    }
    // Home über einen Symlink genannt: Auch dessen Schreibweise zählt
    symlinkSync(m.home, join(m.base, "h"));
    const viaLink = context(m, { home: join(m.base, "h") });
    for (const raw of ["~/.config/bau", join(m.base, "h", ".config", "bau"), join(m.home, ".config", "bau")]) expectRejected(m, viaLink, raw, REASON.hidden);
    // Gegenprobe: Ein sichtbarer Symlink direkt im Home bleibt erlaubt
    symlinkSync(target, join(m.home, "projekte"));
    expect(checkBuildFolderPath("~/projekte", ctx)).toEqual({ ok: true, path: join(m.home, "projekte"), realPath: target });
  });

  test("Schreibweise über Home oder Projektordner, wenn diese selbst über einen Symlink genannt sind", () => {
    const m = machine();
    // In lager liegen die Symlinks, über die Home und Projektordner genannt sind; x ist eine zweite Schreibweise für lager
    const store = folderAt(join(m.free, "lager"));
    symlinkSync(m.home, join(store, "h"));
    symlinkSync(m.root, join(store, "r"));
    symlinkSync(store, join(m.free, "x"));
    expectRejected(m, context(m, { home: join(m.free, "x", "h") }), join(m.free, "x"), REASON.home);
    expectRejected(m, context(m, { root: join(m.free, "x", "r") }), join(m.free, "x"), REASON.project);
    expectRejected(m, context(m, { alsoProtected: [join(m.free, "x", "r")] }), join(m.free, "x"), REASON.project);
    // Gegenprobe: Sind Home und Projektordner mit ihrem echten Pfad genannt, ist x ein gewöhnlicher Symlink
    expect(checkBuildFolderPath(join(m.free, "x"), context(m))).toEqual({ ok: true, path: join(m.free, "x"), realPath: store });
  });

  test("Symlink ohne Ziel: abgelehnt, wo auch immer das Ziel läge, auch weiter oben im Pfad", () => {
    const m = machine();
    const ctx = context(m);
    symlinkSync(folderAt(join(m.free, "platte")), join(m.home, "extern"));
    // [Ort des Symlinks, Ziel, das es nicht gibt]
    const links: [string, string][] = [
      [join(m.free, "haengt"), join(m.free, "gibt-es-nicht")],
      // Das Ziel läge im Projektordner, im Home oder bei den Schlüsseln
      [join(m.free, "ins-projekt"), join(m.root, "gibt-es-noch-nicht")],
      [join(m.free, "ins-home"), join(m.home, "gibt-es-noch-nicht")],
      [join(m.free, "zu-ssh"), join(m.home, ".ssh")],
      // Relatives Ziel
      [join(m.home, "relativ"), join("..", "nirgends")],
      // Hinter einem Symlink, der ein Ziel hat
      [join(m.home, "extern", "tot"), join(m.free, "fehlt")],
      // Kette, die bei einem Symlink ohne Ziel endet, und ein Kreis
      [join(m.free, "kette"), join(m.free, "haengt")],
      [join(m.free, "kreis-a"), join(m.free, "kreis-b")],
      [join(m.free, "kreis-b"), join(m.free, "kreis-a")],
    ];
    for (const [link, target] of links) symlinkSync(target, link);
    for (const [link] of links) {
      // Der Symlink selbst, ein Ordner direkt dahinter und einer tiefer
      for (const raw of [link, join(link, "neu"), join(link, "a", "b")]) {
        expectRejected(m, ctx, raw, REASON.dangling);
        expect(problemOf(raw, ctx)).toBe(TEXT.dangling);
      }
    }
    expectRejected(m, ctx, "~/relativ/neu", REASON.dangling);
    // Gegenprobe: Ein Ordner, den es nur noch nicht gibt, ist kein Symlink ohne Ziel
    expect(checkBuildFolderPath(join(m.free, "gibt-es-nicht", "neu"), ctx).ok).toBe(true);
    expect(checkBuildFolderPath("~/extern/neu", ctx)).toEqual({ ok: true, path: join(m.home, "extern", "neu"), realPath: join(m.free, "platte", "neu") });
    // Entsteht das Ziel, zählt der Symlink wieder mit seinem Ziel
    mkdirSync(join(m.free, "gibt-es-nicht"));
    expect(checkBuildFolderPath(join(m.free, "haengt"), ctx)).toEqual({ ok: true, path: join(m.free, "haengt"), realPath: join(m.free, "gibt-es-nicht") });
    expect(checkBuildFolderPath(join(m.free, "kette"), ctx)).toEqual({ ok: true, path: join(m.free, "kette"), realPath: join(m.free, "gibt-es-nicht") });
    mkdirSync(join(m.root, "gibt-es-noch-nicht"));
    expectRejected(m, ctx, join(m.free, "ins-projekt"), REASON.project);
    mkdirSync(join(m.home, ".ssh"));
    expectRejected(m, ctx, join(m.free, "zu-ssh"), REASON.hidden);
  });

  test("Symlink, dessen Ziel Sonderzeichen im Namen hat: der echte Pfad käme in Regeln und Sandbox", () => {
    const m = machine();
    const ctx = context(m);
    for (const name of ["ziel (alt)", "ziel$1", "ziel*"]) {
      const link = join(m.free, `harmlos-${name.length}`);
      symlinkSync(folderAt(join(m.free, name)), link);
      // Auch ein Ordner, der hinter dem Symlink erst entstehen soll
      for (const raw of [link, join(link, "neu")]) {
        const problem = problemOf(raw, ctx);
        expect(problem).toBe(TEXT.targetChars);
        expectNoPath(problem, m, raw, name);
      }
    }
    // Das Sonderzeichen steht weiter oben im Ziel
    symlinkSync(folderAt(join(m.free, "lager [1]", "bau")), join(m.free, "sauber"));
    expectRejected(m, ctx, join(m.free, "sauber"), REASON.targetChars);
    // Gegenprobe: Steht das Sonderzeichen schon in der Eingabe, ist die Eingabe der Grund
    expectRejected(m, ctx, join(m.free, "ziel (alt)"), REASON.chars);
  });

  test("Home mit Sonderzeichen im Namen: Es zählt, wofür ~ steht, und wohin ein Symlink führt", () => {
    const m = machine();
    const home = folderAt(join(m.base, "heim", "o'neil"));
    // ~/tybo-projekte enthält selbst kein Sonderzeichen, ausgeschrieben schon
    for (const raw of ["~/tybo-projekte", "~"]) expectRejected(m, context(m, { home }), raw, REASON.chars);
    // Home über einen Symlink mit einfachem Namen genannt: Das Sonderzeichen steht erst im echten Pfad
    symlinkSync(home, join(m.base, "h"));
    expectRejected(m, context(m, { home: join(m.base, "h") }), "~/tybo-projekte", REASON.targetChars);
    // Umgekehrt: Symlink mit Sonderzeichen im Namen auf ein Home mit einfachem Namen
    for (const name of ["h*", "h (alt)", "h$x"]) {
      symlinkSync(m.home, join(m.base, name));
      const ctx = context(m, { home: join(m.base, name) });
      expectRejected(m, ctx, "~/tybo-projekte", REASON.chars);
      // Mit seinem echten Pfad genannt ist derselbe Ordner in Ordnung
      const folder = join(m.home, "tybo-projekte");
      expect(checkBuildFolderPath(folder, ctx)).toEqual({ ok: true, path: folder, realPath: folder });
    }
    // Ein Bauordner außerhalb des Homes bleibt möglich
    expect(checkBuildFolderPath(join(m.free, "bau"), context(m, { home })).ok).toBe(true);
  });

  test("Symlink mit Sonderzeichen im eigenen Namen, Ziel mit einfachem Namen: auch die Schreibweise käme in die Regeln", () => {
    const m = machine();
    mkdirSync(join(m.free, "ziel"));
    symlinkSync(join(m.free, "ziel"), join(m.free, "bau*"));
    symlinkSync(m.free, join(m.base, "frei (alt)"));
    for (const raw of [join(m.free, "bau*"), join(m.free, "bau*", "neu"), join(m.base, "frei (alt)", "ziel")]) expectRejected(m, context(m), raw, REASON.chars);
  });

  test("Projektordner im Home (die übliche Lage)", () => {
    const m = machine();
    const root = join(m.home, "git", "tybo");
    mkdirSync(root, { recursive: true });
    const ctx = context(m, { root });
    for (const raw of ["~/git/tybo", "~/git/tybo/bau", "~/git", root]) expectRejected(m, ctx, raw, REASON.project);
    expectRejected(m, ctx, "~", REASON.home);
    expect(checkBuildFolderPath("~/tybo-projekte", ctx).ok).toBe(true);
    expect(checkBuildFolderPath("~/git/andere", ctx).ok).toBe(true);
  });

  test.skipIf(!caseInsensitive)("Dateisystem ohne Groß- und Kleinschreibung (macOS): eine andere Schreibweise ändert nichts", () => {
    const m = machine();
    mkdirSync(join(m.home, "Library"));
    expectRejected(m, context(m), "~/library/bau", REASON.hidden);
    expectRejected(m, context(m), join(m.base, "CODE", "TYBO", "bau"), REASON.project);
    expectRejected(m, context(m), join(m.base, "HEIM", "DEMO"), REASON.home);
  });

  // Offene Lücke (Issue #1061): Die Ortsregeln vergleichen die Schreibweise Zeichen für Zeichen. Der echte Pfad kommt in
  // der Schreibweise des Dateisystems zurück, die Eingabe bleibt, wie sie getippt wurde. Ein Symlink im Projektordner, in
  // Library oder in einem versteckten Ordner, der nach außen zeigt, gilt deshalb als Ordner an freiem Ort, sobald der Weg
  // dorthin in anderer Groß- und Kleinschreibung genannt ist; diese Schreibweise steht dann als alias in den Regeln
  // (Read und Edit unter dem Projektordner). Dasselbe gilt für die zwei Unicode-Schreibweisen eines Umlauts, die macOS
  // gleichsetzt. Wo das Dateisystem Groß- und Kleinschreibung unterscheidet, gibt es die zweite Schreibweise nicht:
  // dort entfällt der Test.
  (caseInsensitive ? test : test.skip)("Dateisystem ohne Groß- und Kleinschreibung (macOS): Symlink an verbotenem Ort, anders geschrieben", () => {
    const m = machine();
    const target = folderAt(join(m.free, "ziel"));
    symlinkSync(target, join(m.root, "bau"));
    symlinkSync(target, join(folderAt(join(m.home, "Library")), "bau"));
    symlinkSync(target, join(folderAt(join(m.home, ".config")), "bau"));
    expectRejected(m, context(m), join(m.base, "CODE", "TYBO", "bau"), REASON.project);
    expectRejected(m, context(m), "~/library/bau", REASON.hidden);
    expectRejected(m, context(m), join(m.base, "HEIM", "DEMO", ".config", "bau"), REASON.hidden);
    // Auch wenn der Symlink weiter oben im Pfad liegt
    expectRejected(m, context(m), join(m.base, "CODE", "TYBO", "bau", "neu"), REASON.project);
    // Projektordner mit ö als einem Zeichen angelegt, in der Eingabe als o mit Trema genannt
    const root = folderAt(join(m.base, "code", "tybö"));
    const other = join(m.base, "code", "tybö");
    symlinkSync(target, join(root, "bau"));
    // Nur wo das Dateisystem beide Schreibweisen gleichsetzt; sonst wäre es ein zweiter, freier Ordner
    if (existsSync(other)) expectRejected(m, context(m, { root }), join(other, "bau"), REASON.project);
  });

  (caseInsensitive ? test : test.skip)("Dateisystem ohne Groß- und Kleinschreibung (macOS): verbotene Orte ohne Symlink, anders geschrieben", () => {
    const m = machine();
    mkdirSync(join(m.home, "Library"));
    mkdirSync(join(m.home, ".config"));
    // Der Projektordner selbst, ein Ordner darin und der Ordner darüber
    expectRejected(m, context(m), join(m.base, "CODE", "TYBO"), REASON.project);
    expectRejected(m, context(m), join(m.base, "Code", "Tybo", "neu"), REASON.project);
    expectRejected(m, context(m), join(m.base, "CODE"), REASON.project);
    // Das Home selbst und was darin gesperrt ist
    expectRejected(m, context(m), join(m.base, "HEIM", "DEMO"), REASON.home);
    expectRejected(m, context(m), "~/LIBRARY/bau", REASON.hidden);
    expectRejected(m, context(m), join(m.base, "Heim", "Demo", ".CONFIG", "bau"), REASON.hidden);
    // Gegenprobe: ein freier Ordner bleibt frei, auch anders geschrieben
    expect(checkBuildFolderPath(join(m.base, "FREI", "bau"), context(m)).ok).toBe(true);
  });

  test("Vergleich ohne Groß- und Kleinschreibung gilt für macOS und Windows, nicht für Linux", () => {
    // Nur Pfade, die es nicht gibt: so entscheidet allein der Vergleich, nicht das Dateisystem des Testrechners
    const ctx = (platform: NodeJS.Platform): BuildFolderContext => ({
      home: "/heim/demo", root: "/code/tybo", platform,
      which: () => null, exists: () => false, readText: () => null,
      realpath: () => { throw Object.assign(new Error("fehlt"), { code: "ENOENT" }); },
    });
    for (const platform of ["darwin", "win32"] as const) {
      expect(problemOf("/CODE/TYBO/neu", ctx(platform)), platform).toMatch(REASON.project);
      expect(problemOf("/Heim/Demo/library/bau", ctx(platform)), platform).toMatch(REASON.hidden);
      expect(problemOf("/HEIM", ctx(platform)), platform).toMatch(/zu weit oben|Home-Ordner/);
      // Auch die zwei Unicode-Formen eines Umlauts fallen zusammen
      expect(problemOf("/code/tybo/b\u00fcro".normalize("NFD"), { ...ctx(platform), root: "/code/tybo/b\u00fcro".normalize("NFC") }), platform).toMatch(REASON.project);
    }
    // Linux unterscheidet: dort sind es andere Ordner
    expect(checkBuildFolderPath("/CODE/TYBO/neu", ctx("linux")).ok).toBe(true);
    expect(checkBuildFolderPath("/heim/demo/library/bau", ctx("linux")).ok).toBe(true);
    expect(problemOf("/code/tybo/neu", ctx("linux"))).toMatch(REASON.project);
  });

  test("ein Ordner, in dem ein Symlink auf den Projektordner liegt, ist kein Bauordner", () => {
    const m = machine();
    // Der Projektordner ist dem Bot über einen Symlink genannt, etwa <frei>/ablage/tybo
    const shelf = folderAt(join(m.free, "ablage"));
    symlinkSync(m.root, join(shelf, "tybo"));
    const ctx = context(m, { root: join(shelf, "tybo") });
    expectRejected(m, ctx, shelf, REASON.project);
    expectRejected(m, ctx, m.free, REASON.project);
    // Dasselbe für einen zweiten geschützten Ordner
    const other = folderAt(join(m.base, "daten", "zweit"));
    const rack = folderAt(join(m.free, "regal"));
    symlinkSync(other, join(rack, "zweit"));
    expectRejected(m, context(m, { alsoProtected: [join(rack, "zweit")] }), rack, REASON.project);
    // Gegenprobe: ein Nachbarordner ohne den Symlink bleibt erlaubt
    expect(checkBuildFolderPath(join(m.free, "bau"), ctx).ok).toBe(true);
    expect(checkBuildFolderPath(join(m.base, "woanders", "bau"), ctx).ok).toBe(true);
  });
});

describe("buildFolderFreshProblem", () => {
  test("neu, leer, nur .DS_Store oder schon ein Bauordner: in Ordnung", () => {
    const m = machine();
    expect(buildFolderFreshProblem(join(m.free, "fehlt"))).toBeNull();
    const empty = join(m.free, "leer");
    mkdirSync(empty);
    expect(buildFolderFreshProblem(empty)).toBeNull();
    writeFileSync(join(empty, ".DS_Store"), "");
    expect(buildFolderFreshProblem(empty)).toBeNull();
    const used = setUp(join(m.free, "bauordner"));
    expect(buildFolderFreshProblem(used)).toBeNull();
    // .tybo neben anderen Dateien: die Einrichtung war schon hier
    writeFileSync(join(used, "notiz.txt"), "x");
    mkdirSync(join(used, "webseite"));
    expect(buildFolderFreshProblem(used)).toBeNull();
  });

  test("vorhandene Dateien ohne .tybo: ein Satz ohne den Pfad", () => {
    const m = machine();
    const fillings: ((folder: string) => void)[] = [
      folder => writeFileSync(join(folder, "brief.txt"), "x"),
      folder => mkdirSync(join(folder, "Dokumente")),
      folder => writeFileSync(join(folder, ".gitignore"), ""),
      folder => { writeFileSync(join(folder, ".DS_Store"), ""); writeFileSync(join(folder, "bild.png"), "x"); },
    ];
    fillings.forEach((fill, index) => {
      const folder = join(m.free, `belegt-${index}`);
      mkdirSync(folder);
      fill(folder);
      const problem = buildFolderFreshProblem(folder);
      expect(problem).toMatch(/enthält schon Dateien/);
      expectNoPath(problem ?? "", m);
    });
  });

  test("unter dem Pfad liegt eine Datei", () => {
    const m = machine();
    writeFileSync(join(m.free, "datei.txt"), "x");
    const problem = buildFolderFreshProblem(join(m.free, "datei.txt"));
    expect(problem).toMatch(/Datei, kein Ordner/);
    expectNoPath(problem ?? "", m);
  });
});

describe("ownCommandRights", () => {
  const withBash = (rule = "Bash(git status)") => ({ permissions: { allow: ["Read", rule] } });

  test("ohne Einstellungsdateien: keine eigenen Freigaben", () => {
    const m = machine();
    for (const platform of ["darwin", "linux", "win32"] as const) expect(ownCommandRights(context(m, { platform }))).toBeNull();
  });

  test("Bash und Bash(...) in permissions.allow zählen, im Projekt, lokal und beim Nutzer", () => {
    for (const rule of ["Bash", "Bash(npm run build:*)"]) {
      for (const place of ["projekt", "lokal", "nutzer"] as const) {
        const m = machine();
        const file = {
          projekt: join(m.root, ".claude", "settings.json"),
          lokal: join(m.root, ".claude", "settings.local.json"),
          nutzer: join(m.home, ".claude", "settings.json"),
        }[place];
        writeSettings(file, withBash(rule));
        for (const platform of ["darwin", "linux"] as const) expect(ownCommandRights(context(m, { platform })), `${rule} (${place})`).not.toBeNull();
      }
    }
    expect(isShellRule("Bash")).toBe(true);
    expect(isShellRule("Bash(git status)")).toBe(true);
    for (const rule of ["Read", "Edit(src/**)", "mcp__x__y", "WebFetch"]) expect(isShellRule(rule)).toBe(false);
  });

  test("abweichender Ordner der Claude-Einstellungen (claudeConfigDir)", () => {
    const m = machine();
    const dir = join(m.base, "claude-ordner");
    writeSettings(join(dir, "settings.json"), withBash());
    expect(ownCommandRights(context(m))).toBeNull();
    expect(ownCommandRights(context(m, { claudeConfigDir: dir }))).not.toBeNull();
  });

  test("verwaltete Datei je Plattform", () => {
    const m = machine();
    const text = JSON.stringify(withBash());
    for (const platform of ["darwin", "linux"] as const) {
      const other = platform === "darwin" ? "linux" : "darwin";
      expect(ownCommandRights(context(m, { platform }, { files: { [MANAGED[platform]]: text } }))).not.toBeNull();
      // Die Datei der anderen Plattform gehört nicht zu diesem Rechner
      expect(ownCommandRights(context(m, { platform }, { files: { [MANAGED[other]]: text } }))).toBeNull();
    }
  });

  test("offene Rechte-Modi zählen, default und plan nicht", () => {
    for (const mode of ["acceptEdits", "bypassPermissions", "auto", "dontAsk"]) {
      const m = machine();
      writeSettings(join(m.home, ".claude", "settings.json"), { permissions: { defaultMode: mode } });
      expect(ownCommandRights(context(m)), mode).not.toBeNull();
    }
    for (const mode of ["default", "plan"]) {
      const m = machine();
      writeSettings(join(m.home, ".claude", "settings.json"), { permissions: { defaultMode: mode, allow: ["Read"] } });
      expect(ownCommandRights(context(m)), mode).toBeNull();
    }
  });

  test("ein eigener sandbox-Block zählt", () => {
    for (const sandbox of [{ enabled: true }, { enabled: false }, { network: { allowedDomains: ["example.com"] } }]) {
      const m = machine();
      writeSettings(join(m.root, ".claude", "settings.local.json"), { sandbox });
      expect(ownCommandRights(context(m))).not.toBeNull();
    }
  });

  test("ungültiges JSON und Lesefehler: nicht lesbar", () => {
    const m = machine();
    mkdirSync(join(m.root, ".claude"));
    writeFileSync(join(m.root, ".claude", "settings.json"), "{ kaputt");
    expect(ownCommandRights(context(m))).toContain("nicht lesbar");
    const failing = context(machine(), { readText: () => { throw new Error("EACCES"); } });
    expect(ownCommandRights(failing)).toContain("nicht lesbar");
    // Wie am echten Rechner: unter dem Namen der Datei liegt ein Ordner
    const n = machine();
    mkdirSync(join(n.home, ".claude", "settings.json"), { recursive: true });
    expect(ownCommandRights(context(n))).toContain("nicht lesbar");
  });

  test("Regeln ohne Befehle zählen nicht", () => {
    const m = machine();
    writeSettings(join(m.root, ".claude", "settings.json"), { permissions: { allow: ["Read", "Edit(src/**)", "mcp__x__y", "WebFetch"] } });
    writeSettings(join(m.root, ".claude", "settings.local.json"), { permissions: { allow: ["Read(~/notizen/**)", "WebFetch(domain:example.com)"], defaultMode: "default" } });
    writeSettings(join(m.home, ".claude", "settings.json"), { model: "opus", permissions: { allow: ["mcp__kalender__lesen", "Glob"] } });
    const managed = JSON.stringify({ permissions: { allow: ["Edit(docs/**)"] } });
    expect(ownCommandRights(context(m, {}, { files: { [MANAGED.darwin]: managed } }))).toBeNull();
  });

  test("verlinkter Git-Arbeitsbaum: Die lokale Datei des Hauptklons zählt mit, seine settings.json nicht", () => {
    const m = machine();
    const main = linkWorktree(m, m.root);
    // Hauptklon ohne Einstellungen
    expect(ownCommandRights(context(m))).toBeNull();
    // Die settings.json des Hauptklons liest Claude Code im Arbeitsbaum nicht mit
    writeSettings(join(main, ".claude", "settings.json"), withBash());
    expect(ownCommandRights(context(m))).toBeNull();
    writeSettings(join(main, ".claude", "settings.local.json"), withBash());
    for (const platform of ["darwin", "linux", "win32"] as const) {
      expect(ownCommandRights(context(m, { platform }))).toBe("eigene Freigaben für Befehle (Hauptklon (lokal))");
    }
  });

  test("Hauptklon: Rechte-Modus, eigene Sandbox und unlesbare Datei zählen wie im Projektordner", () => {
    const contents: [string, string | null][] = [
      [JSON.stringify({ permissions: { defaultMode: "acceptEdits" } }), "eigener Rechte-Modus acceptEdits (Hauptklon (lokal))"],
      [JSON.stringify({ sandbox: { enabled: false } }), "eigene Sandbox-Einstellungen (Hauptklon (lokal))"],
      ["{ kaputt", "Claude-Einstellungen (Hauptklon (lokal)) nicht lesbar"],
      // Regeln ohne Befehle zählen auch hier nicht
      [JSON.stringify({ permissions: { allow: ["Read", "Edit(src/**)"], defaultMode: "plan" } }), null],
    ];
    for (const [content, found] of contents) {
      const m = machine();
      const file = join(linkWorktree(m, m.root), ".claude", "settings.local.json");
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, content);
      expect(ownCommandRights(context(m)), content).toBe(found);
    }
  });

  test("Hauptklon über einen Symlink erreicht: Es zählt der echte Pfad des gemeinsamen .git", () => {
    const m = machine();
    const main = linkWorktree(m, m.root);
    writeSettings(join(main, ".claude", "settings.local.json"), withBash());
    const found = "eigene Freigaben für Befehle (Hauptklon (lokal))";
    // Relativer Verweis (git mit worktree.useRelativePaths)
    linkWorktree(m, m.root, "../haupt/.git/worktrees/tybo");
    expect(ownCommandRights(context(m))).toBe(found);
    // Der Hauptklon ist über einen Symlink genannt
    symlinkSync(main, join(m.free, "haupt"));
    linkWorktree(m, m.root, join(m.free, "haupt", ".git", "worktrees", "tybo"));
    expect(ownCommandRights(context(m))).toBe(found);
    // Das gemeinsame .git selbst ist über einen Symlink mit anderem Namen genannt: Erst der echte Pfad endet auf .git
    symlinkSync(join(main, ".git"), join(m.free, "ablage"));
    linkWorktree(m, m.root, join(m.free, "ablage", "worktrees", "tybo"));
    expect(ownCommandRights(context(m))).toBe(found);
    // Projektordner über einen Symlink genannt
    symlinkSync(m.root, join(m.base, "r"));
    expect(ownCommandRights(context(m, { root: join(m.base, "r") }))).toBe(found);
  });

  test("kein Hauptklon: ohne Git, gewöhnlicher Klon, Arbeitsbaum eines Repositorys ohne Arbeitsordner", () => {
    // Nebenan liegt ein Ordner mit Freigaben, der nicht der Hauptklon dieses Projektordners ist
    const m = machine();
    writeSettings(join(m.base, "code", "haupt", ".claude", "settings.local.json"), withBash());
    expect(ownCommandRights(context(m))).toBeNull();
    mkdirSync(join(m.root, ".git"));
    writeFileSync(join(m.root, ".git", "HEAD"), "ref: refs/heads/master\n");
    expect(ownCommandRights(context(m))).toBeNull();
    // Das gemeinsame Verzeichnis heißt haupt.git und ist kein .git in einem Hauptklon: Der Ordner darüber zählt nicht
    const n = machine();
    const own = folderAt(join(n.base, "code", "haupt.git", "worktrees", "tybo"));
    writeFileSync(join(own, "commondir"), "../..\n");
    writeFileSync(join(n.root, ".git"), `gitdir: ${own}\n`);
    writeSettings(join(n.base, "code", ".claude", "settings.local.json"), withBash());
    expect(ownCommandRights(context(n))).toBeNull();
  });

  test("Reihenfolge der Quellen: Projekt, Projekt (lokal), Hauptklon (lokal), Nutzer, verwaltet", () => {
    const m = machine();
    const main = linkWorktree(m, m.root);
    const sources: [string, string][] = [
      ["Projekt", join(m.root, ".claude", "settings.json")],
      ["Projekt (lokal)", join(m.root, ".claude", "settings.local.json")],
      ["Hauptklon (lokal)", join(main, ".claude", "settings.local.json")],
      ["Nutzer", join(m.home, ".claude", "settings.json")],
    ];
    const managed = { files: { [MANAGED.darwin]: JSON.stringify(withBash()) } };
    for (const [, file] of sources) writeSettings(file, withBash());
    // Die erste Quelle mit Freigaben wird genannt; fällt sie weg, die nächste
    for (const [label, file] of sources) {
      expect(ownCommandRights(context(m, {}, managed))).toBe(`eigene Freigaben für Befehle (${label})`);
      rmSync(file);
    }
    expect(ownCommandRights(context(m, {}, managed))).toBe("eigene Freigaben für Befehle (verwaltet)");
    expect(ownCommandRights(context(m))).toBeNull();
  });
});

describe("sandboxSupport", () => {
  const has = (...paths: string[]) => (path: string) => paths.includes(path);
  const programs = (...names: string[]) => (cmd: string) => (names.includes(cmd) ? `/usr/bin/${cmd}` : null);

  test("macOS: verfügbar genau dann, wenn es /usr/bin/sandbox-exec gibt", () => {
    for (const setting of ["auto", "sandbox"] as const) {
      expect(sandboxSupport({ platform: "darwin", which: programs(), exists: has(SANDBOX_EXEC) }, setting).available).toBe(true);
      const missing = sandboxSupport({ platform: "darwin", which: programs("bwrap", "socat"), exists: has() }, setting);
      expect(missing.available).toBe(false);
      expect(missing.note).not.toBe("");
    }
  });

  test("Linux mit auto: nicht verfügbar, der Hinweis nennt den Schalter", () => {
    for (const setting of ["auto", "aus"] as const) {
      const support = sandboxSupport({ platform: "linux", which: programs("bwrap", "socat"), exists: has(SANDBOX_EXEC) }, setting);
      expect(support.available).toBe(false);
      expect(support.note).toContain("TYBO_BAUORDNER_BEFEHLE=sandbox");
    }
  });

  test("Linux mit sandbox: nur mit bwrap und socat, der Hinweis nennt das Fehlende", () => {
    const support = (...names: string[]) => sandboxSupport({ platform: "linux", which: programs(...names), exists: has() }, "sandbox");
    expect(support("bwrap", "socat").available).toBe(true);
    expect(support("socat").available).toBe(false);
    expect(support("socat").note).toContain("bubblewrap");
    expect(support("socat").note).not.toContain("socat");
    expect(support("bwrap").available).toBe(false);
    expect(support("bwrap").note).toContain("socat");
    expect(support("bwrap").note).not.toContain("bubblewrap");
    expect(support().available).toBe(false);
    expect(support().note).toContain("bubblewrap");
    expect(support().note).toContain("socat");
  });

  test("Windows: nie", () => {
    for (const setting of ["auto", "sandbox", "aus"] as const) {
      const support = sandboxSupport({ platform: "win32", which: programs("bwrap", "socat"), exists: has(SANDBOX_EXEC) }, setting);
      expect(support.available).toBe(false);
      expect(support.note).not.toBe("");
    }
  });
});

describe("commandSetting", () => {
  test("aus und sandbox, auch mit Großbuchstaben und Leerzeichen; alles andere ist auto", () => {
    for (const value of ["aus", "AUS", " Aus ", "aus\n"]) expect(commandSetting(value)).toBe("aus");
    for (const value of ["sandbox", "Sandbox", "  SANDBOX\t"]) expect(commandSetting(value)).toBe("sandbox");
    for (const value of [undefined, "", "   ", "auto", "an", "ja", "true", "sandbox!", "ausgeschaltet"]) expect(commandSetting(value)).toBe("auto");
  });

  test("false, nein, no, off und 0 bedeuten aus, in jeder Schreibweise", () => {
    for (const word of OFF_WORDS) {
      const capitalized = word.charAt(0).toUpperCase() + word.slice(1);
      for (const value of [word, word.toUpperCase(), capitalized, `  ${word}\t`, `${capitalized}\n`]) {
        expect(commandSetting(value), JSON.stringify(value)).toBe("aus");
      }
    }
  });

  test("was nur so ähnlich aussieht oder einschaltet, ist auto und nie aus", () => {
    for (const value of ["1", "on", "yes", "00", "no!", "nein danke", "aus sandbox", "offen"]) {
      expect(commandSetting(value), JSON.stringify(value)).toBe("auto");
    }
  });
});

describe("resolveBuildFolder: ein, aus, gültig", () => {
  test("ohne TYBO_BAUORDNER=true ist der Bauordner aus, auch wenn es den Ordner gibt", () => {
    const m = machine();
    setUp(join(m.home, "tybo-projekte"));
    for (const value of [undefined, "", "false", "1", "ja", "an"]) {
      const state = resolveBuildFolder({ TYBO_BAUORDNER: value, TYBO_BAUORDNER_PAKETE: "true", TYBO_BAUORDNER_BEFEHLE: "sandbox" }, context(m));
      expect(state).toMatchObject({ enabled: false, active: false, path: null, alias: null, packages: false });
      expect(state.commands).not.toBe("sandbox");
    }
  });

  test("eingeschaltet mit ungültigem Pfad: gilt nicht, mit einem Grund ohne den Pfad", () => {
    const m = machine();
    // Auch ein eingerichteter Ordner am falschen Ort gilt nicht
    setUp(join(m.root, "bau"));
    setUp(join(m.home, ".config", "bau"));
    for (const raw of [m.root, join(m.root, "bau"), "~", "~/.config/bau", "bau-relativ", join(m.free, "bau*")]) {
      const state = resolveBuildFolder({ ...ON, TYBO_BAUORDNER_PFAD: raw }, context(m));
      expect(state).toMatchObject({ enabled: true, active: false, path: null, alias: null });
      expect(state.problem).toBeTruthy();
      expectNoPath(state.problem ?? "", m, raw);
    }
  });

  test("eingeschaltet, aber ohne Unterordner .tybo: gilt nicht und nennt die Einrichtung", () => {
    const m = machine();
    const ctx = context(m);
    const missing = resolveBuildFolder(ON, ctx);
    mkdirSync(join(m.home, "tybo-projekte", "webseite"), { recursive: true });
    const plain = resolveBuildFolder({ ...ON, TYBO_BAUORDNER_PFAD: "~/tybo-projekte", TYBO_BAUORDNER_BEFEHLE: "sandbox" }, ctx);
    for (const state of [missing, plain]) {
      expect(state).toMatchObject({ enabled: true, active: false, path: null });
      expect(state.problem).toContain("tybo setup bauordner");
      expectNoPath(state.problem ?? "", m);
    }
  });

  test("hängender Symlink in den Projektordner: gilt weder vorher noch nachher", () => {
    const m = machine();
    const target = join(m.root, "gibt-es-noch-nicht");
    symlinkSync(target, join(m.free, "haengt"));
    const env = { ...ON, TYBO_BAUORDNER_PFAD: join(m.free, "haengt") };
    expect(resolveBuildFolder(env, context(m))).toMatchObject({ enabled: true, active: false, path: null, alias: null, problem: TEXT.dangling });
    // Entsteht das Ziel später samt .tybo, zählt der Symlink mit seinem Ziel im Projektordner
    setUp(target);
    const later = resolveBuildFolder(env, context(m));
    expect(later).toMatchObject({ enabled: true, active: false, path: null, alias: null });
    expect(later.problem).toMatch(REASON.project);
  });

  test("Symlink auf einen eingerichteten Ordner: gilt nicht, wenn er am verbotenen Ort liegt oder sein Ziel Sonderzeichen im Namen hat", () => {
    const m = machine();
    const folder = setUp(join(m.free, "bau"));
    symlinkSync(folder, join(m.root, "bau"));
    symlinkSync(folder, join(folderAt(join(m.home, ".config")), "bau"));
    symlinkSync(setUp(join(m.free, "bau (alt)")), join(m.free, "harmlos"));
    const cases: [string, RegExp][] = [[join(m.root, "bau"), REASON.project], ["~/.config/bau", REASON.hidden], [join(m.free, "harmlos"), REASON.targetChars]];
    for (const [raw, reason] of cases) {
      for (const commands of [undefined, "sandbox", "aus"]) {
        const state = resolveBuildFolder({ ...ON, TYBO_BAUORDNER_PFAD: raw, TYBO_BAUORDNER_BEFEHLE: commands }, context(m));
        expect(state, raw).toMatchObject({ enabled: true, active: false, path: null, alias: null, commands: "files" });
        expect(state.problem).toMatch(reason);
        expectNoPath(state.problem ?? "", m, raw);
      }
    }
    // Gegenprobe: derselbe Ordner gilt, direkt genannt oder über einen Symlink an freiem Ort
    symlinkSync(folder, join(m.home, "projekte"));
    expect(resolveBuildFolder({ ...ON, TYBO_BAUORDNER_PFAD: folder }, context(m))).toMatchObject({ active: true, problem: null, path: folder, alias: null });
    expect(resolveBuildFolder({ ...ON, TYBO_BAUORDNER_PFAD: "~/projekte" }, context(m))).toMatchObject({ active: true, problem: null, path: folder, alias: join(m.home, "projekte") });
  });

  test("aktiv: path ist der echte Pfad, alias die abweichende Schreibweise aus der .env", () => {
    const m = machine();
    const folder = setUp(join(m.free, "bau"));
    const direct = resolveBuildFolder({ ...ON, TYBO_BAUORDNER_PFAD: folder }, context(m));
    expect(direct).toMatchObject({ enabled: true, active: true, problem: null, path: folder, alias: null, platform: "darwin" });
    symlinkSync(folder, join(m.home, "projekte"));
    const linked = resolveBuildFolder({ ...ON, TYBO_BAUORDNER_PFAD: "~/projekte" }, context(m, { platform: "linux" }));
    expect(linked).toMatchObject({ enabled: true, active: true, problem: null, path: folder, alias: join(m.home, "projekte"), platform: "linux" });
  });

  test("ohne TYBO_BAUORDNER_PFAD gilt ~/tybo-projekte", () => {
    const m = machine();
    const folder = setUp(join(m.home, "tybo-projekte"));
    expect(resolveBuildFolder(ON, context(m))).toMatchObject({ active: true, path: folder, alias: null });
  });

  test("Home über einen Symlink genannt (wie /tmp unter macOS): alias ist die Schreibweise mit dem Symlink", () => {
    const m = machine();
    const folder = setUp(join(m.home, "tybo-projekte"));
    symlinkSync(m.home, join(m.base, "h"));
    const state = resolveBuildFolder(ON, context(m, { home: join(m.base, "h") }));
    expect(state).toMatchObject({ active: true, path: folder, alias: join(m.base, "h", "tybo-projekte") });
  });

  test("Home über einen Symlink mit Sonderzeichen im Namen genannt: ~/tybo-projekte gilt nicht, kein Sonderzeichen in path oder alias", () => {
    for (const name of ["h*", "h (alt)", "h'x", "h$x", "h\\x"]) {
      const m = machine();
      const folder = setUp(join(m.home, "tybo-projekte"));
      symlinkSync(m.home, join(m.base, name));
      const ctx = context(m, { home: join(m.base, name) });
      // Ausgeschrieben stünde der Name des Symlinks in alias und damit in den Regeln für Read und Edit
      for (const env of [ON, { ...ON, TYBO_BAUORDNER_PFAD: "~/tybo-projekte" }, { ...ON, TYBO_BAUORDNER_PFAD: join(m.base, name, "tybo-projekte") }]) {
        const state = resolveBuildFolder(env, ctx);
        expect(state, name).toMatchObject({ enabled: true, active: false, path: null, alias: null });
        expect(state.problem, name).toMatch(REASON.chars);
        expectNoPath(state.problem ?? "", m, name);
      }
      // Mit seinem echten Pfad genannt gilt derselbe Ordner, ohne zweite Schreibweise
      const direct = resolveBuildFolder({ ...ON, TYBO_BAUORDNER_PFAD: folder }, ctx);
      expect(direct, name).toMatchObject({ active: true, problem: null, path: folder, alias: null });
      expect(`${direct.path ?? ""} ${direct.alias ?? ""}`).not.toMatch(/[*?[\](){}!$;&|<>"'`\\]/);
    }
  });

  test("packages nur bei TYBO_BAUORDNER_PAKETE=true", () => {
    const m = machine();
    setUp(join(m.home, "tybo-projekte"));
    for (const [value, expected] of [[undefined, false], ["", false], ["false", false], ["1", false], ["ja", false], ["true", true]] as const) {
      expect(resolveBuildFolder({ ...ON, TYBO_BAUORDNER_PAKETE: value }, context(m)).packages).toBe(expected);
    }
  });
});

/** Zusatz zum Grund, wenn tybo für Befehle nichts freigibt, der Nutzer aber eigene Freigaben hat */
const OWN_STAYS = "Deine eigenen Claude-Freigaben gelten weiter: eigene Freigaben für Befehle (Projekt).";

describe("resolveBuildFolder: Betriebsart", () => {
  /** Rechner mit eingerichtetem ~/tybo-projekte */
  function ready(): Machine {
    const m = machine();
    setUp(join(m.home, "tybo-projekte"));
    return m;
  }
  const LINUX_TOOLS = { programs: ["bwrap", "socat"], present: [] };

  test("macOS mit Sandbox und ohne eigene Freigaben: sandbox", () => {
    const m = ready();
    for (const value of [undefined, "auto", "an"]) {
      const state = resolveBuildFolder({ ...ON, TYBO_BAUORDNER_BEFEHLE: value }, context(m));
      expect(state).toMatchObject({ active: true, commands: "sandbox", commandsOff: false });
      expect(state.commandsReason).not.toBe("");
    }
  });

  test("eigene Freigaben: own mit dem Befund als Begründung, auch wenn die Sandbox verfügbar wäre", () => {
    // [Lage, was resolveBuildFolder als Begründung nennt, Vorbereitung]
    const cases: [string, string, (m: Machine) => Outside][] = [
      ["Bash im Projekt", "Gefunden: eigene Freigaben für Befehle (Projekt).", m => { writeSettings(join(m.root, ".claude", "settings.json"), { permissions: { allow: ["Bash(git status)"] } }); return {}; }],
      ["Bash lokal", "Gefunden: eigene Freigaben für Befehle (Projekt (lokal)).", m => { writeSettings(join(m.root, ".claude", "settings.local.json"), { permissions: { allow: ["Bash"] } }); return {}; }],
      ["Bash im Hauptklon", "Gefunden: eigene Freigaben für Befehle (Hauptklon (lokal)).", m => {
        writeSettings(join(linkWorktree(m, m.root), ".claude", "settings.local.json"), { permissions: { allow: ["Bash(git status)"] } });
        return {};
      }],
      ["Bash beim Nutzer", "Gefunden: eigene Freigaben für Befehle (Nutzer).", m => { writeSettings(join(m.home, ".claude", "settings.json"), { permissions: { allow: ["Bash(npm:*)"] } }); return {}; }],
      ["Bash verwaltet", "Gefunden: eigene Freigaben für Befehle (verwaltet).", () => ({ files: { [MANAGED.darwin]: JSON.stringify({ permissions: { allow: ["Bash"] } }) } })],
      ["offener Rechte-Modus", "Gefunden: eigener Rechte-Modus acceptEdits (Nutzer).", m => { writeSettings(join(m.home, ".claude", "settings.json"), { permissions: { defaultMode: "acceptEdits" } }); return {}; }],
      ["eigene Sandbox", "Gefunden: eigene Sandbox-Einstellungen (Nutzer).", m => { writeSettings(join(m.home, ".claude", "settings.json"), { sandbox: { enabled: true } }); return {}; }],
      ["nicht lesbar", "Gefunden: Claude-Einstellungen (Projekt) nicht lesbar.", m => { mkdirSync(join(m.root, ".claude")); writeFileSync(join(m.root, ".claude", "settings.json"), "{"); return {}; }],
    ];
    for (const [name, reason, prepare] of cases) {
      const m = ready();
      const outside = prepare(m);
      const state = resolveBuildFolder({ ...ON, TYBO_BAUORDNER_PAKETE: "true" }, context(m, {}, outside));
      expect(state, name).toMatchObject({ active: true, commands: "own", commandsOff: false, commandsReason: reason });
      // Dasselbe, wo es keine Sandbox gäbe: Im Modus auto gehen die eigenen Freigaben vor
      expect(resolveBuildFolder(ON, context(m, {}, { ...outside, present: [] })), name).toMatchObject({ active: true, commands: "own", commandsReason: reason });
    }
  });

  test("verlinkter Git-Arbeitsbaum ohne Freigaben im Hauptklon: sandbox wie im gewöhnlichen Klon", () => {
    const m = ready();
    const main = linkWorktree(m, m.root);
    // Die settings.json des Hauptklons liest Claude Code im Arbeitsbaum nicht mit
    writeSettings(join(main, ".claude", "settings.json"), { permissions: { allow: ["Bash"] } });
    writeSettings(join(main, ".claude", "settings.local.json"), { permissions: { allow: ["Read", "Edit(docs/**)"] } });
    expect(resolveBuildFolder(ON, context(m))).toMatchObject({ active: true, commands: "sandbox", commandsOff: false });
  });

  test("TYBO_BAUORDNER_BEFEHLE=aus und seine Synonyme: files mit commandsOff, auch bei eigenen Freigaben", () => {
    const m = ready();
    const values = [...OFF_WORDS, "AUS", " Nein ", "False", "OFF\n"];
    const expectOff = (reason: string) => {
      for (const value of values) {
        const state = resolveBuildFolder({ ...ON, TYBO_BAUORDNER_BEFEHLE: value, TYBO_BAUORDNER_PAKETE: "true" }, context(m));
        expect(state, JSON.stringify(value)).toMatchObject({ active: true, commands: "files", commandsOff: true, commandsReason: reason });
      }
    };
    expectOff(TEXT.commandsOff);
    // Eigene Freigaben nimmt tybo nicht weg: Der Grund sagt, dass sie weiter gelten
    writeSettings(join(m.root, ".claude", "settings.json"), { permissions: { allow: ["Bash"] } });
    expectOff(`${TEXT.commandsOff} ${OWN_STAYS}`);
  });

  test("TYBO_BAUORDNER_BEFEHLE=sandbox: sandbox auch bei eigenen Freigaben, files ohne Sandbox", () => {
    const m = ready();
    const env = { ...ON, TYBO_BAUORDNER_BEFEHLE: "sandbox" };
    writeSettings(join(m.root, ".claude", "settings.json"), { permissions: { allow: ["Bash"], defaultMode: "acceptEdits" } });
    expect(resolveBuildFolder(env, context(m))).toMatchObject({ active: true, commands: "sandbox", commandsOff: false });
    expect(resolveBuildFolder(env, context(m, { platform: "linux" }, LINUX_TOOLS))).toMatchObject({ active: true, commands: "sandbox", commandsOff: false });
    const without = [
      resolveBuildFolder(env, context(m, {}, { present: [] })),
      resolveBuildFolder(env, context(m, { platform: "linux" }, { programs: ["socat"] })),
      resolveBuildFolder(env, context(m, { platform: "win32" })),
    ];
    for (const state of without) {
      expect(state).toMatchObject({ active: true, commands: "files", commandsOff: false });
      expect(state.commandsReason).not.toBe("");
    }
  });

  test("Linux mit auto: files, mit Hinweis auf den Schalter", () => {
    const m = ready();
    const state = resolveBuildFolder(ON, context(m, { platform: "linux" }, LINUX_TOOLS));
    expect(state).toMatchObject({ active: true, commands: "files", commandsOff: false, platform: "linux" });
    expect(state.commandsReason).toContain("TYBO_BAUORDNER_BEFEHLE=sandbox");
  });

  test("macOS ohne sandbox-exec und Windows: files", () => {
    const m = ready();
    for (const ctx of [context(m, {}, { present: [] }), context(m, { platform: "win32" })]) {
      const state = resolveBuildFolder(ON, ctx);
      expect(state).toMatchObject({ active: true, commands: "files", commandsOff: false });
      expect(state.commandsReason).not.toBe("");
    }
  });

  test("Sonderzeichen im echten Pfad von Home oder Projektordner: nie sandbox, mit Begründung", () => {
    const places: [string, (m: Machine) => Partial<BuildFolderContext>][] = [
      ["Home", m => ({ home: folderAt(join(m.base, "heim", "o'neil")) })],
      ["Projektordner", m => ({ root: folderAt(join(m.base, "code", "tybo (kopie)")) })],
      ["zweiter geschützter Ordner", m => ({ alsoProtected: [folderAt(join(m.base, "daten", "a$b"))] })],
      ["Rückstrich im Projektordner", m => ({ root: folderAt(join(m.base, "code", "ty\\bo")) })],
      // Es zählt der echte Pfad, auch wenn die Schreibweise im Kontext einfach ist
      ["Home über einen Symlink mit einfachem Namen", m => {
        symlinkSync(folderAt(join(m.base, "heim", "o'neil")), join(m.base, "h"));
        return { home: join(m.base, "h") };
      }],
      ["Projektordner über einen Symlink mit einfachem Namen", m => {
        symlinkSync(folderAt(join(m.base, "code", "tybo [2]")), join(m.base, "r"));
        return { root: join(m.base, "r") };
      }],
    ];
    for (const [name, place] of places) {
      const m = machine();
      const overrides = place(m);
      // Der Bauordner selbst hat einen einfachen Namen und liegt außerhalb
      const env = { ...ON, TYBO_BAUORDNER_PFAD: setUp(join(m.free, "bau")) };
      const attempts: [string | undefined, BuildFolderContext][] = [
        [undefined, context(m, overrides)],
        // Ausdrücklich verlangt hilft nicht, auch nicht unter Linux mit bubblewrap und socat
        ["sandbox", context(m, overrides)],
        ["sandbox", context(m, { ...overrides, platform: "linux" }, LINUX_TOOLS)],
      ];
      for (const [value, ctx] of attempts) {
        const state = resolveBuildFolder({ ...env, TYBO_BAUORDNER_BEFEHLE: value, TYBO_BAUORDNER_PAKETE: "true" }, ctx);
        expect(state, name).toMatchObject({ active: true, path: join(m.free, "bau"), commands: "files", commandsOff: false, commandsReason: TEXT.sandboxPath });
        expectNoPath(state.commandsReason, m);
      }
      // Ausgeschaltet bleibt ausgeschaltet, mit seiner eigenen Begründung
      expect(resolveBuildFolder({ ...env, TYBO_BAUORDNER_BEFEHLE: "aus" }, context(m, overrides)), name).toMatchObject({ commands: "files", commandsOff: true, commandsReason: TEXT.commandsOff });
      // Mit eigenen Freigaben bleibt es im Modus auto bei diesen, ohne Sandbox; ausdrücklich verlangt gibt es weiter nur Dateien
      writeSettings(join(overrides.root ?? m.root, ".claude", "settings.json"), { permissions: { allow: ["Bash"] } });
      expect(resolveBuildFolder(env, context(m, overrides)), name).toMatchObject({ commands: "own", commandsReason: "Gefunden: eigene Freigaben für Befehle (Projekt)." });
      expect(resolveBuildFolder({ ...env, TYBO_BAUORDNER_BEFEHLE: "sandbox" }, context(m, overrides)), name)
        .toMatchObject({ commands: "files", commandsOff: false, commandsReason: `${TEXT.sandboxPath} ${OWN_STAYS}` });
    }
  });

  test("Sonderzeichen nur in der Schreibweise von Home oder Projektordner, der echte Pfad ist einfach: die Sandbox bleibt", () => {
    const m = machine();
    const folder = setUp(join(m.free, "bau"));
    symlinkSync(m.home, join(m.base, "h*"));
    symlinkSync(m.root, join(m.base, "r (alt)"));
    for (const overrides of [{ home: join(m.base, "h*") }, { root: join(m.base, "r (alt)") }]) {
      for (const value of [undefined, "sandbox"]) {
        const state = resolveBuildFolder({ ...ON, TYBO_BAUORDNER_PFAD: folder, TYBO_BAUORDNER_BEFEHLE: value }, context(m, overrides));
        expect(state).toMatchObject({ active: true, path: folder, alias: null, commands: "sandbox", commandsOff: false });
      }
    }
  });

  test("Windows: Der Rückstrich im Projektordner ist dort kein Sonderzeichen, die Sandbox fehlt aus anderem Grund", () => {
    const m = machine();
    const env = { ...ON, TYBO_BAUORDNER_PFAD: setUp(join(m.free, "bau")) };
    const root = folderAt(join(m.base, "code", "ty\\bo"));
    expect(resolveBuildFolder(env, context(m, { root })).commandsReason).toBe(TEXT.sandboxPath);
    const windows = resolveBuildFolder(env, context(m, { root, platform: "win32" }));
    expect(windows).toMatchObject({ active: true, commands: "files", commandsOff: false });
    expect(windows.commandsReason).not.toBe("");
    expect(windows.commandsReason).not.toMatch(/Sonderbedeutung/);
  });
});

describe("currentBuildFolder und buildFolderApplies", () => {
  test("aus ohne TYBO_BAUORDNER=true und ohne HOME", () => {
    const m = machine();
    setUp(join(m.home, "tybo-projekte"));
    const envs: Record<string, string | undefined>[] = [
      {},
      { HOME: m.home },
      { HOME: m.home, TYBO_BAUORDNER: "false" },
      { HOME: m.home, TYBO_BAUORDNER: "1" },
      { TYBO_BAUORDNER: "true" },
      { HOME: "", TYBO_BAUORDNER: "true" },
    ];
    for (const env of envs) expect(currentBuildFolder(m.root, env)).toMatchObject({ enabled: false, active: false, path: null });
  });

  // commands hängt hier vom echten Rechner ab (Sandbox, verwaltete Einstellungen) und wird deshalb nicht geprüft
  test("eingeschaltet: Home aus HOME, geschützt sind der Arbeitsordner und GO_PROJECT_ROOT", () => {
    const m = machine();
    const folder = setUp(join(m.home, "tybo-projekte"));
    const env = { HOME: m.home, TYBO_BAUORDNER: "true" };
    expect(currentBuildFolder(m.root, env)).toMatchObject({ enabled: true, active: true, path: folder, alias: null });
    expect(currentBuildFolder(m.root, { ...env, TYBO_BAUORDNER_PFAD: setUp(join(m.root, "bau")) })).toMatchObject({ enabled: true, active: false, path: null });
    const other = join(m.base, "daten");
    const inOther = { ...env, TYBO_BAUORDNER_PFAD: setUp(join(other, "bau")) };
    expect(currentBuildFolder(m.root, inOther)).toMatchObject({ active: true, path: join(other, "bau") });
    expect(currentBuildFolder(m.root, { ...inOther, GO_PROJECT_ROOT: other })).toMatchObject({ enabled: true, active: false, path: null });
  });

  test("buildFolderApplies: nur im Projektordner und nur ohne eigene Werkzeugliste", () => {
    const root = "/Users/demo/tybo";
    expect(buildFolderApplies({ cwd: root }, root)).toBe(true);
    expect(buildFolderApplies({ cwd: `${root}/` }, root)).toBe(true);
    expect(buildFolderApplies({ cwd: root, allowedTools: ["Read", "Grep"] }, root)).toBe(false);
    expect(buildFolderApplies({ cwd: root, allowedTools: ["Bash"] }, root)).toBe(false);
    for (const cwd of [`${root}/src`, "/Users/demo", "/Users/demo/tybo-projekte/webseite", `${root}-kopie`]) {
      expect(buildFolderApplies({ cwd }, root)).toBe(false);
    }
  });
});
