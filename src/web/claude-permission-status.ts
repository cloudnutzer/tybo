/** Status-Vertrag: ausschließlich feste Texte und begrenzte, geprüfte Namen. */
import { CLAUDE_CONNECTOR_TOOLS, CLAUDE_PERMISSION_CATALOG_DATE } from "./claude-permission-catalog";
import { CLAUDE_SETTINGS_FILES, OPERATING_COMMANDS, claudePermissionText, safePermissionName, type ClaudePermissionWarning, type ClaudeSettingsFile, type OperatingCommand } from "./claude-permission-types";

export interface ClaudePermissionStatus {
  catalogDate: string;
  filesRead: number;
  warnings: { kind: ClaudePermissionWarning["kind"]; text: string }[];
  truncated: boolean;
}

function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function cleanWarning(value: unknown): ClaudePermissionWarning | null {
  const raw = object(value);
  if (!raw) return null;
  if (raw.kind === "settings_unreadable" && typeof raw.file === "string" && Object.hasOwn(CLAUDE_SETTINGS_FILES, raw.file)) {
    return { kind: raw.kind, file: raw.file as ClaudeSettingsFile };
  }
  if (raw.kind === "operating_rule" && OPERATING_COMMANDS.some(command => command === raw.command)) {
    return { kind: raw.kind, command: raw.command as OperatingCommand };
  }
  const connector = CLAUDE_CONNECTOR_TOOLS.find(item => item.server === raw.server);
  if (!connector) return null;
  if (raw.kind === "broad_mcp" && Array.isArray(raw.tools)) {
    const tools = connector.tools.filter(tool => tool.writing && (raw.tools as unknown[]).includes(tool.name)).map(tool => tool.name);
    // Ein beschädigter Befund darf keine Entwarnung oder frei erfundene Namen erzeugen.
    if (tools.length && raw.tools.length === tools.length) return { kind: raw.kind, server: connector.server, tools };
  }
  if (raw.kind === "ineffective_deny" && (raw.rule === null || safePermissionName(raw.rule) && raw.rule.startsWith(`${connector.server}__`))) {
    return { kind: raw.kind, server: connector.server, rule: raw.rule };
  }
  return null;
}

/** Pro Abruf höchstens 100 Warnungen; ausgelassene Befunde bleiben als Grenze sichtbar. */
export function cleanClaudePermissions(value: unknown): ClaudePermissionStatus | null {
  const raw = object(value);
  if (!raw || typeof raw.filesRead !== "number" || !Number.isInteger(raw.filesRead) || raw.filesRead < 0 || raw.filesRead > 3 || !Array.isArray(raw.warnings)) return null;
  const warnings = raw.warnings.slice(0, 100).flatMap(value => {
    const warning = cleanWarning(value);
    return warning ? [{ kind: warning.kind, text: claudePermissionText(warning) }] : [];
  });
  return { catalogDate: CLAUDE_PERMISSION_CATALOG_DATE, filesRead: raw.filesRead, warnings, truncated: warnings.length !== raw.warnings.length };
}
