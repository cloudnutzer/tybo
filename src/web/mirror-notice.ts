/**
 * Hinweise im Browser, wenn die Kopie einer Nachricht nach Telegram scheitert
 * (Issue #1049): der Turn läuft trotzdem, nur die Nutzernachricht fehlt in
 * Telegram. Eigene Datei ohne Abhängigkeiten, damit auch web:dev sie lädt.
 */
export const MIRROR_FAILED_TEXT = "Kopie nach Telegram fehlgeschlagen, die Nachricht steht nur hier. Die Antwort kommt trotzdem.";
/** Wie MIRROR_FAILED_TEXT, wenn schon ein Teil oder Anhang in Telegram angekommen ist */
export const MIRROR_PARTIAL_TEXT =
  "Kopie nach Telegram nur teilweise angekommen, vollständig steht die Nachricht nur hier. Die Antwort kommt trotzdem.";
