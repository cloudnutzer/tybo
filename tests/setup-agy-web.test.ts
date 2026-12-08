/** Echter Einrichtungsserver mit synthetischem HOME, ohne Anmeldung oder Modellaufruf. */
import { afterAll, afterEach, expect, test } from "bun:test";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { cleanup, makeCtx } from "./setup-fixture";
import { get, login, post, startSetup, type Started } from "./setup-web-fixture";

let server: Started | undefined;
afterEach(async () => { await server?.server.stop(); server = undefined; });
afterAll(cleanup);
const path = "/api/setup/steps/modelle";
const secret = "synthetischer-privater-schluessel-859";
async function start(extra = "") {
  const ctx = await makeCtx({ env: `GEMINI_API_KEY=${secret}\n${extra}`, overrides: { uid: 4242 } });
  server = await startSetup({ ctx });
  return { ctx, s: server, cookie: await login(server) };
}

test("Browser: leere Auswahl, explizite Zustimmung und erneuter Aufruf derselben Kontobindung", async () => {
  const { s, ctx, cookie } = await start();
  const view = async (values: Record<string, string>) => (await post(s, path + "/view", { values }, cookie)).json();
  const initial = await (await get(s, path, cookie)).json();
  const auth = initial.fields.find((f: any) => f.name === "AGY_AUTH");
  expect(auth).toMatchObject({ kind: "choice", set: false });
  expect(auth.default).toBeUndefined();
  expect(initial.fields.some((f: any) => f.name === "GEMINI_API_KEY")).toBe(false);
  const values = { AGY_AUTH: "account", AGY_ACCOUNT_EMAIL: "pilot@example.invalid" };
  const consent = (data: any) => data.fields.find((f: any) => f.name === "AGY_ACCOUNT_CONSENT");
  expect(consent(await view(values))).toMatchObject({ visible: true, set: false, transient: true });
  const before = await readFile(ctx.envPath, "utf8");
  expect((await post(s, path + "/apply", { values }, cookie)).status).toBe(422);
  expect(await readFile(ctx.envPath, "utf8")).toBe(before);
  const response = await post(s, path + "/apply", { values: { ...values, AGY_ACCOUNT_CONSENT: "true" } }, cookie);
  expect(response.status).toBe(200);
  expect((await response.json()).ok).toBe(true);
  expect(consent(await view({})).visible).toBe(false);
  expect(consent(await view({ AGY_ACCOUNT_EMAIL: "other@example.invalid" })).visible).toBe(true);
  const repeated = await post(s, path + "/apply", { values: {} }, cookie);
  expect(repeated.status).toBe(200);
  expect((await repeated.json()).ok).toBe(true);
  for (const action of ["view", "test"]) {
    const text = await (await post(s, path + "/" + action, { values: {} }, cookie)).text();
    expect(text).not.toContain(secret);
    expect(text).not.toContain(values.AGY_ACCOUNT_EMAIL);
  }
  expect(s.logs.join("\n")).not.toContain(secret);
  expect(await readdir(join(ctx.home, ".gemini")).catch(() => [])).toEqual([]);
  expect(ctx.run.calls).toEqual([]);
  expect(ctx.providers.calls.every(call => call.method === "engineCheck")).toBe(true);
});

test.each(["acount", "gemni", "APIKEY"])("Tippfehler %s: Browser meldet ungültig, gibt keinen Rohwert aus und startet keinen Login", async invalid => {
  const { s, ctx, cookie } = await start(`AGY_AUTH=${invalid}\n`);
  const before = await readFile(ctx.envPath, "utf8");
  const metadata = await (await get(s, path, cookie)).text();
  expect(metadata).not.toContain(invalid);
  for (const action of ["test", "apply"]) {
    const result = await (await post(s, path + "/" + action, { values: {} }, cookie)).json();
    expect(result.ok).toBe(false);
    expect(result.message).toContain("ungültig");
    expect(JSON.stringify(result)).not.toContain(invalid);
  }
  expect(await readFile(ctx.envPath, "utf8")).toBe(before);
  expect(ctx.run.calls).toEqual([]);
  expect(ctx.providers.calls).toEqual([]);
});
