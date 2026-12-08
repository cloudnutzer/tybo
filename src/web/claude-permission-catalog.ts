/**
 * Bekannte Claude-Konnektoren, Stand 29.11.2026 (Issue #946).
 * Schreibwerkzeuge aus dem Issue, Lesewerkzeuge aus turn-tools-classify.test.ts.
 * Kein vollständiger Live-Bestand: unbekannte Server werden nicht bewertet.
 */
export const CLAUDE_PERMISSION_CATALOG_DATE = "2026-11-29";

export interface ConnectorTools {
  server: string;
  tools: readonly { name: string; writing: boolean }[];
}

export const CLAUDE_CONNECTOR_TOOLS: readonly ConnectorTools[] = [
  {
    server: "mcp__claude_ai_Gmail",
    tools: [
      { name: "search_threads", writing: false },
      { name: "reply", writing: true },
      { name: "create_draft", writing: true },
      { name: "trash_thread", writing: true },
      { name: "trash_message", writing: true },
    ],
  },
  {
    server: "mcp__claude_ai_Google_Drive",
    tools: [
      { name: "read_file", writing: false },
      { name: "share_file", writing: true },
      { name: "update_file", writing: true },
      { name: "create_file", writing: true },
    ],
  },
  {
    server: "mcp__claude_ai_Google_Calendar",
    tools: [
      { name: "list_events", writing: false },
      { name: "create_event", writing: true },
      { name: "update_event", writing: true },
      { name: "respond_to_event", writing: true },
    ],
  },
  {
    server: "mcp__claude_ai_Google_Docs",
    tools: [{ name: "update_doc", writing: true }],
  },
];
