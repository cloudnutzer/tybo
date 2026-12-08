/** Lesende Bestandsaufnahme je Motor. Kein Programmstart, kein Abgleich und keine Logausgabe. */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { getSettings, type Settings } from "../settings";
import { codexHomeDir, filterSubprocessEnv, opencodeConfigDir } from "../subprocess-env";
import { optionalCredential } from "../credentials";
import { loadServerSpecs } from "../mcp/config";
import { claudeNotesDir, readClaudeNotesFile } from "./claude-notes";
import { readAgyProjectRules } from "./agy-rules";
import { projectSecrets } from "../jobs/mask";
import { codexEnv, codexSandbox, codexSkillLinksInput } from "./codex";
import { currentCodexMcpPlan, readCodexMcpSources, readCodexOwnMcpNames, safeMcpName, type CodexMcpPlan } from "./codex-mcp";
import { currentAgyMcpPlan, type AgyMcpPlan } from "./agy-mcp";
import { agySkillUser, inspectAgySkills, type AgySkillsInput } from "./agy-skills";
import { inspectCodexSkillLinks, NAME, type CodexSkillLinksInput, type CodexSkillLinksInspection } from "./codex-skills";
import type { EngineId } from "./types";
import { toolSourceIssue } from "./tool-source-issues";
import { MCP_GAP_REASONS, TOOL_HINT_REASONS, type ToolGaps, type ToolInventory, type ToolItem } from "../../web/tool-parity-types";
export * from "../../web/tool-parity-types";

/** Ersetzbare Pfade und Einstellungen. Tests ersetzen zusätzlich die Eingaben des MCP-Plans. */
export interface ToolParityInput {
  skills: CodexSkillLinksInput;
  opencodeConfig: string;
  extraFile?: string;
  claudeNotes: boolean;
  agyClaudeNotes?: boolean;
  opencodeClaudeSkills: boolean;
  mcpInput: () => Parameters<typeof currentCodexMcpPlan>[0];
  agyMcpInput?: () => Parameters<typeof currentAgyMcpPlan>[0];
  agySkillsInput?: () => AgySkillsInput;
}
export function createToolParityInput(root: string, env: Record<string, string | undefined>, settings: Settings, home = env.HOME ?? ""): ToolParityInput {
  const config = settings.engine?.codex;
  const source: Record<string, string | undefined> = { ...env, HOME: home };
  for (const key of ["MCP_CONFIG_PATH", "CODEX_HOME", "OPENCODE_CONFIG_DIR"] as const) {
    if (source[key]) source[key] = resolve(root, source[key]);
  }
  const skills = { root, home, codexHome: codexHomeDir(source, home), enabled: config?.skills !== false };
  const lookup = env === process.env ? optionalCredential : (name: string) => source[name];
  const context = { parentEnv: () => source, projectRoot: () => root, lookup,
    secrets: (root: string, env: Record<string, string | undefined>) => readers.contextSecrets(root, env) };
  // Bei einer gesetzten Abschaltung vorsichtig keine Claude-Skills zusagen.
  const disabled = [source.OPENCODE_DISABLE_CLAUDE_CODE, source.OPENCODE_DISABLE_CLAUDE_CODE_SKILLS]
    .some(value => !!value && value !== "0" && value.toLowerCase() !== "false");
  return { skills, opencodeConfig: opencodeConfigDir(source, home),
    extraFile: source.MCP_CONFIG_PATH || undefined, claudeNotes: config?.claudeNotes !== false,
    agyClaudeNotes: settings.engine?.agy?.claudeNotes !== false,
    agySkillsInput: () => ({ root: skills.root, cwd: skills.root, home: skills.home,
      user: agySkillUser(source) }),
    opencodeClaudeSkills: !disabled,
    mcpInput: () => ({ cwd: root, sandbox: codexSandbox(settings), baseEnv: readers.planEnv(root, home, source),
      context: { ...context, settings: () => config?.mcp ?? {} } }),
    agyMcpInput: () => ({ cwd: root, sandbox: "full", parentEnv: source,
      baseEnv: readers.agyPlanEnv(root, home, source),
      context: { ...context, settings: () => settings.engine?.agy?.mcp ?? {} } }) };
}
function defaultInput(): ToolParityInput {
  const { root, home } = codexSkillLinksInput(true);
  return createToolParityInput(root, process.env, getSettings(), home);
}

