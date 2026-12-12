/** Issue #862 und #930: Nutzerdoku gegen Freigabe, Anmelde- und Kostenvertrag. Kein Motorstart. */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { AGY_ACCOUNT_NOTICE, AGY_IDENTITY_MISMATCH, AGY_KEY_REJECTED, AGY_KEY_STATUS_UNREADABLE, AGY_SETTINGS_CONFLICT, AGY_SETTINGS_UNREADABLE } from "../src/lib/engines/agy-access";
import { AGY_RELEASE, agyRightsProblem } from "../src/lib/engines/agy-release";
import { AGY_API_KEY_MISSING, AGY_AUTH_INVALID, resolveAgyAuth } from "../src/lib/engines/agy-auth";
import { AGY_ERROR_TEXT, parseAgyError } from "../src/lib/engines/agy-errors";
import { agyIdentityText } from "../src/lib/engines/agy-status";
import { AGY_MODEL_IDS } from "../src/lib/engines/agy-models";
import { agyBudgetSettings, settingsSchema } from "../src/lib/settings";
import { dailyLimitUsd } from "../src/lib/spend/ledger";
import { AGY_PRICES, estimateAgyCost } from "../src/lib/engines/agy-cost";

const read = (path: string) => readFileSync(resolve(import.meta.dir, "..", path), "utf8");
const normalized = (text: string) => text.replace(/\s+/g, " ");
function section(path: string, heading: string, end: string): string {
  const doc = read(path);
  const start = doc.indexOf(heading);
  expect(start).toBeGreaterThanOrEqual(0);
  const stop = doc.indexOf(end, start + heading.length);
  expect(stop).toBeGreaterThan(start);
  return doc.slice(start, stop);
}
const setup = () => section("docs/einrichtung.md", "#### agy: Anmeldung und Grenzen", "### 8. Sprache");
const readme = () => section("README.md", "## agy (Google Antigravity)", "## tybo on your phone");
const troubleshooting = () => section("docs/troubleshooting.md", "### agy: Anmeldung, Budget und Startgrenzen", "## Befehle zum Nachsehen");
const costs = () => section("docs/erweiterungen.md", "## agy: Kosten nach Freigabe", "## Eigene Messwerte");
const operation = () => section("docs/erweiterungen.md", "## agy: Werkzeuge und Betriebsgrenzen", "## Eigene Messwerte");
const sessions = () => section("docs/topic-sessions.md", "## agy: Session-Bindung und Stop", "## F-1:");

const envBlock = () => section(".env.example", "# --- Modelle und Ersatzmodelle", "# Standardmodell und Effort");

test("Kontohinweise verlinken offizielle FAQ und Bedingungen und nennen die Lage vom 1.12.2026", () => {
  for (const doc of [setup(), readme(), envBlock(), read("docs/webui/decisions/0032-motor-agy.md")]) {
    const text = normalized(doc);
    expect(text).toContain("account");
    expect(text).toContain(AGY_ACCOUNT_NOTICE.faq);
    expect(text).toContain(AGY_ACCOUNT_NOTICE.terms);
    expect(text).toContain("1.12.2026");
    expect(text).toMatch(/agy -p/);
    expect(text).toMatch(/nicht teilen|nicht mit anderen|not share|sharing|Teilen/);
  }
});

/** #930: Keine Nutzerdoku behauptet den Kontoweg weiterhin als nicht unterstützt oder Vertragsbruch. */
test("frühere Aussage „nicht unterstützt“ oder „Vertragsbruch“ steht nur noch als überholt da", () => {
  const blocks: [string, string][] = [["einrichtung", setup()], ["README", readme()], [".env.example", envBlock()],
    ["troubleshooting", troubleshooting()], ["erweiterungen", operation()], ["kosten", costs()], ["sessions", sessions()],
    ["0032", read("docs/webui/decisions/0032-motor-agy.md")]];
  for (const [name, block] of blocks) {
    for (const paragraph of block.split(/\n\s*\n|\n- /)) {
      const text = normalized(paragraph);
      if (!/nicht unterstützt|Vertragsbruch|unsupported|not supported|contract breach/i.test(text)) continue;
      // Versionen und Plattformen dürfen „nicht unterstützt“ bleiben; der Kontoweg nur als überholt.
      if (!/FAQ|Bedingungen|terms|Verbraucher|consumer|Wrapper|fremde Software|third-party/i.test(text)) continue;
      expect({ name, text, overtaken: /[Üü]berholt|Superseded|bis 30\.11\.2026|bis zum 30\.11\.2026/.test(text) })
        .toEqual({ name, text, overtaken: true });
    }
  }
  const notice = normalized(AGY_ACCOUNT_NOTICE.text);
  expect(notice).not.toMatch(/nicht unterstützt|Vertragsbruch/);
  expect(AGY_ACCOUNT_NOTICE.version).toBe("2026-12-01-v2");
});

