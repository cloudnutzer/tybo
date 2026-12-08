/** #935: Vorher-Abzug vor dem Umbau, zwanzig erfundene Eingaben, echte Kontextlogik. */
import { expect, test } from "bun:test";
import { buildPromptContext, buildResumePrompt } from "../src/lib/prompt-builder";
import { contextFixture, FIXED_NOW, type ContextCase } from "./prompt-context-fixture";

const CASES: ContextCase[] = [
  { name: "frisch unter Budget", message: "Wie plane ich das Garten Beet?" },
  { name: "frisch über Budget", message: "Welche Garten Notiz ist wichtig?", large: true },
  { name: "frisch ohne Vektor", message: "Wo steht das Garten Beet?", large: true, noVector: true },
  { name: "frisch alte Datenbank", message: "Ordne die Garten Notizen.", large: true, missingSimilarities: true },
  { name: "frisch ohne Suchtext", message: "", large: true },
  { name: "frisch Bild ohne Text", message: "[Image attached: /test/bild.png]\n\nUser says: User sent a photo. Describe and respond to it." },
  { name: "frisch Scope own", message: "Was steht zum Hochbeet im anderen Gespräch?", own: true },
  { name: "frisch wenig Fakten ohne Vektor", message: "Nenne die Garten Ziele.", noVector: true },
  { name: "frisch Bild mit Text", message: "[Image attached: /test/beet.png]\n\nUser says: Passt das Garten Beet hier?" },
  { name: "frisch Transkript", message: "[Voice message transcription]: Plane den Garten Weg.", large: true },
  { name: "frisch kurzer Text", message: "Beet?", large: true },
  { name: "frisch eigene Chats alte Datenbank", message: "Garten Plan vergleichen", own: true, large: true, missingSimilarities: true },
  { name: "Resume bekannte Fakten", message: "Und welches Garten Beet zuerst?", resume: true },
  { name: "Resume viele Fakten", message: "Welche Garten Notizen fehlen noch?", resume: true, large: true },
  { name: "Resume Wortsuche", message: "Garten Notiz bitte nachladen", resume: true, wordFacts: true },
  { name: "Resume ohne Vektor", message: "Garten Notiz zum Weg", resume: true, noVector: true },
  { name: "Resume ohne Suchtext", message: "  \n\t", resume: true },
  { name: "Resume Dokument ohne Text", message: "[User sent a document saved at: /test/plan.pdf, filename: plan.pdf]\n\nUser sent a document: plan.pdf", resume: true },
  { name: "Resume Scope own", message: "Hochbeet aus dem anderen Gespräch", resume: true, own: true },
  { name: "Resume Text mit Umlauten", message: "Welche Größe für die Garten Beete?", resume: true, own: true, wordFacts: true },
];

for (const spec of CASES) {
  test(spec.name, async () => {
    const fixture = contextFixture(spec);
    try {
      const opts = { userMessage: spec.message, chatId: "web:test", agentName: "general", channel: "web" as const };
      if (spec.resume) {
        let facts: string[] = [], knowledge: string[] = [];
        const prompt = await buildResumePrompt({ ...opts, sinceMs: FIXED_NOW.getTime() - 60_000,
          shownFactIds: ["f-1"], shownKnowledgeIds: ["k-0"],
          onFactsShown: ids => { facts = ids; }, onKnowledgeShown: ids => { knowledge = ids; },
        }, fixture.sources);
        expect({ prompt, facts, knowledge }).toMatchSnapshot();
      } else {
        expect(await buildPromptContext(opts, fixture.sources)).toMatchSnapshot();
      }
      expect(fixture.network).not.toHaveBeenCalled();
    } finally { fixture.restore(); }
  });
}
