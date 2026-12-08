/** Echte Gesprächsvorschau bis zu den Textfunktionen von Pille und Menü. */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createBotEngines } from "../src/web/bot-engines";
import { resolveAgyAuth, agyAuthCacheKey } from "../src/lib/engines/agy-auth";
import { AGY_SELECTION_BLOCKED } from "../src/lib/engines/agy-release";
import type { Settings } from "../src/lib/settings";
import { TYBO_BRAND } from "./brand-fixture";

const appJs = readFileSync(new URL("../src/web/public/app.js", import.meta.url), "utf8");
const browser = new Function("document", "window", `${appJs}\nreturn { enginePillText, engineMenuView };`)({ getElementById: () => null }, { TYBO_BRAND });

for (const released of [false, true]) test(`Gespräch geht vor Agent, gesperrter Agentenmotor bleibt sichtbar; Freigabe=${released}`, async () => {
  const env = { AGY_AUTH: "apiKey", HOME: "/synthetisch", GEMINI_API_KEY: "synthetischer-schluessel" };
  const settings: Settings = { agents: { research: { engine: "agy" } }, engine: { default: "codex", backups: [{ engine: "claude" }],
    topics: { "topic:-100:443": "api" }, agy: { model: "gemini-4-neon", effort: "medium" } } };
  const port = createBotEngines({ userId: "1", groupId: () => "-100", agentForTopic: () => "research",
    choice: { getSettings: () => settings, env: () => env, agyRelease: { apiKey: released, account: false } },
    inspect: async engine => ({ engine, checked: true, installed: true, loggedIn: true,
      ...(engine === "agy" ? { agy: { auth: resolveAgyAuth(env), cacheKey: agyAuthCacheKey(env), ready: true, access: { state: "available" } } } : {}) }),
    readState: () => ({ version: 1, blocks: [], counters: [] }),
    readUsage: async () => ({ claude: [], codex: [], opencode: [], api: [], agy: [] }),
  });
  const snapshot = port.conversationSnapshot!([{ id: "topic-443", agent: "research" }, { id: "topic-444", agent: "research" }]);
  expect(snapshot.engines).toEqual({ "topic-443": "api", "topic-444": "agy" });
  const stages = await snapshot.stages;
  const choices = await snapshot.choices!;
  expect(stages["topic-443"]).toMatchObject({ engine: "api", role: "manual" });
  expect(stages["topic-444"]).toMatchObject({ engine: released ? "agy" : "codex", role: released ? "first" : "backup" });
  const menu = browser.engineMenuView({ conversationId: "topic-444", engineStage: stages["topic-444"], engineChoices: choices["topic-444"], overrides: [] });
  const agy = menu.rows.find((r: any) => r.engine === "agy");
  expect(agy).toMatchObject({ label: "Google Antigravity", disabled: !released, paid: true });
  expect(agy.note).toContain("Schlüssel, bezahlt je Verbrauch");
  if (!released) {
    expect(menu.sentence).toContain(AGY_SELECTION_BLOCKED);
    expect(menu.sentence).toContain("Google Antigravity ist nicht bereit");
    expect(agy.note).toContain(AGY_SELECTION_BLOCKED);
    expect(agy.status).not.toMatch(/nicht angemeldet|nicht installiert/);
  }
  expect(browser.enginePillText("agy", "codex", stages["topic-444"])).toBe(released ? "Google Antigravity" : "Codex · springt ein");
  const overridden = browser.engineMenuView({ conversationId: "topic-443", engineStage: stages["topic-443"], engineChoices: choices["topic-443"],
    overrides: [{ conversationId: "topic-443", engine: "api" }] });
  expect(overridden.sentence).toBe("Anthropic API ist für dieses Gespräch gewählt.");
  expect(overridden.rows.find((r: any) => r.engine === "api").checked).toBe(true);
});

test("Kontowahl ist keine bezahlte Stufe, Login oder unbekannte Installation werden nicht erfunden", () => {
  const menu = browser.engineMenuView({ engineChoices: [{ engine: "agy", label: "Google Antigravity", auth: "account", state: "not_ready",
    installed: false, installationUnknown: true }], overrides: [] });
  expect(menu.rows[1]).toMatchObject({ paid: false, disabled: true, status: "nicht bereit; Installation nicht geprüft" });
  expect(menu.rows[1].note).toBe("Google-Konto, Abo-Kontingent");
});

for (const released of [false, true]) test(`WebUI zeigt ungespeichertes agy und prüft es höchstens einmal, Freigabe=${released}`, async () => {
  const env = { AGY_AUTH: "apiKey", HOME: "/synthetisch", GEMINI_API_KEY: "synthetischer-schluessel" };
  const checks: string[] = [];
  const port = createBotEngines({ userId: "1", groupId: () => null, agentForTopic: () => "general",
    choice: { getSettings: () => ({}), env: () => env, agyRelease: { apiKey: released, account: false } },
    inspect: async engine => {
      checks.push(engine);
      return { engine, checked: true, installed: true, loggedIn: true,
        ...(engine === "agy" ? { agy: { auth: resolveAgyAuth(env), cacheKey: agyAuthCacheKey(env), ready: true, access: { state: "available" as const } } } : {}) };
    },
  });
  const snapshot = port.conversationSnapshot!(Array.from({ length: 50 }, (_, i) => ({ id: `web-${i}`, agent: "general" })));
  const choices = await snapshot.choices!;
  expect(Object.keys(choices)).toHaveLength(50);
  for (const entries of Object.values(choices)) {
    const agy = entries.find(entry => entry.engine === "agy");
    expect(agy).toMatchObject({ auth: "apiKey", state: released ? "free" : "not_ready" });
    if (!released) expect(agy).toMatchObject({ message: AGY_SELECTION_BLOCKED, installationUnknown: true });
  }
  expect(checks.filter(engine => engine === "agy")).toHaveLength(released ? 1 : 0);
  expect(new Set(checks).size).toBe(checks.length);
});
