/** Anzeigegrenze für agy: Kontingente, Credits und Budget bleiben getrennt. */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { cleanAgyStatus, cleanEngineMessage, createEnginesApi, type EnginePort, type EngineUsageView } from "../src/web/engines";
import { statusEngine } from "../src/web/status";
import { AGY_ERROR_TEXT } from "../src/lib/engines/agy-errors";
import { AGY_API_KEY_MISSING } from "../src/lib/engines/agy-auth";
import { AGY_IDENTITY_MISMATCH } from "../src/lib/engines/agy-access";
import { toolGapText } from "../src/web/tool-parity-types";
import { TYBO_BRAND } from "./brand-fixture";

const source = readFileSync(new URL("../src/web/public/settings.js", import.meta.url), "utf8");
const { engineWindowLabel, engineUsageText, agyStatusLines, engineAvailabilityText } = new Function("window", `${source}\nreturn { engineWindowLabel, engineUsageText, agyStatusLines, engineAvailabilityText };`)({ TYBO_BRAND });
const measuredAt = "2026-11-29T08:00:00Z";

const diagnoses = { ...AGY_ERROR_TEXT, key_missing: AGY_API_KEY_MISSING, identity_mismatch: AGY_IDENTITY_MISMATCH };
for (const [reason, message] of Object.entries(diagnoses)) test(`agys Hinweis bleibt unterscheidbar und bereinigt: ${reason}`, () => {
  const input = { engine: "agy", label: "Google Antigravity", installed: false, loggedIn: false, installationUnknown: true, message };
  const status = statusEngine(input);
  expect(status.message).toBe(message);
  expect(engineAvailabilityText(status)).toContain(message);
  // Der feste Text für fehlende Anmeldung nennt das selbst; sonst fügt die Anzeige nichts Allgemeines hinzu.
  if (reason !== "not_signed_in") expect(engineAvailabilityText(status)).not.toMatch(/im Terminal anmelden|nicht angemeldet|nicht installiert/);
  expect(cleanEngineMessage({ ...input, message: message + " pilot@example.test plan_tier synthetisch-geheim" })).toBe("Google Antigravity ist nicht bereit; Status nicht prüfbar.");
});
test("Zugangsfehler und Werkzeuglücke haben verschiedene Hinweise", () => {
  expect(new Set(Object.values(diagnoses)).size).toBe(Object.keys(diagnoses).length);
  expect(toolGapText("http_unproven", "agy")).toContain("sichere Übergabe und Betrieb ohne Anmeldung");
  expect(Object.values(diagnoses)).not.toContain(toolGapText("http_unproven", "agy"));
  for (const message of ["Schlüssel, bezahlt je Verbrauch", "Google-Konto, Abo-Kontingent", "Zusatzcredits ausgeschaltet", "Messalter unbekannt"])
    expect(cleanEngineMessage({ label: "Google Antigravity", installed: false, loggedIn: false, message })).toBe(message);
});

test("Modellgruppen und Fenster bleiben getrennt, unbekannte Werte werden nicht zu null Prozent", async () => {
  const readings: EngineUsageView[] = [
    { id: "scoped:neon:300", state: "known", percent: 20, measuredAt, source: "report" },
    { id: "scoped:neon:10080", state: "known", percent: 42, measuredAt, source: "extern" },
    { id: "scoped:hydrogen:300", state: "unknown", measuredAt, source: "report" },
    { id: "scoped:<script>:300", state: "known", percent: 99, measuredAt, source: "privat" },
    { id: `scoped:${"a".repeat(41)}:300`, state: "unknown", source: "report" },
  ];
  const port: EnginePort = { engines: [{ id: "agy", label: "Google Antigravity" }], standard: () => ({ engine: "claude", source: "code" }),
    resolvedModels: () => ({}), timeZone: () => "UTC", overrides: () => ({}), agentEngines: () => ({}), sessionKey: () => null,
    availability: async () => [{ engine: "agy", label: "Google Antigravity", installed: false, loggedIn: false, installationUnknown: true,
      agy: { auth: "account", released: false, identity: "unverified", creditsRemaining: 0, budget: { agyUsd: 5, globalUsd: 8, runUsd: 0.5 } } }],
    switchStatus: async () => ({ order: [], auto: { enabled: true, threshold: 95, returnBelow: 80 }, blocks: [],
      usage: { agy: readings.map(w => ({ ...w, agy: { bindingId: "privat" }, email: "nicht-an-den-browser" })) } }),
    check: async () => ({ notMeasured: [] }), removeOverride: async () => false };
  const { body } = await createEnginesApi(port, { conversations: async () => [] }, () => {}).get();
  const usage = (body.usage as Record<string, EngineUsageView[]>).agy;
  expect(usage).toHaveLength(3);
  expect(usage.map(w => engineWindowLabel(w.id))).toEqual(["5 Stunden, neon", "Woche, neon", "5 Stunden, hydrogen"]);
  expect(engineUsageText(usage[2], "UTC", Date.parse(measuredAt) + 120000)).toContain("hydrogen: unbekannt");
  expect(engineUsageText(usage[2], "UTC", Date.parse(measuredAt) + 120000)).toContain("vor 2 Minuten");
  expect(engineUsageText(usage[2], "UTC", Date.parse(measuredAt))).toContain("Verbrauchsbericht");
  expect(JSON.stringify(body)).not.toMatch(/privat|email|bindingId|budget|<script>/);
  const availability = (body.availability as any[])[0];
  expect(availability).toMatchObject({ ready: false, installationUnknown: true });
  const text = agyStatusLines(availability.agy).join(" ");
  expect(text).toContain("0 Credits");
  expect(text).toContain("Zusatzcredits ausgeschaltet");
  expect(text).toContain("Konto und Anmeldung zeigt tybo pruefen");
  expect(text).not.toMatch(/erschöpft|kostenlos|\$/);
  expect(engineAvailabilityText(availability)).not.toMatch(/im Terminal anmelden|nicht angemeldet/);
});

test("fehlende Credits, Budget und Messalter bleiben unbekannt, Status-API entfernt fremde Felder", () => {
  const agy = { auth: "account", released: false, email: "synthetisch", plan_tier: "synthetisch", creditsRemaining: null } as const;
  const view = statusEngine({ engine: "agy", label: "Google Antigravity", installed: true, loggedIn: false, agy });
  expect(JSON.stringify(view)).not.toMatch(/synthetisch|plan_tier|email/);
  expect(agyStatusLines(view.agy).join(" ")).toContain("Guthaben: unbekannt");
  expect(engineUsageText({ id: "scoped:neon:300", state: "unknown", source: "unknown" }, "UTC", Date.now())).toContain("Messalter unbekannt");
  expect(agyStatusLines(cleanAgyStatus({ auth: "apiKey", released: false })).join(" ")).toContain("Restbudget unbekannt");
  const key = cleanAgyStatus({ auth: "apiKey", released: false, budget: { agyUsd: 4.3, globalUsd: 7.3, runUsd: 0.5 }, creditsRemaining: 0 });
  expect(agyStatusLines(key).join(" ")).toContain("agy 4,30 $");
  expect(key).not.toHaveProperty("creditsRemaining");
});
