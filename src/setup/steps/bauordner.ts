/**
 * Schritt „bauordner“ (Issue #1061, Entscheidung 0035): ein eigener Ordner, in
 * dem Claude Code im Chat ohne Rückfrage bauen darf. Freiwillig, Standard aus.
 *
 * Nur dieser Schritt schaltet den Bauordner ein und legt ihn an: Der Pfad
 * entscheidet über Schreibrechte, deshalb sperrt die Schlüssel-Seite der
 * WebUI die Variablen (src/web/key-catalog.ts), und ohne den hier angelegten
 * Unterordner .tybo gilt ein eingetragener Pfad nicht.
 *
 * Der Schritt schreibt in die .env und legt den Ordner an, sonst nichts:
 * keine Claude-Einstellungsdatei wird angefasst. Die Rechte gibt tybo je
 * Aufruf mit (src/lib/bauordner.ts).
 */

import { existsSync, readFileSync, realpathSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { BRAND } from "../../brand";
import {
  BUILD_FOLDER_COMMANDS,
  BUILD_FOLDER_ENABLED,
  BUILD_FOLDER_PACKAGES,
  BUILD_FOLDER_PATH,
  BUILD_FOLDER_STATE_DIR,
  DEFAULT_BUILD_FOLDER,
  buildFolderEngineText,
  buildFolderFreshProblem,
  checkBuildFolderPath,
  resolveBuildFolder,
  type BuildFolderContext,
  type BuildFolderState,
} from "../../lib/bauordner";
import { readSetupEnv, type SetupContext } from "../context";
import { readSetupSettings, SETUP_ENGINE_LABELS, setupEngine } from "../engine";
import { fieldStates, mergeValues, type SetupField, type SetupStep, type SetupValues, type StatusItem } from "../model";
import { enteredChanges, envValues, invalid, writeEnv } from "./common";

const enabled = (v: SetupValues) => v[BUILD_FOLDER_ENABLED]?.trim().toLowerCase() === "true";
/** Vorschlag für „Pakete nachladen“ (Vorgabe 2 aus Issue #1061) */
const PACKAGES_DEFAULT = "true";

/** Variable, mit der Claude Code seine Einstellungen woanders sucht; der Bot erbt sie aus .env oder Umgebung */
const CLAUDE_CONFIG_DIR = "CLAUDE_CONFIG_DIR";

/**
 * Was das Kernmodul vom Rechner wissen muss, aus dem Kontext der Einrichtung.
 * env: Werte der .env. Steht dort oder in der Umgebung ein abweichender Ordner
 * der Claude-Einstellungen, rechnet die Einrichtung damit wie der Bot.
 */
export function setupBuildFolderContext(ctx: SetupContext, env: Readonly<Record<string, string | undefined>> = {}): BuildFolderContext {
  const claudeConfigDir = env[CLAUDE_CONFIG_DIR]?.trim() || process.env[CLAUDE_CONFIG_DIR]?.trim();
  return {
    ...(claudeConfigDir ? { claudeConfigDir } : {}),
    home: ctx.home,
    root: ctx.root,
    platform: ctx.platform,
    which: cmd => (ctx.which ? ctx.which(cmd) : Bun.which(cmd)),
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
  };
}

export const BUILD_FOLDER_FIELDS: SetupField[] = [
  {
    name: BUILD_FOLDER_ENABLED,
    label: "Bauordner einschalten",
    kind: "yesno",
    required: true,
    help: `Ja: Claude Code darf im Chat in diesem einen Ordner ohne Rückfrage Dateien anlegen und ändern und, wo eine Sandbox verfügbar ist, Befehle ausführen. Das Ergebnis schickt ${BRAND.name} als Datei in den Chat. Außerhalb des Ordners ändert sich nichts: keine neuen Rechte für deine Dokumente, für den Ordner von ${BRAND.name} oder fürs Netz. Nein: ${BRAND.name} verhält sich wie bisher. Gilt nach einem Neustart des Bots.`,
  },
  {
    name: BUILD_FOLDER_PATH,
    label: "Ordner",
    kind: "text",
    default: DEFAULT_BUILD_FOLDER,
    help: `Ein neuer oder leerer Ordner. Je Vorhaben legt ${BRAND.name} darin einen Unterordner an. Nicht erlaubt: dein Home-Ordner selbst, der Ordner von ${BRAND.name}, versteckte Ordner. Lege dort keine Schlüssel oder Zugangsdaten ab.`,
    visible: enabled,
  },
  {
    name: BUILD_FOLDER_PACKAGES,
    label: "Pakete nachladen",
    kind: "yesno",
    default: PACKAGES_DEFAULT,
    help: "Ja: Befehle dürfen Pakete von npm und PyPI laden. Andere Adressen im Netz erreichen sie nicht. Nein: Befehle haben kein Netz. Wirkt nur, wo Befehle in der Sandbox laufen.",
    visible: enabled,
  },
];

const NAMES = [...BUILD_FOLDER_FIELDS.map(f => f.name), BUILD_FOLDER_COMMANDS, CLAUDE_CONFIG_DIR];

/**
 * Gespeicherte Werte des Schritts. Der Pfad zählt auch dann, wenn er wie ein
 * Platzhalter aussieht (ein Ordnername mit „_here“): Sonst hielte der Schritt
 * ihn für leer und ersetzte ihn still durch den Vorschlag.
 */
async function storedValues(ctx: SetupContext): Promise<SetupValues> {
  const existing = await envValues(ctx, NAMES);
  if (existing[BUILD_FOLDER_PATH] === undefined) {
    const raw = (await readSetupEnv(ctx))[BUILD_FOLDER_PATH]?.trim();
    if (raw) existing[BUILD_FOLDER_PATH] = raw;
  }
  return existing;
}

/** Dieselben Felder, die Pfadprüfung mit den Ordnern dieses Rechners */
function describeFields(ctx: SetupContext): SetupField[] {
  // Für die Pfadprüfung spielt der Ordner der Claude-Einstellungen keine Rolle
  const folder = setupBuildFolderContext(ctx);
  return BUILD_FOLDER_FIELDS.map(field => field.name === BUILD_FOLDER_PATH
    ? { ...field, validate: (value: string) => pathProblem(value, folder) }
    : field);
}

/** Warum der Pfad nicht geht; null: in Ordnung. Der Text nennt den Pfad nicht. */
function pathProblem(value: string, folder: BuildFolderContext): string | null {
  const checked = checkBuildFolderPath(value, folder);
  if (!checked.ok) return checked.problem;
  return buildFolderFreshProblem(checked.realPath);
}

/** Zeilen zum Stand, ohne den Pfad (status() nennt nie gespeicherte Werte) */
export function buildFolderItems(state: BuildFolderState, engineNote: string | null): StatusItem[] {
  const items: StatusItem[] = [
    { label: "Dateien", ok: true, detail: "Claude Code darf im Bauordner Dateien lesen, anlegen und ändern, ohne Rückfrage." },
  ];
  if (state.commands === "sandbox") {
    items.push({ label: "Befehle", ok: true, detail: `In der Sandbox von Claude Code: schreiben nur im Bauordner, kein Lesen in deinem Home-Ordner und im Ordner von ${BRAND.name}, kein zweiter Versuch ohne Sandbox.` });
    items.push({ label: "Netz aus Befehlen", ok: true, detail: state.packages ? "Nur die Paketquellen npm und PyPI." : "Kein Netz." });
  } else if (state.commands === "own") {
    items.push({ label: "Befehle", ok: true, detail: `Ohne Sandbox, nach deinen eigenen Claude-Freigaben. ${state.commandsReason} ${BRAND.name} schaltet die Sandbox dann nicht ein, weil sie für alle Befehle gälte und deine Freigaben einschränken würde.` });
  } else {
    items.push({ label: "Befehle", ok: false, optional: true, detail: `Dafür gibt ${BRAND.name} im Bauordner nichts frei. ${state.commandsReason} Webseiten aus HTML, CSS und JavaScript entstehen auch so.`.replace(/\s+/g, " ") });
  }
  if (engineNote) items.push({ label: "Motor", ok: false, optional: true, detail: engineNote });
  return items;
}

/** Hinweis, wenn der Standard-Motor nicht Claude Code ist; sonst null */
export async function buildFolderEngineNote(ctx: SetupContext): Promise<string | null> {
  try {
    const { engine } = await setupEngine(ctx, await readSetupSettings(ctx));
    return engine === "claude" ? null : buildFolderEngineText(SETUP_ENGINE_LABELS[engine]);
  } catch {
    return null;
  }
}

export const buildFolderStep: SetupStep = {
  id: "bauordner",
  title: "Bauordner",
  description: `Optional: ein eigener Ordner, in dem ${BRAND.name} für dich bauen darf, etwa eine kleine Webseite. Außerhalb bleibt alles wie bisher.`,
  optional: true,
  fields: BUILD_FOLDER_FIELDS,
  describeFields,

  async status(ctx) {
    const existing = await storedValues(ctx);
    const fields = fieldStates(BUILD_FOLDER_FIELDS, existing);
    const state = resolveBuildFolder(existing, setupBuildFolderContext(ctx, existing));
    if (!state.enabled) return { state: "fehlt", detail: "Bauordner ist aus.", fields };
    if (!state.active) return { state: "teilweise", detail: `Bauordner ist eingeschaltet, gilt aber nicht: ${state.problem ?? "Ordner ungültig."}`, fields };
    const detail = state.commands === "sandbox" ? "Bauordner ist an: Dateien und Befehle in der Sandbox."
      : state.commands === "own" ? "Bauordner ist an: Dateien; Befehle nach deinen eigenen Claude-Freigaben."
        : "Bauordner ist an: nur Dateien.";
    return { state: "erledigt", detail, fields, items: buildFolderItems(state, await buildFolderEngineNote(ctx)) };
  },

  async apply(values, ctx) {
    const existing = await storedValues(ctx);
    const problem = invalid(BUILD_FOLDER_FIELDS, values, existing);
    if (problem) return { ...problem, changed: [] };
    const merged = mergeValues(existing, values);
    if (!enabled(merged)) {
      const result = await writeEnv(ctx, enteredChanges(BUILD_FOLDER_FIELDS, values, merged));
      return result.ok ? { ...result, message: `${result.message} Der Bauordner ist aus. Ein vorhandener Ordner und seine Dateien bleiben liegen.` } : result;
    }

    // Vor jedem Schreiben: Pfad prüfen, auch einen schon gespeicherten
    const folder = setupBuildFolderContext(ctx, existing);
    const raw = merged[BUILD_FOLDER_PATH]?.trim() || DEFAULT_BUILD_FOLDER;
    const checked = checkBuildFolderPath(raw, folder);
    if (!checked.ok) return { ok: false, message: `${checked.problem} Nichts wurde geändert.`, changed: [] };
    const fresh = buildFolderFreshProblem(checked.realPath);
    if (fresh) return { ok: false, message: `${fresh} Nichts wurde geändert.`, changed: [] };
    try {
      await mkdir(join(checked.realPath, BUILD_FOLDER_STATE_DIR), { recursive: true });
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      return { ok: false, message: `Der Ordner ließ sich nicht anlegen${code ? ` (${code})` : ""}. Nichts wurde geändert.`, changed: [] };
    }
    // Nach dem Anlegen noch einmal: Der Ordner darf inzwischen nirgendwo anders hinzeigen
    const again = checkBuildFolderPath(raw, folder);
    if (!again.ok || again.realPath !== checked.realPath) {
      return { ok: false, message: "Der Ordner hat sich während des Anlegens geändert. Nichts wurde in die .env geschrieben.", changed: [] };
    }

    const changes = enteredChanges(BUILD_FOLDER_FIELDS, values, merged);
    // Ein Standard, der nie eingegeben wurde, steht sonst nicht in der .env:
    // Der Ordner bliebe unbenannt, und „Pakete nachladen“ gälte als Nein, obwohl Ja vorgeschlagen war
    const packages = merged[BUILD_FOLDER_PACKAGES]?.trim() || PACKAGES_DEFAULT;
    for (const [name, value] of [[BUILD_FOLDER_PATH, raw], [BUILD_FOLDER_PACKAGES, packages]] as const) {
      if (!changes.some(([changed]) => changed === name) && !existing[name]?.trim()) changes.push([name, value]);
    }
    const result = await writeEnv(ctx, changes);
    if (!result.ok) return result;
    const state = resolveBuildFolder({ ...merged, [BUILD_FOLDER_PATH]: raw, [BUILD_FOLDER_PACKAGES]: packages }, folder);
    const commands = state.commands === "sandbox" ? "Befehle laufen dort in der Sandbox."
      : state.commands === "own" ? "Befehle laufen nach deinen eigenen Claude-Freigaben, ohne Sandbox."
        : `Für Befehle gibt ${BRAND.name} dort nichts frei. ${state.commandsReason}`;
    const engineNote = await buildFolderEngineNote(ctx);
    return {
      ...result,
      message: `${result.message} Der Bauordner ist angelegt. ${commands}${engineNote ? ` ${engineNote}` : ""} Gilt nach einem Neustart des Bots.`.replace(/\s+/g, " "),
    };
  },
};
