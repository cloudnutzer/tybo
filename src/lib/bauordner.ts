/**
 * Bauordner (Issue #1061, Entscheidung 0035): ein eigener Ordner, in dem
 * Claude Code im Chat ohne Rückfrage arbeiten darf. Außerhalb bleibt alles
 * wie ohne Bauordner. Eingeschaltet wird er nur über `tybo setup bauordner`
 * am Rechner; die WebUI zeigt den Stand, ändert ihn aber nicht.
 *
 * tybo gibt die Rechte je Aufruf mit (`claude --settings <json>`) und
 * schreibt in keine Claude-Einstellungsdatei. Verbote des Nutzers bleiben
 * wirksam, weil Claude Code Verbote aus allen Quellen zusammenlegt.
 *
 * Drei Betriebsarten (BuildFolderCommands):
 * - sandbox: Dateiwerkzeuge im Bauordner, dazu Befehle in der Sandbox von
 *   Claude Code. Schreiben nur im Bauordner, Lesen ohne Home und ohne den
 *   Projektordner, Netz nur zu den Paketquellen oder gar nicht, kein zweiter
 *   Versuch ohne Sandbox.
 * - own: Der Nutzer hat eigene Freigaben für Befehle. Die Sandbox gälte für
 *   alle Befehle der Session und nähme ihm diese Freigaben weg. Deshalb nur
 *   die Regeln für die Dateiwerkzeuge; Befehle laufen nach seinen Freigaben.
 * - files: Befehle ausgeschaltet oder keine geprüfte Sandbox. Nur die
 *   Dateiwerkzeuge.
 *
 * Kein --add-dir: darüber lädt Claude Code Skills aus dem Ordner, und ein
 * fremdes Paketskript könnte dort einen ablegen. Der Arbeitsordner bleibt
 * der Projektordner, daran hängen CLAUDE.md und die Sessions.
 *
 * Die Rechte gibt es nur in Turns, die sie ausdrücklich freigeben
 * (TurnOptions.buildFolder, EngineRequest.buildFolder): Antworten im
 * Gespräch, /goal und Antworten auf Rückfragen. Dort nimmt tybo auch die
 * Dateien aus der Antwort (src/lib/bauordner-delivery.ts). Jeder andere
 * Aufruf von Claude Code bleibt, wie er ohne Bauordner ist.
 *
 * tybo selbst schreibt nach der Einrichtung nie in den Bauordner: Was dort
 * liegt, kann ein Befehl verändert haben (etwa ein Symlink nach außen), und
 * tybo läuft ohne Sandbox. Die Umgebungsdatei für Befehle liegt deshalb im
 * Datenordner des Projekts, den Befehle nur lesen dürfen.
 */

import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { BRAND } from "../brand";
import { isSecretName } from "./secret-names";

export const BUILD_FOLDER_ENABLED = "TYBO_BAUORDNER";
export const BUILD_FOLDER_PATH = "TYBO_BAUORDNER_PFAD";
export const BUILD_FOLDER_PACKAGES = "TYBO_BAUORDNER_PAKETE";
export const BUILD_FOLDER_COMMANDS = "TYBO_BAUORDNER_BEFEHLE";
/** Alle Variablen des Bauordners; die Schlüssel-Seite der WebUI sperrt sie */
export const BUILD_FOLDER_ENV_NAMES: readonly string[] = [BUILD_FOLDER_ENABLED, BUILD_FOLDER_PATH, BUILD_FOLDER_PACKAGES, BUILD_FOLDER_COMMANDS];

/** Vorschlag der Einrichtung */
export const DEFAULT_BUILD_FOLDER = `~/${BRAND.cli}-projekte`;
/** Unterordner für tybos eigene Dateien; zugleich das Zeichen, dass die Einrichtung den Ordner angelegt hat */
export const BUILD_FOLDER_STATE_DIR = `.${BRAND.cli}`;
/**
 * Feste Liste der Paketquellen (Vorgabe 2 aus Issue #1061): npm und PyPI.
 * Andere Adressen erreicht kein Befehl. Die Liste gilt nur im Sandbox-Betrieb.
 */
export const PACKAGE_REGISTRIES: readonly string[] = ["registry.npmjs.org", "pypi.org", "files.pythonhosted.org"];
/** Höchstens so viele Dateien je Antwort gehen in den Chat */
export const MAX_BUILD_FILES_PER_REPLY = 5;

export type BuildFolderCommands = "sandbox" | "own" | "files";
export type BuildFolderCommandSetting = "auto" | "aus" | "sandbox";

/** Was das Modul vom Rechner wissen muss; Tests setzen feste Werte ein */
export interface BuildFolderContext {
  home: string;
  /** Projektordner, zugleich der Arbeitsordner der Chat-Aufrufe */
  root: string;
  platform: NodeJS.Platform;
  /** Programm im PATH; null, wenn es fehlt */
  which(cmd: string): string | null;
  exists(path: string): boolean;
  /** Wirft, wenn es den Pfad nicht gibt */
  realpath(path: string): string;
  /** null, wenn es die Datei nicht gibt; wirft bei anderen Lesefehlern */
  readText(path: string): string | null;
  /** Abweichender Ordner der Claude-Einstellungen (CLAUDE_CONFIG_DIR) */
  claudeConfigDir?: string;
  /** Weitere Ordner, die wie der Projektordner geschützt sind (etwa GO_PROJECT_ROOT, wenn es vom Arbeitsordner abweicht) */
  alsoProtected?: readonly string[];
  /** Namen der Umgebungsvariablen dieses Prozesses: Was davon nach Geheimnis aussieht, sehen Befehle in der Sandbox nicht */
  envNames?: readonly string[];
}

