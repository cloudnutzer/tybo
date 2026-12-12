/**
 * Freigegebene agy-Stände und Update-Sperre, ohne eigene Importe: Chat-Adapter
 * (agy.ts), Einrichtung und kopflose Aufrufe teilen dieselbe Liste.
 */

/** Referenzstand der Proben aus M15. */
export const AGY_SUPPORTED_VERSION = "1.5.18";
/**
 * Freigegebene Stände unter macOS. 1.5.20 und 1.5.21: Hilfe, Fehler- und
 * Ergebnisformat (ungültiger Schlüssel, fehlende Anmeldung, unbekannte Session)
 * per Probe am 1.12.2026 mit 1.5.18 abgeglichen; 1.5.19 wurde nie geprüft.
 * 1.5.24: dieselben vier Proben am 5.12.2026 (M16-01), dazu ein kopfloser
 * Prüferlauf mit --json-schema und Sperrregeln; 1.5.22 und 1.5.23 nie geprüft.
 * 1.5.25: dieselben vier Proben und der echte Prüfer- und Eskalationslauf
 * (tests/agy-headless.e2e.test.ts) am 5.12.2026, Formate unverändert.
 * 1.5.27: dieselben vier Proben und der echte Prüfer- und Eskalationslauf am 9.12.2026 (Issue #1058),
 * Formate unverändert; 1.5.26 lief nur kurz und wurde nie geprüft.
 */
export const AGY_SUPPORTED_VERSIONS: readonly string[] = Object.freeze(["1.5.18", "1.5.20", "1.5.21", "1.5.24", "1.5.25", "1.5.27"]);
export const AGY_VERSIONS_TEXT = "1.5.18, 1.5.20, 1.5.21, 1.5.24, 1.5.25 und 1.5.27";
/**
 * agy ersetzt sich beim Start sonst selbst durch die neueste Fassung (beobachtet
 * am 1.12.2026: 1.5.20 auf 1.5.21 während einer Probe, am 4.12.2026 1.5.21 auf
 * 1.5.24 nach einem Start ohne Sperre, am 5.12.2026 1.5.24 auf 1.5.25). Jeder Aufruf durch tybo schaltet das ab,
 * damit nur geprüfte Stände laufen (0032: kein automatisches Update).
 * Nur der Wert "true" wirkt: Mit "1" (bis Issue #1058) startete agy den Updater trotzdem und hob sich
 * am 8.12.2026 auf 1.5.26 und am 9.12.2026 auf 1.5.27 (Probe in docs/webui/agy-probe-2026-12-01.md).
 */
export const AGY_NO_AUTO_UPDATE: Readonly<Record<string, string>> = Object.freeze({ AGY_CLI_DISABLE_AUTO_UPDATE: "true" });
export function isSupportedAgyVersion(version: string | undefined): boolean {
  return !!version && AGY_SUPPORTED_VERSIONS.includes(version);
}
export function unsupportedAgyVersionText(version: string): string {
  return `agy: nicht unterstützte Version ${version}; geprüft sind ausschließlich ${AGY_VERSIONS_TEXT} unter macOS.`;
}
