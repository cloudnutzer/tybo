/**
 * Issue #1061: Einrichtungsschritt „bauordner“ (src/setup/steps/bauordner.ts).
 *
 * Der Schritt lehnt Pfade im Projektordner ab. Der übliche Helfer legt das
 * Home unter dem Projektordner an, deshalb bekommt hier jeder Fall ein Home in
 * einem zweiten Temp-Ordner (mit realpathSync, unter macOS ist /tmp ein
 * Symlink). Das echte Home und ein echtes ~/tybo-projekte bleiben unberührt.
 *
 * Die Betriebsart hängt nie vom Rechner ab: Der Schritt fragt den echten
 * Rechner nach /usr/bin/sandbox-exec, also laufen alle Fälle mit
 * platform "linux" (nur Dateien), mit TYBO_BAUORDNER_BEFEHLE=aus, mit eigenen
 * Freigaben im Temp-Home oder mit ausdrücklich verlangter Sandbox und einer
 * Attrappe für bwrap und socat.
 *
 * Auch der Projektordner ist ein Wegwerf-Ordner, ohne .git: In einem
 * verlinkten Git-Arbeitsbaum liest die Suche nach eigenen Freigaben die
 * lokale Einstellungsdatei des Hauptklons mit. Mit dem echten Repo als
 * Projektordner hinge die Betriebsart daran, wo dieser Checkout liegt und was
 * sein Besitzer dort freigegeben hat. Den verlinkten Arbeitsbaum baut ein
 * Fall deshalb im Temp-Ordner nach.
 *
 * Nicht abschirmen lässt sich die verwaltete Einstellungsdatei von Claude Code
 * (unter platform "linux" /etc/claude-code/managed-settings.json): Der Schritt
 * liest sie vom echten Rechner. Gibt es sie dort mit Freigaben für Befehle,
 * sieht jeder Fall, der die Befehle weder ausschaltet noch die Sandbox
 * verlangt, „eigene Freigaben“.
 */

import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { readEnvFile } from "../src/lib/env-file";
import type { SetupContext } from "../src/setup/context";
import { fieldDefinitionProblems, resolveValues } from "../src/setup/model";
import { getStep } from "../src/setup/steps";
import { BUILD_FOLDER_FIELDS, buildFolderStep } from "../src/setup/steps/bauordner";
import { allText, backupsOf, cleanup, makeCtx } from "./setup-fixture";

const ENABLED = "TYBO_BAUORDNER";
const PATH = "TYBO_BAUORDNER_PFAD";
const PACKAGES = "TYBO_BAUORDNER_PAKETE";
const COMMANDS = "TYBO_BAUORDNER_BEFEHLE";

/** Auffälliger Ordnername: taucht er in einem Status auf, ist ein gespeicherter Wert durchgerutscht */
const FOLDER = "werkbank-7391";
const RESTART = "Gilt nach einem Neustart des Bots.";
const NOT_SET_UP = "Der Ordner ist nicht eingerichtet (es fehlt der Unterordner .tybo). Bitte `tybo setup bauordner` ausführen.";
const LINUX_NOTE = "Unter Linux ist die Sandbox in dieser Version nicht geprüft. Wer sie trotzdem will, setzt TYBO_BAUORDNER_BEFEHLE=sandbox.";
const OFF_NOTE = "Befehle sind ausgeschaltet (TYBO_BAUORDNER_BEFEHLE).";
const OWN_NOTE = "Gefunden: eigene Freigaben für Befehle (Nutzer).";
const FILES_ITEM = { label: "Dateien", ok: true, detail: "Claude Code darf im Bauordner Dateien lesen, anlegen und ändern, ohne Rückfrage." };
/** Zeile „Befehle“ im Status bei eigenen Freigaben, Wort für Wort; found: der Satz mit dem Fund */
const ownItem = (found: string) => ({
  label: "Befehle",
  ok: true,
  detail: `Ohne Sandbox, nach deinen eigenen Claude-Freigaben. ${found} tybo schaltet die Sandbox dann nicht ein, weil sie für alle Befehle gälte und deine Freigaben einschränken würde.`,
});
const ENGINE_NOTE = "Der Bauordner gilt in dieser Version nur mit Claude Code. Eingestellt ist Codex: dort bleibt alles wie bisher.";
/** Eigene Freigabe für Befehle in den Claude-Einstellungen des Nutzers */
const OWN_RIGHTS = JSON.stringify({ permissions: { allow: ["Bash(*)"] } });
const BASE_ENV = "# Kommentar bleibt\nUSER_NAME=Testperson\n";
/** Relativer Pfad, den es im Arbeitsordner sicher nicht gibt */
const RELATIVE = `bauordner-test-relativ-${process.pid}`;

// Alle Homes dieser Datei, außerhalb der Projektordner aus makeCtx
const homes = realpathSync(mkdtempSync(join(tmpdir(), "tybo-bo-heim-")));
afterAll(async () => {
  await cleanup();
  rmSync(homes, { recursive: true, force: true });
});

/** Anderer Standard-Motor: woher er kommt, wie der Fall ihn setzt, wie er im Hinweis heißt */
const OTHER_ENGINES: Array<[string, { settings?: string; extra?: string }, string]> = [
  ["config/settings.json", { settings: '{"engine":{"default":"codex"}}' }, "Codex"],
  ["TYBO_ENGINE in der .env", { extra: "TYBO_ENGINE=opencode\n" }, "OpenCode"],
];

let counter = 0;

interface Options {
  /** Inhalt der .env (ohne: keine Datei); als Funktion bekommt er das Temp-Home */
  env?: string | ((home: string) => string);
  settings?: string;
  platform?: NodeJS.Platform;
  which?: (cmd: string) => string | null;
}

/** Kontext mit Projektordner und Home in zwei getrennten Temp-Ordnern; Standard Linux, also nur Dateien */
async function stepCtx(options: Options = {}) {
  const home = join(homes, `h${++counter}`);
  mkdirSync(home);
  return makeCtx({
    env: typeof options.env === "function" ? options.env(home) : options.env,
    settings: options.settings,
    overrides: { home, platform: options.platform ?? "linux", ...(options.which ? { which: options.which } : {}) },
  });
}

/** Eingerichteter Bauordner <home>/werkbank-7391, von Hand angelegt, ohne den Schritt zu bemühen */
async function activeCtx(options: Omit<Options, "env"> & { extra?: string } = {}) {
  const ctx = await stepCtx({ ...options, env: home => `${ENABLED}=true\n${PATH}=${join(home, FOLDER)}\n${options.extra ?? ""}` });
  mkdirSync(join(ctx.home, FOLDER, ".tybo"), { recursive: true });
  return ctx;
}

function grantOwnRights(ctx: SetupContext) {
  mkdirSync(join(ctx.home, ".claude"), { recursive: true });
  writeFileSync(join(ctx.home, ".claude", "settings.json"), OWN_RIGHTS);
}

/**
 * Macht aus dem Projektordner einen verlinkten Git-Arbeitsbaum, wie `git worktree add` ihn anlegt,
 * und liefert den Hauptklon. Der liegt im Temp-Ordner, außerhalb von Projektordner und Home.
 */
function linkToMainClone(ctx: SetupContext): string {
  const clone = join(homes, `klon-${++counter}`);
  const own = join(clone, ".git", "worktrees", "baum");
  mkdirSync(own, { recursive: true });
  writeFileSync(join(own, "commondir"), "../..\n");
  writeFileSync(join(ctx.root, ".git"), `gitdir: ${own}\n`);
  return clone;
}

