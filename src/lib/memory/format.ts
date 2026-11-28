/**
 * Ziel- und Faktenliste als Text (Issue #314) für die Gedächtnis-Dienste.
 * Leertexte für Nutzer sind deutsch (Issue #595). /memory nutzt seine eigene
 * Ausgabe in commands/memory.ts. Zielzeilen teilen sich /goals und der
 * englische Prompt-Kontext; ihr Format bleibt erhalten. Geheimnisse
 * erscheinen maskiert (Issue #524).
 * Bestätigungen nach Suchbefehlen und Auswahl sind auf Deutsch, mit maskiertem,
 * begrenztem Originaltext (Issue #578).
 */
import type { MemoryItem } from "../store/types";
import { goalLine } from "./context";
import { maskSecrets } from "./secrets";
import type { SearchAction } from "./service";

export const NO_GOALS = "Keine offenen Ziele.";
export const NO_FACTS = "Keine gespeicherten Fakten.";

/** Platz für Bestätigung und Web-Kopie lassen, Telegram erlaubt insgesamt 4096 Zeichen. */
export const MEMORY_QUOTE_CHARS = 3500;

/** Wörtlich bis zur Grenze, immer erst maskiert und ohne geteiltes Ersatzzeichenpaar. */
export function memoryQuote(text: string): string {
  const clean = maskSecrets(text);
  if (clean.length <= MEMORY_QUOTE_CHARS) return clean;
  let cut = clean.slice(0, MEMORY_QUOTE_CHARS - 1);
  if (/[\uD800-\uDBFF]$/.test(cut)) cut = cut.slice(0, -1);
  return `${cut}…`;
}

/** Derselbe Wortlaut für den direkten Befehl und die Auswahl nach Befehlen oder Tags. */
export function memoryChangeText(action: SearchAction, content: string): string {
  const title = { forget: "Vergessen", done: "Ziel erledigt", cancel: "Ziel gestrichen" }[action];
  return `${title}: „${memoryQuote(content)}".`;
}

/** Offene Ziele nummeriert ab 1, mit Frist als Datum des Systems; leer ein fester Satz */
export function goalsList(goals: MemoryItem[]): string {
  if (goals.length === 0) return NO_GOALS;
  return goals.map((goal, index) => goalLine(goal, index + 1)).join("\n");
}

/** Fakten als Spiegelstriche in gespeicherter Reihenfolge; leer ein fester Satz */
export function factsList(facts: MemoryItem[]): string {
  if (facts.length === 0) return NO_FACTS;
  return facts.map(fact => "- " + maskSecrets(fact.content)).join("\n");
}
