/**
 * Bauordner in der Statusseite (Issue #1061): nur anzeigen. Einschalten und
 * Pfad gehen allein über `tybo setup bauordner` am Rechner, denn der Pfad
 * entscheidet über Schreibrechte und die WebUI kann im Netz stehen.
 *
 * Reine Web-Seite, nichts aus src/lib: der Bot reicht die fertigen Zeilen
 * herein (describeBuildFolder in src/lib/bauordner.ts), hier werden sie nur
 * auf die bekannten Felder und begrenzte Längen geprüft.
 */

export type BuildFolderLevel = "ok" | "warn" | "off";

export interface BuildFolderStatusLine {
  label: string;
  level: BuildFolderLevel;
  text: string;
}

const LEVELS: readonly BuildFolderLevel[] = ["ok", "warn", "off"];
const MAX_LINES = 8;
const MAX_LABEL = 60;
const MAX_TEXT = 700;

/** Sichtbarer Text ohne Steuerzeichen, gekürzt */
function clean(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const text = value.replace(/[\u0000-\u001f\u007f]/g, " ").trim();
  return text ? text.slice(0, max) : null;
}

/** Nur bekannte Felder; null, wenn die Angabe fehlt oder nicht passt */
export function cleanBuildFolderStatus(value: unknown): BuildFolderStatusLine[] | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const lines: BuildFolderStatusLine[] = [];
  for (const item of value.slice(0, MAX_LINES)) {
    if (!item || typeof item !== "object") return null;
    const raw = item as Record<string, unknown>;
    const label = clean(raw.label, MAX_LABEL);
    const text = clean(raw.text, MAX_TEXT);
    const level = LEVELS.find(known => known === raw.level);
    if (!label || !text || !level) return null;
    lines.push({ label, level, text });
  }
  return lines;
}
