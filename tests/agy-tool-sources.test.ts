/** M15-13: fehlende Server, kaputte Quellen und Dateirechte bleiben unterscheidbar. */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { agyRulesReaders, readAgyProjectRules } from "../src/lib/engines/agy-rules";
import { agySkillReaders, inspectAgySkills } from "../src/lib/engines/agy-skills";
import { claudeNotesDir, readClaudeNotesFile } from "../src/lib/engines/claude-notes";
import { createToolParityInput, createToolParitySnapshot, setToolParityReadersForTests } from "../src/lib/engines/tool-parity";
import { toolDetails } from "../src/lib/engines/tool-display";
import { statusEngine } from "../src/web/status";
import { toolGapsResponse, toolSourceIssueText, TOOL_SOURCE_TEXT, TOOL_SOURCE_REASON_TEXT, SKILL_STATUS_REASONS, toolGapText, type ToolSourceIssue } from "../src/web/tool-parity-types";

let root: string, home: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "agy-quellen-")); home = join(root, "heim"); mkdirSync(home);
  file(join(root, ".git"), "gitdir: /synthetisch"); file(join(root, "config/mcp-servers.json"), { servers: {} });
});
afterEach(() => rmSync(root, { force: true, recursive: true }));
function file(path: string, value: unknown) {
  mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, typeof value === "string" ? value : JSON.stringify(value));
}
const browser = new Function("document", "window", `${readFileSync(join(import.meta.dir, "../src/web/public/settings.js"), "utf8")}\nreturn { engineToolsDetails, text: SETTINGS_TEXT.tools };`)({ getElementById: () => null }, {});

/** EACCES/EPERM als Leserfehler, unabhängig von Benutzerrechten des Testprozesses. */
function readers(denied?: string, code = "EACCES") {
  const error = () => Object.assign(new Error("PRIVATER_FEHLERTEXT"), { code });
  const isDenied = (path: string) => { try { return !!denied && realpathSync(path) === realpathSync(denied); } catch { return path === denied; } };
  const guard = <T>(read: (path: string) => T) => (path: string): T => { if (isDenied(path)) throw error(); return read(path); };
  setToolParityReadersForTests({ text: guard(path => readFileSync(path, "utf8")),
    agyRules: options => readAgyProjectRules(options, { ...agyRulesReaders, readable: guard(agyRulesReaders.readable),
      read: (path, secrets, limits) => isDenied(path) ? { text: "", status: "unreadable", truncated: false, errorCode: code } : agyRulesReaders.read(path, secrets, limits) }),
    agyNotes: (dir, secrets) => isDenied(join(dir, "MEMORY.md")) ? { text: "", status: "unreadable", truncated: false, errorCode: code } : readClaudeNotesFile(dir, secrets),
    agySkills: input => inspectAgySkills(input, { ...agySkillReaders, text: guard(agySkillReaders.text), children: guard(agySkillReaders.children),
      head: (path, onError) => isDenied(path) ? (onError?.(error()), undefined) : agySkillReaders.head(path, onError) }),
  });
}
const snapshot = () => createToolParitySnapshot(createToolParityInput(root, { HOME: home, PATH: dirname(process.execPath), MCP_CONFIG_PATH: join(root, "extra.json") }, {}));
const head = "---\nname: probe\ndescription: Beispiel.\n---\n";
const cases: { source: ToolSourceIssue["source"]; path: () => string; good: unknown; broken: unknown }[] = [
  { source: "agy_mcp_global", path: () => join(home, ".gemini/config/mcp_config.json"), good: { mcpServers: {} }, broken: { mcpServers: [] } },
  { source: "agy_mcp_project", path: () => join(root, ".agents/mcp_config.json"), good: { mcpServers: {} }, broken: "{kaputt" },
  { source: "tybo_mcp", path: () => join(root, "config/mcp-servers.json"), good: { servers: {} }, broken: { servers: [] } },
  { source: "extra_mcp", path: () => join(root, "extra.json"), good: { servers: {} }, broken: "[" },
  { source: "claude_mcp", path: () => join(home, ".claude.json"), good: { mcpServers: {} }, broken: { mcpServers: [] } },
  { source: "claude_project_mcp", path: () => join(root, ".mcp.json"), good: { mcpServers: {} }, broken: "null" },
  { source: "claude_settings", path: () => join(root, ".claude/settings.json"), good: {}, broken: { enabledPlugins: [] } },
  { source: "agy_rules_global", path: () => join(home, ".gemini/GEMINI.md"), good: "Regel", broken: undefined },
  { source: "agy_rules_project", path: () => join(root, "AGENTS.md"), good: "Regel", broken: undefined },
  { source: "claude_rules", path: () => join(root, "CLAUDE.md"), good: "Regel", broken: undefined },
  { source: "claude_notes", path: () => join(claudeNotesDir(root, home), "MEMORY.md"), good: "Notiz", broken: undefined },
  { source: "agy_skills_global", path: () => join(home, ".gemini/skills/probe/SKILL.md"), good: head, broken: "ohne Kopf" },
  { source: "agy_skills_project", path: () => join(root, ".agents/skills/probe/SKILL.md"), good: head, broken: "---\ndescription: [\n---\n" },
  { source: "claude_skills", path: () => join(root, ".claude/skills/probe/SKILL.md"), good: head, broken: "ohne Kopf" },
  { source: "agy_skill_manifest", path: () => join(root, ".agents/skills.json"), good: { entries: [] }, broken: { entries: "falsch" } },
  { source: "agy_personal_config", path: () => join(root, ".gemini/config.json"), good: {}, broken: { personal_customization_dir: [] } },
  { source: "claude_plugins", path: () => join(home, ".claude/plugins/installed_plugins.json"), good: { plugins: {} }, broken: { plugins: [] } },
];
for (const source of cases) test(`${source.source}: Formatfehler, EACCES und EPERM mit eigener Kennung und ohne Pfad`, () => {
  const path = source.path();
  file(path, source.good); readers();
  expect(snapshot().inventory("agy").sourceIssues ?? []).toEqual([]);
  for (const code of ["FORMAT", "EACCES", "EPERM"]) {
    rmSync(path, { force: true, recursive: true });
    if (code === "FORMAT" && source.broken === undefined) mkdirSync(path);
    else file(path, code === "FORMAT" ? source.broken : source.good);
    readers(code === "FORMAT" ? undefined : path, code);
    const current = snapshot(); const inventory = current.inventory("agy"); const gaps = current.gaps("agy");
    const issue = { source: source.source, reason: code === "FORMAT" ? "unreadable" as const : "permission_denied" as const };
    expect(inventory.state).toBe("unknown"); expect(inventory.sourceIssues).toContainEqual(issue);
    const web = statusEngine({ engine: "agy", label: "agy", installed: false, loggedIn: false, tools: { inventory, gaps: toolGapsResponse(gaps, "agy") } });
    expect(web.tools!.inventory.sourceIssues).toContainEqual(issue);
    const text = toolSourceIssueText(issue);
    const outputs = [toolDetails({ engine: "agy", label: "agy", tools: { inventory, gaps } }),
      toolDetails({ engine: "agy", label: "agy", tools: { inventory, gaps } }, true, true, true),
      browser.engineToolsDetails("agy", web.tools).flatMap((g: any) => g.items.map((i: any) => i.text)).join("\n")];
    for (const output of outputs) expect(output).toContain(text);
    for (const output of [...outputs, JSON.stringify(web)]) for (const raw of [path, root, home, "PRIVATER_FEHLERTEXT"]) expect(output).not.toContain(raw);
  }
  rmSync(path, { force: true, recursive: true }); readers();
  expect(snapshot().inventory("agy").sourceIssues ?? []).toEqual([]);
});

