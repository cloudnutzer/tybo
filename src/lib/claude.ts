/**
 * Claude Code als Unterprozess (`claude -p`). Drei Wege, alle über den
 * Prozesskern in src/lib/claude/process.ts:
 *
 * - callClaude: JSON (mit --verbose als Ereignisliste) oder Text
 * - callClaudeStreaming: stream-json mit Fortschritt; jede Zeile wertet der
 *   Leser in src/lib/claude/stream.ts aus, hier werden nur seine Signale
 *   ausgeführt und das Ergebnis beurteilt
 * - runClaudeWithTimeout: Rohtext für Dienste wie den Check-in
 *
 * Fehler-Auswertung: src/lib/claude/result.ts. Plattform (Schlafsperre,
 * Home-Verzeichnis): src/lib/engines/platform.ts.
 *
 * Kosten bucht dieses Modul nicht (Issue #346): costUsd geht an den
 * Aufrufer, der den Lauf über src/lib/spend/credit.ts bucht.
 *
 * Anmeldung (Issue #349): ANTHROPIC_API_KEY kommt in allen drei Wegen nur
 * über subprocessEnv, also nach CLAUDE_AUTH (src/lib/engines/claude-auth.ts).
 * Ist apiKey eingestellt, aber kein Schlüssel da, startet kein Prozess:
 * callClaude und callClaudeStreaming liefern ein Fehlerergebnis (der übliche
 * Fallback greift), runClaudeWithTimeout wirft.
 *
 * Fehlt die CLI (Issue #565): unter Linux wirft schon der Start (ENOENT),
 * unter macOS endet caffeinate mit 127. callClaude und callClaudeStreaming
 * liefern in beiden Fällen ein Fehlerergebnis mit errorKind "not_installed",
 * runClaudeWithTimeout wirft den Startfehler wie bisher.
 */

import { spawn } from "bun";
import { DEFAULT_CLAUDE_MODEL } from "./default-model";
import { claudeAuthProblem } from "./engines/claude-auth";
import { abortAllEngineCalls, abortEngineCalls, activeEngineCallCount } from "./engines/calls";
import { homeDirectory, keepAwakeCommand } from "./engines/platform";
import { toolLabel } from "./engines/tool-labels";
import { abortError, checkAborted, currentExecution } from "./execution-context";
import { terminateProcessTree } from "./process-tree";
import { StreamPhaseTracker, stallPhaseLogText, type StallPhase } from "./stream-phase";
import { PRINT_MODE_DISALLOWED_TOOLS, subprocessEnv } from "./subprocess-env";
import { toolUsesFromEvent, type TurnTools } from "./turn-tools";
import { runClaudeProcess, STOP_GRACE_MS, type ClaudeProcessOutcome, type ClaudeRuntime } from "./claude/process";
import { claudeAuthError, claudeLimitError, claudeLimitText, judgeClaudeResult, type CliErrorSignal } from "./claude/result";
import {
  classifyExit,
  classifySpawnError,
  startFailureLogText,
  type ClaudeStartFailure,
} from "./claude/start-failure";
import type { EngineErrorKind, EngineRateLimit } from "./engines/types";
import {
  finishStreamReading,
  parseStreamLine,
  readStreamEvent,
  startStreamReading,
  type RunStep,
  type StreamOutcome,
} from "./claude/stream";
import { currentTurnTimer } from "./turn-timing";
import { checkLeanCliFlags, leanCliArgs, resetLeanCliFlagsForTests } from "./claude/lean";
import { withClaudeMcpConfig, type ClaudeMcpServers } from "./claude/mcp-config";

export { conversationEnv } from "./subprocess-env";
export { IDLE_CHECK_INTERVAL_MS } from "./claude/process";
export { hasCliSignal, isClaudeErrorResponse, isCliResultError, isCreditLimitError } from "./claude/result";
export { firstTextSnippet, MAX_RUN_STEPS, type RunStep } from "./claude/stream";

// ---------------------------------------------------------------------------
// Schnittstelle
// ---------------------------------------------------------------------------

