/**
 * Namen von Umgebungsvariablen, die nach Geheimnis aussehen (Groß- und
 * Kleinschreibung egal). Eigenes Modul ohne weitere Abhängigkeiten, damit
 * auch die Log-Maske (src/lib/telegram-token-mask.ts, Issue #948) es als
 * allererstes laden kann; src/lib/subprocess-env.ts gibt isSecretName weiter.
 */
const SECRET_PATTERNS: RegExp[] = [
  /_TOKEN$/i,
  /_KEY$/i,
  /_SECRET$/i,
  /PASSWORD/i,
  /_PASS$/i,
  /^SUPABASE_/i,
  /^TELEGRAM_/i,
  /^APNS_/i,
];

export function isSecretName(name: string): boolean {
  return SECRET_PATTERNS.some(p => p.test(name));
}
