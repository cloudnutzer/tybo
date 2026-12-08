/** Herkunft und Empfehlung kommen nur aus Werkzeugdaten, niemals aus Merk-Tags. */
import { maskSecrets, type SecretValue } from "./jobs/mask";
import { maskSecrets as maskPatterns } from "./memory/secrets";
import type { TurnTools } from "./turn-tools";

export function reviewExplanation(tools: TurnTools | undefined, reasons: string[], secrets: () => readonly SecretValue[]): string {
  let origin: string;
  try {
    const values = secrets();
    const safe = (text: string, max: number) => {
      const masked = maskPatterns(maskSecrets(text, values)).replace(/\s+/g, " ").trim();
      return masked.length > max ? `${masked.slice(0, max - 1)}…` : masked;
    };
    const web = tools?.uses.filter(use => use.name === "WebSearch" || use.name === "WebFetch").slice(0, 3)
      .map(use => use.query ? `nach Webrecherche zu „${safe(use.query, 140)}“` : use.url ? `nach Abruf von „${safe(use.url, 140)}“` : "nach Webrecherche");
    origin = [...(web ?? []), ...(reasons.length ? [safe(reasons.join(", "), 350)] : [])].join("; ")
      || "Das Gespräch hat zuvor fremde Inhalte gesehen";
  } catch { origin = "Herkunftsdetails nicht verfügbar"; }
  return `Herkunft: ${origin}.\nEmpfehlung: Prüfen, weil das Gespräch fremde oder nicht nachweisbar eigene Inhalte enthält; der genaue Ursprung dieser Aussage ist nicht belegt.\n` +
    "Verwerfen ist richtig, wenn die Aussage nicht stimmt, nur ein Arbeitsstand ist oder später nicht hilfreich wäre.\n" +
    "Bis zu deiner Zustimmung wird nichts übernommen. Mit /new beginnt ein neues Gespräch ohne das bisherige Herkunftskennzeichen.";
}
