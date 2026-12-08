import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { agyEnv, captureAgyStartContext } from "../src/lib/engines/agy";
import { currentAgyMcpPlan } from "../src/lib/engines/agy-mcp";
import { getSettings, getSettingsPath, setSettingsPath, settingsSchema, writeSettings } from "../src/lib/settings";
import { agyMcpScene } from "./agy-mcp-fixture";

let scene: ReturnType<typeof agyMcpScene>;
beforeEach(() => { scene = agyMcpScene(); });
afterEach(() => scene.restore());
const local = (name: string) => ({ command: process.execPath,
  args: ["--no-env-file", new URL("./fixtures/agy-mcp-server.ts", import.meta.url).pathname, "--once"],
  env: { PROBE_OUTPUT: join(scene.dir, `${name}.json`), PROBE_DUMP: "synthetic" } });

for (const mode of ["apiKey", "account"]) test(`${mode}: nur freigegebene Server starten, deaktivierte Quellen bleiben ohne Kindprozess`, async () => {
  scene.env.AGY_AUTH = mode;
  scene.sources({ erlaubt: local("erlaubt"), einzelnAus: { ...local("einzelnAus"), disabled: true },
    enabledFalse: { ...local("enabledFalse"), enabled: false }, ausgelassen: local("ausgelassen") });
  scene.settings({ skip: ["ausgelassen"] });
  scene.file(join(scene.home, ".claude.json"), { mcpServers: { claudeAus: local("claudeAus") },
    projects: { [scene.cwd]: { disabledMcpServers: ["claudeAus"], enabledMcpjsonServers: ["genehmigt", "widerrufen"], disabledMcpjsonServers: ["widerrufen"] } } });
  scene.file(join(scene.cwd, ".mcp.json"), { mcpServers: {
    unbekannt: local("unbekannt"), genehmigt: local("genehmigt"), widerrufen: local("widerrufen"),
  } });
  scene.file(join(scene.home, ".claude", "settings.json"), { mcpServers: { einstellung: local("einstellung") } });
  const plan = scene.plan();
  expect(plan.passed.map(entry => entry.name)).toEqual(["erlaubt", "genehmigt"]);
  expect(Object.fromEntries(plan.skipped.map(entry => [entry.name, entry.reason]))).toEqual({
    einzelnAus: "server_disabled", enabledFalse: "server_disabled", ausgelassen: "user_skip", unbekannt: "not_approved",
    widerrufen: "not_approved", claudeAus: "claude_disabled", einstellung: "unsupported_source",
  });
  const env = agyEnv(captureAgyStartContext({ cwd: scene.cwd }, scene.env), plan);
  for (const server of Object.values(plan.servers)) {
    const proc = Bun.spawn([server.command, ...server.args], { cwd: scene.cwd, env, stdout: "pipe", stderr: "pipe" });
    expect(await proc.exited).toBe(0);
  }
  for (const entry of plan.passed) expect(existsSync(join(scene.dir, `${entry.name}.json`))).toBe(true);
  for (const entry of plan.skipped) expect(existsSync(join(scene.dir, `${entry.name}.json`))).toBe(false);
  scene.settings({ enabled: false });
  const disabled = scene.plan();
  expect(disabled.passed).toEqual([]); expect(disabled.servers).toEqual({}); expect(disabled.env).toEqual({});
  expect(disabled.skipped.every(entry => entry.reason === "disabled")).toBe(true);
});

test("Quellenrangfolge bleibt gleich; ein früher deaktivierter oder defekter Eintrag fällt nie zurück", () => {
  scene.env.MCP_CONFIG_PATH = join(scene.dir, "extra.json");
  scene.sources({ zuerst: { ...local("zuerst"), disabled: true }, defekt: null });
  scene.file(scene.env.MCP_CONFIG_PATH, { mcpServers: { zuerst: local("zuerst"), defekt: local("defekt"), extra: local("extra") } });
  scene.file(join(scene.home, ".claude.json"), {
    mcpServers: { extra: local("extra-benutzer"), projekt: local("projekt-benutzer"), geteilt: local("geteilt-benutzer"), benutzer: local("benutzer") },
    projects: { [scene.cwd]: { mcpServers: { projekt: local("projekt") }, enabledMcpjsonServers: ["geteilt"] } },
  });
  scene.file(join(scene.cwd, ".mcp.json"), { mcpServers: { projekt: local("projekt-geteilt"), geteilt: local("geteilt") } });
  expect(scene.plan().passed.map(entry => [entry.name, entry.source])).toEqual([
    ["extra", "extra"], ["projekt", "claude-project"], ["geteilt", "mcp-json"], ["benutzer", "claude-user"],
  ]);
  expect(scene.plan().skipped.map(entry => [entry.name, entry.reason])).toEqual([["zuerst", "server_disabled"], ["defekt", "invalid_value"]]);
});

test("eingeschränkte Rechte geben keine MCP-Prozesse frei", () => {
  scene.sources({ probe: local("probe") });
  for (const sandbox of ["read-only", "workspace-write"] as const) {
    const plan = currentAgyMcpPlan({ cwd: scene.cwd, baseEnv: { HOME: scene.home }, sandbox });
    expect(plan.passed).toEqual([]); expect(plan.skipped[0].reason).toBe("sandbox");
  }
});

test("fehlendes oder nicht ausführbares Programm bleibt mit command_missing sichtbar", () => {
  const noexec = join(scene.dir, "kein-programm"); scene.file(noexec, "nur Daten");
  scene.sources({ fehlt: { command: "tybo-854-gibt-es-nicht" }, noexec: { command: noexec },
    ordner: { command: scene.cwd }, absolut: { command: process.execPath }, relativ: { command: "./kein-programm" } });
  const plan = scene.plan();
  expect(plan.passed.map(entry => entry.name)).toEqual(["absolut"]);
  expect(plan.skipped.every(entry => entry.reason === "command_missing")).toBe(true);
});

test("engine.agy.mcp hat eigene Einstellungen; public und unbekannte Felder sind abgelehnt", async () => {
  const previous = getSettingsPath(); setSettingsPath(join(scene.dir, "settings.json"));
  try {
    const settings = { engine: { codex: { mcp: { enabled: false, public: ["fern"] } }, agy: { mcp: { enabled: true, skip: ["aus"] } } } };
    await writeSettings(settings);
    const context = { parentEnv: () => scene.env, projectRoot: () => scene.cwd,
      settings: () => getSettings().engine?.agy?.mcp ?? {}, lookup: () => undefined, secrets: () => [] };
    scene.sources({ probe: local("probe"), aus: local("aus") });
    const plan = () => currentAgyMcpPlan({ cwd: scene.cwd, baseEnv: { HOME: scene.home }, sandbox: "full", context });
    expect(plan().passed.map(entry => entry.name)).toEqual(["probe"]);
    expect(plan().skipped[0].reason).toBe("user_skip");
    await writeSettings({ engine: { agy: { mcp: { enabled: false } } } });
    expect(plan().passed).toEqual([]);
    for (const mcp of [{ enabled: "ja" }, { skip: ["falsch.name"] }, { skip: ["x\n"] }, { public: ["fern"] }, { unbekannt: true }]) {
      expect(settingsSchema.safeParse({ engine: { agy: { mcp } } }).success).toBe(false);
    }
  } finally { setSettingsPath(previous); }
});
