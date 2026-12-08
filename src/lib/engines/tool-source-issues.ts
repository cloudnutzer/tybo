/** Feste Quellkennungen statt Dateipfade oder roher Dateifehler in Statusantworten. */
import { basename, join, resolve, sep } from "node:path";
import type { ToolSourceIssue } from "../../web/tool-parity-types";

export type ToolSourceError = (path: string, error?: unknown) => void;

export function toolSourceIssue(path: string, error: unknown, root: string, home: string, extraFile?: string): ToolSourceIssue {
  const file = resolve(path);
  const name = basename(file);
  const global = file.startsWith(resolve(home) + sep);
  let source: ToolSourceIssue["source"] = "project_root";
  if (file === resolve(root, "config/mcp-servers.json")) source = "tybo_mcp";
  else if (extraFile && file === resolve(extraFile)) source = "extra_mcp";
  else if (name === "mcp_config.json") source = global ? "agy_mcp_global" : "agy_mcp_project";
  else if (name === ".claude.json") source = "claude_mcp";
  else if (name === ".mcp.json") source = "claude_project_mcp";
  else if (name === "CLAUDE.md") source = "claude_rules";
  else if (name === "AGENTS.md" || name === "GEMINI.md") source = global ? "agy_rules_global" : "agy_rules_project";
  else if (name === "MEMORY.md") source = "claude_notes";
  else if (file.includes(`${sep}.claude${sep}plugins${sep}`) || name === "installed_plugins.json") source = "claude_plugins";
  else if (file.includes(`${sep}.claude${sep}skills`)) source = "claude_skills";
  else if (["settings.json", "settings.local.json"].includes(name) && file.includes(`${sep}.claude${sep}`)) source = "claude_settings";
  else if (name === "skills.json") source = "agy_skill_manifest";
  else if (file.endsWith(join(".gemini", "config.json"))) source = "agy_personal_config";
  else if (file.includes(`${sep}skills${sep}`) || name === "skills" || name === "SKILL.md") source = global ? "agy_skills_global" : "agy_skills_project";
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return { source, reason: code === "EACCES" || code === "EPERM" ? "permission_denied" : "unreadable" };
}
