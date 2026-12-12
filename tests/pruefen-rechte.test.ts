/** Issue #608: Rechte aus Projekt-Attrappen, ohne Motoren, Netz oder sudo-Aufrufe. */
import { afterAll, expect, test } from "bun:test";
import { mkdir, readFile } from "node:fs/promises";
import { setSettingsPath, type Settings } from "../src/lib/settings";
import { collectReport, formatReport, reportExitCode } from "../src/setup/checks/report";
import { rightsCheck } from "../src/setup/checks/rights";
import { claudePermissionsCheck } from "../src/setup/checks/claude-permissions";
import { claudeSettingsPaths, SAMPLE_CLAUDE_PERMISSIONS, writeClaudeSettings } from "./claude-permissions-fixture";
import { defaultSpecials } from "../src/setup/checks/specials";
import { AGY_RIGHTS_TEXT, agyInventoryLines } from "../src/web/tool-parity-types";
import { backupsOf, cleanup, FULL_ENV, leakedSecrets, makeCtx } from "./setup-fixture";

afterAll(cleanup);

async function inspect(settings?: Settings, options: { env?: string; networkAddresses?: () => string[] } = {}) {
  const raw = settings === undefined ? undefined : JSON.stringify(settings);
  const env = FULL_ENV + (options.env ?? "");
  const ctx = await makeCtx({ env, settings: raw, overrides: { networkAddresses: options.networkAddresses ?? (() => []) } });
  const report = await collectReport({ ctx, steps: [], specials: [rightsCheck] });
  expect(reportExitCode(report)).toBe(0);
  expect(report.lines.some(line => line.status === "fail")).toBe(false);
  expect(leakedSecrets(report)).toEqual([]);
  expect(ctx.run.calls).toEqual([]);
  expect(ctx.providers.calls).toEqual([]);
  expect(await readFile(ctx.envPath, "utf8")).toBe(env);
  if (raw !== undefined) expect(await readFile(ctx.settingsPath, "utf8")).toBe(raw);
  expect(await backupsOf(ctx)).toEqual([]);
  const rights = report.lines.filter(line => line.section === "Rechte");
  for (const line of rights) expect(line.detail.length).toBeLessThanOrEqual(300);
  const line = (label: string) => {
    const found = rights.find(item => item.label === label);
    expect(found).toBeDefined();
    return found!;
  };
  return { ctx, report, rights, line };
}

test("eigener Abschnitt in defaultSpecials; fehlende Datei zeigt Vorgaben und die Grenze zum Chat", async () => {
  expect(defaultSpecials()).toContain(rightsCheck);
  expect(rightsCheck.section).toBe("Rechte");
  const { line, rights } = await inspect();
  expect(line("Geltung").detail).toContain("Rechte im Chat");
  expect(line("Geltung").detail).toContain("Hintergrund-Jobs haben eigene Werkzeugrechte");
  expect(line("Standard-Motor").detail).toBe("Claude Code");
  expect(line("Ersatzstufen").detail).toBe("Keine eingestellt.");
  expect(line("Codex").detail).toStartWith("full: Voller Zugriff, ohne Sandbox");
  expect(line("Codex").detail).toEndWith("gilt auch bei /motor codex.");
  expect(line("OpenCode").detail).toStartWith("auto: Fragen automatisch bestätigen (--auto)");
  expect(line("OpenCode").detail).toEndWith("gilt auch bei /motor opencode.");
  expect(line("Claude Code").detail).toBe("tybo setzt im Chat keinen Rechte-Schalter. Es gelten ~/.claude/settings.json und .claude/settings*.json.");
  expect(rights.every(item => item.status === "pass")).toBe(true);
});

test.each([
  { env: "TYBO_ENGINE=CoDeX\n", settings: {}, expected: "Codex" },
  { env: "TYBO_ENGINE=opencode\n", settings: {}, expected: "OpenCode" },
  { env: "TYBO_ENGINE=unbekannt\n", settings: {}, expected: "Claude Code" },
  { env: "TYBO_ENGINE=codex\n", settings: { engine: { default: "api" as const } }, expected: "Anthropic API" },
])("Standard-Motor: Einstellung vor Projekt-.env vor Vorgabe (%j)", async ({ env, settings, expected }) => {
  const { line } = await inspect(settings, { env });
  expect(line("Standard-Motor").detail).toBe(expected);
  expect(line("Codex").status).toBe(expected === "Codex" ? "warn" : "pass");
  expect(line("OpenCode").status).toBe(expected === "OpenCode" ? "warn" : "pass");
});

