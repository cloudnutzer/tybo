import type { CommandInfo } from "../../lib/commands/types";

/**
 * Nur im Telegram-Kanal nach einem Fehltreffer: Nutzungshinweis oder ein
 * eindeutiger Vorschlag bei genau einer Zeichenänderung. Ein benachbarter
 * Buchstabentausch zählt als eine Änderung (/hlep). Keine Ausführung.
 */
export function telegramCommandHint(text: string, commands: readonly CommandInfo[]): string | undefined {
  const word = /^\/([a-z0-9_]+)$/i.exec(text.trim())?.[1].toLowerCase();
  if (!word) return;
  const command = commands.find(c => c.name === word || c.aliases.includes(word));
  if (command?.args === "required") return `Nutzung: /${command.name} ${command.argsHint}`;
  if (command) return;
  const candidates = commands.filter(c => [c.name, ...c.aliases].some(name => singleEdit(word, name)));
  // Bei mehreren möglichen Befehlen keine willkürliche Empfehlung.
  if (candidates.length === 1) return `Meintest du /${candidates[0].name}?`;
}

/** Einfügen, Entfernen, Ersetzen oder Tauschen zweier Nachbarzeichen (Abstand genau 1). */
function singleEdit(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1 || a === b) return false;
  let i = 0;
  while (i < Math.min(a.length, b.length) && a[i] === b[i]) i++;
  if (a.length < b.length) return a.slice(i) === b.slice(i + 1);
  if (a.length > b.length) return a.slice(i + 1) === b.slice(i);
  return a.slice(i + 1) === b.slice(i + 1)
    || (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2));
}
