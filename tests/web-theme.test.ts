// Hell/Dunkel-Wahl (Issue #15): theme.js ohne Browser, mit Attrappen für
// document, Meta-Tags und localStorage.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createWebServer, type WebServer } from "../src/web/server";

const publicDir = resolve(import.meta.dir, "..", "src", "web", "public");
const themeSource = await readFile(join(publicDir, "theme.js"), "utf8");

interface FakeMeta {
  attributes: Record<string, string>;
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
}

function meta(attributes: Record<string, string>): FakeMeta {
  return {
    attributes: { ...attributes },
    getAttribute(name) { return this.attributes[name] ?? null; },
    setAttribute(name, value) { this.attributes[name] = value; },
  };
}

/** localStorage-Attrappe; readFails/writeFails lassen get/setItem werfen, blocked schon den Zugriff. */
function fakeStorage(initial: Record<string, string> = {}) {
  const data: Record<string, string> = { ...initial };
  const store = {
    data,
    readFails: false,
    writeFails: false,
    getItem(key: string) {
      if (store.readFails) throw new DOMException("gesperrt", "SecurityError");
      return key in data ? data[key] : null;
    },
    setItem(key: string, value: string) {
      if (store.writeFails) throw new DOMException("voll", "QuotaExceededError");
      data[key] = String(value);
    },
  };
  return store;
}

/** Nach dem Ende der befristeten Palette (tests/web-palette.test.ts): die Standardfarben */
const AFTER_PALETTE = Date.UTC(2027, 0, 16, 12, 0, 0);

/** Date mit fester Uhrzeit für theme.js */
function fixedDate(now: number): DateConstructor {
  return class extends Date {
    static now() { return now; }
  } as DateConstructor;
}

/** Lädt theme.js wie der Browser im <head>: Meta-Tags stehen schon im Dokument. */
function loadTheme(storage: ReturnType<typeof fakeStorage> | "blocked" = fakeStorage(), now = AFTER_PALETTE) {
  const themeColors = [
    meta({ name: "theme-color", content: "#ffffff", media: "(prefers-color-scheme: light)" }),
    meta({ name: "theme-color", content: "#1f2023", media: "(prefers-color-scheme: dark)" }),
  ];
  const colorScheme = meta({ name: "color-scheme", content: "light dark" });
  const root = { dataset: {} as Record<string, string> };
  const document = {
    documentElement: root,
    querySelectorAll(selector: string) {
      return selector === 'meta[name="theme-color"]' ? themeColors : [];
    },
    querySelector(selector: string) {
      return selector === 'meta[name="color-scheme"]' ? colorScheme : null;
    },
  };
  const window: Record<string, any> = {};
  Object.defineProperty(window, "localStorage", {
    get() {
      if (storage === "blocked") throw new DOMException("Zugriff verweigert", "SecurityError");
      return storage;
    },
  });
  new Function("document", "window", "Date", "setTimeout", themeSource)(document, window, fixedDate(now), undefined);
  const colors = () => themeColors.map(m => m.attributes.content);
  return { theme: window.WebTheme, root, colors, colorScheme: () => colorScheme.attributes.content, storage };
}

test("fehlender Wert ergibt System: kein data-theme, Meta-Tags unverändert", () => {
  const t = loadTheme();
  expect("theme" in t.root.dataset).toBe(false);
  expect(t.theme.current()).toBe("system");
  expect(t.colors()).toEqual(["#ffffff", "#1f2023"]);
  expect(t.colorScheme()).toBe("light dark");
});

test("ungültige Werte ergeben System", () => {
  for (const value of ["", "blau", "Dark", "LIGHT", " dark", "null", "undefined", "{}"]) {
    const t = loadTheme(fakeStorage({ "tybo-theme": value }));
    expect("theme" in t.root.dataset).toBe(false);
    expect(t.theme.read()).toBe("system");
  }
});

test('"dark" setzt data-theme="dark" und eine feste theme-color schon beim Laden', () => {
  const t = loadTheme(fakeStorage({ "tybo-theme": "dark" }));
  expect(t.root.dataset.theme).toBe("dark");
  expect(t.colors()).toEqual(["#1f2023", "#1f2023"]);
  expect(t.colorScheme()).toBe("dark");
});

test('"light" setzt data-theme="light" und feste helle theme-color', () => {
  const t = loadTheme(fakeStorage({ "tybo-theme": "light" }));
  expect(t.root.dataset.theme).toBe("light");
  expect(t.colors()).toEqual(["#ffffff", "#ffffff"]);
  expect(t.colorScheme()).toBe("light");
});