const apply = (ctx: SetupContext, values: Record<string, string>) => buildFolderStep.apply!(values, ctx);
const enable = (ctx: SetupContext, path: string, packages = "true") => apply(ctx, { [ENABLED]: "true", [PATH]: path, [PACKAGES]: packages });

/** Alles unter dir: Ordner, Dateien mit Inhalt, Symlinks mit Ziel (nicht verfolgt); leer, wenn es dir nicht gibt */
function snapshot(dir: string): string[] {
  const out: string[] = [];
  const walk = (at: string, rel: string) => {
    for (const entry of readdirSync(at, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const path = join(at, entry.name);
      const name = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink()) out.push(`${name} -> ${readlinkSync(path)}`);
      else if (entry.isDirectory()) {
        out.push(`${name}/`);
        walk(path, name);
      } else out.push(`${name}: ${readFileSync(path, "utf8")}`);
    }
  };
  if (existsSync(dir)) walk(dir, "");
  return out;
}

/** Kein gespeicherter Pfad im Status: weder die Eingabe noch der echte Pfad noch das Home */
function expectNoStoredPath(status: unknown, ctx: SetupContext) {
  const text = allText(status);
  expect(text).not.toContain(FOLDER);
  expect(text).not.toContain(ctx.home);
  expect(text).not.toContain(homes);
  expect(text).not.toContain("tybo-projekte");
}

// ---------------------------------------------------------------------------
// Felder
// ---------------------------------------------------------------------------

describe("Schritt bauordner: Felder", () => {
  test("optional, mit Schreiben, ohne Verbindungstest und ohne Ablauf", () => {
    expect(getStep("bauordner")).toBe(buildFolderStep);
    expect(buildFolderStep.id).toBe("bauordner");
    expect(buildFolderStep.title).toBe("Bauordner");
    expect(buildFolderStep.optional).toBe(true);
    expect(typeof buildFolderStep.apply).toBe("function");
    expect(buildFolderStep.test).toBeUndefined();
    expect(buildFolderStep.run).toBeUndefined();
    expect(buildFolderStep.fields).toBe(BUILD_FOLDER_FIELDS);
    expect(buildFolderStep.description).not.toContain("\u2014");
  });

  test("Namen, Art, Pflicht, Standard und Label", () => {
    expect(BUILD_FOLDER_FIELDS.map(f => ({ name: f.name, kind: f.kind, label: f.label, required: f.required, default: f.default }))).toEqual([
      { name: ENABLED, kind: "yesno", label: "Bauordner einschalten", required: true, default: undefined },
      { name: PATH, kind: "text", label: "Ordner", required: undefined, default: "~/tybo-projekte" },
      { name: PACKAGES, kind: "yesno", label: "Pakete nachladen", required: undefined, default: "true" },
    ]);
    expect(fieldDefinitionProblems(BUILD_FOLDER_FIELDS)).toEqual([]);
    for (const field of BUILD_FOLDER_FIELDS) {
      expect(field.help.trim().length).toBeGreaterThan(20);
      expect(field.help).not.toContain("\u2014");
      // Kein Feld ist geheim oder gilt nur für einen Lauf: alle drei stehen in der .env
      expect(field.transient).toBeUndefined();
    }
    // Die Variable für die Befehle ist kein Feld: sie steht nur von Hand in der .env
    expect(BUILD_FOLDER_FIELDS.some(f => f.name === COMMANDS)).toBe(false);
  });

  test("Ordner und Pakete sind nur sichtbar, wenn eingeschaltet", () => {
    const [enabled, path, packages] = BUILD_FOLDER_FIELDS;
    expect(enabled.visible).toBeUndefined();
    for (const field of [path, packages]) {
      expect(field.visible!({})).toBe(false);
      expect(field.visible!({ [ENABLED]: "false" })).toBe(false);
      expect(field.visible!({ [ENABLED]: "ja" })).toBe(false);
      expect(field.visible!({ [ENABLED]: "true" })).toBe(true);
      expect(field.visible!({ [ENABLED]: " TRUE " })).toBe(true);
    }
  });

  test("Vorschläge greifen nur bei Ja: so kommen sie aus Terminal und Browser beim Schritt an", () => {
    expect(resolveValues(BUILD_FOLDER_FIELDS, { [ENABLED]: "true" }, {})).toEqual({ [ENABLED]: "true", [PATH]: "~/tybo-projekte", [PACKAGES]: "true" });
    expect(resolveValues(BUILD_FOLDER_FIELDS, { [ENABLED]: "false" }, {})).toEqual({ [ENABLED]: "false" });
    expect(resolveValues(BUILD_FOLDER_FIELDS, {}, {})).toEqual({});
  });
});

// ---------------------------------------------------------------------------
// Status
// ---------------------------------------------------------------------------