export function defaultBuildFolderContext(overrides: Partial<BuildFolderContext> & Pick<BuildFolderContext, "home" | "root">): BuildFolderContext {
  return {
    platform: process.platform,
    which: cmd => Bun.which(cmd),
    exists: existsSync,
    realpath: path => realpathSync(path),
    readText: path => {
      try {
        return readFileSync(path, "utf8");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw error;
      }
    },
    ...(process.env.CLAUDE_CONFIG_DIR ? { claudeConfigDir: process.env.CLAUDE_CONFIG_DIR } : {}),
    envNames: Object.keys(process.env),
    ...overrides,
  };
}

/** Stand des Bauordners, wie Aufruf, Prompt, Prüfbericht und Status ihn brauchen */
export interface BuildFolderState {
  /** In der .env eingeschaltet */
  enabled: boolean;
  /** Eingeschaltet und gültig: nur dann gibt tybo Rechte mit */
  active: boolean;
  /** Warum der Ordner trotz Einschalten nicht gilt; Satz ohne den Pfad */
  problem: string | null;
  /** Echter Pfad (Symlinks aufgelöst); null ohne gültigen Ordner */
  path: string | null;
  /** Schreibweise aus der .env, wenn sie vom echten Pfad abweicht */
  alias: string | null;
  commands: BuildFolderCommands;
  /** Befehle ausdrücklich ausgeschaltet (TYBO_BAUORDNER_BEFEHLE=aus) */
  commandsOff: boolean;
  /** Ein Satz, warum Befehle so laufen */
  commandsReason: string;
  /** Pakete nachladen; wirkt nur im Sandbox-Betrieb */
  packages: boolean;
  platform: NodeJS.Platform;
}

const OFF = (platform: NodeJS.Platform): BuildFolderState => ({
  enabled: false, active: false, problem: null, path: null, alias: null,
  commands: "files", commandsOff: false, commandsReason: "", packages: false, platform,
});

// ---------------------------------------------------------------------------
// Pfadprüfung
// ---------------------------------------------------------------------------

