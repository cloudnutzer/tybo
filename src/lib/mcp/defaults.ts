/**
 * Projektquelle für Ersatzmodelle und Codex, auf demselben Vorrang wie die Datei.
 * undefined heißt fehlend, null heißt beschädigt oder unlesbar. Nur bei einer
 * fehlenden Datei gilt der Standard; eine eigene Datei ersetzt ihn vollständig.
 */
export function projectMcpConfig(config: Record<string, unknown> | null | undefined): Record<string, unknown> | undefined {
  if (config !== undefined) return config ?? undefined;
  return { servers: {
    firecrawl: {
      type: "http",
      url: "https://mcp.firecrawl.dev/v2/mcp",
      headers: { Authorization: "Bearer ${FIRECRAWL_API_KEY}" },
    },
  } };
}
