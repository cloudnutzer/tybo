/** NDJSON von agy 1.5.18. Jeder Lauf braucht einen eigenen Parser (M15-03). */
import { bashToolUse, type ToolUse, type TurnTools } from "../turn-tools";
import type { EngineUsage } from "./types";
import type { AgyStopReason } from "./agy-errors";
export { parseAgyError } from "./agy-errors";

type JsonObject = Record<string, unknown>;
const object = (value: unknown): JsonObject | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : undefined;
const string = (value: unknown): string | undefined => typeof value === "string" ? value : undefined;
const id = (value: unknown): string | undefined => string(value)?.trim() ? value as string : undefined;

const stopReason = (value: unknown): AgyStopReason | undefined => value === "print_timeout" || value === "interrupted" ? value : undefined;

export type AgyEvent =
  | { type: "init"; sessionId: string }
  | { type: "step_update"; text?: string; tool?: ToolUse }
  | { type: "result"; text: string; isError: boolean };

/** Nur Werkzeugnamen und ausgewählte Parameter, niemals Werkzeugausgaben oder Denktexte. */
export function agyToolUse(name: string, parameters: unknown): ToolUse {
  const input = object(parameters) ?? {};
  switch (name) {
    case "run_command": {
      const command = string(input.CommandLine);
      // Die Zeilengrenze des Lesers begrenzt die Eingabe; kürzen erst nach dem Maskieren.
      return command ? bashToolUse(command, undefined, { keepFullCommand: true }) : { name: "Bash", source: "agy-unknown" };
    }
    case "view_file": case "read_file": {
      const path = id(input.AbsolutePath) ?? id(input.Path);
      return path ? { name: "Read", path } : { name: "Read", source: "agy-unknown" };
    }
    // Aus Binary, nicht geprobt (agy 1.5.18): Schreibwirkung auch ohne gültigen Pfad.
    case "write_to_file": case "write_file": case "replace_file_content": case "multi_replace_file_content": {
      const path = id(input.TargetFile) ?? id(input.AbsolutePath);
      return { name: name === "write_to_file" || name === "write_file" ? "Write" : "Edit", ...(path ? { path } : {}) };
    }
    // Lokale Suche laut agy-Änderungsprotokoll (1.2.7); kein geprobtes Parameterschema.
    case "list_dir": case "find_by_name": return { name: "Glob" };
    case "grep_search": return { name: "Grep" };
    case "search_web": return { name: "WebSearch" };
    case "invoke_subagent": case "browser_subagent": return { name: "Task" };
    case "read_url_content": case "open_browser_url": case "read_browser_page": return { name: "WebFetch" };
    case "call_mcp_tool": {
      const server = id(input.ServerName), tool = id(input.ToolName);
      // Modellparameter benennen nur den Aufruf, niemals eine vertrauenswürdige Herkunft.
      // Der Trenner __ darf nicht im Server stehen oder mit dessen Ende verschmelzen.
      if (server && tool && /^[\w.-]+$/.test(server) && /^[\w.-]+$/.test(tool)
        && !server.includes("__") && !server.endsWith("_") && !tool.includes("__")) return { name: `mcp__${server}__${tool}` };
      break;
    }
    default: if (name.startsWith("browser_")) return { name: "WebFetch" };
  }
  return { name: /^[\w.-]+$/.test(name) ? name : "agy_unknown", source: "agy-unknown" };
}

const USAGE_FIELDS = {
  input_tokens: "inputTokens", output_tokens: "outputTokens",
  cache_read_tokens: "cachedInputTokens", thinking_tokens: "reasoningOutputTokens",
} as const;

export class AgyStream {
  readonly stats = { malformedLines: 0, unknownEvents: 0 };
  sessionId?: string;
  sessionLost = false;
  private sawOutput = false;
  /** init oder Schritt gesehen: erst dann kann ein Werkzeug gelaufen sein. */
  private sawTurn = false;
  stopReason?: AgyStopReason;
  private completed?: Extract<AgyEvent, { type: "result" }>;
  private sawResult = false;
  private invalid = false;
  private incompleteTools = false;
  private readonly uses = new Map<string, ToolUse>();
  private readonly toolInputs = new Map<string, { name: string; parameters: JsonObject }>();
  private readonly counted = new Set<string>();
  private readonly responses = new Set<string>();
  private readonly totals: EngineUsage = {};
  private incompleteUsage = false;
  /** Nur zum Abgleich, niemals als Ersatz für die neuen Modellschritte. */
  usageExceedsResult = false;

  constructor(private readonly expectedSessionId?: string) {}

  /** Kein init, Schritt, beschädigtes JSON oder sonstiges Ereignis empfangen. */
  get isEmpty(): boolean { return !this.sawOutput; }

  /**
   * Weder init noch Schritt, höchstens ein Abschlussergebnis. Beleg agy 1.5.20
   * (Probe 1.12.2026): Eine unbekannte --conversation endet mit result, num_turns 0.
   */
  get noTurnStarted(): boolean { return !this.sawTurn; }

  /** Ändert sich genau einmal je neuem DONE-Modellschritt, auch wenn dessen Verbrauch unvollständig ist. */
  get completedUsageSteps(): number { return this.counted.size; }

  private lostSession(): never {
    this.sessionLost = true;
    this.invalid = true;
    throw new Error("agy: Die angeforderte Session wurde nicht fortgesetzt.");
  }

  get result(): Extract<AgyEvent, { type: "result" }> | undefined {
    return this.completed && { ...this.completed, isError: this.completed.isError || this.invalid };
  }

  get tools(): TurnTools {
    return { uses: [...this.uses.values()], ...(!this.result || this.result.isError || this.incompleteTools ? { unknown: true } : {}) };
  }

