import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { agySkillReaders, inspectAgySkills } from "../src/lib/engines/agy-skills";
import { chmodSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { agyNativeMcpPaths, readAgyOwnMcpNames, setAgyMcpReaderForTests } from "../src/lib/engines/agy-mcp";
import { safeMcpName } from "../src/lib/engines/codex-mcp";
import { createToolParitySnapshot, setToolParityReadersForTests } from "../src/lib/engines/tool-parity";
import { agyMcpScene, mcpFileHashes } from "./agy-mcp-fixture";

let scene: ReturnType<typeof agyMcpScene>;
beforeEach(() => { scene = agyMcpScene(); });
afterEach(() => { setToolParityReadersForTests(null); scene.restore(); });
const globalFile = () => join(scene.home, ".gemini", "config", "mcp_config.json");

test("globale Datei, cwd und Eltern mit dokumentierten Ordnernamen reservieren jeden Namenskonflikt", () => {
  const entries: Record<string, unknown> = {};
  const locations = [globalFile(), join(scene.cwd, ".agents", "mcp_config.json"), join(scene.dir, ".agents", "mcp_config.json"),
    ...[".agent", "_agents", "_agent"].map(folder => join(scene.cwd, folder, "mcp_config.json"))];
  locations.forEach((path, i) => {
    const name = `nativ_${i}`;
    scene.file(path, { mcpServers: { [name]: { command: "unbekannt", disabled: true } } });
    entries[name] = { command: process.execPath };
  });
  scene.sources({ ...entries, frei: { command: process.execPath } });
  const before = mcpFileHashes(scene.home);
  const plan = scene.plan();
  expect(plan.own.sort()).toEqual(Object.keys(entries).sort());
  expect(plan.passed.map(entry => entry.name)).toEqual(["frei"]);
  expect(plan.skipped).toHaveLength(locations.length);
  expect(plan.skipped.every(entry => entry.reason === "own")).toBe(true);
  expect(mcpFileHashes(scene.home)).toEqual(before);
});

for (const content of ["{synthetischer-privatmarker", "null", "[]", '{"mcpServers":[]}', '{"mcpServers":null}']) {
  test("defekte native Datei sperrt alle Brückeneinträge ohne Parserinhalt in Meldungen", () => {
    scene.file(globalFile(), content); scene.sources({ probe: { command: process.execPath } });
    const warning = spyOn(console, "warn"), error = spyOn(console, "error");
    try {
      const plan = scene.plan();
      expect(plan.state).toBe("unknown"); expect(plan.passed).toEqual([]);
      expect(plan.skipped).toEqual([{ name: "probe", source: "tybo", reason: "agy_config_unreadable" }]);
      expect(JSON.stringify(plan)).not.toContain("synthetischer-privatmarker");
      expect(warning.mock.calls).toEqual([]); expect(error.mock.calls).toEqual([]);
    } finally { warning.mockRestore(); error.mockRestore(); }
  });
}

test("nur ENOENT gilt als fehlend; Lesefehler, Ordner und fehlendes HOME geben keine Brücke frei", () => {
  scene.sources({ probe: { command: process.execPath } });
  expect(scene.plan().passed).toHaveLength(1);
  for (const code of ["EACCES", "EIO", "ENOTDIR"]) {
    setAgyMcpReaderForTests(path => {
      if (path === globalFile()) throw Object.assign(new Error("synthetischer-privatmarker"), { code });
      return scene.read(path);
    });
    expect(scene.plan().skipped[0].reason).toBe("agy_config_unreadable");
  }
  setAgyMcpReaderForTests(scene.read);
  scene.file(globalFile(), "{}"); chmodSync(globalFile(), 0);
  if (process.getuid?.() !== 0) expect(scene.plan().skipped[0].reason).toBe("agy_config_unreadable");
  chmodSync(globalFile(), 0o600); rmSync(globalFile()); mkdirSync(globalFile());
  expect(scene.plan().skipped[0].reason).toBe("agy_config_unreadable");
  expect(readAgyOwnMcpNames("", scene.cwd, { text: scene.read }).readable).toBe(false);
});

test("unzulässige Namen erscheinen nur gehasht, auch bei nativen Kollisionen", () => {
  const invalid = "synthetischer name\nmit Inhalt";
  scene.file(globalFile(), { mcpServers: { [invalid]: {} } });
  scene.sources({ [invalid]: { command: process.execPath }, "auch falsch": { command: process.execPath } });
  const plan = scene.plan();
  expect(plan.own).toEqual([safeMcpName(invalid)]);
  expect(plan.skipped).toEqual([{ name: safeMcpName(invalid), source: "tybo", reason: "own" },
    { name: safeMcpName("auch falsch"), source: "tybo", reason: "invalid_name" }]);
  expect(JSON.stringify(plan)).not.toContain("synthetischer name");
});

test("Bestandsaufnahme meldet bestanden und nativ, Plan nennt ausgelassene Gründe; keine Startfreigabe", () => {
  scene.file(globalFile(), { mcpServers: { nativ: {} } });
  scene.sources({ probe: { command: process.execPath }, fehlt: { command: "nicht-vorhanden-854" } });
  const plan = scene.plan();
  expect(plan.skipped).toEqual([{ name: "fehlt", source: "tybo", reason: "command_missing" }]);
  setToolParityReadersForTests({ text: scene.read, agySkills: options => inspectAgySkills(options, agySkillReaders) });
  const snapshot = createToolParitySnapshot({
    skills: { root: scene.cwd, home: scene.home, enabled: false }, opencodeConfig: "", claudeNotes: false, opencodeClaudeSkills: false,
    mcpInput: () => ({ cwd: scene.cwd, sandbox: "full", baseEnv: { HOME: scene.home } }),
    agyMcpInput: () => ({ cwd: scene.cwd, sandbox: "full", baseEnv: { HOME: scene.home }, context: {
      parentEnv: () => scene.env, projectRoot: () => scene.cwd, settings: () => ({}), lookup: () => undefined, secrets: () => [],
    } }),
  });
  // Der Snapshot erhält denselben isolierten Leser, keine echten HOME-Zugriffe.
  expect(agyNativeMcpPaths(scene.home, scene.cwd)).toContain(globalFile());
  expect(plan.state).toBe("ok");
  expect(snapshot.inventory("agy")).toEqual({ mcp: [{ name: "nativ", origin: "native" }, { name: "probe", origin: "tybo" }], skillVersion: "unproven",
    skillLimits: [{ id: "plugins", reason: "separate_approval" }, { id: "connectors", reason: "separate_approval" },
      { id: "hooks", reason: "not_transferred" }],
    skills: [], notes: "none", state: "ok", claudeNotes: { status: "missing", truncated: false },
    rules: { sources: [], claude: "none", conflict: false, truncated: false } });
  expect(snapshot.gaps("agy")).toEqual({ mcp: [], hints: [{ name: "fehlt", reason: "command_missing" }], skills: [], notes: false, plugins: null, fixed: ["builtin"] });
});