/** Zeichen mit Sonderbedeutung in Rechte-Regeln von Claude Code oder in der Shell */
const UNSAFE_PATH_CHARS = /[\u0000-\u001f*?[\]{}()!"'`$;&|<>]/;

/** Der Rückstrich trennt nur unter Windows Ordner; sonst wäre er ein Sonderzeichen im Namen */
const unsafePath = (path: string, platform: NodeJS.Platform) => UNSAFE_PATH_CHARS.test(path) || (platform !== "win32" && path.includes("\\"));

/**
 * Vergleichsform eines Pfads. macOS und Windows unterscheiden bei Dateinamen
 * in der Regel weder Groß- und Kleinschreibung noch die Unicode-Formen eines
 * Zeichens: ~/Library und ~/library sind dort derselbe Ordner. Die Form ist
 * bewusst großzügig (auch ß und ss fallen zusammen): Im Zweifel gilt ein Ort
 * als verboten.
 */
function comparable(path: string, platform: NodeJS.Platform): string {
  return platform === "darwin" || platform === "win32" ? path.normalize("NFKD").toUpperCase().toLowerCase() : path;
}

/** Liegt child in parent oder ist es derselbe Ordner? Verglichen wird die Vergleichsform der Plattform. */
function within(child: string, parent: string, platform: NodeJS.Platform): boolean {
  const c = comparable(child, platform);
  const p = comparable(parent, platform);
  return c === p || c.startsWith(p.endsWith(sep) ? p : p + sep);
}

/** ~ und ~/… auf das Home auflösen */
export function expandHome(path: string, home: string): string {
  if (path === "~") return home;
  return path.startsWith("~/") || path.startsWith(`~${sep}`) ? join(home, path.slice(2)) : path;
}

/** Echter Pfad; gibt es das Ende noch nicht, der echte Pfad des tiefsten vorhandenen Ordners plus der Rest */
function realTarget(path: string, ctx: Pick<BuildFolderContext, "realpath">): string {
  let current = resolve(path);
  const rest: string[] = [];
  for (;;) {
    try {
      return join(ctx.realpath(current), ...rest);
    } catch {
      const parent = dirname(current);
      if (parent === current) return resolve(path);
      rest.unshift(basename(current));
      current = parent;
    }
  }
}

export type BuildFolderPathCheck = { ok: true; path: string; realPath: string } | { ok: false; problem: string };

/**
 * Führt der Pfad über einen Symlink ohne Ziel? Der sähe aus wie ein Ordner,
 * den es noch nicht gibt, und sein Ziel könnte später an einem verbotenen Ort
 * entstehen.
 */
function hasLinkWithoutTarget(path: string): boolean {
  let current = resolve(path);
  for (;;) {
    let isLink: boolean | null;
    try {
      isLink = lstatSync(current).isSymbolicLink();
    } catch {
      isLink = null; // gibt es nicht: weiter oben nachsehen
    }
    if (isLink) {
      try {
        realpathSync(current);
      } catch {
        return true;
      }
    }
    if (isLink !== null) return false;
    const parent = dirname(current);
    if (parent === current) return false;
    current = parent;
  }
}

/** Warum ein Ort nicht geht: zu weit oben, Home, Ordner von tybo, Einstellungen. null: in Ordnung. */
function locationProblem(candidate: string, homes: readonly string[], roots: readonly string[], platform: NodeJS.Platform): string | null {
  if (candidate.split(sep).filter(Boolean).length < 2) return "Der Ordner liegt zu weit oben im Dateisystem. Bitte einen eigenen Ordner wählen.";
  if (homes.some(home => within(home, candidate, platform))) return "Der Bauordner darf nicht dein Home-Ordner sein und nicht darüber liegen.";
  if (roots.some(root => within(root, candidate, platform) || within(candidate, root, platform))) {
    return `Der Bauordner darf nicht der Ordner von ${BRAND.name} sein, nicht darin und nicht darüber liegen.`;
  }
  for (const home of homes) {
    if (!within(candidate, home, platform)) continue;
    // Beide in der Vergleichsform: so stimmen die Längen, auch wenn sie Zeichen auffaltet
    const first = comparable(candidate, platform).slice(comparable(home, platform).length).split(sep).filter(Boolean)[0] ?? "";
    if (first.startsWith(".") || first === comparable("Library", platform)) {
      return "Der Bauordner darf nicht in einem versteckten Ordner oder in Library liegen: dort stehen Einstellungen und Schlüssel.";
    }
  }
  return null;
}

/**
 * Prüft den Pfad des Bauordners. Nie erlaubt: das Home selbst, ein Ordner
 * darüber, der Projektordner, ein Ordner darin oder darüber, versteckte
 * Ordner und Library im Home (Einstellungen und Schlüssel). Symlinks zählen
 * mit ihrem Ziel; geprüft wird aber auch die Schreibweise aus der Eingabe,
 * denn beide stehen in den Regeln. Fehlertexte nennen den Pfad nicht.
 */
export function checkBuildFolderPath(raw: string, ctx: Pick<BuildFolderContext, "home" | "root" | "realpath" | "platform" | "alsoProtected">): BuildFolderPathCheck {
  const text = raw.trim();
  const special = "Der Pfad enthält Zeichen mit Sonderbedeutung (etwa * ? [ ] ( ) ! $ oder Anführungszeichen). Bitte einen einfachen Ordnernamen wählen.";
  if (!text) return { ok: false, problem: "Der Pfad fehlt." };
  if (unsafePath(text, ctx.platform)) return { ok: false, problem: special };
  const expanded = expandHome(text, ctx.home);
  if (!isAbsolute(expanded)) return { ok: false, problem: "Der Pfad muss absolut sein oder mit ~/ beginnen." };
  const path = resolve(expanded);
  // Auch die ausgeschriebene Form steht in den Regeln, etwa bei einem Home mit Sonderzeichen im Namen
  if (unsafePath(path, ctx.platform)) return { ok: false, problem: special };
  if (hasLinkWithoutTarget(path)) return { ok: false, problem: "Der Pfad führt über einen Symlink ohne Ziel. Bitte einen gewöhnlichen Ordner wählen." };
  const real = realTarget(path, ctx);
  // Der echte Pfad steht in Regeln und Sandbox-Pfaden: auch das Ziel eines Symlinks braucht einen einfachen Namen
  if (unsafePath(real, ctx.platform)) {
    return { ok: false, problem: "Der Ordner, auf den der Pfad zeigt, enthält Zeichen mit Sonderbedeutung. Bitte einen Ordner mit einfachem Namen wählen." };
  }
  const protectedFolders = [ctx.root, ...(ctx.alsoProtected ?? [])];
  // Home und geschützte Ordner in beiden Formen: wie genannt und mit aufgelösten Symlinks
  const homes = [...new Set([resolve(ctx.home), realTarget(ctx.home, ctx)])];
  const roots = [...new Set(protectedFolders.flatMap(folder => [resolve(folder), realTarget(folder, ctx)]))];
  // Der echte Ort und die Schreibweise der Eingabe: keiner von beiden darf an einem verbotenen Ort stehen
  // (etwa ein Symlink im Projektordner, der nach außen zeigt, oder ein Ordner, in dem ein Symlink auf den Projektordner liegt)
  const problem = locationProblem(real, homes, roots, ctx.platform) ?? (path === real ? null : locationProblem(path, homes, roots, ctx.platform));
  return problem ? { ok: false, problem } : { ok: true, path, realPath: real };
}

/**
 * Für die Einrichtung: Der Ordner muss neu, leer oder schon ein Bauordner
 * sein. So wird kein Ordner mit vorhandenen Dateien (Dokumente, Projekte)
 * versehentlich freigegeben. null: in Ordnung.
 */
export function buildFolderFreshProblem(realPath: string): string | null {
  let entries: string[];
  try {
    entries = readdirSync(realPath);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return null;
    return code === "ENOTDIR" ? "Unter diesem Pfad liegt eine Datei, kein Ordner." : "Der Ordner lässt sich nicht lesen.";
  }
  const visible = entries.filter(name => name !== ".DS_Store");
  if (visible.length === 0 || visible.includes(BUILD_FOLDER_STATE_DIR)) return null;
  return "Der Ordner enthält schon Dateien. Der Bauordner muss neu oder leer sein, damit nichts Vorhandenes freigegeben wird.";
}

// ---------------------------------------------------------------------------
// Betriebsart
// ---------------------------------------------------------------------------

function managedSettingsPath(platform: NodeJS.Platform): string | null {
  if (platform === "darwin") return "/Library/Application Support/ClaudeCode/managed-settings.json";
  if (platform === "linux") return "/etc/claude-code/managed-settings.json";
  return null;
}

const OPEN_MODES = new Set(["acceptEdits", "bypassPermissions", "auto", "dontAsk"]);

/**
 * Hat der Nutzer eigene Freigaben für Befehle? Gelesen werden dieselben
 * Dateien wie von Claude Code im Chat (Projekt, lokal, Nutzer, verwaltet; in
 * einem verlinkten Git-Arbeitsbaum dazu die lokale Datei des Hauptklons).
 * Eine Freigabe für Bash, ein offener Rechte-Modus oder eigene
 * Sandbox-Einstellungen zählen. Eine unlesbare Datei zählt auch: dann lässt
 * tybo die Finger von den Befehlen. null: keine eigenen Freigaben.
 */
export function ownCommandRights(ctx: Pick<BuildFolderContext, "home" | "root" | "readText" | "realpath" | "platform" | "claudeConfigDir">): string | null {
  const managed = managedSettingsPath(ctx.platform);
  // In einem verlinkten Git-Arbeitsbaum liest Claude Code die lokale Datei des Hauptklons mit
  const shared = sharedGitDir(ctx.root, ctx);
  const mainClone = shared && basename(shared) === ".git" ? dirname(shared) : null;
  const files: [string, string][] = [
    ["Projekt", join(ctx.root, ".claude", "settings.json")],
    ["Projekt (lokal)", join(ctx.root, ".claude", "settings.local.json")],
    ...(mainClone ? [["Hauptklon (lokal)", join(mainClone, ".claude", "settings.local.json")] as [string, string]] : []),
    ["Nutzer", join(ctx.claudeConfigDir || join(ctx.home, ".claude"), "settings.json")],
    ...(managed ? [["verwaltet", managed] as [string, string]] : []),
  ];
  for (const [label, path] of files) {
    let text: string | null;
    try {
      text = ctx.readText(path);
    } catch {
      return `Claude-Einstellungen (${label}) nicht lesbar`;
    }
    if (text === null) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return `Claude-Einstellungen (${label}) nicht lesbar`;
    }
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) continue;
    const settings = parsed as Record<string, unknown>;
    if (settings.sandbox !== undefined) return `eigene Sandbox-Einstellungen (${label})`;
    const permissions = settings.permissions;
    if (permissions === null || typeof permissions !== "object" || Array.isArray(permissions)) continue;
    const { allow, defaultMode } = permissions as Record<string, unknown>;
    if (typeof defaultMode === "string" && OPEN_MODES.has(defaultMode)) return `eigener Rechte-Modus ${defaultMode} (${label})`;
    if (Array.isArray(allow) && allow.some(rule => typeof rule === "string" && isShellRule(rule))) return `eigene Freigaben für Befehle (${label})`;
  }
  return null;
}

