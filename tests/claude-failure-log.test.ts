/** Die neue Diagnosezeile aus #587: keine beliebigen CLI- oder Nutzerinhalte. */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { claudeFailureLogLine, countLogIssues } from "../src/lib/log-lines";
import { maskSecrets, secretValues } from "../src/lib/jobs/mask";
import type { EngineErrorKind } from "../src/lib/engines/types";

describe("ClaudeFailure", () => {
  test("Fehlerart und echter Diagnoseanfang, keine angehängten Geheimnisse oder Nutzertexte", () => {
    const env = { API_KEY: "test-api-key-for-log-mask", WEB_PASSWORD: "test-password-for-log-mask", NOTE: "private-notiz-587" };
    const userText = "Meine vertrauliche Nachricht";
    const text = `Invalid API key · Please run /login ${Object.values(env).join(" ")} ${userText}\n${userText}`;
    const line = claudeFailureLogLine("auth", text, value => maskSecrets(value, secretValues(env)));
    expect(line).toBe(`[ClaudeFailure] errorKind=auth textLength=${text.length} message="Invalid API key · Please run /login"`);
    for (const value of [...Object.values(env), userText]) expect(line).not.toContain(value);
    expect(line).not.toContain("\n");
  });

  test("auch ein kurzer geheim benannter Wert innerhalb der Diagnose wird maskiert, vor der Kürzung", () => {
    const env = { NOTE_SECRET: "weekly", API_KEY: "hit" };
    const line = claudeFailureLogLine("usage_limit", "You've hit your weekly limit", text => maskSecrets(text, secretValues(env)));
    expect(line).toContain("You've [verborgen] your [verborgen] limit");
    for (const value of Object.values(env)) expect(line).not.toContain(value);
    const long = claudeFailureLogLine("auth", "authentication_error", text => maskSecrets(text, ["a", "e", "i", "t", "o", "n", "r", "h", "u", "c", "_"]));
    expect(JSON.parse(long.split(" message=")[1])).toHaveLength(120);
  });

  test.each([undefined, () => { throw new Error("Geheimnisquelle unlesbar"); }])("ohne sichere Quelle kein Text", mask => {
    expect(claudeFailureLogLine("auth", "Invalid API key", mask)).toBe("[ClaudeFailure] errorKind=auth textLength=15");
  });

  test.each([undefined, "other", "auth", "usage_limit", "quota"] as (EngineErrorKind | undefined)[])("Modelltext bei Fehlerart %s bleibt vollständig draußen", kind => {
    const text = "PRIVATER_NUTZERTEXT: Im Beispiel steht authentication_error und You've hit your weekly limit.";
    expect(claudeFailureLogLine(kind, text, value => value)).toBe(`[ClaudeFailure] errorKind=${kind ?? "unknown"} textLength=${text.length}`);
  });

  test("bekanntes Überlastmuster ohne Fehlerart wird nicht zum Abo-Limit", () => {
    const line = claudeFailureLogLine(undefined, "overloaded_error", text => text);
    expect(line).toBe('[ClaudeFailure] errorKind=unknown textLength=16 message="overloaded_error"');
    expect(Object.fromEntries(countLogIssues(line))).toEqual({ "Claude Code (unknown)": 1 });
  });

  test("Nachtcheck zählt jede neue Zeile einmal nach ihrer Fehlerart", () => {
    const lines = (["auth", "usage_limit", "quota", "not_installed", undefined] as const)
      .map(kind => claudeFailureLogLine(kind, "", text => text));
    expect(Object.fromEntries(countLogIssues(lines.join("\n")))).toEqual({
      "Claude Code (auth)": 1, "Claude Code (usage_limit)": 1, "Claude Code (quota)": 1,
      "Claude Code (not_installed)": 1, "Claude Code (unknown)": 1,
    });
  });
});

describe("Einstiege in die Störungshilfe", () => {
  const root = join(import.meta.dir, "..");
  const doc = readFileSync(join(root, "docs/troubleshooting.md"), "utf8");
  const section = (heading: string) => doc.split(`### ${heading}\n`)[1].split("\n### ")[0];

  test("Einstieg und bisherige Absätze verweisen auf die Ursache statt auf Wartezeit", () => {
    expect(section("Bot antwortet nicht")).toContain("[Claude Code antwortet nicht](#claude-code-antwortet-nicht)");
    const timeout = section("Lange Läufe und Zeitlimit").split("**Wenn gar keine Antwort kommt")[1];
    expect(timeout).toContain("[Claude Code antwortet nicht](#claude-code-antwortet-nicht)");
    expect(timeout).toContain("[ClaudeFailure]");
    expect(timeout).not.toMatch(/429|rate_limit_error|overloaded_error/);
    for (const heading of ["Lange Läufe und Zeitlimit", "Claude Code ist nicht installiert oder nicht im Suchpfad", "Claude Code antwortet auf dem Server nicht"]) {
      expect(doc.split(`### ${heading}\n`)).toHaveLength(2);
    }
  });

  test("FAQ, Einrichtung, Nutzeranleitung und CLAUDE.md führen direkt zur Hilfe", () => {
    for (const path of ["docs/faq.md", "docs/einrichtung.md", "docs/user-guide.md", "CLAUDE.md"]) {
      expect(readFileSync(join(root, path), "utf8")).toContain("troubleshooting.md#claude-code-antwortet-nicht");
    }
    const help = section("Claude Code antwortet nicht");
    for (const part of ["`claude`", "`/login`", "`CLAUDE_AUTH=apiKey`", "`tybo setup modelle`", "„Status“", "PM2", "logs/telegram-relay.error.log", "logs/telegram-relay.log"]) expect(help).toContain(part);
    expect(help).not.toContain("—");
  });
});
