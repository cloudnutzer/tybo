/**
 * Fakten nach gemeinsamen Wörtern ordnen (Issue #523), für beide Adapter: die
 * Textsuche des Nachschlagens und der Rückfall der Folgenachricht, wenn kein
 * Vektor da ist. Fragt keinen Anbieter.
 */
import { mentions, searchTerms } from "./knowledge-terms";
import type { MemoryItem } from "./types";

/** Dieselben thematischen Suchwörter wie im Nachrichten-Rückfall. */
export const factTerms = searchTerms;

/**
 * Fakten, die mindestens minTerms der Wörter enthalten (bei weniger Wörtern alle),
 * meiste Wörter zuerst. Gleichstand behält die Reihenfolge von facts.
 */
export function rankFactsByTerms(facts: MemoryItem[], terms: string[], limit: number, minTerms = 1): MemoryItem[] {
  if (terms.length === 0) return [];
  const needed = Math.max(1, Math.min(minTerms, terms.length));
  return facts
    .map(fact => ({ fact, hits: terms.filter(term => mentions({ content: fact.content }, term)).length }))
    .filter(entry => entry.hits >= needed)
    .sort((a, b) => b.hits - a.hits)
    .slice(0, limit)
    .map(entry => entry.fact);
}
