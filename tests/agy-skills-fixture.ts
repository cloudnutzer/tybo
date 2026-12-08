/** Nur synthetische Skill-Dateien, niemals das echte HOME. */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { agySkillReaders, inspectAgySkills, type AgySkillsInput } from "../src/lib/engines/agy-skills";

export function agySkillsScene() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "agy-skills-test-")));
  const root = join(dir, "project"), home = join(dir, "home");
  mkdirSync(root); mkdirSync(home); mkdirSync(join(root, ".git"));
  const input: AgySkillsInput = { root, cwd: root, home, version: "1.5.18", user: "alex", platform: "darwin" };
  const reads: string[] = [];
  const guard = (path: string) => {
    reads.push(path);
    if (!resolve(path).startsWith(dir + sep)) throw Object.assign(new Error("fehlt"), { code: "ENOENT" });
    if (/token|keychain|keyring|credentials/i.test(path)) throw new Error("Anmeldepfad gelesen");
  };
  const io: typeof agySkillReaders = {
    text: path => { guard(path); return agySkillReaders.text(path); },
    children: path => { guard(path); return agySkillReaders.children(path); },
    head: path => { guard(path); return agySkillReaders.head(path); },
    realpath: path => { guard(path); return agySkillReaders.realpath(path); },
    stat: ((path: string) => { guard(path); return agySkillReaders.stat(path); }) as typeof agySkillReaders.stat,
    lstat: ((path: string) => { guard(path); return agySkillReaders.lstat(path); }) as typeof agySkillReaders.lstat,
  };
  const file = (path: string, value: unknown) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, typeof value === "string" ? value : JSON.stringify(value));
  };
  const skill = (base: string, folder: string, name = folder, body = "Harmloser synthetischer Inhalt.") => {
    const path = join(base, folder);
    file(join(path, "SKILL.md"), `---\nname: ${name}\ndescription: Synthetische Probe.\n---\n${body}\n`);
    return path;
  };
  return { dir, root, home, input, io, reads, file, skill, inspect: () => inspectAgySkills(input, io),
    restore: () => rmSync(dir, { recursive: true, force: true }) };
}
