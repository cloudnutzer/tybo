import { afterEach, beforeEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, statSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { checkAgyVersion, createAgyEngine, createDefaultAgyAdapter, prepareAgyStart } from "../src/lib/engines/agy";
import { setAgyMcpInputsForTests, setAgyMcpReaderForTests } from "../src/lib/engines/agy-mcp";
import { setAgySkillReadersForTests } from "../src/lib/engines/agy-skills";
import { abortEngineCalls } from "../src/lib/engines/calls";
import { syncCodexSkillLinks } from "../src/lib/engines/codex-skills";
import { ag, installAgyFake, type AgyFake } from "./agy-fixture";
import { agySkillsScene } from "./agy-skills-fixture";
import { until } from "./codex-fixture";

let s: ReturnType<typeof agySkillsScene>, fake: AgyFake;
let source: Record<string, string>;
const cleanups: (() => void | Promise<void>)[] = [];
const request = () => ({ prompt: "synthetische Probe", model: "gemini-4-neon", cwd: s.root, streaming: true, timeoutMs: 60_000, abortKey: "agy-skills" });
beforeEach(async () => {
  s = agySkillsScene();
  source = { HOME: s.home, PATH: "/usr/bin:/bin", AGY_AUTH: "apiKey", GEMINI_API_KEY: "synthetischer-schluessel-856" };
  s.file(join(s.root, "config", "mcp-servers.json"), { servers: {} });
  setAgyMcpInputsForTests({ parentEnv: () => source, projectRoot: () => s.root, settings: () => ({}), lookup: () => undefined, secrets: () => [] });
  setAgyMcpReaderForTests(s.io.text); setAgySkillReadersForTests(s.io);
  fake = installAgyFake({ env: source, projectRoot: s.root });
  await checkAgyVersion();
  fake.runtime.release = { apiKey: true, account: false };
  const adapter = createDefaultAgyAdapter();
  fake.runtime.adapter = { ...adapter, prepare: async (req, env) => {
    const launch = await adapter.prepare(req, env);
    if (launch.cleanup) cleanups.push(launch.cleanup);
    return launch;
  } };
});
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  fake.restore(); setAgySkillReadersForTests(null); setAgyMcpInputsForTests(null); setAgyMcpReaderForTests(null); s.restore();
});
function hashes(path: string): Record<string, string> {
  const result: Record<string, string> = {};
  const visit = (path: string) => {
    const info = lstatSync(path);
    result[path] = info.isSymbolicLink() ? `link:${readlinkSync(path)}` : info.isDirectory() ? `dir:${info.mode}`
      : `${info.mode}:${createHash("sha256").update(readFileSync(path)).digest("hex")}`;
    if (info.isDirectory()) for (const name of readdirSync(path).sort()) visit(join(path, name));
  };
  visit(path); return result;
}
const added = (args: readonly string[]) => args[args.indexOf("--add-dir") + 1];

test("Codex-Links, fremde und fehlende Ziele sowie Ablage bleiben bytegleich, auch bei cwd außerhalb des Projekts", async () => {
  const target = s.skill(join(s.root, ".claude", "skills"), "gemeinsam");
  s.skill(join(s.root, ".claude", "skills"), "fremd");
  const foreign = s.skill(join(s.dir, "extern"), "fremd");
  const skills = join(s.root, ".agents", "skills"); mkdirSync(skills, { recursive: true });
  symlinkSync(foreign, join(skills, "fremd"), "dir");
  symlinkSync(join(s.dir, "fehlt"), join(skills, "fehlend"), "dir");
  s.skill(skills, "eigene-dateien");
  syncCodexSkillLinks({ root: s.root, home: s.home, enabled: true });
  const before = hashes(join(s.root, ".agents"));
  const ledger = readFileSync(join(s.root, "data", "codex-skill-links.json"), "utf8");
  expect(s.inspect().links).toEqual([]);
  expect(s.inspect().skills.find(item => item.name === "fehlend")).toMatchObject({ status: "not_transferable", reason: "link_missing" });
  for (const cwd of [s.root, s.home]) {
    const launch = prepareAgyStart({ ...request(), cwd }, source);
    if (cwd === s.home) expect(readlinkSync(join(added(launch.args), ".agents", "skills", "gemeinsam"))).toBe(target);
    await launch.cleanup?.();
  }
  expect(hashes(join(s.root, ".agents"))).toEqual(before);
  expect(readFileSync(join(s.root, "data", "codex-skill-links.json"), "utf8")).toBe(ledger);
});

