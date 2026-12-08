/** Fehlervertrag von agy; Kontosperren sind bisher ausschließlich synthetisch belegt. */
import { maskSecrets } from "../memory/secrets";
import type { EngineErrorDetail, EngineErrorKind } from "./types";

export type AgyStopReason = "print_timeout" | "interrupted";
export interface AgyError {
  text: string;
  errorKind: EngineErrorKind;
  errorDetail?: EngineErrorDetail;
  stopReason?: AgyStopReason;
  sessionLost?: boolean;
}
const object = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;

export const AGY_ERROR_TEXT: Record<EngineErrorDetail, string> = {
  budget_exhausted: "agy: Tagesbudget reicht nicht für einen weiteren Lauf. Es wurde kein Prozess gestartet.",
  budget_unavailable: "agy: Schlüsselbudget nicht prüfbar. Bitte Budgetablage, Budgetwerte und Modell prüfen. Es wurde kein Prozess gestartet.",
  account_blocked: "agy: Der Konto-Zugang ist gesperrt. agy wird für diese Bindung übersprungen.",
  login_expired: "agy: Die Anmeldung ist abgelaufen oder wurde abgewiesen.",
  not_signed_in: "agy nicht angemeldet: im Terminal `agy` starten und im Browser anmelden.",
  key_invalid: "agy: Der Gemini-Schlüssel wurde abgewiesen.",
  permission_denied: "agy: Der Zugriff wurde verweigert; eine Kontosperre ist damit nicht nachgewiesen.",
  service_error: "agy: Der Dienst ist vorübergehend nicht verfügbar.",
  quota_exhausted: "agy: Das Kontingent ist aufgebraucht.",
  access_unreadable: "agy: Der Zugangsstatus ist nicht sicher lesbar. Kontostart gesperrt.",
};
/** Feste Zeilen von agy ohne Anmeldung; nie Rohtext weitergeben. */
const NOT_SIGNED_IN = /^(?:Error: authentication required\. Run 'agy' to log in|.*You are not logged into Antigravity)/m;
const detail = (errorKind: EngineErrorKind, errorDetail: EngineErrorDetail): AgyError =>
  ({ text: AGY_ERROR_TEXT[errorDetail], errorKind, errorDetail });

/** Ausschließlich feste Diagnosen verlassen den Parser, nie error_id, Pfade oder Rohtext. */
export function parseAgyError(stderr: string, apiKey?: string, expectedSessionId?: string): AgyError | undefined {
  const missing = expectedSessionId ? `Session not found: ${expectedSessionId}` : undefined;
  const lost: AgyError = { text: "agy: Die angeforderte Session ist nicht mehr vorhanden.", errorKind: "context", sessionLost: true };
  const last = stderr.split(/\r?\n/).filter(line => line.startsWith("AGY_ERROR:")).at(-1);
  if (!last) {
    if (missing && stderr.trim() === missing) return lost;
    // Ab agy 1.5.20 (Probe 1.12.2026): unbekannte --conversation endet ohne AGY_ERROR.
    if (expectedSessionId && stderr.split(/\r?\n/).some(line => line.trim() === `error: conversation "${expectedSessionId}" not found`)) return lost;
    // Probe 1.12.2026, agy 1.5.20 ohne Anmeldung: Exit 1, kein AGY_ERROR, kein Browser.
    if (NOT_SIGNED_IN.test(stderr)) return detail("auth", "not_signed_in");
    return undefined;
  }
  let error: Record<string, unknown> | undefined;
  try { error = object(JSON.parse(last.slice("AGY_ERROR:".length))); } catch { /* Fester Fehlertext. */ }
  let text = typeof error?.short_error === "string" ? error.short_error : "";
  for (const key of new Set([apiKey, apiKey?.trim()])) if (key) text = text.split(key).join("[verborgen]");
  text = maskSecrets(text);
  if (error?.reason === "print_timeout" || error?.reason === "interrupted") {
    return { text: "agy hat den Lauf vorzeitig beendet.", errorKind: "other", stopReason: error.reason };
  }
  // Kein bekannter agy-Code für eine Kontosperre. Nur dieser ausdrücklich
  // synthetische Testvertrag darf die dauerhafte Sperre auslösen (A17).
  const proof = object(error?.tybo_synthetic_access);
  if (proof?.version === 1 && proof.state === "account_blocked") return detail("auth", "account_blocked");
  if (error?.reason === "API_KEY_INVALID") return detail("auth", "key_invalid");
  if (error?.status === "UNAUTHENTICATED") return detail("auth", "login_expired");
  if (error?.status === "PERMISSION_DENIED") return detail("auth", "permission_denied");
  if (error?.reason === "QUOTA_EXHAUSTED" || error?.reason === "DAILY_LIMIT_EXCEEDED") return detail("quota", "quota_exhausted");
  if (error?.reason === "USAGE_LIMIT_EXCEEDED") return detail("usage_limit", "quota_exhausted");
  if (error?.reason === "CONTEXT_LENGTH_EXCEEDED") return { text: "agy: Das Gespräch ist zu lang.", errorKind: "context" };
  if (error?.status === "UNAVAILABLE" || error?.status === "INTERNAL") return detail("capacity", "service_error");
  if (error?.status === "RESOURCE_EXHAUSTED" || error?.reason === "RATE_LIMIT_EXCEEDED") {
    return { text: "agy: Zu viele Anfragen; ein erschöpftes Tageskontingent ist damit nicht nachgewiesen.", errorKind: "rate_limit" };
  }
  if (missing && text === missing) return lost;
  // P14 enthält den Schlüsselgrund nur innerhalb short_error, bei HTTP 400.
  if (/API_KEY_INVALID|API key not valid/i.test(text)) return detail("auth", "key_invalid");
  if (error?.error_code === 403) return detail("auth", "permission_denied");
  if (error?.error_code === 401) return detail("auth", "login_expired");
  if (error?.error_code === 429) return { text: "agy: Zu viele Anfragen.", errorKind: "rate_limit" };
  if (typeof error?.error_code === "number" && error.error_code >= 500 && error.error_code <= 599) return detail("capacity", "service_error");
  return { text: "agy hat einen Fehler gemeldet.", errorKind: "other" };
}
