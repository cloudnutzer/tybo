/** agy-eigene Suchorte und Manifeste. Nur eine Ebene, außer ausdrücklich genannten Einträgen. */
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import type { AgySkillReaders, AgySkillsInput } from "./agy-skills";
import { NAME } from "./codex-skills";

export interface AgySkillSource {
  folder: string;
  name: string;
  target: string;
  identity: string;
  headIdentity?: string;
  native: boolean;
  /** CLI-Home, persönliche Projektquellen, Workspace, globale Konfiguration, Claude-Projekt, Claude-Home. */
  rank: number;
  excluded: boolean;
  matchNames: string[];
  problem?: "head" | "name" | "link_missing";
}
interface Scope { native: boolean; rank: number }
interface Filter { include_only?: string[]; exclude?: string[] }
interface ManifestEntry extends Filter { path: string }
const folders = [".agents", ".agent", "_agents", "_agent"];
const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === "ENOENT";
const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
const key = (value: string) => value.toLowerCase();

export function discoverAgySkills(input: AgySkillsInput, io: AgySkillReaders) {
  const sources: AgySkillSource[] = [];
  const excludes = new Set<string>();
  let state: "ok" | "unknown" = "ok";
  const unreadable = (path: string, error?: unknown) => { state = "unknown"; input.onError?.(path, error); };
  const stat = (path: string, follow = true) => {
    try { return follow ? io.stat(path) : io.lstat(path); }
    catch (error) { if (!missing(error)) unreadable(path, error); }
  };
  const json = (path: string, required = false) => {
    try {
      const data = record(JSON.parse(io.text(path)));
      if (!data) unreadable(path);
      return data;
    } catch (error) { if (required || !missing(error) || stat(path, false)) unreadable(path, error); }
  };
  const children = (path: string) => {
    try { return io.children(path); }
    catch (error) { if (!missing(error) || stat(path, false)) unreadable(path, error); return []; }
  };
  const matches = (patterns: readonly string[] | undefined, names: string[]) =>
    patterns?.some(pattern => names.some(name => key(name) === key(pattern))) ?? false;
  const add = (target: string, scope: Scope, filters: Filter[] = [], relativeName = basename(target)) => {
    const folder = basename(target);
    const info = stat(target);
    if (!info?.isDirectory()) {
      if (stat(target, false)?.isSymbolicLink()) sources.push({ folder, name: folder, target, identity: target,
        ...scope, excluded: false, matchNames: [folder], problem: "link_missing" });
      return;
    }
    const file = join(target, "SKILL.md");
    if (!stat(file, false)) return;
    const head = io.head(file, error => input.onError?.(file, error));
    const name = head?.name ?? folder;
    let identity = target, headIdentity: string | undefined;
    try {
      identity = io.realpath(target);
      if (head) headIdentity = io.realpath(file);
    } catch (error) { unreadable(file, error); }
    const names = [folder, name, relativeName];
    const excluded = filters.some(filter => matches(filter.exclude, names)
      || (filter.include_only !== undefined && !matches(filter.include_only, names)));
    sources.push({ folder, name, target, identity, headIdentity, ...scope, excluded, matchNames: names,
      ...(!head ? { problem: "head" as const } : !NAME.test(name) || !NAME.test(folder) ? { problem: "name" as const } : {}) });
  };
  const scan = (path: string, scope: Scope, filters: Filter[] = [], direct = false) => {
    if (direct && basename(path) === "SKILL.md") { add(dirname(path), scope, filters); return; }
    if (direct && stat(join(path, "SKILL.md"), false)) { add(path, scope, filters); return; }
    for (const folder of children(path)) add(join(path, folder), scope, filters, folder);
    // Nur ausdrücklich genannte verschachtelte Skills, keine rekursive Quellensuche.
    for (const filter of filters) for (const name of filter.include_only ?? []) {
      if (!name.includes("/") || isAbsolute(name) || name.split("/").includes("..")) continue;
      add(join(path, name), scope, filters, name);
    }
  };
  const strings = (value: unknown): value is string[] => Array.isArray(value) && value.every(item => typeof item === "string" && !!item.trim());
  const entries = (value: unknown, path: string): ManifestEntry[] => {
    if (value === undefined) return [];
    if (!Array.isArray(value)) { unreadable(path); return []; }
    const valid: ManifestEntry[] = [];
    for (const raw of value) {
      const entry = record(raw);
      if (!entry || typeof entry.path !== "string" || !entry.path.trim() || entry.path.startsWith("~")
        || Object.keys(entry).some(name => !["path", "include_only", "exclude"].includes(name))
        || ["include_only", "exclude"].some(name => entry[name] !== undefined && !strings(entry[name]))) {
        unreadable(path); continue;
      }
      valid.push(entry as unknown as ManifestEntry);
    }
    return valid;
  };
  let manifests = 0;
  const manifest = (path: string, base: string, repo: string | undefined, scope: Scope,
    filters: Filter[] = [], chain: string[] = [], required = false) => {
    if (++manifests > 128 || chain.length > 32) { unreadable(path); return; }
    const data = json(path, required);
    if (!data) return;
    let identity: string;
    try { identity = io.realpath(path); } catch (error) { unreadable(path, error); return; }
    if (chain.includes(identity)) { unreadable(path); return; }
    if (Object.keys(data).some(name => !["entries", "inherits", "exclude"].includes(name))
      || (data.exclude !== undefined && !strings(data.exclude))) { unreadable(path); return; }
    for (const name of (data.exclude as string[] | undefined) ?? []) excludes.add(key(name));
    const locate = (entry: ManifestEntry) => {
      const path = resolve(base, entry.path);
      return isAbsolute(entry.path) || stat(path, false) || !repo ? path : resolve(repo, entry.path);
    };
    for (const entry of entries(data.entries, path)) {
      const target = locate(entry);
      if (!stat(target, false)) { unreadable(path); continue; }
      scan(target, scope, [...filters, entry], true);
    }
    for (const entry of entries(data.inherits, path)) {
      // Globale persönliche Manifeste verlangen absolute Verweise in inherits.
      if (base === join(input.home, ".gemini", "config") && !isAbsolute(entry.path)) { unreadable(path); continue; }
      const target = locate(entry);
      const parent = dirname(target);
      const inheritedBase = folders.includes(basename(parent)) ? dirname(parent) : parent;
      manifest(target, inheritedBase, repo, scope, [...filters, entry], [...chain, identity], true);
    }
  };

  let cwd: string;
  try {
    if (!isAbsolute(input.cwd) || !isAbsolute(input.home) || !isAbsolute(input.root)) throw new Error("Pfade fehlen");
    cwd = io.realpath(input.cwd);
  } catch (error) { input.onError?.(input.cwd, error); return { sources, excludes, state: "unknown" as const }; }
  const parents: string[] = [];
  let repo: string | undefined;
  for (let dir = cwd; ; dir = dirname(dir)) {
    parents.push(dir);
    if (stat(join(dir, ".git"), false)) { repo = dir; break; }
    if (dirname(dir) === dir) break;
  }
  // Ohne Repository betrachtet agy ausschließlich cwd, nicht dessen Eltern.
  const workspaces = repo ? parents : [cwd];
  for (const path of [join(input.home, ".gemini", "antigravity-cli", "skills"), join(input.home, ".gemini", "skills")]) {
    scan(path, { native: true, rank: 100 });
  }
  const global = join(input.home, ".gemini", "config");
  scan(join(global, "skills"), { native: true, rank: 70 });
  manifest(join(global, "skills.json"), global, undefined, { native: true, rank: 70 });
  for (const dir of workspaces) for (const folder of folders) {
    const base = join(dir, folder);
    scan(join(base, "skills"), { native: true, rank: 80 });
    manifest(join(base, "skills.json"), dir, repo, { native: true, rank: 80 });
  }
  if (repo) {
    const personal = json(join(repo, ".gemini", "config.json"))?.personal_customization_dir;
    if (personal !== undefined) {
      if (typeof personal !== "string" || !personal.trim() || (personal.includes("{user}") && !input.user)) unreadable(join(repo, ".gemini", "config.json"));
      else for (const folder of folders) {
        const base = join(resolve(repo, personal.replaceAll("{user}", input.user ?? "")), folder);
        scan(join(base, "skills"), { native: true, rank: 90 });
        manifest(join(base, "skills.json"), repo, repo, { native: true, rank: 90 });
      }
    }
  }
  for (const [base, rank] of [[input.root, 20], [input.home, 10]] as const) {
    scan(join(base, ".claude", "skills"), { native: false, rank });
  }
  for (const source of sources) {
    if (source.rank !== 100 && matches([...excludes], source.matchNames)) source.excluded = true;
  }
  return { sources, excludes, state };
}
