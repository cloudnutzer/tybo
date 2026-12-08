/** HTTP-Grenze mit echter Settings-Datei und ausdrücklich eingereichter Testfreigabe. */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { botSettings, agyWebModels } from "../src/web/bot-settings";
import { setSettingsPath } from "../src/lib/settings";
import { AGY_RELEASE } from "../src/lib/engines/agy-release";
import { topicServer } from "./topic-fixture";
import { createModelCatalog } from "../src/web/models";
import { createDemoModels } from "../src/web/demo";
import type { WebServer } from "../src/web/server";

let dir: string;
let servers: WebServer[] = [];
let saved: Record<string, string | undefined>;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "web-agy-settings-"));
  setSettingsPath(join(dir, "settings.json"));
  saved = { AGY_AUTH: process.env.AGY_AUTH, GEMINI_API_KEY: process.env.GEMINI_API_KEY };
  Object.assign(process.env, { AGY_AUTH: "apiKey", GEMINI_API_KEY: "synthetischer-testschluessel" });
});
afterEach(async () => {
  for (const server of servers) await server.stop({ graceMs: 50 });
  servers = [];
  setSettingsPath();
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
  rmSync(dir, { recursive: true, force: true });
});
async function serve(released = false) {
  const settings = { ...botSettings, get engineOptions() {
    const options = botSettings.engineOptions!;
    return { ...options, agy: { ...options.agy!, released } };
  } };
  const models = createModelCatalog({ agy: agyWebModels, fetch: async () => Response.json({ data: [], models: [] }) });
  const ctx = await topicServer(join(dir, `http-${servers.length}`), servers, null, { settings, models });
  return ctx;
}

test("agy bleibt mit Testfreigabe als Standard, Agent und Ersatzstufe nach Neuladen gespeichert", async () => {
  const first = await serve(true);
  const patch = { engine: { default: "agy", agy: { model: "gemini-4-neon", effort: "medium" }, backups: [{ engine: "codex" }, { engine: "agy" }] },
    agents: { research: { engine: "agy" } } };
  const result = await first.api("/api/settings", "PATCH", patch);
  expect(result.status).toBe(200);
  expect(JSON.parse(readFileSync(join(dir, "settings.json"), "utf8"))).toEqual(patch);
  await first.server.stop({ graceMs: 50 });
  const next = await serve(true);
  const body = await (await next.api("/api/settings")).json();
  expect(body.settings).toEqual(patch);
  expect(body.engineOptions.agy).toEqual({ auth: "apiKey", released: true });
  expect(AGY_RELEASE).toEqual({ apiKey: true, account: true });
});

test("ohne Freigabe bleiben alle drei Auswahlwege gesperrt", async () => {
  const ctx = await serve();
  for (const patch of [{ engine: { default: "agy" } }, { agents: { research: { engine: "agy" } } }, { engine: { backups: [{ engine: "agy" }] } }]) {
    const res = await ctx.api("/api/settings", "PATCH", patch);
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain("nicht zur Auswahl freigegeben");
  }
});

test("direkter PATCH lehnt fremde Modelle, Effort, Rechte, Budgets und MCP atomar ab", async () => {
  const ctx = await serve(true);
  for (const agy of [{ model: "gemini-4-hydrogen" }, { model: "fremd" }, { model: "gemini-4-neon-high" }, { effort: "unbegrenzt" }, { effort: "max" },
    { sandbox: "read-only" }, { sandbox: "full" }, { budget: { dailyUsd: 500 } }, { mcp: { enabled: true } }]) {
    const res = await ctx.api("/api/settings", "PATCH", { engine: { default: "agy", agy } });
    expect(res.status).toBe(400);
    expect((await (await ctx.api("/api/settings")).json()).settings).toEqual({});
  }
  // Kontomodus: eigener Katalog ohne Preisgrenze, auch Hydrogen ist wählbar.
  process.env.AGY_AUTH = "account";
  expect(agyWebModels().models.map(m => m.id)).toEqual(["gemini-4-neon", "gemini-4-hydrogen", "gemini-4-carbon", "gemini-4-argon"]);
  expect((await ctx.api("/api/settings", "PATCH", { engine: { default: "agy", agy: { model: "gemini-4-hydrogen" } } })).status).toBe(200);
  process.env.AGY_AUTH = "apiKey";
  expect(agyWebModels().models.map(m => m.id)).toEqual(["gemini-4-neon"]);
});

test("GET-Modellkatalog folgt der Anmeldung ohne Schlüssel, Kontodaten oder alten Cache", async () => {
  const ctx = await serve(true);
  const list = async () => (await (await ctx.api("/api/models")).json()).agy;
  expect((await list()).models.map((m: { id: string }) => m.id)).toEqual(["gemini-4-neon"]);
  process.env.AGY_AUTH = "account";
  expect((await list())).toMatchObject({ auth: "account" });
  expect((await list()).models.map((m: { id: string }) => m.id)).toEqual(["gemini-4-neon", "gemini-4-hydrogen", "gemini-4-carbon", "gemini-4-argon"]);
  process.env.AGY_AUTH = "apiKey";
  process.env.GEMINI_API_KEY = "";
  expect(await list()).toEqual({ auth: "apiKey", models: [] });
  process.env.GEMINI_API_KEY = "synthetischer-anderer-schluessel";
  const key = await list();
  expect(key.models).toHaveLength(1);
  expect((await createDemoModels().list()).agy).toEqual(key);
  expect(JSON.stringify(key)).not.toMatch(/bindingId|cacheKey|schluessel|email|plan_tier/);
});


test("produktive Browser-Freigabe stammt je Anmeldeart aus AGY_RELEASE", () => {
  for (const mode of ["apiKey", "account"] as const) {
    process.env.AGY_AUTH = mode;
    expect(botSettings.engineOptions!.agy).toEqual({ auth: mode, released: AGY_RELEASE[mode] });
  }
  process.env.AGY_AUTH = "ungueltig";
  expect(botSettings.engineOptions!.agy).toEqual({ auth: null, released: false });
});
