/** Statische Prüfungen lesen Quelltext, sie importieren keinen Produkt-Einstieg. */
import { dirname, join, relative } from "node:path";
import { readFileSync } from "node:fs";
import { ESLint } from "eslint";
import ts from "typescript";
import { compareCounts, countDiagnosticTypes, countDirectives, readExceptions, sourceFiles, type Counts, type Exceptions } from "./check-exceptions";

function readCheckConfig(root: string, config: string): ts.ParsedCommandLine {
  const path = join(root, config);
  const parsed = ts.getParsedCommandLineOfConfigFile(path, { noEmit: true }, {
    ...ts.sys, onUnRecoverableConfigFileDiagnostic: diagnostic => { throw new Error(ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n")); },
  });
  if (!parsed || parsed.errors.length) throw new Error(ts.formatDiagnostics(parsed?.errors ?? [], formatHost(root)));
  return parsed;
}

export function createCheckProgram(root: string, config: string): ts.Program {
  const parsed = readCheckConfig(root, config);
  return ts.createProgram({ rootNames: parsed.fileNames, options: parsed.options });
}

function formatHost(root: string): ts.FormatDiagnosticsHost {
  return { getCanonicalFileName: file => file, getCurrentDirectory: () => root, getNewLine: () => "\n" };
}

export function checkTypes(root: string, program: ts.Program, exceptions: Exceptions): string[] {
  const diagnostics = ts.getPreEmitDiagnostics(program);
  const problems = compareCounts(countDiagnosticTypes(root, diagnostics), exceptions, "types");
  if (problems.length) problems.push(ts.formatDiagnostics(diagnostics, formatHost(root)));
  return problems;
}

export function checkBrowserTypes(root: string, program: ts.Program, exceptions: Exceptions): string[] {
  const problems: string[] = [];
  const checked = new Set(program.getRootFileNames());
  const excluded: Record<string, Counts> = {};
  for (const file of sourceFiles(root).filter(file => /^src\/(web|setup)\/public\/.*\.js$/.test(file))) {
    if (!checked.has(join(root, file))) excluded[file] = { excluded: 1 };
    else if (!/^\/\/\s*@ts-check(?:\r?\n|$)/.test(readFileSync(join(root, file), "utf8").trimStart())) {
      problems.push(`${file}: neue Browser-Dateien brauchen // @ts-check in der ersten Zeile`);
    }
  }
  problems.push(...compareCounts(excluded, exceptions, "browser"));
  const diagnostics = ts.getPreEmitDiagnostics(program);
  if (diagnostics.length) problems.push(ts.formatDiagnostics(diagnostics, formatHost(root)));
  return problems;
}

export async function checkLint(root: string, program: ts.Program | ts.Program[], files: string[], exceptions: Exceptions): Promise<string[]> {
  const eslint = new ESLint({
    cwd: root,
    overrideConfigFile: join(dirname(import.meta.dir), "eslint.config.mjs"),
    // Das bereits geprüfte Programm wiederverwenden statt es erneut aufzubauen.
    overrideConfig: [{ files: ["**/*.ts", "**/*.js"], languageOptions: { parserOptions: { project: false, programs: Array.isArray(program) ? program : [program] } } }],
  });
  const results = await eslint.lintFiles(files);
  const counts: Record<string, Counts> = {};
  const fatal: string[] = [];
  for (const result of results) {
    const file = relative(root, result.filePath).replaceAll("\\", "/");
    for (const message of result.messages) {
      if (!message.ruleId || message.fatal) { fatal.push(`${file}:${message.line}: ${message.message}`); continue; }
      const rules = counts[file] ??= {};
      rules[message.ruleId] = (rules[message.ruleId] ?? 0) + 1;
    }
  }
  const problems = [...fatal, ...compareCounts(counts, exceptions, "lint")];
  if (problems.length) {
    for (const result of results) {
      const file = relative(root, result.filePath).replaceAll("\\", "/");
      for (const message of result.messages) {
        if (message.ruleId && counts[file]?.[message.ruleId] !== exceptions[file]?.lint?.[message.ruleId]) {
          problems.push(`${file}:${message.line}:${message.column}: ${message.ruleId}: ${message.message}`);
        }
      }
    }
  }
  return problems;
}

export async function qualityCheck(root: string, args: string[] = []): Promise<number> {
  if (args.some(arg => !["--tests", "--browser", "--lint"].includes(arg)) || args.length > 1) throw new Error("Aufruf: bun run check:quality | typecheck:tests | typecheck:browser | check:lint");
  const start = performance.now();
  const exceptions = readExceptions(root);
  const browser = args[0] !== "--tests" ? createCheckProgram(root, "tsconfig.browser.json") : undefined;
  const program = args[0] !== "--browser" ? createCheckProgram(root, args[0] === "--lint" ? "tsconfig.json" : "tsconfig.tests.json") : undefined;
  const problems = program && args[0] !== "--lint" ? checkTypes(root, program, exceptions) : [];
  if (browser) problems.push(...checkBrowserTypes(root, browser, exceptions));
  if (program && browser) {
    const product = readCheckConfig(root, "tsconfig.json");
    problems.push(...await checkLint(root, [program, browser], [...product.fileNames, ...browser.getRootFileNames().filter(file => file.endsWith(".js"))], exceptions));
    problems.push(...compareCounts(countDirectives(root), exceptions, "directives"));
  }
  for (const problem of problems) console.error(problem);
  console.log(`Statische Prüfung ${args[0] ?? "gesamt"}: ${((performance.now() - start) / 1000).toFixed(2)} s, ${problems.length ? "FEHLER" : "OK"}`);
  return problems.length ? 1 : 0;
}

if (import.meta.main) {
  try { process.exitCode = await qualityCheck(dirname(import.meta.dir), process.argv.slice(2)); }
  catch (error) { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; }
}
