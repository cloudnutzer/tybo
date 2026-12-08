/** #935: steuerbare Promises beweisen Parallelität ohne Zeitmessung. */
import { expect, spyOn, test } from "bun:test";
import type { PromptEmbedding } from "../src/lib/prompt-embedding";
import { buildPromptContext, buildResumePrompt } from "../src/lib/prompt-builder";
import { memoryDeltaSelection } from "../src/lib/memory/context";
import { followUpSearch } from "../src/lib/memory/follow-up";
import type { HitsWithFacts } from "../src/lib/store/types";
import { contextFixture, TEST_VECTOR } from "./prompt-context-fixture";

const opts = { userMessage: "Garten Notiz", chatId: "web:test", agentName: "general", sinceMs: 1 };
for (const resume of [false, true]) {
  test(`${resume ? "Resume" : "frisch"}: Quellen starten vor dem Auflösen; Suche wartet auf Verlauf und Vektor`, async () => {
    const f = contextFixture({ name: "parallel", message: opts.userMessage });
    const history = Promise.withResolvers<void>();
    const embedding = Promise.withResolvers<typeof TEST_VECTOR>();
    const memory = Promise.withResolvers<void>();
    const knowledge = Promise.withResolvers<void>();
    const allStarted = Promise.withResolvers<void>();
    const searchStarted = Promise.withResolvers<void>();
    const started = new Set<string>();
    const start = (name: string) => { started.add(name); if (started.size === 4) allStarted.resolve(); };
    try {
      const expected = resume ? await buildResumePrompt(opts, f.sources) : await buildPromptContext(opts, f.sources);
      f.embed.mockImplementation(() => { start("embedding"); return embedding.promise; });
      const sources = { ...f.sources,
        recent: async () => { start("history"); await history.promise; return f.recent; },
        recentIds: async () => { start("history"); await history.promise; return ["m-1"]; },
        memory: async () => { start("memory"); await memory.promise; return (await import("../src/lib/memory")).getMemorySelection(opts.userMessage); },
        memorySince: async () => { start("memory"); await memory.promise; return memoryDeltaSelection([f.facts[0], f.goals[0]]); },
        knowledge: async (_text: string, embed?: PromptEmbedding) => { start("knowledge"); await embed?.(); await knowledge.promise; return (await import("../src/lib/knowledge-base")).getKnowledgeSelection(opts.userMessage, { embed: async () => TEST_VECTOR }); },
        followUpKnowledge: async (_text: string, embed?: PromptEmbedding) => { start("knowledge"); await embed?.(); await knowledge.promise; return f.knowledge; },
        similar: async (_chat: string, _text: string, _limit: number, options?: { excludeIds?: string[] }, embed?: PromptEmbedding) => {
          expect(await embed?.()).toBe(TEST_VECTOR);
          expect(options?.excludeIds).toEqual(["m-1"]); searchStarted.resolve(); return [f.hit];
        },
        followUp: async (_chat: string, _text: string, _limit: number, _facts: unknown, options?: { excludeIds?: string[] }, embed?: PromptEmbedding) => {
          expect(await embed?.()).toBe(TEST_VECTOR);
          expect(options?.excludeIds).toEqual(["m-1"]); searchStarted.resolve(); return { messages: [f.hit], facts: f.facts.slice(0, 7) };
        },
      };
      const result = resume ? buildResumePrompt(opts, sources) : buildPromptContext(opts, sources);
      await allStarted.promise;
      expect([...started].sort()).toEqual(["embedding", "history", "knowledge", "memory"]);
      history.resolve();
      embedding.resolve(TEST_VECTOR);
      await searchStarted.promise;
      // Speicher und Wissen sind noch offen, trotzdem läuft die Suche schon.
      memory.resolve(); knowledge.resolve();
      expect(await result).toEqual(expected);
    } finally { f.restore(); }
  });
}

for (const outcome of ["facts", "empty", "search-error"] as const) {
  test(`Folgesuche startet Wort- und Bedeutungssuche zusammen: ${outcome}`, async () => {
    const f = contextFixture({ name: "Folgesuche", message: opts.userMessage });
    const semantic = Promise.withResolvers<HitsWithFacts>();
    const words = Promise.withResolvers<typeof f.facts>();
    const started: string[] = [];
    const search = spyOn(f.store.messages, "searchWithFacts").mockImplementation(() => { started.push("semantic"); return semantic.promise; });
    const text = spyOn(f.store.memory, "searchFacts").mockImplementation(() => { started.push("words"); return words.promise; });
    try {
      const pending = followUpSearch("web:test", opts.userMessage, 5, { limit: 10, excludeIds: ["f-0"] });
      expect(started).toEqual(["semantic", "words"]);
      expect(text).toHaveBeenCalledWith(opts.userMessage, 10, { excludeIds: ["f-0"], minTerms: 2 });
      if (outcome === "facts") {
        words.reject(new Error("unbenötigte Wortsuche fehlgeschlagen"));
        semantic.resolve({ messages: [f.hit], facts: f.facts });
        expect(await pending).toEqual({ messages: [f.hit], facts: f.facts });
      } else {
        words.resolve(f.facts);
        if (outcome === "empty") semantic.resolve({ messages: [f.hit], facts: [] });
        else semantic.reject(new Error("Suche fehlgeschlagen"));
        expect(await pending).toEqual({ messages: outcome === "empty" ? [f.hit] : [], facts: f.facts });
      }
    } finally { search.mockRestore(); text.mockRestore(); f.restore(); }
  });
}
