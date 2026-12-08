/** Geänderte Dateien vom Merge-Base bis zum Arbeitsstand, einschließlich neuer Dateien. */
import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import ts from "typescript";
import { ImportGraph, repositoryRoot, testFiles } from "./check-graph";
import { processSignals, runProcesses, TEST_FLAGS } from "./check-processes";

export const MAX_FAST_FILES = 40;
export const FAST_TIMEOUT_MS = 180_000;
const FULL_CHECK = "Bitte bun run check verwenden; der volle Nachweis gehört in die CI.";
const GLOBAL_FILES = new Set(["package.json", "bun.lock", "bun.lockb", "bunfig.toml", "tsconfig.json", "tsconfig.tests.json", "tsconfig.browser.json", "types/browser.d.ts", "quality-exceptions.json", "eslint.config.mjs", "tests/preload-env.ts", ".env.example",
  "scripts/check-graph.ts", "scripts/check-processes.ts", "scripts/check-tests.ts", "scripts/check-fast.ts", "scripts/check-quality.ts", "scripts/check-exceptions.ts", "scripts/test-areas.ts"]);

function git(root: string, args: string[]): string {
  const result = Bun.spawnSync(["git", ...args], { cwd: root, stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0) throw new Error(`git ${args[0]} gescheitert: ${result.stderr.toString().trim()}`);
  return result.stdout.toString();
}

export function defaultBase(root: string): string {
  const refs = git(root, ["for-each-ref", "--format=%(refname:short)", "refs/heads", "refs/remotes"]).trim().split("\n");
  for (const name of ["webui", "master", "main"]) {
    if (refs.includes(name)) return name;
    const remote = refs.filter(ref => ref.endsWith(`/${name}`)).sort()[0];
    if (remote) return remote;
  }
  throw new Error("Kein Basis-Branch gefunden. Mit --base <Branch> festlegen.");
}

export function changedFiles(root: string, base = defaultBase(root)): { base: string; mergeBase: string; files: string[] } {
  const mergeBase = git(root, ["merge-base", "HEAD", base]).trim();
  const changed = git(root, ["diff", "--name-only", "--no-renames", "-z", mergeBase, "--"]);
  const added = git(root, ["ls-files", "--others", "--exclude-standard", "-z"]);
  return { base, mergeBase, files: [...new Set((changed + added).split("\0").filter(Boolean))].sort() };
}

/** Auch readFile(join(..., "datei.js")) und als Unterprozess gestartete Skripte. */
function pathLiterals(source: string): string[] {
  const literals: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isStringLiteralLike(node)) literals.push(node.text);
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile("reader.ts", source, ts.ScriptTarget.Latest, false, ts.ScriptKind.TSX));
  return literals;
}

