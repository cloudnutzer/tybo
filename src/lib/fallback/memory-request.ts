/**
 * Klare Merk- und Erinnerungsaufträge in der Prompt-Form der Nachricht (#583).
 * Bewusst feste deutsche und englische Formen, keine Modellentscheidung:
 * Fragen nach vorhandenen Erinnerungen sind kein neuer Speicherauftrag.
 */
import { maskProtected } from "../tag-protocol";

const REQUEST_PATTERNS = [
  /^(?:bitte\s+)?(?:merk(?:e)?\s+dir|erinner(?:e)?\s+mich)\b/iu,
  /^(?:bitte\s+)?(?:kannst|könntest|würdest|magst)\s+du\s+(?:dir\b.*\bmerken|mich\b.*\berinnern)\b/iu,
  /^(?:bitte\s+)?(?:leg(?:e)?|stell(?:e)?|setz(?:e)?|erstelle)\b.*\b(?:erinnerung|reminder)\b/iu,
  /^(?:(?:can|could|would|will)\s+you\s+)?(?:please\s+)?(?:remind\s+me|remember\s+(?:that|this|my|our|the|i|we|to)\b)/iu,
  /^(?:please\s+)?(?:set|create)\s+(?:a\s+)?reminder\b/iu,
];

export function isMemoryRequest(userMessage: string): boolean {
  // Codebeispiele und Blockzitate sind keine Aufforderung an den Assistenten.
  const masked = maskProtected(userMessage, " ");
  // Feste Vorsätze aus media-turn.ts sind nicht Teil des Nutzerauftrags.
  const text = masked.replace(/^(?:\[Voice message transcription\]|User says):[ \t]*/gm, "");
  const clauses = text.split(/[.!?;\n]+|,\s*|\s+(?:und|and|aber|but)\s+/iu);
  return clauses.some(part => {
    const clause = part.trim();
    if (!REQUEST_PATTERNS.some(pattern => pattern.test(clause))) return false;
    // Verneinung des Auftrags prüfen, nicht die des zu merkenden Inhalts:
    // „Merk dir, dass ich nicht ...“ und „Remind me to not ...“ bleiben Aufträge.
    const action = clause.split(/:|\b(?:dass|that|an|daran|to|about)\b/iu)[0];
    if (/\b(?:nicht|nichts|nie|kein(?:e[nmrs]?)?|not|never)\b/iu.test(action)) return false;
    // „Remind me what ...“ fragt nach vorhandenem Wissen, nicht nach einem Termin.
    return !/\bremind\s+me\s+(?:what|who|when|where|why|how)\b/iu.test(clause);
  });
}
