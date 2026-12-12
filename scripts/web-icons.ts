/**
 * Symbole der WebUI: das Zeichen „Prompt-t“ (orange Kachel, links ein
 * Eingabezeichen in Creme, rechts ein kleines t in Fast-Schwarz).
 *
 * Erzeugt in src/web/public:
 * - favicon.svg: Kleinschnitt (MARK_SMALL) mit Umschaltung, helles System
 *   orange Kachel, dunkles System cremefarbene Kachel mit orangem Winkel
 * - icon-192.png, icon-512.png: Standardschnitt (MARK), abgerundete Kachel,
 *   Ecken durchsichtig (Issue #224)
 * - icon-maskable-512.png, apple-touch-icon.png: Standardschnitt, randlos;
 *   das System schneidet selbst zu, das Zeichen ist auf die sichere Zone
 *   verkleinert
 *
 * Ohne neue Abhängigkeit: Das Zeichen besteht aus einfachen Flächen (Kachel,
 * Striche mit runden Enden, Viertelbogen), deren Abdeckung sich je Pixel mit
 * 8 x 8 Stichproben ausrechnen lässt (Kantenglättung). Das PNG entsteht mit
 * node:zlib und einer eigenen CRC-32. Gleiche Eingaben ergeben dieselben
 * Bilddaten; ein Test vergleicht die Dateien im Repo mit einer frischen
 * Berechnung.
 *
 * Aufruf: bun run scripts/web-icons.ts
 */

