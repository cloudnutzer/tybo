/** Datenvertrag von bun audit --json (Bun 1.3.10) und befristete Ausnahmen. */
import { semver } from "bun";

export interface AuditException {
  id: string;
  package: string;
  reason: string;
  expires: string;
}

export interface AuditFinding {
  id: string;
  package: string;
  version: string;
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Objekt erwartet");
  return value as Record<string, unknown>;
}

function nonempty(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

export function parseAuditExceptions(text: string): AuditException[] {
  const entries: unknown = JSON.parse(text);
  if (!Array.isArray(entries)) throw new Error("Liste erwartet");
  const seen = new Set<string>();
  return entries.map(value => {
    const entry = record(value);
    if (Object.keys(entry).sort().join() !== "expires,id,package,reason"
      || !nonempty(entry.id) || !/^(GHSA-[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}|npm:\d+)$/.test(entry.id)
      || !nonempty(entry.package) || !nonempty(entry.reason)
      || typeof entry.expires !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(entry.expires)) throw new Error("Ungültige Ausnahme");
    const date = new Date(entry.expires);
    const key = `${entry.package}:${entry.id}`;
    if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== entry.expires || seen.has(key)) {
      throw new Error("Ungültiges Ablaufdatum oder doppelte Ausnahme");
    }
    seen.add(key);
    return { id: entry.id, package: entry.package, reason: entry.reason, expires: entry.expires };
  });
}

/** Die Registry liefert Versionsbereiche; konkrete Versionen kommen aus demselben Lockfile. */
function lockedVersions(lock: string): Map<string, Set<string>> {
  const data = record(Bun.JSONC.parse(lock));
  if (data.lockfileVersion !== 1) throw new Error("Unbekanntes Lockfile-Format");
  const versions = new Map<string, Set<string>>();
  for (const value of Object.values(record(data.packages))) {
    if (!Array.isArray(value) || typeof value[0] !== "string") throw new Error("Ungültiges Paket");
    const at = value[0].lastIndexOf("@");
    const name = value[0].slice(0, at), version = value[0].slice(at + 1);
    if (at <= 0 || !/^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/.test(version)) throw new Error("Unbekannte Paketversion");
    const items = versions.get(name) ?? new Set<string>();
    items.add(version);
    versions.set(name, items);
  }
  return versions;
}

export function parseAuditFindings(stdout: string, lock: string): AuditFinding[] {
  const report = record(JSON.parse(stdout));
  const versions = lockedVersions(lock);
  const findings = new Map<string, AuditFinding>();
  for (const [name, values] of Object.entries(report)) {
    if (!Array.isArray(values) || !versions.has(name)) throw new Error("Unbekannte Audit-Antwort");
    for (const value of values) {
      const advisory = record(value);
      if (!Number.isSafeInteger(advisory.id) || Number(advisory.id) <= 0 || !nonempty(advisory.vulnerable_versions)
        || !["info", "low", "moderate", "high", "critical"].includes(String(advisory.severity))) throw new Error("Ungültiger Fund");
      if (advisory.severity !== "high" && advisory.severity !== "critical") continue;
      const ghsa = typeof advisory.url === "string" ? /^https:\/\/github\.com\/advisories\/(GHSA-[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4})$/.exec(advisory.url)?.[1] : undefined;
      const id = ghsa ?? `npm:${advisory.id}`;
      const affected = [...versions.get(name)!].filter(version => semver.satisfies(version, advisory.vulnerable_versions as string));
      if (!affected.length) throw new Error("Fund keinem Lockfile-Eintrag zuordenbar");
      for (const version of affected) {
        const finding = { id, package: name, version };
        findings.set(`${name}@${version}:${id}`, finding);
      }
    }
  }
  return [...findings.values()];
}