/** Anfrage an einen Claude-Aufruf */
export interface ClaudeOptions {
  /** Eingabe für Claude, geht über stdin, nie über die Kommandozeile */
  prompt: string;
  /** Ausgabe von callClaude; ohne Angabe Text */
  outputFormat?: "json" | "text";
  /** Fortgesetzte Session (--resume) */
  resumeSessionId?: string;
  /** Modell; ohne Angabe DEFAULT_CLAUDE_MODEL */
  model?: string;
  /** Denkaufwand (low, medium, high, xhigh, max); ohne Angabe defaultEffort(model) */
  effort?: string;
  /** Freigegebene Werkzeuge (--allowedTools) */
  allowedTools?: string[];
  /** Höchstzahl Turns (--max-turns), als Text wie auf der Kommandozeile */
  maxTurns?: string;
  /** Arbeitsverzeichnis; ohne Angabe das des Bot-Prozesses */
  cwd?: string;
  /** Obergrenze der Gesamtzeit; ohne Angabe fünf Minuten */
  timeoutMs?: number;
  /** Schlüssel im Abbruch-Register, meist der Session-Schlüssel des Topics: /stop beendet den Aufruf darüber */
  abortKey?: string;
  /** Abbruch eines eigenen Aufrufers, unabhängig vom Gespräch. */
  signal?: AbortSignal;
  /**
   * Keine eigene Log-Zeile bei Zeitüberschreitung; im Streaming gar keine
   * Aufrufdiagnose. Der Aufrufer schreibt selbst einen kontrollierten Grund.
   */
  quiet?: boolean;
  /** Hilfsaufruf ohne Projektkontext, MCP, Werkzeuge oder Sitzungsdatei; nie mit Resume. */
  lean?: boolean;
  /** Eigene strikte MCP-Liste; undefined lässt die CLI ihre bisherigen Quellen lesen. */
  mcpServers?: ClaudeMcpServers;
  /**
   * Bauordner (Issue #1061): JSON für --settings. Es kommt zu den
   * Einstellungsdateien dazu und enthält nur Pfade, keine Geheimnisse.
   * Hilfsaufrufe (lean) bekommen es nie.
   */
  settings?: string;
  /**
   * Bauordner: Datei, die Claude Code vor jedem Bash-Befehl einliest
   * (CLAUDE_ENV_FILE). Gilt nur für Bash-Befehle, nicht für Claude Code selbst.
   */
  shellEnvFile?: string;
}

/** Anfrage an callClaudeStreaming: dazu Fortschritt und Leerlauf-Grenze */
export interface ClaudeStreamOptions extends ClaudeOptions {
  /** Ein Werkzeug startet; Anzeigename auf Deutsch, höchstens alle fünf Sekunden */
  onToolStart?: (label: string) => void;
  /**
   * Der erste Textblock über 30 Zeichen (meist der Plan), einmal je Aufruf:
   * Kurzfassung und der ungekürzte Block, aus dem sie stammt.
   */
  onFirstText?: (snippet: string, fullText: string) => void;
  /**
   * Leerlauf-Grenze (Issue #178): kommt so lange keine gültige stream-json-
   * Zeile, wird der Prozessbaum beendet (timeoutKind "idle"). Ohne Angabe gilt
   * nur timeoutMs.
   */
  idleTimeoutMs?: number;
}

