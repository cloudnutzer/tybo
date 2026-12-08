/**
 * agy-Produktivadapter (Entscheidung 0032).
 * Die Freigabe je Anmeldeart bleibt unabhängig von Registrierung und Version.
 */
import { spawn } from "bun";
import { AGY_RELEASE, agyReleaseProblem, agyRightsProblem, type AgyRelease } from "./agy-release";
import { agyModelCatalog, requireAgyModel, AgyModelError, type AgyModelCatalog } from "./agy-models";
import { sameAgyBinding } from "../engine-switch";
import { join, resolve } from "node:path";
import { checkAborted, currentExecution, isAbortError } from "../execution-context";
import { firstTextSnippet, MAX_RUN_STEPS } from "../claude";
import { createAgyStream, type AgyStream } from "./agy-stream";
import { AGY_ERROR_TEXT, parseAgyError } from "./agy-errors";
import { ENGINE_EXIT_WAIT_MS, engineShutdownStarted, registerEngineCall, unregisterEngineCall, trackEngineProcess, trackEngineTermination, waitForEngineExit, type EngineCallEntry, type EngineProc } from "./calls";
import type { CodexRuntime } from "./codex";
import { superviseRun, type RunControl, type RunEnd } from "./lifecycle";
import { createLineReader, LineTooLongError } from "./lines";
import { hostPlatform, keepAwakeCommand, signalTree, startsOwnGroup } from "./platform";
import { toolLabel, TOOL_LABELS } from "./tool-labels";
import { maskSecrets, projectSecretsOrThrow, type SecretValue } from "../jobs/mask";
import { estimateAgyCost, estimateAgyKnownCost } from "./agy-cost";
import { agyBudgetSettings, getSettings } from "../settings";
import { BudgetExhaustedError, closeAtLeast, closeDailyHold, dailyLimitUsd, holdAgyDailyBudget, inspectAgyBudget, spendFilePath, type AgyBudgetLimits } from "../spend/ledger";
import type { Engine, EngineAccounting, EngineErrorKind, EngineRequest, EngineResult } from "./types";
import { AgyAuthError, agyAuthCacheKey, agyAuthSettingsArgs, agySessionBinding, assertAgyAuth, resolveAgyAuth, validAgyBinding, validAgySessionId, withAgyAuth, type AgyAuth, type AgyEnv } from "./agy-auth";
import { filterSubprocessEnv } from "../subprocess-env";
import { applyAgyMcpEnv, currentAgyMcpPlan, prepareAgyMcp, type AgyMcpPlan } from "./agy-mcp";
import { agySkillUser, boundAgySkills, inspectAgySkills } from "./agy-skills";
import type { SkillItem } from "../../web/tool-parity-types";
import { AGY_ACCOUNT_NOTICE, AGY_IDENTITY_MISMATCH, agyKeyStatus, agyAccountSettingsProblem, blockAgyBinding, claimFirstAccountNotice, claimAgyBlockNotice, getAgyAccessStatus, readAgyBindingAccess, recordAgyKeyStatus, type AgyAccessStatus } from "./agy-access";
import { AGY_NO_AUTO_UPDATE, isSupportedAgyVersion, unsupportedAgyVersionText } from "./agy-version";

export const AGY_START_BLOCKED = "agy: Produktivadapter fehlt. Es wurde kein Prozess gestartet.";
export const AGY_NOT_INSTALLED = "agy ist nicht installiert: Befehl nicht gefunden. Den Programmpfad bei Bedarf über TYBO_AGY_PATH festlegen.";
export { AGY_SUPPORTED_VERSION, AGY_SUPPORTED_VERSIONS, AGY_VERSIONS_TEXT, AGY_NO_AUTO_UPDATE, isSupportedAgyVersion, unsupportedAgyVersionText } from "./agy-version";
export const AGY_STOP_WAIT_MS = 3_000;
export const AGY_RESULT_WAIT_MS = 250;
export const AGY_VERSION_TIMEOUT_MS = 5_000;
export const AGY_SHORT_CALL_TIMEOUT_MS = 10_000;
const AGY_PRINT_TIMEOUT_MARGIN_MS = 1_000;
const VERSION_OUTPUT_BYTES = 4_096;
const VERSION_CACHE_MS = 60_000;
const SHUTDOWN = "tybo wird beendet, agy wird nicht mehr gestartet oder geprüft.";
export const AGY_MAX_LINE_BYTES = 1_048_576;

/**
 * Aufrufvertrag; createStream trennt den Zustand je Lauf.
 * prepare erhält keinen Prompt; der Rahmen übergibt ihn ausschließlich über stdin.
 */
export interface AgyLaunch {
  args: readonly string[]; env: Record<string, string>; accounting: EngineAccounting;
  /** Die Rahmung übernimmt ausschließlich runAgy, nie ein Chat-Aufrufer. */
  inputFormat?: "stream-json";
  /** Flüchtige Werkzeugwerte ergänzen die Maskierung, niemals eine Konfigurationsdatei. */
  secretValues?: readonly string[];
  /** Stand dieses vorbereiteten Laufs, ohne Skill-Inhalte oder Quellpfade. */
  skills?: readonly SkillItem[];
  /**
   * Eigene Laufdateien (M15-10): genau einmal, erst nach bestätigter leerer
   * Prozessgruppe, oder wenn kein Prozess startete. Bei fehlendem Endnachweis
   * bleiben sie liegen. Scheitert prepare vor seiner Rückgabe, räumt es selbst auf.
   * Ausgelagerte Daemons mit eigener Gruppe sind nicht nachgewiesen erfasst;
   * vor deren Freigabe muss der Adapter sie ausschließen oder eigens verfolgen.
   */
  cleanup?: () => void | Promise<void>;
}
export interface AgyRunAdapter {
  prepare(request: Omit<EngineRequest, "prompt">, env: Readonly<Env>): AgyLaunch | Promise<AgyLaunch>;
  createStream(expectedSessionId?: string): AgyStream;
}

