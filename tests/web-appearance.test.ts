// Farbpalette des Nutzers (Issue #1055): Speicher und GET/PUT /api/appearance
// am echten Server, dazu der Reiter „Farben“ (settings.js mit DOM-Attrappe):
// Radiogruppe, sofortige Wirkung, Speichern beim Server, Rücknahme bei Fehler.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { APPEARANCE_FILE, AppearanceStore, PALETTE_IDS, isPaletteChoice } from "../src/web/appearance";
import { createWebServer, type WebServer } from "../src/web/server";

const publicDir = resolve(import.meta.dir, "..", "src", "web", "public");
const themeSource = await readFile(join(publicDir, "theme.js"), "utf8");
const settingsSource = await readFile(join(publicDir, "settings.js"), "utf8");
const PASSWORD = "test-passwort-lang";
/** Nach dem Ende der Saison: Automatisch ist Standard */
const AFTER_SEASON = Date.UTC(2027, 1, 1, 12, 0, 0);

let dir: string;
let server: WebServer;
let cookie: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "tybo-web-appearance-"));
  server = await createWebServer(
    { host: "127.0.0.1", port: 0, password: PASSWORD, allowedHosts: [] },
    { sessionFile: join(dir, "web-sessions.json"), dataDir: join(dir, "web"), log: () => {} },
  );
  const res = await fetch(`${server.url}/api/login`, { method: "POST", headers: { origin: server.url }, body: JSON.stringify({ password: PASSWORD }) });
  expect(res.status).toBe(200);
  cookie = res.headers.get("set-cookie")!.split(";")[0];
});
afterAll(async () => {
  await server.stop();
  await rm(dir, { recursive: true, force: true });
});

function call(method: string, body?: unknown, withCookie = true) {
  return fetch(`${server.url}/api/appearance`, {
    method,
    headers: { origin: server.url, "content-type": "application/json", ...(withCookie ? { cookie } : {}) },
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });
}

/** Kennungen aus theme.js, wie der Browser sie sieht */
function themeIds(): string[] {
  const document = { documentElement: { dataset: {} }, querySelectorAll: () => [], querySelector: () => null };
  const window: Record<string, any> = { localStorage: { getItem: () => null, setItem() {} } };
  new Function("document", "window", "Date", "setTimeout", themeSource)(document, window, Date, undefined);
  return window.WebTheme.palettes.ids();
}

test("Server und theme.js kennen dieselben Paletten in derselben Reihenfolge", () => {
  expect([...PALETTE_IDS] as string[]).toEqual(themeIds());
  expect(isPaletteChoice("auto")).toBe(true);
  expect(isPaletteChoice("poseidon")).toBe(true);
  expect(isPaletteChoice("blau")).toBe(false);
  expect(isPaletteChoice(undefined)).toBe(false);
});

test("ohne Anmeldung: 401, nichts gelesen oder geschrieben", async () => {
  expect((await call("GET", undefined, false)).status).toBe(401);
  expect((await call("PUT", { palette: "poseidon" }, false)).status).toBe(401);
});

test("GET ohne Datei: Automatisch; PUT speichert beim Server, GET liefert die Wahl für jedes Gerät", async () => {
  const first = await call("GET");
  expect(first.status).toBe(200);
  expect(await first.json()).toEqual({ palette: "auto" });
  const put = await call("PUT", { palette: "mitternacht-gold" });
  expect(put.status).toBe(200);
  expect((await put.json()).palette).toBe("mitternacht-gold");
  const again = await (await call("GET")).json();
  expect(again.palette).toBe("mitternacht-gold");
  expect(typeof again.updatedAt).toBe("string");
  const file = JSON.parse(await readFile(join(dir, "web", APPEARANCE_FILE), "utf8"));
  expect(file.palette).toBe("mitternacht-gold");
  expect((await (await call("PUT", { palette: "auto" })).json()).palette).toBe("auto");
  expect((await (await call("GET")).json()).palette).toBe("auto");
});

test("ungültige Anfragen: 400 und nichts geändert; andere Methoden 405", async () => {
  await call("PUT", { palette: "poseidon" });
  for (const body of [{ palette: "blau" }, { palette: 3 }, {}, { palette: "auto", extra: 1 }, "kein json", []]) {
    expect((await call("PUT", body)).status).toBe(400);
  }
  expect((await (await call("GET")).json()).palette).toBe("poseidon");
  const post = await call("POST", { palette: "auto" });
  expect(post.status).toBe(405);
  expect(post.headers.get("allow")).toBe("GET, PUT");
});

