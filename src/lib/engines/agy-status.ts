/** Feste Abhilfen und Identitätsgrenzen für Einrichtung und Health, ohne CLI-Aufruf. */
import type { AgyAccessStatus } from "./agy-access";
import { AGY_NOT_SIGNED_IN, type AgyLogin } from "./agy-login";

export const AGY_INSTALL_FIX = "agy 1.5.18, 1.5.20, 1.5.21, 1.5.24, 1.5.25 oder 1.5.27 unter macOS außerhalb von tybo installieren; Dienst-PATH prüfen oder TYBO_AGY_PATH in der .env setzen. Keine automatische Installation.";

type Status = "pass" | "warn" | "fail";
/**
 * Anmeldung und Konto im Prüfbericht. Ohne Anmeldung: klare Abhilfe, tybo
 * antwortet bis dahin mit dem nächsten Motor. Eine nicht erkennbare Adresse
 * ist kein Fehler; eine erkannte, abweichende Adresse schon.
 */
export function agyLoginFindings(login: AgyLogin | undefined, access: AgyAccessStatus, failure: Status, model: string): { label: string; status: Status; detail: string }[] {
  if (!login) return [{ label: "agy Anmeldung", status: "warn", detail: "Nicht geprüft, weil agy fehlt oder die Version nicht passt." },
    { label: "agy Kontoidentität", status: "warn", detail: agyIdentityText(access) }];
  if (login.state === "signed-out") return [{ label: "agy Anmeldung", status: failure,
    detail: `${AGY_NOT_SIGNED_IN} Bis dahin antwortet der nächste Motor, ohne Ersatzstufen Claude Code.` }];
  if (login.state === "unknown") return [{ label: "agy Anmeldung", status: "warn", detail: `${login.message} Ohne Anmeldung antwortet der nächste Motor.` }];
  const expected = access.auth.expectedIdentityHash;
  const identity = !login.identityHash ? { status: "warn" as const, detail: expected
    ? "Angemeldet, aber die Adresse war nicht erkennbar; AGY_ACCOUNT_EMAIL nicht abgeglichen. Im Terminal mit agy und /usage selbst nachsehen."
    : "Angemeldet; die Adresse war nicht erkennbar. Im Terminal mit agy und /usage selbst nachsehen." }
    : !expected ? { status: "pass" as const, detail: `Konto ${login.account}. AGY_ACCOUNT_EMAIL ist nicht gesetzt, kein Abgleich.` }
    : expected === login.identityHash ? { status: "pass" as const, detail: `Konto ${login.account} entspricht AGY_ACCOUNT_EMAIL.` }
    : { status: failure, detail: `Angemeldet ist ${login.account}, AGY_ACCOUNT_EMAIL nennt ein anderes Konto. Im Terminal agy starten und mit dem richtigen Konto neu anmelden.` };
  const models = login.models.length
    ? login.models.includes(model) ? { status: "pass" as const, detail: `${model} steht in der Modellliste des Kontos.` }
      : { status: failure, detail: `${model} fehlt in der Modellliste des Kontos (${login.models.join(", ")}). Modell in der WebUI unter Modelle, Abschnitt agy, ändern.` }
    : { status: "warn" as const, detail: "Die Modellliste von agy models ließ sich nicht auswerten." };
  return [{ label: "agy Anmeldung", status: "pass", detail: login.message },
    { label: "agy Kontoidentität", ...identity }, { label: "agy Modell im Konto", ...models }];
}

export function agyIdentityText(access: AgyAccessStatus): string {
  if (!access.auth.expectedIdentityHash) return "AGY_ACCOUNT_EMAIL fehlt. Ohne Solladresse zeigt tybo pruefen das angemeldete Konto nur an; die Solladresse wählt kein Konto.";
  switch (access.account?.identity) {
    case "mismatch": return "Die festgestellte Kontoidentität weicht vom lokalen Sollwert ab. Kontostart gesperrt.";
    case "automatic": return "Kontoidentität anhand eines belegten Istwerts automatisch abgeglichen. Das belegt keine Workspace- oder Enterprise-Lizenz.";
    case "manual": return "Konto manuell nach einem gesondert freigegebenen Verfahren gebunden; Kontoidentität nicht automatisch geprüft.";
    default: return "Kontoidentität ohne Anmeldeprüfung nicht bekannt. tybo pruefen fragt agy nach der Anmeldung.";
  }
}

export function agyAccessFix(access: AgyAccessStatus): string {
  if (!access.auth.mode) return "AGY_AUTH in der .env auf apiKey oder ausdrücklich account setzen; kein automatischer Login.";
  if (access.auth.mode === "apiKey" && access.keyState === "rejected") return "GEMINI_API_KEY im Schritt Suche oder Sprache ersetzen; kein Wechsel zur Kontoanmeldung.";
  if (access.auth.mode === "apiKey") return access.auth.keyPresent
    ? "Die lokale Prüfung startet keinen kostenpflichtigen Modelllauf. Die Anbieterbestätigung stammt ausschließlich aus einem beauftragten Lauf."
    : "GEMINI_API_KEY im Schritt Suche oder Sprache eintragen; kein Wechsel zur Kontoanmeldung.";
  if (access.access.state !== "available") return "Lokalen Zugangsmerker prüfen; kein Login und kein automatischer Wiederholungsversuch auf dem gesperrten Konto.";
  return "Anmelden: im Terminal agy starten und im Browser mit dem Google-Konto anmelden. tybo meldet sich nie selbst an.";
}

export function agyKeyText(access: AgyAccessStatus): string {
  if (access.keyState === "confirmed") return "GEMINI_API_KEY: beim letzten erfolgreichen Modelllauf vom Anbieter bestätigt. Die lokale Prüfung erneuert diese Bestätigung nicht.";
  if (access.message && access.auth.keyPresent && !["set", "confirmed"].includes(access.keyState ?? "")) return access.message;
  if (access.message?.includes("Schlüsselstatus")) return access.message;
  return `GEMINI_API_KEY: ${access.auth.keyPresent ? "gesetzt; Gültigkeit nicht geprüft. Eine Modellprüfung ohne Generierung ist kein Gültigkeitsnachweis" : "fehlt. Im Schritt Suche oder Sprache eintragen"}.`;
}
