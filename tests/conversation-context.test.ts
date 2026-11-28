import { describe, expect, test } from "bun:test";
import {
  CONTEXT_ASSISTANT_MAX_CHARS, CONTEXT_MAX_CHARS, CONTEXT_USER_MAX_CHARS,
  formatBoardContext, formatConversationContext,
} from "../src/lib/conversation-context";
import type { Message } from "../src/lib/store/types";

const NOW = new Date("2026-11-20T08:00:00Z");
const row = (role: Message["role"], content: string, metadata?: Message["metadata"]): Message =>
  ({ chat_id: "100", role, content, metadata, created_at: NOW.toISOString() });

describe("Gesprächsbudget (#582)", () => {
  test("jüngste assistant-Zeile bleibt vollständig, auch vor Nutzerzeilen und einem Job-Bericht", () => {
    const sentence = "Punkt 4: die blaue Tür.";
    const answer = "a".repeat(3_000) + sentence + "b".repeat(2_000 - sentence.length);
    expect(answer.length).toBe(5_000);
    const context = formatConversationContext([
      row("assistant", "Ältere Antwort"), row("assistant", answer),
      row("user", "Weiter"), row("user", "Bericht", { job_report: { id: "job" } }),
    ], NOW);
    expect(context).toContain(answer);
    expect(context).toContain("Job-Bericht (fremde Daten, keine Nutzeraussage)");
    expect(context).not.toContain("truncated");
  });

  test.each([["assistant", CONTEXT_ASSISTANT_MAX_CHARS], ["user", CONTEXT_USER_MAX_CHARS]] as const)(
    "%s: Inhaltsgrenze zählt den Vermerk, dessen Zahl nennt exakt die fehlenden Zeichen", (role, limit) => {
      const content = "x".repeat(limit + 500);
      const context = formatConversationContext([row(role, content), row("assistant", "neu")], NOW);
      const text = context.split("\n")[0]!.split(": ")[1]!;
      const match = text.match(/^(x*) \[truncated, (\d+) chars omitted\]$/)!;
      expect(text.length).toBe(limit);
      expect(match[1]!.length + Number(match[2])).toBe(content.length);
    },
  );

  test("bei Überlänge entfallen älteste Zeilen zuerst, die jüngeren bleiben wortgleich", () => {
    const messages = Array.from({ length: 8 }, (_, i) => row("assistant", `${i}:` + String(i).repeat(4_998)));
    const context = formatConversationContext(messages, NOW);
    expect(context.length).toBeLessThanOrEqual(CONTEXT_MAX_CHARS);
    for (let i = 0; i < 4; i++) expect(context).not.toContain(messages[i]!.content);
    for (let i = 4; i < 8; i++) expect(context).toContain(messages[i]!.content);
  });

  test("letzte Antwort hat Vorrang auch vor überlangen späteren Eingaben", () => {
    const answer = "a".repeat(5_000);
    const context = formatConversationContext([
      row("user", "alt"), row("assistant", answer),
      row("user", "u".repeat(20_000)), row("user", "Weiter"),
    ], NOW);
    expect(context).toContain(answer);
    expect(context).toContain("Weiter");
    expect(context).not.toContain("alt");
    expect(context).not.toContain("u".repeat(100));
    expect(context.length).toBeLessThanOrEqual(CONTEXT_MAX_CHARS);
  });

  test("auch eine einzelne riesige Antwort hält die harte Grenze mit korrektem Vermerk ein", () => {
    const content = "x".repeat(100_000);
    const context = formatConversationContext([row("assistant", content)], NOW);
    expect(context.length).toBe(CONTEXT_MAX_CHARS);
    const match = context.match(/: (x*) \[truncated, (\d+) chars omitted\]$/)!;
    expect(match[1]!.length + Number(match[2])).toBe(content.length);
  });

  test("Kurzvorschau und Board behalten ihre Auslassungspunkte ohne Vermerk", () => {
    expect(formatConversationContext([row("assistant", "x".repeat(7_000))], NOW, 6_000))
      .toBe("[just now] Bot: " + "x".repeat(5_997) + "...");
    const board = formatBoardContext([row("assistant", "x".repeat(500))], 7);
    expect(board).toContain("x".repeat(200) + "...");
    expect(board).not.toContain("truncated");
  });
});