test("Lokale Links der agy-Doku erreichen vorhandene Dateien und Überschriften", () => {
  const blocks: [string, string][] = [
    ["README.md", readme()], ["docs/einrichtung.md", setup()],
    ["docs/erweiterungen.md", costs()], ["docs/topic-sessions.md", sessions()],
    ["docs/troubleshooting.md", troubleshooting()],
    ["docs/webui/agy-mcp.md", read("docs/webui/agy-mcp.md")],
    ["docs/webui/agy-abnahme.md", read("docs/webui/agy-abnahme.md")],
    ["docs/webui/decisions/0032-motor-agy.md", read("docs/webui/decisions/0032-motor-agy.md")],
  ];
  for (const [source, block] of blocks) {
    for (const [, target] of block.matchAll(/\]\(([^)\s]+)\)/g)) {
      if (target!.startsWith("https://")) continue;
      const [path, anchor] = target!.split("#");
      const doc = readFileSync(resolve(import.meta.dir, "..", dirname(source), path!), "utf8");
      if (!anchor) continue;
      const headings = [...doc.matchAll(/^#{1,6}\s+(.+?)\s*#*\s*$/gm)].map(([, heading]) =>
        heading!.toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, "").replace(/\s/g, "-"));
      expect({ source, target, found: headings.includes(anchor) }).toEqual({ source, target, found: true });
    }
  }
});

test("Kontotypen haben eigene Quellen, Verbote und Sperrfolge laut Google", () => {
  const doc = normalized(setup());
  for (const text of ["https://antigravity.google/docs/workspace/", "https://antigravity.google/docs/enterprise/",
    "Google AI Pro oder Ultra", "Google Workspace mit Gemini-Funktionen", "Gemini Enterprise",
    "Mehrverbrauch", "Administrator", "1.12.2026", "Modell-Proxy", "Inference-Backend".replace("Inference", "Inferenz"),
    "Weiterverkaufen", "nur für den eigenen tybo", "Antigravity-Zugang", "Einspruchsweg", "liest keine Tokens"]) {
    expect(doc).toContain(text);
  }
});

test("Freigabe wird je Anmeldeart dokumentiert; offene Punkte nach der Anmeldung bleiben benannt", () => {
  const report = read("docs/webui/agy-abnahme.md");
  for (const mode of ["apiKey", "account"] as const) {
    expect(AGY_RELEASE[mode]).toBe(true);
    expect(report).toContain(`${mode}: ${AGY_RELEASE[mode]}`);
  }
  for (const text of ["Freigeschaltet am 1.12.2026", "#930", "Nach der ersten echten Anmeldung prüfen", "agy-probe-2026-12-01.md"]) {
    expect(report).toContain(text);
  }
  const doc = normalized(setup());
  for (const text of ["mit beiden Anmeldearten als Motor freigegeben", "Der Standardmotor bleibt Claude Code",
    "Kontoweg in drei Schritten", "im Browser mit dem Google-Konto anmelden", "`AGY_AUTH=account`", "`/motor agy`",
    "„agy Anmeldung“", "maskierter Adresse", "agy nicht angemeldet: im Terminal `agy` starten und im Browser anmelden.",
    "`agy models`", "einmal je `tybo pruefen`-Bericht", "`scoped:<gruppe>:<minuten>`",
    "0 Credits bei noch verfügbarem Abo-Kontingent", "Eine leere oder veraltete Messung bedeutet unbekannt",
    "`costUsd` bleibt leer", "noch nicht belegt"]) expect(doc).toContain(text);
  expect(doc).not.toContain("bis M15-20 gesperrt");
  expect(readme()).toContain("Claude Code stays the default engine");
});

test("Abnahme trennt Testprozess, echte Probe und Pilot ohne vorgetäuschte Freigabe", () => {
  const report = normalized(read("docs/webui/agy-abnahme.md"));
  for (const text of ["Maintainer", "bestanden", "nicht unterstützt", "offen/gesperrt", "Automatischer Test",
    "Maskierte echte CLI-Probe", "Manueller Pilot", "createDefaultAgyAdapter", "stream-json", "Exit 0",
    "account_blocked", "keine Produktfreigabe", "Folgeauftrag B", "Folgeauftrag C"]) expect(report).toContain(text);
  expect(report).not.toMatch(/\/Users\/|tmp\/agy-motor|motor-dateien\.json|github\.com\/[^/]+\/tybo-[^/\s)]+/);
  for (const [, file] of report.matchAll(/`([a-z0-9/-]+\.test\.ts)`/g)) {
    expect(() => readFileSync(resolve(import.meta.dir, file!))).not.toThrow();
  }
});

