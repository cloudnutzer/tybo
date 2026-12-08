import { afterAll, expect, test } from "bun:test";
import { readFile, readdir, writeFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { modelsStep, MODEL_FIELDS } from "../src/setup/steps/models";
import { existingFieldValues } from "../src/setup/steps";
import { resolveValues } from "../src/setup/model";
import { resolveAgyAuth, withAgyAuth } from "../src/lib/engines/agy-auth";
import { AGY_ACCOUNT_NOTICE, agyAccountConsentState, agyAccountNoticeState, getAgyAccessStatus } from "../src/lib/engines/agy-access";
import { collectReport, formatReport } from "../src/setup/checks/report";
import { engineCheck } from "../src/setup/checks/engine";
import { rightsCheck } from "../src/setup/checks/rights";
import { engineToolChecks } from "../src/setup/checks/engine-tools";
import { cleanup, makeCtx } from "./setup-fixture";
import { runWith } from "./setup-terminal-fixture";

afterAll(cleanup);
const key = "synthetischer-gemini-schluessel-859";
const ctxFor = (env = "") => makeCtx({ env, overrides: { uid: 4242 } });

test("Terminal: beide Quellen vor der Zustimmung, keine erneute Risikofrage bei derselben Bindung", async () => {
  const ctx = await ctxFor(`GEMINI_API_KEY=${key}\n`);
  for (const first of [true, false]) {
    const asked: string[] = [];
    const result = await runWith({ mode: "step", step: "modelle" }, ctx, { ask: async question => {
      asked.push(question);
      if (asked.length > 20) throw new Error("Unerwartete Wiederholung");
      if (first && question.startsWith("agy: Anmeldeart")) return "account";
      if (first && question.startsWith("agy: lokale Solladresse")) return "pilot@example.invalid";
      if (question.startsWith("Kontomodus nur für deinen eigenen tybo")) return "j";
      return "";
    } });
    expect(result.code).toBe(0);
    expect(asked.filter(q => q.startsWith("Kontomodus nur für deinen eigenen tybo"))).toHaveLength(first ? 1 : 0);
    if (first) for (const url of [AGY_ACCOUNT_NOTICE.faq, AGY_ACCOUNT_NOTICE.terms]) expect(result.out).toContain(url);
    expect(result.out).not.toContain(key);
  }
  expect(ctx.run.calls).toEqual([]);
});

test("Konto mit gemeinsamem Schlüssel: Einstellung erlaubt, kein Schlüssel am agy-Prozess", async () => {
  const ctx = await ctxFor(`GEMINI_API_KEY=${key}\n`);
  const values = { AGY_AUTH: "account", AGY_ACCOUNT_EMAIL: "pilot@example.invalid", AGY_ACCOUNT_CONSENT: "true" };
  const tested = await modelsStep.test!(values, ctx);
  expect(tested.ok).toBe(true);
  expect(JSON.stringify(tested)).toContain("bleibt für Suche und Sprache");
  expect(JSON.stringify(tested)).not.toMatch(/Abrechnung nach Verbrauch|Tokenrechnung|US-Dollar/);
  expect((await modelsStep.apply!(values, ctx)).ok).toBe(true);
  const stored = await readFile(ctx.envPath, "utf8");
  expect(stored).toContain(`GEMINI_API_KEY=${key}`);
  expect(stored).toContain("AGY_AUTH=account");
  expect(stored).not.toContain("CONSENT");
  expect(withAgyAuth({ GEMINI_API_KEY: key, TYBO_SUBPROCESS_ENV_ALLOW: "GEMINI_API_KEY" },
    resolveAgyAuth({ ...values, HOME: ctx.home, GEMINI_API_KEY: key }, ctx.uid))).not.toHaveProperty("GEMINI_API_KEY");
  expect(JSON.stringify(await modelsStep.status(ctx))).not.toContain(key);
  expect(await readdir(join(ctx.home, ".gemini")).catch(() => [])).toEqual([]);
  expect(ctx.run.calls).toEqual([]);
  expect(ctx.providers.calls.map(call => call.method)).toEqual(["engineCheck"]);
});

test("keine Vorauswahl, keine Schlüsselkopie und agy bleibt als Motor unzugänglich", async () => {
  const ctx = await ctxFor(`GEMINI_API_KEY=${key}\n`);
  expect(resolveValues(MODEL_FIELDS, {}, {})).not.toHaveProperty("AGY_AUTH");
  expect(await modelsStep.savedValues!(ctx)).not.toHaveProperty("AGY_AUTH");
  expect(await existingFieldValues(modelsStep, ctx)).not.toHaveProperty("AGY_AUTH");
  expect(MODEL_FIELDS.some(f => f.name === "GEMINI_API_KEY")).toBe(false);
  expect(MODEL_FIELDS.find(f => f.name === "TYBO_ENGINE")!.choices!.some(c => c.value === "agy")).toBe(false);
  expect(JSON.stringify(await modelsStep.status(ctx))).toContain("Gültigkeit nicht geprüft");
  expect((await modelsStep.apply!({ TYBO_ENGINE: "agy" }, ctx)).ok).toBe(false);
});

test("gespeicherte ungültige Anmeldeart wird nie zurückgegeben oder still abgeleitet", async () => {
  const sentinel = "synthetischer-ungueltiger-wert";
  const ctx = await ctxFor(`AGY_AUTH=${sentinel}\nGEMINI_API_KEY=${key}\n`);
  for (const result of [await modelsStep.status(ctx), await modelsStep.savedValues!(ctx), await existingFieldValues(modelsStep, ctx),
    await modelsStep.test!({}, ctx), await modelsStep.apply!({}, ctx)]) expect(JSON.stringify(result)).not.toContain(sentinel);
  expect((await modelsStep.test!({}, ctx)).message).toContain("ungültig");
  expect((await modelsStep.apply!({ AGY_AUTH: "apiKey" }, ctx)).ok).toBe(true);
});

test("Konto-Risiko muss ausdrücklich bestätigt werden; Ablehnung schreibt nichts", async () => {
  const ctx = await ctxFor(`GEMINI_API_KEY=${key}\n`);
  const before = await readFile(ctx.envPath, "utf8");
  for (const consent of [undefined, "false"]) {
    expect((await modelsStep.apply!({ AGY_AUTH: "account", ...(consent ? { AGY_ACCOUNT_CONSENT: consent } : {}) }, ctx)).ok).toBe(false);
    expect(await readFile(ctx.envPath, "utf8")).toBe(before);
  }
});

test("Zustimmung bleibt je Bindung/Fassung erhalten und verbraucht nie den Erststarthinweis", async () => {
  const ctx = await ctxFor();
  const values = { AGY_AUTH: "account", AGY_ACCOUNT_EMAIL: "pilot@example.invalid", AGY_ACCOUNT_CONSENT: "true" };
  const auth = resolveAgyAuth({ ...values, HOME: ctx.home }, ctx.uid);
  const directory = join(ctx.root, "data", "agy-account-consent");
  expect((await modelsStep.apply!(values, ctx)).ok).toBe(true);
  expect(agyAccountConsentState(auth.bindingId, undefined, directory)).toBe("accepted");
  expect(agyAccountConsentState(auth.bindingId, "neue-fassung", directory)).toBe("missing");
  const path = join(directory, (await readdir(directory))[0]);
  expect((await stat(path)).mode & 0o777).toBe(0o600);
  const content = await readFile(path, "utf8");
  expect(content).not.toContain(values.AGY_ACCOUNT_EMAIL);
  expect(content).not.toContain(ctx.home);
  const confirmation = modelsStep.describeFields!(ctx).find(f => f.name === "AGY_ACCOUNT_CONSENT")!;
  expect(confirmation.visible!(values)).toBe(false);
  expect(confirmation.visible!({ ...values, AGY_ACCOUNT_EMAIL: "other@example.invalid" })).toBe(true);
  expect(modelsStep.describeFields!({ ...ctx, uid: 4243 }).find(f => f.name === "AGY_ACCOUNT_CONSENT")!.visible!(values)).toBe(true);
  expect(modelsStep.describeFields!({ ...ctx, home: join(ctx.root, "anderes-heim") }).find(f => f.name === "AGY_ACCOUNT_CONSENT")!.visible!(values)).toBe(true);
  expect((await modelsStep.apply!({}, ctx)).ok).toBe(true);
  expect(await readFile(path, "utf8")).toBe(content);
  const noticeDirectory = join(ctx.root, "data", "agy-account-notices");
  expect(agyAccountNoticeState(auth.bindingId, undefined, noticeDirectory)).toBe("missing");
  // Lokal startbereit; die Zustimmung verbraucht den Erststart-Hinweis nicht.
  expect(getAgyAccessStatus({ ...values, HOME: ctx.home }, ctx.root, { uid: ctx.uid, noticeDirectory,
    accessDirectory: join(ctx.root, "data", "agy-access") })).toMatchObject({ ready: true, noticeState: "missing" });
  await writeFile(path, "kaputt");
  expect((await modelsStep.apply!({ AGY_ACCOUNT_CONSENT: "true" }, ctx)).ok).toBe(false);
  expect(await readFile(path, "utf8")).toBe("kaputt");
});

test("gesamter Bericht: genau ein Konto-Hinweis, auch bei agy als Standard und bei Wiederholung", async () => {
  const ctx = await ctxFor("AGY_AUTH=account\nAGY_ACCOUNT_EMAIL=pilot@example.invalid\nWEB_ENABLED=true\nWEB_PASSWORD=synthetisches-passwort-859\n");
  await writeFile(ctx.settingsPath, JSON.stringify({ engine: { default: "agy" } }));
  const tools = { inventory: () => ({ mcp: [], skills: [], notes: "off" as const, state: "ok" as const }),
    gaps: () => ({ mcp: [], skills: [], hints: [], notes: false, plugins: null, fixed: [] }) };
  const specials = [engineCheck, rightsCheck, ...engineToolChecks({ snapshot: () => tools, ready: async () => false })];
  for (let i = 0; i < 2; i++) {
    const report = await collectReport({ ctx, steps: [modelsStep], specials });
    const text = formatReport(report).join("\n");
    expect(text.split(AGY_ACCOUNT_NOTICE.faq)).toHaveLength(2);
    expect(text.split(AGY_ACCOUNT_NOTICE.terms)).toHaveLength(2);
  }
  expect(await readdir(join(ctx.root, "data", "agy-account-notices")).catch(() => [])).toEqual([]);
  expect(await readdir(join(ctx.root, "data", "agy-account-consent")).catch(() => [])).toEqual([]);
  expect(ctx.run.calls).toEqual([]);
});
