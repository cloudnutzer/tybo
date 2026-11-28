/**
 * Gemeinsames Text-Protokoll für Wirkung und Anzeige (Issue #581).
 * Nur marked als Abhängigkeit, keine Nebenwirkungen: auch web:dev darf dieses
 * Modul laden, ohne Gedächtnis, Store oder Bot zu initialisieren.
 *
 * Code, Zitate und Tabellen bestimmt derselbe Markdown-Parser wie die Anzeige.
 * Anführungszeichen werden je Fundstelle geprüft. Entscheidend ist nur der
 * Tag-Anfang; der Inhalt kommt immer unverändert aus dem Originaltext.
 * Eine Tabelle im Inhalt eines Tags schützt ihn deshalb nicht (Issue #746):
 * Beginnt die Tabelle mit dem Tag und reicht der Tag über ihre Trennzeile,
 * steht nicht der Tag in einer Tabelle, sondern die Tabelle im Tag.
 */
import { Lexer, type Token } from "marked";

/** Tags, die das Gedächtnis auswertet; Schreibweise ist Teil des Protokolls. */
export const MEMORY_TAG_NAMES = ["REMEMBER", "GOAL", "DONE", "CANCEL", "FORGET", "KNOWLEDGE", "REMIND"] as const;
export const INTENT_TAG = new RegExp(String.raw`\[(?:${MEMORY_TAG_NAMES.join("|")}):[^\]]*\]`, "gi");
/** Kennung mit Bindestrich, Frage bis zur ersten Schlussklammer; wie bisher nur großes INVOKE. */
export const CONSULT_TAG = /\[INVOKE:([\w-]+)\|([^\]]+)\]/g;
/** Nur für die Anzeige; die Auswertung von Bildbeschreibungen bleibt unverändert. */
export const ASSET_DESC_TAG = /\[ASSET_DESC:[^\]]+\]/g;

/**
 * Token-Arten, deren Inhalt nur erwähnt ist. Dazu Tabellen: die Striche
 * eines Tags teilen dort die Zellen, auch in Inline-Code.
 */
const PROTECTED_TYPES = new Set(["code", "codespan", "blockquote", "table"]);

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Stelle von raw im Text ab from, höchstens bis to. Der Parser rückt Inhalt
 * von Listenpunkten aus; über mehrere Zeilen passt raw dann nur mit
 * beliebigem Einzug (und ">") am Zeilenanfang.
 */
function locate(text: string, raw: string, from: number, to: number): { start: number; end: number } | null {
  if (raw === "") return null;
  const at = text.indexOf(raw, from);
  if (at >= 0 && at + raw.length <= to) return { start: at, end: at + raw.length };
  if (!raw.includes("\n")) return null;
  const pattern = raw
    .split("\n")
    .map((line, i) => escapeRegExp(i === 0 ? line : line.replace(/^[ \t]+/, "")))
    .join("\n[ \t>]*");
  const re = new RegExp(pattern, "g");
  re.lastIndex = from;
  const m = re.exec(text);
  return m && m.index + m[0].length <= to ? { start: m.index, end: m.index + m[0].length } : null;
}

/** Untergeordnete Tokens in der Reihenfolge des Quelltexts */
function children(token: Token): Token[] {
  const t = token as Token & { tokens?: Token[]; items?: Token[]; header?: { tokens: Token[] }[]; rows?: { tokens: Token[] }[][] };
  if (t.type === "table") return [...(t.header ?? []), ...(t.rows ?? []).flat()].flatMap(cell => cell.tokens);
  return t.items ?? t.tokens ?? [];
}

/** Ende der Trennzeile einer Tabelle ab start, höchstens end: Kopfzeile und Trennzeile liegen davor */
function delimiterEnd(text: string, start: number, end: number): number {
  const header = text.indexOf("\n", start);
  if (header < 0 || header >= end) return end;
  const delimiter = text.indexOf("\n", header + 1);
  return delimiter < 0 || delimiter > end ? end : delimiter;
}

/**
 * Geschützte Stellen im Bereich [from, to) sammeln. Findet sich eine geschützte
 * Stelle nicht im Text wieder, gilt vorsichtshalber der ganze Bereich als
 * geschützt. tables bekommt je Tabelle ihren Anfang und das Ende ihrer Trennzeile.
 */
