/** Issue #569: echte Routen und setup.js mit API/DOM-Attrappen, ohne Port. */
import { afterAll, expect, spyOn, test } from "bun:test";
import { readFile } from "node:fs/promises";
import type { SetupContext } from "../src/setup/context";
import { readSetupEnv } from "../src/setup/context";
import { createSetupServer } from "../src/setup/web-server";
import { checkStep } from "../src/setup/steps";
import { PUBLIC_NETWORK_CONFIRM, webuiStep } from "../src/setup/steps/webui";
import { backupsOf, cleanup, FAKE, makeCtx } from "./setup-fixture";
import { TYBO_BRAND } from "./brand-fixture";

afterAll(cleanup);
const source = await readFile(new URL("../src/setup/public/setup.js", import.meta.url), "utf8");
const saved = `WEB_ENABLED=false\nWEB_PASSWORD=${FAKE.webPassword}\nWEB_HOST=0.0.0.0\n`;

/** Der Server bekommt keinen Socket; nur sein echter Request-Handler wird aufgerufen. */
async function fakeApi(ctx: SetupContext) {
  let handler!: (req: Request, srv: any) => Promise<Response>;
  const serve = spyOn(Bun, "serve").mockImplementation((options: any) => {
    handler = options.fetch;
    return { port: 3199, stop() {} } as any;
  });
  try {
    await createSetupServer({ ctx, port: 3199, code: "ABCDEFGH", steps: [webuiStep, checkStep], supervisor: async () => null, startCommand: "", log() {} });
    expect(serve).toHaveBeenCalledTimes(1);
  } finally {
    serve.mockRestore();
  }
  const origin = "http://127.0.0.1:3199";
  let cookie = "";
  const sent: Array<{ path: string; body: any }> = [];
  const api = async (method: string, path: string, body?: unknown) => {
    sent.push({ path, body });
    const res = await handler(new Request(origin + path, {
      method, headers: { Host: "127.0.0.1:3199", Origin: origin, Cookie: cookie, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }), { requestIP: () => ({ address: "127.0.0.1" }) });
    if (res.headers.has("set-cookie")) cookie = res.headers.get("set-cookie")!.split(";")[0];
    return { ok: res.ok, status: res.status, data: await res.json() as any };
  };
  expect((await api("POST", "/api/setup/code", { code: "ABCDEFGH" })).status).toBe(200);
  return { api, sent };
}

function node(tag = "div"): any {
  return {
    tagName: tag.toUpperCase(), children: [] as any[], attributes: {} as Record<string, string>, listeners: {} as Record<string, Function[]>,
    textContent: "", value: "", checked: false, hidden: false,
    appendChild(child: any) { this.children.push(child); return child; },
    replaceChildren(...children: any[]) { this.children = children; },
    setAttribute(key: string, value: string) { this.attributes[key] = String(value); },
    getAttribute(key: string) { return this.attributes[key] ?? null; },
    addEventListener(type: string, fn: Function) { (this.listeners[type] ??= []).push(fn); },
    async dispatch(type: string) { for (const fn of this.listeners[type] ?? []) await fn({ preventDefault() {} }); },
    focus() {},
  };
}
const all = (n: any): any[] => [n, ...n.children.flatMap(all)];

async function openApp(ctx: SetupContext) {
  const { api, sent } = await fakeApi(ctx);
  const elements: Record<string, any> = {};
  const pending = new Set<Promise<unknown>>();
  const doc = {
    getElementById: (id: string) => elements[id] ??= node(), createElement: node,
    createTextNode: (text: string) => Object.assign(node("#text"), { textContent: text }),
  };
  const trackedApi = (...args: Parameters<typeof api>) => {
    const call = api(...args);
    pending.add(call);
    void call.then(() => pending.delete(call), () => pending.delete(call));
    return call;
  };
  const view = new Function("document", "window", `${source}\nreturn createSetupView;`)(doc, { TYBO_BRAND })({ api: trackedApi });
  await view.start();
  await view.open("webui");
  const nodes = () => all(elements["setup-panel"]);
  const input = (name: string) => nodes().find(n => n.id === "field-" + name);
  const field = (name: string) => nodes().find(n => n.attributes["data-field"] === name);
  const settle = async () => { while (pending.size) await Promise.all([...pending]); };
  return {
    api, sent, input, field, view,
    text: () => nodes().map(n => n.textContent).join("\n"),
    async set(name: string, value: string | boolean) {
      const n = input(name);
      if (typeof value === "boolean") n.checked = value; else n.value = value;
      await n.dispatch(n.type === "text" || n.type === "password" ? "input" : "change");
      await settle();
    },
    async save() {
      await nodes().find(n => n.attributes["data-action"] === "apply").dispatch("click");
      await settle();
    },
  };
}

test("Browser: Kästchen bei gespeichertem Host, ohne Haken abgelehnt, mit Haken gespeichert", async () => {
  const ctx = await makeCtx({ env: saved, overrides: { networkAddresses: () => ["8.8.8.8"] } });
  const app = await openApp(ctx);
  expect(app.input(PUBLIC_NETWORK_CONFIRM).type).toBe("checkbox");
  expect(app.input(PUBLIC_NETWORK_CONFIRM).checked).toBe(false);
  expect(app.field(PUBLIC_NETWORK_CONFIRM).hidden).toBe(true);
  await app.set("WEB_ENABLED", "true");
  expect(app.field(PUBLIC_NETWORK_CONFIRM).hidden).toBe(false);
  expect(app.text()).toContain("nur durch das Passwort geschützt");
  await app.save();
  expect(app.sent.findLast(s => s.path.endsWith("/apply"))?.body.values[PUBLIC_NETWORK_CONFIRM]).toBe("false");
  expect(app.text()).toContain("Bitte ausdrücklich bestätigen");
  expect(await readFile(ctx.envPath, "utf8")).toBe(saved);
  expect(await backupsOf(ctx)).toEqual([]);
  await app.set(PUBLIC_NETWORK_CONFIRM, true);
  await app.save();
  const env = await readSetupEnv(ctx);
  expect(env.WEB_ENABLED).toBe("true");
  expect(env.WEB_HOST).toBe("0.0.0.0");
  expect(env[PUBLIC_NETWORK_CONFIRM]).toBeUndefined();
  expect(app.input(PUBLIC_NETWORK_CONFIRM).checked).toBe(false);
});

test("Browser: Hostwechsel und Neuladen verwerfen die Zustimmung; private Netze brauchen kein Häkchen", async () => {
  const ctx = await makeCtx({ env: saved, overrides: { networkAddresses: () => ["8.8.8.8"] } });
  const app = await openApp(ctx);
  await app.set("WEB_ENABLED", "true");
  await app.set(PUBLIC_NETWORK_CONFIRM, true);
  await app.set("WEB_HOST", "127.0.0.1");
  expect(app.field(PUBLIC_NETWORK_CONFIRM).hidden).toBe(true);
  expect(app.input(PUBLIC_NETWORK_CONFIRM).checked).toBe(false);
  await app.set("WEB_HOST", "0.0.0.0");
  expect(app.field(PUBLIC_NETWORK_CONFIRM).hidden).toBe(false);
  expect(app.input(PUBLIC_NETWORK_CONFIRM).checked).toBe(false);
  await app.set(PUBLIC_NETWORK_CONFIRM, true);
  await app.view.open("webui");
  expect(app.input(PUBLIC_NETWORK_CONFIRM).checked).toBe(false);
  expect(await readFile(ctx.envPath, "utf8")).toBe(saved);

  const local = await makeCtx({ env: saved, overrides: { networkAddresses: () => ["192.168.1.2"] } });
  const privateApp = await openApp(local);
  await privateApp.set("WEB_ENABLED", "true");
  expect(privateApp.field(PUBLIC_NETWORK_CONFIRM).hidden).toBe(true);
  await privateApp.save();
  expect((await readSetupEnv(local)).WEB_ENABLED).toBe("true");
  expect(privateApp.sent.findLast(s => s.path.endsWith("/apply"))?.body.values[PUBLIC_NETWORK_CONFIRM]).toBeUndefined();
});

test("direkte Speicher-API kann fehlende Bestätigung und Lesefehler nicht umgehen", async () => {
  const ctx = await makeCtx({ env: saved, overrides: { networkAddresses: () => ["8.8.8.8"] } });
  const { api } = await fakeApi(ctx);
  for (const values of [{ WEB_ENABLED: "true" }, { WEB_ENABLED: "true", [PUBLIC_NETWORK_CONFIRM]: "false" }]) {
    const res = await api("POST", "/api/setup/steps/webui/apply", { values });
    expect(res.data.ok).toBe(false);
    expect(await readFile(ctx.envPath, "utf8")).toBe(saved);
    expect(await backupsOf(ctx)).toEqual([]);
  }
  ctx.networkAddresses = () => { throw new Error("Lesefehler"); };
  const failing = await fakeApi(ctx);
  const res = await failing.api("POST", "/api/setup/steps/webui/apply", { values: { WEB_ENABLED: "true", [PUBLIC_NETWORK_CONFIRM]: "true" } });
  expect(res.data.ok).toBe(false);
  expect(res.data.message).toContain("Netzadressen ließen sich nicht prüfen");
  expect(await readFile(ctx.envPath, "utf8")).toBe(saved);
});

test("Browser: bei neuer Einrichtung erscheint das Kästchen erst für Heimnetz", async () => {
  const ctx = await makeCtx({ overrides: { networkAddresses: () => ["8.8.8.8"] } });
  const app = await openApp(ctx);
  await app.set("WEB_ENABLED", "true");
  await app.set("WEB_PASSWORD", FAKE.webPassword);
  expect(app.field(PUBLIC_NETWORK_CONFIRM).hidden).toBe(true);
  await app.set("WEB_HOST", "0.0.0.0");
  expect(app.field(PUBLIC_NETWORK_CONFIRM).hidden).toBe(false);
  await app.save();
  expect(await Bun.file(ctx.envPath).exists()).toBe(false);
  expect(await backupsOf(ctx)).toEqual([]);
  await app.set(PUBLIC_NETWORK_CONFIRM, true);
  await app.save();
  expect((await readSetupEnv(ctx)).WEB_HOST).toBe("0.0.0.0");
});
