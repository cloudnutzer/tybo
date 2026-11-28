/** Öffentliche Löschmeldungen, ohne Fehlerdetails aus Datenbank oder Anbietern. */
export const HISTORY_DELETE_TEXT = {
  unavailable: "Nachrichtenverlauf löschen ist nur mit Supabase möglich.",
  failed: "Nachrichtenverlauf nicht vollständig gelöscht. Das Gespräch bleibt sichtbar. Verbindung und Löschrechte prüfen; bereits entfernte Daten bleiben gelöscht.",
  topicRemains: "Verlauf gelöscht, Topic besteht noch.",
};
export function historyDeleteError(error: unknown): string {
  if (error && typeof error === "object" && "code" in error && error.code === "missing_session_key") {
    return "Nachrichtenverlauf nicht gelöscht: Die Datenbankspalte session_key fehlt. Migration 2026-07-02-fable-topics-memory.sql einspielen.";
  }
  return HISTORY_DELETE_TEXT.failed;
}