test("Speicher: kaputte oder fremde Datei ergibt Automatisch, Schreiben nacheinander", async () => {
  const file = join(dir, "store-test.json");
  const store = new AppearanceStore({ file, now: () => Date.UTC(2026, 11, 9) });
  expect(await store.read()).toEqual({ palette: "auto" });
  await writeFile(file, "{kaputt");
  expect(await store.read()).toEqual({ palette: "auto" });
  await writeFile(file, JSON.stringify({ palette: "lila" }));
  expect(await store.read()).toEqual({ palette: "auto" });
  await Promise.all([store.write("poseidon"), store.write("aubergine"), store.write("kontrast")]);
  expect(await store.read()).toEqual({ palette: "kontrast", updatedAt: "2026-12-09T00:00:00.000Z" });
  await expect(store.write("lila")).rejects.toThrow();
});

// ---------------------------------------------------------------------------
// Reiter „Farben“: echtes settings.js und theme.js mit kleiner DOM-Attrappe
// ---------------------------------------------------------------------------

type FakeNode = { [key: string]: any };

function loadColors(options: { stored?: string; respond?: (body: any) => Promise<{ ok: boolean; status: number; data: any }> } = {}) {
  const stored: Record<string, string> = options.stored ? { "tybo-palette": options.stored } : {};
  const props: Record<string, string> = {};
  const root = { dataset: {} as Record<string, string>, style: { setProperty: (n: string, v: string) => { props[n] = v; }, removeProperty: (n: string) => { delete props[n]; } } };
  const themeDoc = { documentElement: root, querySelectorAll: () => [], querySelector: () => null };
  const win: Record<string, any> = { localStorage: { getItem: (k: string) => stored[k] ?? null, setItem: (k: string, v: string) => { stored[k] = v; } } };
  const DateAt = class extends Date { static now() { return AFTER_SEASON; } } as DateConstructor;
  new Function("document", "window", "Date", "setTimeout", themeSource)(themeDoc, win, DateAt, undefined);
  const doc: any = { activeElement: null };
  function node(tag: string): FakeNode {
    const styleProps: Record<string, string> = {};
    return {
      tagName: tag.toUpperCase(), id: "", children: [], attributes: {}, listeners: {}, textContent: "",
      style: { props: styleProps, setProperty(n: string, v: string) { styleProps[n] = v; } },
      appendChild(child: FakeNode) { this.children.push(child); return child; },
      replaceChildren(...children: FakeNode[]) { this.children = children.flatMap(n => n.fragment ? n.children : [n]); },
      setAttribute(name: string, value: string) { this.attributes[name] = value; },
      getAttribute(name: string) { return this.attributes[name]; },
      addEventListener(type: string, fn: (e: any) => void) { (this.listeners[type] ??= []).push(fn); },
      focus() { doc.activeElement = this; },
    };
  }
  const elements = Object.fromEntries(["settings", "settings-tabs", "settings-notice", "settings-panel"].map(id => [id, node("div")]));
  const all = (n: FakeNode): FakeNode[] => [n, ...n.children.flatMap(all)];
  const nodes = () => Object.values(elements).flatMap(all);
  Object.assign(doc, {
    getElementById: (id: string) => elements[id] || nodes().find(n => n.id === id) || null,
    createDocumentFragment: () => Object.assign(node("fragment"), { fragment: true }),
    createElement: node, createElementNS: (_: string, tag: string) => node(tag),
    querySelector: (selector: string) => nodes().find(n => n.attributes["data-focus-key"] === selector.match(/"([^"\n]+)"/)?.[1]) || null,
  });
  const factory = new Function("document", "window", "createPushSettings", settingsSource + "\nreturn createSettingsView;")(
    doc, { WebTheme: win.WebTheme, TYBO_BRAND: { name: "tybo" } }, undefined,
  );
  const puts: any[] = [];
  const pending: Array<() => void> = [];
  const handle = factory({
    api: (method: string, path: string, body: any) => {
      if (method === "PUT" && path === "/api/appearance") {
        puts.push(body);
        if (options.respond) return options.respond(body);
        return Promise.resolve({ ok: true, status: 200, data: { palette: body.palette } });
      }
      return new Promise(() => {});
    },
    logout() {}, agentLabel: (name: string) => name, setTimeout: () => 1, clearTimeout() {}, now: () => AFTER_SEASON,
  });
  handle.show("farben");
  const card = (id: string) => doc.getElementById("palette-" + id);
  const checked = () => doc.getElementById("palette-switch").children.filter((n: FakeNode) => n.attributes["aria-checked"] === "true").map((n: FakeNode) => n.id);
  const click = (id: string) => { for (const fn of card(id).listeners.click ?? []) fn({}); };
  const key = (id: string, k: string) => { for (const fn of card(id).listeners.keydown ?? []) fn({ key: k, preventDefault() {} }); };
  const settle = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };
  return { handle, doc, root, props, stored, puts, pending, card, checked, click, key, settle, nodes, palettes: win.WebTheme.palettes };
}

