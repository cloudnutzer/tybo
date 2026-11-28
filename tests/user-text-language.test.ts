/**
 * Issue #595: Feste Nutzertexte bleiben deutsch. Nur Quelldateien lesen,
 * keine Kanalmodule und insbesondere nie src/bot.ts importieren.
 * Englische Agenten-Prompts (etwa memory/context.ts) und die Erkennung
 * fremder Fehlermeldungen liegen bewusst außerhalb dieser Bereiche.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { englishUserTextFindings as findings } from "./source-guards-fixture";

const ROOT = resolve(import.meta.dir, "..");
const DIRECTORIES = ["src/channels/telegram", "src/lib/commands"];
const FILES = [
  "src/lib/chat-turn.ts",
  "src/lib/memory/format.ts",
  "src/lib/process-background.ts",
  "src/lib/sources/example.ts",
  "src/web/chat.ts",
];

describe("Deutsche Nutzertexte", () => {
  test.each([
    "PLEASE try later.",
    "sOrRy, that failed.",
    "Something went wrong.",
    "Could not download photo.",
    "Try again.",
    "Voice is not configured.",
    "I'm having trouble processing right now.",
    "No active goals.",
    "No stored facts.",
    "Error resuming task.",
    "**Active Goals:**",
    "Nothing new today",
  ])("erkennt den bisherigen Signaltext ohne Beachtung der Großschreibung: %s", text => {
    expect(findings("beispiel.ts", `// Beispiel\nconst text = ${JSON.stringify(text)};`))
      .toEqual([`beispiel.ts:2: const text = ${JSON.stringify(text)};`]);
  });

  test("Kanäle und gemeinsame Nutzertexte enthalten keine englischen Signaltexte", () => {
    const paths = [...FILES];
    for (const directory of DIRECTORIES) {
      const files = readdirSync(join(ROOT, directory), { recursive: true }).filter(path => path.endsWith(".ts"));
      expect(files.length).toBeGreaterThan(0);
      paths.push(...files.map(path => join(directory, path)));
    }
    expect(paths).toEqual(expect.arrayContaining([
      "src/channels/telegram/reply-turn.ts",
      "src/lib/commands/builtin.ts",
      "src/lib/commands/memory.ts",
    ]));
    const matches = paths.sort().flatMap(path => findings(path, readFileSync(join(ROOT, path), "utf8")));
    expect(matches).toEqual([]);
  });
});
