/**
 * Dateien aus dem Bauordner in den Chat (Issue #1061, Entscheidung 0035).
 *
 * Der Agent schreibt `[DATEI: <absoluter Pfad>]` in seine Antwort. Vor dem
 * Speichern und Zeigen wird der Tag entfernt und der Pfad geprüft
 * (takeBuildFiles); nach dem Text geht die Datei über die Outbox in das
 * Gespräch des Turns (deliver), also nach Telegram und in die WebUI wie bei
 * `bun run notify --file`. Der Subprozess braucht dafür weder einen Befehl
 * noch Netz noch Zugriff auf den Projektordner.
 *
 * Angenommen wird nur eine gewöhnliche, nicht leere Datei bis 50 MB, deren
 * echter Pfad im Bauordner liegt und nicht in dessen Unterordner .tybo. Ein
 * Symlink zählt mit seinem Ziel. Gesendet wird eine Kopie, die über einen
 * geöffneten Dateizeiger entsteht (ohne dem letzten Pfadteil als Symlink zu
 * folgen) und deren Herkunft danach noch einmal mit dem geprüften Pfad
 * verglichen wird: Ein Austausch zwischen Prüfung und Versand schickt so
 * nichts von außerhalb. Ob es eine Datei außerhalb gibt, verrät die Antwort
 * nicht: „fehlt“ und „liegt woanders“ ergeben denselben Satz.
 *
 * Aus der Antwort verschwindet nur der Tag (und seine Zeile, wenn sonst
 * nichts darauf steht), dazu Leerzeilen am Anfang und Leerraum am Ende der
 * Antwort. Der übrige Text bleibt zeichengleich, auch in Codeblöcken.
 *
 * Ohne eingeschalteten Bauordner bleibt jede Antwort unverändert, auch wenn
 * sie den Tag enthält.
 */

