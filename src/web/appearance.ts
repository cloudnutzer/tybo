/**
 * Farbpalette der WebUI (Issue #1055): GET und PUT /api/appearance.
 *
 * Die Wahl gilt für den Nutzer auf allen Geräten (Browser, installierte
 * Web-App, iPhone-App) und liegt deshalb beim Server, neben den übrigen Daten
 * der WebUI in <dataDir>/appearance.json. Nicht in config/settings.json: die
 * Datei gehört dem Bot, ihr Schema prüft jedes Feld, und eine reine
 * Anzeige-Einstellung hätte dort nichts zu suchen.
 *
 * Werte: "auto" (Standardpalette, während einer Saison deren Palette) oder
 * eine Kennung aus PALETTE_IDS. Dieselbe Liste steht in public/theme.js;
 * tests/web-appearance.test.ts prüft die Gleichheit. Eine fehlende, kaputte
 * oder unbekannte Datei ergibt "auto". Geschrieben wird atomar (temporäre
 * Datei, dann umbenennen), Schreibvorgänge laufen nacheinander.
 *
 * theme.js hält die Wahl zusätzlich in localStorage, damit die Palette vor
 * dem ersten Zeichnen steht; app.js gleicht beim Start und beim
 * Sichtbarwerden mit GET ab.
 */

import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { json, methodNotAllowed, parseObject } from "./route-http";

export const APPEARANCE_PATH = "/api/appearance";
export const APPEARANCE_FILE = "appearance.json";
export const PALETTE_AUTO = "auto";

/** Kennungen in der Reihenfolge der Auswahl, wie PALETTES in public/theme.js */
export const PALETTE_IDS = [
  "standard", "tybo-orange", "wald-rot", "orchidee", "poseidon", "mitternacht-gold", "aubergine", "nachtgruen", "kontrast",
] as const;

export const APPEARANCE_TEXT = {
  invalid: "Unbekannte Palette",
  failed: "Farben konnten nicht gespeichert werden",
} as const;

export interface AppearanceData {
  palette: string;
  updatedAt?: string;
}

export function isPaletteChoice(value: unknown): value is string {
  return value === PALETTE_AUTO || (typeof value === "string" && (PALETTE_IDS as readonly string[]).includes(value));
}

export class AppearanceStore {
  readonly file: string;
  private readonly now: () => number;
  private chain: Promise<unknown> = Promise.resolve();

  constructor(options: { file: string; now?: () => number }) {
    this.file = options.file;
    this.now = options.now ?? Date.now;
  }

  static fileIn(dataDir: string): string {
    return join(dataDir, APPEARANCE_FILE);
  }

  async read(): Promise<AppearanceData> {
    try {
      const parsed = JSON.parse(await readFile(this.file, "utf8"));
      if (parsed && typeof parsed === "object" && isPaletteChoice(parsed.palette)) {
        return { palette: parsed.palette, ...(typeof parsed.updatedAt === "string" ? { updatedAt: parsed.updatedAt } : {}) };
      }
    } catch {
      // Fehlt oder unlesbar: wie „Automatisch“
    }
    return { palette: PALETTE_AUTO };
  }

  write(palette: string): Promise<AppearanceData> {
    if (!isPaletteChoice(palette)) return Promise.reject(new Error(APPEARANCE_TEXT.invalid));
    const run = this.chain.then(async () => {
      const data: AppearanceData = { palette, updatedAt: new Date(this.now()).toISOString() };
      await mkdir(dirname(this.file), { recursive: true });
      const tmp = `${this.file}.${process.pid}.tmp`;
      await writeFile(tmp, JSON.stringify(data, null, 2) + "\n", { mode: 0o600 });
      await rename(tmp, this.file);
      return data;
    });
    this.chain = run.catch(() => {});
    return run;
  }
}

/** Antwort auf GET oder PUT /api/appearance */
export async function appearanceRoute({ method, body, store, log }: {
  method: string;
  body: string;
  store: AppearanceStore;
  log: (message: string) => void;
}): Promise<Response> {
  if (method === "GET") return json(await store.read());
  if (method !== "PUT") return methodNotAllowed("GET, PUT");
  const input = parseObject(body);
  if (!input || Object.keys(input).some(key => key !== "palette") || !isPaletteChoice(input.palette)) {
    return json({ error: APPEARANCE_TEXT.invalid }, 400);
  }
  try {
    return json(await store.write(input.palette));
  } catch (e) {
    log(`Farben nicht gespeichert (${e instanceof Error ? e.name : typeof e})`);
    return json({ error: APPEARANCE_TEXT.failed }, 500);
  }
}
