import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { agySkillsScene } from "./agy-skills-fixture";

let s: ReturnType<typeof agySkillsScene>;
beforeEach(() => { s = agySkillsScene(); });
afterEach(() => { s.restore(); });
const common = (name = "probe", modelName = name, home = false) => s.skill(join(home ? s.home : s.root, ".claude", "skills"), name, modelName);
const status = (name: string) => s.inspect().skills.find(item => item.name === name);

test.each([".agents", ".agent", "_agents", "_agent"])("nativer Ordner %s: Kopf-Name und Repository-Grenze zählen", folder => {
  s.skill(join(s.root, folder, "skills"), "ordner", "sichtbar");
  s.skill(join(s.dir, folder, "skills"), "oberhalb");
  s.skill(join(s.root, folder, "skills", "verschachtelt"), "tiefer");
  mkdirSync(join(s.root, "sub")); s.input.cwd = join(s.root, "sub");
  expect(s.inspect().skills).toEqual([{ name: "sichtbar", origin: "engine", status: "verified", reason: "native" }]);
  expect(s.inspect().links).toEqual([]);
});

test("ohne Repository nur cwd; ein verschachteltes Repository sieht den äußeren Baum nicht", () => {
  s.skill(join(s.root, ".agents", "skills"), "aussen");
  const sub = join(s.root, "sub"); mkdirSync(sub); s.input.cwd = sub;
  rmSync(join(s.root, ".git"), { recursive: true });
  expect(s.inspect().skills).toEqual([]);
  mkdirSync(join(sub, ".git"));
  expect(s.inspect().skills).toEqual([]);
});

test("Symbolischer cwd nimmt die echten Eltern; derselbe gemeinsame Skill wird nativ bevorzugt", () => {
  const target = common();
  mkdirSync(join(s.root, ".agents", "skills"), { recursive: true });
  symlinkSync(target, join(s.root, ".agents", "skills", "probe"), "dir");
  symlinkSync(s.root, join(s.dir, "cwd"), "dir"); s.input.cwd = join(s.dir, "cwd");
  expect(s.inspect().links).toEqual([]);
  expect(status("probe")).toMatchObject({ status: "verified", reason: "native" });
  s.input.cwd = s.home;
  expect(status("probe")).toMatchObject({ status: "found", reason: "temporary" });
  expect(s.inspect().links).toEqual([{ name: "probe", target }]);
});

test.each([".gemini/antigravity-cli/skills", ".gemini/skills", ".gemini/config/skills"])("eigene agy-Quelle %s reserviert den Kopf-Namen ohne Großschreibung", folder => {
  common("ordner", "sichtbar");
  s.skill(join(s.home, folder), "anders", "SICHTBAR");
  expect(s.inspect().links).toEqual([]);
  expect(s.inspect().skills).toHaveLength(1);
  expect(s.inspect().skills[0]).toMatchObject({ status: "not_transferable", reason: "conflict", origin: "engine" });
});

test("Codex-spezifische eigene Orte erzeugen für agy keine Konflikte", () => {
  common();
  for (const folder of [".agents", ".codex"]) s.skill(join(s.home, folder, "skills"), "probe");
  s.skill(join(s.root, ".codex", "skills"), "probe");
  expect(s.inspect().links).toHaveLength(1);
});

test("zwei unterschiedliche Workspace-Quellen gleichen Kopf-Namens werden nie als verfügbar zugesagt", () => {
  s.skill(join(s.root, ".agents", "skills"), "eins", "probe");
  s.skill(join(s.root, ".agent", "skills"), "zwei", "PROBE");
  expect(s.inspect().links).toEqual([]);
  expect(s.inspect().skills[0]).toMatchObject({ status: "not_transferable", reason: "conflict" });
});

test("beschädigter Projekt-Skill verdrängt keinen gültigen Home-Skill still", () => {
  s.file(join(common(), "SKILL.md"), "---\nname: probe\n---\nBeschreibung nur im Inhalt.");
  common("probe", "probe", true);
  expect(s.inspect().links).toEqual([]);
  expect(status("probe")).toMatchObject({ status: "not_transferable", reason: "conflict", origin: "tybo" });
});

test("gleicher Ordnername bei unterschiedlichen Köpfen sperrt beide Quellkandidaten", () => {
  common("probe", "projekt"); common("probe", "heim", true);
  expect(s.inspect().links).toEqual([]);
  expect(s.inspect().skills.every(item => item.reason === "conflict")).toBe(true);
});

test("keine rekursive Suche, keine SKILL.md direkt im skills-Ordner, Kopf höchstens 8 KiB", () => {
  s.skill(join(s.root, ".claude", "skills", "a"), "b");
  s.file(join(s.root, ".claude", "skills", "SKILL.md"), "---\ndescription: Direkt\n---");
  s.file(join(common("gross"), "SKILL.md"), `---\nname: gross\n# ${"x".repeat(8192)}\ndescription: zu spät\n---\n`);
  expect(s.inspect().skills).toEqual([{ name: "gross", origin: "tybo", status: "not_transferable", reason: "head" }]);
});

test("Manifest-Exclude sperrt gemeinsame und normale native Skills, CLI-Home bleibt ausgenommen", () => {
  common("teilen");
  s.skill(join(s.root, ".agents", "skills"), "nativ");
  s.skill(join(s.home, ".gemini", "skills"), "cli");
  s.file(join(s.root, ".agents", "skills.json"), { exclude: ["teilen", "nativ", "cli"] });
  expect(status("teilen")).toMatchObject({ status: "not_transferable", reason: "excluded" });
  expect(status("nativ")).toMatchObject({ status: "not_transferable", reason: "excluded" });
  expect(status("cli")).toMatchObject({ status: "verified", reason: "native" });
  expect(s.inspect().links).toEqual([]);
});