import { constants, createWriteStream, realpathSync, statSync } from "node:fs";
import { mkdir, mkdtemp, open, realpath, rm, stat } from "node:fs/promises";
import { basename, isAbsolute, join, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import { BRAND } from "../brand";
import {
  BUILD_FILE_TAG_NAME,
  BUILD_FOLDER_STATE_DIR,
  MAX_BUILD_FILES_PER_REPLY,
  currentBuildFolder,
  type BuildFolderState,
} from "./bauordner";
import { isWebChatId } from "./channels";
import { PROJECT_ROOT } from "./env";
import { MAX_FILE_BYTES, sanitizeFileName, sendAndRecord, type SendAndRecordInput, type SendAndRecordResult } from "./outbox";
import { findActiveTags } from "./tag-protocol";

/**
 * Tag einer Datei für den Chat; nur in dieser Schreibweise, auf einer Zeile.
 * Der Pfad darf Klammerpaare enthalten (bild[1].png), der Tag endet an der
 * ersten Schlussklammer ohne Partner.
 */
export const BUILD_FILE_TAG = new RegExp(String.raw`\[${BUILD_FILE_TAG_NAME}:((?:[^\[\]\r\n]|\[[^\[\]\r\n]*\])*)\]`, "g");
/** Höchstens so viele Sätze zu abgelehnten Dateien je Antwort; der Rest wird gezählt */
const MAX_REFUSAL_NOTES = 5;
/** Absender der Meldungen im Verlauf */
export const BUILD_FILE_SOURCE = "bauordner";

export interface BuildFileDeps {
  /** Stand des Bauordners in diesem Prozess */
  state(): BuildFolderState;
  /** Echter Pfad; wirft, wenn es den Pfad nicht gibt */
  realpath(path: string): string;
  /** Art und Größe hinter dem echten Pfad; wirft, wenn es ihn nicht gibt */
  stat(path: string): { isFile(): boolean; size: number };
  send(input: SendAndRecordInput): Promise<Pick<SendAndRecordResult, "sent" | "recorded" | "error">>;
  /** Ordner für die Kopien vor dem Versand; außerhalb des Bauordners */
  stagingDir: string;
  log(line: string): void;
}

const defaults = (): BuildFileDeps => ({
  state: () => currentBuildFolder(),
  realpath: path => realpathSync(path),
  stat: path => statSync(path),
  send: input => sendAndRecord(input),
  stagingDir: join(PROJECT_ROOT, "data"),
  log: line => console.warn(line),
});

/** Wohin die Dateien gehen: das Gespräch des Turns */
export interface BuildFileTarget {
  chatId: string;
  topicId?: number;
  /** Turn ohne Telegram in einem Telegram-Gespräch: dort wird nichts gesendet */
  noTelegram?: unknown;
}

export interface BuildFiles {
  /** Antwort ohne die Tags, dazu ein Satz je abgelehnter Datei; nie leer, wenn die Antwort es nicht war */
  reply: string;
  /** Geprüfte Dateien mit echtem Pfad, in der Reihenfolge der Tags */
  files: string[];
  /** Schickt die Dateien in das Gespräch. Wirft nie; ein Fehlschlag wird dort gemeldet. */
  deliver(target: BuildFileTarget): Promise<void>;
}

const inside = (child: string, parent: string) => child.startsWith(parent.endsWith(sep) ? parent : parent + sep);

/** Dateiname für einen Hinweis im Chat: ohne Pfad, ohne Steuerzeichen, gekürzt */
function shownName(path: string): string {
  return path ? sanitizeFileName(path).slice(0, 60) : "ohne Namen";
}

/** Pfad aus dem Tag: ohne umschließende Anführungszeichen oder Backticks */
function tagPath(raw: string): string {
  return raw.trim().replace(/^[`'"„“]+/, "").replace(/[`'"“”]+$/, "").trim();
}

/** Satz, wenn es die Datei im Bauordner nicht gibt: fehlend, außerhalb oder Symlink nach außen, bewusst nicht unterschieden */
const NOT_IN_FOLDER = "im Bauordner gibt es diese Datei nicht";

/** Warum eine Datei nicht in den Chat geht; sonst real: ihr echter Pfad */
function checkFile(path: string, folder: string, deps: BuildFileDeps): { real: string } | { problem: string } {
  if (!path) return { problem: "der Pfad fehlt" };
  if (!isAbsolute(path)) return { problem: "der Pfad ist nicht absolut" };
  let real: string;
  try {
    real = deps.realpath(path);
  } catch {
    return { problem: NOT_IN_FOLDER };
  }
  // Auch über einen Symlink: es zählt, wo die Datei wirklich liegt
  if (!inside(real, folder)) return { problem: NOT_IN_FOLDER };
  if (real === join(folder, BUILD_FOLDER_STATE_DIR) || inside(real, join(folder, BUILD_FOLDER_STATE_DIR))) {
    return { problem: `sie gehört zu den internen Dateien von ${BRAND.name}` };
  }
  try {
    const info = deps.stat(real);
    if (!info.isFile()) return { problem: "das ist keine Datei, sondern ein Ordner oder etwas anderes" };
    if (info.size === 0) return { problem: "die Datei ist leer" };
    if (info.size > MAX_FILE_BYTES) return { problem: "die Datei ist größer als 50 MB" };
  } catch {
    return { problem: NOT_IN_FOLDER };
  }
  return { real };
}

/** Zeile, auf der außer dem Tag nichts steht (höchstens ein Aufzählungszeichen davor) */
const TAG_ONLY_LINE = /^[ \t]*(?:(?:[-*+]|\d+[.)])[ \t]+)?$/;

/**
 * Nimmt einen Tag aus dem Text. Steht er allein auf seiner Zeile, geht die
 * Zeile mit; sonst nur der Tag und ein doppeltes Leerzeichen an seiner
 * Stelle. Der übrige Text bleibt zeichengleich.
 */
function removeTag(text: string, start: number, end: number): string {
  const lineStart = text.lastIndexOf("\n", start - 1) + 1;
  const newline = text.indexOf("\n", end);
  const lineEnd = newline === -1 ? text.length : newline;
  const before = text.slice(lineStart, start);
  const after = text.slice(end, lineEnd).replace(/\r$/, "");
  if (TAG_ONLY_LINE.test(before) && /^[ \t]*$/.test(after)) {
    const head = text.slice(0, lineStart);
    const tail = text.slice(newline === -1 ? text.length : newline + 1);
    // Leerzeile davor und danach: eine davon geht mit, sonst bliebe eine doppelte Lücke
    return /\r?\n\r?\n$/.test(head) && /^\r?\n/.test(tail) ? head + tail.replace(/^\r?\n/, "") : head + tail;
  }
  const left = text.slice(0, start);
  const right = text.slice(end);
  return /[ \t]$/.test(left) && /^[ \t]/.test(right) ? left + right.replace(/^[ \t]+/, "") : left + right;
}

/**
 * Tags aus der Antwort nehmen und die Dateien prüfen. Ohne eingeschalteten
 * Bauordner oder ohne wirksamen Tag bleibt die Antwort unverändert. Tags in
 * Code, Zitaten und Anführungszeichen zählen nicht (wie bei den Merk-Tags).
 */
export function takeBuildFiles(reply: string, overrides: Partial<BuildFileDeps> = {}): BuildFiles {
  const unchanged: BuildFiles = { reply, files: [], deliver: async () => {} };
  if (!reply.includes(`[${BUILD_FILE_TAG_NAME}:`)) return unchanged;
  const deps = { ...defaults(), ...overrides };
  let state: BuildFolderState;
  try {
    state = deps.state();
  } catch {
    return unchanged;
  }
  const folder = state.path;
  if (!state.active || !folder) return unchanged;
  const matches = findActiveTags(reply, [BUILD_FILE_TAG]);
  if (!matches.length) return unchanged;

  let text = reply;
  for (const match of [...matches].reverse()) text = removeTag(text, match.index, match.index + match[0].length);
  // Leerzeilen am Anfang und Leerraum am Ende gehen mit; die Einrückung der ersten Zeile bleibt (Codeblock)
  text = text.replace(/^(?:[ \t]*\r?\n)+/, "").trimEnd();

  const files: string[] = [];
  const notes: string[] = [];
  const refusedPaths = new Set<string>();
  let surplus = 0;
  let refused = 0;
  for (const match of matches) {
    const path = tagPath(match[1] ?? "");
    const checked = checkFile(path, folder, deps);
    if ("problem" in checked) {
      // Dieselbe Datei zweimal genannt: ein Satz genügt
      if (refusedPaths.has(path)) continue;
      refusedPaths.add(path);
      refused++;
      if (refused <= MAX_REFUSAL_NOTES) notes.push(`Datei „${shownName(path)}“ nicht gesendet: ${checked.problem}.`);
    } else if (files.includes(checked.real)) {
      continue;
    } else if (files.length >= MAX_BUILD_FILES_PER_REPLY) {
      surplus++;
    } else {
      files.push(checked.real);
    }
  }
  if (refused > MAX_REFUSAL_NOTES) {
    const more = refused - MAX_REFUSAL_NOTES;
    notes.push(`${more === 1 ? "Eine weitere Datei" : `${more} weitere Dateien`} ebenfalls nicht gesendet.`);
  }
  if (surplus) notes.push(`${surplus === 1 ? "Eine weitere Datei" : `${surplus} weitere Dateien`} nicht gesendet: höchstens ${MAX_BUILD_FILES_PER_REPLY} je Antwort.`);
  const lead = text || (files.length ? (files.length === 1 ? "Hier ist die Datei." : "Hier sind die Dateien.") : "");
  const out = [lead, ...notes].filter(Boolean).join("\n\n");

  return {
    reply: out,
    files,
    deliver: target => deliverBuildFiles(files, folder, target, deps),
  };
}

/** Kopie der geprüften Datei außerhalb des Bauordners; wirft mit einem Satz, wenn sie nicht (mehr) passt */
async function stageFile(real: string, folder: string, dir: string): Promise<string> {
  // O_NOFOLLOW: der letzte Pfadteil darf kein Symlink (geworden) sein.
  // O_NONBLOCK: Liegt dort inzwischen eine benannte Pipe, kehrt das Öffnen sofort zurück statt zu warten.
  const handle = await open(real, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size === 0 || info.size > MAX_FILE_BYTES) throw new Error("Datei geändert");
    // Liegt unter dem geprüften Pfad noch genau diese Datei, und der Pfad noch im Bauordner?
    const now = await realpath(real);
    const there = await stat(now);
    if (now !== real || !inside(now, folder) || there.ino !== info.ino || there.dev !== info.dev) throw new Error("Pfad geändert");
    const target = join(dir, sanitizeFileName(real));
    await pipeline(handle.createReadStream({ autoClose: false, start: 0, end: MAX_FILE_BYTES }), createWriteStream(target, { flags: "wx", mode: 0o600 }));
    const copied = await stat(target);
    if (copied.size === 0 || copied.size > MAX_FILE_BYTES) throw new Error("Datei geändert");
    return target;
  } finally {
    await handle.close().catch(() => {});
  }
}

async function deliverBuildFiles(files: readonly string[], folder: string, target: BuildFileTarget, deps: BuildFileDeps): Promise<void> {
  if (!files.length) return;
  // Ohne Telegram in einem Telegram-Gespräch (etwa Denkauftrag am Telefonhörer): nichts dorthin senden
  if (target.noTelegram && !isWebChatId(target.chatId)) {
    deps.log(`[Bauordner] ${files.length} Datei(en) nicht gesendet: Turn ohne Telegram`);
    return;
  }
  const place = { chatId: target.chatId, ...(target.topicId !== undefined ? { topicId: target.topicId } : {}) };
  const failed: string[] = [];
  for (const real of files) {
    const name = shownName(real);
    let dir = "";
    try {
      await mkdir(deps.stagingDir, { recursive: true });
      dir = await mkdtemp(join(deps.stagingDir, "bauordner-"));
      const copy = await stageFile(real, folder, dir);
      const result = await deps.send({ ...place, source: BUILD_FILE_SOURCE, file: copy, fileName: basename(real) });
      // Web-Ziel: festgehalten zählt als angekommen
      if (!(result.sent || (result.recorded && !result.error))) {
        failed.push(name);
        deps.log(`[Bauordner] Datei nicht zugestellt (${result.error?.kind ?? "unbekannt"})`);
      }
    } catch (error) {
      failed.push(name);
      deps.log(`[Bauordner] Datei nicht zugestellt (${error instanceof Error ? error.name : "Fehler"})`);
    } finally {
      if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  }
  if (!failed.length) return;
  const text = failed.length === 1
    ? `Die Datei „${failed[0]}“ konnte nicht in den Chat geschickt werden. Sie liegt weiter im Bauordner.`
    : `Diese Dateien konnten nicht in den Chat geschickt werden: ${failed.map(name => `„${name}“`).join(", ")}. Sie liegen weiter im Bauordner.`;
  try {
    await deps.send({ ...place, source: BUILD_FILE_SOURCE, text, format: "plain" });
  } catch (error) {
    deps.log(`[Bauordner] Hinweis nicht zugestellt (${error instanceof Error ? error.name : "Fehler"})`);
  }
}
