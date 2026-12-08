/**
 * Suche für eine Folgenachricht (Issue #523): Treffer in den Nachrichten und
 * passende Fakten aus demselben Suchvektor. Bringt die Suche keine Fakten (kein
 * Vektor, ältere Function, nichts über der Schwelle), kommt die Textsuche über
 * gemeinsame Wörter; auch sie fragt keinen Anbieter. Sie startet parallel
 * zur Bedeutungssuche (#935); Fehler werden sofort abgefangen, ihr Ergebnis
 * zählt nur ohne Fakten aus der Bedeutungssuche. Je texttragender
 * Folgenachricht fällt damit ein zusätzlicher REST-Aufruf an. Ein einzelnes Wort reicht
 * ihr nicht, sonst stünde bei jeder Nachricht etwas Unpassendes im Prompt.
 */
import { storeOr } from "../store";
import type { FactWish, HitsWithFacts, MemoryItem, MessageSearchOptions } from "../store/types";

/** So viele gemeinsame Wörter braucht ein Fakt ohne Vektor (bei kürzeren Nachrichten alle) */
const MIN_SHARED_WORDS = 2;

export async function followUpSearch(chatId: string, query: string, limit: number, facts: FactWish, options?: MessageSearchOptions): Promise<HitsWithFacts> {
  const nothing: HitsWithFacts = { messages: [], facts: null };
  const search = storeOr(nothing, store => store.messages.searchWithFacts(chatId, query, limit, facts, options)).catch(() => nothing);
  // Sofort abfangen: bei Bedeutungstreffern wird dieses Ergebnis nicht gebraucht.
  const byWords = storeOr<MemoryItem[]>([], store =>
    store.memory.searchFacts(query, facts.limit, { excludeIds: facts.excludeIds, minTerms: MIN_SHARED_WORDS }),
  ).catch(() => []);
  const found = await search;
  if (found.facts?.length) return found;
  return { messages: found.messages, facts: await byWords };
}
