/** Lesender Skill-Bestand. Keine CLI, Anmeldung, Installation oder Ausführung von Skill-Code. */
import { lstatSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, sep } from "node:path";
import { userInfo } from "node:os";
import type { SkillItem, ToolInventory } from "../../web/tool-parity-types";
import { safeMcpName } from "./codex-mcp";
import { NAME, skillHead } from "./codex-skills";
import { discoverAgySkills, type AgySkillSource } from "./agy-skill-discovery";
import type { ToolSourceError } from "./tool-source-issues";

/** Zwei bestandene Live-Turns am 29.11.2026; siehe docs/webui/agy-mcp.md. */
export const AGY_SKILLS_VERIFIED_VERSION = "1.5.18";

export interface AgySkillsInput { root: string; cwd: string; home: string; version?: string; user?: string; platform?: NodeJS.Platform; onError?: ToolSourceError }
const verified = (input: Pick<AgySkillsInput, "version" | "platform">) =>
  input.version === AGY_SKILLS_VERIFIED_VERSION && (input.platform ?? process.platform) === "darwin";
export function agySkillUser(env: Readonly<Record<string, string | undefined>>): string | undefined {
  if (env.USER || env.USERNAME) return env.USER || env.USERNAME;
  try { return userInfo().username; } catch { return undefined; }
}
export const agySkillReaders = {
  text: (path: string) => readFileSync(path, "utf8"),
  children: (path: string) => readdirSync(path).sort(),
  stat: statSync,
  lstat: lstatSync,
  realpath: (path: string) => realpathSync(path),
  head: skillHead,
};
export type AgySkillReaders = typeof agySkillReaders;
let currentReaders = agySkillReaders;
export function setAgySkillReadersForTests(value: AgySkillReaders | null): void { currentReaders = value ?? agySkillReaders; }
export interface AgySkillsPlan {
  state: "ok" | "unknown";
  skills: SkillItem[];
  limits: NonNullable<ToolInventory["skillLimits"]>;
  links: { name: string; target: string }[];
}
const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === "ENOENT";
const safe = (name: string) => NAME.test(name) ? name : safeMcpName(name);