export function selectTests(root: string, changed: string[], limit = MAX_FAST_FILES): string[] {
  if (!changed.length) throw new Error(`Keine geänderten Dateien gefunden. ${FULL_CHECK}`);
  const tests = testFiles(root);
  const graph = new ImportGraph(root, new Set(changed.filter(file => !existsSync(join(root, file)))));
  for (const file of tests) graph.add(file);
  if (existsSync(join(root, "tests/preload-env.ts"))) {
    graph.add("tests/preload-env.ts");
    for (const file of tests) graph.dependencies.get(file)!.add("tests/preload-env.ts");
  }
  const candidates = new Set([...git(root, ["ls-files", "--cached", "--others", "--exclude-standard", "-z"]).split("\0").filter(Boolean), ...changed]);
  const byName = new Map<string, string[]>();
  for (const file of candidates) {
    const name = basename(file);
    if (!byName.has(name)) byName.set(name, []);
    byName.get(name)!.push(file);
  }
  // Pfadleser nur in Tests und ihren Hilfsdateien: Auslieferungstabellen im
  // Produktcode sind kein Beleg dafür, dass ein Test das Asset wirklich prüft.
  for (const [file, deps] of graph.dependencies) {
    if (!file.startsWith("tests/") || !existsSync(join(root, file))) continue;
    const literals = pathLiterals(readFileSync(join(root, file), "utf8"));
    for (const value of literals) for (const target of byName.get(basename(value)) ?? []) {
      deps.add(target);
      graph.add(target);
    }
  }
  const selected = new Set<string>();
  const uncovered: string[] = [];
  for (const file of changed) {
    let hits: string[];
    if (GLOBAL_FILES.has(file) || file.endsWith("/quality-exceptions.json")) hits = tests;
    else {
      const affected = graph.dependents([file]);
      hits = tests.filter(test => affected.has(test));
      // SQL wird auch durch Verzeichnislisten geladen, ohne Dateinamen im Test.
      if (file.endsWith(".sql")) {
        const database = graph.dependents(["tests/pg-harness.ts"]);
        hits.push(...tests.filter(test => database.has(test)));
      }
      // Neue, auch rückdatierte Migrationen haben noch keinen Pfadleser im Importgraphen.
      if (file.startsWith("db/migrations/") && file.endsWith(".sql")) {
        hits.push(...tests.filter(test => test === "tests/schema-rollback-guard.test.ts"));
      }
    }
    if (!hits.length) uncovered.push(file);
    for (const test of hits) selected.add(test);
  }
  if (uncovered.length) throw new Error(`Keine sichere Testzuordnung für: ${uncovered.join(", ")}. ${FULL_CHECK}`);
  if (selected.size > limit) throw new Error(`Auswahl zu groß: ${selected.size} Testdateien, Grenze ${limit}. ${FULL_CHECK}`);
  return [...selected].sort();
}

export async function quickCheck(root: string, options: { base?: string; list?: boolean; signal?: AbortSignal; timeoutMs?: number; write?: (chunk: string) => void } = {}): Promise<number> {
  const write = options.write ?? (chunk => { process.stdout.write(chunk); });
  const line = (text: string) => write(`${text}\n`);
  const start = performance.now();
  const change = changedFiles(root, options.base);
  const selected = selectTests(root, change.files);
  line(`Basis ${change.base} (${change.mergeBase.slice(0, 12)}), ${change.files.length} geänderte Dateien, ${selected.length} Testdateien:`);
  for (const file of selected) line(`  ${file}`);
  line(`Auswahl: ${((performance.now() - start) / 1000).toFixed(2)} s`);
  if (options.list) { line("Nur Auswahl angezeigt; keine Prüfung ausgeführt."); return 0; }
  const timeout = new AbortController();
  const signal = options.signal ? AbortSignal.any([options.signal, timeout.signal]) : timeout.signal;
  const timer = setTimeout(() => timeout.abort(), Math.max(0, Math.min(options.timeoutMs ?? FAST_TIMEOUT_MS, FAST_TIMEOUT_MS) - (performance.now() - start)));
  try {
    for (const job of [
      { name: "Typprüfung", command: [process.execPath, "--no-env-file", "run", "typecheck"] },
      { name: "Betroffene Tests", command: [process.execPath, ...TEST_FLAGS, ...selected.map(file => `./${file}`)] },
    ]) {
      const code = await runProcesses([job], { cwd: root, concurrency: 1, signal, write: options.write });
      if (code !== 0) return code;
    }
    return 0;
  } finally {
    clearTimeout(timer);
    line(`Schnellprüfung gesamt: ${((performance.now() - start) / 1000).toFixed(2)} s`);
    if (timeout.signal.aborted) line(`Drei-Minuten-Grenze erreicht. ${FULL_CHECK}`);
  }
}

export function parseFastArgs(args: string[]): { base?: string; list?: boolean } {
  const options: { base?: string; list?: boolean } = {};
  while (args.length) {
    const arg = args.shift();
    if (arg === "--base" && args[0] && !args[0].startsWith("-")) options.base = args.shift();
    else if (arg === "--list") options.list = true;
    else throw new Error("Aufruf: bun run check:schnell [--base <Branch>] [--list]");
  }
  return options;
}

if (import.meta.main) {
  const signals = processSignals();
  try { process.exitCode = await quickCheck(repositoryRoot(), { ...parseFastArgs(process.argv.slice(2)), signal: signals.signal }); }
  catch (error) { console.error(error instanceof Error ? error.message : error); process.exitCode = 2; }
  finally { signals.close(); }
}