test("Reiter „Farben“: benannte Radiogruppe mit Automatisch und neun Paletten, genau ein Tab-Stopp", () => {
  const c = loadColors();
  const group = c.doc.getElementById("palette-switch");
  expect(group.attributes.role).toBe("radiogroup");
  expect(group.attributes["aria-label"]).toBe("Farbpalette");
  expect(group.children.map((n: FakeNode) => n.id)).toEqual(["palette-auto", ...PALETTE_IDS.map(id => "palette-" + id)]);
  for (const b of group.children) {
    expect(b.attributes.role).toBe("radio");
    // Farbtupfer sind Schmuck, der Name trägt die Bedeutung
    expect(b.children[0].attributes["aria-hidden"]).toBe("true");
    expect(b.children[0].children).toHaveLength(3);
    for (const dot of b.children[0].children) expect(dot.style.props["--swatch"]).toMatch(/^#[0-9a-f]{6}$/i);
  }
  expect(c.checked()).toEqual(["palette-auto"]);
  expect(group.children.filter((n: FakeNode) => n.attributes.tabindex === "0").map((n: FakeNode) => n.id)).toEqual(["palette-auto"]);
  expect(c.card("auto").children[1].children[0].textContent).toBe("Automatisch");
  expect(c.card("nachtgruen").children[1].children[0].textContent).toBe("Nachtgrün");
});

test("Klick wirkt sofort und speichert beim Server", async () => {
  const c = loadColors();
  c.click("poseidon");
  // Sofort, noch bevor der Server antwortet
  expect(c.root.dataset.palette).toBe("poseidon");
  expect(c.props["--bg"]).toBe(c.palettes.values("poseidon").light["--bg"]);
  expect(c.stored["tybo-palette"]).toBe("poseidon");
  expect(c.checked()).toEqual(["palette-poseidon"]);
  expect(c.puts).toEqual([{ palette: "poseidon" }]);
  await c.settle();
  expect(c.nodes().some(n => n.attributes.role === "status" && n.textContent.startsWith("Gespeichert"))).toBe(true);
});

test("Pfeiltasten wählen reihum, Pos1/Ende an den Rand, Fokus folgt", async () => {
  const c = loadColors({ stored: "kontrast" });
  c.key("kontrast", "ArrowRight");
  await c.settle();
  expect(c.checked()).toEqual(["palette-auto"]);
  expect(c.doc.activeElement.id).toBe("palette-auto");
  c.key("auto", "End");
  await c.settle();
  expect(c.checked()).toEqual(["palette-kontrast"]);
  c.key("kontrast", "Home");
  await c.settle();
  expect(c.palettes.choice()).toBe("auto");
  expect(c.puts.map(p => p.palette)).toEqual(["auto", "kontrast", "auto"]);
});

test("Server lehnt ab oder ist weg: bisherige Palette gilt wieder, Meldung als Alarm", async () => {
  for (const respond of [
    () => Promise.resolve({ ok: false, status: 500, data: { error: "Farben konnten nicht gespeichert werden" } }),
    () => Promise.reject(new Error("Offline")),
  ]) {
    const c = loadColors({ stored: "aubergine", respond });
    c.click("poseidon");
    expect(c.root.dataset.palette).toBe("poseidon");
    await c.settle();
    expect(c.palettes.choice()).toBe("aubergine");
    expect(c.root.dataset.palette).toBe("aubergine");
    expect(c.checked()).toEqual(["palette-aubergine"]);
    expect(c.nodes().some(n => n.attributes.role === "alert" && /nicht gespeichert/i.test(n.textContent))).toBe(true);
  }
});

test("nur die jüngste Wahl zählt; während des Speicherns hält theme.js den Abgleich an", async () => {
  const resolvers: Array<(v: any) => void> = [];
  const c = loadColors({ respond: () => new Promise(r => resolvers.push(r)) });
  c.click("orchidee");
  c.click("nachtgruen");
  expect(c.palettes.held()).toBe(true);
  expect(c.handle.hasUnsavedChanges()).toBe(true);
  // Die ältere Antwort (Fehler) kommt zuletzt und ändert nichts
  resolvers[1]({ ok: true, status: 200, data: { palette: "nachtgruen" } });
  await c.settle();
  resolvers[0]({ ok: false, status: 500, data: null });
  await c.settle();
  expect(c.palettes.choice()).toBe("nachtgruen");
  expect(c.palettes.held()).toBe(false);
  expect(c.handle.hasUnsavedChanges()).toBe(false);
});

test("anderes Gerät hat geändert (Abgleich in theme.js): offener Reiter zeichnet neu", () => {
  const c = loadColors();
  c.palettes.choose("tybo-orange", "remote");
  expect(c.checked()).toEqual(["palette-tybo-orange"]);
});

// ---------------------------------------------------------------------------
// Abgleich in theme.js: beim Laden und beim Sichtbarwerden
// ---------------------------------------------------------------------------

function loadSync(options: { stored?: string; pathname?: string } = {}) {
  const stored: Record<string, string> = options.stored ? { "tybo-palette": options.stored } : {};
  const root = { dataset: {} as Record<string, string> };
  const listeners: Record<string, Array<() => void>> = {};
  const document = {
    documentElement: root, visibilityState: "visible", querySelectorAll: () => [], querySelector: () => null,
    addEventListener(type: string, fn: () => void) { (listeners[type] ??= []).push(fn); },
  };
  const server = { palette: "auto" as string | null, status: 200, calls: 0, hold: null as Promise<void> | null };
  const fetch = async (path: string) => {
    server.calls++;
    expect(path).toBe("/api/appearance");
    if (server.hold) await server.hold;
    if (server.status !== 200) return Response.json({ error: "x" }, { status: server.status });
    return Response.json({ palette: server.palette });
  };
  const win: Record<string, any> = {
    localStorage: { getItem: (k: string) => stored[k] ?? null, setItem: (k: string, v: string) => { stored[k] = v; } },
    fetch, location: { pathname: options.pathname ?? "/" },
  };
  const DateAt = class extends Date { static now() { return AFTER_SEASON; } } as DateConstructor;
  new Function("document", "window", "Date", "setTimeout", themeSource)(document, win, DateAt, undefined);
  const fire = (type: string) => { for (const fn of listeners[type] ?? []) fn(); };
  const settle = async () => { for (let i = 0; i < 10; i++) await Bun.sleep(0); };
  return { server, root, stored, document, fire, settle, palettes: win.WebTheme.palettes };
}

test("Abgleich: Laden übernimmt die Wahl vom Server, Sichtbarwerden die Änderung eines anderen Geräts", async () => {
  const t = loadSync();
  t.server.palette = "poseidon";
  t.fire("DOMContentLoaded");
  await t.settle();
  expect(t.root.dataset.palette).toBe("poseidon");
  expect(t.stored["tybo-palette"]).toBe("poseidon");
  t.server.palette = "nachtgruen";
  t.document.visibilityState = "hidden";
  t.fire("visibilitychange");
  await t.settle();
  expect(t.root.dataset.palette).toBe("poseidon");
  t.document.visibilityState = "visible";
  t.fire("visibilitychange");
  await t.settle();
  expect(t.root.dataset.palette).toBe("nachtgruen");
});

test("Abgleich: Fehler, ältere Server und die Anmeldeseite lassen die lokale Wahl stehen", async () => {
  for (const status of [404, 401, 500]) {
    const t = loadSync({ stored: "aubergine" });
    t.server.status = status;
    t.fire("DOMContentLoaded");
    await t.settle();
    expect(t.root.dataset.palette).toBe("aubergine");
  }
  const login = loadSync({ stored: "aubergine", pathname: "/login" });
  login.fire("DOMContentLoaded");
  await login.settle();
  expect(login.server.calls).toBe(0);
});

test("Abgleich: eine lokale Wahl während der Anfrage gewinnt über die ältere Antwort", async () => {
  const t = loadSync();
  let release!: () => void;
  t.server.hold = new Promise(r => { release = r; });
  t.server.palette = "kontrast";
  t.fire("DOMContentLoaded");
  await t.settle();
  t.palettes.choose("poseidon");
  release();
  await t.settle();
  expect(t.palettes.choice()).toBe("poseidon");
  // Während gespeichert wird (hold), übernimmt der Abgleich nichts
  t.server.hold = null;
  const free = t.palettes.hold();
  t.fire("visibilitychange");
  await t.settle();
  expect(t.palettes.choice()).toBe("poseidon");
  free();
  t.fire("visibilitychange");
  await t.settle();
  expect(t.palettes.choice()).toBe("kontrast");
});