/** Regel oder Werkzeugname, der Befehle erlaubt: Bash oder Bash(...) */
export function isShellRule(rule: string): boolean {
  return rule === "Bash" || rule.startsWith("Bash(");
}

/** Steht die Sandbox von Claude Code auf diesem Rechner bereit? note: der Grund, wenn nicht */
export function sandboxSupport(
  ctx: Pick<BuildFolderContext, "platform" | "which" | "exists">, setting: BuildFolderCommandSetting,
): { available: boolean; note: string } {
  if (ctx.platform === "darwin") {
    return ctx.exists("/usr/bin/sandbox-exec")
      ? { available: true, note: "" }
      : { available: false, note: "Die Sandbox von macOS (sandbox-exec) fehlt auf diesem Rechner." };
  }
  if (ctx.platform === "linux") {
    // In V1 nur auf ausdrücklichen Wunsch: am echten Claude Code unter Linux nicht geprüft.
    if (setting !== "sandbox") {
      return { available: false, note: `Unter Linux ist die Sandbox in dieser Version nicht geprüft. Wer sie trotzdem will, setzt ${BUILD_FOLDER_COMMANDS}=sandbox.` };
    }
    const missing = ["bwrap", "socat"].filter(cmd => !ctx.which(cmd));
    return missing.length
      ? { available: false, note: `Für die Sandbox fehlt: ${missing.map(cmd => (cmd === "bwrap" ? "bubblewrap" : cmd)).join(" und ")}.` }
      : { available: true, note: "" };
  }
  return { available: false, note: "Auf diesem System hat Claude Code keine Sandbox." };
}

/** aus (auch false, nein, no, off, 0), sandbox oder auto; Unbekanntes zählt als auto */
export function commandSetting(value: string | undefined): BuildFolderCommandSetting {
  const v = value?.trim().toLowerCase() ?? "";
  if (["aus", "false", "nein", "no", "off", "0"].includes(v)) return "aus";
  return v === "sandbox" ? "sandbox" : "auto";
}

/**
 * Stand des Bauordners aus der .env und dem Rechner. Ohne TYBO_BAUORDNER=true
 * ist er aus. Eingeschaltet gilt er nur mit gültigem Pfad und nur, wenn die
 * Einrichtung den Ordner angelegt hat (Unterordner .tybo): Eine von Hand oder
 * von fern gesetzte Variable allein gibt nichts frei.
 */
export function resolveBuildFolder(env: Record<string, string | undefined>, ctx: BuildFolderContext): BuildFolderState {
  if (env[BUILD_FOLDER_ENABLED]?.trim().toLowerCase() !== "true") return OFF(ctx.platform);
  const base: BuildFolderState = { ...OFF(ctx.platform), enabled: true, packages: env[BUILD_FOLDER_PACKAGES]?.trim().toLowerCase() === "true" };
  const raw = env[BUILD_FOLDER_PATH]?.trim() || DEFAULT_BUILD_FOLDER;
  const checked = checkBuildFolderPath(raw, ctx);
  if (!checked.ok) return { ...base, problem: checked.problem };
  if (!ctx.exists(join(checked.realPath, BUILD_FOLDER_STATE_DIR))) {
    return { ...base, problem: `Der Ordner ist nicht eingerichtet (es fehlt der Unterordner ${BUILD_FOLDER_STATE_DIR}). Bitte \`${BRAND.cli} setup bauordner\` ausführen.` };
  }
  const state: BuildFolderState = { ...base, active: true, path: checked.realPath, alias: checked.path !== checked.realPath ? checked.path : null };
  const setting = commandSetting(env[BUILD_FOLDER_COMMANDS]);
  const own = ownCommandRights(ctx);
  // Eigene Freigaben des Nutzers nimmt tybo nie weg: Ohne Befehle über den Bauordner gelten sie weiter
  const ownStays = own ? ` Deine eigenen Claude-Freigaben gelten weiter: ${own}.` : "";
  if (setting === "aus") {
    return { ...state, commands: "files", commandsOff: true, commandsReason: `Befehle sind ausgeschaltet (${BUILD_FOLDER_COMMANDS}).${ownStays}` };
  }
  const sandbox = sandboxAvailability(ctx, setting);
  if (setting === "sandbox") {
    return sandbox.available
      ? { ...state, commands: "sandbox", commandsReason: `Sandbox ausdrücklich eingeschaltet (${BUILD_FOLDER_COMMANDS}=sandbox).` }
      : { ...state, commands: "files", commandsReason: `${sandbox.note}${ownStays}` };
  }
  if (own) return { ...state, commands: "own", commandsReason: `Gefunden: ${own}.` };
  return sandbox.available
    ? { ...state, commands: "sandbox", commandsReason: "Befehle laufen in der Sandbox von Claude Code." }
    : { ...state, commands: "files", commandsReason: sandbox.note };
}

