/**
 * Claude Code als Motor: reicht die Anfrage an callClaude (JSON) bzw.
 * callClaudeStreaming (stream-json) aus src/lib/claude.ts weiter.
 * Parser und Fehlererkennung liegen dort; hier kommen die Chat-Optionen
 * einschließlich der optionalen eigenen MCP-Liste und der Rechte für den
 * Bauordner (Issue #1061, src/lib/bauordner.ts) zusammen.
 */

import {
  callClaude as callClaudeSubprocess,
  callClaudeStreaming as callClaudeStreamingSubprocess,
  type ClaudeOptions,
  type ClaudeStreamOptions,
} from "../claude";
import type { Engine, EngineRequest, EngineResult } from "./types";
import { recordUsage } from "./usage";
import { readClaudeChatMcp } from "../claude/mcp-config";
import { chatBuildFolderCall, type BuildFolderCall } from "../bauordner";

export interface ClaudeEngineDeps {
  callClaude: typeof callClaudeSubprocess;
  callClaudeStreaming: typeof callClaudeStreamingSubprocess;
  recordUsage: typeof recordUsage;
}

/**
 * Optionen für callClaude/callClaudeStreaming; nur gesetzte Felder, wie vorher im Chat-Kern.
 * buildFolder liefert Schalter und Umgebung für den Bauordner oder null (aus,
 * ungültig oder Agent mit eigener Werkzeugliste): dann bleibt der Aufruf, wie er war.
 * Gefragt wird nur, wenn der Aufrufer den Bauordner freigibt (req.buildFolder).
 */
export function claudeOptionsFor(
  req: EngineRequest,
  buildFolder: (req: Pick<EngineRequest, "cwd" | "allowedTools">) => BuildFolderCall | null = chatBuildFolderCall,
): ClaudeStreamOptions {
  const mcpServers = readClaudeChatMcp(req.cwd);
  const folder = req.buildFolder ? buildFolder(req) : null;
  const common: ClaudeOptions = {
    prompt: req.prompt,
    ...(req.streaming ? {} : { outputFormat: "json" as const }),
    ...(req.resumeSessionId ? { resumeSessionId: req.resumeSessionId } : {}),
    ...(req.allowedTools ? { allowedTools: req.allowedTools } : {}),
    ...(req.model ? { model: req.model } : {}),
    ...(req.effort ? { effort: req.effort } : {}),
    cwd: req.cwd,
    ...(req.abortKey ? { abortKey: req.abortKey } : {}),
    ...(req.maxTurns !== undefined ? { maxTurns: String(req.maxTurns) } : {}),
    timeoutMs: req.timeoutMs,
    ...(mcpServers !== undefined ? { mcpServers } : {}),
    ...(folder ? { settings: folder.settings } : {}),
    ...(folder?.shellEnvFile ? { shellEnvFile: folder.shellEnvFile } : {}),
  };
  if (!req.streaming) return common;
  return {
    ...common,
    ...(req.idleTimeoutMs !== undefined ? { idleTimeoutMs: req.idleTimeoutMs } : {}),
    ...(req.onToolStart ? { onToolStart: req.onToolStart } : {}),
    ...(req.onFirstText ? { onFirstText: req.onFirstText } : {}),
  };
}

export function createClaudeEngine(deps?: Partial<ClaudeEngineDeps>): Engine {
  const call = deps?.callClaude ?? callClaudeSubprocess;
  const callStreaming = deps?.callClaudeStreaming ?? callClaudeStreamingSubprocess;
  const record = deps?.recordUsage ?? recordUsage;
  return {
    id: "claude",
    describe: () => "Claude Code",
    async run(req: EngineRequest): Promise<EngineResult> {
      const options = claudeOptionsFor(req);
      const result = req.streaming ? await callStreaming(options) : await call(options);
      // Die Ablage fängt Fehler selbst ab. Antworten warten weder auf die
      // Dateisperre noch auf das Schreiben, auch bei Abbruch oder Zeitlimit.
      if (req.streaming && result.rateLimit?.windows.length) void record("claude", result.rateLimit.windows);
      // tools bleibt undefined, wenn die CLI nichts meldete (unbekannt, nicht leer)
      return { ...result, engine: "claude" };
    },
  };
}