test("Manifeste: entries, include_only und lokales exclude mit ausdrücklich genannter Verschachtelung", () => {
  s.skill(join(s.root, "shared"), "ja"); s.skill(join(s.root, "shared"), "nein");
  s.skill(join(s.root, "shared", "nested"), "tief");
  s.file(join(s.root, ".agents", "skills.json"), { entries: [{ path: "shared", include_only: ["ja", "nested/tief"], exclude: ["nein"] }] });
  expect(status("ja")).toMatchObject({ status: "verified" });
  expect(status("tief")).toMatchObject({ status: "verified" });
  expect(status("nein")).toMatchObject({ status: "not_transferable", reason: "excluded" });
});

test("globale und geerbte Manifeste lösen relative Quellen am richtigen Ort auf", () => {
  const shared = join(s.dir, "shared");
  s.skill(join(shared, "skills"), "probe");
  s.file(join(shared, ".agents", "skills.json"), { entries: [{ path: "skills" }] });
  s.file(join(s.home, ".gemini", "config", "skills.json"), { inherits: [{ path: join(shared, ".agents", "skills.json"), include_only: ["probe"] }] });
  expect(status("probe")).toMatchObject({ origin: "engine", status: "verified" });
  common("anders", "probe");
  expect(status("probe")).toMatchObject({ reason: "conflict" });
  expect(s.inspect().links).toEqual([]);
});

test("personal_customization_dir: Kopf-Konflikte und Manifeste relativ zur Repository-Wurzel", () => {
  common();
  s.skill(join(s.root, "people", "alex", ".agents", "skills"), "anders", "probe");
  s.skill(join(s.root, "tools"), "extern");
  s.file(join(s.root, ".gemini", "config.json"), { personal_customization_dir: "people/{user}" });
  s.file(join(s.root, "people", "alex", ".agents", "skills.json"), { entries: [{ path: "tools" }] });
  expect(status("probe")).toMatchObject({ status: "not_transferable", reason: "conflict" });
  expect(status("extern")).toMatchObject({ status: "verified" });
  expect(s.inspect().links).toEqual([]);
});

test("relative inherits im globalen persönlichen Manifest haben keinen belegten Auflösungsort", () => {
  common();
  s.skill(join(s.home, ".gemini", "config", "shared"), "nativ");
  s.file(join(s.home, ".gemini", "config", "other.json"), { entries: [{ path: "shared" }] });
  s.file(join(s.home, ".gemini", "config", "skills.json"), { inherits: [{ path: "other.json" }] });
  const plan = s.inspect();
  expect(plan.state).toBe("unknown"); expect(plan.links).toEqual([]);
  expect(plan.skills.every(item => item.status === "found")).toBe(true);
});

test.each(["kaputt", "[]", { entries: ["falsch"] }, { exclude: "probe" }, { inherits: [{ path: "fehlt.json" }] }])(
  "unlesbares oder unprüfbares Manifest sperrt jede Verfügbarkeitszusage: %j", value => {
    common(); s.skill(join(s.home, ".gemini", "skills"), "nativ");
    s.file(join(s.root, ".agents", "skills.json"), value);
    const plan = s.inspect();
    expect(plan.state).toBe("unknown"); expect(plan.links).toEqual([]);
    expect(plan.skills.every(item => item.status === "found" && item.reason === "config_unreadable")).toBe(true);
  });

test("zyklische Manifest-Vererbung und defekte Manifest-Symlinks bleiben unknown", () => {
  const file = join(s.root, ".agents", "skills.json");
  s.file(file, { inherits: [{ path: ".agents/skills.json" }] });
  expect(s.inspect().state).toBe("unknown");
  rmSync(file); symlinkSync(join(s.dir, "fehlt"), file);
  expect(s.inspect().state).toBe("unknown");
});

test("deaktiviertes Plugin kollidiert nicht mit einfachem Skill-Namen und wird auch über Alias nie verlinkt", () => {
  const plugin = join(s.dir, "plugin");
  const target = s.skill(join(plugin, "skills"), "probe");
  s.file(join(s.home, ".claude", "plugins", "installed_plugins.json"), { plugins: { "paket@quelle": [{ installPath: plugin }] } });
  s.file(join(s.home, ".claude", "settings.json"), { enabledPlugins: { "paket@quelle": false } });
  common();
  expect(status("paket:probe")).toMatchObject({ status: "not_transferable", reason: "plugin_disabled" });
  expect(status("probe")).toMatchObject({ status: "found", reason: "temporary" });
  rmSync(join(s.root, ".claude", "skills", "probe"), { recursive: true });
  symlinkSync(target, join(s.root, ".claude", "skills", "probe"), "dir");
  expect(s.inspect().links).toEqual([]);
  expect(status("probe")).toMatchObject({ reason: "plugin" });
  // Auch ein gewöhnlicher Ordner mit verlinkter Kopfdatei bleibt ein Plugin-Skill.
  rmSync(join(s.root, ".claude", "skills", "probe"));
  mkdirSync(join(s.root, ".claude", "skills", "probe"));
  symlinkSync(join(target, "SKILL.md"), join(s.root, ".claude", "skills", "probe", "SKILL.md"));
  expect(s.inspect().links).toEqual([]);
  expect(status("probe")).toMatchObject({ reason: "plugin" });
});
