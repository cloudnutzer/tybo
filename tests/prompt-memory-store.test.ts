/** #935: echte Store-Verdrahtung, Listen frisch und strikte Supabase-Lesewege. */
import { expect, test } from "bun:test";
import { getMemoryContext, listFacts } from "../src/lib/memory";
import { getStore, resetStore } from "../src/lib/store";
import { defaultPromptSources } from "../src/lib/prompt-builder";
import { markSupabaseUnavailable, resetSupabaseAvailability } from "../src/lib/supabase-request";
import { useFakeSupabase } from "./supabase-fixture";

for (const failed of ["fact", "goal"] as const) test(`Supabase ${failed}: strikter Lesefehler wird beim nächsten Prompt neu versucht`, async () => {
  let broken = true;
  const fake = useFakeSupabase({ respond: r => {
    if (r.url.pathname !== "/rest/v1/memory") return;
    const type = r.url.searchParams.get("type")?.slice(3) ?? "fact";
    if (broken && type === failed) return Response.json({ code: "XX000", message: "Testfehler" }, { status: 400 });
    return Response.json([{ id: type, type, content: `Erfundener ${type}` }]);
  } });
  try {
    const first = await getMemoryContext();
    expect(first).not.toContain(`Erfundener ${failed}`);
    expect(first).toContain(`Erfundener ${failed === "fact" ? "goal" : "fact"}`);
    broken = false;
    const next = await getMemoryContext();
    expect(next).toContain("Erfundener fact"); expect(next).toContain("Erfundener goal");
    const count = fake.requests.length;
    expect(await getMemoryContext()).toBe(next);
    expect(fake.requests).toHaveLength(count);
  } finally { fake.restore(); }
});

test("Store-Verdrahtung: /memory liest frisch, direkter Schreiber entwertet und resetStore trennt den Zustand", async () => {
  let content = "Altes Beet";
  const fake = useFakeSupabase({ respond: r => {
    if (r.url.pathname !== "/rest/v1/memory") return;
    if (r.method === "PATCH") { content = "Geändertes Beet"; return Response.json([{ id: "1" }]); }
    return Response.json(r.url.searchParams.get("type") === "eq.fact" ? [{ id: "1", type: "fact", content }] : []);
  } });
  try {
    expect(await getMemoryContext()).toContain("Altes Beet");
    content = "Externes Beet";
    expect(await getMemoryContext()).toContain("Altes Beet");
    expect(await listFacts()).toContain("Externes Beet");
    expect((await getStore().memory.facts({ strict: true }))[0].content).toBe("Externes Beet");
    await getStore().memory.archiveFact("1", "Externes Beet");
    expect(await getMemoryContext()).toContain("Geändertes Beet");
    content = "Neuer Store";
    resetStore();
    expect(await getMemoryContext()).toContain("Neuer Store");
    markSupabaseUnavailable();
    expect(await defaultPromptSources.memory("Beet")).toEqual({ context: "", factIds: [] });
  } finally { resetSupabaseAvailability(); fake.restore(); }
});
