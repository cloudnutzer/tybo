/**
 * Issue #820: Rangfolge und Gesprächsvielfalt beim Nachschlagen, mit erfundenen
 * Treffern. Den Weg von der Edge Function bis zum Handler prüft zusätzlich
 * message-chunks-search.test.ts.
 */
import { describe, expect, test } from "bun:test";
import {
  createHistorySearchHandler,
  selectHistoryMessageHits,
  type HistoryMessageHit,
  type HistorySearchDeps,
} from "../src/lib/tools/history-search";

function hit(id: string, extra: Partial<HistoryMessageHit> = {}): HistoryMessageHit {
  return { id, chat_id: "1", role: "user", content: `Drachen ${id}`, created_at: "2026-11-22T12:00:00Z", ...extra };
}

function deps(overrides: Partial<HistorySearchDeps> = {}): HistorySearchDeps {
  return {
    chatIds: () => ["1"],
    searchMessages: async () => [],
    knowledgeContext: async () => "",
    searchImages: async () => [],
    searchFacts: async () => [],
    ...overrides,
  };
}

const ids = (rows: HistoryMessageHit[]) => rows.map(row => row.id);

describe("history_search: Ähnlichkeit und Gesprächsvielfalt", () => {
  test("#818: älterer Treffer mit 0,62 steht bei Standardlimit 5 vor fünf jüngeren aus dem anderen Chat", async () => {
    const recent = [0.52, 0.53, 0.54, 0.55, 0.525].map((similarity, i) => hit(`neu-${i}`, { similarity }));
    const older = hit("alt", { chat_id: "-2", role: "assistant", created_at: "2026-10-31T09:00:00Z", similarity: 0.62 });
    const handler = createHistorySearchHandler(deps({
      chatIds: () => ["1", "-2"],
      searchMessages: async chatId => chatId === "1" ? recent : [older],
    }));
    const out = JSON.parse(await handler({ query: "Drachen" }));
    expect(out.messages).toHaveLength(5);
    expect(out.messages[0]).toEqual({ date: "2026-10-31T09:00", speaker: "Bot", text: older.content });
    expect(out.messages.slice(1).map((row: { text: string }) => row.text)).toEqual([
      "Drachen neu-3", "Drachen neu-2", "Drachen neu-1", "Drachen neu-4",
    ]);
    expect(out.messages[1]).toEqual({ date: "2026-11-22T12:00", speaker: "User", text: "Drachen neu-3" });
  });

  test("exakt gleiche Ähnlichkeit: neuere zuerst, fehlende oder ungültige Zeit als 0; Eingabe unverändert", () => {
    const input = Object.freeze([
      hit("ohne", { similarity: 0.6, created_at: undefined }),
      hit("alt", { similarity: 0.6, created_at: "2025-01-01T00:00:00Z" }),
      hit("neu", { similarity: 0.6 }),
      hit("ungültig", { similarity: 0.6, created_at: "kein Datum" }),
      hit("vor-epoch", { similarity: 0.6, created_at: "1960-01-01T00:00:00Z" }),
    ].map(row => Object.freeze(row)));
    expect(ids(selectHistoryMessageHits(input, "Drachen", 5))).toEqual(["neu", "alt", "ohne", "ungültig", "vor-epoch"]);
    expect(input.map(row => row.id)).toEqual(["ohne", "alt", "neu", "ungültig", "vor-epoch"]);
  });

  test("ein Chat: zusätzliche Kandidaten lassen andere Tage hinter dem bisherigen Limit nachrücken", async () => {
    const candidates = [0.9, 0.89, 0.88, 0.87, 0.86].map((similarity, i) => hit(`heute-${i}`, { similarity }));
    candidates.push(
      hit("gestern-1", { similarity: 0.7, created_at: "2026-11-21T11:00:00Z" }),
      hit("gestern-2", { similarity: 0.6, created_at: "2026-11-21T12:00:00Z" }),
    );
    const requested: number[] = [];
    const handler = createHistorySearchHandler(deps({
      searchMessages: async (_chat, _query, limit) => {
        requested.push(limit);
        return candidates.slice(0, limit);
      },
    }));
    const out = JSON.parse(await handler({ query: "Drachen" }));
    expect(requested).toEqual([15]);
    expect(out.messages.map((row: { text: string }) => row.text)).toEqual([
      "Drachen heute-0", "Drachen heute-1", "Drachen heute-2", "Drachen gestern-1", "Drachen gestern-2",
    ]);
  });

  test("ohne genügend Alternativen füllen zurückgestellte Treffer auf, die Ausgabe bleibt nach Rang geordnet", () => {
    const dominant = [0.9, 0.89, 0.88, 0.87, 0.86, 0.85].map((similarity, i) => hit(`a${i}`, { similarity }));
    // Ein Abschnitt kann unter 0,5 liegen; der Handler setzt keine neue Schwelle.
    const alternative = hit("anderer-chat", { chat_id: "-2", similarity: 0.4 });
    expect(ids(selectHistoryMessageHits([...dominant, alternative], "Drachen", 5))).toEqual(["a0", "a1", "a2", "a3", "anderer-chat"]);
    expect(ids(selectHistoryMessageHits(dominant, "Drachen", 5))).toEqual(["a0", "a1", "a2", "a3", "a4"]);
    expect(ids(selectHistoryMessageHits([...dominant, alternative], "Drachen", 15))).toEqual([
      "a0", "a1", "a2", "a3", "a4", "a5", "anderer-chat",
    ]);
    expect(selectHistoryMessageHits([], "Drachen", 5)).toEqual([]);
  });

  test("Texttreffer: Topics desselben Chats bekommen eigene Plätze, Chat-IDs trennen gleiche Topic-Nummern", () => {
    const dominant = [4, 3, 2, 1].map(day => hit(`a${day}`, { metadata: { topicId: 7 }, created_at: `2026-11-22T12:0${day}:00Z` }));
    const alternatives = [
      hit("topic-8", { metadata: { topicId: 8 } }),
      hit("anderer-chat", { chat_id: "-2", metadata: { topicId: 7 } }),
    ];
    expect(ids(selectHistoryMessageHits([...dominant, ...alternatives], "Drachen", 5))).toEqual([
      "a4", "a3", "a2", "topic-8", "anderer-chat",
    ]);
  });

  test("Kalendertag ist UTC, auch wenn der Zeitstempel einen anderen Tag oder Versatz nennt", () => {
    const rows = [
      hit("a1", { similarity: 0.94, created_at: "2026-06-02T00:30:00+02:00" }),
      hit("a2", { similarity: 0.93, created_at: "2026-06-01T22:40:00Z" }),
      hit("a3", { similarity: 0.92, created_at: "2026-06-01T18:50:00-04:00" }),
      hit("a4", { similarity: 0.91, created_at: "2026-06-01T23:00:00Z" }),
      hit("b1", { similarity: 0.8, created_at: "2026-06-01T22:30:00-02:00" }),
      hit("b2", { similarity: 0.79, created_at: "2026-06-02T01:00:00Z" }),
    ];
    expect(ids(selectHistoryMessageHits(rows, "Drachen", 5))).toEqual(["a1", "a2", "a3", "b1", "b2"]);
  });

  test("Deduplizierung nach 120 Zeichen behält den ähnlichsten Treffer vor Zählung und Abschneiden", () => {
    const prefix = "Drachen ".repeat(15);
    expect(prefix).toHaveLength(120);
    const duplicates = [0.98, 0.97, 0.96].map((similarity, i) => hit(`kopie-${i}`, { content: `${prefix}neu ${i}`, similarity }));
    const best = hit("original", { content: `${prefix}alt`, similarity: 0.99, created_at: "2026-11-22T08:00:00Z" });
    const rows = [...duplicates, best,
      hit("a2", { similarity: 0.9 }), hit("a3", { similarity: 0.8 }),
      hit("b1", { chat_id: "-2", similarity: 0.7 }), hit("b2", { chat_id: "-2", similarity: 0.6 }),
    ];
    expect(ids(selectHistoryMessageHits(rows, "Drachen", 5))).toEqual(["original", "a2", "a3", "b1", "b2"]);
  });

  test("gemischte Chats: Stichwörter nach allen Bedeutungstreffern, global meiste Wörter und dann neueste", async () => {
    const handler = createHistorySearchHandler(deps({
      chatIds: () => ["1", "-2"],
      searchMessages: async chatId => chatId === "1" ? [
        hit("ein-wort", { content: "Drachen auf der Wiese", created_at: "2026-11-23T12:00:00Z" }),
        hit("zwei-alt", { content: "Drachen Ersatzsegel grün", created_at: "2026-10-31T12:00:00Z" }),
      ] : [
        hit("bedeutung", { chat_id: "-2", content: "Anleitung zum Fliegen", similarity: 0.36, created_at: "2026-01-01T12:00:00Z" }),
        hit("zwei-neu", { chat_id: "-2", content: "Drachen Ersatzsegel blau", created_at: "2026-11-20T12:00:00Z" }),
      ],
    }));
    const out = JSON.parse(await handler({ query: "Drachen Ersatzsegel" }));
    expect(out.messages.map((row: { text: string }) => row.text)).toEqual([
      "Anleitung zum Fliegen", "Drachen Ersatzsegel blau", "Drachen Ersatzsegel grün", "Drachen auf der Wiese",
    ]);
  });

  test.each([undefined, NaN, Infinity, -Infinity, "0.99", null, true, {}])("nur endliche Zahlen zählen als Ähnlichkeit, ungültiger Wert: %p", similarity => {
    const invalid = { ...hit("stichwort", { content: "Drachen Ersatzsegel" }), similarity } as unknown as HistoryMessageHit;
    const semantic = hit("bedeutung", { similarity: 0, created_at: "2026-01-01T12:00:00Z" });
    expect(ids(selectHistoryMessageHits([invalid, semantic], "Drachen Ersatzsegel", 5))).toEqual(["bedeutung", "stichwort"]);
  });

  test("Nachrücken bewahrt den Platz der Stichwörter hinter Bedeutungstreffern", () => {
    const semantic = [0.9, 0.8, 0.7, 0.6].map((similarity, i) => hit(`a${i}`, { similarity }));
    const text = hit("stichwort", { chat_id: "-2" });
    expect(ids(selectHistoryMessageHits([...semantic, text], "Drachen", 5))).toEqual(["a0", "a1", "a2", "a3", "stichwort"]);
  });

  test.each([
    { limit: undefined, requested: 15, output: 5 },
    { limit: 2, requested: 6, output: 2 },
    { limit: 99, requested: 45, output: 15 },
    { limit: -1, requested: 3, output: 1 },
  ])("Kandidatenreserve nur für Nachrichten, Ausgabegrenzen bleiben: %p", async ({ limit, requested, output }) => {
    const messageLimits: number[] = [];
    const factLimits: number[] = [];
    const imageLimits: number[] = [];
    const handler = createHistorySearchHandler(deps({
      searchMessages: async (_chat, _query, count) => {
        messageLimits.push(count);
        return Array.from({ length: count }, (_, i) => hit(`m${i}`, { similarity: 1 - i / 100 }));
      },
      searchFacts: async (_query, count) => { factLimits.push(count); return []; },
      searchImages: async (_query, count) => { imageLimits.push(count); return []; },
    }));
    const out = JSON.parse(await handler({ query: "Drachen", limit }));
    expect(messageLimits).toEqual([requested]);
    expect(factLimits).toEqual([output]);
    expect(imageLimits).toEqual([output]);
    expect(out.messages).toHaveLength(output);
  });
});