describe("Schritt bauordner: Status", () => {
  test("ohne Einträge: fehlt, Bauordner ist aus", async () => {
    for (const env of [undefined, BASE_ENV]) {
      const status = await buildFolderStep.status(await stepCtx({ env }));
      expect(status).toEqual({
        state: "fehlt",
        detail: "Bauordner ist aus.",
        fields: [{ name: ENABLED, set: false }, { name: PATH, set: false }, { name: PACKAGES, set: false }],
      });
    }
  });

  test("ausgeschaltet mit übrig gebliebenem Pfad: fehlt, nur gesetzt oder nicht", async () => {
    const ctx = await stepCtx({ env: home => `${ENABLED}=false\n${PATH}=${join(home, FOLDER)}\n${PACKAGES}=true\n` });
    mkdirSync(join(ctx.home, FOLDER, ".tybo"), { recursive: true });
    const status = await buildFolderStep.status(ctx);
    expect(status).toEqual({
      state: "fehlt",
      detail: "Bauordner ist aus.",
      fields: [{ name: ENABLED, set: true }, { name: PATH, set: true }, { name: PACKAGES, set: true }],
    });
    expectNoStoredPath(status, ctx);
  });

  test("eingeschaltet, aber Ordner ohne Unterordner .tybo: teilweise mit Begründung", async () => {
    for (const prepare of ["Ordner fehlt", "Ordner ohne .tybo"]) {
      const ctx = await stepCtx({ env: home => `${ENABLED}=true\n${PATH}=${join(home, FOLDER)}\n` });
      if (prepare === "Ordner ohne .tybo") mkdirSync(join(ctx.home, FOLDER));
      const status = await buildFolderStep.status(ctx);
      expect(status.state).toBe("teilweise");
      expect(status.detail).toBe(`Bauordner ist eingeschaltet, gilt aber nicht: ${NOT_SET_UP}`);
      expect(status.items).toBeUndefined();
      expect(status.fields).toEqual([{ name: ENABLED, set: true }, { name: PATH, set: true }, { name: PACKAGES, set: false }]);
      expectNoStoredPath(status, ctx);
      // Der Status legt nichts an
      expect(existsSync(join(ctx.home, FOLDER, ".tybo"))).toBe(false);
    }
  });

  test("eingeschaltet ohne Pfad: der Vorschlag ~/tybo-projekte im Temp-Home zählt, auch er braucht .tybo", async () => {
    const ctx = await stepCtx({ env: `${ENABLED}=true\n` });
    expect((await buildFolderStep.status(ctx)).state).toBe("teilweise");
    expect(existsSync(join(ctx.home, "tybo-projekte"))).toBe(false);
    mkdirSync(join(ctx.home, "tybo-projekte", ".tybo"), { recursive: true });
    expect((await buildFolderStep.status(ctx)).state).toBe("erledigt");
  });

  test("eingeschaltet mit einem Pfad im Projektordner: teilweise, der Grund nennt den Pfad nicht", async () => {
    const ctx = await stepCtx();
    // Auch ein von Hand angelegtes .tybo macht den Ordner nicht gültig
    mkdirSync(join(ctx.root, FOLDER, ".tybo"), { recursive: true });
    writeFileSync(ctx.envPath, `${ENABLED}=true\n${PATH}=${join(ctx.root, FOLDER)}\n`);
    const status = await buildFolderStep.status(ctx);
    expect(status.state).toBe("teilweise");
    expect(status.detail).toBe("Bauordner ist eingeschaltet, gilt aber nicht: Der Bauordner darf nicht der Ordner von tybo sein, nicht darin und nicht darüber liegen.");
    expect(allText(status)).not.toContain(FOLDER);
    expect(allText(status)).not.toContain(ctx.root);
  });

  test("aktiv unter Linux: erledigt, nur Dateien, keine Zeile zum Netz", async () => {
    const ctx = await activeCtx();
    const status = await buildFolderStep.status(ctx);
    expect(status.state).toBe("erledigt");
    expect(status.detail).toBe("Bauordner ist an: nur Dateien.");
    expect(status.fields).toEqual([{ name: ENABLED, set: true }, { name: PATH, set: true }, { name: PACKAGES, set: false }]);
    expect(status.items).toEqual([
      { label: "Dateien", ok: true, detail: "Claude Code darf im Bauordner Dateien lesen, anlegen und ändern, ohne Rückfrage." },
      { label: "Befehle", ok: false, optional: true, detail: `Dafür gibt tybo im Bauordner nichts frei. ${LINUX_NOTE} Webseiten aus HTML, CSS und JavaScript entstehen auch so.` },
    ]);
    expectNoStoredPath(status, ctx);
  });

  // Neben „aus“ schalten auch die üblichen Wörter für Nein die Befehle ab
  test.each(["aus", "false", "nein", "no", "off", "0"])("aktiv mit TYBO_BAUORDNER_BEFEHLE=%s: nur Dateien, ausdrücklich", async value => {
    // Auch unter macOS: ausgeschaltete Befehle fragen den Rechner nicht nach der Sandbox
    for (const platform of ["linux", "darwin"] as const) {
      const ctx = await activeCtx({ platform, extra: `${COMMANDS}=${value}\n` });
      const status = await buildFolderStep.status(ctx);
      expect(status.state).toBe("erledigt");
      expect(status.detail).toBe("Bauordner ist an: nur Dateien.");
      expect(status.items!.map(item => item.label)).toEqual(["Dateien", "Befehle"]);
      // Der Grund nennt die Schreibweise „aus“, mit welchem der Wörter auch immer ausgeschaltet wurde
      expect(status.items![1]).toEqual({ label: "Befehle", ok: false, optional: true, detail: `Dafür gibt tybo im Bauordner nichts frei. ${OFF_NOTE} Webseiten aus HTML, CSS und JavaScript entstehen auch so.` });
      expectNoStoredPath(status, ctx);
    }
  });

  test("andere Werte für TYBO_BAUORDNER_BEFEHLE schalten nichts aus: es gilt, was ohne den Wert gälte", async () => {
    for (const value of ["auto", "ja", "true", "1", "an", "ausgeschaltet"]) {
      const status = await buildFolderStep.status(await activeCtx({ extra: `${COMMANDS}=${value}\n` }));
      expect(status.detail).toBe("Bauordner ist an: nur Dateien.");
      // Unter Linux ebenfalls nur Dateien, aber aus einem anderen Grund: nicht ausgeschaltet, sondern nicht geprüft
      expect(status.items![1].detail).toBe(`Dafür gibt tybo im Bauordner nichts frei. ${LINUX_NOTE} Webseiten aus HTML, CSS und JavaScript entstehen auch so.`);
    }
  });

  test("aktiv unter Windows: nur Dateien", async () => {
    const status = await buildFolderStep.status(await activeCtx({ platform: "win32" }));
    expect(status.state).toBe("erledigt");
    expect(status.detail).toBe("Bauordner ist an: nur Dateien.");
    expect(status.items!.map(item => item.label)).toEqual(["Dateien", "Befehle"]);
    expect(status.items![1].detail).toContain("Auf diesem System hat Claude Code keine Sandbox.");
  });

  test("aktiv mit eigenen Claude-Freigaben: Befehle danach, ohne Sandbox und ohne Zeile zum Netz", async () => {
    const ctx = await activeCtx();
    grantOwnRights(ctx);
    const status = await buildFolderStep.status(ctx);
    expect(status.state).toBe("erledigt");
    expect(status.detail).toBe("Bauordner ist an: Dateien; Befehle nach deinen eigenen Claude-Freigaben.");
    // Zwei Zeilen, keine zum Netz. Die zweite Wort für Wort: was gilt, was gefunden wurde und warum die Sandbox dann aus bleibt
    expect(status.items).toEqual([FILES_ITEM, ownItem(OWN_NOTE)]);
    expect(status.items![1].optional).toBeUndefined();
    expectNoStoredPath(status, ctx);
  });

  test("verlinkter Git-Arbeitsbaum: die lokale Datei des Hauptklons zählt mit und wird als „Hauptklon (lokal)“ genannt", async () => {
    const ctx = await activeCtx();
    const clone = linkToMainClone(ctx);
    mkdirSync(join(clone, ".claude"));
    // Die gewöhnliche Einstellungsdatei des Hauptklons liest Claude Code im Arbeitsbaum nicht mit
    writeFileSync(join(clone, ".claude", "settings.json"), OWN_RIGHTS);
    expect((await buildFolderStep.status(ctx)).detail).toBe("Bauordner ist an: nur Dateien.");

    writeFileSync(join(clone, ".claude", "settings.local.json"), OWN_RIGHTS);
    const status = await buildFolderStep.status(ctx);
    expect(status.state).toBe("erledigt");
    expect(status.detail).toBe("Bauordner ist an: Dateien; Befehle nach deinen eigenen Claude-Freigaben.");
    expect(status.items).toEqual([FILES_ITEM, ownItem("Gefunden: eigene Freigaben für Befehle (Hauptklon (lokal)).")]);
    // Wo der Hauptklon liegt, steht nirgends (er liegt unter demselben Temp-Ordner wie die Homes)
    expectNoStoredPath(status, ctx);
    // Gelesen, nicht geändert
    expect(snapshot(join(clone, ".claude"))).toEqual([`settings.json: ${OWN_RIGHTS}`, `settings.local.json: ${OWN_RIGHTS}`]);
  });

  test("gewöhnlicher Klon mit .git als Ordner: kein Hauptklon, es zählen weiter Projekt und Nutzer", async () => {
    const ctx = await activeCtx();
    mkdirSync(join(ctx.root, ".git"));
    const status = await buildFolderStep.status(ctx);
    expect(status.state).toBe("erledigt");
    expect(status.detail).toBe("Bauordner ist an: nur Dateien.");
    expect(status.items).toEqual([
      FILES_ITEM,
      { label: "Befehle", ok: false, optional: true, detail: `Dafür gibt tybo im Bauordner nichts frei. ${LINUX_NOTE} Webseiten aus HTML, CSS und JavaScript entstehen auch so.` },
    ]);
    grantOwnRights(ctx);
    expect((await buildFolderStep.status(ctx)).items).toEqual([FILES_ITEM, ownItem(OWN_NOTE)]);
  });

  test.each([
    ["true", "Nur die Paketquellen npm und PyPI."],
    ["false", "Kein Netz."],
  ])("aktiv mit ausdrücklicher Sandbox (Pakete %s): Zeile „Netz aus Befehlen“", async (packages, network) => {
    const asked: string[] = [];
    const ctx = await activeCtx({
      extra: `${PACKAGES}=${packages}\n${COMMANDS}=sandbox\n`,
      which: cmd => {
        asked.push(cmd);
        return `/usr/bin/${cmd}`;
      },
    });
    // Eigene Freigaben ändern daran nichts: die Sandbox ist ausdrücklich verlangt
    grantOwnRights(ctx);
    const status = await buildFolderStep.status(ctx);
    expect(status.state).toBe("erledigt");
    expect(status.detail).toBe("Bauordner ist an: Dateien und Befehle in der Sandbox.");
    expect(status.items!.map(item => item.label)).toEqual(["Dateien", "Befehle", "Netz aus Befehlen"]);
    expect(status.items!.every(item => item.ok)).toBe(true);
    expect(status.items![1].detail).toStartWith("In der Sandbox von Claude Code: schreiben nur im Bauordner");
    expect(status.items![2].detail).toBe(network);
    expect([...new Set(asked)].sort()).toEqual(["bwrap", "socat"]);
    expectNoStoredPath(status, ctx);
  });

  test("ausdrückliche Sandbox ohne bubblewrap und socat: nur Dateien, mit dem Grund", async () => {
    const status = await buildFolderStep.status(await activeCtx({ extra: `${COMMANDS}=sandbox\n`, which: () => null }));
    expect(status.detail).toBe("Bauordner ist an: nur Dateien.");
    expect(status.items!.map(item => item.label)).toEqual(["Dateien", "Befehle"]);
    expect(status.items![1].detail).toContain("Für die Sandbox fehlt: bubblewrap und socat.");
  });

  test.each(OTHER_ENGINES)("anderer Standard-Motor (%s): zusätzliche Zeile „Motor“", async (_source, options, label) => {
    const ctx = await activeCtx(options);
    const status = await buildFolderStep.status(ctx);
    expect(status.state).toBe("erledigt");
    expect(status.items!.map(item => item.label)).toEqual(["Dateien", "Befehle", "Motor"]);
    expect(status.items![2]).toEqual({ label: "Motor", ok: false, optional: true, detail: ENGINE_NOTE.replace("Codex", label) });
    expectNoStoredPath(status, ctx);
    // Mit Claude Code als Standard gibt es die Zeile nicht
    const claude = await buildFolderStep.status(await activeCtx({ settings: '{"engine":{"default":"claude"}}' }));
    expect(claude.items!.some(item => item.label === "Motor")).toBe(false);
  });

  test("der Status startet keinen Befehl, fragt keinen Anbieter und schreibt nichts", async () => {
    const ctx = await activeCtx({ settings: '{"engine":{"default":"codex"}}' });
    grantOwnRights(ctx);
    const before = { home: snapshot(ctx.home), root: snapshot(ctx.root) };
    await buildFolderStep.status(ctx);
    expect(ctx.run.calls).toEqual([]);
    expect(ctx.providers.calls).toEqual([]);
    expect(snapshot(ctx.home)).toEqual(before.home);
    expect(snapshot(ctx.root)).toEqual(before.root);
  });
});