/** Ergebnis eines Claude-Aufrufs */
export interface ClaudeResult {
  /** Kontext einzelner Modellanfragen aus assistant.usage, auch ohne result-Ereignis. */
  firstRequestContextTokens?: number;
  lastRequestContextTokens?: number;
  /** Antworttext; leer bei Abbruch und Zeitlimit */
  text: string;
  isError: boolean;
  /**
   * Bei gescheitertem Start "not_installed" oder "other" (Issue #565), bei
   * erkanntem Limit "usage_limit" oder "quota" (Issue #652), bei fehlender
   * Anmeldung "auth" (Issue #587). Nur bei isError.
   */
  errorKind?: Extract<EngineErrorKind, "not_installed" | "other" | "usage_limit" | "quota" | "auth">;
  /** Session für ein späteres --resume */
  sessionId?: string;
  /**
   * Kosten laut CLI in US-Dollar, falls gemeldet. Beim Strom die Summe aller
   * result-Ereignisse des Aufrufs, auch nach Abbruch, Zeitlimit oder
   * Lesefehler (was bis dahin gemeldet war).
   */
  costUsd?: number;
  /** Limit-Meldung und gemessene Fenster, auch bei Abbruch oder Fehler */
  rateLimit?: EngineRateLimit;
  /** Letzter strukturierter Verbrauchsbericht aus einem assistant-Ereignis. */
  usageReport?: Record<string, unknown>;
  /**
   * Über das Abbruch-Register beendet (/stop): kein Fehler im üblichen Sinn,
   * also kein Rückfall-Modell und kein Neuversuch mit frischer Session.
   */
  aborted?: boolean;
  /**
   * Zeitlimit gegriffen, Prozessbaum beendet. Die Arbeit des Laufs ist
   * verloren; ein Neuversuch würde nur ein weiteres Zeitfenster kosten.
   */
  timedOut?: boolean;
  /**
   * Nur callClaudeStreaming (Issue #178): "idle", wenn länger als
   * idleTimeoutMs keine Zeile kam, "total" für die Obergrenze timeoutMs.
   */
  timeoutKind?: "idle" | "total";
  /**
   * Werkzeuge des Aufrufs (Issue #53) aus stream-json bzw. json mit
   * --verbose. Fehlt, wenn die CLI nichts dazu lieferte (Textformat, altes
   * json-Format): dann sind sie unbekannt, nicht leer.
   */
  tools?: TurnTools;
  /**
   * Nur Streaming mit timedOut (Issue #179): die letzten Werkzeugschritte,
   * höchstens MAX_RUN_STEPS. Die Eingabe ist ungekürzt, damit Geheimnisse vor
   * jeder Kürzung maskiert werden können; gekürzt wird erst im Bericht.
   */
  steps?: RunStep[];
  /** Nur Streaming mit timedOut: der letzte Textblock, ungekürzt */
  lastText?: string;
  /** Nur Streaming mit timedOut: Laufzeit bis zum Abbruch */
  stoppedAfterMs?: number;
  /** Nur Streaming mit timedOut: Zeit seit der letzten gültigen Zeile */
  idleForMs?: number;
  /** Nur Streaming mit timedOut: wo der Lauf hing (Start, API, Modell, Werkzeug) */
  stallPhase?: StallPhase;
}

/** Zusätzliche Angaben für runClaudeWithTimeout */
export interface PlainClaudeRunOptions {
  /** Freigegebene Werkzeuge (--allowedTools) */
  allowedTools?: string[];
  /** Arbeitsverzeichnis; ohne Angabe das des Bot-Prozesses */
  cwd?: string;
}

// ---------------------------------------------------------------------------
// Einstellungen und Testzugänge
// ---------------------------------------------------------------------------

/** Programm der Claude-CLI; die Umgebungsvariable CLAUDE_PATH ersetzt es */
const cliProgram = process.env.CLAUDE_PATH || "claude";
const customCliPath = !!process.env.CLAUDE_PATH;
const homeDir = homeDirectory();
/** Gesamtzeit eines Aufrufs ohne eigene Angabe: fünf Minuten */
const DEFAULT_CALL_TIMEOUT_MS = 5 * 60_000;

/**
 * Denkaufwand ohne eigene Angabe: CLAUDE_EFFORT, sonst high für Opus und
 * Fable (seit dem Wechsel auf Opus 5.5 am 22.9.2026, vorher xhigh); bei
 * anderen Modellen entscheidet die CLI.
 */
export function defaultEffort(model: string): string | undefined {
  const fromEnv = process.env.CLAUDE_EFFORT;
  if (fromEnv) return fromEnv;
  const strongModel = model.includes("opus") || model.includes("fable");
  return strongModel ? "high" : undefined;
}

/** Prozessstart; nur Tests ersetzen ihn (setSpawnForTests), nie global process.env */
let startProcess: typeof spawn = spawn;

/** Nur für Tests: Prozessstart durch eine Attrappe ersetzen, null stellt zurück. */
export function setSpawnForTests(fn: typeof spawn | null): void {
  startProcess = fn ?? spawn;
  resetLeanCliFlagsForTests();
}

/**
 * Uhr, Timer und Prozessbeendigung (Issue #178). Nur Tests ersetzen sie
 * (setRuntimeForTests): eine Attrappe mit pid 0 darf nie echt beendet werden,
 * process.kill(-0) träfe die eigene Prozessgruppe.
 */
type ClaudeClock = Omit<ClaudeRuntime, "spawn">;

const realClock: ClaudeClock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  setInterval: (fn, ms) => setInterval(fn, ms),
  clearInterval: (handle) => clearInterval(handle as ReturnType<typeof setInterval>),
  terminate: terminateProcessTree,
  stopGraceMs: STOP_GRACE_MS,
  os: process.platform,
};