/**
 * Ordner, die im Sandbox-Betrieb für Befehle gesperrt sind: der
 * Projektordner, weitere geschützte Ordner und, wenn einer davon ein
 * verlinkter Git-Arbeitsbaum ist, das gemeinsame .git (die Sandbox gäbe es
 * sonst zum Schreiben frei). Echte Pfade, ohne Doppelte.
 */
function closedFolders(ctx: BuildFolderContext): { roots: string[]; closed: string[] } {
  const roots = [...new Set([ctx.root, ...(ctx.alsoProtected ?? [])].map(folder => realTarget(folder, ctx)))];
  const closed = [...new Set(roots.flatMap(folder => {
    const git = sharedGitDir(folder, ctx);
    return git ? [folder, git] : [folder];
  }))];
  return { roots, closed };
}

/**
 * Die Sandbox sperrt Home, Projektordner und das gemeinsame .git über ihre
 * Pfade. Stehen darin Zeichen mit Sonderbedeutung, wäre nicht sicher, was die
 * Sperre trifft: dann gibt es keine Befehle. null: in Ordnung.
 */
function sandboxPathProblem(ctx: BuildFolderContext): string | null {
  const folders = [realTarget(ctx.home, ctx), ...closedFolders(ctx).closed];
  return folders.some(folder => unsafePath(folder, ctx.platform))
    ? `Der Pfad deines Home-Ordners oder des Ordners von ${BRAND.name} enthält Zeichen mit Sonderbedeutung; die Sandbox ließe sich damit nicht sicher zuschneiden.`
    : null;
}

/**
 * Lässt sich die Sandbox auf diesem Rechner für den Bauordner nutzen? Wie
 * sandboxSupport, dazu die Prüfung der Pfade. So rechnen Aufruf, Prüfbericht
 * und Status mit derselben Antwort.
 */
export function sandboxAvailability(ctx: BuildFolderContext, setting: BuildFolderCommandSetting): { available: boolean; note: string } {
  const pathProblem = sandboxPathProblem(ctx);
  return pathProblem ? { available: false, note: pathProblem } : sandboxSupport(ctx, setting);
}

// ---------------------------------------------------------------------------
// Einstellungen für `claude --settings`
// ---------------------------------------------------------------------------

/** Pfad in der Schreibweise der Rechte-Regeln: //… ist absolut; Windows-Laufwerke werden zu //c/… */
export function rulePath(path: string, platform: NodeJS.Platform): string {
  if (platform === "win32") {
    const drive = /^([A-Za-z]):[\\/](.*)$/.exec(path);
    const rest = (drive ? drive[2] : path).replace(/\\/g, "/").replace(/^\/+/, "");
    return drive ? `//${drive[1].toLowerCase()}/${rest}` : `//${rest}`;
  }
  return `/${path}`;
}

/** Ordner mit Nutzerdaten, die kein Befehl lesen darf; das Home kommt dazu */
function userDataRoots(platform: NodeJS.Platform, exists: (path: string) => boolean): string[] {
  if (platform === "darwin") return ["/Users", "/Volumes"];
  // bubblewrap bindet nur vorhandene Pfade; fehlende wären ein Startfehler wert
  return ["/home", "/root", "/mnt", "/media", "/run/media", "/srv"].filter(exists);
}

/** Bekannte Werkzeug-Ordner im Home (Node, Bun, Python, Rust), die Befehle lesen dürfen; keine Schlüssel darin */
const TOOL_FOLDERS = [
  ".bun", ".nvm", ".volta", ".fnm", ".asdf", ".pyenv", ".deno", ".rustup", ".cargo/bin",
  ".local/share/mise", ".local/share/fnm", ".local/share/uv", ".local/share/pnpm", "Library/pnpm",
];

/** Dateien mit Geheimnissen im Projektordner, relativ; im Sandbox-Betrieb auch für das Werkzeug Read gesperrt */
const PROJECT_SECRETS = [".env", ".env.*", "config/.google-tokens.json", "data/backups/**", ".elevenlabs-*"];

/** Variablen, mit denen sich Claude Code selbst anmeldet; für Befehle in der Sandbox immer entfernt */
const CLAUDE_AUTH_VARS = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN"];
/** Nur solche Namen nimmt Claude Code in sandbox.credentials.envVars an */
const LISTABLE_ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * Variablen, die Befehle in der Sandbox nicht sehen. Befehle erben sonst die
 * Umgebung von Claude Code, also auch Schlüssel, die der Claude-Subprozess
 * bekommt (ANTHROPIC_API_KEY bei CLAUDE_AUTH=apiKey, Freigaben aus
 * TYBO_SUBPROCESS_ENV_ALLOW, Variablen der MCP-Server). Ein fremdes
 * Paketskript könnte sie lesen und an eine Paketquelle schicken. Gesperrt
 * wird alles, was nach Geheimnis aussieht (isSecretName), dazu die Variablen
 * der Claude-Anmeldung. Claude Code selbst und seine MCP-Server behalten sie.
 */
export function hiddenEnvNames(names: readonly string[]): string[] {
  return [...new Set([...CLAUDE_AUTH_VARS, ...names.filter(isSecretName)])].filter(name => LISTABLE_ENV_NAME.test(name)).sort();
}

/**
 * Gemeinsames .git eines verlinkten Git-Arbeitsbaums: Die Sandbox gibt es
 * sonst zum Schreiben frei, wenn der Projektordner ein solcher Arbeitsbaum
 * ist. null: gewöhnlicher Klon oder kein Git.
 */