// ---------------------------------------------------------------------------
// Einschalten
// ---------------------------------------------------------------------------

describe("Schritt bauordner: einschalten", () => {
  test("frischer Pfad: legt .tybo an, schreibt die drei Werte, Meldung endet mit dem Neustart-Hinweis", async () => {
    const ctx = await stepCtx({ env: BASE_ENV });
    const path = join(ctx.home, FOLDER);
    const result = await enable(ctx, path);
    expect(result.ok).toBe(true);
    expect(result.changed).toEqual([ENABLED, PATH, PACKAGES]);
    expect(result.message).toStartWith("Gespeichert. Der Bauordner ist angelegt.");
    expect(result.message).toEndWith(RESTART);
    // Weder die Meldung noch die Liste der Änderungen nennen den Pfad
    expect(allText(result)).not.toContain(FOLDER);
    expect(allText(result)).not.toContain(ctx.home);

    // Im Bauordner entsteht nur der Unterordner .tybo
    expect(readdirSync(path)).toEqual([".tybo"]);
    const env = await readEnvFile(ctx.envPath);
    expect(env[ENABLED]).toBe("true");
    expect(env[PATH]).toBe(path);
    expect(env[PACKAGES]).toBe("true");
    expect(env.USER_NAME).toBe("Testperson");
    expect(await readFile(ctx.envPath, "utf8")).toStartWith(BASE_ENV);
    // Die Variable für die Befehle setzt der Schritt nie
    expect(env[COMMANDS]).toBeUndefined();

    const status = await buildFolderStep.status(ctx);
    expect(status.state).toBe("erledigt");
    expect(status.fields).toEqual([{ name: ENABLED, set: true }, { name: PATH, set: true }, { name: PACKAGES, set: true }]);
    expect(ctx.run.calls).toEqual([]);
    expect(ctx.providers.calls).toEqual([]);
  });

  test("ohne vorhandene .env, mit tieferem Pfad und Pakete Nein", async () => {
    const ctx = await stepCtx();
    const path = join(ctx.home, "bauen", "heute", FOLDER);
    const result = await enable(ctx, path, "false");
    expect(result.ok).toBe(true);
    expect(result.message).toEndWith(RESTART);
    expect(existsSync(join(path, ".tybo"))).toBe(true);
    expect(await readEnvFile(ctx.envPath)).toEqual({ [ENABLED]: "true", [PATH]: path, [PACKAGES]: "false" });
  });

  test("Pfad mit ~/: die Eingabe steht unverändert in der .env, der Ordner entsteht im Temp-Home", async () => {
    const ctx = await stepCtx();
    const result = await enable(ctx, `~/${FOLDER}`);
    expect(result.ok).toBe(true);
    expect(existsSync(join(ctx.home, FOLDER, ".tybo"))).toBe(true);
    expect((await readEnvFile(ctx.envPath))[PATH]).toBe(`~/${FOLDER}`);
    expect((await buildFolderStep.status(ctx)).state).toBe("erledigt");
  });

  test("ohne eingegebenen Pfad: ~/tybo-projekte im Temp-Home, nie im echten Home, und der Pfad steht in der .env", async () => {
    // Nur ansehen, nie anlegen: der Ordner des echten Nutzers bleibt, wie er ist
    const realDefault = join(homedir(), "tybo-projekte");
    const realBefore = existsSync(realDefault);
    const ctx = await stepCtx({ env: BASE_ENV });
    const result = await apply(ctx, { [ENABLED]: "true" });
    expect(result.ok).toBe(true);
    // Eingegeben ist nur der Schalter; die beiden Vorschläge trägt der Schritt selbst nach
    expect(result.changed).toEqual([ENABLED, PATH, PACKAGES]);
    expect(result.message).toEndWith(RESTART);
    expect(readdirSync(join(ctx.home, "tybo-projekte"))).toEqual([".tybo"]);
    expect(await readEnvFile(ctx.envPath)).toEqual({ USER_NAME: "Testperson", [ENABLED]: "true", [PATH]: "~/tybo-projekte", [PACKAGES]: "true" });
    expect(existsSync(realDefault)).toBe(realBefore);
    expect((await buildFolderStep.status(ctx)).state).toBe("erledigt");
  });

  test("mit den Vorschlägen wie aus Terminal und Browser: alle drei Werte stehen in der .env", async () => {
    const ctx = await stepCtx();
    const result = await apply(ctx, resolveValues(BUILD_FOLDER_FIELDS, { [ENABLED]: "true" }, {}));
    expect(result.ok).toBe(true);
    expect(result.changed).toEqual([ENABLED, PATH, PACKAGES]);
    expect(await readEnvFile(ctx.envPath)).toEqual({ [ENABLED]: "true", [PATH]: "~/tybo-projekte", [PACKAGES]: "true" });
    expect(existsSync(join(ctx.home, "tybo-projekte", ".tybo"))).toBe(true);
  });

  test("ein leerer vorhandener Ordner geht, auch mit .DS_Store", async () => {
    const ctx = await stepCtx();
    mkdirSync(join(ctx.home, "leer"));
    expect((await enable(ctx, join(ctx.home, "leer"))).ok).toBe(true);
    expect(existsSync(join(ctx.home, "leer", ".tybo"))).toBe(true);
    mkdirSync(join(ctx.home, "finder"));
    writeFileSync(join(ctx.home, "finder", ".DS_Store"), "");
    expect((await enable(ctx, join(ctx.home, "finder"))).ok).toBe(true);
    expect(existsSync(join(ctx.home, "finder", ".tybo"))).toBe(true);
  });

  test("erneutes Einrichten auf einem bestehenden Bauordner mit Dateien geht", async () => {
    const ctx = await stepCtx();
    const path = join(ctx.home, FOLDER);
    expect((await enable(ctx, path)).ok).toBe(true);
    mkdirSync(join(path, "seite"));
    writeFileSync(join(path, "seite", "index.html"), "<h1>Hallo</h1>");
    writeFileSync(join(path, "notiz.txt"), "bleibt");
    const before = snapshot(path);

    // Mit denselben Eingaben
    const again = await enable(ctx, path);
    expect(again.ok).toBe(true);
    expect(again.changed).toEqual([]);
    expect(again.message).toContain("Der Bauordner ist angelegt.");
    expect(again.message).toEndWith(RESTART);
    // Mit leeren Feldern: der gespeicherte Pfad bleibt, der Vorschlag wird nicht angelegt
    const emptyInputs: Array<Record<string, string>> = [{ [ENABLED]: "true" }, {}];
    for (const values of emptyInputs) {
      const kept = await apply(ctx, values);
      expect(kept.ok).toBe(true);
      expect(kept.changed).toEqual([]);
    }
    expect(snapshot(path)).toEqual(before);
    expect((await readEnvFile(ctx.envPath))[PATH]).toBe(path);
    expect(existsSync(join(ctx.home, "tybo-projekte"))).toBe(false);
    expect((await buildFolderStep.status(ctx)).state).toBe("erledigt");
  });

  test("eingeschaltet ohne .tybo: erneutes Einrichten mit leeren Feldern legt den Unterordner an", async () => {
    const ctx = await stepCtx({ env: home => `${ENABLED}=true\n${PATH}=${join(home, FOLDER)}\n` });
    expect((await buildFolderStep.status(ctx)).state).toBe("teilweise");
    expect((await apply(ctx, { [ENABLED]: "true" })).ok).toBe(true);
    expect(existsSync(join(ctx.home, FOLDER, ".tybo"))).toBe(true);
    expect((await buildFolderStep.status(ctx)).state).toBe("erledigt");
  });

  test("Pflichtfeld: ohne Antwort auf „Bauordner einschalten“ wird nichts geschrieben", async () => {
    const ctx = await stepCtx({ env: BASE_ENV });
    const result = await apply(ctx, { [PATH]: join(ctx.home, FOLDER) });
    expect(result).toEqual({ ok: false, message: "Bauordner einschalten fehlt", changed: [] });
    expect(await readFile(ctx.envPath, "utf8")).toBe(BASE_ENV);
    expect(snapshot(ctx.home)).toEqual([]);
    const invalid = await apply(ctx, { [ENABLED]: "vielleicht" });
    expect(invalid.ok).toBe(false);
    expect(invalid.message).toBe("Bauordner einschalten: bitte ja oder nein");
    expect(await readFile(ctx.envPath, "utf8")).toBe(BASE_ENV);
  });
});

