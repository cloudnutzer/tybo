import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deleteAgent, listTopicUsage, setAgentCatalogPaths } from "../src/agents/catalog";
import { normalizeTopicEntry, topicConfigsForChat, topicPurpose } from "../src/lib/topic-config";
import { getMappedAgent, removeTopicMapping, setTopicMapping, setTopicMappingIfUnmapped } from "../src/lib/topic-setup";

let dir: string;
let file: string;
const CHAT = "-1001234567890";
const entry = { agent: "research", purpose: "Gartenplaner: Bau und Tests" };
const read = () => JSON.parse(readFileSync(file, "utf8"));

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "tybo-topic-config-"));
  file = join(dir, "topics.json");
  setAgentCatalogPaths({ file: join(dir, "agents.json"), topicsFile: file, backupDir: join(dir, "backups") });
});
afterEach(() => {
  setAgentCatalogPaths();
  rmSync(dir, { recursive: true, force: true });
});

test("beide Formate, ungültige Einträge und kurze einzeilige Zwecke", () => {
  expect(normalizeTopicEntry("research")).toEqual({ agent: "research" });
  expect(normalizeTopicEntry(entry)).toEqual(entry);
  for (const value of [null, [], "", 2, {}, { agent: 3 }, { purpose: "Thema" }]) {
    expect(normalizeTopicEntry(value)).toBeUndefined();
  }
  expect(topicPurpose(" \n Bau\r\n und\tTests\u0000\u2028 fertig ")).toBe("Bau und Tests fertig");
  expect(Array.from(topicPurpose("🌱".repeat(220))!)).toHaveLength(200);
  expect(normalizeTopicEntry({ agent: "research", purpose: " \n " })).toEqual({ agent: "research" });
  expect(topicConfigsForChat({ "*": { "7": entry, "8": entry }, [CHAT]: { "7": "cto" } }, CHAT))
    .toEqual({ "7": { agent: "cto" }, "8": entry });
});

test("Zuordnungsfrage erkennt Objekte und überschreibt sie auch bei verspäteter Antwort nicht", async () => {
  for (const chat of [CHAT, "*"]) {
    writeFileSync(file, JSON.stringify({ [chat]: { "7": entry } }));
    expect(await getMappedAgent(CHAT, 7, file)).toBe("research");
    expect(await setTopicMappingIfUnmapped(CHAT, 7, "finance", file)).toEqual({ status: "mapped", agent: "research" });
    expect(read()).toEqual({ [chat]: { "7": entry } });
  }
});

test("Agentenwechsel erhält Zweck, auch beim Übernehmen einer Stern-Zuordnung", async () => {
  for (const chat of [CHAT, "*"]) {
    writeFileSync(file, JSON.stringify({ [chat]: { "7": entry } }));
    await setTopicMapping(CHAT, 7, "cto", file);
    expect(read()[CHAT]["7"]).toEqual({ ...entry, agent: "cto" });
    if (chat === "*") expect(read()["*"]["7"]).toEqual(entry);
  }
});

test("Katalog zählt Objekte und Agent löschen stellt sie samt Alias auf General um, Zweck bleibt", async () => {
  writeFileSync(file, JSON.stringify({ [CHAT]: { "7": { ...entry, agent: "cfo" }, "8": "finance" }, "*": { "9": { ...entry, agent: "finance" } } }));
  expect(await listTopicUsage()).toEqual([
    { chatId: CHAT, topicId: 7, agent: "finance" },
    { chatId: CHAT, topicId: 8, agent: "finance" },
    { chatId: "*", topicId: 9, agent: "finance" },
  ]);
  expect((await deleteAgent("finance")).topics).toHaveLength(3);
  expect(read()).toEqual({ [CHAT]: { "7": { ...entry, agent: "general" }, "8": "general" }, "*": { "9": { ...entry, agent: "general" } } });
});

test("Topic löschen entfernt Agent und Zweck zusammen", async () => {
  writeFileSync(file, JSON.stringify({ [CHAT]: { "7": entry, "8": "research" } }));
  await removeTopicMapping(CHAT, 7, file);
  expect(read()).toEqual({ [CHAT]: { "8": "research" } });
});
