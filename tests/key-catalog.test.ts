/**
 * Issue #62, Checkbox 2: Katalog bekannter Variablen (src/web/key-catalog.ts),
 * abgeglichen mit .env.example, STATUS_KEY_GROUPS und AGENT_TOKEN_MAP.
 */

import { describe, expect, test } from "bun:test";
import { join, resolve } from "node:path";
import { AGENT_TOKEN_MAP } from "../src/channels/telegram/identities";
import { BUILD_FOLDER_ENV_NAMES } from "../src/lib/bauordner";
import { ENV_NAME_PATTERN } from "../src/lib/env-file";
import {
  BUILD_FOLDER_KEY_PREFIX,
  catalogEntry,
  catalogGroup,
  isLockedKey,
  isValidKeyName,
  KEY_CATALOG,
  KEY_GROUPS,
} from "../src/web/key-catalog";
import { STATUS_KEY_GROUPS } from "../src/web/status";

const repo = resolve(import.meta.dir, "..");

describe("Katalog", () => {
  test("jede Gruppe ist belegt, Namen eindeutig und gültig, Beschreibung vorhanden", () => {
    expect([...KEY_GROUPS]).toEqual(["LLM-Anbieter", "Werkzeuge", "Dienste", "Telegram", "WebUI", "Datenbank"]);
    for (const g of KEY_GROUPS) expect(KEY_CATALOG.some(e => e.group === g)).toBe(true);
    const names = KEY_CATALOG.map(e => e.name);
    expect(new Set(names).size).toBe(names.length);
    for (const e of KEY_CATALOG) {
      expect(ENV_NAME_PATTERN.test(e.name)).toBe(true);
      expect(e.description.trim().length).toBeGreaterThan(5);
      expect(e.description).not.toContain("—");
    }
  });

  test("enthält alle Schlüssel der Statusseite und alle Agentenbot-Tokens", () => {
    for (const { names } of STATUS_KEY_GROUPS) for (const n of names) expect(catalogEntry(n)).toBeDefined();
    for (const n of Object.values(AGENT_TOKEN_MAP)) {
      expect(catalogGroup(n)).toBe("Telegram");
      // Agentenbots sperren niemanden aus: änderbar
      expect(catalogEntry(n)!.editable).toBe(true);
    }
  });

  test("jeder Katalogname steht in .env.example", async () => {
    const example = await Bun.file(join(repo, ".env.example")).text();
    for (const e of KEY_CATALOG) expect(example).toMatch(new RegExp(`^#?\\s*${e.name}=`, "m"));
  });

  test("gesperrt sind genau WEB_*, TELEGRAM_BOT_TOKEN und TELEGRAM_USER_ID", () => {
    for (const e of KEY_CATALOG) {
      const locked = e.name.startsWith("WEB_") || e.name === "TELEGRAM_BOT_TOKEN" || e.name === "TELEGRAM_USER_ID";
      expect(e.editable).toBe(!locked);
    }
    expect(catalogEntry("WEB_PASSWORD")!.editable).toBe(false);
    expect(catalogEntry("WEB_ALLOW_KEY_EDIT")!.editable).toBe(false);
    expect(catalogEntry("ANTHROPIC_API_KEY")!.editable).toBe(true);
  });

  test("Sperre gilt auch für unbekannte Namen", () => {
    expect(isLockedKey("WEB_IRGENDWAS")).toBe(true);
    expect(isLockedKey("WEB_")).toBe(true);
    expect(isLockedKey("TELEGRAM_BOT_TOKEN")).toBe(true);
    expect(isLockedKey("TELEGRAM_USER_ID")).toBe(true);
    expect(isLockedKey("TELEGRAM_BOT_TOKEN_NEU")).toBe(false);
    expect(isLockedKey("MY_WEB_KEY")).toBe(false);
  });

  test("Ausnahmeliste nur als Aufrufparameter (Einrichtungsmodus M8)", () => {
    const setup = new Set(["TELEGRAM_BOT_TOKEN", "WEB_PASSWORD"]);
    expect(isLockedKey("TELEGRAM_BOT_TOKEN", setup)).toBe(false);
    expect(isLockedKey("WEB_PASSWORD", setup)).toBe(false);
    expect(isLockedKey("WEB_HOST", setup)).toBe(true);
    expect(isLockedKey("TELEGRAM_BOT_TOKEN")).toBe(true);
  });

  test("Namensprüfung ist vollständig verankert", () => {
    for (const ok of ["AB", "MY_KEY_2", `A${"B".repeat(63)}`]) expect(isValidKeyName(ok)).toBe(true);
    for (const bad of ["A", "ab", "_AB", "2AB", "AB-C", "AB C", "AB\n", "\nAB", "X_KEY\nWEB_PASSWORD", `A${"B".repeat(64)}`, "AB%20", "ÄB"]) {
      expect(isValidKeyName(bad)).toBe(false);
    }
  });

  test("unbekannte Namen haben keine Gruppe (Einfügen am Dateiende)", () => {
    expect(catalogGroup("EIGENER_SCHLUESSEL")).toBeUndefined();
    expect(catalogGroup("OPENAI_API_KEY")).toBe("LLM-Anbieter");
  });
});