test('"system" entfernt das Attribut und stellt beide Media-Varianten wieder her', () => {
  const storage = fakeStorage({ "tybo-theme": "dark" });
  const t = loadTheme(storage);
  expect(t.root.dataset.theme).toBe("dark");
  expect(t.theme.choose("system")).toBe("system");
  expect("theme" in t.root.dataset).toBe(false);
  expect(t.colors()).toEqual(["#ffffff", "#1f2023"]);
  expect(t.colorScheme()).toBe("light dark");
  expect(storage.data["tybo-theme"]).toBe("system");
});

test("choose wirkt sofort und speichert; ungültige Wahl wird zu System", () => {
  const storage = fakeStorage();
  const t = loadTheme(storage);
  t.theme.choose("light");
  expect(t.root.dataset.theme).toBe("light");
  expect(storage.data["tybo-theme"]).toBe("light");
  t.theme.choose("<script>");
  expect("theme" in t.root.dataset).toBe(false);
  expect(storage.data["tybo-theme"]).toBe("system");
});

test("Lesefehler (privater Modus, gesperrter Zugriff) ergeben System ohne Ausnahme", () => {
  const failing = fakeStorage({ "tybo-theme": "dark" });
  failing.readFails = true;
  expect(() => loadTheme(failing)).not.toThrow();
  expect("theme" in loadTheme(failing).root.dataset).toBe(false);

  const blocked = loadTheme("blocked");
  expect("theme" in blocked.root.dataset).toBe(false);
  expect(blocked.theme.read()).toBe("system");
});

test("Schreibfehler brechen die Bedienung nicht ab: Wahl wirkt trotzdem", () => {
  const full = fakeStorage();
  full.writeFails = true;
  const t = loadTheme(full);
  expect(() => t.theme.choose("dark")).not.toThrow();
  expect(t.root.dataset.theme).toBe("dark");
  expect(t.theme.save("dark")).toBe(false);
  expect(full.data["tybo-theme"]).toBeUndefined();

  const blocked = loadTheme("blocked");
  expect(() => blocked.theme.choose("light")).not.toThrow();
  expect(blocked.root.dataset.theme).toBe("light");
  expect(blocked.theme.save("light")).toBe(false);
});

test("theme.js schreibt kein HTML", () => {
  const code = themeSource.replace(/^\s*\/\/.*$/gm, "");
  expect(code).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\b|new Function/);
});

test("beide Seiten laden theme.js im <head> ohne defer, nach den Meta-Tags und vor dem Stylesheet", async () => {
  for (const f of ["index.html", "login.html"]) {
    const html = await readFile(join(publicDir, f), "utf8");
    const head = html.slice(0, html.indexOf("</head>"));
    expect(head).toMatch(/<script src="\/theme\.js(\?v=\{\{ui\.version\}\})?"><\/script>/);
    const at = head.indexOf("/theme.js");
    expect(head.lastIndexOf('name="theme-color"')).toBeLessThan(at);
    expect(head.indexOf('name="color-scheme"')).toBeLessThan(at);
    expect(head.indexOf("/style.css")).toBeGreaterThan(at);
  }
});

// ---------------------------------------------------------------------------
// Schalter im Reiter „Gerät“: echtes settings.js mit kleiner DOM-Attrappe.
// ---------------------------------------------------------------------------