for (const role of ["standard", "backup", "agent", "topic"] as const) {
  test.each(["full", "workspace-write", "read-only"] as const)(`Codex ${role}: %s warnt nur bei full`, async sandbox => {
    const settings: Settings = { engine: { codex: { sandbox } } };
    if (role === "standard") settings.engine!.default = "codex";
    if (role === "backup") settings.engine!.backups = [{ engine: "codex" }];
    if (role === "agent") settings.agents = { general: { engine: "codex" } };
    if (role === "topic") settings.engine!.topics = { "web:test": "codex" };
    const { line, report } = await inspect(settings);
    expect(line("Codex").status).toBe(sandbox === "full" ? "warn" : "pass");
    expect(line("Codex").detail).toStartWith(`${sandbox}:`);
    expect(line("Codex").detail).toEndWith("eingestellt.");
    if (sandbox === "workspace-write") expect(line("Codex").detail).toContain("Projekt schreiben, mit Netz");
    if (role === "agent") expect(line("Motoren je Agent").detail).toBe("Codex");
    if (sandbox === "full") {
      expect(formatReport(report).some(row => row.startsWith("  ~ Codex: full:"))).toBe(true);
      expect(formatReport(report).at(-1)).toBe("Alles Nötige ist in Ordnung, die Zeilen mit ~ bitte ansehen.");
    } else expect(report.lines.some(item => item.status === "warn")).toBe(false);
  });

  test.each(["auto", "ask-deny"] as const)(`OpenCode ${role}: %s warnt nur bei auto`, async permission => {
    const settings: Settings = { engine: { opencode: { permission } } };
    if (role === "standard") settings.engine!.default = "opencode";
    if (role === "backup") settings.engine!.backups = [{ engine: "opencode" }];
    if (role === "agent") settings.agents = { general: { engine: "opencode" } };
    if (role === "topic") settings.engine!.topics = { "web:test": "opencode" };
    const { line } = await inspect(settings);
    expect(line("OpenCode").status).toBe(permission === "auto" ? "warn" : "pass");
    expect(line("OpenCode").detail).toStartWith(`${permission}:`);
    if (permission === "auto") {
      expect(line("OpenCode").detail).toContain("auch außerhalb des Projekts");
      expect(line("OpenCode").detail).toContain("deny aus der OpenCode-Konfiguration gilt");
    } else expect(line("OpenCode").detail).toContain("Fragen ablehnen");
  });
}

test.each(["ungenutzt", "standard", "backup", "agent", "topic", "env"])("agy %s: gemeinsame Rechteangabe, Warnung nur bei Auswahl", async role => {
  const settings: Settings = { engine: { agy: { sandbox: "full" } } };
  if (role === "standard") settings.engine!.default = "agy";
  if (role === "backup") settings.engine!.backups = [{ engine: "agy" }];
  if (role === "agent") settings.agents = { general: { engine: "agy" } };
  if (role === "topic") settings.engine!.topics = { "web:test": "agy" };
  const { line } = await inspect(settings, { env: role === "env" ? "TYBO_ENGINE=agy\n" : "" });
  expect(line("agy").status).toBe(role === "ungenutzt" ? "pass" : "warn");
  expect(line("agy").detail).toContain(AGY_RIGHTS_TEXT);
  expect(agyInventoryLines({ mcp: [], skills: [], notes: "off", state: "ok" })).toContain(AGY_RIGHTS_TEXT);
});

test("Ersatzstufen bleiben bei ausgeschalteter Automatik relevant; Reihenfolge mit Modell und Effort", async () => {
  const { line } = await inspect({ engine: { default: "claude", auto: { enabled: false }, backups: [
    { engine: "claude", model: "opus", effort: "high" }, { engine: "codex" }, { engine: "opencode" },
  ] } });
  expect(line("Ersatzstufe 1").detail).toBe("Claude Code (opus), Effort high");
  expect(line("Ersatzstufe 2").detail).toBe("Codex");
  expect(line("Ersatzstufe 3").detail).toBe("OpenCode");
  expect(line("Codex").status).toBe("warn");
  expect(line("OpenCode").status).toBe("warn");
});

