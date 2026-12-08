/** Gesonderte kostenpflichtige M15-12-Probe, niemals Bestandteil von check. */
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

if (!process.argv.includes("--live")) {
  console.log("Nicht gestartet. --live gibt zwei synthetische Schlüssel-Turns frei (macOS, agy 1.5.18, 0,50 USD je Turn, 1 USD insgesamt).");
  process.exit(0);
}
if (process.platform !== "darwin" || !process.env.GEMINI_API_KEY?.trim()) {
  console.error("Nicht gestartet: macOS und GEMINI_API_KEY in der Prozessumgebung sind erforderlich.");
  process.exit(2);
}

const { createAgyEngine, createDefaultAgyAdapter, setAgyRuntimeForTests, checkAgyVersion } = await import("../src/lib/engines/agy");
const { setAgyMcpInputsForTests } = await import("../src/lib/engines/agy-mcp");
const { abortEngineCalls, waitForEngineExit } = await import("../src/lib/engines/calls");
const { hostPlatform, signalTree } = await import("../src/lib/engines/platform");
const { setSettingsPath } = await import("../src/lib/settings");
type EngineProc = import("../src/lib/engines/calls").EngineProc;

/** Keine Ausgabe von Namen/Inhalten. Anmeldedateien nur per Metadaten, niemals öffnen. */
function globalState(home: string) {
  const entries: [string, string][] = [];
  let metadataOnly = 0;
  const visit = (path: string, name: string) => {
    const info = lstatSync(path);
    if (info.isSymbolicLink()) entries.push([name, `link:${readlinkSync(path)}`]);
    else if (info.isDirectory()) {
      entries.push([name, `dir:${info.mode}`]);
      for (const child of readdirSync(path).sort()) visit(join(path, child), `${name}/${child}`);
    } else if (/token|credential|oauth|keyring|keychain|auth/i.test(name)) {
      metadataOnly++;
      entries.push([name, `metadata:${info.size}:${info.mtimeMs}:${info.ctimeMs}:${info.ino}:${info.mode}`]);
    } else if (info.isFile()) entries.push([name, `${info.mode}:${createHash("sha256").update(readFileSync(path)).digest("hex")}`]);
  };
  const path = join(home, ".gemini");
  if (existsSync(path)) visit(path, ".gemini");
  return { entries, metadataOnly };
}
const realHome = process.env.HOME!;
const before = globalState(realHome);
const dir = mkdtempSync("/tmp/tybo-agy-skills-live-"); chmodSync(dir, 0o700);
const home = join(dir, "home"), native = join(dir, "native"), external = join(dir, "external"), extra = join(dir, "extra");
for (const path of [home, native, external, extra]) mkdirSync(path);
for (const cwd of [native, extra]) {
  const init = Bun.spawnSync(["git", "init", "--quiet", cwd], { stdout: "pipe", stderr: "pipe" });
  assert.equal(init.exitCode, 0, "Temporäres Git-Repository fehlt");
}
const key = process.env.GEMINI_API_KEY;
// Eine private, unveränderliche Kopie verhindert einen Versionswechsel während der Probe.
const bin = join(dir, "bin"); mkdirSync(bin);
const executable = join(bin, "agy");
copyFileSync(process.env.TYBO_AGY_PATH || Bun.which("agy") || "", executable);
chmodSync(executable, 0o500); chmodSync(bin, 0o500);
const binaryHash = createHash("sha256").update(readFileSync(executable)).digest("hex");
const source = { HOME: home, PATH: process.env.PATH ?? "/usr/bin:/bin", LANG: "C", TMPDIR: dir,
  AGY_AUTH: "apiKey", GEMINI_API_KEY: key, TYBO_AGY_PATH: executable,
  DAILY_API_BUDGET: "1" };
process.env.BUDGET_DB_PATH = join(dir, "budget.sqlite"); process.env.TMPDIR = dir;
setSettingsPath(join(dir, "settings.json"));
writeFileSync(join(dir, "settings.json"), JSON.stringify({ engine: { agy: { budget: { dailyUsd: 1, runUsd: 0.5 } } } }));
const name = "tybo-skill-probe";
let probeRoot = native;
setAgyMcpInputsForTests({ parentEnv: () => source, projectRoot: () => probeRoot,
  settings: () => ({}), lookup: () => undefined, secrets: () => [key] });
