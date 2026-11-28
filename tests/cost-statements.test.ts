/** Issue #613: keine erfundenen Abo-Beträge; Quellen direkt bei den Kostentexten. */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "..");
const HELP_URL = "https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan";
const CHECKED = "21.11.2026";
// Derselbe Ausdruck wie im Akzeptanzkriterium; als Argument statt Shell-Text.
const OUTDATED = "Pro 20 \\$|Richtwerte|Agent-SDK-(Guthaben|Credit)|Guthaben je Monat|monatliche[s]? (Agent-SDK-)?Guthaben";
const read = (path: string): string => readFileSync(join(ROOT, path), "utf8");

test("Repo-Texte enthalten keine überholten Abo-Guthaben oder Planbeträge", () => {
  const result = Bun.spawnSync(["git", "grep", "-nE", OUTDATED, "--", ".env.example", "src", "docs", "README.md"], {
    cwd: ROOT, stdout: "pipe", stderr: "pipe",
  });
  // git grep: 1 heißt keine Treffer; auch ein Ausführungsfehler muss scheitern.
  expect({ exit: result.exitCode, hits: result.stdout.toString(), error: result.stderr.toString() })
    .toEqual({ exit: 1, hits: "", error: "" });
});

describe("Quelle und Prüfdatum unmittelbar am Kostenhinweis", () => {
  const costBlocks = [
    ["README", read("README.md").split("**Costs.**")[1]?.split("\n## ")[0]],
    ["FAQ", read("docs/faq.md").split("## Was kostet das, und wie rechnet Claude Code ab?\n")[1]?.split("\n---")[0]],
  ] as const;
  for (const [name, block] of costBlocks) {
    test(`${name}: Kostenabschnitt nennt Quelle, Datum, API-Preise und optionale Kosten`, () => {
      expect(block).toBeDefined();
      expect(block).toContain(HELP_URL);
      expect(block).toContain(CHECKED);
      expect(block).toContain("https://claude.com/pricing");
      expect(block).toContain("https://platform.claude.com/docs/en/about-claude/pricing");
      expect(block).toContain("https://support.claude.com/en/articles/17154008-monthly-api-credits-for-max-ultra-and-team-plans");
      for (const provider of ["Supabase", "OpenRouter", "ElevenLabs"]) expect(block).toContain(provider);
      expect(block).toMatch(/semantische Suche|semantic search/);
    });
  }

  test("Voraussetzungen erklären bezahltes Abo, kostenloses Konto und Alternativen", () => {
    const requirements = read("README.md").split("## Requirements\n")[1]?.split("\n## ")[0];
    const faq = read("docs/faq.md").split("## Was brauche ich, um tybo zu betreiben?\n")[1]?.split("\n---")[0];
    expect(requirements).toContain("paid Claude subscription or an API key");
    expect(requirements).toContain("A free Claude account is insufficient");
    expect(faq?.replace(/\s+/g, " ")).toContain("das kostenlose Claude-Konto reicht dafür nicht");
    expect(faq).toContain("bezahltes Claude-Abo");
    expect(faq).toContain("API-Schlüssel");
    for (const block of [requirements, faq]) {
      expect(block).toContain("Codex");
      expect(block).toContain("https://claude.com/pricing");
      expect(block).toContain(CHECKED);
    }
  });

  test(".env.example: Kostenblock vor CREDIT_GUARD statt beliebiger Fundstelle", () => {
    const block = read(".env.example").split("# --- Fortgeschritten: Abo-Zähler für Claude Code (/credit) ---\n")[1]?.split("# CREDIT_GUARD=")[0];
    expect(block).toBeDefined();
    expect(block).toContain(HELP_URL);
    expect(block).toContain(CHECKED);
    expect(block).toContain("rechnerische Kostenmeldungen, keine Abbuchungen");
  });

  test.each(["credit", "plan"])("User Guide: /%s trägt Quelle und Prüfdatum", (command) => {
    const row = read("docs/user-guide.md").split("\n").find(line => line.startsWith(`| \`/${command}\` |`));
    expect(row).toBeDefined();
    expect(row).toContain(HELP_URL);
    expect(row).toContain(CHECKED);
  });
});
