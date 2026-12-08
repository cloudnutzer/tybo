/** Erfundenes Gedächtnis auf Store-Port-Ebene; weder private Dateien noch Netz. */
import { spyOn } from "bun:test";
import * as embeddings from "../src/lib/embedding";
import * as stores from "../src/lib/store";
import type { MemoryItem, KnowledgeHit, Message } from "../src/lib/store/types";
import type { PromptSources } from "../src/lib/prompt-builder";

export const FIXED_NOW = new Date("2026-11-20T12:00:00Z");
export const TEST_VECTOR: embeddings.ConfiguredEmbedding = {
  vector: [1, 0, 0], config: { provider: "openai", model: "text-embedding-3-small" },
};
export interface ContextCase {
  name: string;
  message: string;
  resume?: boolean;
  large?: boolean;
  noVector?: boolean;
  missingSimilarities?: boolean;
  own?: boolean;
  file?: boolean;
  wordFacts?: boolean;
}

export function contextFixture(spec: ContextCase) {
  const saved = { zone: process.env.USER_TIMEZONE, budget: process.env.MEMORY_CONTEXT_CHARS };
  process.env.USER_TIMEZONE = "UTC";
  process.env.MEMORY_CONTEXT_CHARS = "400";
  const facts: MemoryItem[] = Array.from({ length: spec.large ? 14 : 3 }, (_, i) => ({
    id: `f-${i}`, type: "fact", content: `Garten Notiz ${i}: Im erfundenen Garten steht Beet ${i} neben dem Weg.`,
    created_at: "2026-11-01T10:00:00Z",
  }));
  const goals: MemoryItem[] = [{ id: "g-1", type: "goal", content: "Ein neues Hochbeet planen", created_at: "2026-11-02T10:00:00Z" }];
  const recent: Message[] = [{ id: "m-1", chat_id: "web:test", role: "user", content: "Wir planen den Garten.", created_at: "2026-11-20T11:58:00Z" }];
  const hit: Message = { id: "m-2", chat_id: spec.own ? "web:anders" : "web:test", role: "assistant",
    content: "Das Hochbeet steht am Weg.", created_at: "2026-11-10T12:00:00Z" };
  const knowledge: KnowledgeHit[] = [0, 1, 2].map(i => ({ id: `k-${i}`, category: "learning", title: `Beetplan ${i}`,
    content: `Erfundener Hinweis zum Beet ${i}.`, match: "semantic" }));
  const base = stores.getStore();
  const memory = { ...base.memory, facts: async () => facts, activeGoals: async () => goals,
    changedSince: async () => [facts[0], goals[0]],
    factSimilarities: async () => spec.missingSimilarities ? "fehlt" as const : new Map(facts.map((f, i) => [String(f.id), i / 20])),
    factVectors: async () => new Map(facts.map((f, i) => [String(f.id), [i, 14 - i, 0]])),
    searchFacts: async () => facts.slice(1, 5),
  };
  const store: stores.Store = { ...base, backend: spec.file ? "file" as const : "supabase" as const, memory,
    messages: { ...base.messages, recent: async () => recent, recentIds: async () => ["m-1"],
      search: async () => [hit],
      searchWithFacts: async () => ({ messages: [hit], facts: spec.wordFacts || spec.noVector ? null : facts.slice(0, 7) }),
    },
    knowledge: { ...base.knowledge, context: async () => knowledge },
  };
  const storeSpy = spyOn(stores, "getStore").mockReturnValue(store);
  const embed = spyOn(embeddings, "embedWithConfig").mockImplementation(async () => spec.noVector ? null : TEST_VECTOR);
  const network = spyOn(globalThis, "fetch").mockRejectedValue(new Error("Kein Netz im Prompt-Test"));
  const sources: Partial<PromptSources> = {
    agent: () => ({ name: "Test", systemPrompt: "Du planst einen erfundenen Garten.", model: "test" }),
    profile: async () => "Erfundenes Profil: Gartenfreund", core: async () => "Kurze Antworten bevorzugt.",
    overrides: () => "", consultation: () => "", claudeNotes: async () => "", agyRules: async () => "",
    topicPurposes: () => ({}), topicName: async () => "Garten",
    searchScope: () => spec.own ? "own" : "chat", ownChatIds: () => ["web:test", "web:anders"],
    now: () => FIXED_NOW, timeZone: () => "UTC",
  };
  return { store, facts, goals, recent, hit, knowledge, embed, network, sources, restore() {
    network.mockRestore(); embed.mockRestore(); storeSpy.mockRestore(); stores.resetStore();
    for (const [key, value] of [["USER_TIMEZONE", saved.zone], ["MEMORY_CONTEXT_CHARS", saved.budget]]) {
      if (value === undefined) delete process.env[key!]; else process.env[key!] = value;
    }
  } };
}
