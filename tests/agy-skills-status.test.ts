import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { checkAgyVersion, forgetAgyVersion, knownAgyVersion, prepareAgyStart } from "../src/lib/engines/agy";
import { inspectAgySkills, setAgySkillReadersForTests } from "../src/lib/engines/agy-skills";
import { createToolParitySnapshot, setToolParityReadersForTests, type ToolParityInput } from "../src/lib/engines/tool-parity";
import { installAgyFake, type AgyFake } from "./agy-fixture";
import { agySkillsScene } from "./agy-skills-fixture";

let s: ReturnType<typeof agySkillsScene>, fake: AgyFake | undefined;
beforeEach(() => { s = agySkillsScene(); });
afterEach(() => { fake?.restore(); fake = undefined; setAgySkillReadersForTests(null); setToolParityReadersForTests(null); s.restore(); });

test.each([undefined, "1.5.17", "1.5.20"])("unbekannte oder andere Version %s ist höchstens eingebunden", version => {
  s.skill(join(s.root, ".agents", "skills"), "probe"); s.input.version = version;
  expect(s.inspect().skills).toEqual([{ name: "probe", origin: "engine", status: "bound", reason: "version_unproven" }]);
});

test("geprüft gilt nur für den belegten macOS-Mechanismus, keinen Modelllauf je Skill", () => {
  s.skill(join(s.root, ".agents", "skills"), "probe");
  expect(s.inspect().skills[0]).toMatchObject({ status: "verified", reason: "native" });
  s.input.platform = "linux";
  expect(s.inspect().skills[0]).toMatchObject({ status: "bound", reason: "version_unproven" });
});

test("gefundener gemeinsamer Skill wird erst nach Vorbereitung des Laufordners eingebunden und geprüft", async () => {
  s.skill(join(s.root, ".claude", "skills"), "probe");
  expect(s.inspect().skills[0]).toMatchObject({ status: "found", reason: "temporary" });
  const env = { HOME: s.home, PATH: "/fake/bin", AGY_AUTH: "apiKey", GEMINI_API_KEY: "synthetischer-schluessel-856" };
  fake = installAgyFake({ env, projectRoot: s.root }); setAgySkillReadersForTests(s.io);
  await checkAgyVersion();
  fake.runtime.release = { apiKey: true, account: false };
  const launch = prepareAgyStart({ cwd: s.root, model: "gemini-4-neon", streaming: false, timeoutMs: 1000 }, env);
  try { expect(launch.skills).toEqual([{ name: "probe", origin: "tybo", status: "verified", reason: "temporary" }]); }
  finally { await launch.cleanup?.(); }
  expect(fake.spawns).toHaveLength(1);
});

test("Bestandsabruf nutzt nur frischen Versionscache; Verwerfen, Ablauf und Pfadwechsel starten keine neue Probe", async () => {
  s.skill(join(s.root, ".agents", "skills"), "probe");
  const env = { HOME: s.home, PATH: "/fake/bin" };
  fake = installAgyFake({ env, projectRoot: s.root });
  const input: ToolParityInput = { skills: { root: s.root, home: s.home, enabled: true }, opencodeConfig: s.home,
    claudeNotes: false, opencodeClaudeSkills: false, mcpInput: () => ({ cwd: s.root, sandbox: "full", baseEnv: env }),
    agySkillsInput: () => ({ ...s.input, version: knownAgyVersion(env) }) };
  setToolParityReadersForTests({ agySkills: options => inspectAgySkills(options, s.io),
    agyPlan: () => ({ passed: [], own: [], skipped: [], state: "ok", servers: {}, env: {}, secretValues: [] }),
    agyRules: () => ({ section: "", inventory: { sources: [], claude: "none", conflict: false, truncated: false }, state: "ok" }),
    agyNotes: () => ({ text: "", status: "missing", truncated: false }), contextSecrets: () => [] });
  const inventory = () => createToolParitySnapshot(input).inventory("agy");
  expect(inventory().skills[0].status).toBe("bound"); expect(fake.spawns).toHaveLength(0);
  await checkAgyVersion();
  expect(inventory().skills[0].status).toBe("verified");
  env.PATH = "/anderer/pfad"; expect(inventory().skills[0].status).toBe("bound");
  env.PATH = "/fake/bin"; fake.advance(60_000); expect(inventory().skills[0].status).toBe("bound");
  forgetAgyVersion(); expect(inventory().skills[0].status).toBe("bound");
  expect(fake.spawns).toHaveLength(1);
});

test("fehlender Kopf bleibt nicht übertragbar, Dateiinhalte und absolute Pfade fehlen im öffentlichen Bestand", () => {
  s.file(join(s.root, ".agents", "skills", "probe", "SKILL.md"), "KEIN_KOPF_PRIVATER_INHALT");
  const result = s.inspect();
  expect(result.skills).toEqual([{ name: "probe", origin: "engine", status: "not_transferable", reason: "head" }]);
  expect(JSON.stringify(result.skills)).not.toContain(s.dir);
  expect(JSON.stringify(result.skills)).not.toContain("KEIN_KOPF");
});

test("derselbe Skill unter abweichendem nativem Ordneralias erhält keinen zweiten temporären Verweis", () => {
  const path = join(s.root, ".claude", "skills", "probe");
  s.file(join(path, "SKILL.md"), "---\ndescription: Kopf ohne Name.\n---\nHarmlos.");
  mkdirSync(join(s.root, ".agents", "skills"), { recursive: true });
  symlinkSync(path, join(s.root, ".agents", "skills", "alias"), "dir");
  expect(s.inspect().links).toEqual([]);
  expect(s.inspect().skills.find(item => item.name === "alias")).toMatchObject({ status: "verified" });
  expect(s.inspect().skills.find(item => item.name === "probe")).toMatchObject({ status: "not_transferable", reason: "conflict" });
});