// ---------------------------------------------------------------------------
// Pakete nachladen
// ---------------------------------------------------------------------------

/** Die Zeilen der Datei, die TYBO_BAUORDNER_PAKETE setzen: genau eine oder keine */
async function packageLines(ctx: SetupContext): Promise<string[]> {
  return (await readFile(ctx.envPath, "utf8")).split("\n").filter(line => line.startsWith(`${PACKAGES}=`));
}

describe("Schritt bauordner: der Vorschlag für „Pakete nachladen“", () => {
  // Zur Laufzeit zählt nur ein eingetragenes true: ohne die Zeile gälte das vorgeschlagene Ja als Nein
  const MISSING: Array<[string, string, Record<string, string>]> = [
    ["keine Zeile in der .env, kein Feld", BASE_ENV, {}],
    ["leeres Feld", BASE_ENV, { [PACKAGES]: "" }],
    ["Feld nur mit Leerzeichen", BASE_ENV, { [PACKAGES]: "  " }],
    ["leere Zeile in der .env", `${BASE_ENV}${PACKAGES}=\n`, {}],
  ];
  test.each(MISSING)("weder eingegeben noch gespeichert (%s): beim Einschalten kommt der Vorschlag true in die .env", async (_name, content, entered) => {
    const ctx = await stepCtx({ env: content });
    const path = join(ctx.home, FOLDER);
    const result = await apply(ctx, { [ENABLED]: "true", [PATH]: path, ...entered });
    expect(result.ok).toBe(true);
    // Hinter den eingegebenen Werten, in der Liste der Änderungen wie in der Datei
    expect(result.changed).toEqual([ENABLED, PATH, PACKAGES]);
    expect(await readEnvFile(ctx.envPath)).toEqual({ USER_NAME: "Testperson", [ENABLED]: "true", [PATH]: path, [PACKAGES]: "true" });
    expect(await packageLines(ctx)).toEqual([`${PACKAGES}=true`]);
    expect((await buildFolderStep.status(ctx)).fields).toEqual([{ name: ENABLED, set: true }, { name: PATH, set: true }, { name: PACKAGES, set: true }]);
  });

  test("eingegeben: ein Nein bleibt ein Nein, beim ersten Einschalten und gegen ein gespeichertes Ja", async () => {
    const fresh = await stepCtx({ env: BASE_ENV });
    const first = await apply(fresh, { [ENABLED]: "true", [PATH]: join(fresh.home, FOLDER), [PACKAGES]: "false" });
    expect(first.ok).toBe(true);
    expect(first.changed).toEqual([ENABLED, PATH, PACKAGES]);
    // Genau eine Zeile: der Vorschlag kommt nicht als zweite dazu
    expect(await packageLines(fresh)).toEqual([`${PACKAGES}=false`]);

    const stored = await activeCtx({ extra: `${PACKAGES}=true\n` });
    const second = await apply(stored, { [ENABLED]: "true", [PACKAGES]: "false" });
    expect(second.ok).toBe(true);
    expect(second.changed).toEqual([PACKAGES]);
    expect(await packageLines(stored)).toEqual([`${PACKAGES}=false`]);
  });

  test.each(["false", "true"])("schon in der .env (%s): der Wert bleibt unangetastet und zählt nicht zu den Änderungen", async stored => {
    // Beim ersten Einschalten
    const fresh = await stepCtx({ env: `${BASE_ENV}${PACKAGES}=${stored}\n` });
    const first = await apply(fresh, { [ENABLED]: "true", [PATH]: join(fresh.home, FOLDER) });
    expect(first.ok).toBe(true);
    expect(first.changed).toEqual([ENABLED, PATH]);
    expect(await readFile(fresh.envPath, "utf8")).toStartWith(`${BASE_ENV}${PACKAGES}=${stored}\n`);
    expect(await packageLines(fresh)).toEqual([`${PACKAGES}=${stored}`]);

    // Beim erneuten Einrichten, mit leeren Feldern und mit den Vorschlägen, wie Terminal und Browser sie mitschicken
    const active = await activeCtx({ extra: `${PACKAGES}=${stored}\n` });
    const content = await readFile(active.envPath, "utf8");
    const existing = await readEnvFile(active.envPath);
    const inputs: Array<Record<string, string>> = [{}, { [ENABLED]: "true" }, resolveValues(BUILD_FOLDER_FIELDS, { [ENABLED]: "true" }, existing)];
    // Für einen gespeicherten Wert gibt es keinen Vorschlag
    expect(inputs[2]).toEqual({ [ENABLED]: "true" });
    for (const values of inputs) {
      const again = await apply(active, values);
      expect(again.ok).toBe(true);
      expect(again.changed).toEqual([]);
      expect(await readFile(active.envPath, "utf8")).toBe(content);
    }
    expect(await backupsOf(active)).toEqual([]);
  });

  test("erneutes Einrichten ohne Zeile für die Pakete: nur sie kommt dazu, Schalter und Pfad bleiben", async () => {
    const ctx = await activeCtx();
    const before = await readFile(ctx.envPath, "utf8");
    const result = await apply(ctx, { [ENABLED]: "true" });
    expect(result.ok).toBe(true);
    expect(result.changed).toEqual([PACKAGES]);
    const after = await readFile(ctx.envPath, "utf8");
    expect(after).toStartWith(before);
    expect(await readEnvFile(ctx.envPath)).toEqual({ [ENABLED]: "true", [PATH]: join(ctx.home, FOLDER), [PACKAGES]: "true" });
    // Danach steht sie da: ein weiteres Mal ändert nichts
    expect((await apply(ctx, { [ENABLED]: "true" })).changed).toEqual([]);
    expect(await readFile(ctx.envPath, "utf8")).toBe(after);
  });

  test("beim Ausschalten wird nichts nachgetragen, weder die Pakete noch der Pfad", async () => {
    // Auf leerer Konfiguration
    const empty = await stepCtx({ env: BASE_ENV });
    expect((await apply(empty, { [ENABLED]: "false" })).changed).toEqual([ENABLED]);
    expect(await readEnvFile(empty.envPath)).toEqual({ USER_NAME: "Testperson", [ENABLED]: "false" });
    expect(snapshot(empty.home)).toEqual([]);

    // Auf einer eingeschalteten ohne Zeile für die Pakete, auch mit einem mitgeschickten Ja
    const sent: Array<Record<string, string>> = [{}, { [PACKAGES]: "true" }];
    for (const entered of sent) {
      const active = await activeCtx();
      const result = await apply(active, { [ENABLED]: "false", ...entered });
      expect(result).toEqual({
        ok: true,
        message: "Gespeichert. Der Bauordner ist aus. Ein vorhandener Ordner und seine Dateien bleiben liegen.",
        changed: [ENABLED],
      });
      expect(await readEnvFile(active.envPath)).toEqual({ [ENABLED]: "false", [PATH]: join(active.home, FOLDER) });
      expect(await packageLines(active)).toEqual([]);
    }
  });

  // Die Meldung nach dem Einschalten nennt die Pakete nicht; was gilt, zeigt die Zeile zum Netz im Sandbox-Betrieb
  const EFFECT: Array<[string, string, Record<string, string>, string]> = [
    ["nicht eingegeben, nicht gespeichert", "", {}, "Nur die Paketquellen npm und PyPI."],
    ["Nein eingegeben", "", { [PACKAGES]: "false" }, "Kein Netz."],
    ["Nein gespeichert, nichts eingegeben", `${PACKAGES}=false\n`, {}, "Kein Netz."],
    ["Ja gespeichert, Nein eingegeben", `${PACKAGES}=true\n`, { [PACKAGES]: "false" }, "Kein Netz."],
  ];
  test.each(EFFECT)("Wirkung im Sandbox-Betrieb (%s): die Zeile „Netz aus Befehlen“ folgt dem Wert, der danach in der .env steht", async (_name, stored, entered, network) => {
    const ctx = await stepCtx({ env: `${COMMANDS}=sandbox\n${stored}`, which: cmd => `/usr/bin/${cmd}` });
    const result = await apply(ctx, { [ENABLED]: "true", [PATH]: `~/${FOLDER}`, ...entered });
    expect(result.ok).toBe(true);
    expect(result.message).toBe(`Gespeichert. Der Bauordner ist angelegt. Befehle laufen dort in der Sandbox. ${RESTART}`);
    const status = await buildFolderStep.status(ctx);
    expect(status.detail).toBe("Bauordner ist an: Dateien und Befehle in der Sandbox.");
    expect(status.items!.map(item => item.label)).toEqual(["Dateien", "Befehle", "Netz aus Befehlen"]);
    expect(status.items![2]).toEqual({ label: "Netz aus Befehlen", ok: true, detail: network });
  });
});

