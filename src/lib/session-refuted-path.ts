import { searchTextForPrompt } from "./prompt-search-text";

/** Einfache Muster für widerlegte Hilfewege, keine Bewertung durch ein Modell. */
const REFUTED_PATH = /(?:^|[^\p{L}\p{N}])(?:habe?\s+ich\s+nicht|finde?\s+(?:ich\s+)?(?:nichts|nicht)|geht\s+nicht|gibt\s+es\s+nicht|(?:can't|cannot|can\s+not)\s+find|(?:doesn't|does\s+not)\s+(?:exist|work))(?=$|[^\p{L}\p{N}])/iu;

/**
 * Nur eigener Nutzertext: bekannte Medien-Vorspänne wie in #819 entfernen,
 * Job-Berichte und Kanalspiegel nicht werten. Knopf-Antworten und Routinen
 * geben an finalizeClaudeSession keinen Merker aus Nutzertext weiter.
 */
export function userRefutedHelpPath(message: string, foreignInput?: string): boolean {
  if (foreignInput === "Job-Bericht" || /<job-bericht\b/i.test(message)
    || /^\s*Du \((?:Web|Terminal)\):/im.test(message)) return false;
  const text = searchTextForPrompt(message);
  // Unvollständiger Vorspann: im Zweifel nichts aus Pfad oder Dateiname ableiten.
  if (/^\s*\[(?:Image(?: \d+ of \d+)? attached:|User sent a (?:document|video) saved at:)/.test(text)) return false;
  return REFUTED_PATH.test(text.replace(/[’‘]/g, "'"));
}
