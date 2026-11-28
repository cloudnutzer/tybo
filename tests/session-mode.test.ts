import { afterEach, describe, expect, test } from "bun:test";
import { isSessionModeEnabled } from "../src/lib/session-manager";
import { resolveSessionMode, setSessionModeWarnForTests } from "../src/lib/session-mode";

const original = process.env.SESSION_MODE;
afterEach(() => {
  if (original === undefined) delete process.env.SESSION_MODE;
  else process.env.SESSION_MODE = original;
  setSessionModeWarnForTests(null);
});

describe("Session-Modus", () => {
  test.each([
    [undefined, false, false], ["", false, false], ["  ", false, false],
    ["off", false, false], ["OFF", false, false],
    ["resume", true, false], [" ReSuMe ", true, false],
    ["true", false, true], ["unbekannt", false, true],
  ] as const)("reine Auswertung von %s", (value, enabled, invalid) => {
    const lines: string[] = [];
    setSessionModeWarnForTests(line => lines.push(line));
    expect(resolveSessionMode(value)).toEqual({ enabled, invalid });
    expect(lines).toEqual([]);
  });

  test("Laufzeit: ohne Wert und mit off aus, mit resume an, ohne Warnung", () => {
    const lines: string[] = [];
    setSessionModeWarnForTests(line => lines.push(line));
    delete process.env.SESSION_MODE;
    expect(isSessionModeEnabled()).toBe(false);
    for (const value of ["", "off", "OFF"]) {
      process.env.SESSION_MODE = value;
      expect(isSessionModeEnabled()).toBe(false);
    }
    process.env.SESSION_MODE = "resume";
    expect(isSessionModeEnabled()).toBe(true);
    expect(lines).toEqual([]);
  });

  test("unbekannte Werte bleiben aus: einmalige Warnung ohne Wert über mehrere Aufrufe", () => {
    const lines: string[] = [];
    setSessionModeWarnForTests(line => lines.push(line));
    for (const value of ["versehentlich-geheim", "versehentlich-geheim", "anderer-falscher-wert"]) {
      process.env.SESSION_MODE = value;
      expect(isSessionModeEnabled()).toBe(false);
    }
    process.env.SESSION_MODE = "resume";
    expect(isSessionModeEnabled()).toBe(true);
    process.env.SESSION_MODE = "noch-falsch";
    expect(isSessionModeEnabled()).toBe(false);
    expect(lines).toEqual(["[session-mode] SESSION_MODE hat einen ungültigen Wert (erlaubt: resume, off); der Session-Modus bleibt aus."]);
  });
});