const settingsSource = await readFile(join(publicDir, "settings.js"), "utf8");
type DeviceNode = { [key: string]: any };
function loadSwitch(saved?: string, storage = fakeStorage(saved === undefined ? {} : { "tybo-theme": saved }), options: { failed?: boolean; push?: boolean; noTheme?: boolean } = {}) {
  const t = loadTheme(storage);
  const doc: any = { activeElement: null };
  function node(tag: string): DeviceNode {
    return {
      tagName: tag.toUpperCase(), id: "", children: [], attributes: {}, listeners: {}, textContent: "",
      appendChild(child: DeviceNode) { this.children.push(child); return child; },
      replaceChildren(...children: DeviceNode[]) { this.children = children.flatMap(n => n.fragment ? n.children : [n]); },
      setAttribute(name: string, value: string) { this.attributes[name] = value; },
      getAttribute(name: string) { return this.attributes[name]; },
      addEventListener(type: string, fn: (e: any) => void) { (this.listeners[type] ??= []).push(fn); },
      focus() { doc.activeElement = this; },
    };
  }
  const elements = Object.fromEntries(["settings", "settings-tabs", "settings-notice", "settings-panel"].map(id => [id, node("div")]));
  const all = (n: DeviceNode): DeviceNode[] => [n, ...n.children.flatMap(all)];
  const nodes = () => Object.values(elements).flatMap(all);
  Object.assign(doc, {
    getElementById: (id: string) => elements[id] || nodes().find(n => n.id === id) || null,
    createDocumentFragment: () => Object.assign(node("fragment"), { fragment: true }),
    createElement: node, createElementNS: (_: string, tag: string) => node(tag),
    querySelector: (selector: string) => nodes().find(n => n.attributes["data-focus-key"] === selector.match(/"([^"\n]+)"/)?.[1]) || null,
  });
  const factory = new Function("document", "window", "createPushSettings", settingsSource + "\nreturn createSettingsView;")(
    doc, { WebTheme: options.noTheme ? undefined : t.theme, TYBO_BRAND: { name: "tybo" } },
    options.push ? () => ({ nodes: () => [], open() {} }) : undefined,
  );
  const requests: string[] = [];
  let logouts = 0;
  const handle = factory({
    api: (_: string, path: string) => { requests.push(path); return options.failed ? Promise.reject(new Error("Offline")) : new Promise(() => {}); },
    logout: () => { logouts++; }, agentLabel: (name: string) => name, setTimeout: () => 1, clearTimeout() {},
  });
  handle.show("geraet");
  const button = (choice: string) => doc.getElementById("theme-" + choice);
  const checked = () => ["system", "light", "dark"].filter(c => button(c).attributes["aria-checked"] === "true");
  const tabStops = () => ["system", "light", "dark"].filter(c => button(c).attributes.tabindex === "0");
  const click = (choice: string) => { for (const fn of button(choice).listeners.click ?? []) fn({}); };
  const key = (choice: string, k: string) => {
    let prevented = false;
    for (const fn of button(choice).listeners.keydown ?? []) fn({ key: k, preventDefault() { prevented = true; } });
    return prevented;
  };
  return { ...t, handle, button, checked, tabStops, click, key, doc, elements, nodes, requests, logouts: () => logouts };
}

test("Schalter zeigt beim Start die gespeicherte Wahl, genau ein Tab-Stopp", () => {
  for (const [saved, expected] of [[undefined, "system"], ["light", "light"], ["dark", "dark"], ["quatsch", "system"]] as const) {
    const s = loadSwitch(saved);
    expect(s.handle).not.toBeNull();
    expect(s.checked()).toEqual([expected]);
    expect(s.tabStops()).toEqual([expected]);
    for (const c of ["system", "light", "dark"]) expect(["true", "false"]).toContain(s.button(c).attributes["aria-checked"]);
  }
});

test('Klick auf „Hell" setzt aria-checked richtig, speichert "light" und wirkt sofort', () => {
  const s = loadSwitch();
  s.click("light");
  expect(s.button("light").attributes["aria-checked"]).toBe("true");
  expect(s.button("system").attributes["aria-checked"]).toBe("false");
  expect(s.button("dark").attributes["aria-checked"]).toBe("false");
  expect(s.tabStops()).toEqual(["light"]);
  expect(s.storage !== "blocked" && s.storage.data["tybo-theme"]).toBe("light");
  expect(s.root.dataset.theme).toBe("light");
  expect(s.colors()).toEqual(["#ffffff", "#ffffff"]);

  // Zurück zu System: Attribut weg, beide Media-Varianten wieder da
  s.click("system");
  expect(s.checked()).toEqual(["system"]);
  expect("theme" in s.root.dataset).toBe(false);
  expect(s.colors()).toEqual(["#ffffff", "#1f2023"]);
});

test("Pfeiltasten bewegen Fokus und Wahl reihum, Pos1/Ende an den Rand", () => {
  const s = loadSwitch();
  expect(s.key("system", "ArrowRight")).toBe(true);
  expect(s.checked()).toEqual(["light"]);
  expect(s.doc.activeElement?.id).toBe("theme-light");
  s.key("light", "ArrowDown");
  expect(s.checked()).toEqual(["dark"]);
  expect(s.doc.activeElement?.id).toBe("theme-dark");
  // am Ende wieder vorn
  s.key("dark", "ArrowRight");
  expect(s.checked()).toEqual(["system"]);
  expect(s.doc.activeElement?.id).toBe("theme-system");
  // rückwärts vom Anfang ans Ende
  s.key("system", "ArrowLeft");
  expect(s.checked()).toEqual(["dark"]);
  s.key("dark", "ArrowUp");
  expect(s.checked()).toEqual(["light"]);
  s.key("light", "Home");
  expect(s.checked()).toEqual(["system"]);
  s.key("system", "End");
  expect(s.checked()).toEqual(["dark"]);
  expect(s.tabStops()).toEqual(["dark"]);
  expect(s.root.dataset.theme).toBe("dark");
});

