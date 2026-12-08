/** Echte Supabase-Abfragen und lokale Sicherung bei Seitengrenzen und Ausfall. */
import { expect, test } from "bun:test";
import { createClient } from "@supabase/supabase-js";
import { historyPage } from "../src/lib/store/supabase/message-reads";
import { createTelegramSource } from "../src/web/bot-telegram";
import { compareHistory, historyCursor, withInboxHistory } from "../src/web/inbox-history";
import type { HistoryRow } from "../src/lib/store/types";
import type { TelegramSource } from "../src/web/telegram";

test("Echte Supabase-Pagination: über 500 zeitgleiche Zeilen, API-ID statt Datenbank-ID, keine Lücken", async () => {
  const rows: HistoryRow[] = Array.from({ length: 513 }, (_, n) => ({
    id: `row-${n}`,
    created_at: "2026-11-20T12:00:00.123456+00:00",
    role: "user",
    content: `Text ${n}`,
    metadata: n === 0 ? { msgId: "ungültig" } : { msgId: String(514 - n) },
  }));
  const requests: URL[] = [];
  const client = createClient("http://supabase.invalid", "lokale-testattrappe", {
    auth: { persistSession: false },
    global: {
      fetch: (async (input: URL | RequestInfo) => {
        const url = new URL(String(input));
        requests.push(url);
        const p = url.searchParams;
        let selected = rows.filter((row) =>
          p.getAll("created_at").every((filter) => {
            const at = filter.slice(3).replace("Z", "+00:00");
            return filter.startsWith("lt.") ? row.created_at < at : row.created_at === at;
          }),
        );
        selected = selected.sort(
          p.get("order")?.startsWith("id")
            ? (a, b) => a.id.localeCompare(b.id)
            : (a, b) => b.created_at.localeCompare(a.created_at),
        );
        const offset = Number(p.get("offset") ?? 0),
          limit = Number(p.get("limit") ?? selected.length);
        return Response.json(selected.slice(offset, offset + limit));
      }) as typeof fetch,
    },
  });
  const source = createTelegramSource({
    userId: "4711",
    groupId: () => null,
    topicNames: async () => ({}),
    topicMapping: () => ({}),
    topicState: async () => new Map(),
    activity: async () => [],
    stableHistory: true,
    history: (chatId, topicId, options) => historyPage(client, chatId, topicId, options),
    log: () => {},
  });
  const seen: { id: string; createdAt: string }[] = [];
  let before: string | undefined;
  for (let n = 0; n < 20; n++) {
    const page = (await source.history("dm", before))!;
    seen.push(...page.messages);
    if (!page.hasMore) break;
    before = historyCursor(page.messages[0]);
  }
  expect(seen).toHaveLength(513);
  expect(new Set(seen.map((m) => m.id)).size).toBe(513);
  expect(seen.map((m) => m.id)).toContain("db-row-0");
  expect(requests.some((url) => url.searchParams.get("offset") === "500")).toBe(true);
  const sorted = [...seen].sort(compareHistory);
  expect((await source.history("dm"))!.messages.map((m) => m.id)).toEqual(sorted.slice(-50).map((m) => m.id));
});

test("Entfernter Verlauf ausgefallen: angenommene lokale Nachricht bleibt lesbar", async () => {
  const message = {
    id: `web-${crypto.randomUUID()}`,
    role: "user" as const,
    text: "Lokal gesichert",
    createdAt: new Date().toISOString(),
  };
  const remote: TelegramSource = {
    listConversations: async () => ({ dm: null, topics: [] }),
    getConversation: async () => ({ id: "dm", title: "Direktchat", agent: "general", lastActivity: null }),
    history: async () => {
      throw Error("Datenbank offline");
    },
  };
  const source = withInboxHistory(remote, { messages: () => [message] });
  expect((await source.history("dm"))!.messages).toEqual([message]);
  await expect(withInboxHistory(remote, { messages: () => [] }).history("dm")).rejects.toThrow("offline");
});