  get usage(): EngineUsage | undefined {
    if (!Object.keys(this.totals).length) return undefined;
    return { ...this.totals, ...(this.totals.inputTokens !== undefined
      ? { inputTokens: this.totals.inputTokens + (this.totals.cachedInputTokens ?? 0) } : {}) };
  }

  get usageComplete(): boolean {
    return !!this.result && !this.result.isError && !this.incompleteUsage && !this.invalid
      && this.stats.malformedLines === 0 && this.stats.unknownEvents === 0 && this.counted.size > 0
      && this.responses.size === this.counted.size;
  }

  private malformed(): undefined {
    this.stats.malformedLines++;
    // Ein unlesbares Ereignis kann ein Schritt gewesen sein; erst ein lesbares result allein belegt „kein Turn“.
    this.sawTurn = true;
    // Eine übersprungene Zeile könnte ein Werkzeug enthalten haben.
    this.incompleteTools = true;
    return undefined;
  }

  private unknown(): undefined {
    this.stats.unknownEvents++;
    this.sawTurn = true;
    this.incompleteTools = true;
    return undefined;
  }

  readLine(line: string): AgyEvent | undefined {
    if (!line.trim()) return;
    this.sawOutput = true;
    let value: unknown;
    try { value = JSON.parse(line); } catch { return this.malformed(); }
    const event = object(value);
    if (!event || typeof event.event !== "string") return this.malformed();
    if (event.event === "result") {
      if (this.sawResult) throw new Error("agy: Mehr als ein Abschlussergebnis.");
      this.sawResult = true;
      const result = object(event.result);
      const cumulative = object(result?.usage);
      this.usageExceedsResult = ["input_tokens", "output_tokens", "cache_read_tokens"].some(raw => {
        const total = this.totals[USAGE_FIELDS[raw as keyof typeof USAGE_FIELDS]];
        return typeof cumulative?.[raw] === "number" && total !== undefined && total > (cumulative[raw] as number);
      });
      if (this.expectedSessionId && result?.conversation_id !== this.expectedSessionId) this.lostSession();
      const valid = !!this.sessionId && result?.conversation_id === this.sessionId
        && typeof result.response === "string" && (result.status === "SUCCESS" || result.status === "ERROR");
      // Ein ungültiges, aber lesbares result trägt kein Werkzeug (agy 1.5.20: result ohne init).
      if (!valid) { const turn = this.sawTurn; this.malformed(); this.sawTurn = turn; }
      this.stopReason = valid ? stopReason(result?.finished_reason) : undefined;
      this.completed = { type: "result", text: valid ? result!.response as string : "",
        isError: !valid || result?.status !== "SUCCESS" || !(result.response as string).trim()
          || !!result.error || !!this.stopReason || this.invalid };
      return this.completed;
    }
    if (event.event === "init") {
      this.sawTurn = true;
      const sessionId = id(event.conversation_id);
      if (!sessionId) return this.malformed();
      if (this.expectedSessionId && sessionId !== this.expectedSessionId) this.lostSession();
      if (this.sawResult || (this.sessionId && this.sessionId !== sessionId)) {
        this.invalid = true;
        return this.malformed();
      }
      this.sessionId = sessionId;
      return { type: "init", sessionId };
    }
    if (event.event !== "step_update") return this.unknown();
    this.sawTurn = true;
    if (this.sawResult) { this.invalid = true; return this.malformed(); }
    const step = object(event.step_update);
    if (!step || !id(step.conversation_id) || !Number.isSafeInteger(step.step_index) || (step.step_index as number) < 0
      || (step.state !== "ACTIVE" && step.state !== "DONE") || typeof step.step_type !== "string") return this.malformed();
    const key = JSON.stringify([step.conversation_id, step.step_index]);
    if (step.step_type === "agent_response") {
      this.responses.add(key);
      if (step.state === "DONE" && !this.counted.has(key)) {
        this.counted.add(key);
        const usage = object(step.usage);
        if (["input_tokens", "output_tokens", "cache_read_tokens"].some(field =>
          !Number.isSafeInteger(usage?.[field]) || (usage![field] as number) < 0)) this.incompleteUsage = true;
        for (const [raw, field] of Object.entries(USAGE_FIELDS)) {
          const value = usage?.[raw];
          if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) {
            this.totals[field] = (this.totals[field] ?? 0) + value;
          }
        }
      }
      // Auch DONE enthält neue Deltas. Nur Verbrauch und Werkzeuge werden zusammengeführt.
      return { type: "step_update", text: string(step.text_delta) };
    }
    if (step.step_type === "tool") {
      const info = object(step.tool_info);
      const name = id(step.tool_name) ?? id(info?.name);
      if (!name) return this.malformed();
      const previous = this.toolInputs.get(key);
      const parameters = object(info?.parameters) ?? {};
      // Widersprüche dürfen einen früheren Netzabruf nicht nachträglich als eigen einstufen.
      if (previous && (previous.name !== name || Object.entries(parameters).some(([key, value]) =>
        key in previous.parameters && JSON.stringify(previous.parameters[key]) !== JSON.stringify(value)))) this.incompleteTools = true;
      const merged = { ...previous?.parameters, ...parameters };
      const tool = agyToolUse(name, merged);
      const first = !previous;
      this.toolInputs.set(key, { name, parameters: merged });
      this.uses.set(key, tool);
      return { type: "step_update", ...(first ? { tool } : {}) };
    }
    if (["user_input", "system_message", "error_message"].includes(step.step_type)) return;
    return this.unknown();
  }
}

export function createAgyStream(expectedSessionId?: string): AgyStream { return new AgyStream(expectedSessionId); }