const defaultReaders = {
  text: (path: string) => readFileSync(path, "utf8"),
  children: (path: string) => readdirSync(path),
  stat: (path: string) => statSync(path),
  sources: readCodexMcpSources,
  ownMcp: readCodexOwnMcpNames,
  plan: currentCodexMcpPlan,
  agyPlan: currentAgyMcpPlan,
  agySkills: inspectAgySkills,
  agyRules: readAgyProjectRules,
  agyNotes: readClaudeNotesFile,
  contextSecrets: projectSecrets,
  agyPlanEnv: (root: string, home: string, env: Record<string, string | undefined>) => filterSubprocessEnv({ engine: "agy", cwd: root, home, env, deferAgyAuth: true }).env,
  planEnv: (root: string, home: string, env: Record<string, string | undefined>) => codexEnv(root, undefined, { quiet: true, home, env }),
  inspectSkills: inspectCodexSkillLinks,
  apiSpecs: loadServerSpecs,
};
let readers = defaultReaders;
export function setToolParityReadersForTests(overrides: Partial<typeof defaultReaders> | null): void {
  readers = overrides ? { ...defaultReaders, ...overrides } : defaultReaders;
}
const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === "ENOENT";
const byName = <T extends { name: string }>(items: T[]): T[] => items.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
export const safeSkillName = (name: string): string => NAME.test(name)
  || (name.split(":").length === 2 && name.split(":").every(part => NAME.test(part))) ? name : safeMcpName(name);
type JsonReader = (path: string | undefined) => Record<string, unknown> | null | undefined;

/** Spätere Projekt-Einträge können einen globalen Server auch abschalten. */
export function readOpenCodeMcpNames(configDir: string, root: string, json: JsonReader, onError = () => {}): string[] {
  const servers = new Map<string, boolean>();
  for (const dir of new Set([configDir, root].filter(Boolean))) {
    for (const file of ["opencode.json", "opencode.jsonc"]) {
      const value = json(join(dir, file))?.mcp;
      if (value === undefined) continue;
      const entries = record(value);
      if (!entries) { onError(); continue; }
      for (const [name, raw] of Object.entries(entries)) {
        const server = record(raw);
        if (!server) { onError(); continue; }
        servers.set(safeMcpName(name), server.enabled !== false);
      }
    }
  }
  return [...servers].filter(([, enabled]) => enabled).map(([name]) => name).sort();
}

export function readClaudePluginCount(home: string, json: JsonReader): number | null {
  const plugins = record(json(join(home, ".claude", "plugins", "installed_plugins.json"))?.plugins);
  return plugins ? Object.keys(plugins).length : null;
}

export interface ToolParitySnapshot {
  inventory(engine: EngineId): ToolInventory;
  gaps(engine: EngineId): ToolGaps;
}