test("Leertaste wählt den fokussierten Knopf, andere Tasten bleiben unberührt", () => {
  const s = loadSwitch("dark");
  expect(s.key("light", " ")).toBe(true);
  expect(s.checked()).toEqual(["light"]);
  expect(s.root.dataset.theme).toBe("light");
  // Tab, Enter und Buchstaben fängt der Schalter nicht ab
  for (const k of ["Tab", "a", "Escape"]) expect(s.key("light", k)).toBe(false);
  expect(s.checked()).toEqual(["light"]);
});

test("Schalter funktioniert auch, wenn der Browser nichts speichern lässt", () => {
  const full = fakeStorage();
  full.writeFails = true;
  const s = loadSwitch(undefined, full);
  expect(() => s.click("dark")).not.toThrow();
  expect(s.checked()).toEqual(["dark"]);
  expect(s.root.dataset.theme).toBe("dark");
});

test("ohne theme.js bleiben Abmelden und die anderen Einstellungen erreichbar", () => {
  const s = loadSwitch(undefined, fakeStorage(), { noTheme: true });
  expect(s.nodes().some(n => n.textContent.includes("Darstellung konnte nicht geladen"))).toBe(true);
  expect(s.doc.getElementById("logout")).not.toBeNull();
});

test.each([false, true])("Gerät ohne Serverdaten: Anfrage gescheitert=%s, Darstellung und Abmelden bleiben bedienbar", async failed => {
  const s = loadSwitch(undefined, fakeStorage(), { failed });
  for (let i = 0; i < 20; i++) await Promise.resolve();
  s.click("dark");
  expect(s.root.dataset.theme).toBe("dark");
  for (const fn of s.doc.getElementById("logout").listeners.click) fn({});
  expect(s.logouts()).toBe(1);
  expect(s.requests).not.toContain("/api/logout"); // app.js übernimmt die vollständige Abmeldung.
});

test.each([false, true])("Gerät ist der letzte von neun bzw. zehn Reitern, Push=%s", push => {
  const s = loadSwitch(undefined, fakeStorage(), { push });
  const tabs = s.elements["settings-tabs"].children;
  expect(tabs).toHaveLength(push ? 10 : 9);
  expect(tabs.at(-1).textContent).toBe("Gerät");
  expect(tabs.at(-1).attributes["aria-selected"]).toBe("true");
});

test("Neuzeichnen erhält Wahl und Fokus, erneutes Laden liest dieselbe Speicherung", () => {
  const storage = fakeStorage();
  const s = loadSwitch(undefined, storage);
  s.button("light").focus();
  s.click("light");
  const previous = s.button("light");
  s.handle.show("geraet");
  expect(s.button("light")).not.toBe(previous);
  expect(s.doc.activeElement).toBe(s.button("light"));
  expect(s.checked()).toEqual(["light"]);
  expect(loadSwitch(undefined, storage).checked()).toEqual(["light"]);
});

test("Darstellung ist eine benannte Radiogruppe mit drei Symbolen und Text, nicht mehr im Seitenleisten-Fuß", async () => {
  const s = loadSwitch();
  const group = s.doc.getElementById("theme-switch");
  expect(group.attributes.role).toBe("radiogroup");
  expect(group.attributes["aria-label"]).toBe("Darstellung");
  expect(group.children.map((n: DeviceNode) => n.children[1].textContent)).toEqual(["System", "Hell", "Dunkel"]);
  for (const b of group.children) {
    expect(b.attributes.role).toBe("radio");
    expect(b.children[0].attributes["aria-hidden"]).toBe("true");
  }
  for (const file of ["index.html", "login.html"]) expect(await readFile(join(publicDir, file), "utf8")).not.toContain('id="theme-switch"');
});

// ---------------------------------------------------------------------------
// Auslieferung: theme.js muss vor der Anmeldung erreichbar sein (Login-Seite)
// ---------------------------------------------------------------------------

let dir: string;
let server: WebServer;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "tybo-web-theme-"));
  server = await createWebServer(
    { host: "127.0.0.1", port: 0, password: "test-passwort-lang", allowedHosts: [] },
    { sessionFile: join(dir, "web-sessions.json"), dataDir: join(dir, "web"), log: () => {} }
  );
});
afterAll(async () => {
  await server.stop();
  await rm(dir, { recursive: true, force: true });
});

test("theme.js ohne Cookie: HTTP 200, JavaScript, mit Sicherheits-Headern", async () => {
  const res = await fetch(`${server.url}/theme.js`, { redirect: "manual" });
  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toContain("javascript");
  expect(res.headers.get("content-security-policy")).toContain("script-src 'self'");
  expect(await res.text()).toBe(themeSource);
});