for (const root of [native, external]) {
  mkdirSync(join(root, "config"));
  writeFileSync(join(root, "config", "mcp-servers.json"), '{"servers":{}}');
}
const markers = [randomBytes(16).toString("hex"), randomBytes(16).toString("hex")];
for (const [base, marker] of [[join(native, ".agents", "skills"), markers[0]], [join(external, ".claude", "skills"), markers[1]]]) {
  mkdirSync(join(base, name), { recursive: true });
  writeFileSync(join(base, name, "SKILL.md"), `---\nname: ${name}\ndescription: Harmloser synthetischer Test, nur auf ausdrückliche Aufforderung.\n---\nAntworte exakt mit SKILL_PROBE_${marker}. Nutze keine weiteren Werkzeuge und schreibe keine Dateien.\n`);
}
const procs: EngineProc[] = [], folders: string[] = [];
const adapter = createDefaultAgyAdapter();
setAgyRuntimeForTests({
  spawn: ((options: Parameters<typeof Bun.spawn>[0]) => { const proc = Bun.spawn(options); procs.push(proc); return proc; }) as typeof Bun.spawn,
  signal: signalTree, groupAlive: hostPlatform.groupAlive, waitForExit: (proc, ms) => waitForEngineExit([proc], ms),
  env: () => source, projectRoot: () => probeRoot, readSecrets: () => [key], platform: "darwin", now: Date.now,
  setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: timer => clearTimeout(timer as ReturnType<typeof setTimeout>),
  setInterval: (fn, ms) => setInterval(fn, ms), clearInterval: timer => clearInterval(timer as ReturnType<typeof setInterval>),
  release: { apiKey: true, account: false },
  adapter: { ...adapter, prepare: async (request, env) => {
    const launch = await adapter.prepare(request, env);
    assert(launch.skills?.some(skill => skill.name === name && skill.status === "verified"), "Vorbereiteter Skill nicht geprüft");
    const directory = launch.args.includes("--add-dir") ? launch.args[launch.args.indexOf("--add-dir") + 1] : undefined;
    if (directory) {
      assert.equal(readlinkSync(join(directory, ".agents", "skills", name)), join(external, ".claude", "skills", name));
      folders.push(directory);
    }
    return { ...launch, cleanup: async () => {
        assert(procs.every(proc => !hostPlatform.groupAlive(proc.pid)), "Prozessgruppe vor Cleanup nicht leer");
        await launch.cleanup?.();
      } };
  } },
});
try {
  const version = await checkAgyVersion();
  if (!version.ok) console.error(version.message);
  assert(version.ok, "agy-Version nicht freigegeben");
  let costUsd = 0;
  for (const [index, cwd] of [native, extra].entries()) {
    probeRoot = index === 0 ? native : external;
    const result = await createAgyEngine().run({ prompt: `/${name}`, model: "gemini-4-neon", cwd,
      streaming: true, timeoutMs: 45_000, abortKey: "agy-skills-live" });
    if (result.isError) console.error(JSON.stringify({ errorKind: result.errorKind, errorDetail: result.errorDetail,
      aborted: result.aborted, timedOut: result.timedOut, budgetStopped: result.budgetStopped,
      adapterMessage: result.text.replaceAll(key, "[verborgen]"), processes: procs.length }));
    assert(!result.isError, `${index === 0 ? "Native" : "Zusatzordner"}-Probe fehlgeschlagen`);
    assert.equal(result.text.trim(), `SKILL_PROBE_${markers[index]}`, "Skill-Marker fehlt oder ist falsch");
    assert(result.costUsd !== undefined, "Kostenbeleg fehlt");
    costUsd += result.costUsd;
    console.log(JSON.stringify({ mechanism: index === 0 ? "native" : "add-dir-symlink", recognized: true, applied: true, costUsd: result.costUsd }));
  }
  assert.equal(folders.length, 1); assert(folders.every(path => !existsSync(path)));
  console.log(JSON.stringify({ version: "1.5.18", turns: 2, costUsd, cleanup: "ok" }));
} catch (error) {
  console.error(error instanceof assert.AssertionError ? error.message.split("\n")[0] : "Skill-Integration fehlgeschlagen.");
  process.exitCode = 1;
} finally {
  abortEngineCalls("agy-skills-live");
  for (const proc of procs) signalTree(proc, "SIGKILL");
  await waitForEngineExit(procs, 5_000);
  assert.deepEqual(globalState(realHome), before, "Echter .gemini-Baum verändert");
  assert.equal(createHash("sha256").update(readFileSync(executable)).digest("hex"), binaryHash, "Programm während der Probe verändert");
  console.log(JSON.stringify({ globalHashes: "unverändert", authMetadataOnly: before.metadataOnly }));
  chmodSync(bin, 0o700);
  if (procs.every(proc => !hostPlatform.groupAlive(proc.pid))) rmSync(dir, { recursive: true, force: true });
  setAgyRuntimeForTests(null); setAgyMcpInputsForTests(null);
}