test("vier lange Ersatzstufen bleiben vollständig lesbar; Agenten werden ohne Namen zusammengefasst", async () => {
  const model = "a".repeat(99);
  const { line, rights } = await inspect({
    engine: { backups: [0, 1, 2, 3].map(i => ({ engine: "claude", model: `${model}${i}`, effort: "high" })) },
    agents: { privat: { engine: "codex" }, intern: { engine: "codex" }, general: { engine: "opencode" } },
  });
  for (let i = 0; i < 4; i++) expect(line(`Ersatzstufe ${i + 1}`).detail).toBe(`Claude Code (${model}${i}), Effort high`);
  expect(line("Motoren je Agent").detail).toBe("Codex, OpenCode");
  expect(JSON.stringify(rights)).not.toContain("privat");
  expect(JSON.stringify(rights)).not.toContain("intern");
});

test("Rechte stammen aus ctx.settingsPath, nie aus den globalen Laufzeiteinstellungen", async () => {
  const other = await makeCtx({ settings: '{"engine":{"default":"api","codex":{"sandbox":"read-only"},"opencode":{"permission":"ask-deny"}}}' });
  setSettingsPath(other.settingsPath);
  try {
    const { line } = await inspect({ engine: { default: "codex", backups: [{ engine: "opencode" }] } });
    expect(line("Standard-Motor").detail).toBe("Codex");
    expect(line("Codex").detail).toStartWith("full:");
    expect(line("OpenCode").detail).toStartWith("auto:");
  } finally { setSettingsPath(); }
});

test.each(["kaputt", "null", '{"engine":{"codex":{"sandbox":"unbekannt"}}}', '{"engine":{"default":"agy","agy":{"sandbox":"read-only"}}}', "verzeichnis"])("unlesbare Einstellungen (%s): eigene Warnzeile statt erfundener Stufen", async raw => {
  const ctx = await makeCtx({ env: FULL_ENV, settings: raw === "verzeichnis" ? undefined : raw });
  if (raw === "verzeichnis") await mkdir(ctx.settingsPath);
  const report = await collectReport({ ctx, steps: [], specials: [rightsCheck] });
  expect(report.lines.filter(line => line.section === "Rechte").map(line => [line.label, line.status])).toEqual([
    ["Geltung", "pass"], ["Einstellungen", "warn"],
  ]);
  expect(formatReport(report).join("\n")).toContain("Rechte nicht bestimmbar");
  expect(reportExitCode(report)).toBe(0);
  expect(ctx.run.calls).toEqual([]);
});

test.each(["8.8.8.8", "2606:4700::1111", "::ffff:8.8.8.8"])("öffentliche Adresse %s: eigener vollständiger sudo-Hinweis bei full, auch ohne Codex-Auswahl", async address => {
  const { line, report } = await inspect({}, { networkAddresses: () => [address] });
  expect(line("Codex").status).toBe("pass");
  expect(line("sudo").status).toBe("warn");
  expect(line("sudo").detail).toStartWith("Öffentliche Adresse.");
  expect(line("sudo").detail).toContain("Ohne Passwort erlaubte sudo-Befehle stehen auch Codex zur Verfügung");
  expect(line("sudo").detail).toContain("Konto ohne sudo");
  expect(line("sudo").detail).toEndWith("sudo-Rechte werden hier nicht geprüft.");
  expect(formatReport(report).some(row => row.startsWith("  ~ sudo:"))).toBe(true);
});

test.each(["Fehler", "ungültige Adresse"])("unbekanntes Netz (%s): vorsichtshalber sudo-Hinweis, ohne Fehlerdetails", async kind => {
  const { line } = await inspect({}, { networkAddresses: () => {
    if (kind === "Fehler") throw new Error("PRIVAT_NETZ");
    return ["PRIVAT_NETZ"];
  } });
  expect(line("sudo").status).toBe("warn");
  expect(line("sudo").detail).toStartWith("Netzadressen nicht prüfbar.");
  expect(line("sudo").detail).toEndWith("sudo-Rechte werden hier nicht geprüft.");
  expect(line("sudo").detail).not.toContain("PRIVAT_NETZ");
});

