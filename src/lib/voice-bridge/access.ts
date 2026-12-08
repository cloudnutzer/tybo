/** Gemeinsame Grenzen für neutrale Gespräche und den späteren PIN-Nachweis (SA3-2). */
export const PROVIDER_TOOLS: readonly string[] = ["end_call", "language_detection"];

export const NOT_VERIFIED_NOTE =
  "Die Prüfung für dieses Gespräch ist nicht bestanden. Du hast keinen Zugriff auf Gedächtnis, Profil, Verlauf oder Termine des Nutzers. Sag das offen, wenn danach gefragt wird.";

/** Die Prüfung ist an genau die Gesprächs-ID des Anbieters gebunden. */
export type PinConfirmed = (conversationId: string) => boolean;

export function isPinConfirmed(conversationId: string | undefined, pinConfirmed?: PinConfirmed): boolean {
  if (!conversationId || !pinConfirmed) return false;
  try {
    return pinConfirmed(conversationId) === true;
  } catch {
    // Eine gestörte Prüfung gibt keine persönlichen Rechte frei.
    return false;
  }
}
