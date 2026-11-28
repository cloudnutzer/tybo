/**
 * Rückfrage-Tags [FRAGE: Frage | Antwort ...] finden (Issue #336), geteilt
 * vom Chat-Kern (src/lib/turn-questions.ts: Erkennung) und der Anzeige
 * (markdown.ts: lesbar machen), damit beide dieselben Tags meinen. Ohne
 * Nebenwirkungen; der gemeinsame Schutz in src/lib/tag-protocol.ts lädt
 * ausschließlich marked, auch im eigenständigen Web-Server.
 *
 * Geschützt sind Code (Blöcke mit Zaun, eingerückte Blöcke, Inline-Code),
 * Zitate und Tags in Anführungszeichen: dort ist ein Tag nur erwähnt. Code
 * und Zitate bestimmt derselbe Markdown-Parser, der die Antwort im Browser
 * rendert; so gilt als geschützt, was dort als Code oder Zitat erscheint
 * (auch Inline-Code über mehrere Zeilen und Zitat-Fortsetzungen ohne ">").
 * Tabellen zählen ebenfalls als geschützt.
 */

import { createTagGuard } from "../lib/tag-protocol";

/** Höchstzahl der Antworten, wie ASK_OPTIONS_MAX in ask-choices.ts */
export const QUESTION_OPTIONS_MAX = 8;

const TAG = /\[FRAGE:([^\]\n]*)\]/gi;
const TAG_START = /\[FRAGE:/gi;
export const sameAnswer = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();

export interface ParsedTag {
  question: string;
  options: string[];
  valid: boolean;
}

function parseTag(inner: string): ParsedTag {
  const [head = "", ...rest] = inner.split("|").map(p => p.replace(/\s+/g, " ").trim());
  const options = rest.filter(Boolean);
  const valid =
    head !== "" &&
    rest.length > 0 &&
    options.length === rest.length &&
    options.length <= QUESTION_OPTIONS_MAX &&
    new Set(options.map(sameAnswer)).size === options.length;
  return { question: head, options, valid };
}

export interface TagSpot {
  start: number;
  end: number;
  tag: ParsedTag;
}

/**
 * Tags außerhalb der geschützten Stellen: vollständige (spots) und ob
 * daneben ein angefangener oder anders kaputter Tag steht (broken)
 */
export function findTags(reply: string): { spots: TagSpot[]; broken: boolean } {
  // Ohne Tag nichts zu parsen (die Anzeige ruft das für jede Nachricht auf)
  if (!/\[FRAGE:/i.test(reply)) return { spots: [], broken: false };
  const isActive = createTagGuard(reply);
  const spots: TagSpot[] = [];
  const covered = new Set<number>();
  for (const m of reply.matchAll(TAG)) {
    const start = m.index!;
    const end = start + m[0].length;
    covered.add(start);
    if (!isActive(start, end)) continue;
    spots.push({ start, end, tag: parseTag(reply.slice(start + "[FRAGE:".length, end - 1)) });
  }
  const broken = [...reply.matchAll(TAG_START)].some(
    m => !covered.has(m.index!) && isActive(m.index!, m.index! + m[0].length)
  );
  return { spots, broken };
}

/** Vollständige Tags außerhalb von Code, Zitat und Anführungszeichen, für die Anzeige (src/web/markdown.ts) */
export function questionTagSpans(reply: string): { start: number; end: number; question: string; options: string[] }[] {
  return findTags(reply).spots.map(s => ({ start: s.start, end: s.end, question: s.tag.question, options: s.tag.options }));
}
