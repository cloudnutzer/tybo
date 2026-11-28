/** Issue #597: echte Einstellungsdatei und Demo durch dieselbe HTTP-Route, nie Dienste starten. */
import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { proactiveConfig } from "../src/lib/proactive/config";
import { setSettingsPath } from "../src/lib/settings";
import { botSettings, validateSettings } from "../src/web/bot-settings";
import { createDemoSettings, startDemoServer } from "../src/web/demo";
import { applySettingsPatch, type SettingsPort } from "../src/web/settings";
import type { WebServer } from "../src/web/server";
import { topicServer } from "./topic-fixture";

const root = await mkdtemp(join(tmpdir(), "web-proactive-settings-"));
const servers: WebServer[] = [];
let file: string;
let count = 0;
const savedZone = process.env.USER_TIMEZONE;
beforeEach(() => {
  file = join(root, `settings-${++count}.json`);
  setSettingsPath(file);
  process.env.USER_TIMEZONE = "Europe/Berlin";
});
afterEach(async () => {
  for (const server of servers.splice(0)) await server.stop({ graceMs: 50 });
  setSettingsPath();
  if (savedZone === undefined) delete process.env.USER_TIMEZONE;
  else process.env.USER_TIMEZONE = savedZone;
});
afterAll(() => rm(root, { recursive: true, force: true }));

for (const mode of ["Schema", "Demo"] as const) describe(mode, () => {
  let port: SettingsPort;
  beforeEach(() => { port = mode === "Schema" ? botSettings : createDemoSettings({}); });
  async function context() {
    const ctx = await topicServer(root, servers, null, { settings: port });
    return {
      get: async () => (await ctx.api("/api/settings")).json(),
      patch: async (proactive: unknown) => {
        const response = await ctx.api("/api/settings", "PATCH", { proactive });
        return { status: response.status, body: await response.json() };
      },
    };
  }

  test("GET liefert wirksame Standards und Zeitzone ohne Datei anzulegen", async () => {
    const ctx = await context();
    const { effective, inheritedModels } = await ctx.get();
    const config = proactiveConfig({});
    expect(effective.proactive.quietHours).toEqual(config.quietHours);
    expect(effective.proactive.briefing.window).toEqual(config.briefing.window);
    expect(effective.proactive.checkin.times).toEqual(config.checkin.times);
    expect(effective.proactive.checkin.minGapMinutes).toBe(config.checkin.minGapMinutes);
    expect(effective.proactive.timeZone).toBe(mode === "Schema" ? "Europe/Berlin" : "UTC");
    expect(effective.proactive.systemTimeZone).toBeTruthy();
    expect(inheritedModels.proactive).toEqual(effective.proactive);
    expect(existsSync(file)).toBe(false);
  });

  test("speichert 07:30 bis 09:00 samt Ruhezeit, nennt nur den Briefing-Dienst", async () => {
    const ctx = await context();
    const proactive = { quietHours: { from: "21:00", to: "07:30" }, briefing: { enabled: true, window: { from: "07:30", to: "09:00" } } };
    const { status, body } = await ctx.patch(proactive);
    expect(status).toBe(200);
    expect(body.settings.proactive).toEqual(proactive);
    expect(body.proactiveSetup).toEqual(["morning-briefing"]);
    expect(body.restartRequired).toBe(false);
    expect((await ctx.get()).settings.proactive).toEqual(proactive);
    expect(body.inheritedModels.proactive.briefing.window.from).toBe("09:00");
    if (mode === "Schema") expect(JSON.parse(await readFile(file, "utf8"))).toEqual({ proactive });
    else expect(existsSync(file)).toBe(false);
  });

  test("7.30 und gleiche Grenzen: Feldpfad und erlaubtes Format, nichts gespeichert", async () => {
    const ctx = await context();
    const invalid = await ctx.patch({ briefing: { window: { from: "7.30", to: "09:00" } } });
    expect(invalid.status).toBe(400);
    expect(invalid.body.issues).toContainEqual({ path: "proactive.briefing.window.from", message: "Uhrzeit als HH:MM" });
    const same = await ctx.patch({ briefing: { window: { from: "07:30", to: "07:30" } } });
    expect(same.status).toBe(400);
    expect(same.body.issues).toContainEqual({ path: "proactive.briefing.window", message: "Beginn und Ende müssen verschieden sein" });
    expect((await ctx.get()).settings).toEqual({});
    expect(existsSync(file)).toBe(false);
  });

  test("Zeitfenster-PATCH erhält Startzeiten, Mindestabstand und fremde Einstellungen", async () => {
    await port.write({ defaults: { effort: "low" }, proactive: { checkin: { times: ["08:15", "17:45"], minGapMinutes: 120 }, briefing: { enabled: false } } });
    const ctx = await context();
    const { body, status } = await ctx.patch({ checkin: { window: { from: "07:30", to: "09:00" } } });
    expect(status).toBe(200);
    expect(body.settings).toEqual({ defaults: { effort: "low" }, proactive: { briefing: { enabled: false }, checkin: { window: { from: "07:30", to: "09:00" }, times: ["08:15", "17:45"], minGapMinutes: 120 } } });
    expect(body.proactiveSetup).toEqual([]);
  });

  test("ungültiger PATCH erhält den bereits gespeicherten Stand unverändert", async () => {
    const ctx = await context();
    await ctx.patch({ briefing: { window: { from: "07:30", to: "09:00" } }, quietHours: { from: "21:00", to: "07:30" } });
    const before = await ctx.get();
    const disk = existsSync(file) ? await readFile(file, "utf8") : null;
    expect((await ctx.patch({ briefing: { window: { from: "7.30", to: "09:00" } } })).status).toBe(400);
    expect((await ctx.get()).settings).toEqual(before.settings);
    expect(existsSync(file) ? await readFile(file, "utf8") : null).toBe(disk);
  });

  test("An/Aus, Ruhezeit, Fensterende und Check-in-Fenster ohne Dienste-Hinweis", async () => {
    const ctx = await context();
    const { body, status } = await ctx.patch({ briefing: { enabled: false, window: { from: "09:00", to: "13:00" } }, quietHours: { from: "22:00", to: "06:00" }, checkin: { enabled: false, window: { from: "22:00", to: "02:00" }, minGapMinutes: 30 } });
    expect(status).toBe(200);
    expect(body.proactiveSetup).toEqual([]);
    expect(body.effective.proactive.briefing.enabled).toBe(false);
    expect(body.effective.proactive.checkin.window).toEqual({ from: "22:00", to: "02:00" });
  });

  test("nur andere Startzeiten brauchen Einrichtung; Umordnung nicht, Reset schon", async () => {
    const ctx = await context();
    expect((await ctx.patch({ checkin: { times: ["11:00", "15:00"] } })).body.proactiveSetup).toEqual(["smart-checkin"]);
    expect((await ctx.patch({ checkin: { times: ["15:00", "11:00"] } })).body.proactiveSetup).toEqual([]);
    expect((await ctx.patch({ checkin: { times: [] } })).body.effective.proactive.checkin.times).toEqual([]);
    expect((await ctx.patch({ checkin: { times: null } })).body.proactiveSetup).toEqual(["smart-checkin"]);
    expect((await ctx.get()).settings).toEqual({});
  });

  test("null räumt Unterabschnitte auf und erhält andere Felder", async () => {
    const ctx = await context();
    await ctx.patch({ quietHours: { from: "22:00", to: "06:00" }, briefing: { enabled: false }, checkin: { minGapMinutes: 100 } });
    const reset = await ctx.patch({ briefing: { enabled: null } });
    expect(reset.body.settings.proactive.briefing).toBeUndefined();
    expect(reset.body.settings.proactive.checkin.minGapMinutes).toBe(100);
    expect((await ctx.patch({ checkin: null, quietHours: null })).body.settings).toEqual({});
    await ctx.patch({ briefing: { window: { from: "07:30", to: "09:00" } } });
    const all = await ctx.patch(null);
    expect(all.body.settings).toEqual({});
    expect(all.body.proactiveSetup).toEqual(["morning-briefing"]);
  });

  test("ungültige Zeiten, Startlisten, Mindestabstände und unbekannte Felder bleiben ungespeichert", async () => {
    const ctx = await context();
    for (const proactive of [
      { quietHours: { from: "24:00", to: "08:00" } }, { checkin: { window: { from: "07:30:00", to: "09:00" } } },
      { quietHours: { from: "08:00", to: "08:00" } }, { briefing: { window: { from: "07:30" } } },
      { checkin: { times: ["7.30"] } }, { checkin: { times: ["07:30", "07:30"] } },
      { checkin: { times: Array(1441).fill("07:30") } }, { checkin: { minGapMinutes: 0.5 } },
      { checkin: { minGapMinutes: 1441 } }, { checkin: { minGapMinutes: -1 } },
      { briefing: { unknown: true } }, { unknown: {} }, { briefing: { enabled: "aus" } },
    ]) expect((await ctx.patch(proactive)).status).toBe(400);
    expect((await ctx.get()).settings).toEqual({});
    expect(existsSync(file)).toBe(false);
  });
});

