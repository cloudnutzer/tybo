/** Nachbildung vom 29.11.2026 ausschließlich mit Werkzeugnamen, nie aus einer echten Datei. */
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { SetupContext } from "../src/setup/context";
import type { ClaudeSettingsFile } from "../src/web/claude-permission-types";

export const SAMPLE_CLAUDE_PERMISSIONS = {
  permissions: {
    allow: [
      "mcp__claude_ai_Gmail", "mcp__claude_ai_Google_Drive", "mcp__claude_ai_Google_Calendar",
      "mcp__claude_ai_Google_Slides", "mcp__firecrawl", "mcp__elevenlabs",
    ],
    deny: [
      "mcp__claude_ai_Gmail__send_message", "mcp__claude_ai_Gmail__forward",
      "mcp__claude_ai_Google_Calendar__delete_event", "mcp__claude_ai_Google_Drive__trash_file",
      // Die drei konkreten Namen sind unbekannt; erfundene Löschwerkzeuge eines unbekannten Servers.
      "mcp__elevenlabs__delete_example_one", "mcp__elevenlabs__delete_example_two", "mcp__elevenlabs__delete_example_three",
    ],
  },
};

export function claudeSettingsPaths(ctx: Pick<SetupContext, "root" | "home">): Record<ClaudeSettingsFile, string> {
  return {
    project: join(ctx.root, ".claude", "settings.json"),
    local: join(ctx.root, ".claude", "settings.local.json"),
    user: join(ctx.home, ".claude", "settings.json"),
  };
}

/** Aufrufer reichen ausschließlich makeCtx() ein, also einen eigenen Temp-Ordner. */
export async function writeClaudeSettings(ctx: SetupContext, files: Partial<Record<ClaudeSettingsFile, unknown>>): Promise<void> {
  const paths = claudeSettingsPaths(ctx);
  for (const [file, value] of Object.entries(files)) {
    const path = paths[file as ClaudeSettingsFile];
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, typeof value === "string" ? value : JSON.stringify(value));
  }
}
