/** Herkunft in allen Promptformen, nur mit own; Namen kommen aus Testquellen. */
import { expect, test } from "bun:test";
import { buildPromptContext, buildResumePrompt, type PromptSources } from "../src/lib/prompt-builder";
import type { Message } from "../src/lib/store/types";

const GROUP = "-100";
const DIRECT = "111";
const WEB = "web:00000000-0000-4000-8000-000000000001";
const hit = (chat_id: string, topic_id?: number | string | null, metadata?: Record<string, unknown>): Message => ({
  id: "1", chat_id, topic_id, metadata, content: "Dateisuche Suchindex: Ein früherer Versuch.", role: "user",
});
const cases: { name: string; chat: string; topic?: number; row: Message; label: string; groups?: string[] }[] = [
  { name: "Gruppe mit bekanntem Topic", chat: DIRECT, row: hit(GROUP, 7), label: "aus der Gruppe, Topic Werkstatt" },
  { name: "Topic ohne Namen", chat: DIRECT, row: hit(GROUP, "8"), label: "aus der Gruppe, Topic 8" },
  { name: "General der Gruppe", chat: DIRECT, row: hit(GROUP, null), label: "aus der Gruppe, General" },
  { name: "Direktchat", chat: GROUP, topic: 7, row: hit(DIRECT, null), label: "aus dem Direktchat" },
  { name: "Web-Gespräch", chat: GROUP, row: hit(WEB, null), label: "aus einem Web-Gespräch" },
  { name: "anderes Topic derselben Gruppe", chat: GROUP, topic: 8, row: hit(GROUP, 7), label: "aus der Gruppe, Topic Werkstatt" },
  { name: "Topic aus älteren Text-Metadaten", chat: GROUP, topic: 8, row: hit(GROUP, undefined, { topicId: 7 }), label: "aus der Gruppe, Topic Werkstatt" },
  { name: "gleiches Topic derselben Gruppe", chat: GROUP, topic: 7, row: hit(GROUP, "7"), label: "" },
  { name: "General im eigenen General", chat: GROUP, row: hit(GROUP, null), label: "" },
  { name: "alter Bedeutungstreffer ohne Topic wird nicht als General ausgegeben", chat: GROUP, topic: 7, row: hit(GROUP), label: "" },
  { name: "mehrere Gruppen, gleicher Topic-Schlüssel", chat: DIRECT, row: hit(GROUP, 7), label: "aus der Gruppe, Topic 7", groups: [GROUP, "-200"] },
];

for (const scope of ["own", "chat"] as const) for (const c of cases) {
  test(`${scope}: ${c.name}`, async () => {
    const sources: Partial<PromptSources> = {
      searchScope: () => scope,
      ownChatIds: () => [DIRECT, ...(c.groups ?? [GROUP]), WEB],
      topicName: async id => { expect(c.groups).toBeUndefined(); return id === 7 ? "Werkstatt" : undefined; },
      agent: () => undefined, overrides: () => "", consultation: () => "",
      profile: async () => "", core: async () => "", memory: async () => "", memorySince: async () => "",
      knowledge: async () => "", followUpKnowledge: async () => [],
      recent: async () => [], recentIds: async () => [],
      similar: async () => [c.row], followUp: async () => ({ messages: [c.row], facts: [] }),
    };
    const opts = { chatId: c.chat, topicId: c.topic, userMessage: "Dateisuche Suchindex", agentName: "general" };
    const fresh = await buildPromptContext(opts, sources);
    const resume = await buildResumePrompt(opts, sources);
    for (const p of [fresh.fullPrompt, fresh.fallbackContext, resume]) {
      expect(p).toContain(c.row.content);
      if (scope === "own" && c.label) expect(p).toContain(`[${c.label}]`);
      else expect(p).not.toContain("[aus ");
    }
  });
}

test("Standard liest weder eigene Chatlisten noch Topic-Namen", async () => {
  const fail = () => { throw new Error("darf im Standard nicht gelesen werden"); };
  const fresh = await buildPromptContext({ chatId: DIRECT, userMessage: "Suche", agentName: "general" }, {
    searchScope: () => "chat", ownChatIds: fail, topicName: fail,
    agent: () => undefined, profile: async () => "", core: async () => "", memory: async () => "", knowledge: async () => "",
    overrides: () => "", consultation: () => "", recent: async () => [], similar: async () => [hit(DIRECT)],
  });
  expect(fresh.fullPrompt).toContain("Ein früherer Versuch");
  expect(fresh.fullPrompt).not.toContain("[aus ");
});
