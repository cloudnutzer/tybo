/** Claude-Dateirechte lesen und bewerten, ohne Motor, Netz oder Schreibzugriff. */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { CLAUDE_CONNECTOR_TOOLS } from "../web/claude-permission-catalog";
import { OPERATING_COMMANDS, safePermissionName, type ClaudePermissions, type ClaudePermissionWarning, type ClaudeSettingsFile, type OperatingCommand } from "../web/claude-permission-types";

interface PermissionRules { allow: string[]; deny: string[] }
interface PermissionContext { root: string; home: string }

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function permissionRules(value: unknown): PermissionRules | null {
  if (!object(value)) return null;
  const permissions = value.permissions === undefined ? {} : value.permissions;
  if (!object(permissions)) return null;
  const allow = permissions.allow === undefined ? [] : permissions.allow;
  const deny = permissions.deny === undefined ? [] : permissions.deny;
  if (!Array.isArray(allow) || !Array.isArray(deny) || [...allow, ...deny].some(rule => typeof rule !== "string")) return null;
  return { allow, deny };
}

/** Servername und __* meinen beide den ganzen Server; * im Werkzeugteil ist ein Platzhalter. */
function mcpMatches(rule: string, server: string, tool: string): boolean {
  if (rule === server) return true;
  if (!safePermissionName(rule) || !rule.startsWith(`${server}__`)) return false;
  const pattern = rule.slice(server.length + 2);
  const parts = pattern.split("*");
  if (parts.length === 1) return pattern === tool;
  const first = parts.shift()!, last = parts.pop()!;
  if (!tool.startsWith(first) || !tool.endsWith(last)) return false;
  let offset = first.length;
  // Keine fremde RegExp ausführen: auch viele Sterne haben begrenzten Aufwand.
  for (const part of parts) {
    const position = tool.indexOf(part, offset);
    if (position < 0) return false;
    offset = position + part.length;
  }
  return offset <= tool.length - last.length;
}

function mcpWarnings({ allow, deny }: PermissionRules): ClaudePermissionWarning[] {
  const warnings: ClaudePermissionWarning[] = [];
  for (const { server, tools } of CLAUDE_CONNECTOR_TOOLS) {
    if (allow.some(rule => rule === server || rule === `${server}__*`)) {
      const open = tools.filter(tool => tool.writing && !deny.some(rule => mcpMatches(rule, server, tool.name)));
      if (open.length) warnings.push({ kind: "broad_mcp", server, tools: open.map(tool => tool.name) });
    }
    for (const rule of new Set(deny)) {
      if (rule !== server && !rule.startsWith(`${server}__`)) continue;
      if (!tools.some(tool => mcpMatches(rule, server, tool.name))) {
        warnings.push({ kind: "ineffective_deny", server, rule: safePermissionName(rule) ? rule : null });
      }
    }
  }
  return warnings;
}

function bashPattern(rule: string): { prefix: string; broad: boolean } | null {
  if (rule === "Bash" || rule === "Bash(*)") return { prefix: "", broad: true };
  const match = /^Bash\(([^()\r\n]+)\)(?![\s\S])/.exec(rule);
  if (!match) return null;
  const body = match[1];
  const broad = body.endsWith(":*") || body.endsWith(" *");
  return { prefix: broad ? body.slice(0, -2) : body, broad };
}

function bashDenied(allow: string, deny: string[]): boolean {
  const permitted = bashPattern(allow);
  if (!permitted) return false;
  return deny.some(rule => {
    if (rule === allow) return true;
    const blocked = bashPattern(rule);
    return blocked?.broad === true && (blocked.prefix === "" || permitted.prefix === blocked.prefix || permitted.prefix.startsWith(`${blocked.prefix} `));
  });
}

function operatingCommand(rule: string): OperatingCommand | undefined {
  const pattern = bashPattern(rule);
  if (!pattern) return undefined;
  // launchctl list bleibt lesend; pauschales launchctl und feste wirkende Unterbefehle warnen.
  return OPERATING_COMMANDS.find(command => pattern.prefix === command || command !== "launchctl" && pattern.prefix.startsWith(`${command} `));
}

function operatingWarnings({ allow, deny }: PermissionRules): ClaudePermissionWarning[] {
  const commands = new Set(allow.filter(rule => !bashDenied(rule, deny)).map(operatingCommand));
  return [...commands].flatMap(command => command ? [{ kind: "operating_rule" as const, command }] : []);
}

/** Pfade ausschließlich aus dem Aufruferkontext, nie aus Arbeitsordner oder echtem Home. */
export async function inspectClaudePermissions(ctx: PermissionContext): Promise<ClaudePermissions> {
  const files: [ClaudeSettingsFile, string][] = [
    ["project", join(ctx.root, ".claude", "settings.json")],
    ["local", join(ctx.root, ".claude", "settings.local.json")],
    ["user", join(ctx.home, ".claude", "settings.json")],
  ];
  const rules: PermissionRules = { allow: [], deny: [] };
  const result: ClaudePermissions = { filesRead: 0, warnings: [] };
  for (const [file, path] of files) {
    try {
      const parsed = permissionRules(JSON.parse(await readFile(path, "utf8")));
      if (!parsed) { result.warnings.push({ kind: "settings_unreadable", file }); continue; }
      result.filesRead++;
      rules.allow.push(...parsed.allow);
      rules.deny.push(...parsed.deny);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") result.warnings.push({ kind: "settings_unreadable", file });
    }
  }
  result.warnings.push(...mcpWarnings(rules), ...operatingWarnings(rules));
  return result;
}