import { deflateSync } from "node:zlib";
import { writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

/** Farben des Zeichens, aus der Palette der Oberfläche */
export const MARK_COLORS = {
  orange: "#EA5B1C",
  cream: "#ECE8DE",
  ink: "#141311",
} as const;

/**
 * Farben des Favicons: Kachel, Winkel und t, jeweils für helles und dunkles
 * System. Standard ist die orange Kachel; im dunklen System die cremefarbene
 * Kachel mit orangem Winkel.
 */
export interface FaviconColors {
  light: { tile: string; chevron: string; letter: string };
  dark: { tile: string; chevron: string; letter: string };
}

export const FAVICON_COLORS: FaviconColors = {
  light: { tile: MARK_COLORS.orange, chevron: MARK_COLORS.cream, letter: MARK_COLORS.ink },
  dark: { tile: MARK_COLORS.cream, chevron: MARK_COLORS.orange, letter: MARK_COLORS.ink },
};

/**
 * Palette „Wald und Rot“ (Issue #1052, Zeichen nach Entscheidung vom
 * 9.12.2026): Kachel Kaminrot, Winkel Creme, t Fast-Schwarz, ohne Umkehr im
 * dunklen System. So sieht das rote Zeichen überall gleich aus (tybo.ai,
 * iPhone-App). Das t erreicht auf Kaminrot nur 2,7:1; das ist bewusst so
 * entschieden und die einzige Ausnahme von MARK_MIN_CONTRAST.
 */
export const WALD_ROT_RED = "#B3121E";
const WALD_ROT_MARK = { tile: WALD_ROT_RED, chevron: MARK_COLORS.cream, letter: MARK_COLORS.ink };
export const FAVICON_WALD_ROT_COLORS: FaviconColors = { light: WALD_ROT_MARK, dark: WALD_ROT_MARK };

/**
 * Favicons der Farbpaletten (Issue #1055): Kachel in der Akzentfarbe, Winkel
 * und t in Creme oder Fast-Schwarz, je nachdem, was auf der Kachel mindestens
 * 3:1 erreicht (wie beim Zeichen bevorzugt der Winkel Creme, das t Dunkel).
 * Im dunklen System die cremefarbene Kachel mit Winkel in der Akzentfarbe,
 * sofern die auf Creme 3:1 erreicht; sonst bleibt die Akzentkachel.
 * „Wald und Rot“ hat feste Farben (FAVICON_WALD_ROT_COLORS).
 * Standard und „tybo Orange“ nutzen favicon.svg. Die Akzente stehen auch in
 * theme.js; tests/web-palette.test.ts prüft die Gleichheit.
 */
export const PALETTE_FAVICON_ACCENTS: Record<string, string> = {
  "wald-rot": WALD_ROT_RED,
  orchidee: "#FF5A1F",
  poseidon: "#E2552A",
  "mitternacht-gold": "#F7B733",
  aubergine: "#FF2E88",
  nachtgruen: "#FF7A1A",
  kontrast: "#0037B3",
};

/** Mindestkontrast für Winkel und t auf der Kachel (Grafik nach WCAG 1.4.11) */
export const MARK_MIN_CONTRAST = 3;

function channel(v: number): number {
  const s = v / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

/** Kontrastverhältnis nach WCAG 2 */
export function contrastRatio(a: string, b: string): number {
  const lum = (hex: string) => {
    const [r, g, bl] = rgb(hex).map(channel);
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** Farbe für ein Teil des Zeichens: bevorzugt, wenn sie reicht, sonst die andere */
function markOn(tile: string, preferred: string, other: string): string {
  if (contrastRatio(preferred, tile) >= MARK_MIN_CONTRAST) return preferred;
  return contrastRatio(other, tile) > contrastRatio(preferred, tile) ? other : preferred;
}

export function paletteFaviconColors(accent: string): FaviconColors {
  const { cream, ink } = MARK_COLORS;
  const light = { tile: accent, chevron: markOn(accent, cream, ink), letter: markOn(accent, ink, cream) };
  const dark = contrastRatio(accent, cream) >= MARK_MIN_CONTRAST ? { tile: cream, chevron: accent, letter: ink } : { ...light };
  return { light, dark };
}

/** Farben des Favicons einer Palette; feste Farben gehen vor der Ableitung */
export function faviconColorsFor(id: string): FaviconColors {
  if (id === "wald-rot") return FAVICON_WALD_ROT_COLORS;
  return paletteFaviconColors(PALETTE_FAVICON_ACCENTS[id]);
}

export function paletteFaviconFile(id: string): string {
  return `favicon-${id}.svg`;
}

/**
 * Maße eines Schnitts auf dem Raster 0..view, alle als Mittellinien von
 * Strichen der Stärke stroke mit runden Enden. Der Winkel: Spitze bei
 * (tipX, tipY), zwei Arme unter 45 Grad, je arm nach links oben und links
 * unten. Das t: Stamm auf der Achse stemX von top bis curveY, dort ein
 * Viertelbogen (Radius der Mittellinie gleich stroke) nach rechts und ein Fuß
 * bis footEnd. Der Querstrich: auf der Höhe barY, barLeft nach links und
 * barRight nach rechts von der Stammachse.
 */
export interface MarkGeometry {
  view: number;
  tileRadius: number;
  stroke: number;
  tipX: number;
  tipY: number;
  arm: number;
  stemX: number;
  top: number;
  curveY: number;
  footEnd: number;
  barY: number;
  barLeft: number;
  barRight: number;
}

/** Standardschnitt, ab etwa 48 px */
export const MARK: MarkGeometry = {
  view: 1024, tileRadius: 230, stroke: 120, tipX: 349, tipY: 508, arm: 150,
  stemX: 616, top: 222, curveY: 652, footEnd: 800, barY: 408, barLeft: 108, barRight: 160,
};

/** Kleinschnitt für 16 bis 32 px: Strich 2 px bei 16, Stamm, Querstrich und Fuß auf ganzen Pixeln */
export const MARK_SMALL: MarkGeometry = {
  view: 1024, tileRadius: 230, stroke: 128, tipX: 344, tipY: 480, arm: 160,
  stemX: 640, top: 192, curveY: 640, footEnd: 800, barY: 384, barLeft: 112, barRight: 144,
};

/** Sichere Zone eines maskierbaren Symbols: Kreis mit 80 % Durchmesser */
export const MASKABLE_SAFE_DIAMETER = 0.8;

export type IconVariant = "any" | "maskable";

export interface IconFile {
  name: string;
  size: number;
  variant: IconVariant;
}

/** Symbole des Manifests (src/web/manifest.ts) */
export const ICON_FILES: IconFile[] = [
  { name: "icon-192.png", size: 192, variant: "any" },
  { name: "icon-512.png", size: 512, variant: "any" },
  { name: "icon-maskable-512.png", size: 512, variant: "maskable" },
];

/** Home-Bildschirm-Symbol für iOS: randlos, ohne durchsichtige Pixel */
export const TOUCH_ICON: IconFile = { name: "apple-touch-icon.png", size: 180, variant: "maskable" };

export const FAVICON_FILE = "favicon.svg";
export const FAVICON_WALD_ROT_FILE = "favicon-wald-rot.svg";

const SAMPLES = 8;

function rgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** Punkt im abgerundeten Quadrat 0..view mit Eckradius r */
function inRoundedSquare(x: number, y: number, view: number, r: number): boolean {
  if (x < 0 || y < 0 || x > view || y > view) return false;
  const cx = Math.min(Math.max(x, r), view - r);
  const cy = Math.min(Math.max(y, r), view - r);
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
}

/** Abstand zum Rand des abgerundeten Quadrats, innen negativ */
function squareDistance(x: number, y: number, view: number, r: number): number {
  const half = view / 2;
  const qx = Math.abs(x - half) - (half - r);
  const qy = Math.abs(y - half) - (half - r);
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

/** Abstand zum Rand eines Strichs mit runden Enden (Achse von 1 nach 2, halbe Stärke r), innen negativ */
function strokeDistance(x: number, y: number, x1: number, y1: number, x2: number, y2: number, r: number): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const t = Math.min(1, Math.max(0, ((x - x1) * dx + (y - y1) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(x - (x1 + t * dx), y - (y1 + t * dy)) - r;
}

/** Enden der beiden Arme des Winkels: oben und unten, jeweils links der Spitze */
export function chevronEnds(m: MarkGeometry): { topX: number; topY: number; bottomX: number; bottomY: number } {
  return { topX: m.tipX - m.arm, topY: m.tipY - m.arm, bottomX: m.tipX - m.arm, bottomY: m.tipY + m.arm };
}

/** Mittelpunkt des Viertelbogens zwischen Stamm und Fuß und die Höhe der Fußachse */
function arcCenter(m: MarkGeometry): { cx: number; cy: number; footY: number } {
  return { cx: m.stemX + m.stroke, cy: m.curveY, footY: m.curveY + m.stroke };
}

/** Abstand zum Rand des Winkels (Eingabezeichen), innen negativ */
function chevronDistance(x: number, y: number, m: MarkGeometry): number {
  const e = chevronEnds(m);
  const r = m.stroke / 2;
  return Math.min(strokeDistance(x, y, e.topX, e.topY, m.tipX, m.tipY, r), strokeDistance(x, y, e.bottomX, e.bottomY, m.tipX, m.tipY, r));
}

/**
 * Abstand zum Rand des t (Stamm, Viertelbogen, Fuß, Querstrich), innen
 * negativ. Das Vorzeichen stimmt genau; der Betrag ist nie größer als der
 * wahre Abstand, weil der Bogen nur in seinem Viertel zählt und dort als
 * ganzer Ring gerechnet wird.
 */
function letterDistance(x: number, y: number, m: MarkGeometry): number {
  const { cx, cy, footY } = arcCenter(m);
  const r = m.stroke / 2;
  let d = Math.min(
    strokeDistance(x, y, m.stemX, m.top, m.stemX, cy, r),
    strokeDistance(x, y, cx, footY, m.footEnd, footY, r),
    strokeDistance(x, y, m.stemX - m.barLeft, m.barY, m.stemX + m.barRight, m.barY, r),
  );
  if (x <= cx && y >= cy) d = Math.min(d, Math.abs(Math.hypot(x - cx, y - cy) - m.stroke) - r);
  return d;
}

/** Punkt im Winkel (Eingabezeichen) */
export function inChevron(x: number, y: number, m: MarkGeometry): boolean {
  return chevronDistance(x, y, m) <= 0;
}

/** Punkt im t (Stamm, Viertelbogen, Fuß oder Querstrich) */
export function inLetter(x: number, y: number, m: MarkGeometry): boolean {
  return letterDistance(x, y, m) <= 0;
}

/**
 * Größter Abstand eines Punkts des Zeichens von der Mitte der Kachel. Jeder
 * Punkt liegt höchstens eine halbe Strichstärke neben einer Mittellinie; auf
 * einer geraden Mittellinie ist ein Endpunkt am weitesten weg, auf dem
 * Viertelbogen ein Endpunkt oder, wenn der Bogen von der Mitte weg zeigt, sein
 * Scheitel.
 */
export function markReach(m: MarkGeometry): number {
  const c = m.view / 2;
  const e = chevronEnds(m);
  const { cx, cy, footY } = arcCenter(m);
  const ends = [
    [e.topX, e.topY], [e.bottomX, e.bottomY], [m.tipX, m.tipY],
    [m.stemX, m.top], [m.stemX, cy], [cx, footY], [m.footEnd, footY],
    [m.stemX - m.barLeft, m.barY], [m.stemX + m.barRight, m.barY],
  ];
  const axis = [...ends.map(([x, y]) => Math.hypot(x - c, y - c))];
  if (cx <= c && cy >= c) axis.push(Math.hypot(cx - c, cy - c) + m.stroke);
  return Math.max(...axis) + m.stroke / 2;
}

/**
 * Maskierbar: Der Grund füllt randlos die ganze Fläche (die Maske des Systems
 * schneidet ihn zu). Das Zeichen bleibt in voller Größe, solange es in der
 * sicheren Zone liegt, sonst wird es um die Mitte verkleinert.
 */
export function maskableScale(m: MarkGeometry = MARK): number {
  return Math.min(1, (MASKABLE_SAFE_DIAMETER * m.view) / 2 / markReach(m));
}

function num(v: number): string {
  return String(Math.round(v * 100) / 100);
}

/** SVG-Pfade des Winkels und des t: geschlossene Umrisse, keine Konturen */
export function markPaths(m: MarkGeometry): { chevron: string; letter: string } {
  const r = m.stroke / 2;
  const o = r * Math.SQRT1_2;
  const e = chevronEnds(m);
  const chevron = `M${num(e.topX + o)} ${num(e.topY - o)}L${num(m.tipX + o)} ${num(m.tipY - o)}A${r} ${r} 0 0 1 ${num(m.tipX + o)} ${num(m.tipY + o)}`
    + `L${num(e.bottomX + o)} ${num(e.bottomY + o)}A${r} ${r} 0 0 1 ${num(e.bottomX - o)} ${num(e.bottomY - o)}`
    + `L${num(m.tipX - 2 * o)} ${m.tipY}L${num(e.topX - o)} ${num(e.topY + o)}A${r} ${r} 0 0 1 ${num(e.topX + o)} ${num(e.topY - o)}Z`;
  const { cx, cy, footY } = arcCenter(m);
  const inner = m.stroke - r;
  const outer = m.stroke + r;
  const stem = `M${m.stemX - r} ${m.top}A${r} ${r} 0 0 1 ${m.stemX + r} ${m.top}V${cy}`
    + `A${inner} ${inner} 0 0 0 ${cx} ${footY - r}H${m.footEnd}A${r} ${r} 0 0 1 ${m.footEnd} ${footY + r}`
    + `H${cx}A${outer} ${outer} 0 0 1 ${m.stemX - r} ${cy}Z`;
  const x0 = m.stemX - m.barLeft;
  const x1 = m.stemX + m.barRight;
  const bar = `M${x0} ${m.barY - r}H${x1}A${r} ${r} 0 0 1 ${x1} ${m.barY + r}H${x0}A${r} ${r} 0 0 1 ${x0} ${m.barY - r}Z`;
  return { chevron, letter: stem + bar };
}

/** Nur die Regeln, deren Farbe sich im dunklen System ändert */
function darkRules(colors: FaviconColors): string {
  const parts: string[] = [];
  if (colors.dark.tile !== colors.light.tile) parts.push(`.g{fill:${colors.dark.tile}}`);
  if (colors.dark.chevron !== colors.light.chevron) parts.push(`.w{fill:${colors.dark.chevron}}`);
  if (colors.dark.letter !== colors.light.letter) parts.push(`.t{fill:${colors.dark.letter}}`);
  return parts.join("");
}

/**
 * Inhalt eines Favicons: Kleinschnitt mit Umschaltung für das dunkle System.
 * Ohne Argument favicon.svg (orange Kachel, im dunklen System cremefarbene
 * Kachel mit orangem Winkel).
 */
export function faviconSvg(colors: FaviconColors = FAVICON_COLORS): string {
  const m = MARK_SMALL;
  const { chevron, letter } = markPaths(m);
  const { tile, chevron: wing, letter: ink } = colors.light;
  // Ohne Umschaltung (Akzentkachel auch im dunklen System) keine leere Media-Regel
  const dark = darkRules(colors);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${m.view} ${m.view}">`
    + `<style>.g{fill:${tile}}.w{fill:${wing}}.t{fill:${ink}}${dark ? `@media (prefers-color-scheme:dark){${dark}}` : ""}</style>`
    + `<rect class="g" width="${m.view}" height="${m.view}" rx="${m.tileRadius}"/><path class="w" d="${chevron}"/><path class="t" d="${letter}"/></svg>\n`;
}

/** RGBA-Pixel (Zeile für Zeile) eines Symbols im Standardschnitt */
export function renderIconPixels(size: number, variant: IconVariant): Uint8Array {
  const m = MARK;
  const c = m.view / 2;
  const scale = variant === "maskable" ? maskableScale(m) : 1;
  const colors = { tile: rgb(MARK_COLORS.orange), chevron: rgb(MARK_COLORS.cream), letter: rgb(MARK_COLORS.ink) };
  const out = new Uint8Array(size * size * 4);
  const unit = m.view / size;
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      const i = (py * size + px) * 4;
      // Pixel, die weiter als ihre eigene Breite von jeder Kante entfernt sind, haben eine einzige Farbe
      const centerX = (px + 0.5) * unit;
      const centerY = (py + 0.5) * unit;
      const tileEdge = variant === "maskable" ? -Infinity : squareDistance(centerX, centerY, m.view, m.tileRadius);
      if (tileEdge > unit) continue;
      const markX = c + (centerX - c) / scale;
      const markY = c + (centerY - c) / scale;
      const chevronEdge = chevronDistance(markX, markY, m) * scale;
      const letterEdge = letterDistance(markX, markY, m) * scale;
      if (tileEdge < -unit && Math.abs(chevronEdge) > unit && Math.abs(letterEdge) > unit) {
        const color = letterEdge < 0 ? colors.letter : chevronEdge < 0 ? colors.chevron : colors.tile;
        out.set([color[0], color[1], color[2], 255], i);
        continue;
      }
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < SAMPLES; sy++) {
        for (let sx = 0; sx < SAMPLES; sx++) {
          const x = (px + (sx + 0.5) / SAMPLES) * unit;
          const y = (py + (sy + 0.5) / SAMPLES) * unit;
          const background = variant === "maskable" || inRoundedSquare(x, y, m.view, m.tileRadius);
          if (!background) continue;
          // Winkel und t im (bei maskierbar verkleinerten) Zeichen-Raum
          const mx = c + (x - c) / scale;
          const my = c + (y - c) / scale;
          let color = colors.tile;
          if (inChevron(mx, my, m)) color = colors.chevron;
          if (inLetter(mx, my, m)) color = colors.letter;
          r += color[0];
          g += color[1];
          b += color[2];
          a++;
        }
      }
      if (a > 0) {
        out[i] = Math.round(r / a);
        out[i + 1] = Math.round(g / a);
        out[i + 2] = Math.round(b / a);
      }
      out[i + 3] = Math.round((a / (SAMPLES * SAMPLES)) * 255);
    }
  }
  return out;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const byte of bytes) c = CRC_TABLE[(c ^ byte) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.byteLength, 0);
  head.write(type, 4, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crc]);
}

/** PNG (RGBA, 8 Bit, ohne Zeilenfilter) aus Pixeln */
export function encodePng(size: number, pixels: Uint8Array): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // Bits je Kanal
  ihdr[9] = 6; // RGBA
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    raw.set(pixels.subarray(y * size * 4, (y + 1) * size * 4), y * (size * 4 + 1) + 1);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", new Uint8Array(0)),
  ]);
}

export function renderIcon(file: IconFile): Buffer {
  return encodePng(file.size, renderIconPixels(file.size, file.variant));
}

export const PUBLIC_DIR = resolve(import.meta.dir, "..", "src", "web", "public");

if (import.meta.main) {
  for (const file of [...ICON_FILES, TOUCH_ICON]) {
    await writeFile(join(PUBLIC_DIR, file.name), renderIcon(file));
    console.log(`${file.name} (${file.size} px, ${file.variant}) geschrieben`);
  }
  await writeFile(join(PUBLIC_DIR, FAVICON_FILE), faviconSvg());
  console.log(`${FAVICON_FILE} geschrieben`);
  for (const id of Object.keys(PALETTE_FAVICON_ACCENTS)) {
    await writeFile(join(PUBLIC_DIR, paletteFaviconFile(id)), faviconSvg(faviconColorsFor(id)));
    console.log(`${paletteFaviconFile(id)} geschrieben`);
  }
}
