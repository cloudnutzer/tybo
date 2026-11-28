/**
 * Suchwörter für Wissensbasis, Fakten und Nachrichten (Issues #317, #576).
 * Zerlegt einen Text in Wörter aus Unicode-Buchstaben, kombinierenden Zeichen
 * und Ziffern; alles
 * andere trennt. So bleibt „Größe“ ganz (früher wurde daraus „Gre“), auch
 * wenn das ö als o plus kombinierendes Trema ankommt: der Text wird vorher
 * nach NFC zusammengesetzt, wie ihn die Datenbank in der Regel speichert.
 *
 * Die Wörter enthalten damit nie Zeichen, die in PostgREST-Filtern (Komma,
 * Punkt, Klammern, Anführungszeichen) oder LIKE-Mustern (%, _) etwas
 * bedeuten. Ohne passende Wörter kommt eine leere Liste; die Nachrichtensuche
 * kann dann auf den maskierten ganzen Suchtext zurückfallen.
 */

const WORD = /[\p{L}\p{M}\p{N}]+/gu;
const MARK = /\p{M}/gu;

export interface TermOptions {
  /** So viele Zeichen braucht ein Wort mindestens (kombinierende nicht mitgezählt) */
  minLength: number;
  /** Höchstens so viele Wörter, in der Reihenfolge im Text */
  max: number;
  /** Vor der Mengenbegrenzung verwerfen, damit Füllwörter keine Plätze belegen. */
  stopWords?: ReadonlySet<string>;
}

/** Wörter in Textreihenfolge, ohne Wiederholung (Groß- und Kleinschreibung egal) */
export function knowledgeTerms(text: string, options: TermOptions): string[] {
  const picked: string[] = [];
  const seen = new Set<string>();
  for (const [word] of text.normalize("NFC").matchAll(WORD)) {
    if (picked.length >= options.max) break;
    if ([...word.replace(MARK, "")].length < options.minLength) continue;
    const key = word.toLocaleLowerCase();
    if (seen.has(key) || options.stopWords?.has(key)) continue;
    seen.add(key);
    picked.push(word);
  }
  return picked;
}

/** Häufige Wörter sagen nichts über das Thema der Anfrage aus. */
const STOP_WORDS = new Set(
  "aber alle also auch bist bitte dann dass dein deine denn dich dies diese dieser dieses doch dort durch eine einem einen einer eines etwas euch habe haben hast hatte heute hier ihre immer jetzt kann kannst mein meine meinem meinen meiner mich mir muss nach nicht noch nochmal nochmals oder sagen schon sein seine sich sind sollte über unser unsere viel wann waren warum weil wenn werde werden wieder wird wurde about also been come could from have just like make only please some than that their them then there these they this what when where which will with would your"
    .split(" "),
);

/** Bis zu zwölf thematische Wörter ab vier Zeichen, Füllwörter zählen nicht mit. */
export function searchTerms(text: string): string[] {
  return knowledgeTerms(text, { minLength: 4, max: 12, stopWords: STOP_WORDS });
}

/** Enthält Titel oder Inhalt das Wort, oder gleicht ihm ein Schlagwort? Ohne Rücksicht auf Groß und klein */
export function mentions(entry: { title?: string; content?: string; tags?: string[] }, term: string): boolean {
  const wanted = term.normalize("NFC").toLocaleLowerCase();
  const inText = (value?: string) => typeof value === "string" && value.normalize("NFC").toLocaleLowerCase().includes(wanted);
  return inText(entry.title) || inText(entry.content) || (entry.tags ?? []).some(tag => String(tag).normalize("NFC").toLocaleLowerCase() === wanted);
}