export function sharedGitDir(root: string, ctx: Pick<BuildFolderContext, "readText" | "realpath" | "platform">): string | null {
  try {
    // Vom echten Ordner aus: Ein relativer Zeiger zählt von dort, nicht von einem Symlink auf den Projektordner
    const base = realTarget(root, ctx);
    const pointer = ctx.readText(join(base, ".git"));
    const gitDir = pointer ? /^gitdir:\s*(.+)$/m.exec(pointer)?.[1]?.trim() : undefined;
    if (!gitDir) return null;
    const own = isAbsolute(gitDir) ? gitDir : resolve(base, gitDir);
    const common = ctx.readText(join(own, "commondir"))?.trim();
    const shared = common ? (isAbsolute(common) ? common : resolve(own, common)) : own;
    const real = realTarget(shared, ctx);
    return within(real, base, ctx.platform) ? null : real;
  } catch {
    // .git ist ein Ordner (gewöhnlicher Klon) oder nicht lesbar
    return null;
  }
}

/**
 * Datei, die Claude Code vor jedem Bash-Befehl einliest (CLAUDE_ENV_FILE); nur
 * im Sandbox-Betrieb. Sie liegt im Datenordner des Projekts, nicht im
 * Bauordner: Befehle in der Sandbox dürfen sie lesen, aber nicht ändern, und
 * tybo schreibt so nie über einen Pfad, den ein Befehl umgebogen haben könnte.
 */
export function buildFolderEnvFile(root: string): string {
  return join(root, "data", "bauordner", "umgebung.sh");
}

/** HOME der Befehle im Sandbox-Betrieb: im Bauordner, damit Werkzeuge dort ihre Ablagen finden */
export function buildFolderHome(path: string): string {
  return join(path, BUILD_FOLDER_STATE_DIR, "home");
}

/**
 * Inhalt der Umgebungsdatei. Sie gilt nur für Bash-Befehle, nicht für Claude
 * Code selbst, Hooks oder MCP-Server, und läuft wie der Befehl in der Sandbox
 * (am echten Claude Code geprüft). Befehle bekommen ein eigenes HOME im
 * Bauordner: Das echte Home ist für sie gesperrt, git und npm fänden sonst
 * weder Einstellungen noch Zwischenspeicher. Den Ordner legt die Datei selbst
 * an, in der Sandbox. Unter macOS sind git und python3 in /usr/bin
 * Weiterleitungen, die bei fremdem HOME eine Fehlerzeile drucken; die echten
 * Programme der Apple-Werkzeuge stehen deshalb davor.
 */
export function buildFolderEnvFileContent(path: string): string {
  return [
    `# Von ${BRAND.name} erzeugt und bei jedem Aufruf erneuert. Änderungen gehen verloren.`,
    `export HOME='${buildFolderHome(path)}'`,
    '[ -d "$HOME" ] || mkdir -p "$HOME" 2>/dev/null',
    "unset XDG_CONFIG_HOME XDG_CACHE_HOME XDG_DATA_HOME XDG_STATE_HOME",
    // Mit Doppelpunkt davor suchen, damit auch ein PATH passt, der mit /usr/bin beginnt
    'if [ -d /Library/Developer/CommandLineTools/usr/bin ]; then PATH=":$PATH"; PATH="${PATH/:\\/usr\\/bin/:/Library/Developer/CommandLineTools/usr/bin:/usr/bin}"; PATH="${PATH#:}"; fi',
    "",
  ].join("\n");
}

/**
 * Das Objekt für `claude --settings`. Regeln für die Dateiwerkzeuge in jeder
 * Betriebsart, im Sandbox-Betrieb dazu die Sandbox. null ohne gültigen Ordner.
 */
export function buildFolderSettings(state: BuildFolderState, ctx: BuildFolderContext): Record<string, unknown> | null {
  if (!state.active || !state.path) return null;
  const spellings = [state.path, ...(state.alias ? [state.alias] : [])].map(path => rulePath(path, ctx.platform));
  const allow = spellings.flatMap(path => [`Read(${path}/**)`, `Edit(${path}/**)`]);
  if (state.commands !== "sandbox") return { permissions: { allow } };

  const root = realTarget(ctx.root, ctx);
  const home = realTarget(ctx.home, ctx);
  const { roots, closed: allClosed } = closedFolders(ctx);
  // Wie bei userDataRoots: außerhalb von macOS nur vorhandene Pfade in die Sperrlisten
  const closed = ctx.platform === "darwin" ? allClosed : allClosed.filter(ctx.exists);
  // Nur gewöhnliche Ordner: Ein Symlink könnte auf einen Ort zeigen, der gesperrt bleiben soll
  const tools = TOOL_FOLDERS.map(folder => join(home, folder))
    .filter(path => ctx.exists(path) && realTarget(path, ctx) === path
      && !allClosed.some(c => within(path, c, ctx.platform) || within(c, path, ctx.platform)));
  // Ausnahme im gesperrten Projektordner: der Ordner mit der Umgebungsdatei, nur lesbar
  const envDir = dirname(buildFolderEnvFile(root));
  return {
    permissions: {
      allow,
      // Das Modell soll Geheimnisse des Projekts nicht lesen und über einen Befehl hinaustragen können
      deny: roots.flatMap(folder => PROJECT_SECRETS.map(pattern => `Read(${rulePath(join(folder, pattern), ctx.platform)})`)),
    },
    sandbox: {
      enabled: true,
      autoAllowBashIfSandboxed: true,
      allowUnsandboxedCommands: false,
      failIfUnavailable: true,
      filesystem: {
        allowWrite: [state.path],
        denyWrite: closed,
        denyRead: [...new Set([home, ...userDataRoots(ctx.platform, ctx.exists), ...closed])],
        allowRead: [state.path, envDir, ...tools],
      },
      network: { allowedDomains: state.packages ? [...PACKAGE_REGISTRIES] : [], strictAllowlist: true },
      credentials: { envVars: hiddenEnvNames(ctx.envNames ?? []).map(name => ({ name, mode: "deny" })) },
    },
  };
}

/** Was ein Chat-Aufruf von Claude Code für den Bauordner bekommt */
export interface BuildFolderCall {
  /** JSON für --settings */
  settings: string;
  /** Datei für CLAUDE_ENV_FILE (nur im Sandbox-Betrieb) */
  shellEnvFile?: string;
}

