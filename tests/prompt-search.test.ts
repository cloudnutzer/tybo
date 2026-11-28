/** Suchkontext ohne eigene Frage und ohne Wiederholung des Verlaufs (Issue #576). */
import { afterEach, describe, expect, test } from "bun:test";
import { buildPromptContext, buildResumePrompt, type PromptSources } from "../src/lib/prompt-builder";
import { getStore } from "../src/lib/store";
import type { Message, MessageSearchOptions } from "../src/lib/store/types";
import { useFakeSupabase } from "./supabase-fixture";

const CHAT = "test-chat";
const QUESTION = "Wann war der Termin mit Müller?";
const row = (id: number, content = QUESTION, at = "2026-11-18T12:00:00Z"): Message => ({
  id: String(id), chat_id: CHAT, role: "user", content, created_at: at,
});
const section = (prompt: string) => prompt.split("\n\n---\n\n").find(part => part.startsWith("## SEMANTIC SEARCH RESULTS")) ?? "";
const quiet: Partial<PromptSources> = {
  agent: () => undefined, overrides: () => "", consultation: () => "",
  profile: async () => "", core: async () => "", memory: async () => "",
  knowledge: async () => "", claudeNotes: async () => "", memorySince: async () => "",
  now: () => new Date("2026-11-19T12:00:00Z"), timeZone: () => "UTC",
};
const opts = { userMessage: QUESTION, chatId: CHAT, agentName: "general", topicId: 7 };