let clock: ClaudeClock = realClock;

/** Nur für Tests: Uhr, Timer und Prozessbeendigung ersetzen, null stellt zurück. */
export function setRuntimeForTests(r: Partial<ClaudeClock> | null): void {
  clock = r ? { ...realClock, ...r } : realClock;
}

function runtime(): ClaudeRuntime {
  return { ...clock, spawn: startProcess };
}

// ---------------------------------------------------------------------------
// Abbruch-Register (/stop): seit Issue #121 für alle Motoren in
// src/lib/engines/calls.ts; die Claude-Namen bleiben als Aliase.
// ---------------------------------------------------------------------------

/** Alias von abortEngineCalls (src/lib/engines/calls.ts) */
export const abortClaudeCalls = abortEngineCalls;
/** Alias von abortAllEngineCalls (src/lib/engines/calls.ts) */
export const abortAllClaudeCalls = abortAllEngineCalls;
/** Alias von activeEngineCallCount (src/lib/engines/calls.ts) */
export const activeClaudeCallCount = activeEngineCallCount;

// ---------------------------------------------------------------------------
// Kommandozeile und Umgebung
// ---------------------------------------------------------------------------

/** Schalter für claude -p, gemeinsam für JSON, Text und stream-json, in fester Reihenfolge */
function printModeFlags(format: "json" | "text" | "stream-json", o: ClaudeOptions, model: string): string[] {
  const level = o.effort ?? defaultEffort(model);
  // json mit --verbose liefert alle Ereignisse als Liste samt Werkzeugaufrufen
  // (Issue #53); stream-json braucht --verbose ohnehin, die Teil-Nachrichten
  // halten den Leerlauf-Wächter wach und zeigen beim Zeitlimit, wo es hing
  const verbose = format === "json" ? ["--verbose"] : format === "stream-json" ? ["--verbose", "--include-partial-messages"] : [];
  return [
    "-p", "--output-format", format, ...verbose, "--model", model,
    ...(level ? ["--effort", level] : []),
    ...(o.allowedTools && o.allowedTools.length > 0 ? ["--allowedTools", o.allowedTools.join(",")] : []),
    // Werkzeuge, auf die claude -p nur warten würde (etwa Monitor), sind gesperrt
    "--disallowedTools", PRINT_MODE_DISALLOWED_TOOLS.join(","),
    ...(o.resumeSessionId ? ["--resume", o.resumeSessionId] : []),
    ...(o.maxTurns ? ["--max-turns", o.maxTurns] : []),
    ...(o.settings && !o.lean ? ["--settings", o.settings] : []),
    ...(o.lean ? leanCliArgs() : []),
  ];
}

/**
 * Umgebung eines CLI-Subprozesses (Issue #54): ohne Geheimnisse außer den
 * Freigaben, ohne CLAUDECODE, mit TYBO_SUBPROCESS=1 und dem Gespräch des
 * laufenden Aufrufs. Hooks in .claude/settings.local.json prüfen auf
 * TYBO_SUBPROCESS: ein Stop-Hook brachte sonst in langen Sessions alte
 * Befunde zurück (9.9.2026). Den API-Schlüssel setzt subprocessEnv nach
 * CLAUDE_AUTH, für alle drei Wege gleich.
 */
function cliEnv(cwd: string, lean = false, logFilter = true, mcpServers?: ClaudeMcpServers, shellEnvFile?: string): Record<string, string> {
  return { ...subprocessEnv({ cwd, home: homeDir, conversationKey: currentExecution()?.key,
    mcpServers: lean ? {} : mcpServers, logFilter }), HOME: homeDir, PATH: process.env.PATH || "",
    ...(shellEnvFile && !lean ? { CLAUDE_ENV_FILE: shellEnvFile } : {}) };
}