/**
 * Schreibt im Sandbox-Betrieb die Umgebungsdatei in den Datenordner des
 * Projekts (falls sie fehlt oder anders lautet) und liefert Schalter und
 * Umgebung. Im Bauordner legt der Aufruf nichts an. null: der Aufruf bleibt,
 * wie er ohne Bauordner ist. Scheitert das Schreiben, gibt es Dateiwerkzeuge,
 * aber keine Befehle.
 */
export function buildFolderCall(state: BuildFolderState, ctx: BuildFolderContext, log: (message: string) => void = console.error): BuildFolderCall | null {
  if (!state.active || !state.path) return null;
  if (state.commands === "sandbox") {
    const file = buildFolderEnvFile(realTarget(ctx.root, ctx));
    const content = buildFolderEnvFileContent(state.path);
    // Erst daneben schreiben, dann umbenennen: ein gleichzeitig laufender Befehl liest nie eine halbe Datei
    const draft = `${file}.${process.pid}.neu`;
    try {
      if (ctx.readText(file) !== content) {
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(draft, content, { mode: 0o644 });
        renameSync(draft, file);
      }
    } catch (error) {
      try {
        rmSync(draft, { force: true });
      } catch {
        // Der Entwurf ließ sich nicht entfernen (etwa weil sein Ordner fehlt): nichts zu tun
      }
      log(`[Bauordner] Umgebung für Befehle nicht angelegt (${(error as NodeJS.ErrnoException).code ?? "Fehler"}); dieser Aufruf läuft ohne Befehle im Bauordner`);
      const files = buildFolderSettings({ ...state, commands: "files" }, ctx);
      return files ? { settings: JSON.stringify(files) } : null;
    }
    const settings = buildFolderSettings(state, ctx);
    return settings ? { settings: JSON.stringify(settings), shellEnvFile: file } : null;
  }
  const settings = buildFolderSettings(state, ctx);
  return settings ? { settings: JSON.stringify(settings) } : null;
}

// ---------------------------------------------------------------------------
// Laufender Prozess
// ---------------------------------------------------------------------------

/**
 * Stand im laufenden Prozess: Werte aus process.env (beim Start aus der .env
 * geladen), Projektordner ist der Arbeitsordner. Eine Änderung in der .env
 * gilt deshalb erst nach einem Neustart.
 */
export function currentBuildFolder(root: string = process.cwd(), env: Record<string, string | undefined> = process.env): BuildFolderState {
  const home = env.HOME || env.USERPROFILE || "";
  if (!home || env[BUILD_FOLDER_ENABLED]?.trim().toLowerCase() !== "true") return OFF(process.platform);
  return resolveBuildFolder(env, runtimeBuildFolderContext(home, root, env));
}

/** Liegt die .env woanders als der Arbeitsordner (GO_PROJECT_ROOT), ist auch dieser Ordner geschützt */
export function runtimeBuildFolderContext(home: string, root: string, env: Record<string, string | undefined> = process.env): BuildFolderContext {
  const other = env.GO_PROJECT_ROOT?.trim();
  return defaultBuildFolderContext({ home, root, ...(other && resolve(other) !== resolve(root) ? { alsoProtected: [other] } : {}) });
}

/**
 * Gilt der Bauordner für diesen Aufruf? Nicht für Agenten mit eigener
 * Werkzeugliste (die soll eng bleiben) und nur im Projektordner. Ob der
 * Aufrufer ihn überhaupt freigibt, prüft der Motor vorher (EngineRequest.buildFolder).
 */
export function buildFolderApplies(request: { cwd: string; allowedTools?: readonly string[] }, root: string = process.cwd()): boolean {
  return !request.allowedTools?.length && resolve(request.cwd) === resolve(root);
}

/** Schalter und Umgebung für einen Chat-Aufruf im Projektordner; null lässt den Aufruf unverändert */
export function chatBuildFolderCall(request: { cwd: string; allowedTools?: readonly string[] }): BuildFolderCall | null {
  if (process.env[BUILD_FOLDER_ENABLED]?.trim().toLowerCase() !== "true" || !buildFolderApplies(request)) return null;
  const home = process.env.HOME || process.env.USERPROFILE || "";
  if (!home) return null;
  const ctx = runtimeBuildFolderContext(home, request.cwd);
  try {
    return buildFolderCall(resolveBuildFolder(process.env, ctx), ctx);
  } catch (error) {
    // Lieber ein Aufruf ohne Bauordner als ein gescheiterter Turn
    console.error(`[Bauordner] Rechte nicht bestimmbar (${(error as NodeJS.ErrnoException).code ?? "Fehler"}); dieser Aufruf läuft ohne Bauordner`);
    return null;
  }
}

// ---------------------------------------------------------------------------
// Texte: Prompt, Prüfbericht, Status
// ---------------------------------------------------------------------------

/** Tag, mit dem der Agent eine Datei aus dem Bauordner in den Chat gibt */
export const BUILD_FILE_TAG_NAME = "DATEI";

/**
 * Abschnitt im Prompt: wo der Bauordner liegt, was dort geht und wie das
 * Ergebnis zum Nutzer kommt. Leer ohne gültigen Ordner.
 */
