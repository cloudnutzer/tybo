/**
 * Wächter gegen einen Hänger des ganzen Testlaufs (Issues #744 und #746).
 *
 * Eine Abfrage von Bun SQL (`conn.unsafe(...)` oder sql`...`) startet erst,
 * wenn jemand sie awaited. `expect(abfrage).rejects` und `.resolves` warten
 * auf sie, ohne sie zu starten. Unter Bun 1.3.10 (die Version der CI) kommt
 * die Abfrage dann nie beim Server an, der Test läuft ins Zeitlimit, und
 * danach endet der Testprozess nicht mehr: Der Lauf stand bis zum Abbruch
 * durch GitHub. Bun 1.4.4 startet die Abfrage, lokal fällt das also nicht auf.
 *
 * Ein Test, der den Hänger selbst auslöst, würde die CI wieder anhalten.
 * Deshalb hält dieser Wächter das Muster aus den Testdateien heraus.
 * Stattdessen: direkt awaiten, etwa mit pgErrno aus tests/pg-harness.ts.
 */
import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = join(import.meta.dir, "..");
const SELF = "tests/bun-sql-expect.test.ts";

/**
 * Quelltext gleicher Länge, in dem der Inhalt von Zeichenketten und Kommentaren
 * durch Leerzeichen ersetzt ist. Anführungszeichen, Backticks und Zeilenenden bleiben,
 * damit Stellen und Zeilennummern stimmen. Einfache und doppelte Anführungszeichen
 * enden spätestens am Zeilenende.
 */
export function codeOnly(source: string): string {
  const out = source.split("");
  const blank = (from: number, to: number) => {
    for (let i = from; i < to; i++) if (out[i] !== "\n") out[i] = " ";
  };
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (c === "/" && source[i + 1] === "/") {
      const stop = source.indexOf("\n", i);
      const to = stop < 0 ? source.length : stop;
      blank(i, to);
      i = to;
    } else if (c === "/" && source[i + 1] === "*") {
      const stop = source.indexOf("*/", i + 2);
      const to = stop < 0 ? source.length : stop + 2;
      blank(i, to);
      i = to - 1;
    } else if (c === '"' || c === "'" || c === "`") {
      let j = i + 1;
      for (; j < source.length && source[j] !== c; j++) {
        if (source[j] === "\\") j++;
        else if (source[j] === "\n" && c !== "`") break;
      }
      blank(i + 1, Math.min(j, source.length));
      i = j;
    }
  }
  return out.join("");
}

/** Stelle der Klammer, die die bei open geöffnete schließt */
function closingParen(code: string, open: number): number {
  let depth = 0;
  for (let i = open; i < code.length; i++) {
    if (code[i] === "(") depth++;
    else if (code[i] === ")" && --depth === 0) return i;
  }
  return -1;
}

/** Abfrage von Bun SQL, die noch niemand gestartet hat: kein await, keine Funktion, kein then oder execute */
function lazyQuery(argument: string): boolean {
  const arg = argument.trim();
  if (arg.startsWith("await ") || arg.includes("=>") || arg.startsWith("function") || arg.startsWith("async ")) return false;
  if (/\.(then|catch|finally|execute)\s*\(/.test(arg)) return false;
  return /\.unsafe\s*\(/.test(arg) || /^[\w.$]*(sql|admin|tx)\s*`/i.test(arg);
}

/** Zeilennummern, an denen expect(<Abfrage>) mit .rejects oder .resolves weitergeht */
export function lazyQueryExpectations(source: string): number[] {
  const code = codeOnly(source);
  const lines: number[] = [];
  for (const match of code.matchAll(/\bexpect\s*\(/g)) {
    const open = match.index + match[0].length - 1;
    const close = closingParen(code, open);
    if (close < 0) continue;
    if (!/^\s*\.\s*(rejects|resolves)\b/.test(code.slice(close + 1, close + 40))) continue;
    if (lazyQuery(code.slice(open + 1, close))) lines.push(code.slice(0, match.index).split("\n").length);
  }
  return lines;
}

function testFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "node_modules" ? [] : testFiles(path);
    return /\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

test("der Wächter erkennt das Muster und lässt die erlaubten Schreibweisen durch", () => {
  const bad = [
    'await expect(client.unsafe("SELECT public.message_identity_ready()")).rejects.toThrow();',
    'await expect(pg.admin.unsafe("SELECT f(1, (2))", [")"])).resolves.toHaveLength(1);',
    "await expect(\n  conn.unsafe(`SELECT 1`),\n).rejects.toThrow();",
    "await expect(sql`SELECT 1`).rejects.toThrow();",
    "await expect(pg.admin`SELECT 1`).resolves.toEqual([]);",
  ];
  for (const source of bad) expect(lazyQueryExpectations(source)).toEqual([1]);
  expect(lazyQueryExpectations(`const a = 1;\n\n${bad[0]}`)).toEqual([3]);
  const good = [
    'expect(await conn.unsafe("SELECT 1")).toHaveLength(1);',
    'expect(await pgErrno(() => client.unsafe("SELECT f()"))).toBe("42501");',
    'await expect((async () => conn.unsafe("SELECT 1"))()).rejects.toThrow();',
    'await expect(conn.unsafe("SELECT 1").execute()).rejects.toThrow();',
    'await expect(conn.unsafe("SELECT 1").then(rows => rows)).resolves.toHaveLength(1);',
    'await expect(memory.searchFacts("unsafe(", 5)).rejects.toThrow("Fakten suchen gescheitert");',
    'expect(text).toContain("expect(conn.unsafe(x)).rejects");',
    '// await expect(conn.unsafe("SELECT 1")).rejects.toThrow();',
    '/* await expect(conn.unsafe("SELECT 1")).rejects.toThrow(); */',
  ];
  for (const source of good) expect(lazyQueryExpectations(source)).toEqual([]);
});

test("keine Testdatei gibt eine Abfrage von Bun SQL an expect().rejects oder expect().resolves", () => {
  const found = [join(ROOT, "tests"), join(ROOT, "src")]
    .flatMap(testFiles)
    .map(path => ({ file: relative(ROOT, path), lines: lazyQueryExpectations(readFileSync(path, "utf8")) }))
    .filter(hit => hit.file !== SELF && hit.lines.length > 0)
    .map(hit => `${hit.file}:${hit.lines.join(",")}`);
  expect(found).toEqual([]);
});
