/** #935: ein Vektor für alle Nutzer, getrennt je Turn und ohne echtes Netz. */
import { expect, spyOn, test } from "bun:test";
import { buildPromptContext, buildResumePrompt } from "../src/lib/prompt-builder";
import { getMemorySelection } from "../src/lib/memory";
import { promptEmbedding, withTurnEmbedding } from "../src/lib/prompt-embedding";
import { markSupabaseUnavailable, resetSupabaseAvailability } from "../src/lib/supabase-request";
import { contextFixture, TEST_VECTOR } from "./prompt-context-fixture";

const opts = { userMessage: "Garten Notizen zum Beet", chatId: "web:test", agentName: "general" };
for (const resume of [false, true]) {
  test(`${resume ? "Resume" : "frisch"}: genau einmal, derselbe Vektor bei Suche, Wissen und Fakten`, async () => {
    const f = contextFixture({ name: "Zähler", message: opts.userMessage, large: true });
    const memory = spyOn(f.store.memory, "factSimilarities");
    const knowledge = spyOn(f.store.knowledge, "context");
    const messages = spyOn(f.store.messages, resume ? "searchWithFacts" : "search");
    try {
      await (resume ? buildResumePrompt(opts, f.sources) : buildPromptContext(opts, f.sources));
      expect(f.embed).toHaveBeenCalledTimes(1);
      expect(f.embed).toHaveBeenCalledWith(opts.userMessage);
      expect(knowledge.mock.calls[0][0].embedding).toBe(TEST_VECTOR);
      const args = messages.mock.calls[0];
      expect(args[resume ? 4 : 3]).toMatchObject({ embedding: TEST_VECTOR });
      if (!resume) expect(memory).toHaveBeenCalledWith(TEST_VECTOR);
      expect(f.network).not.toHaveBeenCalled();
    } finally { memory.mockRestore(); knowledge.mockRestore(); messages.mockRestore(); f.restore(); }
  });

  for (const empty of ["", "[Image attached: /test/bild.png]\n\nUser says: User sent a photo. Describe and respond to it."]) {
    test(`${resume ? "Resume" : "frisch"}: ohne Suchtext kein Embedding (${empty ? "Bild" : "leer"})`, async () => {
      const f = contextFixture({ name: "leer", message: empty, large: true });
      try {
        await (resume ? buildResumePrompt({ ...opts, userMessage: empty }, f.sources) : buildPromptContext({ ...opts, userMessage: empty }, f.sources));
        expect(f.embed).not.toHaveBeenCalled();
      } finally { f.restore(); }
    });
  }
  test(`${resume ? "Resume" : "frisch"}: Datei-Backend ohne Embedding`, async () => {
    const f = contextFixture({ name: "Datei", message: opts.userMessage, file: true, large: true });
    try {
      await (resume ? buildResumePrompt(opts, f.sources) : buildPromptContext(opts, f.sources));
      expect(f.embed).not.toHaveBeenCalled();
    } finally { f.restore(); }
  });
  test(`${resume ? "Resume" : "frisch"}: fehlgeschlagener Versuch wird geteilt`, async () => {
    const f = contextFixture({ name: "Fehler", message: opts.userMessage, large: true, noVector: true });
    const knowledge = spyOn(f.store.knowledge, "context");
    const search = spyOn(f.store.messages, resume ? "searchWithFacts" : "search");
    try {
      f.embed.mockRejectedValue(new Error("Anbieter ausgefallen"));
      const result = await (resume ? buildResumePrompt(opts, f.sources) : buildPromptContext(opts, f.sources));
      expect(f.embed).toHaveBeenCalledTimes(1);
      expect(search.mock.calls[0][resume ? 4 : 3]).not.toHaveProperty("embedding");
      if (resume) expect(knowledge).not.toHaveBeenCalled();
      else expect(knowledge.mock.calls[0][0].embedding).toBeNull();
      expect(typeof result === "string" ? result : result.fullPrompt).toContain("Garten Notiz");
    } finally { knowledge.mockRestore(); search.mockRestore(); f.restore(); }
  });
}

test("Gedächtnis unter Budget benötigt selbst keinen Vektor", async () => {
  const f = contextFixture({ name: "Budget", message: opts.userMessage });
  try {
    await getMemorySelection(opts.userMessage, { embed: promptEmbedding(opts.userMessage) });
    expect(f.embed).not.toHaveBeenCalled();
  } finally { f.restore(); }
});

test("Neuaufbau im Turn teilt den Vektor, nächste und parallele Turns beginnen neu", async () => {
  const f = contextFixture({ name: "Turns", message: opts.userMessage, large: true });
  const turn = () => withTurnEmbedding(async () => {
    await buildResumePrompt(opts, f.sources);
    await buildPromptContext(opts, f.sources);
  });
  try {
    await turn();
    expect(f.embed).toHaveBeenCalledTimes(1);
    await Promise.all([turn(), turn()]);
    expect(f.embed).toHaveBeenCalledTimes(3);
  } finally { f.restore(); }
});

test("8000 Zeichen unverändert; bekannte Störung überspringt auch den Anbieter", async () => {
  const f = contextFixture({ name: "Grenzen", message: "x" });
  try {
    await buildPromptContext({ ...opts, userMessage: "x".repeat(9000) }, f.sources);
    expect(f.embed).toHaveBeenCalledWith("x".repeat(8000));
    markSupabaseUnavailable();
    await buildPromptContext(opts, f.sources);
    expect(f.embed).toHaveBeenCalledTimes(1);
  } finally { resetSupabaseAvailability(); f.restore(); }
});

test("ersetzte Suchquellen und Gedächtnis unter Budget lösen keinen unbenötigten Anbieteraufruf aus", async () => {
  const f = contextFixture({ name: "ohne Bedarf", message: opts.userMessage });
  try {
    const sources = { ...f.sources, knowledge: async () => "", followUpKnowledge: async () => [],
      similar: async () => [], followUp: async () => ({ messages: [], facts: [] }) };
    await buildPromptContext(opts, sources);
    await buildResumePrompt(opts, sources);
    expect(f.embed).not.toHaveBeenCalled();
  } finally { f.restore(); }
});