/** Hilfe läuft durch denselben Prozesskern: Zeitlimit, /stop und Herunterfahren gelten auch hier. */
async function leanOptions(given: ClaudeOptions, cwd: string): Promise<ClaudeOptions | null> {
  // Bauordner (Issue #1061): Ein Hilfsaufruf bekommt dessen Rechte nie, auch wenn er
  // am Ende doch voll läuft (Fortsetzen einer Session, CLI ohne die schlanken Schalter)
  const request: ClaudeOptions = given.lean ? { ...given, settings: undefined, shellEnvFile: undefined } : given;
  if (!request.lean || request.resumeSessionId) return { ...request, lean: false };
  try {
    const lean = await checkLeanCliFlags(async () => {
      const run = await runClaudeProcess({ command: [cliProgram, "--help"], cwd,
        env: cliEnv(cwd, true, false), input: "", timeoutMs: Math.min(5_000, request.timeoutMs ?? 5_000),
        abortKey: request.abortKey, signal: request.signal, quiet: true }, runtime());
      if (run.aborted) throw abortError();
      return run.exitCode === 0 && !run.limit && run.readError === undefined ? run.stdout : null;
    });
    checkAborted();
    return request.signal?.aborted ? null : { ...request, lean, ...(lean ? { mcpServers: undefined } : {}) };
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") return null;
    throw error;
  }
}

/**
 * Diagnose eines gescheiterten Starts (Issue #565): Wurf beim Start oder
 * Exit-Code 127 ohne Ausgabe (macOS, caffeinate fand claude nicht). Nur nach
 * Abbruch und Zeitlimit geprüft: die gehen vor.
 */
function startFailureOf(run: ClaudeProcessOutcome, cwd: string): ClaudeStartFailure | undefined {
  if (run.startError !== undefined) return classifySpawnError(run.startError, { cwd, customPath: customCliPath });
  return classifyExit(run.exitCode, run.stdout, { customPath: customCliPath });
}

/** Fehlerergebnis eines gescheiterten Starts; Text und Log nur aus kontrollierten Feldern */
function startFailedResult(failure: ClaudeStartFailure, where: string, quiet = false): ClaudeResult {
  const detail = startFailureLogText(failure);
  if (!quiet) console.error(`[${where}] Start fehlgeschlagen: ${detail}`);
  return { text: `Claude Code konnte nicht gestartet werden (${detail}).`, isError: true, errorKind: failure.kind };
}

/** Lauf ohne verwertbare Ausgabe (Lese- oder Schreibfehler) */
const failedCall = (): ClaudeResult => ({ text: "", isError: true });

/** Gemeinsames Urteil für Text, JSON und Strom; ohne Fehler nie eine Fehlerart. */
function resultStatus(text: string, signal?: CliErrorSignal, rateLimit?: EngineRateLimit, quiet = false): Pick<ClaudeResult, "isError" | "errorKind"> {
  const isError = judgeClaudeResult(signal, text, rateLimit);
  if (isError && claudeAuthError(text, signal)) return { isError, errorKind: "auth" };
  return { isError, ...limitErrorDetails(isError, text, rateLimit, signal, quiet) };
}

/** Diagnose nur beim Limit-Fehler; beliebiger Antwortinhalt bleibt vollständig aus dem Log. */
function limitErrorDetails(
  isError: boolean,
  text: string,
  rateLimit?: EngineRateLimit,
  signal?: CliErrorSignal,
  quiet = false
): Pick<ClaudeResult, "errorKind"> {
  const errorKind = isError ? claudeLimitError(text, rateLimit) : undefined;
  if (!errorKind) return {};
  if (!quiet) console.error(`[ClaudeLimit] ${JSON.stringify({
    errorKind,
    rateLimit: rateLimit ?? null,
    result: {
      is_error: signal?.is_error ?? null,
      subtype: signal?.subtype ?? null,
      api_error_status: signal?.api_error_status ?? null,
    },
    ...(claudeLimitText(text) ? { message: text.trimStart().slice(0, 120) } : { textLength: text.length }),
  })}`);
  return { errorKind };
}

/** CLAUDE_AUTH=apiKey ohne Schlüssel: kein Prozess, ein Fehlerergebnis mit der Meldung; sonst null */
function blockedByAuth(quiet = false): ClaudeResult | null {
  const problem = claudeAuthProblem();
  if (!problem) return null;
  if (!quiet) console.error(`[Claude] Nicht gestartet: ${problem}`);
  return { text: problem, isError: true, errorKind: "auth" };
}

// ---------------------------------------------------------------------------
// callClaude
// ---------------------------------------------------------------------------

/**
 * Ein Claude-Aufruf mit JSON- oder Textausgabe. Zeitlimit, Abbruch und
 * Aufräumen übernimmt der Prozesskern; hier wird nur die Ausgabe gedeutet.
 */
