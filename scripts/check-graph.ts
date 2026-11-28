/** Importketten lesen, ohne Anwendungscode auszuführen. */
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { extname, join, posix } from "node:path";

export const TEST_FILE = /(?:[._](?:test|spec))\.[cm]?[jt]sx?$/;
export const CODE_FILE = /\.[cm]?[jt]sx?$/;

export function filesBelow(root: string, dir: string): string[] {
  if (!existsSync(join(root, dir))) return [];
  return readdirSync(join(root, dir), { withFileTypes: true }).flatMap(entry => {
    const file = posix.join(dir, entry.name);
    return entry.isDirectory() ? filesBelow(root, file) : entry.isFile() ? [file] : [];
  }).sort();
}

export function testFiles(root: string): string[] {
  return [...filesBelow(root, "tests"), ...filesBelow(root, "src/lib/voice-bridge")].filter(file => TEST_FILE.test(file));
}

export class ImportGraph {
  readonly dependencies = new Map<string, Set<string>>();
  constructor(readonly root: string, readonly missingFiles = new Set<string>()) {}

  resolve(from: string, specifier: string): string | undefined {
    if (!specifier.startsWith(".")) return;
    const base = posix.normalize(posix.join(posix.dirname(from), specifier));
    if (base.startsWith("../")) return;
    const candidates = [base, ...[".ts", ".tsx", ".js", ".jsx", ".mts", ".mjs", ".cts", ".cjs", "/index.ts", "/index.js"].map(ext => base + ext)];
    if (/\.[cm]?js$/.test(base)) candidates.push(base.replace(/js$/, "ts"));
    return candidates.find(file => this.missingFiles.has(file) || (existsSync(join(this.root, file)) && statSync(join(this.root, file)).isFile()));
  }

  add(file: string): void {
    if (this.dependencies.has(file)) return;
    const imports = new Set<string>();
    this.dependencies.set(file, imports);
    if (!CODE_FILE.test(file) || !existsSync(join(this.root, file))) return;
    const loader = /[jt]sx$/.test(extname(file)) ? "tsx" : "ts";
    const source = readFileSync(join(this.root, file), "utf8").replace(/^#![^\n]*/, "");
    const scanned = new Bun.Transpiler({ loader }).scanImports(source);
    for (const item of scanned) {
      const target = this.resolve(file, item.path);
      if (target) { imports.add(target); this.add(target); }
    }
  }

  dependents(changed: Iterable<string>): Set<string> {
    const reverse = new Map<string, Set<string>>();
    for (const [file, deps] of this.dependencies) for (const dep of deps) {
      if (!reverse.has(dep)) reverse.set(dep, new Set());
      reverse.get(dep)!.add(file);
    }
    const affected = new Set(changed);
    for (const file of affected) for (const parent of reverse.get(file) ?? []) affected.add(parent);
    return affected;
  }
}

export function repositoryRoot(): string {
  return join(import.meta.dir, "..");
}