test.each(["full", "workspace-write", "read-only"] as const)("sudo-Hinweis: %s im lokalen und öffentlichen Netz", async sandbox => {
  for (const addresses of [["127.0.0.1", "192.168.1.2", "100.64.0.1", "fd7a:115c:a1e0::1"], ["8.8.8.8"]]) {
    const { rights } = await inspect({ engine: { codex: { sandbox } } }, { networkAddresses: () => addresses });
    expect(rights.some(line => line.label === "sudo")).toBe(sandbox === "full" && addresses.includes("8.8.8.8"));
  }
});

test.each(["{}", "kaputt"])("Claude-Dateirechte im Bericht, auch bei config/settings.json = %s; niemals Dateien ändern", async settings => {
  expect(defaultSpecials()).toContain(claudePermissionsCheck);
  expect(claudePermissionsCheck.section).toBe("Rechte");
  const ctx = await makeCtx({ env: FULL_ENV, settings });
  await writeClaudeSettings(ctx, { local: SAMPLE_CLAUDE_PERMISSIONS, user: {}, project: {} });
  const paths = [ctx.envPath, ctx.settingsPath, ...Object.values(claudeSettingsPaths(ctx))];
  const before = await Promise.all(paths.map(path => readFile(path, "utf8")));
  const report = await collectReport({ ctx, steps: [], specials: defaultSpecials().filter(check => check.section === "Rechte") });
  const lines = report.lines.filter(line => line.label === "Claude-Dateirechte");
  expect(lines).toHaveLength(7);
  expect(lines.every(line => line.section === "Rechte" && line.status === "warn" && line.detail.length < 300)).toBe(true);
  expect(lines.filter(line => line.detail.startsWith("Verbot ohne Wirkung: "))).toHaveLength(4);
  expect(lines.filter(line => line.detail.startsWith("Pauschal erlaubt: "))).toHaveLength(3);
  const printed = formatReport(report);
  expect(printed.filter(line => line.startsWith("  ~ Claude-Dateirechte: "))).toHaveLength(7);
  expect(printed.at(-1)).toBe("Alles Nötige ist in Ordnung, die Zeilen mit ~ bitte ansehen.");
  // Seit Issue #1061 steht nach den Zeilen der Rechte-Prüfung die des Bauordners (hier: aus)
  if (settings === "kaputt") expect(report.lines.filter(line => line.section === "Rechte" && line.label !== "Claude-Dateirechte").map(line => line.label)).toEqual(["Geltung", "Einstellungen", "Bauordner"]);
  expect(reportExitCode(report)).toBe(0);
  expect(ctx.run.calls).toEqual([]);
  expect(ctx.providers.calls).toEqual([]);
  expect(leakedSecrets(report)).toEqual([]);
  expect(await Promise.all(paths.map(path => readFile(path, "utf8")))).toEqual(before);
  expect(await backupsOf(ctx)).toEqual([]);
});

test("Claude-Dateirechte: fehlende Dateien bleiben pass, kaputte Datei warnt mit Exit 0", async () => {
  const ctx = await makeCtx({ env: FULL_ENV });
  const options = { ctx, steps: [], specials: [rightsCheck, claudePermissionsCheck] };
  const missing = await collectReport(options);
  expect(missing.lines.every(line => line.status === "pass")).toBe(true);
  expect(missing.lines.some(line => line.detail.includes("Keine Claude-Einstellungsdatei gefunden"))).toBe(true);
  await writeClaudeSettings(ctx, { project: "kaputt" });
  const broken = await collectReport(options);
  expect(broken.lines.filter(line => line.status === "warn").map(line => line.detail)).toEqual([
    ".claude/settings.json (Projekt) nicht lesbar oder ungültig. Rechte daraus nicht prüfbar.",
  ]);
  expect(reportExitCode(broken)).toBe(0);
  expect(await readFile(claudeSettingsPaths(ctx).project, "utf8")).toBe("kaputt");
  expect(ctx.run.calls).toEqual([]);
  expect(ctx.providers.calls).toEqual([]);
});
