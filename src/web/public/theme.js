// @ts-check
// Hell/Dunkel-Wahl und Farbpaletten der WebUI. Läuft als normales Skript im
// <head> aller Seiten, vor dem ersten Zeichnen, damit weder der falsche Modus
// noch die falsche Palette kurz aufblitzt.
//
// Hell/Dunkel (Issue #15): data-theme auf <html> ("light" oder "dark"); bei
// "system" fehlt das Attribut und prefers-color-scheme gilt. Die Wahl liegt
// pro Browser in localStorage. Lese- und Schreibfehler (z.B. privater Modus)
// brechen nichts ab: Lesen ergibt "system", Schreiben wirkt dann nur bis zum
// Neuladen. Der Schalter im Reiter „Gerät“ (settings.js) nutzt window.WebTheme.
//
// Paletten (Issue #1055): Jede Palette hat drei Grundfarben (dunkel, hell,
// Akzent), manche eine Zweitfarbe für Flächen. derive() leitet daraus für hell
// und dunkel alle Farbvariablen ab und hebt Schrift, Akzent als Schrift und
// Schrift auf Akzentflächen so weit an, bis die Kontraste nach WCAG AA reichen
// (Hoher Kontrast: 7:1 für Text). Die Werte setzt dieses Skript als
// Eigenschaften direkt an <html> (CSSOM, mit der Content-Security-Policy
// verträglich) und dazu data-palette="<kennung>"; style.css bleibt für die
// Standardpalette zuständig, sie setzt nichts an <html>.
// Die Wahl („auto“ oder eine Kennung) speichert der Server beim Nutzer
// (GET/PUT /api/appearance; der letzte Block unten gleicht beim Laden und beim
// Sichtbarwerden ab, settings.js speichert); localStorage hält sie zusätzlich,
// damit beim Laden nichts aufblitzt.
//
// Aufbau: TyboPaletteCore (Paletten und Farbrechnung, ohne Dokument), dann
// Hell/Dunkel samt Anwenden der Palette (window.WebTheme), dann der Abgleich.
//
// Saisonpalette: Bei „Automatisch“ gilt die Standardpalette, aber solange eine
// Saison läuft deren Palette. Heute „Wald und Rot“ (Issue #1052) bis
// 15.1.2027 einschließlich (23:59 Uhr Berlin), ohne Deploy und ohne Neustart.
// Ein offener Tab stellt beim Ablauf selbst um (Zeitgeber) und spätestens,
// wenn er wieder sichtbar wird. Eine ausdrücklich gewählte Palette gilt
// unabhängig von der Saison.
"use strict";