// Issue #1061: Der Pfad des Bauordners entscheidet über Schreibrechte von
// Claude Code. Einschalten und Pfad gehen deshalb nur über die Einrichtung am
// Rechner, nie über die Schlüssel-Seite der WebUI.
describe("Bauordner (Issue #1061)", () => {
  const NAMES = ["TYBO_BAUORDNER", "TYBO_BAUORDNER_PFAD", "TYBO_BAUORDNER_PAKETE", "TYBO_BAUORDNER_BEFEHLE"];

  test("gesperrt sind alle Variablen des Bauordners", () => {
    for (const name of NAMES) expect(isLockedKey(name)).toBe(true);
    // Was das Kernmodul liest, beginnt mit dem gesperrten Anfang: keine Variable rutscht an der Sperre vorbei
    expect(BUILD_FOLDER_KEY_PREFIX).toBe("TYBO_BAUORDNER");
    expect([...BUILD_FOLDER_ENV_NAMES].sort()).toEqual([...NAMES].sort());
    for (const name of BUILD_FOLDER_ENV_NAMES) {
      expect(name.startsWith(BUILD_FOLDER_KEY_PREFIX)).toBe(true);
      expect(isValidKeyName(name)).toBe(true);
      expect(isLockedKey(name)).toBe(true);
    }
  });

  test("gesperrt ist auch jeder weitere Name mit diesem Anfang", () => {
    for (const name of ["TYBO_BAUORDNER_NEU", "TYBO_BAUORDNER_PFAD_2", "TYBO_BAUORDNER_", "TYBO_BAUORDNERX", "TYBO_BAUORDNER2"]) {
      expect(isLockedKey(name)).toBe(true);
    }
    // Eine Ausnahme für andere Namen hebt die Sperre nicht auf
    const setup = new Set(["TELEGRAM_BOT_TOKEN", "WEB_PASSWORD"]);
    for (const name of NAMES) expect(isLockedKey(name, setup)).toBe(true);
  });

  test("andere TYBO_*-Namen bleiben wie vorher", () => {
    for (const name of ["TYBO_ENGINE", "TYBO_PROFILE", "TYBO_SUBPROCESS_ENV_ALLOW", "TYBO_BAU", "TYBO_BAUORDNE", "TYBO_BAU_ORDNER", "MEIN_TYBO_BAUORDNER", "X_TYBO_BAUORDNER_PFAD", "BAUORDNER"]) {
      expect(isLockedKey(name)).toBe(false);
    }
    // Die bisherigen Sperren gelten unverändert
    expect(isLockedKey("WEB_PASSWORD")).toBe(true);
    expect(isLockedKey("TELEGRAM_BOT_TOKEN")).toBe(true);
    expect(isLockedKey("TELEGRAM_BOT_TOKEN_NEU")).toBe(false);
    expect(isLockedKey("ANTHROPIC_API_KEY")).toBe(false);
  });
});