test("fehlender Server hat not_in_engine oder command_missing und keinen Dateilesefehler", () => {
  file(join(home, ".claude.json"), { mcpServers: { fehlt: { command: "unauffindbar-857" } } }); readers();
  let current = snapshot();
  expect(current.gaps("agy").mcp).toEqual([{ name: "fehlt", reason: "command_missing" }]);
  expect(current.inventory("agy").sourceIssues).toBeUndefined();
  setToolParityReadersForTests({ agyPlan: () => ({ passed: [], own: [], skipped: [], state: "ok", servers: {}, env: {}, secretValues: [] }) });
  current = snapshot();
  expect(current.gaps("agy").mcp).toEqual([{ name: "fehlt", reason: "not_in_engine" }]);
});

test("Browser kennt dieselben Quellen und Skill-Gründe; unbekannte Quellen werden verworfen", () => {
  expect(browser.text.source).toEqual(TOOL_SOURCE_TEXT); expect(browser.text.sourceReason).toEqual(TOOL_SOURCE_REASON_TEXT);
  for (const reason of SKILL_STATUS_REASONS) expect(browser.text.skillReason[reason]).toBe(toolGapText(reason, "agy"));
  const inventory = { mcp: [], skills: [], notes: "none" as const, state: "unknown" as const,
    sourceIssues: [{ source: "privater-pfad", reason: "privater-grund", content: "PRIVAT" }] };
  const gaps = { mcp: [], skills: [], hints: [], notes: false, plugins: null, fixed: [] };
  const web = statusEngine({ engine: "agy", label: "agy", installed: false, loggedIn: false, tools: { inventory: inventory as never, gaps } });
  expect(web.tools!.inventory.sourceIssues).toEqual([]);
  expect(JSON.stringify(browser.engineToolsDetails("agy", { inventory, gaps }))).not.toContain("privat");
});