// Paletten und Farbrechnung, ohne Zugriff auf das Dokument (Issue #1055)
const TyboPaletteCore = (function () {
  const AUTO = "auto";
  const STANDARD = "standard";
  const DEFAULT_FAVICON = "/favicon.svg";


  /** Variablen, die eine Palette setzt; alle übrigen (Agentenfarben, Fehlerflächen) bleiben aus style.css */
  const VARS = [
    "--bg", "--sidebar", "--raised", "--ink", "--muted", "--placeholder", "--line", "--hover", "--active",
    "--accent", "--accent-ink", "--accent-text", "--accent-text-raised", "--bubble", "--bubble-ink", "--code", "--error",
  ];

  // Standardpalette wie in style.css (:root und Dunkel-Block); tests/web-palette.test.ts prüft die Gleichheit.
  // --accent-text-raised und --error stehen nur für die Prüfung und die Vorschau hier.
  const STANDARD_VALUES = {
    light: {
      "--bg": "#ffffff", "--sidebar": "#f5f6f8", "--raised": "#ffffff", "--ink": "#1a1c20", "--muted": "#5c626c",
      "--placeholder": "#6b717b", "--line": "#e4e6ea", "--hover": "#eceef1", "--active": "#e2e9f5", "--accent": "#1f6fd6",
      "--accent-ink": "#ffffff", "--accent-text": "#1f6fd6", "--accent-text-raised": "#1f6fd6", "--bubble": "#e8effb",
      "--bubble-ink": "#14233a", "--code": "#f4f5f7", "--error": "#b42318",
    },
    dark: {
      "--bg": "#1f2023", "--sidebar": "#18191b", "--raised": "#27292d", "--ink": "#e7e8eb", "--muted": "#a2a7b0",
      "--placeholder": "#8c929c", "--line": "#303237", "--hover": "#2a2c30", "--active": "#25324a", "--accent": "#5b9bf0",
      "--accent-ink": "#0d1726", "--accent-text": "#5b9bf0", "--accent-text-raised": "#5b9bf0", "--bubble": "#283548",
      "--bubble-ink": "#e6eefb", "--code": "#17181a", "--error": "#f2877d",
    },
  };

  // „Wald und Rot“ aus Issue #1052 unverändert; die Ableitung liefert dieselben Rollen, diese Werte gehen vor.
  const WALD_ROT_VALUES = {
    light: {
      "--bg": "#fbfaf6", "--sidebar": "#edf2ee", "--raised": "#ffffff", "--ink": "#171717", "--muted": "#4e5a53",
      "--placeholder": "#5f6a63", "--line": "#d3ddd6", "--hover": "#e2ebe5", "--active": "#d5e3d9", "--accent": "#b3121e",
      "--accent-ink": "#ffffff", "--accent-text": "#b3121e", "--accent-text-raised": "#b3121e", "--bubble": "#dce8df",
      "--bubble-ink": "#0b2a1c", "--code": "#eef1ec", "--error": "#b42318",
    },
    dark: {
      "--bg": "#171717", "--sidebar": "#0b2a1c", "--raised": "#0e3022", "--ink": "#ece8de", "--muted": "#b0ab9f",
      "--placeholder": "#a29d92", "--line": "#1d4a36", "--hover": "#12382a", "--active": "#184232", "--accent": "#b3121e",
      "--accent-ink": "#ffffff", "--accent-text": "#e5484d", "--accent-text-raised": "#f17377", "--bubble": "#12382a",
      "--bubble-ink": "#ece8de", "--code": "#0f0f0f", "--error": "#f2877d",
    },
  };

  /**
   * Die Paletten in der Reihenfolge der Auswahl. dark: Grund im Dunkelmodus und
   * Tinte im Hellmodus; light: Papier im Hellmodus und Text im Dunkelmodus;
   * accent: Handlungsfarbe; surface: Zweitfarbe für Seitenleiste und Blasen.
   * paper: eigenes Papier im Hellmodus statt light. accentText: Akzent als
   * Schrift, falls vorgegeben (wird nur angehoben, wenn er nicht reicht).
   * accentDark: andere Akzentfläche im Dunkelmodus. text: Mindestkontrast für
   * Text. fixed: feste Werte, die der Ableitung vorgehen. favicon: Tab-Symbol.
   */
  /**
   * @typedef {{ id: string, name: string, dark: string, light: string, accent: string, favicon: string,
   *   surface?: string, paper?: string, accentDark?: string, text?: number,
   *   accentText?: { light?: string, dark?: string },
   *   fixed?: { light?: Record<string, string>, dark?: Record<string, string> } }} Palette
   */
  /** @type {Palette[]} */
  const PALETTES = [
    { id: STANDARD, name: "Standard", dark: "#1f2023", light: "#ffffff", accent: "#1f6fd6", favicon: DEFAULT_FAVICON, fixed: STANDARD_VALUES },
    { id: "tybo-orange", name: "tybo Orange", dark: "#141311", light: "#ECE8DE", accent: "#EA5B1C", accentText: { dark: "#FF8A52" }, favicon: DEFAULT_FAVICON },
    { id: "wald-rot", name: "Wald und Rot", dark: "#171717", light: "#ECE8DE", surface: "#0B2A1C", accent: "#B3121E", favicon: "/favicon-wald-rot.svg", fixed: WALD_ROT_VALUES },
    { id: "orchidee", name: "Orchidee", dark: "#400849", light: "#F6E3F2", surface: "#E7B0DE", accent: "#FF5A1F", accentText: { light: "#A8360A" }, favicon: "/favicon-orchidee.svg" },
    { id: "poseidon", name: "Poseidon", dark: "#092B38", light: "#EEF4F6", surface: "#5AA9CF", accent: "#E2552A", favicon: "/favicon-poseidon.svg" },
    { id: "mitternacht-gold", name: "Mitternacht und Gold", dark: "#0E1B33", light: "#F4F1EA", accent: "#F7B733", favicon: "/favicon-mitternacht-gold.svg" },
    { id: "aubergine", name: "Aubergine", dark: "#3B1F2B", light: "#F3E7E4", accent: "#FF2E88", favicon: "/favicon-aubergine.svg" },
    { id: "nachtgruen", name: "Nachtgrün", dark: "#10241C", light: "#E9DFCF", accent: "#FF7A1A", favicon: "/favicon-nachtgruen.svg" },
    { id: "kontrast", name: "Hoher Kontrast", dark: "#000000", light: "#FFFFFF", accent: "#0037B3", accentDark: "#FFD60A", text: 7, favicon: "/favicon-kontrast.svg" },
  ];

  // --- Farbrechnung ----------------------------------------------------------

  /** @param {string} hex */
  function rgb(hex) {
    const n = parseInt(hex.slice(1), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }

  /** @param {number[]} c */
  function toHex(c) {
    return "#" + c.map(v => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, "0")).join("");
  }

  /** Mischung in sRGB wie color-mix(in srgb): t = Anteil von b. @param {string} a @param {string} b @param {number} t */
  function mix(a, b, t) {
    const x = rgb(a);
    const y = rgb(b);
    return toHex(x.map((v, i) => v + (y[i] - v) * t));
  }

  /** Relative Leuchtdichte nach WCAG 2. @param {string} hex */
  function luminance(hex) {
    const c = rgb(hex).map(v => v / 255).map(v => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  }

  /** Kontrastverhältnis nach WCAG 2. @param {string} a @param {string} b */
  function contrast(a, b) {
    const x = luminance(a);
    const y = luminance(b);
    return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
  }

  /**
   * Hebt fg schrittweise Richtung target (dann Richtung Weiß oder Schwarz) an,
   * bis es auf allen Hintergründen mindestens ratio erreicht.
   * @param {string} fg @param {string[]} backgrounds @param {number} ratio @param {string} target
   */
  function ensure(fg, backgrounds, ratio, target) {
    const ok = (/** @type {string} */ c) => backgrounds.every(bg => contrast(c, bg) >= ratio);
    const extreme = luminance(target) > 0.18 ? "#ffffff" : "#000000";
    for (const goal of [target, extreme]) {
      for (let step = 0; step <= 50; step++) {
        const c = mix(fg, goal, step / 50);
        if (ok(c)) return c;
      }
      fg = goal;
    }
    return extreme;
  }

  /** Schrift auf einer Akzentfläche: hell, wenn es reicht, sonst die dunkle Grundfarbe, sonst Schwarz. @param {string} fill @param {string} darkInk @param {number} ratio */
  function inkOn(fill, darkInk, ratio) {
    for (const c of ["#ffffff", darkInk, "#000000"]) if (contrast(c, fill) >= ratio) return c;
    return contrast("#ffffff", fill) > contrast("#000000", fill) ? "#ffffff" : "#000000";
  }

  /** Mindestkontraste einer Palette: Text (4,5:1 bzw. 7:1) und Bedienelemente, Symbole, Fokus (3:1) */
  /** @param {Palette} p */
  function minima(p) {
    return { text: p.text || 4.5, ui: 3 };
  }

  /**
   * Alle Variablen einer Palette für "light" und "dark".
   * @param {Palette} p Palette aus PALETTES
   * @returns {{ light: Record<string, string>, dark: Record<string, string> }}
   */
  function derive(p) {
    const { text, ui } = minima(p);
    const D = p.dark;
    const L = p.light;
    const A = p.accent;
    const S = p.surface;

    // Dunkel: Grund aus der dunklen Farbe, Flächen aus der Zweitfarbe (dunkel genug) oder einer tieferen Stufe
    const darkSurface = S ? (luminance(S) < 0.05 ? S : mix(D, S, 0.16)) : mix(D, "#000000", 0.28);
    /** @type {Record<string, string>} */
    const dk = {};
    dk["--bg"] = D;
    dk["--sidebar"] = darkSurface;
    dk["--raised"] = mix(S ? darkSurface : D, L, 0.06);
    dk["--hover"] = mix(S ? darkSurface : D, L, 0.1);
    // Ausgewählte Zeile und eigene Blase: eine hellere Stufe des Grundtons bzw. der Zweitfarbe (Akzent dort wirkt grau)
    dk["--active"] = S ? mix(darkSurface, S, 0.22) : mix(D, L, 0.15);
    dk["--bubble"] = S ? mix(darkSurface, L, 0.08) : mix(D, L, 0.12);
    dk["--line"] = mix(D, L, p.text ? 0.45 : 0.14);
    dk["--code"] = mix(D, "#000000", 0.4);
    const dkText = [dk["--bg"], dk["--sidebar"], dk["--raised"], dk["--hover"], dk["--active"]];
    dk["--ink"] = ensure(L, [...dkText, dk["--code"], dk["--bubble"]], text, "#ffffff");
    dk["--muted"] = ensure(mix(L, D, p.text ? 0.1 : 0.3), dkText, text, L);
    dk["--placeholder"] = ensure(mix(L, D, p.text ? 0.15 : 0.4), [dk["--bg"], dk["--raised"], dk["--sidebar"]], text, L);
    dk["--accent"] = p.accentDark || A;
    dk["--accent-ink"] = inkOn(dk["--accent"], D, text);
    const dkAccent = (p.accentText && p.accentText.dark) || dk["--accent"];
    // Als Schrift auf dem Grund, als Fokusrahmen auch auf Karten (3:1)
    dk["--accent-text"] = ensure(ensure(dkAccent, [dk["--bg"]], text, L), [dk["--raised"]], ui, L);
    dk["--accent-text-raised"] = ensure(dk["--accent-text"], [dk["--sidebar"], dk["--raised"], dk["--hover"], dk["--bubble"]], text, L);
    dk["--accent-text-raised"] = ensure(dk["--accent-text-raised"], [dk["--active"]], ui, L);
    dk["--bubble-ink"] = ensure(L, [dk["--bubble"]], text, "#ffffff");
    dk["--error"] = ensure("#f2877d", [dk["--bg"], dk["--raised"], dk["--sidebar"]], text, "#ffffff");

    // Hell: Papier aus der hellen Farbe, Tinte aus der dunklen
    const P = p.paper || L;
    const lightSurface = S ? mix(P, S, 0.2) : mix(P, D, 0.045);
    /** @type {Record<string, string>} */
    const lt = {};
    lt["--bg"] = P;
    lt["--sidebar"] = lightSurface;
    lt["--raised"] = mix(P, "#ffffff", 0.7);
    lt["--hover"] = mix(lightSurface, D, 0.06);
    lt["--active"] = S ? mix(P, S, 0.4) : mix(lightSurface, A, 0.16);
    lt["--bubble"] = S ? mix(P, S, 0.34) : mix(P, A, 0.16);
    lt["--line"] = mix(P, D, p.text ? 0.5 : 0.14);
    lt["--code"] = mix(P, D, 0.05);
    const ltText = [lt["--bg"], lt["--sidebar"], lt["--raised"], lt["--hover"], lt["--active"]];
    lt["--ink"] = ensure(D, [...ltText, lt["--code"], lt["--bubble"]], text, "#000000");
    lt["--muted"] = ensure(mix(D, P, p.text ? 0.1 : 0.3), ltText, text, D);
    lt["--placeholder"] = ensure(mix(D, P, p.text ? 0.15 : 0.38), [lt["--bg"], lt["--raised"], lt["--sidebar"]], text, D);
    lt["--accent"] = A;
    lt["--accent-ink"] = inkOn(A, D, text);
    const ltAccent = (p.accentText && p.accentText.light) || A;
    lt["--accent-text"] = ensure(ensure(ltAccent, [lt["--bg"]], text, D), [lt["--raised"]], ui, D);
    lt["--accent-text-raised"] = ensure(lt["--accent-text"], [lt["--sidebar"], lt["--raised"], lt["--hover"], lt["--bubble"]], text, D);
    lt["--accent-text-raised"] = ensure(lt["--accent-text-raised"], [lt["--active"]], ui, D);
    lt["--bubble-ink"] = ensure(D, [lt["--bubble"]], text, "#000000");
    lt["--error"] = ensure("#b42318", [lt["--bg"], lt["--raised"], lt["--sidebar"]], text, "#000000");

    const fixed = p.fixed || {};
    return { light: { ...lt, ...(fixed.light || {}) }, dark: { ...dk, ...(fixed.dark || {}) } };
  }

  /** @type {Map<string, { light: Record<string, string>, dark: Record<string, string> }>} */
  const derived = new Map();
  /** @param {string} id */
  function valuesOf(id) {
    let v = derived.get(id);
    if (!v) {
      v = derive(byId(id) || PALETTES[0]);
      derived.set(id, v);
    }
    return v;
  }

  /** @param {unknown} id */
  function byId(id) {
    return PALETTES.find(p => p.id === id) || null;
  }


  /** Sichtbare Angaben für die Auswahl: Name und drei Farbtupfer (dunkel, hell, Akzent) */
  function list() {
    return PALETTES.map(p => ({ id: p.id, name: p.name, swatches: [p.dark, p.paper || p.light, p.accent], favicon: p.favicon }));
  }

  return Object.freeze({
    AUTO, STANDARD, VARS, list, byId, derive, values: valuesOf,
    ids: () => PALETTES.map(p => p.id),
    color: Object.freeze({ mix, contrast, luminance, ensure }),
  });
})();

// Hell und Dunkel, Palette anwenden, Saison
(function (core) {
  const { AUTO, STANDARD, VARS, byId } = core;
  // Schlüssel bleibt trotz Umbenennung in tybo (Issue #100), sonst wäre die Wahl weg
  const STORAGE_KEY = "tybo-theme";
  const PALETTE_KEY = "tybo-palette";
  const CHOICES = ["system", "light", "dark"];
  // Ende der Saison: 16.1.2027, 0:00 Uhr in Berlin. Im Januar gilt dort
  // Winterzeit (UTC+1), das ist 15.1.2027, 23:00 Uhr UTC.
  const SEASON = Object.freeze({ palette: "wald-rot", until: Date.UTC(2027, 0, 15, 23, 0, 0) });
  // setTimeout trägt höchstens rund 24,8 Tage; länger in Schritten von einem Tag
  const DAY_MS = 24 * 60 * 60 * 1000;

  // --- Hell und Dunkel -------------------------------------------------------

  /** "light" | "dark" | "system"; alles andere gilt als "system". */
  /** @param {unknown} value */
  function normalize(value) {
    return value === "light" || value === "dark" ? value : "system";
  }

  function storage() {
    // Schon der Zugriff auf window.localStorage kann werfen (Cookies gesperrt)
    return window.localStorage;
  }

  function read() {
    try {
      return normalize(storage().getItem(STORAGE_KEY));
    } catch {
      return "system";
    }
  }

  /** Speichert die Wahl; false, wenn der Browser das nicht zulässt. */
  /** @param {unknown} choice */
  function save(choice) {
    try {
      storage().setItem(STORAGE_KEY, normalize(choice));
      return true;
    } catch {
      return false;
    }
  }

  /** Dunkel bei Wahl „Dunkel“ oder bei System, wenn das Gerät dunkel ist */
  function darkNow() {
    const theme = normalize(document.documentElement.dataset.theme);
    if (theme !== "system") return theme === "dark";
    try {
      return typeof window.matchMedia === "function" && window.matchMedia("(prefers-color-scheme: dark)").matches;
    } catch {
      return false;
    }
  }

  /**
   * Wendet die Wahl an: data-theme, die Farben der Palette für den jetzt
   * geltenden Modus und die Meta-Tags für die Browserleiste. Bei Hell oder
   * Dunkel tragen beide theme-color-Tags denselben festen Wert, bei System
   * wieder je ihren Wert für die Media-Abfrage.
   */
  /** @param {unknown} choice */
  function apply(choice) {
    const theme = normalize(choice);
    const root = document.documentElement;
    if (theme === "system") delete root.dataset.theme;
    else root.dataset.theme = theme;
    const values = core.values(current.palette);
    paint(current.palette === STANDARD ? null : values[darkNow() ? "dark" : "light"]);
    const colors = { light: values.light["--bg"], dark: values.dark["--bg"] };
    for (const meta of document.querySelectorAll('meta[name="theme-color"]')) {
      const media = meta.getAttribute("media") || "";
      const own = media.includes("dark") ? colors.dark : colors.light;
      meta.setAttribute("content", theme === "system" ? own : colors[theme]);
    }
    const scheme = document.querySelector('meta[name="color-scheme"]');
    if (scheme) scheme.setAttribute("content", theme === "system" ? "light dark" : theme);
    return theme;
  }

  /** Setzt die Variablen an <html> oder nimmt sie weg (null: Standardpalette aus style.css). */
  /** @param {Record<string, string> | null} values */
  function paint(values) {
    const style = /** @type {any} */ (document.documentElement).style;
    if (!style || typeof style.setProperty !== "function") return;
    for (const name of VARS) {
      if (values && values[name]) style.setProperty(name, values[name]);
      else style.removeProperty(name);
    }
  }

  /** Aktuell angewendete Wahl, abgelesen am Dokument. */
  function currentTheme() {
    return normalize(document.documentElement.dataset.theme);
  }

  /** Wahl des Nutzers: sofort anwenden, dann speichern. */
  /** @param {unknown} choice */
  function choose(choice) {
    const theme = apply(choice);
    save(theme);
    return theme;
  }

  // --- Paletten --------------------------------------------------------------

  /** "auto" oder eine bekannte Kennung; alles andere gilt als "auto". */
  /** @param {unknown} value */
  function normalizePalette(value) {
    return typeof value === "string" && byId(value) ? value : AUTO;
  }

  function readPalette() {
    try {
      return normalizePalette(storage().getItem(PALETTE_KEY));
    } catch {
      return AUTO;
    }
  }

  /** @param {string} choice */
  function savePalette(choice) {
    try {
      storage().setItem(PALETTE_KEY, choice);
      return true;
    } catch {
      return false;
    }
  }

  /** Gilt die Saisonpalette zum Zeitpunkt now (Millisekunden seit 1970)? */
  /** @param {number} now */
  function seasonActive(now) {
    return now < SEASON.until;
  }

  /** Palette, die bei dieser Wahl zum Zeitpunkt now gilt */
  /** @param {unknown} choice @param {number} [now] */
  function effective(choice, now) {
    const c = normalizePalette(choice);
    if (c !== AUTO) return c;
    return seasonActive(typeof now === "number" ? now : Date.now()) ? SEASON.palette : STANDARD;
  }

  /** Gewählt und angewendet; choice "auto" oder Kennung, palette die geltende Kennung */
  /** @type {{ choice: string, palette: string }} */
  const current = { choice: AUTO, palette: STANDARD };

  /**
   * Setzt data-palette, die Farben und das Favicon nach Wahl und Uhrzeit.
   * Gibt die geltende Kennung zurück.
   */
  /** @param {number} [now] */
  function applyPalette(now) {
    const id = effective(current.choice, now);
    current.palette = id;
    const root = document.documentElement;
    if (id === STANDARD) delete root.dataset.palette;
    else root.dataset.palette = id;
    const palette = byId(id) || byId(STANDARD);
    const favicon = palette ? palette.favicon : "/favicon.svg";
    const icon = document.querySelector('link[rel="icon"]');
    if (icon && icon.getAttribute("href") !== favicon) icon.setAttribute("href", favicon);
    apply(currentTheme());
    return id;
  }

  /** Wahl in den Einstellungen (local) oder vom Server (remote, anderes Gerät) */
  /** @type {{ local: number, holds: number, remote: Array<() => void> }} */
  const changes = { local: 0, holds: 0, remote: [] };

  /**
   * Wahl sofort anwenden und lokal merken. Gibt die normalisierte Wahl zurück.
   * Mit origin "remote" (Abgleich mit dem Server) erfahren das die
   * Abonnenten (offene Einstellung „Farben“).
   */
  /** @param {unknown} choice @param {"local" | "remote"} [origin] */
  function choosePalette(choice, origin) {
    current.choice = normalizePalette(choice);
    savePalette(current.choice);
    applyPalette();
    if (origin === "remote") {
      for (const fn of changes.remote.slice()) fn();
    } else changes.local++;
    return current.choice;
  }

  /** Stellt beim Ende der Saison um, auch wenn die Seite so lange offen bleibt. */
  function scheduleSeasonEnd() {
    const left = SEASON.until - Date.now();
    if (left <= 0 || typeof setTimeout !== "function") return;
    setTimeout(() => {
      applyPalette();
      scheduleSeasonEnd();
    }, Math.min(left + 1000, DAY_MS));
  }

  window.WebTheme = {
    CHOICES, STORAGE_KEY, normalize, read, save, apply, current: currentTheme, choose,
    palettes: {
      AUTO, STANDARD, STORAGE_KEY: PALETTE_KEY, VARS,
      season: { palette: SEASON.palette, until: SEASON.until, active: seasonActive },
      list: core.list, values: core.values, derive: core.derive, color: core.color, ids: core.ids,
      normalize: normalizePalette, effective,
      choice: () => current.choice,
      current: () => current.palette,
      choose: choosePalette,
      apply: applyPalette,
      /** Zähler lokaler Wahlen: ein Abgleich, der eine neuere Wahl überholen würde, verwirft sich */
      localChanges: () => changes.local,
      /** Speichern läuft (Einstellungen): der Abgleich übernimmt bis zur Freigabe nichts */
      hold() {
        changes.holds++;
        let open = true;
        return () => { if (open) { open = false; changes.holds--; } };
      },
      held: () => changes.holds > 0,
      /** @param {() => void} fn */
      onRemoteChange(fn) {
        changes.remote.push(fn);
        return () => { changes.remote = changes.remote.filter(f => f !== fn); };
      },
    },
  };
  current.choice = readPalette();
  applyPalette();
  apply(read());
  if (typeof document.addEventListener === "function") {
    // Das Favicon steht im <head> erst nach diesem Skript
    document.addEventListener("DOMContentLoaded", () => applyPalette());
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState !== "hidden") applyPalette();
    });
  }
  // System-Hell/Dunkel wechselt (abends, Kontrollzentrum): Farben der Palette nachziehen
  try {
    const media = typeof window.matchMedia === "function" ? window.matchMedia("(prefers-color-scheme: dark)") : null;
    if (media && typeof media.addEventListener === "function") media.addEventListener("change", () => apply(currentTheme()));
  } catch {
    // ohne Media-Abfrage bleibt es beim Stand des Ladens
  }
  scheduleSeasonEnd();
})(TyboPaletteCore);

