/** Session-Modus aus der Konfiguration, ohne Dateizugriff oder Änderungen. */
export function resolveSessionMode(raw: string | undefined): { enabled: boolean; invalid: boolean } {
  const value = (raw ?? "").trim().toLowerCase();
  return { enabled: value === "resume", invalid: value !== "" && value !== "resume" && value !== "off" };
}

let warnedInvalid = false;
let warn: (line: string) => void = line => console.warn(line);

/** Nur für Tests: Warnziel ersetzen und Einmal-Merker zurücksetzen; null stellt zurück. */
export function setSessionModeWarnForTests(fn: ((line: string) => void) | null): void {
  warn = fn ?? (line => console.warn(line));
  warnedInvalid = false;
}

/** Laufzeitwert; ungültige Angaben bleiben aus und erscheinen einmal im Log, ohne ihren Inhalt. */
export function isSessionModeEnabled(): boolean {
  const mode = resolveSessionMode(process.env.SESSION_MODE);
  if (mode.invalid && !warnedInvalid) {
    warnedInvalid = true;
    warn("[session-mode] SESSION_MODE hat einen ungültigen Wert (erlaubt: resume, off); der Session-Modus bleibt aus.");
  }
  return mode.enabled;
}