function collect(text: string, tokens: Token[], from: number, to: number, out: [number, number][], tables: [number, number][]): void {
  let cursor = from;
  for (const token of tokens) {
    const spot = locate(text, token.raw, cursor, to);
    if (PROTECTED_TYPES.has(token.type)) {
      if (!spot) {
        out.push([from, to]);
        return;
      }
      out.push([spot.start, spot.end]);
      if (token.type === "table") tables.push([spot.start, delimiterEnd(text, spot.start, spot.end)]);
    } else {
      const inner = children(token);
      if (inner.length) collect(text, inner, spot?.start ?? cursor, spot?.end ?? to, out, tables);
    }
    if (spot) cursor = spot.end;
  }
}

/**
 * Geschützte Stellen unkenntlich machen, Länge und Zeilen bleiben: Code
 * (Blöcke, eingerückt, inline), Zitate und Tabellen werden zu fill,
 * Leerzeilen darin bleiben leer.
 */
export function maskProtected(text: string, fill: string): string {
  return maskWithTables(text, fill).masked;
}

/** Wie maskProtected, dazu je Tabelle ihr Anfang und das Ende ihrer Trennzeile */
function maskWithTables(text: string, fill: string): { masked: string; tables: [number, number][] } {
  // Der Parser liest \r\n und \r als Zeilenende; gleich lang ersetzen, damit die Stellen stimmen
  const source = text.replace(/\r\n?/g, m => (m.length === 2 ? " \n" : "\n"));
  const ranges: [number, number][] = [];
  const tables: [number, number][] = [];
  collect(source, Lexer.lex(source, { gfm: true }), 0, source.length, ranges, tables);
  if (ranges.length === 0) return { masked: text, tables };
  ranges.sort((a, b) => a[0] - b[0]);
  let out = "";
  let from = 0;
  for (const [start, end] of ranges) {
    if (end <= from) continue;
    const begin = Math.max(start, from);
    out += text.slice(from, begin);
    out += text
      .slice(begin, end)
      .split("\n")
      .map(line => (line.trim() === "" ? line : fill.repeat(line.length)))
      .join("\n");
    from = end;
  }
  return { masked: out + text.slice(from), tables };
}

/** Öffnende Anführungszeichen und die Zeichen, die sie schließen */
const QUOTE_PAIRS: Record<string, string> = { '"': '"', "„": "“”", "“": "”", "«": "»", "»": "«" };

/** true, wenn text[start, end) innerhalb einer Zeile in Anführungszeichen steht */
function quotedAt(text: string, start: number, end: number): boolean {
  const lineStart = text.lastIndexOf("\n", start - 1) + 1;
  const lineEnd = text.indexOf("\n", end) < 0 ? text.length : text.indexOf("\n", end);
  let closers: string | null = null;
  for (const c of text.slice(lineStart, start)) {
    if (closers) {
      if (closers.includes(c)) closers = null;
    } else if (QUOTE_PAIRS[c]) {
      closers = QUOTE_PAIRS[c];
    }
  }
  const open = closers;
  return open !== null && [...text.slice(end, lineEnd)].some(c => open.includes(c));
}

/** Einmal je Originaltext vorbereiten; geprüft wird die öffnende Klammer. */
export function createTagGuard(text: string): (start: number, end: number) => boolean {
  const { masked, tables } = maskWithTables(text, " ");
  return (start, end) => {
    if (masked[start] === "[") return !quotedAt(masked, start, end);
    // Tabelle im Inhalt des Tags: Sie beginnt mit seiner Klammer, vor ihm steht also nichts, und er
    // reicht über Kopf- und Trennzeile. Ein Tag in einer Zelle oder ab der ersten Datenzeile bleibt geschützt.
    return text[start] === "[" && tables.some(([tableStart, afterDelimiter]) => tableStart === start && end > afterDelimiter);
  };
}

/**
 * Im Original suchen, nur am Anfang filtern. Vor dem Markdown-Lexer billig
 * auf Treffer prüfen; ohne Tags kostet etwa ein Verlaufseintrag keinen Lexer.
 * Wirkung und Anzeige verwenden dieselben Muster und dieselbe Entscheidung.
 */
export function findActiveTags(text: string, patterns: readonly RegExp[]): RegExpExecArray[] {
  const matches = patterns.flatMap(pattern => [...text.matchAll(pattern)]).sort((a, b) => a.index - b.index);
  if (!matches.length) return [];
  const isActive = createTagGuard(text);
  return matches.filter(m => isActive(m.index, m.index + m[0].length));
}

/** Nur wirksame Merk-Tags einer Antwort, je Zeile einer; kein Filter für fertige Tag-Listen. */
export function extractIntentTags(text: string): string {
  return findActiveTags(text, [INTENT_TAG]).map(m => m[0]).join("\n");
}