/** Gemeinsame Grundlage für Start, Resume (M15-04), Messung (07) und Nebenpfade (17). */
export interface AgyStartContext {
  readonly auth: AgyAuth;
  readonly sessionBinding: string;
  readonly cwd: string;
  readonly settingsArgs: readonly string[];
  readonly env: Readonly<Record<string, string>>;
}
// Nur für die zweite MCP-Grenze. Rohwerte bleiben außerhalb des serialisierbaren Kontexts.
const startSources = new WeakMap<AgyStartContext, AgyEnv>();

/** Vor jeder asynchronen Arbeit erfassen. Die Quelle und process.env bleiben unverändert. */
export function captureAgyStartContext(
  request: Pick<EngineRequest, "cwd" | "abortKey" | "agyBinding">,
  source: AgyEnv,
  uid: number | undefined = process.getuid?.(),
): Readonly<AgyStartContext> {
  const snapshot = Object.freeze({ ...source });
  const auth = resolveAgyAuth(snapshot, uid);
  assertAgyAuth(auth);
  if (request.agyBinding && !sameAgyBinding(request.agyBinding, auth.mode ? { auth: auth.mode, bindingId: auth.bindingId } : undefined)) {
    throw new AgyAuthError("agy: Anmeldung seit der Motorwahl geändert. Bitte die Nachricht erneut senden; kein automatischer Kontowechsel.");
  }
  if (auth.mode === "account") {
    const problem = agyAccountSettingsProblem(snapshot.HOME ?? "", request.cwd);
    if (problem) throw new AgyAuthError(problem);
  }
  const context = Object.freeze({
    auth, sessionBinding: agySessionBinding(auth, request.cwd), cwd: request.cwd, settingsArgs: agyAuthSettingsArgs(auth),
    env: Object.freeze(filterSubprocessEnv({ env: snapshot, cwd: request.cwd, conversationKey: request.abortKey,
      engine: "agy", agyAuth: auth, deferAgyAuth: true }).env),
  });
  startSources.set(context, snapshot);
  return context;
}

/** Letzte Umgebung vor Prozessstart; spätere MCP-Ergänzungen dürfen diese Grenze nicht umgehen. */
export function agyEnv(context: AgyStartContext, mcp?: AgyMcpPlan): Record<string, string> {
  const base = { ...context.env };
  const env = mcp ? applyAgyMcpEnv(base, mcp, startSources.get(context) ?? base) : base;
  return withAgyAuth(env, context.auth);
}

/**
 * Gemeinsame Vorbereitung des Produktivadapters. Der Kontopfad startet seit der
 * Freigabe vom 1.12.2026 (Nachtrag 0032) mit der Anmeldung, die der Nutzer selbst
 * in agy eingerichtet hat; tybo liest keine Tokens und meldet sich nie an.
 */
export function prepareAgyStart(request: Omit<EngineRequest, "prompt">, source: AgyEnv): AgyLaunch {
  const context = captureAgyStartContext(request, source, runtime.uid);
  const keyProblem = context.auth.mode === "apiKey"
    ? agyKeyStatus(context.auth, agyAuthCacheKey(source, runtime.uid), join(runtime.projectRoot(), "data", "agy-key-status")).message : undefined;
  const problem = keyProblem ?? agyReleaseProblem(context.auth, runtime.release) ?? agyRightsProblem(getSettings().engine?.agy?.sandbox);
  if (problem) throw new AgyAuthError(problem);
  const model = requireAgyModel(request, (runtime.modelCatalog ?? agyModelCatalog)(source));
  // Voller Zugriff ist der einzige belegte MCP-Pfad.
  const plan = currentAgyMcpPlan({ cwd: context.cwd, baseEnv: { ...context.env }, sandbox: "full",
    parentEnv: startSources.get(context) });
  const env = agyEnv(context, plan);
  const skillInput = { root: runtime.projectRoot(), cwd: context.cwd, home: source.HOME ?? "",
    user: agySkillUser(source), version: knownAgyVersion(source), platform: runtime.platform };
  const skills = inspectAgySkills(skillInput);
  const mcp = prepareAgyMcp(plan, skills);
  return { args: [...context.settingsArgs, "--model", model.model, "--effort", model.effort, ...mcp.args], env, cleanup: mcp.cleanup, secretValues: plan.secretValues,
    accounting: agyAccounting(context.auth), skills: boundAgySkills(skills, skillInput) };
}

/** Belegter kopfloser Aufruf aus der Skill-Probe mit agy 1.5.18. */
export function createDefaultAgyAdapter(): AgyRunAdapter {
  return {
    prepare: (request, env) => {
      const launch = prepareAgyStart(request, env);
      return { ...launch, inputFormat: "stream-json", args: [...launch.args,
        "--input-format", "stream-json", "--output-format", "stream-json",
        "--dangerously-skip-permissions", "--mode", "accept-edits"] };
    },
    createStream: createAgyStream,
  };
}

function agyAccounting(auth: AgyAuth): EngineAccounting {
  return Object.freeze(auth.mode === "account" ? { auth: "account", billing: "subscription" } : { auth: "apiKey", billing: "usage" });
}

type Env = Record<string, string | undefined>;
/** Vollständig ersetzbar: kein Rückgriff einer Teil-Attrappe auf echte Prozesse oder die Betriebsumgebung. */
export interface AgyRuntime extends Pick<CodexRuntime, "spawn" | "signal" | "now" | "setTimeout" | "clearTimeout" | "setInterval" | "clearInterval"> {
  /** Tests können Bindungen mit einer synthetischen Betriebssystemkennung prüfen. */
  uid?: number;
  groupAlive: (pgid: number) => boolean;
  /** Null bestätigt die leere Gruppe; ein gesendetes SIGKILL reicht dafür nicht. */
  waitForExit: (proc: EngineProc, timeoutMs: number) => Promise<number>;
  env: () => Env;
  /** Status und Hinweismerker; Tests liefern einen eigenen Ordner. */
  projectRoot: () => string;
  readSecrets: (root: string) => readonly SecretValue[];
  platform: NodeJS.Platform;
  /** Fehlender Adapter sperrt auch eine ausdrücklich eingesetzte Laufzeit. */
  adapter?: AgyRunAdapter;
  /** Freigabe je Anmeldeart ausschließlich über die eingesetzte Laufzeit. */
  release?: AgyRelease;
  /** Synthetischer Kontokatalog nur für Vertragstests. */
  modelCatalog?: (env: AgyEnv) => AgyModelCatalog;
}
const defaultRuntime: AgyRuntime = {
  spawn,
  signal: (proc, signal) => signalTree(proc, signal),
  groupAlive: pgid => hostPlatform.groupAlive(pgid),
  waitForExit: (proc, timeoutMs) => waitForEngineExit([proc], timeoutMs),
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: handle => clearTimeout(handle as ReturnType<typeof setTimeout>),
  setInterval: (fn, ms) => setInterval(fn, ms),
  clearInterval: handle => clearInterval(handle as ReturnType<typeof setInterval>),
  env: () => process.env,
  projectRoot: () => process.env.GO_PROJECT_ROOT || process.cwd(),
  readSecrets: projectSecretsOrThrow,
  platform: process.platform,
  adapter: createDefaultAgyAdapter(),
};
let runtime = defaultRuntime;