test("agy-Texte versprechen weder Gratisnutzung noch eine automatische Identitätsprüfung", () => {
  const blocks = [setup(), readme(), troubleshooting(), costs(), sessions(), read("docs/webui/agy-mcp.md"),
    read("docs/webui/decisions/0032-motor-agy.md"),
    section(".env.example", "# --- Modelle und Ersatzmodelle", "# Standardmodell und Effort")];
  for (const block of blocks) {
    const doc = normalized(block);
    expect(doc).not.toMatch(/\b(kostenlos\w*|free)\b/i);
    expect(doc.replaceAll("nicht automatisch geprüft", "")).not.toContain("automatisch geprüft");
    expect(doc.replaceAll("not automatically verified", "")).not.toContain("automatically verified");
  }
});

test("Anmeldewerte, Ableitung und Solladresse entsprechen dem strikten Anmeldevertrag", () => {
  const doc = normalized(setup());
  for (const mode of ["apiKey", "account"] as const) {
    expect(resolveAgyAuth({ AGY_AUTH: mode }).mode).toBe(mode);
    expect(doc).toContain(`\`${mode}\``);
  }
  for (const text of ["Ohne Wert ist nur `apiKey`", "Platzhalter", "unbekannter Wert sperrt",
    "keinen automatischen Wechsel", "`AGY_ACCOUNT_EMAIL`", "`AGY_ACCOUNT*`",
    "entfernt alle Namen mit diesem Präfix", "keine native agy-Option zur Kontowahl",
    'modelProvider: "gemini"', 'modelProvider: ""', "useG1Credits: false"]) expect(doc).toContain(text);
});

