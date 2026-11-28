/** Gemeinsame Quelltext-Prüfungen für öffentliche und gesonderte Kanaltests. */
import { readdirSync } from "node:fs";
import { join } from "node:path";

export function sourceFiles(root: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const p = join(root, entry.name);
    if (entry.isDirectory()) out.push(...sourceFiles(p));
    else if (entry.name.endsWith(".ts")) out.push(p);
  }
  return out;
}

/** Argument-Objekt eines Aufrufs name({ ... }) per Klammerzählung */
export function callArgs(source: string, name: string): string[] {
  const found: string[] = [];
  let at = source.indexOf(`${name}({`);
  while (at >= 0) {
    let depth = 0;
    let i = at + name.length + 1;
    const start = i;
    for (; i < source.length; i++) {
      if (source[i] === "{") depth++;
      else if (source[i] === "}" && --depth === 0) break;
    }
    found.push(source.slice(start, i + 1));
    at = source.indexOf(`${name}({`, i);
  }
  return found;
}

const ENGLISH_SIGNAL = /\b(?:please|sorry|something\s+went\s+wrong|could\s+not|try\s+again|is\s+not\s+configured|i['’]m\s+having|no\s+(?:active|stored)|error\s+resuming|active\s+goals|nothing\s+new\s+today)\b/i;

export function englishUserTextFindings(path: string, source: string): string[] {
  return source.split("\n").flatMap((line, index) =>
    ENGLISH_SIGNAL.test(line) ? [`${path}:${index + 1}: ${line.trim()}`] : [],
  );
}
