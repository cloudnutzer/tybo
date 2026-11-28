import { maskSecrets } from "./secrets";
import { memoryFailureText, type ProcessedIntents } from "./service";

/** Erst maskieren, dann kürzen, damit ein langer Wert nicht vor der Erkennung endet. */
function short(text: string): string {
  const clean = maskSecrets(text).replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  return clean.length > 160 ? `${clean.slice(0, 157)}…` : clean;
}

/** Nur tatsächlich geänderte Einträge, alle sieben Tag-Arten, keine Auswahlfragen. */
export function memoryReceiptText(p: ProcessedIntents): string | null {
  const lines = [
    ...p.factsAdded.map(text => `Gemerkt: ${short(text)}`),
    ...p.factsRemoved.map(text => `Vergessen (Suchtext): ${short(text)}`),
    ...p.goalsAdded.map(text => `Ziel angelegt: ${short(text)}`),
    ...p.goalsCompleted.map(text => `Ziel erledigt (Suchtext): ${short(text)}`),
    ...p.goalsCancelled.map(text => `Ziel gestrichen (Suchtext): ${short(text)}`),
    ...(p.knowledgeAdded ?? []).map(text => `Wissen gespeichert: ${short(text)}`),
    ...(p.remindersAdded ?? []).map(r => `${r.recurrence ? "Erinnerungsserie" : "Erinnerung"} angelegt: ${short(r.text)}`),
  ];
  const failed = memoryFailureText(p);
  if (failed) lines.push(maskSecrets(failed));
  return lines.length ? lines.join("\n") : null;
}