// ---------------------------------------------------------------------------
// Abgelehnte Pfade
// ---------------------------------------------------------------------------

interface Rejected {
  name: string;
  /** Eingabe für den Pfad; legt vorher an, was der Fall im Temp-Ordner braucht */
  path(ctx: SetupContext): string;
  /** Teil der Begründung */
  reason: string;
}

const FILES_REASON = "enthält schon Dateien";
const HOME_REASON = "Der Bauordner darf nicht dein Home-Ordner sein und nicht darüber liegen.";
const ROOT_REASON = "Der Bauordner darf nicht der Ordner von tybo sein, nicht darin und nicht darüber liegen.";
const HIDDEN_REASON = "Der Bauordner darf nicht in einem versteckten Ordner oder in Library liegen";
const CHARS_REASON = "Der Pfad enthält Zeichen mit Sonderbedeutung";

const REJECTED: Rejected[] = [
  {
    name: "vorhandener Ordner mit Dateien",
    path: ctx => {
      mkdirSync(join(ctx.home, "dokumente"));
      writeFileSync(join(ctx.home, "dokumente", "brief.txt"), "privat");
      return join(ctx.home, "dokumente");
    },
    reason: FILES_REASON,
  },
  { name: "das Home selbst", path: ctx => ctx.home, reason: HOME_REASON },
  { name: "das Home als ~", path: () => "~", reason: HOME_REASON },
  { name: "der Ordner über dem Home", path: ctx => dirname(ctx.home), reason: HOME_REASON },
  { name: "der Projektordner", path: ctx => ctx.root, reason: ROOT_REASON },
  { name: "ein Ordner im Projektordner", path: ctx => join(ctx.root, "bau"), reason: ROOT_REASON },
  {
    name: "ein Symlink im Home, der in den Projektordner zeigt",
    path: ctx => {
      symlinkSync(ctx.root, join(ctx.home, "verweis"));
      return "~/verweis/bau";
    },
    reason: ROOT_REASON,
  },
  { name: "ein versteckter Ordner im Home", path: () => "~/.bau", reason: HIDDEN_REASON },
  { name: "ein Ordner in einem versteckten Ordner", path: () => "~/.config/bau", reason: HIDDEN_REASON },
  { name: "~/Library/x", path: () => "~/Library/x", reason: HIDDEN_REASON },
  { name: "ein Pfad mit $", path: () => "~/bau$ordner", reason: CHARS_REASON },
  { name: "ein Pfad mit *", path: () => "~/bau*", reason: CHARS_REASON },
  { name: "ein Pfad mit Anführungszeichen", path: ctx => join(ctx.home, 'bau"ordner'), reason: CHARS_REASON },
  { name: "ein relativer Pfad", path: () => RELATIVE, reason: "Der Pfad muss absolut sein oder mit ~/ beginnen." },
  {
    name: "eine Datei statt eines Ordners",
    path: ctx => {
      writeFileSync(join(ctx.home, "datei.txt"), "kein Ordner");
      return "~/datei.txt";
    },
    reason: "Unter diesem Pfad liegt eine Datei, kein Ordner.",
  },
];

