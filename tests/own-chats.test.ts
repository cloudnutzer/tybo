import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { knownChatIds, ownChatIds, searchChatIds } from "../src/lib/own-chats";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "own-chats-"));
  dirs.push(root);
  mkdirSync(join(root, "config"));
  mkdirSync(join(root, "data", "web"), { recursive: true });
  return { root, ownerId: "12345", directChatId: "12345" };
}

describe("Positivliste eigener Chats", () => {
  test("Direktchat und Gruppen gemeinsam, Web-Gespräche nur im Prompt", () => {
    const sources = fixture();
    writeFileSync(join(sources.root, "config", "topics.json"), JSON.stringify({ "-10042": {}, "*": {}, "wa:12345": {}, "voice:trainer": {}, "67890": {} }));
    const ids = Array.from({ length: 200 }, () => crypto.randomUUID());
    writeFileSync(join(sources.root, "data", "web", "conversations.json"), JSON.stringify([...ids.map(id => ({ id })), { id: ids[0] }, { id: "voice:trainer" }, null]));
    expect(knownChatIds(sources)).toEqual(["12345", "-10042"]);
    const own = ownChatIds(sources);
    expect(own).toEqual(["12345", "-10042", ...ids.map(id => `web:${id}`)]);
    expect(searchChatIds("12345", own)).toEqual(own);
    expect(searchChatIds(`web:${ids[0]}`, own)).toEqual(own);
    for (const foreign of ["wa:12345", "wa:67890", "-10099", "voice:trainer", `web:${crypto.randomUUID()}`]) {
      expect(own).not.toContain(foreign);
      expect(searchChatIds(foreign, own)).toEqual([foreign]);
    }
  });

  test("ohne Telegram bleibt der Web-Direktchat erreichbar", () => {
    const sources = { ...fixture(), ownerId: "", directChatId: "web" };
    expect(ownChatIds(sources)).toEqual(["web"]);
    expect(ownChatIds({ ...sources, ownerId: "12345" })).toEqual(["12345", "web"]);
  });

  test("fehlende, kaputte und geänderte Dateien werden vorsichtig gelesen", () => {
    const sources = fixture();
    expect(ownChatIds(sources)).toEqual(["12345"]);
    writeFileSync(join(sources.root, "config", "topics.json"), "{");
    writeFileSync(join(sources.root, "data", "web", "conversations.json"), "{}");
    expect(ownChatIds(sources)).toEqual(["12345"]);
    writeFileSync(join(sources.root, "config", "topics.json"), '{"-10042":{}}');
    expect(ownChatIds(sources)).toEqual(["12345", "-10042"]);
  });
});