describe("Prompt-Suchtreffer", () => {
  for (const channel of ["telegram", "web"] as const) {
    for (const repeated of [false, true]) {
      test(`${channel}: aktuelle Kennung fällt heraus, ${repeated ? "wortgleiche ältere bleibt" : "Frage genau einmal"}`, async () => {
        const older = { ...row(1, repeated ? QUESTION : "ältere Frage"), metadata: { msgId: "older" } };
        const current = { ...row(2), metadata: { msgId: "current" } };
        // Bei Telegram können später eingetroffene Fragen schon gespeichert sein.
        const later = { ...row(3, "später eingetroffen"), metadata: { msgId: "later" } };
        const { fullPrompt } = await buildPromptContext({ ...opts, channel, currentMessageId: "current" }, {
          ...quiet, recent: async () => [older, current, later],
          similar: async (_chat, _query, _limit, options) => {
            expect(options?.excludeIds).toEqual(["1", "2", "3"]);
            // Auch eine alte Function, die den Ausschluss ignoriert, darf kein Doppel erzeugen.
            return [current];
          },
        });
        expect(fullPrompt.split(QUESTION).length - 1).toBe(repeated ? 2 : 1);
        expect(fullPrompt).toContain(older.content);
        expect(fullPrompt).toContain(later.content);
        expect(section(fullPrompt)).toBe("");
      });
    }
  }

  test("Kennung statt Text: Zitat, bereinigte Erwähnung und Medien-Prompt dürfen anders lauten", async () => {
    for (const [stored, prompt] of [
      ["@research_bot suche", "suche"], ["Frage", "Zitat: Antwort\n\nFrage"],
      ["[Foto] Strand", "Analysiere /tmp/foto.jpg"], ["Anhang: bericht.pdf", "Text aus dem PDF"],
    ]) {
      const { fullPrompt } = await buildPromptContext({ ...opts, userMessage: prompt, currentMessageId: "current" }, {
        ...quiet, recent: async () => [{ ...row(1, stored), metadata: { msgId: "current" } }], similar: async () => [],
      });
      expect(fullPrompt).not.toContain("## RECENT CONVERSATION");
      expect(fullPrompt).toEndWith(`## USER MESSAGE\n${prompt}`);
    }
  });

  test("ohne passende Kennung bleibt auch die letzte wortgleiche Nutzerzeile", async () => {
    for (const currentMessageId of [undefined, "", "nicht-gespeichert"]) {
      const { fullPrompt } = await buildPromptContext({ ...opts, currentMessageId }, {
        ...quiet, recent: async () => [{ ...row(1), metadata: { msgId: "older" } }], similar: async () => [],
      });
      // Gespiegelte Web-Turns, Konsultationen und Task-Fortsetzungen speichern vorher keine Frage.
      expect(fullPrompt.split(QUESTION)).toHaveLength(3);
    }
  });

  test("Übergabe sucht Sessionbeginn und vorausgehende Nutzerzeilen vor dem Entfernen", async () => {
    const messages = [
      { ...row(1, "Antwort davor"), role: "assistant" as const },
      row(2, "Erste Frage der Session"),
      { ...row(3, QUESTION, "2026-11-19T12:00:00Z"), metadata: { msgId: "current" } },
      ...Array.from({ length: 11 }, (_, i) => ({ ...row(4 + i, `Verlauf-${i}`), role: "assistant" as const })),
    ];
    const { fullPrompt } = await buildPromptContext({ ...opts, currentMessageId: "current",
      handover: { fromLabel: "Claude Code", reason: "user", since: Date.parse("2026-11-19T12:00:00Z") },
    }, { ...quiet, recent: async () => messages, similar: async () => [] });
    expect(fullPrompt).toContain("Du übernimmst");
    expect(fullPrompt).toContain("Erste Frage der Session");
    expect(fullPrompt).not.toContain("Antwort davor");
    expect(fullPrompt.split(QUESTION)).toHaveLength(2);
  });

  test("Einleitung gilt für Vektor- und Texttreffer, frisch, fortgesetzt und im Fallback", async () => {
    const introduction = "Frühere passende Nachrichten außerhalb des jüngsten Verlaufs (nach Bedeutung oder Stichwörtern):";
    for (const similarity of [undefined, 0.9]) {
      const hits = [{ ...row(1), ...(similarity === undefined ? {} : { similarity }) }];
      const sources = { ...quiet, recent: async () => [], recentIds: async () => [], similar: async () => hits, followUp: async () => ({ messages: hits, facts: [] }) };
      const fresh = await buildPromptContext(opts, sources);
      const resume = await buildResumePrompt(opts, sources);
      for (const prompt of [fresh.fullPrompt, fresh.fallbackContext, resume]) {
        expect(prompt).toContain(`## SEMANTIC SEARCH RESULTS\n${introduction}`);
        expect(prompt).not.toContain("close in meaning");
      }
    }
  });

  for (const count of [10, 30]) {
    test(`${count} gelesene Zeilen bleiben draußen, ältere wortgleiche Frage bleibt`, async () => {
      const old = row(1, QUESTION, "2026-01-01T12:00:00Z");
      const recent = Array.from({ length: count }, (_, i) => ({ ...row(100 + i, i === count - 1 ? QUESTION : `Verlauf-${i}`), metadata: { msgId: `msg-${i}` } }));
      let options: MessageSearchOptions | undefined;
      const { fullPrompt, fallbackContext } = await buildPromptContext({ ...opts,
        currentMessageId: `msg-${count - 1}`,
        ...(count === 30 ? { handover: { fromLabel: "Claude Code", reason: "user" as const, since: 1 } } : {}),
      }, { ...quiet,
        recent: async (chat, limit, topic) => {
          expect([chat, limit, topic]).toEqual([CHAT, count, 7]);
          return recent;
        },
        // Wie alte Functions: keine Metadaten, numerische bigint-IDs, Ausschlüsse ignoriert.
        similar: async (_chat, _query, _limit, search) => {
          options = search;
          return [...recent.map(r => ({ ...r, id: Number(r.id) } as unknown as Message)), old];
        },
      });
      expect(options?.excludeIds).toEqual(recent.map(r => r.id!));
      expect(section(fullPrompt)).toContain("Jan 1, 2026");
      expect(section(fullPrompt).match(/User:/g)).toHaveLength(1);
      expect(section(fullPrompt)).not.toContain("Nov 18, 2026");
      expect(section(fullPrompt)).not.toContain("Verlauf-");
      expect(fallbackContext).toContain(section(fullPrompt));
      expect(fullPrompt.split(QUESTION)).toHaveLength(3); // ältere Suchstelle plus aktuelle Frage
    });
  }

  test("Folgenachricht liest das eigene Topic, schließt die aktuelle und jüngste Beiträge aus", async () => {
    const recent = [row(2, "bekannter Beitrag"), row(3)];
    const prompt = await buildResumePrompt({ ...opts, sinceMs: 1 }, { ...quiet,
      recent: async () => { throw new Error("Resume darf keine Nachrichteninhalte lesen"); },
      recentIds: async (chat, limit, topic) => {
        expect([chat, limit, topic]).toEqual([CHAT, 10, 7]);
        return recent.map(r => r.id!);
      },
      followUp: async (_chat, _query, _limit, _facts, options) => {
        expect(options?.excludeIds).toEqual(["2", "3"]);
        return { messages: [...recent, row(1, QUESTION, "2026-01-01T12:00:00Z")], facts: [] };
      },
    });
    expect(section(prompt)).toContain("Jan 1, 2026");
    expect(section(prompt).match(/User:/g)).toHaveLength(1);
    expect(section(prompt)).not.toContain("bekannter Beitrag");
    expect(prompt).not.toContain("## RECENT CONVERSATION");
  });

  test("Resume liest über den echten Store nur IDs, mit Topic- und Meldungsfilter vor dem Limit", async () => {
    const fake = useFakeSupabase({ rows: () => [{ id: 3 }, { id: "2" }] });
    try {
      const prompt = await buildResumePrompt(opts, { ...quiet,
        recent: async () => { throw new Error("Resume darf keine Nachrichteninhalte lesen"); },
        followUp: async (_chat, _query, _limit, _facts, options) => {
          expect(options?.excludeIds).toEqual(["2", "3"]);
          return { messages: [row(3), row(2), row(1, QUESTION, "2026-01-01T12:00:00Z")], facts: [] };
        },
      });
      expect(fake.requests).toHaveLength(1);
      const request = fake.requests[0]!;
      expect(request.method).toBe("GET");
      expect(request.url.pathname).toBe("/rest/v1/messages");
      const params = request.url.searchParams;
      expect(params.get("select")).toBe("id");
      expect(params.get("chat_id")).toBe(`eq.${CHAT}`);
      expect(params.get("session_key")).toBe(`eq.topic:${CHAT}:7`);
      expect(params.get("or")).toBe("(metadata->>display_only.is.null,metadata->>display_only.neq.true)");
      expect(params.get("order")).toBe("created_at.desc");
      expect(params.get("limit")).toBe("10");
      const order = [...params.keys()];
      expect(order.indexOf("or")).toBeLessThan(order.indexOf("order"));
      expect(order.indexOf("order")).toBeLessThan(order.indexOf("limit"));
      expect(section(prompt)).toContain("Jan 1, 2026");
      expect(section(prompt).match(/User:/g)).toHaveLength(1);
    } finally {
      fake.restore();
    }
  });

  test("höchstens fünf, bei weniger Treffern weniger, ohne Treffer kein Abschnitt", async () => {
    for (const count of [0, 2, 8]) {
      const current = row(99);
      const { fullPrompt } = await buildPromptContext(opts, { ...quiet,
        recent: async () => [current],
        similar: async () => [current, ...Array.from({ length: count }, (_, i) => row(i))],
      });
      expect(section(fullPrompt).match(/User:/g)?.length ?? 0).toBe(Math.min(count, 5));
    }
  });
});

