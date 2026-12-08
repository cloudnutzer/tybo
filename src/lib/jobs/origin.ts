/** Werkzeugherkunft aus der echten Standardausgabe, nie aus dem Bericht (#877). */
import { parseCodexEvent } from "../engines/codex";
import { classifyTurnTools, toolUsesFromEvent, type ToolUse } from "../turn-tools";

const LOCAL_TOOLS = new Set(["Read", "Write", "Edit", "MultiEdit", "Glob", "Grep", "NotebookEdit", "TodoWrite"]);
const CODEX_ITEMS = new Set(["agent_message", "reasoning", "todo_list", "command_execution", "file_change", "mcp_tool_call", "web_search", "collab_tool_call"]);

export function createJobOrigin(engine: string, root: string, cwd: string, sessionId?: string) {
  let buffer = "";
  let started = false;
  let completed = false;
  let drained = false;
  let unknown = !["claude", "codex"].includes(engine);
  let foreign = false;
  function observe(uses: ToolUse[]) {
    for (const use of uses) {
      if (use.name === "Bash" && !use.command) unknown = true;
      if (!LOCAL_TOOLS.has(use.name) && !["Bash", "WebFetch", "WebSearch", "Task", "Agent"].includes(use.name) && !use.name.startsWith("mcp__")) unknown = true;
    }
    foreign ||= classifyTurnTools({ uses, cwd }, root).status !== "own";
  }
  function line(text: string) {
    if (!text.trim()) return;
    try {
      const event = JSON.parse(text);
      if (engine === "codex") {
        const parsed = parseCodexEvent(text);
        if (!parsed || parsed.type === "unknown") { unknown = true; return; }
        if (parsed.type === "thread.started") started = true;
        if (parsed.type === "turn.completed") completed = true;
        if (parsed.type === "error" || parsed.type === "turn.failed") unknown = true;
        if (parsed.type === "item") {
          if (!CODEX_ITEMS.has(parsed.item.kind)) unknown = true;
          observe(parsed.item.tools);
        }
      } else if (engine === "claude") {
        if (sessionId && event.session_id && event.session_id !== sessionId) unknown = true;
        if (event.type === "system" && event.subtype === "init") started = !!sessionId && event.session_id === sessionId;
        else if (event.type === "assistant") {
          if (!Array.isArray(event.message?.content)) unknown = true;
          else if (event.message.content.some((block: any) => !["text", "thinking", "redacted_thinking", "tool_use"].includes(block?.type)
            || (block.type === "tool_use" && typeof block.name !== "string"))) unknown = true;
          observe(toolUsesFromEvent(event));
        } else if (event.type === "result") {
          completed = event.is_error !== true && event.subtype === "success" && event.session_id === sessionId;
        } else if (!["system", "user", "rate_limit_event", "tool_progress", "tool_use_summary"].includes(event.type)) unknown = true;
      }
    } catch { unknown = true; }
  }
  return {
    push(text: string) {
      buffer += text;
      let end: number;
      while ((end = buffer.indexOf("\n")) >= 0) {
        line(buffer.slice(0, end));
        buffer = buffer.slice(end + 1);
      }
      // Keine unbegrenzte Ablage einer beschädigten Ereigniszeile.
      if (buffer.length > 1024 * 1024) { unknown = true; buffer = ""; }
    },
    end(ok: boolean) { if (buffer) line(buffer); buffer = ""; drained = ok; },
    foreignContent() { return foreign || unknown || !started || !completed || !drained; },
  };
}

/** Ein unbekannter früherer Lauf kann durch eine Fortsetzung nie eigen werden. */
export function combinedJobOrigin(previous: boolean | undefined, run: number, current: boolean): boolean {
  return current || (run > 1 && previous !== false);
}