/** Die Begründung nennt den Pfad nicht; bei ~/… zählt der Teil dahinter */
function expectPathNotNamed(text: string, input: string, ctx: SetupContext) {
  const shown = input.startsWith("~/") ? input.slice(2) : input;
  if (shown.length > 1) expect(text).not.toContain(shown);
  expect(text).not.toContain(ctx.home);
  expect(text).not.toContain(ctx.root);
}

describe("Schritt bauordner: abgelehnte Pfade", () => {
  test.each(REJECTED.map((entry): [string, Rejected] => [entry.name, entry]))("apply lehnt ab: %s", async (_name, entry) => {
    const ctx = await stepCtx({ env: BASE_ENV });
    const input = entry.path(ctx);
    const before = { home: snapshot(ctx.home), root: snapshot(ctx.root) };
    try {
      const result = await enable(ctx, input);
      expect(result.ok).toBe(false);
      expect(result.changed).toEqual([]);
      expect(result.message).toContain(entry.reason);
      expect(result.message).toEndWith("Nichts wurde geändert.");
      expectPathNotNamed(result.message, input, ctx);
      // .env unverändert, keine Sicherung, kein neuer Ordner und kein .tybo, nirgends
      expect(await readFile(ctx.envPath, "utf8")).toBe(BASE_ENV);
      expect(await backupsOf(ctx)).toEqual([]);
      expect(snapshot(ctx.home)).toEqual(before.home);
      expect(snapshot(ctx.root)).toEqual(before.root);
      expect(existsSync(join(homes, ".tybo"))).toBe(false);
      expect(existsSync(resolve(RELATIVE))).toBe(false);
      expect((await buildFolderStep.status(ctx)).state).toBe("fehlt");
    } finally {
      // Nur falls der Schritt den relativen Pfad doch angelegt hätte: nichts im Arbeitsordner zurücklassen
      rmSync(resolve(RELATIVE), { recursive: true, force: true });
    }
  });

  test.each([
    ["Ordner mit Dateien", "dokumente", FILES_REASON],
    ["versteckter Ordner", ".bau", HIDDEN_REASON],
  ])("auch ein schon gespeicherter Pfad wird vor dem Schreiben geprüft: %s", async (_name, folder, reason) => {
    const ctx = await stepCtx({ env: home => `${ENABLED}=true\n${PATH}=${join(home, folder)}\n` });
    if (folder === "dokumente") {
      mkdirSync(join(ctx.home, folder));
      writeFileSync(join(ctx.home, folder, "brief.txt"), "privat");
    }
    const content = await readFile(ctx.envPath, "utf8");
    const before = snapshot(ctx.home);
    const inputs: Array<Record<string, string>> = [{ [ENABLED]: "true" }, { [ENABLED]: "true", [PACKAGES]: "false" }, {}];
    for (const values of inputs) {
      const result = await apply(ctx, values);
      expect(result.ok).toBe(false);
      expect(result.message).toContain(reason);
      expect(result.message).toEndWith("Nichts wurde geändert.");
    }
    expect(await readFile(ctx.envPath, "utf8")).toBe(content);
    expect(snapshot(ctx.home)).toEqual(before);
    expect((await buildFolderStep.status(ctx)).state).toBe("teilweise");
  });

  test("describeFields: die Pfadprüfung des Felds lehnt dieselben Pfade ab und nennt den Pfad nicht", async () => {
    for (const entry of REJECTED) {
      const ctx = await stepCtx();
      const input = entry.path(ctx);
      const before = { home: snapshot(ctx.home), root: snapshot(ctx.root) };
      const field = buildFolderStep.describeFields!(ctx).find(f => f.name === PATH)!;
      const problem = field.validate!(input, { [ENABLED]: "true" });
      expect(typeof problem).toBe("string");
      expect(problem!).toContain(entry.reason);
      expectPathNotNamed(problem!, input, ctx);
      // Die Prüfung legt nichts an
      expect(snapshot(ctx.home)).toEqual(before.home);
      expect(snapshot(ctx.root)).toEqual(before.root);
    }
    // Ganz oben im Dateisystem: nur hier geprüft, apply bekäme dort ohnehin keinen Ordner angelegt
    const ctx = await stepCtx();
    const field = buildFolderStep.describeFields!(ctx).find(f => f.name === PATH)!;
    expect(field.validate!("/", {})).toBe("Der Ordner liegt zu weit oben im Dateisystem. Bitte einen eigenen Ordner wählen.");
    expect(field.validate!("   ", {})).toBe("Der Pfad fehlt.");
  });

  test("describeFields: neue, leere und schon eingerichtete Ordner gehen; die übrigen Felder bleiben, wie sie sind", async () => {
    const ctx = await stepCtx();
    const fields = buildFolderStep.describeFields!(ctx);
    expect(fields.map(f => f.name)).toEqual([ENABLED, PATH, PACKAGES]);
    expect(fields.map(f => typeof f.validate)).toEqual(["undefined", "function", "undefined"]);
    expect(fields[0]).toBe(BUILD_FOLDER_FIELDS[0]);
    expect(fields[2]).toBe(BUILD_FOLDER_FIELDS[2]);
    expect({ ...fields[1], validate: undefined }).toEqual({ ...BUILD_FOLDER_FIELDS[1], validate: undefined });
    const validate = fields[1].validate!;
    mkdirSync(join(ctx.home, "leer"));
    mkdirSync(join(ctx.home, "bauordner", ".tybo"), { recursive: true });
    writeFileSync(join(ctx.home, "bauordner", "notiz.txt"), "bleibt");
    for (const good of ["~/tybo-projekte", `~/${FOLDER}`, join(ctx.home, "neu", "tiefer"), "~/leer", join(ctx.home, "bauordner"), "~/mit leerzeichen"]) {
      expect(validate(good, {})).toBeNull();
    }
    expect(existsSync(join(ctx.home, "tybo-projekte"))).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Ausschalten
// ---------------------------------------------------------------------------

describe("Schritt bauordner: ausschalten", () => {
  test("Nein schreibt TYBO_BAUORDNER=false, der Bauordner samt Inhalt bleibt liegen, die Meldung sagt das", async () => {
    const ctx = await stepCtx({ env: BASE_ENV });
    const path = join(ctx.home, FOLDER);
    expect((await enable(ctx, path)).ok).toBe(true);
    mkdirSync(join(path, "seite"));
    writeFileSync(join(path, "seite", "index.html"), "<h1>Hallo</h1>");
    const before = snapshot(path);

    const result = await apply(ctx, { [ENABLED]: "false" });
    expect(result).toEqual({
      ok: true,
      message: "Gespeichert. Der Bauordner ist aus. Ein vorhandener Ordner und seine Dateien bleiben liegen.",
      changed: [ENABLED],
    });
    const env = await readEnvFile(ctx.envPath);
    expect(env[ENABLED]).toBe("false");
    // Pfad und Pakete bleiben für ein späteres Einschalten stehen
    expect(env[PATH]).toBe(path);
    expect(env[PACKAGES]).toBe("true");
    expect(snapshot(path)).toEqual(before);
    expect(existsSync(join(path, "seite", "index.html"))).toBe(true);

    const status = await buildFolderStep.status(ctx);
    expect(status.state).toBe("fehlt");
    expect(status.detail).toBe("Bauordner ist aus.");
    expectNoStoredPath(status, ctx);
  });

  test("Nein auf leerer Konfiguration: nur der Schalter, kein Ordner entsteht, ein mitgeschickter Pfad wird nicht gespeichert", async () => {
    const ctx = await stepCtx();
    const result = await apply(ctx, { [ENABLED]: "false", [PATH]: join(ctx.home, FOLDER), [PACKAGES]: "true" });
    expect(result.ok).toBe(true);
    expect(result.changed).toEqual([ENABLED]);
    expect(result.message).toContain("Der Bauordner ist aus.");
    expect(await readEnvFile(ctx.envPath)).toEqual({ [ENABLED]: "false" });
    expect(snapshot(ctx.home)).toEqual([]);
    expect((await buildFolderStep.status(ctx)).state).toBe("fehlt");
  });

  test("Nein prüft den gespeicherten Pfad nicht: Ausschalten geht auch mit einem ungültigen", async () => {
    const ctx = await stepCtx({ env: `${ENABLED}=true\n${PATH}=~/.bau\n` });
    const result = await apply(ctx, { [ENABLED]: "false" });
    expect(result.ok).toBe(true);
    expect((await readEnvFile(ctx.envPath))[ENABLED]).toBe("false");
    expect(snapshot(ctx.home)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Claude-Einstellungen
// ---------------------------------------------------------------------------

describe("Schritt bauordner: Claude-Einstellungen", () => {
  test("legt keine Claude-Einstellungsdatei an: .claude fehlt danach weiter, im Projekt wie im Home", async () => {
    const ctx = await stepCtx();
    expect((await enable(ctx, `~/${FOLDER}`)).ok).toBe(true);
    await buildFolderStep.status(ctx);
    expect((await apply(ctx, { [ENABLED]: "false" })).ok).toBe(true);
    expect(existsSync(join(ctx.root, ".claude"))).toBe(false);
    expect(existsSync(join(ctx.home, ".claude"))).toBe(false);
    // Im Home liegt nur der Bauordner
    expect(readdirSync(ctx.home)).toEqual([FOLDER]);
    // Auch die Umgebungsdatei für Befehle schreibt erst der Bot, nie die Einrichtung
    expect(existsSync(join(ctx.root, "data", "bauordner"))).toBe(false);
  });

  test("ändert keine vorhandene: Projekt, lokal und Nutzer bleiben Byte für Byte gleich", async () => {
    const ctx = await stepCtx();
    mkdirSync(join(ctx.root, ".claude"));
    writeFileSync(join(ctx.root, ".claude", "settings.json"), '{"permissions":{"deny":["Read(./.env)"]}}\n');
    writeFileSync(join(ctx.root, ".claude", "settings.local.json"), '{ "hooks": {} }');
    grantOwnRights(ctx);
    const before = { project: snapshot(join(ctx.root, ".claude")), user: snapshot(join(ctx.home, ".claude")) };
    expect(before.project).toHaveLength(2);
    expect(before.user).toEqual([`settings.json: ${OWN_RIGHTS}`]);

    expect((await enable(ctx, `~/${FOLDER}`)).ok).toBe(true);
    expect((await buildFolderStep.status(ctx)).detail).toBe("Bauordner ist an: Dateien; Befehle nach deinen eigenen Claude-Freigaben.");
    expect((await apply(ctx, { [ENABLED]: "false" })).ok).toBe(true);
    expect(snapshot(join(ctx.root, ".claude"))).toEqual(before.project);
    expect(snapshot(join(ctx.home, ".claude"))).toEqual(before.user);
  });
});

// ---------------------------------------------------------------------------
// Meldungen je Betriebsart
// ---------------------------------------------------------------------------

describe("Schritt bauordner: Meldung nach dem Einschalten je Betriebsart", () => {
  test("nur Dateien unter Linux: nennt, dass es dort keine Befehle gibt, und warum", async () => {
    const ctx = await stepCtx();
    const result = await enable(ctx, `~/${FOLDER}`);
    expect(result.message).toBe(`Gespeichert. Der Bauordner ist angelegt. Für Befehle gibt tybo dort nichts frei. ${LINUX_NOTE} ${RESTART}`);
  });

  test.each(["aus", "off"])("Befehle ausdrücklich aus (TYBO_BAUORDNER_BEFEHLE=%s): nennt, dass es dort keine Befehle gibt", async value => {
    for (const platform of ["linux", "darwin"] as const) {
      const ctx = await stepCtx({ platform, env: `${COMMANDS}=${value}\n` });
      const result = await enable(ctx, `~/${FOLDER}`);
      expect(result.ok).toBe(true);
      expect(result.message).toBe(`Gespeichert. Der Bauordner ist angelegt. Für Befehle gibt tybo dort nichts frei. ${OFF_NOTE} ${RESTART}`);
      // Der Schalter für die Befehle bleibt, wie er war, auch in seiner Schreibweise
      expect((await readEnvFile(ctx.envPath))[COMMANDS]).toBe(value);
    }
  });

  test("eigene Freigaben: nennt die eigenen Claude-Freigaben, ohne Sandbox", async () => {
    const ctx = await stepCtx();
    grantOwnRights(ctx);
    const result = await enable(ctx, `~/${FOLDER}`);
    expect(result.ok).toBe(true);
    expect(result.message).toBe(`Gespeichert. Der Bauordner ist angelegt. Befehle laufen nach deinen eigenen Claude-Freigaben, ohne Sandbox. ${RESTART}`);
    expect(result.message).not.toContain("Befehle gibt es dort nicht");
  });

  test("ausdrückliche Sandbox: nennt die Sandbox", async () => {
    const ctx = await stepCtx({ env: `${COMMANDS}=sandbox\n`, which: cmd => `/usr/bin/${cmd}` });
    const result = await enable(ctx, `~/${FOLDER}`);
    expect(result.ok).toBe(true);
    expect(result.message).toBe(`Gespeichert. Der Bauordner ist angelegt. Befehle laufen dort in der Sandbox. ${RESTART}`);
    // Die Umgebungsdatei für Befehle schreibt erst der Bot
    expect(existsSync(join(ctx.root, "data", "bauordner"))).toBe(false);
  });

  test("anderer Standard-Motor: der Hinweis steht vor dem Neustart-Hinweis", async () => {
    const ctx = await stepCtx({ settings: '{"engine":{"default":"codex"}}' });
    const result = await enable(ctx, `~/${FOLDER}`);
    expect(result.ok).toBe(true);
    expect(result.message).toBe(`Gespeichert. Der Bauordner ist angelegt. Für Befehle gibt tybo dort nichts frei. ${LINUX_NOTE} ${ENGINE_NOTE} ${RESTART}`);
  });
});