/** Ein Snapshot pro Abruf: große Claude-Dateien nur einmal lesen und parsen. */
export function createToolParitySnapshot(input: ToolParityInput = defaultInput()): ToolParitySnapshot {
  const io = readers;
  const { root, home } = input.skills;
  const textCache = new Map<string, { value?: string; error?: unknown }>();
  const jsonCache = new Map<string, { value?: Record<string, unknown>; failed: boolean; error?: unknown }>();
  const inventories = new Map<EngineId, ToolInventory>();
  const gapCache = new Map<EngineId, ToolGaps>();
  let plan: CodexMcpPlan | undefined;
  let agyPlan: AgyMcpPlan | undefined;
  let inspection: CodexSkillLinksInspection | undefined;
  let markUnknown: (path?: string, error?: unknown) => void = () => {};
  const text = (path: string): string => {
    const id = resolve(path);
    if (!textCache.has(id)) {
      try { textCache.set(id, { value: io.text(id) }); }
      catch (error) { textCache.set(id, { error }); }
    }
    const result = textCache.get(id)!;
    if (result.error) { if (!missing(result.error)) markUnknown(id, result.error); throw result.error; }
    return result.value!;
  };
  const json = (path: string | undefined, relaxed = false): Record<string, unknown> | null | undefined => {
    if (!path) return;
    const id = resolve(path);
    const cacheKey = `${relaxed ? "jsonc" : "json"}:${id}`;
    if (!jsonCache.has(cacheKey)) {
      try {
        const value = record(relaxed ? Bun.JSONC.parse(text(id)) : JSON.parse(text(id)));
        // Eine falsche Serverliste ist kein leerer Bestand. Einzelne ungültige
        // Server behalten dagegen ihren Namen und erhalten invalid_value im Plan.
        const invalid = value && (["servers", "mcpServers", "projects"].some(key => value[key] !== undefined && !record(value[key]))
          || Object.values(record(value.projects) ?? {}).some(raw => {
            const project = record(raw);
            return !project || (project.mcpServers !== undefined && !record(project.mcpServers));
          }));
        jsonCache.set(cacheKey, { value, failed: !value || !!invalid });
      } catch (error) { jsonCache.set(cacheKey, { failed: !missing(error), error }); }
    }
    const result = jsonCache.get(cacheKey)!;
    if (result.failed) markUnknown(id, result.error);
    return result.failed ? null : result.value;
  };
  const children = (path: string): string[] => {
    try { return io.children(path).sort(); }
    catch (error) { if (!missing(error)) markUnknown(); return []; }
  };
  const is = (path: string, kind: "file" | "directory"): boolean => {
    try { const stat = io.stat(path); return kind === "file" ? stat.isFile() : stat.isDirectory(); }
    catch (error) { if (!missing(error)) markUnknown(); return false; }
  };
  const skillsAt = (paths: string[], excludeSystem = false): string[] => {
    const names = new Map<string, string>();
    for (const path of paths) for (const name of children(path)) {
      if (excludeSystem && name === ".system") continue;
      if (is(join(path, name), "directory") && is(join(path, name, "SKILL.md"), "file")) {
        const safe = safeSkillName(name);
        if (!names.has(safe.toLowerCase())) names.set(safe.toLowerCase(), safe);
      }
    }
    return [...names.values()];
  };
  const items = (names: string[], origin: ToolItem["origin"]): ToolItem[] => names.map(name => ({ name, origin }));
  const unique = (items: ToolItem[], skill = false): ToolItem[] => {
    const found = new Map<string, ToolItem>();
    for (const item of items) {
      const id = skill ? item.name.toLowerCase() : item.name;
      if (!found.has(id)) found.set(id, item);
    }
    return byName([...found.values()]);
  };
  const claudeSkillPaths = [join(root, ".claude", "skills"), join(home, ".claude", "skills")];
  const notes = (): boolean => {
    const path = join(claudeNotesDir(root, home), "MEMORY.md");
    if (!is(path, "file")) return false;
    try { return !!text(path).trim(); } catch { return false; }
  };
  const inventory = (engine: EngineId): ToolInventory => {
    const cached = inventories.get(engine);
    if (cached) return cached;
    const result: ToolInventory = { mcp: [], skills: [], notes: "off", state: "ok" };
    const previous = markUnknown;
    markUnknown = (path, error) => {
      result.state = "unknown";
      if (engine !== "agy" || !path) return;
      const issue = toolSourceIssue(path, error, root, home, input.extraFile);
      result.sourceIssues ??= [];
      const previous = result.sourceIssues.find(entry => entry.source === issue.source);
      if (!previous) result.sourceIssues.push(issue);
      else if (issue.reason === "permission_denied") previous.reason = issue.reason;
    };
    try {
      if (engine === "claude") {
        const sources = io.sources({ projectFile: "", cwd: root, home }, { json, text });
        result.mcp = items(sources.filter(entry => entry.source !== "claude-settings" && !entry.claudeDisabled
          && (entry.source !== "mcp-json" || entry.mcpJsonApproved)).map(entry => safeMcpName(entry.name)), "engine");
        result.skills = items(skillsAt(claudeSkillPaths), "engine");
        result.notes = notes() ? "self" : "none";
      } else if (engine === "codex") {
        plan = io.plan(input.mcpInput(), { json, text });
        const own = io.ownMcp(input.skills.codexHome ?? join(home, ".codex"), root, text);
        if (!own.readable) markUnknown();
        result.mcp = [...items([...own.names].map(safeMcpName), "engine"), ...items(plan.passed.map(s => safeMcpName(s.name)), "tybo")];
        try { inspection = io.inspectSkills(input.skills, markUnknown); }
        catch { markUnknown(); inspection = { expected: [], linked: [], foreign: [], skipped: [] }; }
        result.skills = [
          ...items(inspection.linked.map(safeSkillName), "tybo"),
          ...items(inspection.foreign.map(safeSkillName), "engine"),
          ...items(skillsAt([join(root, ".codex", "skills"), join(input.skills.codexHome ?? join(home, ".codex"), "skills"),
            join(root, ".agents", "skills"), join(home, ".agents", "skills")], true), "engine"),
        ];
        result.notes = !input.claudeNotes ? "off" : notes() ? "passed" : "none";
      } else if (engine === "opencode") {
        result.mcp = items(readOpenCodeMcpNames(input.opencodeConfig, root, path => json(path, true), markUnknown), "engine");
        result.skills = items(skillsAt([
          ...(input.opencodeClaudeSkills ? claudeSkillPaths : []),
          join(root, ".agents", "skills"), join(home, ".agents", "skills"),
          join(root, ".opencode", "skills"), join(input.opencodeConfig, "skills"),
        ]), "engine");
      } else if (engine === "agy") {
        agyPlan = io.agyPlan(input.agyMcpInput?.() ?? { cwd: root, sandbox: "full", baseEnv: { HOME: home } }, { json, text, onError: markUnknown });
        if (agyPlan.state === "unknown") markUnknown();
        result.mcp = [...items(agyPlan.own, "native"), ...items(agyPlan.passed.map(s => safeMcpName(s.name)), "tybo")];
        const secrets = io.contextSecrets(root);
        const rules = io.agyRules({ cwd: root, home, secrets, onError: markUnknown });
        result.rules = rules.inventory;
        if (rules.state === "unknown") markUnknown();
        const note = input.agyClaudeNotes === false ? { status: "off" as const, truncated: false }
          : io.agyNotes(claudeNotesDir(root, home), secrets);
        result.claudeNotes = { status: note.status, truncated: note.truncated };
        result.notes = note.status === "off" ? "off" : note.status === "passed" ? "passed" : "none";
        if (note.status === "unreadable") markUnknown(join(claudeNotesDir(root, home), "MEMORY.md"), { code: "errorCode" in note ? note.errorCode : undefined });
        const skillsInput = input.agySkillsInput?.() ?? { root, cwd: root, home };
        const skills = io.agySkills({ ...skillsInput, onError: markUnknown });
        result.skills = skills.skills.map(item => ({ ...item, origin: item.origin === "engine" && !["plugin", "plugin_disabled"].includes(item.reason ?? "") ? "native" : item.origin }));
        if (!skillsInput.version) result.skillVersion = "unproven";
        result.skillLimits = skills.limits;
        if (skills.state === "unknown") markUnknown();
      } else {
        result.mcp = items([...io.apiSpecs({ projectFile: join(root, "config", "mcp-servers.json"),
          extraFile: input.extraFile, claudeFile: join(home, ".claude.json") }, { quiet: true, readJson: json }).keys()].map(safeMcpName), "tybo");
      }
      result.mcp = unique(result.mcp);
      result.skills = unique(result.skills, true);
      inventories.set(engine, result);
      return result;
    } finally { markUnknown = previous; }
  };
  const gaps = (engine: EngineId): ToolGaps => {
    const cached = gapCache.get(engine);
    if (cached) return cached;
    const result: ToolGaps = { mcp: [], hints: [], skills: [], notes: false, plugins: null, fixed: [] };
    if (engine === "claude") return result;
    const baseline = inventory("claude");
    const current = inventory(engine);
    if (engine === "agy") {
      for (const { name } of baseline.mcp) {
        const skipped = agyPlan?.skipped.find(s => s.name === name);
        if (skipped) result.mcp.push({ name, reason: skipped.reason });
        else if (!current.mcp.some(item => item.name === name)) result.mcp.push({ name, reason: "not_in_engine" });
      }
      for (const skipped of agyPlan?.skipped ?? []) {
        if (result.mcp.some(item => item.name === skipped.name)) continue;
        result.hints.push({ name: safeMcpName(skipped.name), reason: skipped.reason });
      }
      for (const item of current.skills) {
        if (item.reason && !["native", "temporary"].includes(item.reason)) result.skills.push({ name: item.name, reason: item.reason });
      }
      for (const { name } of baseline.skills) {
        if (!current.skills.some(item => item.name.toLowerCase() === name.toLowerCase())) result.skills.push({ name, reason: "not_in_engine" });
      }
      result.notes = baseline.notes === "self" && current.notes !== "passed";
      result.fixed = ["builtin"];
      byName(result.mcp); byName(result.hints); byName(result.skills);
      gapCache.set(engine, result);
      return result;
    }
    const haveMcp = new Set(current.mcp.map(s => s.name));
    const haveSkills = new Set(current.skills.map(s => s.name.toLowerCase()));
    const baselineMcp = new Set(baseline.mcp.map(s => s.name));
    for (const { name } of baseline.mcp) {
      if (haveMcp.has(name)) continue;
      const reason = engine === "codex" ? plan?.skipped.find(s => s.name === name)?.reason : "not_in_engine";
      if (MCP_GAP_REASONS.includes(reason as ToolGaps["mcp"][number]["reason"])) {
        result.mcp.push({ name, reason: reason as ToolGaps["mcp"][number]["reason"] });
      }
    }
    if (engine === "codex") {
      for (const skipped of plan!.skipped) {
        if (!["tybo", "extra", "claude-settings"].includes(skipped.source)) continue;
        if (baselineMcp.has(skipped.name) && skipped.reason !== "unsupported_source") continue;
        if (TOOL_HINT_REASONS.includes(skipped.reason as ToolGaps["hints"][number]["reason"])) {
          result.hints.push({ name: safeMcpName(skipped.name), reason: skipped.reason as ToolGaps["hints"][number]["reason"] });
        }
      }
    }
    if (engine !== "api") for (const { name } of baseline.skills) {
      if (haveSkills.has(name.toLowerCase())) continue;
      const skipped = inspection?.skipped.find(s => safeSkillName(s.name).toLowerCase() === name.toLowerCase());
      result.skills.push({ name, reason: engine !== "codex" ? "not_in_engine"
        : skipped?.reason ?? (!input.skills.enabled ? "skills_off" : "link_missing") });
    }
    result.notes = baseline.notes === "self" && !["self", "passed"].includes(current.notes);
    result.plugins = readClaudePluginCount(home, json);
    result.fixed = ["connectors", ...(result.plugins === null || result.plugins > 0 ? ["plugins" as const] : []), "hooks", "builtin",
      ...(engine === "api" ? ["skills" as const] : [])];
    byName(result.mcp); byName(result.hints); byName(result.skills);
    gapCache.set(engine, result);
    return result;
  };
  return { inventory, gaps };
}

export function toolInventory(engine: EngineId, input?: ToolParityInput): ToolInventory {
  return createToolParitySnapshot(input).inventory(engine);
}
export function toolGaps(engine: EngineId, input?: ToolParityInput): ToolGaps {
  return createToolParitySnapshot(input).gaps(engine);
}