export function agyPath(env: Env): string { return env.TYBO_AGY_PATH || "agy"; }

/** Reiner lokaler Status. Die ersetzte Laufzeit liest nie das echte HOME oder data/. */
export function agyAccessForStatus(): Readonly<AgyAccessStatus> {
  const root = runtime.projectRoot();
  const access = getAgyAccessStatus(runtime.env(), root, { uid: runtime.uid, noticeDirectory: join(root, "data", "agy-account-notices"),
    accessDirectory: join(root, "data", "agy-access") });
  let problem = access.message ?? (!runtime.adapter ? AGY_START_BLOCKED : agyRightsProblem(getSettings().engine?.agy?.sandbox));
  if (!problem && access.ready && access.auth.mode === "apiKey") {
    try {
      const limits = { ...agyBudgetSettings(), globalUsd: dailyLimitUsd(runtime.env()) };
      const remaining = inspectAgyBudget(limits, spendFilePath(), runtime.now());
      if (Math.min(remaining.globalUsd, remaining.agyUsd) < limits.runUsd) problem = AGY_ERROR_TEXT.budget_exhausted;
    } catch { problem = AGY_ERROR_TEXT.budget_unavailable; }
  }
  return problem ? Object.freeze({ ...access, ready: false, message: problem }) : access;
}

/**
 * Einzige Bereitschaftsgrenze; auch eine Startfreigabe übergeht die Bindung nicht.
 * Ob agy angemeldet ist, zeigt erst der Lauf (Rückfall) oder tybo pruefen.
 */
export function agyReadiness(candidate = false, access = agyAccessForStatus(), release: AgyRelease = runtime.release ?? AGY_RELEASE): { ready: boolean; message?: string } {
  if (access.access.state !== "available") return { ready: false, message: access.access.message };
  if (access.auth.mode === "account" && access.account?.identity === "mismatch") return { ready: false, message: AGY_IDENTITY_MISMATCH };
  if (!access.ready && access.message) return { ready: false, message: access.message };
  const problem = agyReleaseProblem(access.auth, release);
  if (problem) return { ready: false, message: problem };
  return { ready: candidate && access.ready && !access.auth.problem, ...(access.message ? { message: access.message } : {}) };
}

/** Meldeanspruch für die Bindung des Laufs, niemals aus der inzwischen geänderten Anmeldung. */
export function claimAgyRunBlockNotice(result: EngineResult): Promise<boolean> {
  if (result.engine !== "agy" || result.accounting?.auth !== "account" || !validAgyBinding(result.accessBinding)) return Promise.resolve(false);
  return claimAgyBlockNotice({ mode: "account", bindingId: result.accessBinding }, join(runtime.projectRoot(), "data", "agy-access"));
}

/**
 * Erststart-Hinweis im Kontomodus: genau einmal je lokaler Kontobindung und
 * Hinweisfassung, auch über Neustarts und parallele Turns (Claim per Hardlink).
 * Nur nach einer Antwort von agy; ein Fehler beim Merker unterdrückt den
 * Hinweis, nie die Antwort.
 */
export async function claimAgyFirstStartNotice(result: EngineResult): Promise<string | undefined> {
  if (result.engine !== "agy" || result.isError || !result.text || result.accounting?.auth !== "account" || !validAgyBinding(result.accessBinding)) return undefined;
  try {
    return await claimFirstAccountNotice(result.accessBinding, AGY_ACCOUNT_NOTICE.version, join(runtime.projectRoot(), "data", "agy-account-notices"))
      ? AGY_ACCOUNT_NOTICE.text : undefined;
  } catch {
    console.warn("[agy] Merker für den Erststart-Hinweis nicht lesbar; Hinweis entfällt.");
    return undefined;
  }
}

export function claimCurrentAgyBlockNotice(): Promise<boolean> {
  return claimAgyBlockNotice(agyAccessForStatus().auth, join(runtime.projectRoot(), "data", "agy-access"));
}

/** Nur für Tests; alle Abhängigkeiten müssen ausdrücklich geliefert werden. */
export function setAgyRuntimeForTests(value: AgyRuntime | null): void {
  runtime = value ?? defaultRuntime;
  forgetAgyVersion();
}

const terminating = new WeakMap<object, { until: number; timer?: unknown; release: () => void }>();
/** SIGINT, spätestens nach drei Sekunden SIGKILL, auch für übrig gebliebene Kinder. */
export function terminateAgyProcess(proc: EngineProc, rt: AgyRuntime = runtime): void {
  if (terminating.has(proc)) return;
  const done = trackEngineTermination(proc);
  let released = false;
  const stop = { until: rt.now() + ENGINE_EXIT_WAIT_MS, timer: undefined as unknown,
    release: () => { if (!released) { released = true; done(); } } };
  terminating.set(proc, stop);
  rt.signal(proc, "SIGINT");
  const timer = stop.timer = rt.setTimeout(() => {
    try { rt.signal(proc, "SIGKILL"); } finally { stop.release(); }
  }, AGY_STOP_WAIT_MS);
  (timer as { unref?: () => void } | undefined)?.unref?.();
}

