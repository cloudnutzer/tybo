import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { prepareAgyMcp } from "../src/lib/engines/agy-mcp";
import { agyMcpScene } from "./agy-mcp-fixture";

let scene: ReturnType<typeof agyMcpScene>;
beforeEach(() => { scene = agyMcpScene(); });
afterEach(() => scene.restore());

for (const config of [
  { type: "http", url: "https://example.invalid/mcp", headers: { Authorization: "Bearer synthetischer-kopfwert" } },
  { type: "http", url: "https://example.invalid/mcp", headers: { "X-Key": "${TOOL_SECRET}" } },
  { type: "http", url: "https://example.invalid/mcp" },
  { url: "https://example.invalid/mcp" }, { serverUrl: "https://example.invalid/mcp" }, { httpUrl: "https://example.invalid/mcp" },
  { type: "sse", url: "https://example.invalid/sse" },
  { command: process.execPath, serverUrl: "https://example.invalid/mcp", oauth: { clientSecret: "synthetischer-oauth-wert" } },
]) test("jeder entfernte Eintrag bleibt ohne Übergabe, Netzwerk, OAuth oder Datei", () => {
  scene.sources({ fern: config });
  const before = readdirSync(scene.dir).sort();
  const plan = scene.plan();
  expect(plan.passed).toEqual([]); expect(plan.servers).toEqual({}); expect(plan.env).toEqual({});
  expect(plan.skipped).toEqual([{ name: "fern", source: "tybo", reason: "http_unproven" }]);
  expect(JSON.stringify(plan)).not.toContain("synthetischer");
  const prepared = prepareAgyMcp(plan);
  expect(prepared.args).toEqual([]); expect(prepared.directory).toBeUndefined(); prepared.cleanup();
  expect(readdirSync(scene.dir).sort()).toEqual(before);
  expect(existsSync(join(scene.cwd, ".agents", "mcp_config.json"))).toBe(false);
});

test("HTTP ist auch mit Kontomodus und fremder Codex-public-Freigabe gesperrt", () => {
  scene.env.AGY_AUTH = "account";
  scene.file(join(scene.home, ".claude.json"), { mcpServers: { fern: { type: "http", url: "https://example.invalid/mcp" } } });
  // Alte bzw. handgebaute Einstellungen öffnen keinen zweiten HTTP-Weg.
  scene.settings({ enabled: true, public: ["fern"] } as Parameters<typeof scene.settings>[0]);
  expect(scene.plan().skipped).toEqual([{ name: "fern", source: "claude-user", reason: "http_unproven" }]);
});