export async function callClaude(request: ClaudeOptions): Promise<ClaudeResult> {
  const format = request.outputFormat ?? "text";
  const model = request.model ?? DEFAULT_CLAUDE_MODEL;
  const limitMs = request.timeoutMs ?? DEFAULT_CALL_TIMEOUT_MS;
  const workDir = request.cwd || process.cwd();
  const blocked = blockedByAuth();
  if (blocked) return blocked;
  const options = request.lean ? await leanOptions(request, workDir) : request;
  if (!options) return { text: "", isError: true, aborted: true };
  const run = await withClaudeMcpConfig(options.mcpServers, workDir, mcpFlags => runClaudeProcess(
    {
      command: keepAwakeCommand([cliProgram, ...printModeFlags(format, options, model), ...mcpFlags], clock.os),
      cwd: workDir,
      env: cliEnv(workDir, options.lean, !request.lean, options.mcpServers, options.shellEnvFile),
      input: request.prompt,
      timeoutMs: limitMs,
      abortKey: request.abortKey,
      signal: request.signal,
    },
    runtime()
  ));
  if (run.aborted) return { text: "", isError: true, aborted: true };
  if (run.limit) {
    if (!request.quiet) console.error(`[Claude] Zeitlimit nach ${Math.round(limitMs / 1000)}s (Modell ${model}), Prozessbaum beendet`);
    return { text: "", isError: true, timedOut: true };
  }
  const startFailure = startFailureOf(run, workDir);
  if (startFailure) return startFailedResult(startFailure, "Claude");
  if (run.readError !== undefined || run.inputError !== undefined) return failedCall();
  if (format === "json") return jsonResult(run.stdout, workDir);
  // Textformat: kein CLI-Signal, nur das Textmuster
  return { text: run.stdout.trim(), ...resultStatus(run.stdout) };
}

/** JSON aus der Ausgabe; undefined, wenn sie keins ist */
function parseJsonOutput(output: string): unknown {
  try {
    return JSON.parse(output);
  } catch {
    return undefined;
  }
}

/**
 * JSON-Ausgabe von callClaude: ein Objekt (altes Format) oder die
 * Ereignisliste von --verbose mit dem result-Ereignis. Kein gültiges JSON:
 * Textmuster auf die ganze Ausgabe.
 */
function jsonResult(output: string, cwd: string): ClaudeResult {
  const parsed: any = parseJsonOutput(output);
  if (parsed === undefined) return { text: output, ...resultStatus(output) };
  const events: any[] | null = Array.isArray(parsed) ? parsed : null;
  const tools: TurnTools | undefined = events ? { uses: events.flatMap(toolUsesFromEvent), cwd } : undefined;
  // Nur für das Urteil: falls --verbose Limit-Ereignisse enthält, dieselben
  // Regeln wie beim Strom. Limit-Messwerte bleiben hier intern (M14-01).
  // Einzelne assistant-Anfragen liefern dagegen denselben Kontext wie im Strom.
  let reading = startStreamReading();
  for (const event of events ?? []) {
    if (event?.type === "rate_limit_event" || event?.type === "assistant") reading = readStreamEvent(reading, event, clock.now()).reading;
  }
  const withTools = { ...(tools ? { tools } : {}),
    ...(reading.firstRequestContextTokens !== undefined ? { firstRequestContextTokens: reading.firstRequestContextTokens } : {}),
    ...(reading.lastRequestContextTokens !== undefined ? { lastRequestContextTokens: reading.lastRequestContextTokens } : {}) };
  const rateLimit = reading.rateLimit;
  const final = events ? events.find((e) => e?.type === "result") : parsed;
  if (!final) return { text: "", isError: true, ...limitErrorDetails(true, "", rateLimit), ...withTools };
  const cost = typeof final.total_cost_usd === "number" ? final.total_cost_usd : undefined;
  // Im Listenformat nie die ganze Ereignisliste als Antworttext
  const text = final.result || (events ? "" : output);
  return { text, sessionId: final.session_id, ...resultStatus(String(text), final, rateLimit), costUsd: cost, ...withTools };
}

// ---------------------------------------------------------------------------
// runClaudeWithTimeout
// ---------------------------------------------------------------------------

