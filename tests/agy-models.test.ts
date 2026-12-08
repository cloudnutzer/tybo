import { afterEach, expect, test } from "bun:test";
import { createAgyModelCatalog, requireAgyModel } from "../src/lib/engines/agy-models";
import { captureAgyStartContext, createAgyEngine, prepareAgyStart } from "../src/lib/engines/agy";
import { currentAgyUsageBinding } from "../src/lib/engines/agy-auth";
import { settingsSchema } from "../src/lib/settings";
import snapshot from "./fixtures/agy-models.json";
import { ag, enableAgyRun, installAgyFake, type AgyFake } from "./agy-fixture";

const env = { HOME: "/fake/home", GEMINI_API_KEY: "synthetischer-schluessel", AGY_ACCOUNT_EMAIL: "pilot@example.test" };
let fake: AgyFake | undefined;
afterEach(() => { fake?.restore(); fake = undefined; });

test("Katalog verwirft fremde Anmeldung und Bindung, ohne lokale Rohwerte", () => {
  const catalog = createAgyModelCatalog();
  const first = catalog(env);
  expect(catalog(env)).toBe(first);
  expect(first.models.map(model => model.id)).toContain("gemini-4-neon");
  const account = catalog({ ...env, AGY_AUTH: "account" });
  // Eigener Kontokatalog mit denselben Namen und Stufen, nie dasselbe Objekt wie der Schlüsselkatalog.
  expect(account.auth).toBe("account");
  expect(account.models).toEqual(first.models);
  expect(account.models).not.toBe(first.models);
  expect(account.bindingId).not.toBe(first.bindingId);
  expect(catalog(env)).not.toBe(first);
  for (const change of [{ GEMINI_API_KEY: "anderer-testschluessel" }, { AGY_ACCOUNT_EMAIL: "second@example.test" }, { HOME: "/fake/other" }]) {
    expect(catalog({ ...env, ...change }).cacheKey).not.toBe(first.cacheKey);
  }
  expect(catalog({ ...env, AGY_AUTH: "ungueltig" }).models).toEqual([]);
  for (const value of Object.values(env)) expect(JSON.stringify(first)).not.toContain(value);
});

test("Stufenwahl kann keine andere Anmeldeart oder Kontobindung starten", () => {
  const request = { cwd: "/fake/project", agyBinding: currentAgyUsageBinding(env)! };
  expect(captureAgyStartContext(request, env).auth.mode).toBe("apiKey");
  for (const change of [{ AGY_AUTH: "account" }, { AGY_ACCOUNT_EMAIL: "second@example.test" }, { HOME: "/fake/other" }]) {
    expect(() => captureAgyStartContext(request, { ...env, ...change })).toThrow("Anmeldung seit der Motorwahl geändert");
  }
});

test("Agent und Ersatzstufe erlauben keine Anmeldewahl oder Konto-Rotation", () => {
  for (const extra of [{ auth: "account" }, { accountEmail: "pilot@example.test" }, { apiKey: "testwert" }, { agy: { auth: "account" } }]) {
    expect(settingsSchema.safeParse({ agents: { general: { engine: "agy", ...extra } } }).success).toBe(false);
    expect(settingsSchema.safeParse({ engine: { backups: [{ engine: "agy", ...extra }] } }).success).toBe(false);
  }
});

test("anonymisierter Probe-Snapshot belegt genau die katalogisierten Effort-Stufen", () => {
  const catalog = createAgyModelCatalog()(env);
  expect(catalog.models.flatMap(model => model.efforts.map(effort => `${model.id}-${effort}`)).sort()).toEqual([...snapshot].sort());
  for (const model of catalog.models) for (const effort of model.efforts) {
    if (model.id === "gemini-4-neon") expect(requireAgyModel({ model: model.id, effort }, catalog)).toEqual({ model: model.id, effort });
    else expect(() => requireAgyModel({ model: model.id, effort }, catalog)).toThrow("ohne Preisfreigabe");
  }
});

for (const [model, effort, message] of [
  [undefined, "medium", "ausdrückliches Modell"], ["gemini-4-neon-high", "high", "Basisname"],
  ["unbekannt", "low", "nicht im Katalog"], ["gemini-4-neon", "max", "Effort"],
  ["gemini-4-carbon", "xhigh", "Effort"], ["gemini-4-argon", "xhigh", "Effort"],
  ["gemini-4-hydrogen", "high", "ohne Preisfreigabe"], ["gemini-4-carbon", "high", "ohne Preisfreigabe"],
  ["gemini-4-argon", "high", "ohne Preisfreigabe"],
] as const) test(`ungültige Kombination endet bei direktem engine.run vor Spawn: ${model}/${effort}`, async () => {
  fake = installAgyFake({ env }); enableAgyRun(fake);
  const request = { prompt: "Test", cwd: "/fake/project", timeoutMs: 1000, model, effort, streaming: false };
  expect(() => prepareAgyStart(request, env)).toThrow(message);
  for (const streaming of [false, true]) expect(await createAgyEngine().run({ ...request, streaming }))
    .toMatchObject({ isError: true, text: expect.stringContaining(message) });
  expect(fake.modelSpawns).toHaveLength(0);
});

test("Kontostart nutzt den eigenen Katalog ohne Preisgrenze; apiKey bleibt auf das bepreiste Modell begrenzt", async () => {
  fake = installAgyFake({ env }); enableAgyRun(fake, { auth: "account", billing: "subscription" });
  fake.runtime.modelCatalog = undefined;
  fake.next({ events: ag.reply("Abo-Antwort") });
  expect(await createAgyEngine().run({ prompt: "Test", cwd: "/fake/project", timeoutMs: 1000, model: "gemini-4-carbon", streaming: false }))
    .toMatchObject({ isError: false, text: "Abo-Antwort" });
  expect(fake.modelSpawns).toHaveLength(1);
  const accountCatalog = createAgyModelCatalog()({ ...env, AGY_AUTH: "account" });
  expect(requireAgyModel({ model: "gemini-4-carbon" }, accountCatalog)).toEqual({ model: "gemini-4-carbon", effort: "medium" });
  expect(() => requireAgyModel({ model: "gemini-4-carbon" }, createAgyModelCatalog()(env))).toThrow("ohne Preisfreigabe");
});

for (const effort of [undefined, "low", "medium", "high", "xhigh"]) test(`CLI erhält genau einen Basisnamen und ausdrücklichen Effort ${effort ?? "medium"}`, async () => {
  fake = installAgyFake({ env }); enableAgyRun(fake);
  fake.runtime.adapter!.prepare = prepareAgyStart;
  fake.next({ events: ag.reply("Antwort") });
  expect(await createAgyEngine().run({ prompt: "Test", cwd: "/fake/project", timeoutMs: 1000, model: "gemini-4-neon", effort, streaming: false }))
    .toMatchObject({ isError: false, text: "Antwort" });
  const args = fake.modelSpawns[0].cmd;
  expect(args.filter(value => value === "--model")).toHaveLength(1);
  expect(args[args.indexOf("--model") + 1]).toBe("gemini-4-neon");
  expect(args.filter(value => value === "--effort")).toHaveLength(1);
  expect(args[args.indexOf("--effort") + 1]).toBe(effort ?? "medium");
});