export function buildFolderPromptSection(state: BuildFolderState): string {
  if (!state.active || !state.path) return "";
  const lines = [
    "## BAUORDNER",
    `Für alles, was du für den Nutzer baust (Webseiten, kleine Programme, Dokumente), hast du einen eigenen Ordner: ${state.path}`,
    "- Lege je Vorhaben einen Unterordner mit einem kurzen Namen an und arbeite nur dort. Nimm immer absolute Pfade.",
    "- Dateien in diesem Ordner darfst du ohne Rückfrage lesen, anlegen und ändern (Read, Write, Edit). Frag also nicht nach Rechten, sondern baue.",
  ];
  if (state.commands === "sandbox") {
    lines.push(
      `- Befehle (Bash) laufen ohne Rückfrage in einer Sandbox. Schreiben geht nur im Bauordner. Der Ordner von ${BRAND.name} und der Rest des Home-Ordners sind für Befehle nicht lesbar. Beginne jeden Befehl mit \`cd <unterordner> && …\`, denn der Arbeitsordner wird nach jedem Befehl zurückgesetzt. Scheitert ein Befehl an der Sandbox, formuliere ihn einfacher (keine Klammergruppen); einen Weg an der Sandbox vorbei gibt es nicht.`,
      state.packages
        ? `- Netz aus Befehlen gibt es nur zu den Paketquellen npm und PyPI (${PACKAGE_REGISTRIES.join(", ")}). Andere Adressen sind nicht erreichbar.${state.platform === "darwin" ? " pip braucht hier den Schalter `--use-deprecated=legacy-certs`." : ""}`
        : "- Befehle haben kein Netz. Pakete lassen sich nicht nachladen; baue mit dem, was auf dem Rechner ist.",
    );
  } else if (state.commands === "own") {
    lines.push("- Befehle (Bash) laufen nach den Claude-Freigaben dieses Rechners, ohne Sandbox.");
  } else {
    lines.push("- Befehle (Bash) stehen im Bauordner nicht zur Verfügung. Baue mit Dateien, etwa eine Webseite aus HTML, CSS und JavaScript.");
  }
  lines.push(
    "- Außerhalb des Bauordners gilt alles wie bisher. Lege dort nichts ab. Keine Schlüssel oder Zugangsdaten im Bauordner, nichts ins Internet veröffentlichen.",
    `- Ergebnis zeigen: Schreibe für jede Datei, die der Nutzer bekommen soll, eine eigene Zeile \`[${BUILD_FILE_TAG_NAME}: <absoluter Pfad>]\` in deine Antwort (höchstens ${MAX_BUILD_FILES_PER_REPLY}). ${BRAND.name} schickt die Datei dann in den Chat; es gehen nur Dateien aus dem Bauordner. Baue eine kleine Webseite als eine einzige HTML-Datei mit eingebettetem CSS und JavaScript, damit sie sich direkt öffnen lässt.`,
  );
  return lines.join("\n");
}

/** Eine Zeile zum Stand: für den Prüfbericht (Abschnitt Rechte) und den Status der WebUI */
export interface BuildFolderLine {
  label: string;
  /** ok: gilt wie beschrieben; warn: Einschränkung, die man kennen sollte; off: ausgeschaltet */
  level: "ok" | "warn" | "off";
  text: string;
}

export const BUILD_FOLDER_LABEL = "Bauordner";

/**
 * Stand des Bauordners in Sätzen: Pfad, was Claude Code dort darf, ob die
 * Sandbox verfügbar ist, Netzstufe. sandboxAvailable: Ergebnis von
 * sandboxSupport; engineNote: Hinweis, wenn nicht Claude Code der Motor ist.
 */
export function describeBuildFolder(state: BuildFolderState, extra: { sandboxAvailable: boolean; engineNote?: string | null }): BuildFolderLine[] {
  const label = BUILD_FOLDER_LABEL;
  if (!state.enabled) return [{ label, level: "off", text: `Aus. Einschalten: \`${BRAND.cli} setup bauordner\`.` }];
  if (!state.active) return [{ label, level: "warn", text: `Eingeschaltet, gilt aber nicht: ${state.problem ?? "Ordner ungültig."}` }];
  const lines: BuildFolderLine[] = [{
    label,
    level: "ok",
    text: `${state.path}. Claude Code darf dort in Antworten im Gespräch Dateien lesen, anlegen und ändern, ohne Rückfrage. Ausgenommen: Agenten mit eigener Werkzeugliste, befragte Agenten, /board und Hintergrund-Jobs.`,
  }];
  if (state.commands === "sandbox") {
    lines.push({
      label: `${label}: Befehle`,
      level: "ok",
      text: `In der Sandbox von Claude Code (verfügbar). Schreiben nur im Bauordner, kein Lesen im Home-Ordner und im Ordner von ${BRAND.name}, kein zweiter Versuch ohne Sandbox; startet die Sandbox nicht, läuft kein Befehl.`,
    }, {
      label: `${label}: Netz`,
      level: "ok",
      text: state.packages ? "Aus Befehlen nur die Paketquellen npm und PyPI (Pakete nachladen: an)." : "Aus Befehlen kein Netz (Pakete nachladen: aus).",
    });
  } else if (state.commands === "own") {
    lines.push({
      label: `${label}: Befehle`,
      level: "ok",
      text: `Nach den eigenen Claude-Freigaben, ohne Sandbox. ${state.commandsReason} Die Sandbox gälte für alle Befehle und nähme diese Freigaben weg; ${BRAND.name} lässt sie deshalb aus (sie wäre hier ${extra.sandboxAvailable ? "verfügbar" : "nicht verfügbar"}).`,
    }, {
      label: `${label}: Netz`,
      level: "ok",
      text: "Nach den eigenen Claude-Freigaben; der Schalter „Pakete nachladen“ wirkt hier nicht.",
    });
  } else {
    lines.push({
      label: `${label}: Befehle`,
      // Ausdrücklich ausgeschaltet ist eine Entscheidung, eine fehlende Sandbox eine Einschränkung
      level: state.commandsOff ? "ok" : "warn",
      text: `Für Befehle gibt ${BRAND.name} im Bauordner nichts frei, nur für Dateien. ${state.commandsReason}`.trim(),
    });
  }
  if (extra.engineNote) lines.push({ label: `${label}: Motor`, level: "warn", text: extra.engineNote });
  return lines;
}

/** Hinweis, wenn der Standard-Motor nicht Claude Code ist */
export function buildFolderEngineText(engineLabel: string): string {
  return `Der Bauordner gilt in dieser Version nur mit Claude Code. Eingestellt ist ${engineLabel}: dort bleibt alles wie bisher.`;
}
