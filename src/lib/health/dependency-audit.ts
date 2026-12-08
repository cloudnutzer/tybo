/** Nachtcheck der Lieferkette: keine Installation, keine automatische Behebung. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { CheckResult, HealthState } from "../../health-check";
import { parseAuditExceptions, parseAuditFindings, type AuditException, type AuditFinding } from "./audit-data";

export const AUDIT_CHECK = "Abhängigkeiten";
export const AUDIT_TIMEOUT_MS = 60_000;
export const AUDIT_CHECK_TIMEOUT_MS = 65_000;
export const AUDIT_EXCEPTIONS_FILE = "dependency-audit-exceptions.json";

export interface AuditDeps {
  root: string;
  run(cmd: string[], options: { cwd: string; timeoutMs: number }): Promise<{ code: number | null; stdout: string; stderr: string }>;
  read?: (path: string) => string;
  /** Kürzere Frist für Tests; die äußere Nachtcheck-Frist bleibt größer. */
  timeoutMs?: number;
}

function summarize(findings: AuditFinding[], exceptions: AuditException[], reported: string[], now: number) {
  const today = new Date(now).toISOString().slice(0, 10);
  const open: string[] = [], fresh: string[] = [];
  let known = 0;
  for (const finding of findings) {
    const exception = exceptions.find(e => e.id === finding.id && e.package === finding.package);
    if (exception && exception.expires >= today) { known++; continue; }
    // Ein abgelaufener Eintrag ist auch dann neu, wenn die Kennung früher schon gemeldet wurde.
    const key = `${finding.package}@${finding.version}:${finding.id}:${exception?.expires ?? ""}`;
    open.push(key);
    if (!reported.includes(key)) fresh.push(`${finding.package}@${finding.version} (${finding.id})`);
  }
  const parts = [`${open.length} offene Funde ohne befristete Begründung`];
  if (known) parts.push(`${known} mit befristeter Begründung`);
  if (fresh.length) parts.push(`neu: ${fresh.join(", ")}`);
  const result: CheckResult = findings.length
    ? { name: AUDIT_CHECK, status: "warn", detail: parts.join("; "), hint: "tybo aktualisieren; offene Funde bleiben bis zur Behebung sichtbar" }
    : { name: AUDIT_CHECK, status: "ok", detail: "keine bekannten Lücken ab Stufe hoch" };
  return { result, reported: open };
}

async function readAudit(deps: AuditDeps) {
  const read = deps.read ?? (path => readFileSync(path, "utf8"));
  const lock = read(join(deps.root, "bun.lock"));
  const exceptions = parseAuditExceptions(read(join(deps.root, AUDIT_EXCEPTIONS_FILE)));
  const run = await deps.run([process.execPath, "audit", "--json", "--no-env-file"], {
    cwd: deps.root, timeoutMs: deps.timeoutMs ?? AUDIT_TIMEOUT_MS,
  });
  if (run.code === null || read(join(deps.root, "bun.lock")) !== lock) throw new Error("Abgebrochen oder Lockfile geändert");
  return { findings: parseAuditFindings(run.stdout, lock), exceptions };
}

export async function checkDependencyAudit(now: number, state: HealthState, nextState: HealthState, deps: AuditDeps): Promise<CheckResult> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    // run beendet den Prozess zuerst; auch hängende Ausgabeströme ergeben hier ⚠️ statt dem äußeren ❌.
    const { findings, exceptions } = await Promise.race([
      readAudit(deps),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("Zeitlimit")), (deps.timeoutMs ?? AUDIT_TIMEOUT_MS) + 1_000); }),
    ]);
    const summary = summarize(findings, exceptions, state.auditReported ?? [], now);
    nextState.auditReported = summary.reported;
    return summary.result;
  } catch {
    // stderr und geworfene Fehler können private Pfade oder Registry-Zugangsdaten enthalten.
    return { name: AUDIT_CHECK, status: "warn", detail: "Prüfung nicht möglich (Befehl, Netz oder Prüfdaten)",
      hint: "Internetverbindung prüfen und tybo aktualisieren; der nächste Nachtcheck versucht es erneut" };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