test("Einstellungsbeispiel besteht das echte Schema, Budgetstandards bleiben unverändert", () => {
  const doc = setup();
  const examples = [...doc.matchAll(/```json\n([\s\S]*?)\n```/g)].map(match => JSON.parse(match[1]!));
  expect(examples).toHaveLength(1);
  const example = settingsSchema.parse(examples[0]);
  expect(example.engine?.agy?.budget).toEqual(agyBudgetSettings(resolve(import.meta.dir, "fixtures", "missing-agy-doc-settings.json")));
  expect(example.engine?.agy).toMatchObject({ model: "gemini-4-neon", effort: "medium", sandbox: "full" });
  for (const id of AGY_MODEL_IDS) expect(doc).toContain(`\`${id}\``);
  const env = read(".env.example");
  expect(dailyLimitUsd({})).toBe(5);
  expect(env).toMatch(/^# DAILY_API_BUDGET=5$/m);
  expect(env).not.toMatch(/^DAILY_API_BUDGET=/m);
  for (const block of [env, doc, readme()]) expect(block).toContain("DAILY_API_BUDGET=8");
  for (const text of ["engine.agy.budget.dailyUsd", "engine.agy.budget.runUsd", "BUDGET_DB_PATH",
    "Coordinated Universal Time", "Gestartete Fehlversuche werden gebucht", "Dollarbudgets nicht"]) {
    expect(normalized(doc)).toContain(text);
  }
});

test("Session-Doku nennt alle Bindungsanteile, konkrete Fortsetzung und Abbruch ohne Ersatzlauf", () => {
  const doc = normalized(sessions());
  for (const text of ["seit der Freigabe", "Anmeldeart", "AGY_ACCOUNT_EMAIL", "`uid`", "`HOME`",
    "Schlüssel selbst", "Arbeitsordner", "GEMINI_API_KEY", "`--conversation`, nie mit `--continue`",
    "`/stop`", "ganzen Prozessbaum", "keinen Ersatzlauf", "Eine leere Antwort"]) expect(doc).toContain(text);
});

test("Fehlerhilfe übernimmt die festen Meldungen des Codes wörtlich und trennt ihre Abhilfe", () => {
  const doc = normalized(troubleshooting());
  for (const text of [...Object.values(AGY_ERROR_TEXT), AGY_API_KEY_MISSING, AGY_AUTH_INVALID,
    AGY_IDENTITY_MISMATCH, AGY_KEY_REJECTED, AGY_KEY_STATUS_UNREADABLE,
    AGY_SETTINGS_CONFLICT, AGY_SETTINGS_UNREADABLE]) expect(doc).toContain(text);
  for (const env of [{ AGY_AUTH: "account" }, { AGY_AUTH: "account", AGY_ACCOUNT_EMAIL: "pilot@example.invalid" }]) {
    expect(doc).toContain(agyIdentityText({ auth: resolveAgyAuth(env), cacheKey: "", ready: false, access: { state: "available" } }));
  }
  for (const error of [{ reason: "RATE_LIMIT_EXCEEDED" }, { error_code: 429 }]) {
    expect(doc).toContain(parseAgyError(`AGY_ERROR:${JSON.stringify(error)}`)!.text);
  }
  for (const text of ["synthetischer Testvertrag", "kein bekannter echter agy-Sperrcode", "HTTP 403",
    "`PERMISSION_DENIED` belegen keine Kontosperre", "ausdrücklich kein Nachweis für ein erschöpftes Kontingent",
    "keine automatische Anmeldung", "Die Anmeldeart wird bei Fehlern nicht gewechselt"]) expect(doc).toContain(text);
  expect(doc).not.toMatch(/agy\s+(?:login|auth)|\/login|AGY_AUTH=account/);
});

test("Preisdatum, Tabelle und Rechenbeispiel passen zur echten Neon-Kostenschätzung", () => {
  const doc = costs();
  const price = AGY_PRICES["gemini-4-neon"];
  expect(doc).toContain(price.asOf.split("-").reverse().join("."));
  const rates = [...doc.matchAll(/^\| (?:Neue Eingabe|Eingabe aus dem Cache[^|]*|Ausgabe) \| ([\d,]+) \|$/gm)]
    .map(match => Number(match[1]!.replace(",", ".")));
  expect(rates).toEqual([price.input, price.cachedInput, price.output]);
  const example = Number(/\*\*([\d,]+) US-Dollar\*\*/.exec(doc)![1]!.replace(",", "."));
  expect(estimateAgyCost("gemini-4-neon", { auth: "apiKey", billing: "usage" },
    { inputTokens: 100_000, cachedInputTokens: 50_000, outputTokens: 10_000 }, true)).toBe(example);
  expect(doc).toContain("((Eingabe - Cache-Eingabe) * 3 + Cache-Eingabe * 0,15 + Ausgabe * 15) / 1.000.000");
  const prose = normalized(doc);
  for (const text of ["https://blog.google/innovation-and-ai/models-and-research/gemini-models/introducing-gemini-4-neon/",
    "https://aistudio.google.com/docs/billing#project-spend-caps", "keine Rechnung von Google",
    "neue vollständige Modellschritte", "Denktokens", "150 US-Dollar", "kein Google-Standard",
    "rund zehn Minuten", "Mehrkosten", "eigene Kosten", "keine Dollarbudgets für diesen Lauf"]) expect(prose).toContain(text);
});

test("Werkzeuganzeigen, Rechte, Plattform und ausgeschlossene Hintergrund-Jobs passen zum gebauten Stand", () => {
  const doc = normalized(operation());
  for (const text of ["als Motor freigegeben", "/motor agy", "/motor werkzeuge", "tybo pruefen", "Status", "Hintergrund-Jobs",
    "http_unproven", "command_missing", "Hooks, Plugins, Konto-Konnektoren", "Voller Zugriff", "`full`",
    "keine Änderung der globalen agy-Konfiguration", "](webui/agy-mcp.md)",
    "nur Modell und Effort", "1.5.18, 1.5.20, 1.5.21, 1.5.24, 1.5.25 und 1.5.27 unter macOS", "AGY_CLI_DISABLE_AUTO_UPDATE=true", "TYBO_AGY_PATH",
    "laufen nie über agy"]) expect(doc).toContain(text);
  expect(agyRightsProblem("full")).toBeUndefined();
  expect(agyRightsProblem("read-only")).toBeDefined();
  expect(read("docs/erweiterungen.md")).not.toContain("folgen in M15-13");
  expect(read("docs/webui/agy-mcp.md")).not.toContain("bleibt bis M15-13 leer");
  expect(readme()).toContain("Background jobs with agy are outside this milestone");
  for (const text of [setup(), costs(), readme(), troubleshooting(), sessions(), read("docs/webui/decisions/0032-motor-agy.md")]) {
    expect(text).not.toMatch(/\/Users\/|tmp\/agy-motor|\bBeleg(?:e)? [AT]\d\d|\.ts:\d|—/);
  }
});