/** Nur dokumentierte Konfigurationen und 8-KB-Köpfe. Plugin-Namen haben einen eigenen Namensraum. */
export function inspectAgySkills(input: AgySkillsInput, io: AgySkillReaders = currentReaders): AgySkillsPlan {
  const result: AgySkillsPlan = { state: "ok", skills: [], links: [], limits: [
    { id: "plugins", reason: "separate_approval" }, { id: "connectors", reason: "separate_approval" },
    { id: "hooks", reason: "not_transferred" },
  ] };
  const unreadable = (path: string, error?: unknown) => { result.state = "unknown"; input.onError?.(path, error); };
  if (![input.root, input.cwd, input.home].every(isAbsolute)) { unreadable(input.root); return result; }
  const pluginTargets: string[] = [];
  const json = (path: string): Record<string, unknown> | undefined => {
    try {
      const data = record(JSON.parse(io.text(path)));
      if (!data) unreadable(path);
      return data;
    } catch (error) { if (!missing(error)) unreadable(path, error); }
  };
  const children = (path: string): string[] => {
    try { return io.children(path); }
    catch (error) { if (!missing(error)) unreadable(path, error); return []; }
  };
  const enabled = new Map<string, boolean>();
  for (const path of [join(input.home, ".claude", "settings.json"), join(input.root, ".claude", "settings.json"),
    join(input.root, ".claude", "settings.local.json")]) {
    const raw = json(path)?.enabledPlugins;
    if (raw === undefined) continue;
    const entries = record(raw);
    if (!entries) { unreadable(path); continue; }
    for (const [name, value] of Object.entries(entries)) {
      if (typeof value !== "boolean") unreadable(path);
      else enabled.set(name, value);
    }
  }
  const pluginFile = join(input.home, ".claude", "plugins", "installed_plugins.json");
  const installed = json(pluginFile);
  const plugins = record(installed?.plugins);
  if (installed && !plugins) unreadable(pluginFile);
  for (const [plugin, versions] of Object.entries(plugins ?? {})) {
    if (!Array.isArray(versions)) { unreadable(pluginFile); continue; }
    for (const version of versions) {
      const path = record(version)?.installPath;
      if (typeof path !== "string" || !isAbsolute(path)) { unreadable(pluginFile); continue; }
      try { pluginTargets.push(io.realpath(path)); } catch (error) { unreadable(pluginFile, error); }
      for (const folder of children(join(path, "skills"))) {
        const head = io.head(join(path, "skills", folder, "SKILL.md"), error => input.onError?.(pluginFile, error));
        if (!head) continue;
        result.skills.push({ name: `${safe(plugin.split("@")[0])}:${safe(head.name ?? folder)}`, origin: "engine",
          status: "not_transferable", reason: enabled.get(plugin) === false ? "plugin_disabled" : "plugin" });
      }
    }
  }
  const discovered = discoverAgySkills(input, io);
  if (discovered.state === "unknown") result.state = "unknown";
  const groups = new Map<string, AgySkillSource[]>();
  // Der sichtbare Kopf-Name zählt. Derselbe reale Skill über einen Codex-Link zählt nur einmal.
  for (const source of discovered.sources) {
    const id = source.name.toLowerCase();
    const group = groups.get(id) ?? [];
    group.push(source); groups.set(id, group);
  }
  for (const group of groups.values()) {
    group.sort((a, b) => b.rank - a.rank);
    const first = group[0];
    const item: SkillItem = { name: safe(first.name), origin: first.native ? "engine" : "tybo", status: "found" };
    // Auch ein beschädigter Projekt-Skill sperrt seinen gleichnamigen Home-Skill.
    const folderConflict = discovered.sources.some(source => source.folder.toLowerCase() === first.folder.toLowerCase()
      && source.identity !== first.identity && !source.native && !first.native);
    const nativeAlias = !first.native && discovered.sources.some(source => source.native && source.identity === first.identity);
    const conflict = group.some(source => source.identity !== first.identity) || folderConflict || nativeAlias;
    const fromPlugin = [first.identity, first.headIdentity].some(identity => identity && (
      pluginTargets.some(path => identity === path || identity.startsWith(path + sep))
      || /[\\/]\.(?:claude|agents|agent)[\\/]plugins[\\/]|[\\/]_agents?[\\/]plugins[\\/]|[\\/]\.gemini[\\/](?:config|antigravity-cli)[\\/]plugins[\\/]/.test(identity)));
    if (result.state === "unknown") item.reason = "config_unreadable";
    else if (fromPlugin) { item.status = "not_transferable"; item.reason = "plugin"; }
    else if (conflict) { item.status = "not_transferable"; item.reason = "conflict"; }
    else if (first.excluded) { item.status = "not_transferable"; item.reason = "excluded"; }
    else if (first.problem) { item.status = "not_transferable"; item.reason = first.problem; }
    else if (first.native) {
      item.status = verified(input) ? "verified" : "bound";
      item.reason = item.status === "verified" ? "native" : "version_unproven";
    } else {
      item.reason = "temporary";
      result.links.push({ name: first.folder, target: first.target });
    }
    result.skills.push(item);
  }
  result.skills.sort((a, b) => a.name.localeCompare(b.name));
  return result;
}

/** Erst nach erfolgreichem Anlegen im privaten Laufordner aufrufen. Keine Verfügbarkeit aus einem Plan ableiten. */
export function boundAgySkills(plan: AgySkillsPlan, input: Pick<AgySkillsInput, "version" | "platform">): SkillItem[] {
  return plan.skills.map(item => item.status === "found" && item.reason === "temporary"
    ? { ...item, status: verified(input) ? "verified" : "bound",
      reason: verified(input) ? "temporary" : "version_unproven" } : item);
}
