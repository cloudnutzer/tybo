import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { formatReport, plannedChecks, readState, runCheck, runNightly, type HealthState, type MaintenanceCheckDeps } from "../src/health-check";
import { parseAuditExceptions, parseAuditFindings } from "../src/lib/health/audit-data";
import { AUDIT_CHECK, AUDIT_CHECK_TIMEOUT_MS, AUDIT_EXCEPTIONS_FILE, AUDIT_TIMEOUT_MS, type AuditDeps } from "../src/lib/health/dependency-audit";

const root = join(import.meta.dir, "..");
const fixtures = join(import.meta.dir, "fixtures/dependency-audit");
const NOW = Date.parse("2026-12-05T23:00:00Z");
const HIGH_IDS = ["GHSA-35jh-r3h4-6jhm", "GHSA-r5fr-rjxr-66jc"];
const known = HIGH_IDS.map(id => ({ id, package: "lodash", reason: "Erfundene Testausnahme, kein Aufruf von template", expires: "2026-12-05" }));
const lock = readFileSync(join(fixtures, "vulnerable.lock"), "utf8");
const recorded = (name: string): { code: number; stdout: string; stderr: string } => JSON.parse(readFileSync(join(fixtures, `${name}.json`), "utf8"));

function audit(name = "vulnerable", exceptions = "[]") {
  const calls: { cmd: string[]; options: { cwd: string; timeoutMs: number } }[] = [];
  const deps: AuditDeps = {
    root: "/audit-test",
    read: path => path.endsWith(AUDIT_EXCEPTIONS_FILE) ? exceptions : readFileSync(join(fixtures, name === "clean" ? "clean.lock" : "vulnerable.lock"), "utf8"),
    run: async (cmd, options) => { calls.push({ cmd, options }); return recorded(name); },
  };
  return { deps, calls };
}

async function check(deps: AuditDeps, state: HealthState = { logs: {} }, now = NOW) {
  const next: HealthState = { logs: { ...state.logs }, auditReported: [...(state.auditReported ?? [])] };
  const plan = plannedChecks({ withModel: false, env: {}, now, state, nextState: next, maintenance: {} as MaintenanceCheckDeps, audit: deps });
  const entry = plan.find(c => c.name === AUDIT_CHECK)!;
  expect(entry.timeoutMs).toBe(AUDIT_CHECK_TIMEOUT_MS);
  const results = await runCheck(entry.name, entry.fn, entry.timeoutMs);
  expect(results).toHaveLength(1);
  return { result: results[0], state: next };
}

