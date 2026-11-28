/** Gezählt wird je Datei und Kategorie, damit der Abbau im Diff sichtbar bleibt. */
import { existsSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";

export type Counts = Record<string, number>;
export type Category = "types" | "lint" | "directives" | "browser";
export interface FileExceptions { types?: Counts; lint?: Counts; directives?: Counts; browser?: Counts }
export interface ExceptionFile {
  version: 1;
  initial: Record<Category, number>;
  files: Record<string, FileExceptions>;
}
export type Exceptions = Record<string, FileExceptions>;

export function readExceptions(root: string): Exceptions {
  // Optionale Ergänzungen werden beim Export mitsamt ihrem Ordner entfernt.
  const paths = ["quality-exceptions.json", ...new Bun.Glob("scripts/*/quality-exceptions.json").scanSync({ cwd: root })];
  const entries: Exceptions = {};
  for (const path of paths) {
    const data: ExceptionFile = JSON.parse(readFileSync(join(root, path), "utf8"));
    if (data.version !== 1) throw new Error(`${path}: unbekanntes Ausnahmeformat`);
    for (const [file, value] of Object.entries(data.files)) {
      if (entries[file]) throw new Error(`${file}: doppelte Ausnahmen`);
      if (!existsSync(join(root, file))) throw new Error(`${file}: veraltete Ausnahme entfernen`);
      for (const [category, counts] of Object.entries(value)) {
        if (!["types", "lint", "directives", "browser"].includes(category)) throw new Error(`${file}: unbekannte Kategorie ${category}`);
        if (category === "types" && !file.startsWith("tests/")) throw new Error(`${file}: Produkt-Typfehler sind nicht ausnehmbar`);
        for (const count of Object.values(counts)) {
          if (typeof count !== "number" || !Number.isInteger(count) || count <= 0) throw new Error(`${file}: ungültige Ausnahmezahl`);
        }
      }
      entries[file] = value;
    }
  }
  return entries;
}

export function compareCounts(actual: Record<string, Counts>, exceptions: Exceptions, category: Category): string[] {
  const problems: string[] = [];
  const files = new Set([...Object.keys(actual), ...Object.keys(exceptions).filter(file => exceptions[file][category])]);
  for (const file of [...files].sort()) {
    const found = actual[file] ?? {}, expected = exceptions[file]?.[category] ?? {};
    for (const rule of new Set([...Object.keys(found), ...Object.keys(expected)])) {
      if ((found[rule] ?? 0) !== (expected[rule] ?? 0)) {
        problems.push(`${file}: ${category}/${rule}: ${found[rule] ?? 0} statt ${expected[rule] ?? 0}. Fehler beheben oder gesunkene Ausnahmezahl nachziehen.`);
      }
    }
  }
  return problems;
}

export function countDiagnosticTypes(root: string, diagnostics: readonly ts.Diagnostic[]): Record<string, Counts> {
  const result: Record<string, Counts> = {};
  for (const diagnostic of diagnostics) {
    const file = diagnostic.file ? relative(root, diagnostic.file.fileName).replaceAll("\\", "/") : "<Konfiguration>";
    const counts = result[file] ??= {};
    const code = `TS${diagnostic.code}`;
    counts[code] = (counts[code] ?? 0) + 1;
  }
  return result;
}

/** Kommentare aus dem Syntaxbaum, keine Beispieltexte in Strings. */
export function directiveCounts(file: string, text: string): Counts {
  if (!/@ts-|eslint-disable/.test(text)) return {};
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const comments = new Map<number, ts.CommentRange>();
  function visit(node: ts.Node) {
    for (const range of [...ts.getLeadingCommentRanges(text, node.pos) ?? [], ...ts.getTrailingCommentRanges(text, node.end) ?? []]) comments.set(range.pos, range);
    ts.forEachChild(node, visit);
  }
  visit(source);
  const counts: Counts = {};
  for (const range of comments.values()) {
    const raw = text.slice(range.pos, range.end);
    // TypeScript akzeptiert auch /// und Direktiven am Ende mehrzeiliger Kommentare.
    const lastLine = range.kind === ts.SyntaxKind.MultiLineCommentTrivia ? raw.slice(raw.lastIndexOf("\n") + 1) : raw;
    const comment = lastLine.trimStart().replace(/^[/*]+\s*/, "");
    const directive = /^(?:@ts-(expect-error|ignore|nocheck)\b|(eslint-disable(?:-next-line|-line)?)\b)/.exec(comment);
    if (directive) {
      const key = directive[1] ? `@ts-${directive[1]}` : directive[2];
      counts[key] = (counts[key] ?? 0) + 1;
    }
    // Mehrzeilige ESLint-Abschaltungen beginnen in der ersten Kommentarzeile.
    if (!directive && range.kind === ts.SyntaxKind.MultiLineCommentTrivia) {
      const disabled = /^\/\*\s*(eslint-disable(?:-next-line|-line)?)\b/.exec(raw);
      if (disabled) counts[disabled[1]] = (counts[disabled[1]] ?? 0) + 1;
    }
  }
  return counts;
}

export function sourceFiles(root: string): string[] {
  return [...new Bun.Glob("{src,scripts,setup,deploy,tests,types}/**/*.{ts,js,mjs}").scanSync({ cwd: root })]
    .filter(file => !file.split("/").includes("vendor")).sort();
}

export function countDirectives(root: string): Record<string, Counts> {
  const result: Record<string, Counts> = {};
  for (const file of sourceFiles(root)) {
    const counts = directiveCounts(file, readFileSync(join(root, file), "utf8"));
    if (Object.keys(counts).length) result[file] = counts;
  }
  return result;
}