/**
 * Claude im Textformat für Dienste (Check-in): liefert die Ausgabe roh, wirft
 * bei Zeitlimit Error("Timeout"), bei abgebrochener Ausführung AbortError,
 * bei CLAUDE_AUTH=apiKey ohne Schlüssel einen Error mit der Meldung (ohne
 * Prozess). Ohne Modell.
 */
export async function runClaudeWithTimeout(prompt: string, timeoutMs: number, extra: PlainClaudeRunOptions = {}): Promise<string> {
  const workDir = extra.cwd || process.cwd();
  const problem = claudeAuthProblem();
  if (problem) throw new Error(problem);
  const toolFlags = extra.allowedTools ? ["--allowedTools", extra.allowedTools.join(",")] : [];
  const flags = ["-p", "--output-format", "text", ...toolFlags, "--disallowedTools", PRINT_MODE_DISALLOWED_TOOLS.join(",")];
  const run = await runClaudeProcess(
    { command: keepAwakeCommand([cliProgram, ...flags], clock.os), cwd: workDir, env: cliEnv(workDir), input: prompt, timeoutMs },
    runtime()
  );
  // Startfehler wie bisher als Wurf (Issue #565), mit kontrollierter Logzeile
  if (run.startError !== undefined) {
    console.error(`[Claude] Start fehlgeschlagen: ${startFailureLogText(classifySpawnError(run.startError, { cwd: workDir, customPath: customCliPath }))}`);
    throw run.startError;
  }
  if (run.readError !== undefined) throw run.readError;
  checkAborted();
  if (run.limit) throw new Error("Timeout");
  if (run.inputError !== undefined) throw run.inputError;
  return run.stdout;
}

// ---------------------------------------------------------------------------
// callClaudeStreaming
// ---------------------------------------------------------------------------

/**
 * Claude mit stream-json und Fortschritt. Jede gültige Zeile ist ein
 * Lebenszeichen (Issue #178) und geht an den Phasen-Tracker und den Leser;
 * dessen Signale werden hier ausgeführt: Werkzeug und erster Text als
 * Fortschritt. Die Kosten sammelt der Leser und liefert sie im Ergebnis.
 */