test("echtes validateSettings weist 7.30 mit dem vereinbarten Feldpfad ab", () => {
  expect(validateSettings({ proactive: { briefing: { window: { from: "7.30", to: "09:00" } } } })).toEqual({ ok: false, issues: [{ path: "proactive.briefing.window.from", message: "Uhrzeit als HH:MM" }] });
});

test("PATCH verändert den übergebenen Stand nicht", () => {
  const before = { proactive: { checkin: { times: ["10:30"], minGapMinutes: 90 } } };
  const snapshot = structuredClone(before);
  expect(applySettingsPatch(before, { proactive: { checkin: { window: { from: "07:30", to: "09:00" } } } }, []).ok).toBe(true);
  expect(before).toEqual(snapshot);
});

test("web:dev-Demo schreibt weder eine fehlende noch eine vorhandene Einstellungsdatei", async () => {
  const realPath = new URL("../config/settings.json", import.meta.url);
  const realBefore = existsSync(realPath) ? await readFile(realPath, "utf8") : null;
  const demo = await startDemoServer({ host: "127.0.0.1", port: 0, password: "test-passwort-lang", allowedHosts: [] }, { log: () => {} });
  try {
    for (const existing of [false, true]) {
      if (existing) await writeFile(file, '{"defaults":{"effort":"low"}}');
      const before = existing ? await readFile(file, "utf8") : null;
      const res = await fetch(demo.server.url + "/api/settings", {
        method: "PATCH", headers: { origin: demo.server.url, "content-type": "application/json" },
        body: JSON.stringify({ proactive: { briefing: { window: { from: existing ? "08:30" : "07:30", to: "09:00" } } } }),
      });
      expect(res.status).toBe(200);
      expect(existsSync(file) ? await readFile(file, "utf8") : null).toBe(before);
    }
    expect(existsSync(realPath) ? await readFile(realPath, "utf8") : null).toBe(realBefore);
  } finally { await demo.stop(); }
});
