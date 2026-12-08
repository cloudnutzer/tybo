/**
 * Installation, Zugang und Anmeldung getrennt: Eine ungültige Anmeldeart startet
 * keine Versionsprobe. Im Kontomodus fragt `agy models` (kein Modell-Turn) die
 * Anmeldung ab; tybo meldet sich nie selbst an.
 */
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getAgyAccessStatus } from "../lib/engines/agy-access";
import { AGY_NO_AUTO_UPDATE, AGY_NOT_INSTALLED, agyReadiness, isSupportedAgyVersion, parseAgyVersion, unsupportedAgyVersionText } from "../lib/engines/agy";
import { AGY_LOGIN_TIMEOUT_MS, agyLoginCommand, parseAgyLogin, type AgyLogin } from "../lib/engines/agy-login";
import type { CommandRunner } from "./context";
import type { EngineProbeResult, EngineRunContext, ProbeResult } from "./providers";

export interface AgyInstallation extends ProbeResult {
  version?: string;
  unknown?: true;
}

async function installation(run: CommandRunner, context: EngineRunContext, allowVersion: boolean): Promise<AgyInstallation> {
  const env = context.env ?? {};
  const bin = context.path || "agy";
  if (!allowVersion) {
    const found = Bun.which(bin, { cwd: context.cwd, PATH: env.PATH ?? "" });
    return found ? { ok: false, unknown: true, message: "agy im Suchpfad gefunden. Version nicht geprüft, weil die Anmeldeart ungültig ist." }
      : { ok: false, message: AGY_NOT_INSTALLED };
  }
  const platform = context.platform ?? process.platform;
  if (platform !== "darwin") return { ok: false, message: `agy wird derzeit nur unter macOS (darwin) unterstützt; gefunden: ${platform}.` };
  let version;
  try {
    version = await run([bin, "--version"], { cwd: context.cwd, signal: context.signal, timeoutMs: 5_000,
      env: { HOME: env.HOME ?? "", PATH: env.PATH ?? "", ...AGY_NO_AUTO_UPDATE } });
  } catch { return { ok: false, message: "agy --version ließ sich nicht starten." }; }
  if (version.spawnError === "ENOENT" || version.spawnError === "ENOTDIR" || version.code === 127) return { ok: false, message: AGY_NOT_INSTALLED };
  if (version.aborted) return { ok: false, message: "agy --version wurde abgebrochen." };
  if (version.timedOut) return { ok: false, message: "agy --version antwortet nicht (Zeitlimit nach 5 Sekunden)." };
  if (version.code !== 0) return { ok: false, message: `agy --version endete mit Exit-Code ${version.code}.` };
  const parsed = parseAgyVersion(version.stdout);
  if (!parsed) return { ok: false, message: "agy: nicht unterstützte Version (Versionsausgabe nicht erkennbar)." };
  if (!isSupportedAgyVersion(parsed)) return { ok: false, version: parsed, message: unsupportedAgyVersionText(parsed) };
  return { ok: true, version: parsed, message: `agy ${parsed} gefunden; Versionsprüfung bestanden. Das ist kein Anmeldenachweis.` };
}

/** Eigene, private Protokolldatei des einen Aufrufs; danach gelöscht. Nur PATH und HOME. */
export async function probeAgyLogin(run: CommandRunner, context: EngineRunContext): Promise<AgyLogin> {
  const env = context.env ?? {};
  const dir = mkdtempSync(join(tmpdir(), "tybo-agy-login-"));
  const logFile = join(dir, "agy.log");
  try {
    let result;
    try {
      result = await run(agyLoginCommand(context.path || "agy", logFile), { cwd: dir, signal: context.signal,
        timeoutMs: AGY_LOGIN_TIMEOUT_MS, env: { HOME: env.HOME ?? "", PATH: env.PATH ?? "", ...AGY_NO_AUTO_UPDATE } });
    } catch { return parseAgyLogin({ code: -1, stdout: "", stderr: "", spawnError: "start" }); }
    let log: string | undefined;
    try { if (statSync(logFile).size <= 4_194_304) log = readFileSync(logFile, "utf8"); } catch { /* Ohne Protokoll keine Adresse. */ }
    return parseAgyLogin(result, log);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

export async function probeSetupAgy(run: CommandRunner, context: EngineRunContext): Promise<EngineProbeResult> {
  const cwd = context.cwd ?? "";
  const access = getAgyAccessStatus(context.env ?? {}, cwd, { uid: context.uid,
    noticeDirectory: join(cwd, "data", "agy-account-notices"), accessDirectory: join(cwd, "data", "agy-access") });
  const installed = await installation(run, context, !!access.auth.mode);
  const login = access.auth.mode === "account" && installed.ok ? await probeAgyLogin(run, context) : undefined;
  const readiness = agyReadiness(installed.ok && login?.state !== "signed-out", access);
  const message = !installed.ok && access.auth.mode ? installed.message
    : login?.state === "signed-out" ? login.message
    : readiness.message ?? (access.auth.mode === "account" ? "agy: lokal startbereit mit Google-Konto." : "agy: lokal startbereit; kein kostenpflichtiger Prüflauf.");
  return { ok: readiness.ready, agy: Object.freeze({ ...access, ready: readiness.ready }), installation: installed,
    ...(login ? { login } : {}), message };
}
