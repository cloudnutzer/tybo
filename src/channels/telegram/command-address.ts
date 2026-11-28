/**
 * Telegram-Befehle adressieren den Haupt-Bot oder einen angemeldeten
 * Agenten-Bot. Nur der Abgleich nutzt den bereinigten Text; Nachricht und
 * Befehls-Kontext behalten das Original. null heißt: fremder Bot, verwerfen.
 */
export function telegramCommandText(text: string, ownUsernames: readonly string[]): string | null {
  const addressed = /^(\/[a-z0-9_]+)@([a-z0-9_]+)(?=\s|$)/i.exec(text);
  if (!addressed) return text;
  if (!ownUsernames.some(name => name.toLowerCase() === addressed[2].toLowerCase())) return null;
  return addressed[1] + text.slice(addressed[0].length);
}
