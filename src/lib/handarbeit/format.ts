/** Kleines, absichtlich strenges Prüfzeilenformat; kein allgemeines YAML. */
export type CheckCondition = { kind: "contains" | "absent"; text: string } | { kind: "status"; status: number };
export interface ManualCheck {
  url: string;
  condition: CheckCondition;
  anchor?: string;
  allowRedirects: boolean;
  /** Index in checklist, nach eindeutigem Abgleich des Bezugs. */
  point?: number;
}
export interface ChecklistPoint { text: string; checked: boolean; marker: number }
export interface CheckDocument { checks: ManualCheck[]; checklist: ChecklistPoint[] }

export class CheckFormatError extends Error {}
const invalid = (reason: string): never => { throw new CheckFormatError(reason); };

function quoted(value: string): string {
  let parsed: unknown;
  try { parsed = JSON.parse(value); } catch { return invalid("Textfelder brauchen doppelte JSON-Anführungszeichen."); }
  if (typeof parsed !== "string" || !parsed.replace(/\u00ad/g, "").trim() || /[\r\n\u0000-\u001f]/.test(parsed)) {
    return invalid("Textfelder müssen nichtleere einzeilige Texte sein.");
  }
  return parsed;
}

/** Nur HTTPS ohne Zugangsdaten. Netzbereiche und DNS prüft der Abruf zusätzlich. */
export function checkUrl(value: string): URL {
  let url: URL;
  try { url = new URL(value); } catch { return invalid("Ungültige Prüfadresse."); }
  if (url.protocol !== "https:" || url.username || url.password || url.hash || (url.port && url.port !== "443")) {
    return invalid("Prüfadressen brauchen HTTPS auf Port 443, ohne Zugangsdaten oder Fragment.");
  }
  return url;
}

function parseRow(row: Map<string, string>, checklist: ChecklistPoint[]): ManualCheck {
  const rawUrl = row.get("url");
  if (!rawUrl) return invalid("Jede Prüfzeile braucht url.");
  const url = checkUrl(rawUrl.startsWith('"') ? quoted(rawUrl) : rawUrl).href;
  const kinds = ["enthaelt", "enthaelt_nicht", "status"].filter(key => row.has(key));
  if (kinds.length !== 1) return invalid("Genau eines von enthaelt, enthaelt_nicht und status ist nötig.");
  const kind = kinds[0];
  const value = row.get(kind)!;
  let condition: CheckCondition;
  if (kind === "status") {
    if (!/^[1-5]\d{2}$/.test(value)) return invalid("status muss eine dreistellige HTTP-Statuszahl sein.");
    condition = { kind: "status", status: Number(value) };
  } else condition = { kind: kind === "enthaelt" ? "contains" : "absent", text: quoted(value) };
  const anchor = row.has("anker") ? quoted(row.get("anker")!) : undefined;
  if (condition.kind === "absent" && !anchor) return invalid("enthaelt_nicht braucht einen Ankertext (anker).");
  const redirect = row.get("umleitung") ?? "false";
  if (redirect !== "true" && redirect !== "false") return invalid("umleitung muss true oder false sein.");
  let point: number | undefined;
  const reference = row.get("punkt");
  if (reference !== undefined) {
    if (/^[1-9]\d*$/.test(reference)) point = Number(reference) - 1;
    else {
      const target = quoted(reference);
      const matches = checklist.flatMap((item, index) => item.text === target ? [index] : []);
      if (matches.length !== 1) return invalid("punkt passt auf keinen oder mehrere Checklistenpunkte.");
      point = matches[0];
    }
    if (!checklist[point]) return invalid("punkt passt auf keinen Checklistenpunkt.");
  }
  return { url, condition, anchor, allowRedirects: redirect === "true", point };
}

export function parseChecks(body: string): CheckDocument {
  const checklist: ChecklistPoint[] = [];
  const rows: Map<string, string>[] = [];
  let fence: { char: string; length: number; checks: boolean; indent: number } | undefined;
  let row: Map<string, string> | undefined;
  let offset = 0;
  for (const rawLine of body.split(/(?<=\n)/)) {
    const line = rawLine.replace(/\r?\n$/, "");
    const opening = /^( {0,3})(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (opening && opening[2][0] === fence.char && opening[2].length >= fence.length && !opening[3].trim()) {
        if (fence.checks && !row) return invalid("Ein pruefung-Block darf nicht leer sein.");
        fence = undefined;
        row = undefined;
      } else if (fence.checks && line.trim()) {
        const field = /^( {0,3})(- |  )([a-z_]+): (.+)$/.exec(line.slice(fence.indent));
        if (!field || field[1].length) return invalid("Ungültige Prüfzeile; Felder mit genau zwei Leerzeichen einrücken.");
        if (field[2] === "- ") {
          if (field[3] !== "url") return invalid("Eine Prüfzeile beginnt mit - url:.");
          row = new Map();
          rows.push(row);
          if (rows.length > 50) return invalid("Höchstens 50 Prüfzeilen je Issue.");
        }
        if (!row) return invalid("Eine Prüfzeile beginnt mit - url:.");
        const key = field[3];
        if (!["url", "enthaelt", "enthaelt_nicht", "status", "anker", "punkt", "umleitung"].includes(key) || row.has(key)) {
          return invalid("Unbekanntes oder doppeltes Feld im pruefung-Block.");
        }
        row.set(key, field[4].trim());
      }
    } else if (opening) {
      const info = opening[3].trim();
      if (/^pruefung\b/.test(info) && info !== "pruefung") return invalid("Der Block heißt genau pruefung.");
      fence = { char: opening[2][0], length: opening[2].length, checks: info === "pruefung", indent: opening[1].length };
    } else {
      const point = /^\s*- \[([ xX])\] (\S.*)$/.exec(line);
      if (point) checklist.push({ text: point[2].trim(), checked: point[1] !== " ", marker: offset + line.indexOf("[") + 1 });
    }
    offset += rawLine.length;
  }
  if (fence?.checks) return invalid("Nicht abgeschlossener pruefung-Block.");
  return { checks: rows.map(fields => parseRow(fields, checklist)), checklist };
}

/** Ersetzt ausschließlich das Leerzeichen in den gewählten Kästchen. */
export function tickChecklist(body: string, checklist: ChecklistPoint[], points: number[]): string {
  const chars = body.split("");
  for (const index of points) {
    const point = checklist[index];
    if (!point) return invalid("Checklistenpunkt fehlt.");
    if (!point.checked && chars[point.marker] === " ") chars[point.marker] = "x";
  }
  return chars.join("");
}
