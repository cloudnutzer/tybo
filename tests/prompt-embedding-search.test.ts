/** #935: direkter Suchweg und alte Function, HTTP vollständig als Attrappe. */
import { expect, test } from "bun:test";
import { getStore } from "../src/lib/store";
import { useFakeSupabase } from "./supabase-fixture";
import { TEST_VECTOR } from "./prompt-context-fixture";

const hit = { id: "9", chat_id: "test", role: "user", content: "Garten Beet am Weg", similarity: 0.9 };
const fact = { id: "4", type: "fact", content: "Garten Beet ist grün" };
for (const own of [false, true]) {
  test(`Vektor nutzt geprüfte Nachrichten- und Fakten-RPCs, Scope own=${own}`, async () => {
    const fake = useFakeSupabase({ respond: request => {
      const path = request.url.pathname;
      if (path.endsWith("match_facts_checked")) return Response.json([fact]);
      if (path.endsWith("match_messages_chunked_checked") || path.endsWith("match_messages_in_chats_checked")) return Response.json([hit]);
    } });
    try {
      const found = await getStore().messages.searchWithFacts("test", "Garten Beet", 5, { limit: 10, excludeIds: ["1"] },
        { embedding: TEST_VECTOR, excludeIds: ["2"], minTerms: 2, ...(own ? { chatIds: ["test", "other"] } : {}) });
      expect(found.messages.map(m => m.id)).toEqual(["9"]);
      expect(found.facts?.map(f => f.id)).toEqual(["4"]);
      expect(fake.requests).toHaveLength(2);
      for (const request of fake.requests) expect(JSON.parse(request.body)).toMatchObject({
        p_provider: TEST_VECTOR.config.provider, p_model: TEST_VECTOR.config.model, query_embedding: TEST_VECTOR.vector,
      });
      expect(JSON.parse(fake.requests[0].body).match_count).toBeGreaterThan(5);
      expect(JSON.parse(fake.requests[1].body).p_exclude_ids).toEqual(["1"]);
      expect(fake.requests.every(r => r.url.pathname.includes("_checked"))).toBe(true);
    } finally { fake.restore(); }
  });
}

test("nur ausgeschlossene Bedeutungstreffer: Wortsuche erst nach Ausschluss, serverseitig ebenfalls ausgeschlossen", async () => {
  const fake = useFakeSupabase({ rows: () => [hit], respond: r => r.url.pathname.endsWith("match_messages_chunked_checked")
    ? Response.json([{ ...hit, id: "2" }]) : undefined });
  try {
    const found = await getStore().messages.search("test", "Garten Beet", 5, { embedding: TEST_VECTOR, excludeIds: ["2"], minTerms: 2 });
    expect(found.map(m => m.id)).toEqual(["9"]);
    const text = fake.requests.find(r => r.url.pathname === "/rest/v1/messages")!;
    expect(text.url.searchParams.get("id")).toContain("2");
  } finally { fake.restore(); }
});

test("ohne lokalen Vektor bleibt die alte Function mit eigenem Embedding erreichbar", async () => {
  let calls = 0;
  const fake = useFakeSupabase({ edgeResponse: name => {
    expect(name).toBe("search-memory"); calls++;
    return Response.json([hit]);
  } });
  try {
    const found = await getStore().messages.searchWithFacts("test", "Garten Beet", 5, { limit: 10, excludeIds: [] }, { embedding: null });
    expect(found.messages.map(m => m.id)).toEqual(["9"]);
    expect(found.facts).toBeNull();
    expect(calls).toBe(1);
    expect(JSON.parse(fake.requests[0].body)).not.toHaveProperty("embedding");
  } finally { fake.restore(); }
});

test("fehlende geprüfte RPCs: kein ungeprüfter Vektorvergleich, sicherer Textrückfall", async () => {
  const fake = useFakeSupabase({ rows: () => [hit], respond: r => r.url.pathname.includes("/rpc/")
    ? Response.json({ code: "PGRST202", message: "Test: fehlt" }, { status: 404 }) : undefined });
  try {
    const found = await getStore().messages.search("test", "Garten Beet", 5, { embedding: TEST_VECTOR });
    expect(found.map(m => m.id)).toEqual(["9"]);
    expect(fake.requests.some(r => r.url.pathname.endsWith("/match_messages"))).toBe(false);
    expect(fake.requests.some(r => r.url.pathname.includes("/functions/"))).toBe(false);
  } finally { fake.restore(); }
});