/** Erst die leere Gruppe bestätigt das Ende, auch wenn caffeinate schon beendet ist. */
async function finishAgyProcess(proc: EngineProc, rt: AgyRuntime): Promise<boolean> {
  try {
    if (rt.groupAlive(proc.pid)) terminateAgyProcess(proc, rt);
    const until = terminating.get(proc)?.until ?? rt.now() + ENGINE_EXIT_WAIT_MS;
    const ended = await rt.waitForExit(proc, Math.max(0, until - rt.now())) === 0;
    if (ended) {
      const stop = terminating.get(proc);
      if (stop) { rt.clearTimeout(stop.timer); stop.release(); }
    }
    return ended;
  } catch {
    // Ohne nachweisbares Ende bleibt ein Cleanup gesperrt und ein Ersatzlauf verboten.
    terminateAgyProcess(proc, rt);
    return false;
  }
}

export interface AgyShortCall {
  cmd: string[];
  env: Record<string, string>;
  cwd?: string;
  abortKey?: string;
  timeoutMs: number;
  maxOutputBytes?: number;
  signal?: AbortSignal;
  /** Ausgabe nur prüfen, niemals als Modellantwort weiterreichen. Ein Wurf stoppt die ganze Gruppe. */
  inspectOutput?: (text: string, channel: "stdout" | "stderr") => void;
}

/**
 * Gemeinsamer Kurzlauf für Version und spätere Kontingentmessungen (M15-07).
 * Genau ein Start, höchstens zehn Sekunden Arbeit, kein Login oder Wiederanlauf.
 * Der Aufrufer liefert den bereits geprüften Startkontext und wertet die Ausgabe aus.
 */
