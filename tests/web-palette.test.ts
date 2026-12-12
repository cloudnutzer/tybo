// Farbpaletten (Issue #1055) mit Saisonpalette „Wald und Rot“ (Issue #1052).
// theme.js leitet je Palette alle Farbvariablen für hell und dunkel ab, setzt
// sie an <html> und wählt das Favicon. Bei „Automatisch“ gilt bis 15.1.2027
// einschließlich (23:59 Uhr Berlin) „Wald und Rot“, danach die Standardpalette;
// eine ausdrückliche Wahl gilt unabhängig davon. Geprüft werden der
// Datumsschalter, die Wahl, die Ableitung, die Kontraste nach WCAG AA (Pflicht
// für jede Palette in der Auswahl), die Favicons und die Farbblöcke in style.css.
import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  FAVICON_WALD_ROT_COLORS, FAVICON_WALD_ROT_FILE, MARK_COLORS, PALETTE_FAVICON_ACCENTS, faviconColorsFor, faviconSvg, paletteFaviconColors, paletteFaviconFile,
} from "../scripts/web-icons";
import { PUBLIC_ASSETS } from "../src/web/server-http";

const publicDir = resolve(import.meta.dir, "..", "src", "web", "public");
const themeSource = await readFile(join(publicDir, "theme.js"), "utf8");
const css = (await readFile(join(publicDir, "style.css"), "utf8")).replace(/\/\*[\s\S]*?\*\//g, "");

/** Zeitpunkt aus Datum und Uhrzeit in Berlin (Januar: Winterzeit, UTC+1) */
function berlin(isoLocal: string): number {
  return Date.parse(`${isoLocal}+01:00`);
}

interface FakeElement {
  attributes: Record<string, string>;
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
}

function element(attributes: Record<string, string>): FakeElement {
  return {
    attributes: { ...attributes },
    getAttribute(name) { return this.attributes[name] ?? null; },
    setAttribute(name, value) { this.attributes[name] = value; },
  };
}

interface LoadOptions {
  theme?: string;
  palette?: string;
  iconLater?: boolean;
  /** Gerät im Dunkelmodus (prefers-color-scheme: dark) */
  systemDark?: boolean;
}

/**
 * theme.js mit fester Uhr. clock.now lässt sich danach verstellen; Zeitgeber
 * und Ereignisse landen in timers bzw. listeners und laufen nur auf Aufruf.
 * style hält die Eigenschaften, die theme.js an <html> setzt.
 */
function loadTheme(now: number, options: LoadOptions = {}) {
  const clock = { now };
  const DateAt = class extends Date {
    static now() { return clock.now; }
  } as DateConstructor;
  const themeColors = [
    element({ name: "theme-color", content: "#ffffff", media: "(prefers-color-scheme: light)" }),
    element({ name: "theme-color", content: "#1f2023", media: "(prefers-color-scheme: dark)" }),
  ];
  const colorScheme = element({ name: "color-scheme", content: "light dark" });
  const icon = element({ rel: "icon", href: "/favicon.svg" });
  let iconParsed = !options.iconLater;
  const props: Record<string, string> = {};
  const style = {
    props,
    setProperty(name: string, value: string) { props[name] = value; },
    removeProperty(name: string) { delete props[name]; },
  };
  const root = { dataset: {} as Record<string, string>, style };
  const listeners: Record<string, Array<() => void>> = {};
  const timers: Array<{ fn: () => void; ms: number }> = [];
  const document = {
    documentElement: root,
    visibilityState: "visible",
    querySelectorAll(selector: string) {
      return selector === 'meta[name="theme-color"]' ? themeColors : [];
    },
    querySelector(selector: string) {
      if (selector === 'meta[name="color-scheme"]') return colorScheme;
      if (selector === 'link[rel="icon"]') return iconParsed ? icon : null;
      return null;
    },
    addEventListener(type: string, fn: () => void) {
      (listeners[type] ??= []).push(fn);
    },
  };
  const stored: Record<string, string> = {};
  if (options.theme) stored["tybo-theme"] = options.theme;
  if (options.palette) stored["tybo-palette"] = options.palette;
  const storage = { getItem: (key: string) => stored[key] ?? null, setItem(key: string, value: string) { stored[key] = value; } };
  const media = { matches: !!options.systemDark, listeners: [] as Array<() => void>, addEventListener(_: string, fn: () => void) { media.listeners.push(fn); } };
  const window: Record<string, any> = { localStorage: storage, matchMedia: () => media };
  const setTimeoutFake = (fn: () => void, ms: number) => { timers.push({ fn, ms }); return timers.length; };
  new Function("document", "window", "Date", "setTimeout", themeSource)(document, window, DateAt, setTimeoutFake);
  return {
    clock, root, icon, timers, listeners, document, stored, props, media,
    theme: window.WebTheme,
    palettes: window.WebTheme.palettes,
    colors: () => themeColors.map(m => m.attributes.content),
    parseIcon() { iconParsed = true; },
    fire(type: string) { for (const fn of listeners[type] ?? []) fn(); },
    systemSwitch(dark: boolean) { media.matches = dark; for (const fn of media.listeners) fn(); },
  };
}

const BEFORE = berlin("2026-12-08T18:00:00");
const AFTER = berlin("2027-02-01T12:00:00");
const reference = loadTheme(AFTER).palettes;
const IDS: string[] = reference.ids();
type Values = Record<string, string>;
const values = (id: string): { light: Values; dark: Values } => reference.values(id);
const contrast = (a: string, b: string): number => reference.color.contrast(a, b);

// ---------------------------------------------------------------------------
// Saison: „Automatisch“ zeigt bis 15.1.2027 „Wald und Rot“
// ---------------------------------------------------------------------------

test("Ende der Saison: 16.1.2027 0:00 Uhr in Berlin, das ist 15.1.2027 23:00 Uhr UTC", () => {
  const { season } = loadTheme(BEFORE).palettes;
  expect(season.palette).toBe("wald-rot");
  expect(season.until).toBe(Date.UTC(2027, 0, 15, 23, 0, 0));
  expect(season.until).toBe(berlin("2027-01-16T00:00:00"));
  // Gegenprobe mit der Zeitzonen-Datenbank: eine Millisekunde vorher ist in Berlin noch der 15.1., 23:59
  const local = new Intl.DateTimeFormat("de-DE", {
    timeZone: "Europe/Berlin", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
  });
  expect(local.format(season.until - 1)).toBe("15.01.2027, 23:59:59");
  expect(local.format(season.until)).toBe("16.01.2027, 00:00:00");
});

test("vor dem 15.1.2027 bei Automatisch: Wald und Rot, Favicon rot, Browserleiste in den Farben der Palette", () => {
  for (const at of ["2026-12-08T18:00:00", "2027-01-14T12:00:00"]) {
    const t = loadTheme(berlin(at));
    expect(t.palettes.choice()).toBe("auto");
    expect(t.root.dataset.palette).toBe("wald-rot");
    expect(t.icon.attributes.href).toBe("/favicon-wald-rot.svg");
    expect(t.colors()).toEqual(["#fbfaf6", "#171717"]);
    expect(t.props["--accent"]).toBe("#b3121e");
  }
});

test("am 15.1.2027 gilt die Saison noch, bis 23:59:59 Uhr Berlin", () => {
  for (const at of ["2027-01-15T00:00:00", "2027-01-15T12:00:00", "2027-01-15T23:59:00", "2027-01-15T23:59:59.999"]) {
    const t = loadTheme(berlin(at));
    expect(t.root.dataset.palette).toBe("wald-rot");
    expect(t.palettes.season.active(berlin(at))).toBe(true);
  }
});

test("nach dem 15.1.2027 bei Automatisch: kein data-palette, keine Farben an <html>, Standard-Favicon", () => {
  for (const at of ["2027-01-16T00:00:00", "2027-01-16T08:00:00", "2027-03-01T12:00:00", "2028-01-15T12:00:00"]) {
    const t = loadTheme(berlin(at));
    expect("palette" in t.root.dataset).toBe(false);
    expect(t.props).toEqual({});
    expect(t.icon.attributes.href).toBe("/favicon.svg");
    expect(t.colors()).toEqual(["#ffffff", "#1f2023"]);
    expect(t.timers).toHaveLength(0);
  }
});

test("gewählter Modus nimmt die Farbe der Palette für die Browserleiste", () => {
  expect(loadTheme(berlin("2027-01-01T12:00:00"), { theme: "dark" }).colors()).toEqual(["#171717", "#171717"]);
  expect(loadTheme(berlin("2027-01-01T12:00:00"), { theme: "light" }).colors()).toEqual(["#fbfaf6", "#fbfaf6"]);
  expect(loadTheme(AFTER, { theme: "dark" }).colors()).toEqual(["#1f2023", "#1f2023"]);
  const t = loadTheme(berlin("2027-01-01T12:00:00"));
  t.theme.choose("dark");
  expect(t.colors()).toEqual(["#171717", "#171717"]);
  expect(t.root.dataset.palette).toBe("wald-rot");
  expect(t.props["--bg"]).toBe("#171717");
});

test("Favicon steht erst nach dem Skript im <head>: DOMContentLoaded tauscht es", () => {
  const t = loadTheme(BEFORE, { iconLater: true });
  expect(t.icon.attributes.href).toBe("/favicon.svg");
  t.parseIcon();
  t.fire("DOMContentLoaded");
  expect(t.icon.attributes.href).toBe("/favicon-wald-rot.svg");
});

test("offener Tab stellt beim Ablauf selbst um: Zeitgeber in Schritten von höchstens einem Tag", () => {
  const t = loadTheme(BEFORE);
  expect(t.timers).toHaveLength(1);
  expect(t.timers[0].ms).toBe(24 * 60 * 60 * 1000);
  // Kurz vor dem Ende: ein Zeitgeber bis knapp nach Mitternacht Berlin
  t.clock.now = berlin("2027-01-15T23:00:00");
  t.timers.shift()!.fn();
  expect(t.root.dataset.palette).toBe("wald-rot");
  expect(t.timers).toHaveLength(1);
  expect(t.timers[0].ms).toBe(60 * 60 * 1000 + 1000);
  t.clock.now = berlin("2027-01-16T00:00:01");
  t.timers.shift()!.fn();
  expect("palette" in t.root.dataset).toBe(false);
  expect(t.props).toEqual({});
  expect(t.icon.attributes.href).toBe("/favicon.svg");
  expect(t.colors()).toEqual(["#ffffff", "#1f2023"]);
  expect(t.timers).toHaveLength(0);
});

test("Handy aus dem Ruhezustand (Zeitgeber verpasst): sichtbar werden stellt um", () => {
  const t = loadTheme(berlin("2027-01-15T20:00:00"), { theme: "dark" });
  expect(t.root.dataset.palette).toBe("wald-rot");
  t.clock.now = berlin("2027-01-16T07:30:00");
  t.document.visibilityState = "hidden";
  t.fire("visibilitychange");
  expect(t.root.dataset.palette).toBe("wald-rot");
  t.document.visibilityState = "visible";
  t.fire("visibilitychange");
  expect("palette" in t.root.dataset).toBe(false);
  expect(t.root.dataset.theme).toBe("dark");
  expect(t.colors()).toEqual(["#1f2023", "#1f2023"]);
});

test("ohne setTimeout, addEventListener, style und matchMedia (alte Umgebung) läuft theme.js trotzdem", () => {
  const document = {
    documentElement: { dataset: {} as Record<string, string> },
    querySelectorAll: () => [],
    querySelector: () => null,
  };
  const window: Record<string, any> = { localStorage: { getItem: () => null, setItem() {} } };
  const DateAt = class extends Date { static now() { return berlin("2026-12-24T12:00:00"); } } as DateConstructor;
  expect(() => new Function("document", "window", "Date", "setTimeout", themeSource)(document, window, DateAt, undefined)).not.toThrow();
  expect(document.documentElement.dataset.palette).toBe("wald-rot");
});

// ---------------------------------------------------------------------------
// Wahl: ausdrücklich schlägt Saison, Wirkung sofort
// ---------------------------------------------------------------------------

test("neun Paletten in der Reihenfolge der Auswahl, mit Namen und drei Farbtupfern", () => {
  expect(IDS).toEqual(["standard", "tybo-orange", "wald-rot", "orchidee", "poseidon", "mitternacht-gold", "aubergine", "nachtgruen", "kontrast"]);
  const list = reference.list();
  expect(list.map((p: { name: string }) => p.name)).toEqual([
    "Standard", "tybo Orange", "Wald und Rot", "Orchidee", "Poseidon", "Mitternacht und Gold", "Aubergine", "Nachtgrün", "Hoher Kontrast",
  ]);
  for (const p of list) {
    expect(p.swatches).toHaveLength(3);
    for (const c of p.swatches) expect(c).toMatch(/^#[0-9a-f]{6}$/i);
  }
});

test("ausdrückliche Wahl schlägt die Saison, auch Standard während der Saison", () => {
  const poseidon = loadTheme(BEFORE, { palette: "poseidon" });
  expect(poseidon.root.dataset.palette).toBe("poseidon");
  expect(poseidon.icon.attributes.href).toBe("/favicon-poseidon.svg");
  const standard = loadTheme(BEFORE, { palette: "standard" });
  expect("palette" in standard.root.dataset).toBe(false);
  expect(standard.props).toEqual({});
  expect(standard.icon.attributes.href).toBe("/favicon.svg");
  expect(standard.timers).toHaveLength(1);
  // Gewählt bleibt gewählt, auch nach dem Ende der Saison
  const wald = loadTheme(AFTER, { palette: "wald-rot" });
  expect(wald.root.dataset.palette).toBe("wald-rot");
  expect(wald.icon.attributes.href).toBe("/favicon-wald-rot.svg");
});

test("unbekannte oder leere Wahl gilt als Automatisch", () => {
  for (const palette of ["blau", "", "AUTO", "__proto__"]) {
    const t = loadTheme(AFTER, { palette });
    expect(t.palettes.choice()).toBe("auto");
    expect("palette" in t.root.dataset).toBe(false);
  }
});

test("choose wirkt sofort ohne Neuladen und merkt die Wahl lokal", () => {
  const t = loadTheme(AFTER, { theme: "dark" });
  expect(t.palettes.choose("mitternacht-gold")).toBe("mitternacht-gold");
  expect(t.root.dataset.palette).toBe("mitternacht-gold");
  expect(t.stored["tybo-palette"]).toBe("mitternacht-gold");
  expect(t.props).toEqual(values("mitternacht-gold").dark);
  expect(t.icon.attributes.href).toBe("/favicon-mitternacht-gold.svg");
  expect(t.colors()).toEqual(["#0E1B33", "#0E1B33"]);
  // Hell/Dunkel wechseln: die Farben derselben Palette für den neuen Modus
  t.theme.choose("light");
  expect(t.props).toEqual(values("mitternacht-gold").light);
  // Zurück auf Automatisch nach der Saison: Standard, nichts mehr an <html>
  expect(t.palettes.choose("auto")).toBe("auto");
  expect(t.props).toEqual({});
  expect("palette" in t.root.dataset).toBe(false);
  expect(t.stored["tybo-palette"]).toBe("auto");
  expect(t.palettes.choose("unsinn")).toBe("auto");
});

test("System-Modus folgt dem Gerät, auch wenn es während der Sitzung umschaltet", () => {
  const t = loadTheme(AFTER, { palette: "aubergine", systemDark: true });
  expect(t.props["--bg"]).toBe(values("aubergine").dark["--bg"]);
  // Bei System beide Meta-Tags je mit ihrem Wert
  expect(t.colors()).toEqual([values("aubergine").light["--bg"], values("aubergine").dark["--bg"]]);
  t.systemSwitch(false);
  expect(t.props).toEqual(values("aubergine").light);
  t.systemSwitch(true);
  expect(t.props).toEqual(values("aubergine").dark);
  // Gewählt „Hell“: das Gerät spielt keine Rolle
  t.theme.choose("light");
  t.systemSwitch(true);
  expect(t.props).toEqual(values("aubergine").light);
});

test("effective: Automatisch je nach Datum, Kennungen unverändert", () => {
  const p = reference;
  expect(p.effective("auto", BEFORE)).toBe("wald-rot");
  expect(p.effective("auto", AFTER)).toBe("standard");
  expect(p.effective("poseidon", BEFORE)).toBe("poseidon");
  expect(p.effective("standard", BEFORE)).toBe("standard");
});

// ---------------------------------------------------------------------------
// Ableitung und Kontraste
// ---------------------------------------------------------------------------

function blockAt(source: string, open: number): string {
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    if (source[i] === "{") depth++;
    else if (source[i] === "}" && --depth === 0) return source.slice(open + 1, i);
  }
  throw new Error("Block nicht geschlossen");
}

function blocks(source: string, selector: string): string[] {
  const out: string[] = [];
  const pattern = new RegExp(`(?:^|[}\\s;])${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\{`, "g");
  for (const m of source.matchAll(pattern)) out.push(blockAt(source, m.index! + m[0].length - 1));
  return out;
}

function vars(block: string): Record<string, string> {
  return Object.fromEntries(block.split(";").map(d => d.replace(/\s+/g, " ").trim()).filter(Boolean)
    .map(d => [d.slice(0, d.indexOf(":")).trim(), d.slice(d.indexOf(":") + 1).trim()]));
}

test("jede Palette setzt hell und dunkel genau die bekannten Variablen, alle als Farbwert", () => {
  const names = [...reference.VARS].sort();
  for (const id of IDS) {
    for (const mode of ["light", "dark"] as const) {
      expect(Object.keys(values(id)[mode]).sort()).toEqual(names);
      for (const v of Object.values(values(id)[mode])) expect(v).toMatch(/^#[0-9a-f]{6}$/i);
    }
  }
  // Was theme.js setzen kann, kennt style.css (außer der neuen Stufe für Flächen)
  const base = vars(blocks(css, ":root")[0]);
  for (const name of names) if (name !== "--accent-text-raised") expect(base[name]).toBeDefined();
});

test("Standard: dieselben Werte wie style.css, hell und dunkel", () => {
  const base = vars(blocks(css, ":root")[0]);
  const dark = vars(blocks(css, ':root[data-theme="dark"]')[0]);
  const std = values("standard");
  for (const [name, value] of Object.entries(std.light)) {
    if (name === "--accent-text" || name === "--accent-text-raised") expect(value).toBe(base["--accent"]);
    else expect(value).toBe(base[name]);
  }
  for (const [name, value] of Object.entries(std.dark)) {
    if (name === "--accent-text" || name === "--accent-text-raised") expect(value).toBe(dark["--accent"]);
    else expect(value).toBe(dark[name]);
  }
  expect(base["--accent"]).toBe("#1f6fd6");
  expect(base["--accent-text"]).toBe("var(--accent)");
});

test("Wald und Rot: genau die Werte aus Issue #1052, nichts schlechter", () => {
  const w = values("wald-rot");
  expect(w.dark).toEqual({
    "--bg": "#171717", "--sidebar": "#0b2a1c", "--raised": "#0e3022", "--ink": "#ece8de", "--muted": "#b0ab9f",
    "--placeholder": "#a29d92", "--line": "#1d4a36", "--hover": "#12382a", "--active": "#184232", "--accent": "#b3121e",
    "--accent-ink": "#ffffff", "--accent-text": "#e5484d", "--accent-text-raised": "#f17377", "--bubble": "#12382a",
    "--bubble-ink": "#ece8de", "--code": "#0f0f0f", "--error": "#f2877d",
  });
  expect(w.light).toEqual({
    "--bg": "#fbfaf6", "--sidebar": "#edf2ee", "--raised": "#ffffff", "--ink": "#171717", "--muted": "#4e5a53",
    "--placeholder": "#5f6a63", "--line": "#d3ddd6", "--hover": "#e2ebe5", "--active": "#d5e3d9", "--accent": "#b3121e",
    "--accent-ink": "#ffffff", "--accent-text": "#b3121e", "--accent-text-raised": "#b3121e", "--bubble": "#dce8df",
    "--bubble-ink": "#0b2a1c", "--code": "#eef1ec", "--error": "#b42318",
  });
  // Kaminrot nie als kleine Schrift auf Dunkel
  expect(w.dark["--accent-text"]).not.toBe(w.dark["--accent"]);
  expect(w.dark["--accent-text-raised"]).not.toBe(w.dark["--accent"]);
});

test("Vorgaben aus dem Auftrag: Grund, Papier und Akzent wie gewählt", () => {
  const expectBase = (id: string, dark: string, paper: string, accent: string) => {
    expect(values(id).dark["--bg"].toLowerCase()).toBe(dark.toLowerCase());
    expect(values(id).light["--bg"].toLowerCase()).toBe(paper.toLowerCase());
    expect(values(id).light["--accent"].toLowerCase()).toBe(accent.toLowerCase());
  };
  expectBase("tybo-orange", "#141311", "#ECE8DE", "#EA5B1C");
  expectBase("orchidee", "#400849", "#F6E3F2", "#FF5A1F");
  expectBase("poseidon", "#092B38", "#EEF4F6", "#E2552A");
  expectBase("mitternacht-gold", "#0E1B33", "#F4F1EA", "#F7B733");
  expectBase("aubergine", "#3B1F2B", "#F3E7E4", "#FF2E88");
  expectBase("nachtgruen", "#10241C", "#E9DFCF", "#FF7A1A");
  expect(values("tybo-orange").dark["--accent-text"]).toBe("#ff8a52");
  expect(values("kontrast").dark["--bg"]).toBe("#000000");
  expect(values("kontrast").light["--bg"].toLowerCase()).toBe("#ffffff");
});

test("helle Akzente (Gold, Pink, Mandarine) bekommen dunkle Schrift auf Knöpfen und eine dunklere Textstufe im Hellen", () => {
  for (const id of ["mitternacht-gold", "aubergine", "nachtgruen", "orchidee"]) {
    const { light } = values(id);
    expect(reference.color.luminance(light["--accent-ink"])).toBeLessThan(0.05);
    expect(reference.color.luminance(light["--accent-text"])).toBeLessThan(reference.color.luminance(light["--accent"]));
  }
});

/** Prüfliste für eine Palette in einem Modus: [Vordergrund, Hintergrund, Mindestwert, Rolle] */
function contrastChecks(v: Values, text: number): Array<[string, string, number, string]> {
  const ui = 3;
  const checks: Array<[string, string, number, string]> = [];
  const add = (fg: string, bgs: string[], min: number, role: string) => { for (const bg of bgs) checks.push([fg, bg, min, role]); };
  add("--ink", ["--bg", "--sidebar", "--raised", "--hover", "--active", "--code", "--bubble"], text, "Text");
  add("--muted", ["--bg", "--sidebar", "--raised", "--hover", "--active"], text, "gedämpfter Text");
  add("--placeholder", ["--bg", "--raised", "--sidebar"], text, "Platzhalter");
  add("--bubble-ink", ["--bubble"], text, "Text in der eigenen Blase");
  add("--accent-ink", ["--accent"], text, "Schrift auf Akzent (Knöpfe)");
  add("--accent-text", ["--bg"], text, "Akzent als Schrift (Links)");
  add("--accent-text-raised", ["--sidebar", "--raised", "--hover", "--bubble"], text, "Akzent als Schrift auf Flächen");
  add("--error", ["--bg", "--raised", "--sidebar"], text, "Fehlermeldung");
  // Fokusrahmen, Radiopunkt, Symbole: 3:1
  add("--accent-text", ["--raised"], ui, "Fokusrahmen im Inhalt");
  add("--accent-text-raised", ["--active"], ui, "Fokusrahmen auf der gewählten Zeile");
  add("--muted", ["--raised"], ui, "Radiopunkt und Symbole");
  return checks.map(([fg, bg, min, role]) => [v[fg], v[bg], min, `${role}: ${fg} auf ${bg}`]);
}

/**
 * Standard bleibt laut Auftrag unverändert. Schon heute trägt dort das Blau
 * als Schrift auf Überfahren und eigener Blase nur 4,2 bis 4,4:1 (Messwerte
 * in Issue #1055); nur diese drei Paare sind ausgenommen, jede andere Palette
 * muss alles bestehen.
 */
const KNOWN_STANDARD = new Set(["light --accent-text-raised/--hover", "light --accent-text-raised/--bubble", "dark --accent-text-raised/--bubble"]);

test.each(IDS)("Kontrast-Pflicht nach WCAG AA: %s (hell und dunkel)", id => {
  const text = id === "kontrast" ? 7 : 4.5;
  for (const mode of ["light", "dark"] as const) {
    const v = values(id)[mode];
    const failed = contrastChecks(v, text)
      .filter(([fg, bg, min, role]) => !(id === "standard" && KNOWN_STANDARD.has(`${mode} ${role.slice(role.indexOf(": ") + 2).replace(" auf ", "/")}`)))
      .filter(([fg, bg, min]) => contrast(fg, bg) < min)
      .map(([fg, bg, min, role]) => `${mode} ${role} ${fg}/${bg} ${contrast(fg, bg).toFixed(2)} < ${min}`);
    expect(failed).toEqual([]);
  }
});

test("Standard: die drei bekannten Paare liegen zwischen 4,2 und 4,4:1, über 3:1 für große Schrift und Symbole", () => {
  const { light, dark } = values("standard");
  expect(contrast(light["--accent-text-raised"], light["--hover"])).toBeGreaterThanOrEqual(4.1);
  expect(contrast(light["--accent-text-raised"], light["--bubble"])).toBeGreaterThanOrEqual(4.1);
  expect(contrast(dark["--accent-text-raised"], dark["--bubble"])).toBeGreaterThanOrEqual(4.3);
});

test("Hoher Kontrast: alle Schrift mindestens 7:1", () => {
  for (const mode of ["light", "dark"] as const) {
    for (const [fg, bg, min] of contrastChecks(values("kontrast")[mode], 7)) {
      if (min === 7) expect(contrast(fg, bg)).toBeGreaterThanOrEqual(7);
    }
  }
});

test("Ableitung hebt Schrift an, bis sie reicht: ensure erreicht das Ziel oder Schwarz/Weiß", () => {
  const { ensure } = reference.color;
  expect(contrast(ensure("#F7B733", ["#F4F1EA"], 4.5, "#0E1B33"), "#F4F1EA")).toBeGreaterThanOrEqual(4.5);
  expect(contrast(ensure("#B3121E", ["#171717"], 4.5, "#ECE8DE"), "#171717")).toBeGreaterThanOrEqual(4.5);
  // Was schon reicht, bleibt
  expect(ensure("#000000", ["#ffffff"], 7, "#000000")).toBe("#000000");
});

// ---------------------------------------------------------------------------
// style.css: nur noch gemeinsame Regeln für Paletten
// ---------------------------------------------------------------------------

test("style.css hat keine Farbblöcke je Palette mehr, nur die gemeinsamen Regeln", () => {
  expect(css).not.toMatch(/data-palette="/);
  const shared = blocks(css, ":root[data-palette] :is(.sidebar, .msg-user .bubble, .composer-box, .actions-panel, .file-card, .goal-card, .command-list, .attach-menu, .talk-panel, .setup-nav)");
  expect(shared).toHaveLength(1);
  expect(vars(shared[0])).toEqual({ "--accent-text": "var(--accent-text-raised)" });
});

// ---------------------------------------------------------------------------
// Favicons und Auslieferung
// ---------------------------------------------------------------------------

test("favicon-wald-rot.svg kommt unverändert aus scripts/web-icons.ts und ist ohne Anmeldung erreichbar", async () => {
  const svg = await readFile(join(publicDir, FAVICON_WALD_ROT_FILE), "utf8");
  expect(svg).toBe(faviconSvg(FAVICON_WALD_ROT_COLORS));
  expect(svg).toBe(faviconSvg(faviconColorsFor("wald-rot")));
  expect(svg).toContain(".g{fill:#B3121E}.w{fill:#ECE8DE}.t{fill:#141311}");
  expect(svg).not.toContain("prefers-color-scheme");
  expect(PUBLIC_ASSETS["/favicon-wald-rot.svg"]).toBe(FAVICON_WALD_ROT_FILE);
});

test("Favicon je Palette: Kachel in der Akzentfarbe, Dateien aus scripts/web-icons.ts, ohne Anmeldung erreichbar", async () => {
  const list: Array<{ id: string; favicon: string; swatches: string[] }> = reference.list();
  for (const p of list) {
    if (p.id === "standard" || p.id === "tybo-orange") {
      expect(p.favicon).toBe("/favicon.svg");
      continue;
    }
    expect(p.favicon).toBe("/" + paletteFaviconFile(p.id));
    const accent = PALETTE_FAVICON_ACCENTS[p.id];
    expect(accent?.toLowerCase()).toBe(p.swatches[2].toLowerCase());
    const svg = await readFile(join(publicDir, paletteFaviconFile(p.id)), "utf8");
    expect(svg).toBe(faviconSvg(faviconColorsFor(p.id)));
    expect(svg).toContain(`.g{fill:${accent}}`);
    expect(PUBLIC_ASSETS[p.favicon]).toBe(paletteFaviconFile(p.id));
  }
  expect(Object.keys(PALETTE_FAVICON_ACCENTS).sort()).toEqual(list.map(p => p.id).filter(id => id !== "standard" && id !== "tybo-orange").sort());
});

test("Zeichen auf der Kachel: Winkel und t in Creme oder Dunkel, je mindestens 3:1, hell und dunkel", () => {
  for (const [id, accent] of Object.entries(PALETTE_FAVICON_ACCENTS)) {
    if (id === "wald-rot") continue; // feste Farben, eigener Test
    const { light, dark } = faviconColorsFor(id);
    for (const c of [light, dark]) {
      expect([MARK_COLORS.cream, MARK_COLORS.ink, accent]).toContain(c.chevron);
      expect(contrast(c.chevron, c.tile)).toBeGreaterThanOrEqual(3);
      expect(contrast(c.letter, c.tile)).toBeGreaterThanOrEqual(3);
    }
    expect(light.tile).toBe(accent);
  }
  // Helle Akzente: dunkles Zeichen
  expect(paletteFaviconColors("#F7B733").light).toEqual({ tile: "#F7B733", chevron: MARK_COLORS.ink, letter: MARK_COLORS.ink });
});

test("Logo Wald und Rot wie tybo.ai und iPhone-App: rote Kachel, Winkel Creme, t dunkel, hell und dunkel gleich", () => {
  const mark = { tile: "#B3121E", chevron: MARK_COLORS.cream, letter: MARK_COLORS.ink };
  expect(FAVICON_WALD_ROT_COLORS).toEqual({ light: mark, dark: mark });
  expect(contrast(mark.chevron, mark.tile)).toBeGreaterThanOrEqual(4.5);
  // Bewusste Ausnahme (Entscheidung 9.12.2026): das t liegt unter 3:1
  expect(contrast(mark.letter, mark.tile)).toBeLessThan(3);
});

test("Manifest-Symbole und apple-touch-icon bleiben orange", async () => {
  const icons = await import("../scripts/web-icons");
  expect(icons.MARK_COLORS.orange).toBe("#EA5B1C");
  expect(await readFile(join(publicDir, "favicon.svg"), "utf8")).toBe(faviconSvg());
});

test("Chat und Anmeldung laden theme.js und style.css mit Oberflächen-Version", async () => {
  for (const f of ["index.html", "login.html"]) {
    const html = await readFile(join(publicDir, f), "utf8");
    expect(html).toContain('<script src="/theme.js?v={{ui.version}}"></script>');
    expect(html).toContain('href="/style.css?v={{ui.version}}"');
  }
});