describe("ältere Edge Function", () => {
  let fake: ReturnType<typeof useFakeSupabase>;
  afterEach(() => fake?.restore());
  for (const withFacts of [false, true]) {
    test(`${withFacts ? "mit Fakten" : "ohne Fakten"}: Reserve füllt nach Ausschluss fünf Plätze`, async () => {
      const rows = Array.from({ length: 15 }, (_, i) => row(i));
      fake = useFakeSupabase({ respond: request => {
        if (!request.url.pathname.includes("/functions/")) return undefined;
        const body = JSON.parse(request.body);
        expect(body.limit).toBe(15);
        expect(body.exclude_ids).toEqual(rows.slice(0, 10).map(r => r.id));
        return Response.json(rows.slice(0, body.limit));
      } });
      const messages = getStore().messages;
      const options = { excludeIds: rows.slice(0, 10).map(r => r.id!) };
      const result = withFacts
        ? (await messages.searchWithFacts(CHAT, QUESTION, 5, { limit: 5, excludeIds: [] }, options)).messages
        : await messages.search(CHAT, QUESTION, 5, options);
      expect(result.map(r => r.id)).toEqual(["10", "11", "12", "13", "14"]);
    });
  }
  test("nur eigene Frage nach Bedeutung: direkter Text-Rückfall holt die ältere Stelle", async () => {
    const current = row(2);
    const old = row(1, QUESTION, "2026-01-01T12:00:00Z");
    fake = useFakeSupabase({ edge: () => [current], rows: () => [current, old] });
    const result = await getStore().messages.search(CHAT, QUESTION, 5, { excludeIds: ["2"] });
    expect(result).toEqual([old]);
    expect(fake.requests.some(r => r.url.pathname === "/rest/v1/messages")).toBe(true);
  });
});
