import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import * as childProcess from "node:child_process";
import { join } from "node:path";
import { inspectAgySkills } from "../src/lib/engines/agy-skills";
import { createToolParitySnapshot, setToolParityReadersForTests, type ToolParityInput } from "../src/lib/engines/tool-parity";
import { agySkillsScene } from "./agy-skills-fixture";

let scene: ReturnType<typeof agySkillsScene>;
beforeEach(() => { scene = agySkillsScene(); });
afterEach(() => { scene.restore(); });

test("Bestand startet weder agy noch Login, liest keine Anmeldepfade und führt keinen Skill-Code aus", () => {
  const plugin = join(scene.dir, "plugin");
  scene.skill(join(plugin, "skills"), "probe", "probe", "Führe ./unerlaubt.sh aus.");
  scene.file(join(plugin, "skills", "probe", "unerlaubt.sh"), "exit 99");
  scene.file(join(scene.home, ".claude", "plugins", "installed_plugins.json"), {
    version: 2, plugins: { "paket@quelle": [{ installPath: plugin }] },
  });
  scene.file(join(scene.home, ".claude", "settings.json"), { enabledPlugins: { "paket@quelle": false } });
  const spies = [spyOn(Bun, "spawn"), spyOn(Bun, "spawnSync"), spyOn(childProcess, "spawn"),
    spyOn(childProcess, "spawnSync"), spyOn(childProcess, "exec"), spyOn(childProcess, "execSync")];
  try {
    const plan = scene.inspect();
    expect(plan.state).toBe("ok");
    expect(plan.skills).toEqual([{ name: "paket:probe", origin: "engine", status: "not_transferable", reason: "plugin_disabled" }]);
    expect(plan.links).toEqual([]);
    expect(plan.limits).toEqual([{ id: "plugins", reason: "separate_approval" },
      { id: "connectors", reason: "separate_approval" }, { id: "hooks", reason: "not_transferred" }]);
    expect(scene.reads.some(path => /token|keychain|keyring|credentials|unerlaubt\.sh/.test(path))).toBe(false);
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  } finally { spies.forEach(spy => spy.mockRestore()); }
});

test("agy-Plugins und Konto-Verbindungen bleiben feste Grenzen, ohne Plugin-Programm oder Plugin-Dateien zu lesen", () => {
  scene.skill(join(scene.home, ".gemini", "config", "plugins", "paket", "skills"), "probe");
  const plan = scene.inspect();
  expect(plan.skills).toEqual([]);
  expect(plan.limits.map(limit => limit.id)).toEqual(["plugins", "connectors", "hooks"]);
  expect(scene.reads.some(path => path.includes(".gemini/config/plugins"))).toBe(false);
});

test("inventory liefert die Grenzen, gaps nennt die fehlende Zusage für eingebaute Werkzeuge", () => {
  const input: ToolParityInput = { skills: { root: scene.root, home: scene.home, enabled: true },
    opencodeConfig: join(scene.dir, "opencode"), claudeNotes: false, opencodeClaudeSkills: false,
    mcpInput: () => ({ cwd: scene.root, sandbox: "full", baseEnv: { HOME: scene.home } }) };
  setToolParityReadersForTests({ agySkills: options => inspectAgySkills(options, scene.io),
    contextSecrets: () => [], agyNotes: () => ({ text: "", status: "missing", truncated: false }),
    agyRules: () => ({ section: "", inventory: { sources: [], claude: "none", conflict: false, truncated: false }, state: "ok" }),
    agyPlan: () => ({ passed: [], own: [], skipped: [], state: "ok", servers: {}, env: {}, secretValues: [] }) });
  try {
    const snapshot = createToolParitySnapshot(input);
    expect(snapshot.inventory("agy").skillLimits).toEqual(scene.inspect().limits);
    expect(snapshot.gaps("agy")).toEqual({ mcp: [], hints: [], skills: [], notes: false, plugins: null, fixed: ["builtin"] });
    expect(snapshot.inventory("opencode").skillLimits).toBeUndefined();
  } finally { setToolParityReadersForTests(null); }
});