describe("Nachtcheck mit aufgezeichnetem bun audit --json (1.3.10)", () => {
  test("kein Fund: grün, Lockfile im Projekt, Bun des Diensts und eigene Netzfrist", async () => {
    const probe = audit("clean");
    const checked = await check(probe.deps, { logs: {}, auditReported: ["alter Fund"] });
    expect(checked.result.status).toBe("ok");
    expect(checked.state.auditReported).toEqual([]);
    expect(probe.calls).toEqual([{ cmd: [process.execPath, "audit", "--json", "--no-env-file"], options: { cwd: "/audit-test", timeoutMs: AUDIT_TIMEOUT_MS } }]);
    expect(AUDIT_TIMEOUT_MS).toBeGreaterThan(15_000);
    expect(AUDIT_CHECK_TIMEOUT_MS).toBeGreaterThan(AUDIT_TIMEOUT_MS + 1_000);
  });

  test("neue hohe Funde trotz Exit 1: Paket, konkrete Version und Kennung, moderate fehlen", async () => {
    expect(recorded("vulnerable").code).toBe(1);
    const { result, state } = await check(audit().deps);
    expect(result.status).toBe("warn");
    expect(result.detail).toContain("2 offene Funde");
    for (const id of HIGH_IDS) expect(result.detail).toContain(`lodash@4.17.20 (${id})`);
    expect(result.detail).not.toContain("GHSA-29mw-wpgm-hmr9");
    expect(result.hint).toContain("tybo aktualisieren");
    expect(state.auditReported).toHaveLength(2);
    expect(formatReport([result], new Date(NOW))).toContain("⚠️ Abhängigkeiten");
  });

  test("zugestellte Kennungen überstehen Neustart; Folgetag bleibt gelb ohne Einzelzeilen", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tybo-audit-state-"));
    try {
      const path = join(dir, "state.json");
      const first = await check(audit().deps, readState(path));
      let delivered = false;
      expect(await runNightly([], {
        runChecks: async () => ({ results: [first.result], state: first.state }),
        send: async () => { delivered = true; return { sent: true, recorded: true }; },
        saveState: async state => { expect(delivered).toBe(true); writeFileSync(path, JSON.stringify(state)); },
        out: () => {}, err: () => {},
      }, new Date(NOW))).toBe(0);
      const second = await check(audit().deps, readState(path), NOW + 86_400_000);
      expect(second.result.status).toBe("warn");
      expect(second.result.detail).toBe("2 offene Funde ohne befristete Begründung");
      expect(second.result.detail).not.toContain("GHSA-");
      const clean = await check(audit("clean").deps, second.state);
      expect((await check(audit().deps, clean.state)).result.detail).toContain("neu:");
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test("bekannte Funde bis einschließlich Ablaufdatum: gezählt, weiter gelb, keine Einzelmeldung", async () => {
    const { result, state } = await check(audit("vulnerable", JSON.stringify(known)).deps);
    expect(result.status).toBe("warn");
    expect(result.detail).toBe("0 offene Funde ohne befristete Begründung; 2 mit befristeter Begründung");
    expect(state.auditReported).toEqual([]);
  });

  test("abgelaufene Begründung: ab nächstem UTC-Tag erneut neu, auch nach früherer Meldung", async () => {
    const old = await check(audit().deps);
    const deps = audit("vulnerable", JSON.stringify(known)).deps;
    const expired = await check(deps, old.state, NOW + 86_400_000);
    expect(expired.result.status).toBe("warn");
    for (const id of HIGH_IDS) expect(expired.result.detail).toContain(id);
    const again = await check(deps, expired.state, NOW + 2 * 86_400_000);
    expect(again.result.detail).not.toContain("GHSA-");
    const wrongPackage = audit("vulnerable", JSON.stringify(known.map(e => ({ ...e, package: "anderes-paket" }))));
    expect((await check(wrongPackage.deps)).result.detail).toContain("neu:");
  });

  test("gescheiterter Befehl: Warnung statt Abbruch, keine Fehlerausgabe oder verlorene Kennung", async () => {
    const state = { logs: {}, auditReported: ["bereits gemeldet"] };
    const checked = await check(audit("failed").deps, state);
    expect(checked.result.status).toBe("warn");
    expect(checked.result.detail).toContain("Prüfung nicht möglich");
    expect(checked.result.detail).not.toContain("Lockfile not found");
    expect(checked.state).toEqual(state);
  });

  test.each(["", "kein JSON", "null", "[]", '{"error":"Registry nicht erreichbar"}', '{"lodash":[{}]}',
    '{"lodash":[{"id":1,"severity":"high","vulnerable_versions":"unlesbar"}]}',
    '{"lodash":[{"id":1,"severity":"high","vulnerable_versions":"<1.0.0"}]}'])
    ("unlesbare oder fremde Ausgabe ergibt ⚠️: %s", async stdout => {
      const deps = audit().deps;
      deps.run = async () => ({ code: 0, stdout, stderr: "privater Fehler" });
      expect((await check(deps)).result.status).toBe("warn");
    });

  test("kein Netz, fehlende Datei und getöteter Befehl sind Warnungen", async () => {
    const deps = audit().deps;
    deps.run = async () => { throw new Error("privater Registry-Zugang"); };
    expect((await check(deps)).result.status).toBe("warn");
    deps.run = async () => ({ code: null, stdout: "{}", stderr: "" });
    expect((await check(deps)).result.status).toBe("warn");
    deps.read = () => { throw new Error("private Datei"); };
    expect((await check(deps)).result.status).toBe("warn");
  });

  test("Zeitlimit wird innerhalb der Prüfung abgefangen, ohne späte Zustandsänderung", async () => {
    const deps = audit().deps;
    deps.timeoutMs = 1;
    let finish!: (value: ReturnType<typeof recorded>) => void;
    deps.run = () => new Promise(resolve => { finish = resolve; });
    const checked = await check(deps);
    expect(checked.result.status).toBe("warn");
    finish(recorded("vulnerable"));
    await Bun.sleep(5);
    expect(checked.state.auditReported).toEqual([]);
  });

  test("Lockfile-Wechsel während der Abfrage und ungültige Ausnahmen werden nicht grün", async () => {
    const deps = audit().deps;
    let reads = 0;
    deps.read = path => path.endsWith(AUDIT_EXCEPTIONS_FILE) ? "[]" : (reads++ ? `${lock}\n` : lock);
    expect((await check(deps)).result.status).toBe("warn");
    expect((await check(audit("clean", "{}").deps)).result.status).toBe("warn");
  });
});

test("Lockfile: mehrere Versionen, doppelte Kennungen und kritische Funde", () => {
  const data = Bun.JSONC.parse(lock) as { packages: Record<string, unknown> };
  data.packages["anderes/lodash"] = ["lodash@4.17.21", "", {}];
  const stdout = JSON.parse(recorded("vulnerable").stdout);
  stdout.lodash = [stdout.lodash[0], { ...stdout.lodash[0], severity: "critical" }];
  expect(parseAuditFindings(JSON.stringify(stdout), JSON.stringify(data))).toEqual([
    { package: "lodash", version: "4.17.20", id: HIGH_IDS[0] },
  ]);
});

test("alte State-Datei ohne Kennungen bleibt lesbar; beschädigte Werte geben nichts frei", () => {
  const dir = mkdtempSync(join(tmpdir(), "tybo-old-health-"));
  try {
    const path = join(dir, "state.json");
    const logs = { "logs/test.log": [{ at: NOW, size: 12 }] };
    writeFileSync(path, JSON.stringify({ logs }));
    expect(readState(path)).toEqual({ logs, auditReported: [] });
    writeFileSync(path, JSON.stringify({ logs, auditReported: ["kennung", 123] }));
    expect(readState(path).auditReported).toEqual(["kennung"]);
    writeFileSync(path, "null");
    expect(readState(path)).toEqual({ logs: {}, auditReported: [] });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("versionierte Ausnahmeliste: Kennung, Paket, Begründung, gültiges ISO-Ablaufdatum", () => {
  expect(() => parseAuditExceptions(readFileSync(join(root, AUDIT_EXCEPTIONS_FILE), "utf8"))).not.toThrow();
  expect(parseAuditExceptions(JSON.stringify(known))).toEqual(known);
  for (const change of [{ id: "" }, { package: " " }, { reason: "" }, { expires: "2026-02-30" }, { expires: "morgen" }, { extra: true }]) {
    expect(() => parseAuditExceptions(JSON.stringify([{ ...known[0], ...change }]))).toThrow();
  }
  expect(() => parseAuditExceptions(JSON.stringify([known[0], known[0]]))).toThrow();
});

test("Probe ohne Versand und gescheiterte Zustellung verbrauchen keine neue Meldung", async () => {
  const checked = await check(audit().deps);
  for (const argv of [["--no-send"], []]) {
    let saves = 0, sends = 0;
    const code = await runNightly(argv, {
      runChecks: async () => ({ results: [checked.result], state: checked.state }),
      saveState: async () => { saves++; },
      send: async () => { sends++; return { sent: false, recorded: false }; },
      out: () => {}, err: () => {},
    }, new Date(NOW));
    expect(code).toBe(argv.length ? 0 : 1);
    expect(sends).toBe(argv.length ? 0 : 1);
    expect(saves).toBe(0);
  }
});
