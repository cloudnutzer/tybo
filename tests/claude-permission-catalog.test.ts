import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { CLAUDE_CONNECTOR_TOOLS, CLAUDE_PERMISSION_CATALOG_DATE } from "../src/web/claude-permission-catalog";
import { claudePermissionText, safePermissionName } from "../src/web/claude-permission-types";

test("Katalogformat: eindeutige Server und Werkzeugnamen, ausdrückliches Schreibkennzeichen", () => {
  expect(new Set(CLAUDE_CONNECTOR_TOOLS.map(connector => connector.server)).size).toBe(CLAUDE_CONNECTOR_TOOLS.length);
  for (const connector of CLAUDE_CONNECTOR_TOOLS) {
    expect(Object.keys(connector).sort()).toEqual(["server", "tools"]);
    expect(connector.server).toMatch(/^mcp__[A-Za-z0-9_]{1,64}$/);
    expect(connector.tools.length).toBeGreaterThan(0);
    expect(new Set(connector.tools.map(tool => tool.name)).size).toBe(connector.tools.length);
    for (const tool of connector.tools) {
      expect(Object.keys(tool).sort()).toEqual(["name", "writing"]);
      expect(tool.name).toMatch(/^[a-z][a-z0-9_]{0,47}$/);
      expect(typeof tool.writing).toBe("boolean");
      expect(safePermissionName(`${connector.server}__${tool.name}`)).toBe(true);
    }
    const text = claudePermissionText({ kind: "broad_mcp", server: connector.server, tools: connector.tools.filter(tool => tool.writing).map(tool => tool.name) });
    expect(text.length).toBeLessThan(300);
    expect(text).toContain(CLAUDE_PERMISSION_CATALOG_DATE);
  }
});

test("nur belegte Werkzeuge: drei lesende aus den Tests und elf schreibende aus Issue #946", () => {
  const all = CLAUDE_CONNECTOR_TOOLS.flatMap(connector => connector.tools.map(tool => ({ ...tool, fullName: `${connector.server}__${tool.name}` })));
  expect(all.filter(tool => !tool.writing).map(tool => tool.fullName).sort()).toEqual([
    "mcp__claude_ai_Gmail__search_threads", "mcp__claude_ai_Google_Calendar__list_events", "mcp__claude_ai_Google_Drive__read_file",
  ]);
  expect(all.filter(tool => tool.writing).map(tool => tool.fullName).sort()).toEqual([
    "mcp__claude_ai_Gmail__create_draft", "mcp__claude_ai_Gmail__reply", "mcp__claude_ai_Gmail__trash_message", "mcp__claude_ai_Gmail__trash_thread",
    "mcp__claude_ai_Google_Calendar__create_event", "mcp__claude_ai_Google_Calendar__respond_to_event", "mcp__claude_ai_Google_Calendar__update_event",
    "mcp__claude_ai_Google_Docs__update_doc",
    "mcp__claude_ai_Google_Drive__create_file", "mcp__claude_ai_Google_Drive__share_file", "mcp__claude_ai_Google_Drive__update_file",
  ]);
});

test("Listenstand ist datiert, mit Herkunft und Grenze im Kommentar", async () => {
  expect(CLAUDE_PERMISSION_CATALOG_DATE).toBe("2026-11-29");
  const source = await readFile(new URL("../src/web/claude-permission-catalog.ts", import.meta.url), "utf8");
  for (const text of ["Stand 29.11.2026", "Issue #946", "turn-tools-classify.test.ts", "Kein vollständiger Live-Bestand"]) expect(source).toContain(text);
});
