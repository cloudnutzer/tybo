/** Gemeinsamer, rein lesender Befund für Prüfbericht und Status (Issue #946). */
import { CLAUDE_PERMISSION_CATALOG_DATE } from "./claude-permission-catalog";

export const CLAUDE_SETTINGS_FILES = {
  project: ".claude/settings.json (Projekt)",
  local: ".claude/settings.local.json (Projekt)",
  user: "~/.claude/settings.json",
} as const;
export type ClaudeSettingsFile = keyof typeof CLAUDE_SETTINGS_FILES;

/** Feste Befehlsfamilien aus den Betriebsregeln, keine allgemeine Shell-Analyse. */
export const OPERATING_COMMANDS = ["launchctl", "launchctl kickstart", "launchctl load", "launchctl unload", "launchctl bootout", "kill", "pkill"] as const;
export type OperatingCommand = typeof OPERATING_COMMANDS[number];

export type ClaudePermissionWarning =
  | { kind: "broad_mcp"; server: string; tools: string[] }
  | { kind: "ineffective_deny"; server: string; rule: string | null }
  | { kind: "operating_rule"; command: OperatingCommand }
  | { kind: "settings_unreadable"; file: ClaudeSettingsFile };

export interface ClaudePermissions {
  filesRead: number;
  warnings: ClaudePermissionWarning[];
}

/** Nur geprüfte Namen einsetzen; je Befund eine Zeile unter der Berichtsgrenze. */
export function claudePermissionText(warning: ClaudePermissionWarning): string {
  const date = `Liste: ${CLAUDE_PERMISSION_CATALOG_DATE}`;
  switch (warning.kind) {
    case "broad_mcp": return `Pauschal erlaubt: ${warning.server}. Offen schreibend: ${warning.tools.join(", ")} (${date}).`;
    case "ineffective_deny": return `Verbot ohne Wirkung: ${warning.rule ?? "Werkzeugname nicht darstellbar"} (${date}).`;
    case "operating_rule": return `Widerspruch zu Betriebsregeln: Bash für ${warning.command} erlaubt. Neustarts nur über bun run restart:request anfordern.`;
    case "settings_unreadable": return `${CLAUDE_SETTINGS_FILES[warning.file]} nicht lesbar oder ungültig. Rechte daraus nicht prüfbar.`;
  }
}

export function safePermissionName(value: unknown): value is string {
  return typeof value === "string" && value.length <= 128 && /^mcp__[A-Za-z0-9_*-]+(?![\s\S])/.test(value);
}
