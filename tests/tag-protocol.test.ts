/** Wirkung der gemeinsamen Schutzregel, ohne Modell oder echten Speicher (#581). */
import { describe, expect, test } from "bun:test";
import { extractConsults } from "../src/lib/agent-consult";
import { extractIntentTags, gateTurnIntents } from "../src/lib/intent-gate";
import { parseMemoryIntents } from "../src/lib/memory/intents";
import { stripControlTags } from "../src/web/markdown";
import { CONSULT_EXAMPLE, MEMORY_EXAMPLES, PROTECTED_TAG_CONTEXTS, REVIEW_TAG_EXAMPLE } from "./fixtures/protected-tags";

describe("Geschützte Tags wirken nicht", () => {
  for (const { name, wrap } of PROTECTED_TAG_CONTEXTS) {
    test(name, async () => {
      const reply = wrap([...MEMORY_EXAMPLES, CONSULT_EXAMPLE].join(" "));
      expect(extractIntentTags(reply)).toBe("");
      expect(parseMemoryIntents(extractIntentTags(reply))).toEqual([]);
      expect(extractConsults(reply)).toEqual([]);
      // Beide Wege prüfen: weder direkt schreiben noch einen Vorschlag anlegen.
      for (const uses of [[], [{ name: "WebFetch" }]]) {
        const calls: string[] = [];
        const result = await gateTurnIntents(reply, { uses }, { chatId: "581", origin: "Test" }, {
          processIntents: async () => { calls.push("schreiben"); },
          stageMemoryReview: async () => { calls.push("vorschlagen"); return "unerwartet"; },
        });
        expect(result).toEqual({ outcome: "none" });
        expect(calls).toEqual([]);
      }
    });
  }

  test("Beispiel des Prüfers ergibt keine Einträge und keine Konsultation", async () => {
    expect(parseMemoryIntents(extractIntentTags(REVIEW_TAG_EXAMPLE))).toEqual([]);
    expect(extractConsults(REVIEW_TAG_EXAMPLE)).toEqual([]);
    const calls: string[] = [];
    expect(await gateTurnIntents(REVIEW_TAG_EXAMPLE, { uses: [] }, { chatId: "581", origin: "Test" }, {
      processIntents: async () => { calls.push("schreiben"); },
      stageMemoryReview: async () => { calls.push("vorschlagen"); return "unerwartet"; },
    })).toEqual({ outcome: "none" });
    expect(calls).toEqual([]);
  });
});

describe("Schutz entscheidet am Anfang, Inhalt bleibt im Original", () => {
  const tags = [
    "[REMEMBER: Befehl `bun run check` prüft alles]",
    '[REMEMBER: Alex sagt "Tee"]',
    '[KNOWLEDGE: reference | Beispiel | Code:\n```ts\nconst tea = "Tee";\n```\nEnde]',
  ];

  test("Inline-Code, Anführungszeichen und mehrzeiliger Code im Inhalt bleiben erhalten", async () => {
    const reply = `Notiert.\n${tags.join("\n\n")}`;
    const applied: string[] = [];
    expect(extractIntentTags(reply)).toBe(tags.join("\n"));
    expect(await gateTurnIntents(reply, { uses: [] }, { chatId: "581", origin: "Test" }, {
      processIntents: async text => { applied.push(text); },
    })).toEqual({ outcome: "applied" });
    expect(applied).toEqual([tags.join("\n")]);
    expect(parseMemoryIntents(applied[0])).toEqual([
      { type: "fact", text: "Befehl `bun run check` prüft alles" },
      { type: "fact", text: 'Alex sagt "Tee"' },
      { type: "knowledge", category: "reference", title: "Beispiel", content: 'Code:\n```ts\nconst tea = "Tee";\n```\nEnde' },
    ]);
  });

  test("Konsultation behält Code und Anführungszeichen innerhalb der Frage", () => {
    expect(extractConsults('[INVOKE:critic|Was bedeutet `bun test` und "grün"?]')).toEqual([
      { targetAgent: "critic", question: 'Was bedeutet `bun test` und "grün"?' },
    ]);
  });
});