test("engine.codex.skills=false: später entfernter Codex-Link wird frisch erkannt, agy schreibt keinen Ersatz ins Projekt", async () => {
  s.skill(join(s.root, ".claude", "skills"), "probe");
  const input = { root: s.root, home: s.home, enabled: true };
  syncCodexSkillLinks(input);
  expect(s.inspect().skills[0]).toMatchObject({ status: "verified", reason: "native" });
  syncCodexSkillLinks({ ...input, enabled: false });
  expect(s.inspect().skills[0]).toMatchObject({ status: "found", reason: "temporary" });
  const launch = prepareAgyStart(request(), source);
  expect(existsSync(join(s.root, ".agents", "skills", "probe"))).toBe(false);
  expect(existsSync(join(added(launch.args), ".agents", "skills", "probe", "SKILL.md"))).toBe(true);
  await launch.cleanup?.();
});

test("fremde Codex-Ablage als Symlink bleibt ebenso unverändert wie ein fremder .agents-Baum", async () => {
  const agents = join(s.dir, "fremde-agents");
  s.skill(join(agents, "skills"), "nativ");
  symlinkSync(agents, join(s.root, ".agents"), "dir");
  s.file(join(s.dir, "fremde-ablage.json"), { version: 1, links: { unvermerkt: { target: "/fremd", createdAt: "2026-11-29T00:00:00Z" } } });
  mkdirSync(join(s.root, "data"));
  symlinkSync(join(s.dir, "fremde-ablage.json"), join(s.root, "data", "codex-skill-links.json"));
  s.skill(join(s.root, ".claude", "skills"), "zusaetzlich");
  const before = hashes(s.root), external = hashes(agents), ledger = hashes(join(s.dir, "fremde-ablage.json"));
  const launch = prepareAgyStart(request(), source); await launch.cleanup?.();
  expect(hashes(s.root)).toEqual(before); expect(hashes(agents)).toEqual(external);
  expect(hashes(join(s.dir, "fremde-ablage.json"))).toEqual(ledger);
});

test.each([false, true])("ein privater Zusatzordner für Skills mit MCP=%s, keine Hooks, Regeln oder Manifeste", async mcp => {
  const target = s.skill(join(s.root, ".claude", "skills"), "probe");
  if (mcp) s.file(join(s.root, "config", "mcp-servers.json"), { servers: { echo: { command: process.execPath } } });
  const launch = prepareAgyStart(request(), source);
  const dir = added(launch.args);
  expect(launch.args.filter(arg => arg === "--add-dir")).toHaveLength(1);
  expect(statSync(dir).mode & 0o777).toBe(0o700);
  expect(readlinkSync(join(dir, ".agents", "skills", "probe"))).toBe(target);
  expect(readdirSync(join(dir, ".agents")).sort()).toEqual(mcp ? ["mcp_config.json", "skills"] : ["skills"]);
  expect(launch.skills).toEqual([{ name: "probe", origin: "tybo", status: "verified", reason: "temporary" }]);
  await launch.cleanup?.(); expect(existsSync(dir)).toBe(false);
  expect(existsSync(join(target, "SKILL.md"))).toBe(true);
});

test.each([false, true])("Skill-Links bleiben bis zum bestätigten Gruppenende, Stop=%s", async stopped => {
  s.skill(join(s.root, ".claude", "skills"), "probe");
  let release!: () => void;
  const end = new Promise<void>(resolve => { release = resolve; });
  let waiting = false;
  fake.runtime.waitForExit = async () => { waiting = true; await end; return 0; };
  fake.next(stopped ? { hang: true, events: [ag.init("probe")] } : { events: ag.reply("fertig") });
  const run = createAgyEngine().run(request());
  try {
    await until(() => fake.modelSpawns.length === 1);
    const directory = added(fake.command());
    if (stopped) expect(abortEngineCalls("agy-skills")).toBe(1);
    await until(() => waiting);
    expect(existsSync(join(directory, ".agents", "skills", "probe", "SKILL.md"))).toBe(true);
    release();
    expect((await run).isError).toBe(stopped);
    expect(existsSync(directory)).toBe(false);
  } finally { release(); abortEngineCalls("agy-skills"); await run; }
});

test("ohne Gruppen-Endnachweis bleiben die Links erhalten; parallele Vorbereitung hat eigene Besitzer", async () => {
  s.skill(join(s.root, ".claude", "skills"), "probe");
  fake.runtime.waitForExit = async () => 1;
  fake.next({ events: ag.reply("fertig") });
  expect(await createAgyEngine().run(request())).toMatchObject({ aborted: true });
  const first = added(fake.command());
  const second = prepareAgyStart(request(), source);
  expect(added(second.args)).not.toBe(first);
  await second.cleanup?.();
  expect(existsSync(join(first, ".agents", "skills", "probe", "SKILL.md"))).toBe(true);
});
