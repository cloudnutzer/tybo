import { expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "fs";
import { boardAgentNames, getAgent, getCatalogAgentConfig } from "../src/agents/catalog";
import { BASE_CONTEXT } from "../src/agents/prompt-parts";
import { isolateAgentCatalog } from "./catalog-fixture";

const catalog = isolateAgentCatalog();

test("Doku-Beispiel lädt einen eigenen Projektplaner mit Board-Teilnahme", () => {
  const doc = readFileSync(new URL("../docs/erweiterungen.md", import.meta.url), "utf8");
  const section = doc.split("## Eigenen Agenten anlegen\n")[1]?.split("\n## ")[0];
  expect(section).toBeDefined();
  const examples = [...section!.matchAll(/```json\n([\s\S]*?)\n```/g)];
  expect(examples).toHaveLength(1);
  writeFileSync(catalog.file(), examples[0][1]);

  // Der Lader wirft bei ungültigem JSON nicht: den geladenen Agenten positiv prüfen.
  expect(getAgent("projekt-planer")).toMatchObject({
    name: "projekt-planer",
    origin: "custom",
    promptSource: "custom",
    description: "Plant Projekte in überschaubaren Schritten",
    systemPrompt: "Du planst Projekte. Kläre das Ziel, teile die Arbeit in überschaubare Schritte und nenne Abhängigkeiten und den nächsten Schritt.",
    board: true,
  });
  expect(boardAgentNames()).toContain("projekt-planer");
  const prompt = getCatalogAgentConfig("projekt-planer")!.systemPrompt;
  expect(prompt.startsWith(BASE_CONTEXT)).toBe(true);
  expect(prompt).toContain(getAgent("projekt-planer")!.systemPrompt);
});
