/** Neutrale Gegenbeispiele für Wirkung und Anzeige des Text-Protokolls (#581). */
export const MEMORY_EXAMPLES = [
  "[GOAL: Buch schreiben | DEADLINE: morgen]",
  "[DONE: Steuererklärung]",
  "[CANCEL: Reise buchen]",
  "[REMEMBER: Fakt]",
  "[FORGET: alte Adresse]",
  "[KNOWLEDGE: reference | Handbuch | Ein Beispiel]",
  "[REMIND: in 2 Stunden | Pause machen]",
];

export const CONSULT_EXAMPLE = "[INVOKE:critic|Was spricht dagegen?]";

/** Aus dem Befund des Prüfers: Tags werden in Code und Zitat nur erklärt. */
export const REVIEW_TAG_EXAMPLE = [
  "So sehen die Tags aus:",
  "",
  "```text",
  "[GOAL: Buch schreiben | DEADLINE: morgen]",
  "[REMEMBER: Fakt]",
  "[FORGET: alte Adresse]",
  "```",
  "",
  "> [DONE: Steuererklärung]",
  `> ${CONSULT_EXAMPLE}`,
].join("\n");

export const PROTECTED_TAG_CONTEXTS: { name: string; wrap(tag: string): string }[] = [
  { name: "Codezaun", wrap: tag => `\`\`\`text\n${tag}\n\`\`\`` },
  { name: "Tilde-Zaun", wrap: tag => `~~~\n${tag}\n~~~` },
  { name: "offener Codezaun", wrap: tag => `\`\`\`\n${tag}` },
  { name: "Inline-Code", wrap: tag => `Beispiel: \`${tag}\`` },
  { name: "Inline-Code über Zeilen", wrap: tag => `Beispiel: \`Code\n${tag}\nEnde\`` },
  { name: "eingerückter Code nach Leerzeile", wrap: tag => `Beispiel:\n\n    ${tag}` },
  { name: "Codezaun im Listenpunkt", wrap: tag => `- Beispiel:\n\n  \`\`\`\n  ${tag}\n  \`\`\`` },
  { name: "Zitat", wrap: tag => `> ${tag}` },
  { name: "Zitat-Fortsetzung ohne Marker", wrap: tag => `> Beispiel\n${tag}` },
  { name: "Tabellenzelle", wrap: tag => `| Beispiel |\n| --- |\n| ${tag} |` },
  { name: "gerade Anführungszeichen", wrap: tag => `Beispiel: "${tag}"` },
  { name: "deutsche Anführungszeichen", wrap: tag => `Beispiel: „${tag}“` },
  { name: "englische Anführungszeichen", wrap: tag => `Beispiel: “${tag}”` },
  { name: "Guillemets", wrap: tag => `Beispiel: «${tag}»` },
  { name: "umgekehrte Guillemets", wrap: tag => `Beispiel: »${tag}«` },
  { name: "Zollzeichen", wrap: tag => `24" Bildschirm ${tag} und 27" Bildschirm` },
  { name: "Codezaun mit CRLF", wrap: tag => `\`\`\`\r\n${tag}\r\n\`\`\`` },
];