test("derselbe INVOKE im Fließtext wird erkannt und aus der Anzeige entfernt", () => {
  for (const { wrap } of PROTECTED_TAG_CONTEXTS) {
    expect(extractConsults(wrap(CONSULT_EXAMPLE))).toEqual([]);
    expect(stripControlTags(wrap(CONSULT_EXAMPLE))).toBe(wrap(CONSULT_EXAMPLE));
  }
  expect(extractConsults(`Ich frage nach. ${CONSULT_EXAMPLE}`)).toEqual([
    { targetAgent: "critic", question: "Was spricht dagegen?" },
  ]);
  expect(stripControlTags(`Ich frage nach. ${CONSULT_EXAMPLE}`)).toBe("Ich frage nach.");
});

describe("Tabelle im Inhalt eines Tags (#746)", () => {
  // Ohne äußere Striche bildet schon die Zeile mit der öffnenden Klammer die Kopfzeile der Tabelle
  const table = "Nutzer | Rolle\n---|---\nalex | Imker";
  const tag = `[REMEMBER: ${table}]`;

  test("der Tag wirkt, sein Inhalt bleibt im Original, die Anzeige entfernt ihn", async () => {
    for (const reply of [tag, `Notiert.\n${tag}`, `Notiert.\n\n${tag}\n\nBis später.`, `- ${tag.replaceAll("\n", "\n  ")}`]) {
      expect(parseMemoryIntents(extractIntentTags(reply))).toHaveLength(1);
    }
    expect(parseMemoryIntents(extractIntentTags(`Notiert.\n${tag}`))).toEqual([{ type: "fact", text: table }]);
    const applied: string[] = [];
    expect(await gateTurnIntents(`Notiert.\n${tag}`, { uses: [] }, { chatId: "746", origin: "Test" }, {
      processIntents: async text => { applied.push(text); },
    })).toEqual({ outcome: "applied" });
    expect(applied).toEqual([tag]);
    expect(stripControlTags(`Notiert.\n\n${tag}`)).toBe("Notiert.");
  });

  test("ein Tag in der Tabelle bleibt geschützt: Zelle, Kopfzelle, Text davor, Tag über mehrere Datenzeilen", async () => {
    const examples = [
      // Tag erst in der Datenzeile
      "Tag | Wirkung\n---|---\n[REMEMBER: Fakt] | speichert einen Fakt",
      // Tag als Kopfzelle: Er endet vor der Trennzeile
      "[REMEMBER: Fakt] | Wirkung\n---|---\nBeispiel | speichert einen Fakt",
      // Die Tabelle beginnt vor dem Tag
      `Beispiel ${tag}`,
      `| ${tag.replaceAll("\n", " |\n| ")} |`,
      // Offener Tag in einer Datenzeile, der erst in der nächsten schließt
      "Tag | Wirkung\n---|---\n[REMEMBER: Fakt | offen\n[GOAL: Ziel] | legt ein Ziel an",
    ];
    for (const reply of examples) {
      expect(extractIntentTags(reply)).toBe("");
      expect(stripControlTags(reply)).toBe(reply);
      const calls: string[] = [];
      expect(await gateTurnIntents(reply, { uses: [] }, { chatId: "746", origin: "Test" }, {
        processIntents: async () => { calls.push("schreiben"); },
        stageMemoryReview: async () => { calls.push("vorschlagen"); return "unerwartet"; },
      })).toEqual({ outcome: "none" });
      expect(calls).toEqual([]);
    }
  });

  test("nur der Tag am Tabellenanfang wirkt: Was der Parser danach zur Tabelle zählt, bleibt geschützt", () => {
    // Ohne Leerzeile ist die Folgezeile für den Markdown-Parser eine weitere Tabellenzeile
    expect(extractIntentTags(`${tag}\n[GOAL: Honig ernten]`)).toBe(tag);
    expect(extractIntentTags(`${tag}\n\n[GOAL: Honig ernten]`)).toBe(`${tag}\n[GOAL: Honig ernten]`);
  });
});