export async function runAgyShortCall(options: AgyShortCall, rt: AgyRuntime = runtime): Promise<RunEnd & {
  aborted: boolean; timedOut: boolean; processEnded: boolean;
}> {
  checkAborted();
  options.signal?.throwIfAborted();
  if (engineShutdownStarted()) throw new Error(SHUTDOWN);
  // Auch spätere automatische Messquellen müssen dieses Tor passieren.
  // --version ist kein Modell- oder Kontingentlauf und braucht keine Anmeldung.
  if (!(options.cmd.length === 2 && options.cmd[1] === "--version")) {
    const access = readAgyBindingAccess(resolveAgyAuth(rt.env()), join(rt.projectRoot(), "data", "agy-access"));
    if (access.state !== "available") throw new AgyAuthError(access.message);
  }
  if (!Number.isFinite(options.timeoutMs) || options.timeoutMs <= 0 || options.timeoutMs > AGY_SHORT_CALL_TIMEOUT_MS) {
    throw new Error("agy: ungültiges Kurzlauf-Zeitlimit.");
  }
  const proc = rt.spawn({ cmd: options.cmd, env: options.env, cwd: options.cwd,
    detached: startsOwnGroup(rt.platform), stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  trackEngineProcess(proc, p => terminateAgyProcess(p, rt));
  let output = "";
  let diagnostic = "";
  let bytes = 0;
  const decoder = new TextDecoder();
  const errDecoder = new TextDecoder();
  const maxBytes = options.maxOutputBytes ?? 65_536;
  const control = superviseRun(proc, {
    clock: rt, graceMs: AGY_STOP_WAIT_MS, terminate: () => terminateAgyProcess(proc, rt), maxStderrBytes: maxBytes,
    onChunk: chunk => {
      bytes += chunk.byteLength;
      if (bytes > maxBytes) throw new Error("agy: Kurzlauf-Ausgabe zu groß.");
      output += decoder.decode(chunk, { stream: true });
      options.inspectOutput?.(output, "stdout");
    },
    onEnd: () => { output += decoder.decode(); options.inspectOutput?.(output, "stdout"); },
    ...(options.inspectOutput ? { onStderrChunk: (chunk: Uint8Array) => {
      bytes += chunk.byteLength;
      if (bytes > maxBytes) throw new Error("agy: Kurzlauf-Ausgabe zu groß.");
      diagnostic += errDecoder.decode(chunk, { stream: true });
      options.inspectOutput!(diagnostic, "stderr");
    } } : {}),
  });
  const abort = () => { if (!control.stop("abort")) terminateAgyProcess(proc, rt); };
  options.signal?.addEventListener("abort", abort, { once: true });
  if (options.signal?.aborted) abort();
  let entry;
  try { entry = registerEngineCall(options.abortKey, proc, () => {
    if (!control.stop("abort")) terminateAgyProcess(proc, rt);
  }); } catch {
    control.stop("abort");
  }
  const timer = rt.setTimeout(() => control.stop("total"), options.timeoutMs);
  const end = await control.done;
  rt.clearTimeout(timer);
  try {
    const processEnded = await finishAgyProcess(proc, rt);
    return { ...end, stdout: output, processEnded,
      aborted: control.cause === "abort" || !!options.signal?.aborted || !!entry?.aborted || !!currentExecution()?.controller.signal.aborted || engineShutdownStarted(),
      timedOut: control.cause === "total" };
  } finally { options.signal?.removeEventListener("abort", abort); unregisterEngineCall(options.abortKey, entry); }
}

export type AgyVersionCheck =
  | { ok: true; version: string }
  | { ok: false; message: string; errorKind: EngineErrorKind; version?: string };
let versionCache: { key: string; at: number; result: Promise<AgyVersionCheck>; observed?: AgyVersionCheck } | undefined;
export function forgetAgyVersion(): void { versionCache = undefined; }
const versionKey = (env: AgyEnv) => JSON.stringify([agyPath(env), env.PATH ?? "", env.HOME ?? "", runtime.platform, agyAuthCacheKey(env, runtime.uid)]);

/** Nur der bereits ermittelte Versionsstand, niemals ein Programmstart durch Bestandsabfragen. */
export function knownAgyVersion(env: AgyEnv = runtime.env()): string | undefined {
  return versionCache?.key === versionKey(env) && runtime.now() - versionCache.at < VERSION_CACHE_MS
    ? versionCache.observed?.version : undefined;
}

/** Nur eine vollständige Versionszeile; keine Ausgabe oder Pfade in Fehlermeldungen übernehmen. */
export function parseAgyVersion(output: string): string | undefined {
  return /^(?:agy\s+)?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)$/.exec(output.trim())?.[1];
}

/** Reine Versionsprobe mit PATH/HOME, ohne Schlüssel oder MCP-Umgebung. */
export async function checkAgyVersion(source: AgyEnv = runtime.env()): Promise<AgyVersionCheck> {
  if (engineShutdownStarted()) return { ok: false, message: SHUTDOWN, errorKind: "other" };
  const rt = runtime;
  if (rt.platform !== "darwin") return {
    ok: false, errorKind: "not_installed", message: `agy wird derzeit nur unter macOS (darwin) unterstützt; gefunden: ${rt.platform}.`,
  };
  const env = { ...source };
  const path = agyPath(env);
  const key = versionKey(env);
  const now = rt.now();
  if (versionCache?.key === key && now - versionCache.at < VERSION_CACHE_MS) return versionCache.result;
  const result = probeVersion(rt, path, { PATH: env.PATH || "", HOME: env.HOME || "", ...AGY_NO_AUTO_UPDATE });
  const cache = versionCache = { key, at: now, result, observed: undefined as AgyVersionCheck | undefined };
  const observed = await result;
  if (versionCache === cache) cache.observed = observed;
  return observed;
}

async function probeVersion(rt: AgyRuntime, path: string, env: Record<string, string>): Promise<AgyVersionCheck> {
  let end;
  try {
    end = await runAgyShortCall({ cmd: [path, "--version"], env,
      timeoutMs: AGY_VERSION_TIMEOUT_MS, maxOutputBytes: VERSION_OUTPUT_BYTES }, rt);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code;
    return code === "ENOENT" || code === "ENOTDIR"
      ? { ok: false, errorKind: "not_installed", message: AGY_NOT_INSTALLED }
      : { ok: false, errorKind: "other", message: "agy --version ließ sich nicht starten." };
  }
  if (engineShutdownStarted()) return { ok: false, errorKind: "other", message: SHUTDOWN };
  if (end.aborted || !end.processEnded) return { ok: false, errorKind: "other", message: "agy --version wurde abgebrochen." };
  if (end.timedOut) return { ok: false, errorKind: "other", message: "agy --version antwortet nicht (Zeitlimit nach 5 Sekunden)." };
  if (end.readError || end.cutOff) return { ok: false, errorKind: "other", message: "agy --version lieferte keine lesbare, begrenzte Ausgabe." };
  if (end.exitCode === 127) return { ok: false, errorKind: "not_installed", message: AGY_NOT_INSTALLED };
  if (end.exitCode !== 0) return { ok: false, errorKind: "other", message: `agy --version endete mit Exit-Code ${end.exitCode}.` };
  const version = parseAgyVersion(end.stdout);
  if (!version) return { ok: false, errorKind: "not_installed", message: "agy: nicht unterstützte Version (Versionsausgabe nicht erkennbar)." };
  if (!isSupportedAgyVersion(version)) return {
    ok: false, errorKind: "not_installed", version, message: unsupportedAgyVersionText(version),
  };
  return { ok: true, version };
}

export function createAgyEngine(): Engine {
  return {
    id: "agy",
    describe: () => "agy",
    run: async request => {
      let modelStarted = false;
      const result = await runAgy(request, () => { modelStarted = true; });
      return { ...result, modelStarted };
    },
  };
}

async function runAgy(req: EngineRequest, onSpawn: () => void): Promise<EngineResult> {
  const rt = runtime;
  const adapter = rt.adapter;
  // Diese Sperre gilt vor jeder Umgebungsauflösung und vor jedem Spawn, auch --version.
  if (!adapter) return { engine: "agy", text: AGY_START_BLOCKED, isError: true, errorKind: "auth" };
  if (engineShutdownStarted()) return { engine: "agy", text: SHUTDOWN, isError: true, errorKind: "other" };
  const abortedResult = { engine: "agy" as const, text: "", isError: true, aborted: true, tools: { uses: [], unknown: true },
    lastText: "", steps: [], stoppedAfterMs: 0, idleForMs: 0 };
  if (currentExecution()?.controller.signal.aborted) return abortedResult;
  const startedAt = rt.now();
  const { prompt, ...options } = req;
  if (!prompt.trim()) return { engine: "agy", text: "Leerer Auftrag für agy.", isError: true, errorKind: "other" };
  if (!Number.isFinite(req.timeoutMs) || req.timeoutMs <= 0 || req.timeoutMs > 2_147_482_000) {
    return { engine: "agy", text: "agy: ungültiges Gesamtzeitlimit.", isError: true, errorKind: "other" };
  }
  let launch: AgyLaunch | undefined;
  let budgetStream: AgyStream | undefined;
  let budget: Readonly<AgyBudgetLimits & { file: string; model: string }> | undefined;
  let hold: string | undefined;
  let spawned = false;
  let budgetClosed = false;
  let actualUsd: number | undefined;
  let keyCache: string | undefined;
  let cleanupAllowed = true;
  let cleaned = false;
  let entry: EngineCallEntry | undefined;
  const cleanup = async () => {
    cleaned = true;
    try { await launch?.cleanup?.(); }
    catch { console.warn("[agy] Temporäre Laufdateien konnten nicht bereinigt werden."); }
  };
  try {
    let path: string;
    let stream: AgyStream;
    let context: Readonly<AgyStartContext>;
    try {
      const env = { ...rt.env() };
      context = captureAgyStartContext(req, env, rt.uid);
      if (context.auth.mode === "apiKey") {
        keyCache = agyAuthCacheKey(env, rt.uid);
        const keyProblem = agyKeyStatus(context.auth, keyCache, join(rt.projectRoot(), "data", "agy-key-status")).message;
        if (keyProblem) throw new AgyAuthError(keyProblem);
      }
      const access = readAgyBindingAccess(context.auth, join(rt.projectRoot(), "data", "agy-access"));
      if (access.state !== "available") return { engine: "agy", accounting: agyAccounting(context.auth), accessBinding: context.auth.bindingId,
        text: access.message, isError: true, errorKind: "auth", errorDetail: access.state === "blocked" ? "account_blocked" : "access_unreadable" };
      const problem = agyReleaseProblem(context.auth, rt.release) ?? agyRightsProblem(getSettings().engine?.agy?.sandbox);
      if (problem) throw new AgyAuthError(problem);
      const catalog = (rt.modelCatalog ?? agyModelCatalog)(env);
      // Nur Modellläufe im Schlüsselmodus lesen Dollarwerte. Alles vor dem ersten await einfrieren.
      if (context.auth.mode === "apiKey") {
        const selection = requireAgyModel(options, catalog);
        try {
          budget = Object.freeze({ ...agyBudgetSettings(), globalUsd: dailyLimitUsd(env), file: resolve(spendFilePath()), model: selection.model });
        } catch {
          return { engine: "agy", accounting: agyAccounting(context.auth), accessBinding: context.auth.bindingId,
            text: "agy: Schlüsselbudget nicht prüfbar. Gültige Budgetwerte sind erforderlich.",
            isError: true, errorKind: "other", errorDetail: "budget_unavailable", tools: { uses: [] } };
        }
      }
      path = agyPath(env);
      // Auch Direkt- und Nebenaufrufe prüfen selbst, beide Anmeldearten.
      const version = await checkAgyVersion(env);
      checkAborted();
      if (!version.ok) return { engine: "agy", text: version.message, isError: true, errorKind: version.errorKind };
      const prepared = adapter.prepare({ ...options, effort: options.effort ?? "medium" }, env);
      launch = prepared instanceof Promise ? await prepared : prepared;
      requireAgyModel(options, catalog);
      checkAborted();
      if (req.resumeSessionId !== undefined && (!validAgySessionId(req.resumeSessionId)
        || !validAgyBinding(req.resumeSessionBinding) || req.resumeSessionBinding !== context.sessionBinding)) {
        return { engine: "agy", accounting: agyAccounting(context.auth), sessionBinding: context.sessionBinding,
          text: "agy: Die Session gehört nicht mehr zum aktuellen Zugang oder Arbeitsordner.",
          isError: true, errorKind: "context", sessionLost: true, tools: { uses: [] } };
      }
      budgetStream = stream = adapter.createStream(req.resumeSessionId);
    } catch (error) {
      if (isAbortError(error) || currentExecution()?.controller.signal.aborted) return abortedResult;
      if (error instanceof AgyModelError) return { engine: "agy", text: error.message, isError: true, errorKind: "other", tools: { uses: [] } };
      if (error instanceof AgyAuthError) return { engine: "agy", text: error.message, isError: true, errorKind: "auth" };
      return { engine: "agy", text: "agy: Aufrufvertrag konnte nicht vorbereitet werden.", isError: true, errorKind: "other" };
    }
    const base = { engine: "agy" as const, accounting: agyAccounting(context.auth), accessBinding: context.auth.bindingId, sessionBinding: context.sessionBinding };
    let secrets: readonly SecretValue[] | undefined;
    try { secrets = [...rt.readSecrets(rt.projectRoot()), ...(launch.secretValues ?? [])]; } catch { /* Ohne Quelle keine fremden Namen anzeigen. */ }
    // Vor der Beschriftung maskieren: toolLabel ersetzt sonst Bindestriche im Servernamen.
    const displayTool = (name: string) => secrets ? toolLabel(maskSecrets(name, secrets))
      : Object.hasOwn(TOOL_LABELS, name) ? toolLabel(name) : "Werkzeug: unbekannt";
    let proc;
    try {
      const conversationArgs = req.resumeSessionId ? ["--conversation", req.resumeSessionId] : [];
      checkAborted();
      if (engineShutdownStarted()) return { ...base, ...abortedResult };
      const remainingMs = req.timeoutMs - (rt.now() - startedAt);
      if (remainingMs <= 0) return { ...base, text: "", isError: true, timedOut: true, timeoutKind: "total",
        lastText: "", steps: [], stoppedAfterMs: rt.now() - startedAt, idleForMs: rt.now() - startedAt, tools: { uses: [], unknown: true } };
      // Eine parallele Antwort kann die Bindung während prepare gesperrt haben.
      const access = readAgyBindingAccess(context.auth, join(rt.projectRoot(), "data", "agy-access"));
      if (access.state !== "available") return { ...base, text: access.message, isError: true, errorKind: "auth",
        errorDetail: access.state === "blocked" ? "account_blocked" : "access_unreadable" };
      if (keyCache) {
        const keyProblem = agyKeyStatus(context.auth, keyCache, join(rt.projectRoot(), "data", "agy-key-status")).message;
        if (keyProblem) return { ...base, text: keyProblem, isError: true, errorKind: "auth" };
      }
      // Zentral statt im austauschbaren Adapter: kein direkter Aufrufer kann die Zulassung umgehen.
      if (budget) {
        try { hold = holdAgyDailyBudget(budget, budget.file); }
        catch (error) {
          return { ...base, text: error instanceof BudgetExhaustedError
            ? "agy: Tagesbudget reicht nicht für einen weiteren Lauf. Es wurde kein Prozess gestartet."
            : "agy: Budgetablage nicht verfügbar. Es wurde kein Prozess gestartet.",
          isError: true, errorKind: "other", errorDetail: error instanceof BudgetExhaustedError ? "budget_exhausted" : "budget_unavailable",
          tools: { uses: [] } };
        }
      }
      // Eine Datenbanksperre kann die verbleibende Zeit verbraucht haben.
      checkAborted();
      if (rt.now() - startedAt >= req.timeoutMs) return { ...base, text: "", isError: true, timedOut: true, timeoutKind: "total", tools: { uses: [] } };
      // Beleg P12 nutzt Sekunden (z. B. 1s). Aufrunden plus eine Sekunde lässt tybos Timer normalerweise gewinnen.
      const printTimeout = `${Math.ceil((remainingMs + AGY_PRINT_TIMEOUT_MARGIN_MS) / 1_000)}s`;
      proc = rt.spawn({ cmd: keepAwakeCommand([path, ...launch.args, "--print-timeout", printTimeout, ...conversationArgs], rt.platform), cwd: req.cwd,
        env: { ...launch.env }, detached: startsOwnGroup(rt.platform), stdin: "pipe", stdout: "pipe", stderr: "pipe" });
      spawned = true;
      onSpawn();
      cleanupAllowed = false;
    } catch (error) {
      if (isAbortError(error) || currentExecution()?.controller.signal.aborted) return { ...base, ...abortedResult };
      const absent = ["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException | null)?.code ?? "");
      return { ...base, text: absent ? AGY_NOT_INSTALLED : "agy ließ sich nicht starten.", isError: true, errorKind: absent ? "not_installed" : "other" };
    }
    let control: RunControl | undefined;
    let processEnded = false;
    trackEngineProcess(proc, p => terminateAgyProcess(p, rt));
    let lastText: string | undefined;
    let firstText = false;
    let lastToolAt = -Infinity;
    let lastActivityAt = startedAt;
    let stoppedAfterMs: number | undefined;
    let idleForMs: number | undefined;
    let finishedAt: number | undefined;
    const noteStop = () => {
      if (stoppedAfterMs !== undefined) return;
      stoppedAfterMs = rt.now() - startedAt;
      idleForMs = rt.now() - lastActivityAt;
    };
    const stopReport = () => ({
      lastText: lastText ?? "", stoppedAfterMs: stoppedAfterMs ?? (finishedAt ?? rt.now()) - startedAt,
      idleForMs: idleForMs ?? (finishedAt ?? rt.now()) - lastActivityAt,
      steps: stream.tools.uses.slice(-MAX_RUN_STEPS).map(tool => ({ name: displayTool(tool.name),
        ...(tool.command || tool.path ? { input: tool.command ?? tool.path } : {}) })),
    });
    let inputFailed = false;
    let inputCompleted = false;
    let total: unknown;
    let idle: unknown;
    let completionTimer: unknown;
    let forcedCompletionExit = false;
    let budgetStopped = false;
    const clearWorkTimers = () => {
      if (total !== undefined) rt.clearTimeout(total);
      if (idle !== undefined) rt.clearInterval(idle);
    };
    const reader = createLineReader(line => {
      const previousSteps = stream.completedUsageSteps;
      const event = stream.readLine(line);
      if (!event) return;
      if (event.type === "init") return;
      if (event.type === "step_update" && event.tool) {
        if (req.streaming && control?.phase === "running" && rt.now() - lastToolAt >= 2_000) {
          lastToolAt = rt.now();
          req.onToolStart?.(displayTool(event.tool.name));
        }
      }
      if (event.type === "step_update" && event.text) lastText = (lastText ?? "") + event.text;
      if (budget && stream.completedUsageSteps !== previousSteps
        && (estimateAgyKnownCost(budget.model, base.accounting, stream.usage) ?? 0) >= budget.runUsd
        && control?.stop("abort")) {
        budgetStopped = true;
        noteStop();
        clearWorkTimers();
      }
      if (event.text && !(event.type === "result" && event.isError)) {
        if (!firstText && req.streaming && control?.phase === "running") {
          firstText = true;
          req.onFirstText?.(firstTextSnippet(event.text), event.text);
        }
      }
      if (event.type === "result" && control?.phase === "running") {
        if (stream.stopReason) noteStop();
        // Die Arbeit ist abgeschlossen. Ein hängender Nachlauf ist kein Modell-Leerlauf.
        clearWorkTimers();
        completionTimer = rt.setTimeout(() => {
          forcedCompletionExit = !run.exited;
          run.stop("complete");
        }, AGY_RESULT_WAIT_MS);
      }
    }, AGY_MAX_LINE_BYTES);
    const run = control = superviseRun(proc, {
      clock: rt, graceMs: AGY_STOP_WAIT_MS, terminate: () => terminateAgyProcess(proc, rt),
      onChunk: chunk => { if (chunk.byteLength) lastActivityAt = rt.now(); reader.push(chunk); },
      onEnd: () => reader.end(), stderrTailBytes: 16_384,
    });
    try {
      entry = registerEngineCall(req.abortKey, proc, () => {
        noteStop();
        if (!run.stop("abort") && !processEnded) terminateAgyProcess(proc, rt);
      });
    } catch {
      // Auch ein Abbruch zwischen Spawn und Register muss die Pipes und Gruppe abwarten.
      run.stop("abort");
      noteStop();
      await run.done;
      cleanupAllowed = await finishAgyProcess(proc, rt);
      return { ...base, ...abortedResult, ...stopReport() };
    }
    const stopFor = (cause: "total" | "idle") => {
      if (!run.stop(cause)) return;
      noteStop();
    };
    total = rt.setTimeout(() => stopFor("total"), Math.max(0, req.timeoutMs - (rt.now() - startedAt)));
    const idleMs = req.streaming ? req.idleTimeoutMs : undefined;
    idle = idleMs && idleMs > 0 ? rt.setInterval(() => {
      if (rt.now() - lastActivityAt >= idleMs) stopFor("idle");
    }, Math.min(1_000, idleMs)) : undefined;
    // Keine Shell und kein Prompt in argv, auch mit caffeinate vor dem Programm.
    void (async () => {
      await proc.stdin.write(launch.inputFormat === "stream-json"
        ? JSON.stringify({ event: "user", message: { content: prompt } }) + "\n" : prompt);
      await proc.stdin.end();
      inputCompleted = true;
    })().catch(() => {
      if (run.cause && run.cause !== "input" && run.cause !== "complete") return;
      inputFailed = true;
      if (!run.stop("input") && !processEnded) terminateAgyProcess(proc, rt);
    });
    const end = await run.done;
    finishedAt = rt.now();
    // Ein früher Exit darf eine noch offene oder gescheiterte Eingabe nicht als Erfolg verdecken.
    if ((!run.cause || run.cause === "complete") && !inputCompleted) {
      inputFailed = true;
      terminateAgyProcess(proc, rt);
    }
    clearWorkTimers();
    if (completionTimer !== undefined) rt.clearTimeout(completionTimer);
    processEnded = await finishAgyProcess(proc, rt);
    cleanupAllowed = processEnded;
    if (cleanupAllowed) await cleanup();
    const { sessionId, result, usage } = stream;
    const failure = parseAgyError(end.stderr, launch.env.GEMINI_API_KEY, req.resumeSessionId);
    const stopped = stream.stopReason ?? failure?.stopReason;
    const sessionLost = stream.sessionLost || failure?.sessionLost === true;
    const aborted = run.cause === "abort" || entry.aborted || !!currentExecution()?.controller.signal.aborted;
    // Nur die eindeutige Ablehnung vor jedem Stream-Ereignis belegt einen
    // werkzeuglosen Fehlversuch. Sonst bleibt die Werkzeugliste unvollständig.
    const noTools = failure?.sessionLost && (stream.isEmpty || stream.noTurnStarted) && !aborted && !run.cause && !inputFailed
      && !end.cutOff && !("readError" in end) && end.exitCode !== 0;
    const common = { ...base, ...(sessionId && !sessionLost ? { sessionId } : {}), ...(usage ? { usage } : {}),
      tools: noTools ? { uses: [], cwd: req.cwd } : { ...stream.tools, cwd: req.cwd,
        ...(aborted || run.cause || stopped || end.cutOff || "readError" in end || end.exitCode !== 0 || failure ? { unknown: true } : {}) } };
    if (budgetStopped) return { ...common, ...stopReport(), text: "", isError: true, aborted: true, budgetStopped: true };
    if (aborted) return { ...common, ...stopReport(), text: "", isError: true, aborted: true };
    if (run.cause === "total" || run.cause === "idle") return {
      ...common, ...stopReport(), text: "", isError: true, timedOut: true, timeoutKind: run.cause,
    };
    // Erzwungenes Prozessende ist kein Erfolg und darf bereits ausgeführte
    // Werkzeuge nicht durch einen Ersatzlauf wiederholen.
    if (run.cause === "complete" && forcedCompletionExit && end.exitCode !== 0) return { ...common, ...stopReport(), text: "", isError: true, aborted: true };
    // Ohne Endnachweis weder Erfolg noch einen Ersatzlauf freigeben.
    if (!processEnded) return { ...common, ...stopReport(), tools: { ...common.tools, unknown: true }, text: "agy: Prozessende nicht bestätigt.", isError: true, aborted: true };
    // Ein belegter Stop bleibt auch bei nachfolgenden Pipe-/Sessionfehlern ein Stop, nie ein Ersatzlauf.
    if (stopped === "interrupted") return { ...common, ...stopReport(), text: "", isError: true, aborted: true };
    if (stopped === "print_timeout") return {
      ...common, ...stopReport(), text: "", isError: true, timedOut: true, timeoutKind: "total",
    };
    if (sessionLost) return { ...common, text: "agy: Die angeforderte Session wurde nicht fortgesetzt.", isError: true, errorKind: "context", sessionLost: true };
    if (inputFailed) return { ...common, text: "agy hat den Auftrag über stdin nicht angenommen.", isError: true, errorKind: "other" };
    if ("readError" in end || (end.cutOff && run.cause !== "complete")) return { ...common,
      text: end.readError instanceof LineTooLongError ? end.readError.message : "agy: Ausgabe konnte nicht vollständig gelesen werden.",
      isError: true, errorKind: "other" };
    if (failure) {
      if (keyCache && failure.errorKind === "auth" && (failure.errorDetail === "key_invalid" || failure.errorDetail === "login_expired")) {
        if (!recordAgyKeyStatus(keyCache, "rejected", join(rt.projectRoot(), "data", "agy-key-status"))) {
          console.warn("[agy] Letzte Schlüsselablehnung konnte nicht sicher gespeichert werden.");
        }
      }
      if (failure.errorDetail === "account_blocked" && context.auth.mode !== "account") {
        return { ...common, text: AGY_ERROR_TEXT.permission_denied, isError: true, errorKind: "auth", errorDetail: "permission_denied" };
      }
      if (failure.errorDetail === "account_blocked" && context.auth.mode === "account") {
        const access = blockAgyBinding(context.auth, join(rt.projectRoot(), "data", "agy-access"));
        if (access.state === "unreadable") return { ...common, text: access.message, isError: true, errorKind: "auth", errorDetail: "access_unreadable" };
      }
      return { ...common, text: failure.text, isError: true, errorKind: failure.errorKind, errorDetail: failure.errorDetail };
    }
    if (end.exitCode === 127) return { ...common, text: AGY_NOT_INSTALLED, isError: true, errorKind: "not_installed" };
    if (end.exitCode !== 0 || !result || result.isError || !result.text.trim()) return {
      ...common, text: "agy: kein vollständiges, erfolgreiches Ergebnis erhalten.", isError: true, errorKind: "other",
    };
    if (stream.usageExceedsResult) console.warn("[agy] Neue Modellschritte übersteigen den kumulierten Verbrauch; die Schrittsumme bleibt maßgeblich.");
    const costUsd = estimateAgyCost(budget?.model ?? req.model, base.accounting, usage, stream.usageComplete);
    actualUsd = costUsd;
    if (keyCache && !recordAgyKeyStatus(keyCache, "used", join(rt.projectRoot(), "data", "agy-key-status"))) {
      console.warn("[agy] Letzter Schlüssellauf konnte nicht sicher gespeichert werden.");
    }
    return { ...common, ...(costUsd !== undefined ? { costUsd } : {}), text: result.text, isError: false };
  } finally {
    // Auch Exceptions, /stop und ein fehlender Endnachweis schließen genau einmal.
    // Scheitert das Schreiben oder stürzt tybo ab, bleibt die dauerhafte Reserve bestehen.
    if (hold && budget && !budgetClosed) {
      budgetClosed = true;
      try {
        if (!spawned) closeDailyHold(hold, 0, budget.file);
        else if (actualUsd !== undefined && actualUsd > 0) closeDailyHold(hold, actualUsd, budget.file);
        else closeAtLeast(hold, estimateAgyKnownCost(budget.model, { auth: "apiKey", billing: "usage" }, budgetStream?.usage), budget.file);
      } catch { console.warn("[agy] Kostenabschluss nicht gespeichert; Reservierung bleibt bestehen."); }
    }
    if (cleanupAllowed && !cleaned) await cleanup();
    unregisterEngineCall(req.abortKey, entry);
  }
}