// Abgleich mit dem Server (Issue #1055): Die Wahl liegt beim Nutzer, damit
// Mac, Handy und App gleich aussehen. Beim Laden und bei jedem Sichtbarwerden
// GET /api/appearance; weicht die Antwort von der lokalen Wahl ab (anderes
// Gerät), gilt sie sofort. Fehler, fehlende Anmeldung (401 auf der
// Anmeldeseite) und ältere Server ohne Route lassen die lokale Wahl stehen.
// Nur die jüngste Anfrage zählt; eine inzwischen getroffene lokale Wahl oder
// ein laufendes Speichern schlägt die Antwort.
(function (palettes) {
  if (!palettes || typeof window.fetch !== "function") return;
  const get = window.fetch.bind(window);
  let seq = 0;

  async function sync() {
    if (document.visibilityState === "hidden") return;
    if (window.location && window.location.pathname === "/login") return;
    const mine = ++seq;
    const before = palettes.localChanges();
    let data = null;
    try {
      const res = await get("/api/appearance", { credentials: "same-origin", headers: { Accept: "application/json" } });
      if (!res.ok) return;
      data = await res.json();
    } catch {
      return;
    }
    if (mine !== seq || before !== palettes.localChanges() || palettes.held()) return;
    if (!data || typeof data.palette !== "string") return;
    if (palettes.normalize(data.palette) === palettes.choice()) return;
    palettes.choose(data.palette, "remote");
  }

  palettes.sync = sync;
  if (typeof document.addEventListener === "function") {
    document.addEventListener("DOMContentLoaded", () => { sync().catch(() => {}); });
    document.addEventListener("visibilitychange", () => { sync().catch(() => {}); });
  }
})(window.WebTheme && window.WebTheme.palettes);