export async function callClaudeStreaming(request: ClaudeStreamOptions): Promise<ClaudeResult> {
  const model = request.model ?? DEFAULT_CLAUDE_MODEL;
  const workDir = request.cwd || process.cwd();
  const blocked = blockedByAuth(request.quiet);
  if (blocked) return blocked;
  const options = request.lean ? await leanOptions(request, workDir) : request;
  if (!options) return { text: "", isError: true, aborted: true };
  let reading = startStreamReading();
  // Die CLI schickt auch während langer Werkzeuge alle 30 s tool_progress,
  // beim Generieren kommen die stream_event-Deltas dazu: ein arbeitender Lauf
  // ist nie still
  const phase = new StreamPhaseTracker(clock.now());

  // Phasenzeiten (Issue #933): erstes gültiges Ereignis des Laufs
  const timer = currentTurnTimer();
  const onLine = (line: string, alive: () => number) => {
    const event = parseStreamLine(line);
    if (!event) return;
    if (timer?.has("engineCall")) timer.markOnce("firstEvent");
    const at = alive();
    phase.observe(event, at);
    const step = readStreamEvent(reading, event, at);
    reading = step.reading;
    for (const signal of step.signals) {
      if (signal.kind === "tool") request.onToolStart?.(toolLabel(signal.name));
      else request.onFirstText?.(signal.snippet, signal.text);
    }
  };

  const run = await withClaudeMcpConfig(options.mcpServers, workDir, mcpFlags => runClaudeProcess(
    {
      command: keepAwakeCommand([cliProgram, ...printModeFlags("stream-json", options, model), ...mcpFlags], clock.os),
      cwd: workDir,
      env: cliEnv(workDir, options.lean, !request.lean, options.mcpServers, options.shellEnvFile),
      input: request.prompt,
      timeoutMs: request.timeoutMs ?? DEFAULT_CALL_TIMEOUT_MS,
      idleTimeoutMs: request.idleTimeoutMs,
      abortKey: request.abortKey,
      signal: request.signal,
      quiet: request.quiet,
      onLine,
    },
    runtime()
  ));

  const outcome = finishStreamReading(reading);
  // Bis hierher gemeldete Kosten und Limits gehen bei jedem Ausgang mit.
  const measured = {
    ...(outcome.costUsd !== undefined ? { costUsd: outcome.costUsd } : {}),
    ...(outcome.rateLimit ? { rateLimit: outcome.rateLimit } : {}),
    ...(outcome.firstRequestContextTokens !== undefined ? { firstRequestContextTokens: outcome.firstRequestContextTokens } : {}),
    ...(outcome.lastRequestContextTokens !== undefined ? { lastRequestContextTokens: outcome.lastRequestContextTokens } : {}),
    ...(outcome.usageReport ? { usageReport: outcome.usageReport } : {}),
  };
  if (run.aborted) return { text: "", isError: true, aborted: true, ...measured };
  const tools: TurnTools = { uses: outcome.uses, cwd: workDir };
  // Auch ein Lesefehler nach dem Zeitlimit bleibt ein Zeitlimit: sonst
  // startete chat-turn einen frischen Resume-Versuch mit neuem Zeitfenster
  if (run.limit) return { ...timeoutResult(run, outcome, tools, phase, model, request.quiet), ...measured };
  // Ohne Lauf keine Ausgabe, kein Leser-Ergebnis: nur die Diagnose (Issue #565)
  const startFailure = outcome.text || outcome.sessionId ? undefined : startFailureOf(run, workDir);
  if (startFailure) return { ...startFailedResult(startFailure, "Claude streaming", request.quiet), ...measured };
  if (run.readError !== undefined || run.inputError !== undefined) {
    if (!request.quiet) {
      console.error("[Claude streaming] Fehler:", run.readError ?? run.inputError);
      if (run.stderr) console.error("[Claude streaming] stderr:", run.stderr.substring(0, 500));
    }
    return { ...failedCall(), ...measured };
  }

  if (!request.quiet && outcome.joinedTurns) {
    console.error(`[Claude streaming] ${outcome.joinedTurns} fertige Turns in einem Aufruf (Hook?), alle weitergegeben`);
  }
  const length = outcome.text ? `${outcome.text.length} Zeichen` : "LEER";
  if (!request.quiet) {
    console.error(`[Claude streaming] Ergebnis: text=${length}, sessionId=${outcome.sessionId || "keine"}`);
    if (run.stderr) console.error("[Claude streaming] stderr:", run.stderr.substring(0, 500));
  }

  // Ein Hook kann mehrere fertige Turns verbinden: eine abschließende Limit-
  // Meldung bleibt für das Urteil sichtbar, der Antworttext bleibt vollständig.
  const lastText = reading.result?.text || outcome.lastText;
  const judgmentText = outcome.joinedTurns && claudeLimitText(lastText) ? lastText : outcome.text;
  return {
    text: outcome.text, sessionId: outcome.sessionId,
    ...resultStatus(judgmentText, outcome.signal, outcome.rateLimit, request.quiet),
    costUsd: outcome.costUsd, tools, ...measured,
  };
}

/** Ergebnis beim Zeitlimit: Stand des Laufs für den Bericht (Issue #179) */
function timeoutResult(
  run: ClaudeProcessOutcome,
  outcome: StreamOutcome,
  tools: TurnTools,
  phase: StreamPhaseTracker,
  model: string,
  quiet = false
): ClaudeResult {
  const at = run.limitAt ?? clock.now();
  const stoppedAfterMs = at - run.startedAt;
  const idleForMs = at - run.lastActivityAt;
  const stallPhase = phase.snapshot(at);
  if (!quiet) console.error(
    `[Claude streaming] Zeitlimit (${run.limit}) nach ${Math.round(stoppedAfterMs / 1000)}s, ` +
      `letztes Lebenszeichen vor ${Math.round(idleForMs / 1000)}s, Phase: ${stallPhaseLogText(stallPhase)} ` +
      `(Modell ${model}), sessionId=${outcome.sessionId || "keine"}, Prozessbaum beendet`
  );
  if (!quiet && run.stderr) console.error("[Claude streaming] stderr (Zeitlimit):", run.stderr.substring(0, 500));
  return {
    text: "",
    sessionId: outcome.sessionId,
    isError: true,
    timedOut: true,
    timeoutKind: run.limit,
    tools,
    steps: outcome.steps,
    ...(outcome.lastText ? { lastText: outcome.lastText } : {}),
    stoppedAfterMs,
    idleForMs,
    stallPhase,
  };
}
