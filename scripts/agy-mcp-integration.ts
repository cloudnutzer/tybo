/** Freiwillige M15-10-Probe mit agy 1.5.18 unter macOS, niemals Bestandteil von check. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// Der Schalter erlaubt drei kostenpflichtige Schlüssel-Turns. Kein Kontologin als Ersatz.
if (!process.argv.includes("--live")) {
  console.log("Nicht gestartet. --live gibt drei Schlüssel-Turns mit Resume und Stop frei (nur macOS, agy 1.5.18).");
  process.exit(0);
}
if (process.platform !== "darwin" || !process.env.GEMINI_API_KEY?.trim()) {
  console.error("Nicht gestartet: macOS und GEMINI_API_KEY in der Prozessumgebung sind erforderlich.");
  process.exit(2);
}

const { createAgyEngine, createDefaultAgyAdapter, setAgyRuntimeForTests, checkAgyVersion } = await import("../src/lib/engines/agy");
const { setAgyMcpInputsForTests, setAgyMcpReaderForTests } = await import("../src/lib/engines/agy-mcp");
const { abortEngineCalls, waitForEngineExit } = await import("../src/lib/engines/calls");
const { hostPlatform, signalTree } = await import("../src/lib/engines/platform");
const { setSettingsPath } = await import("../src/lib/settings");
type EngineProc = import("../src/lib/engines/calls").EngineProc;
type EngineResult = import("../src/lib/engines/types").EngineResult;

/** Nur die beiden dokumentierten globalen Konfigurationen, niemals Token-Dateien. */
function globalState(home: string) {
  const files = [join(home, ".gemini", "config", "mcp_config.json"), join(home, ".gemini", "antigravity-cli", "settings.json")];
  return files.map(path => {
    const parent = join(path, "..");
    return { files: existsSync(parent) ? readdirSync(parent).sort() : null,
      hash: existsSync(path) ? createHash("sha256").update(readFileSync(path)).digest("hex") : null };
  });
}
const realHome = process.env.HOME!;
const before = globalState(realHome);
const dir = mkdtempSync("/tmp/tybo-agy-mcp-live-"); chmodSync(dir, 0o700);
const cwd = join(dir, "project"), home = join(dir, "home");
mkdirSync(cwd); mkdirSync(home);
const server = join(dir, "mcp-server.ts");
copyFileSync(new URL("../tests/fixtures/agy-mcp-server.ts", import.meta.url), server);
const key = process.env.GEMINI_API_KEY;
const executable = process.env.TYBO_AGY_PATH || Bun.which("agy") || "";
const source = { HOME: home, PATH: process.env.PATH ?? "/usr/bin:/bin", LANG: "C", TMPDIR: dir,
  AGY_AUTH: "apiKey", GEMINI_API_KEY: key, TYBO_AGY_PATH: executable, DAILY_API_BUDGET: "2" };
process.env.BUDGET_DB_PATH = join(dir, "budget.sqlite");
process.env.TMPDIR = dir;
setSettingsPath(join(dir, "settings.json"));
writeFileSync(join(dir, "settings.json"), JSON.stringify({ engine: { agy: { budget: { dailyUsd: 2, runUsd: 0.5 } } } }));
setAgyMcpInputsForTests({ parentEnv: () => source, projectRoot: () => cwd, settings: () => ({}),
  lookup: () => undefined, secrets: () => [key] });
setAgyMcpReaderForTests(path => {
  if (!path.startsWith(dir + "/")) throw Object.assign(new Error("fehlt"), { code: "ENOENT" });
  return readFileSync(path, "utf8");
});
const procs: EngineProc[] = [], runs: Promise<EngineResult>[] = [], folders: string[] = [];
const adapter = createDefaultAgyAdapter();
let sequence = 0, cleaned = 0;
let output = "";
const probePids = new Set<number>();
function processRows(ids: number[]): number[][] {
  const ps = Bun.spawnSync(["/bin/ps", "-o", "pid,pgid,ppid", "-p", ids.join(",")]);
  return ps.stdout.toString().trim().split("\n").slice(1).map(line => line.trim().split(/\s+/).map(Number));
}
function rememberProbe() {
  if (!existsSync(output)) return;
  const data = JSON.parse(readFileSync(output, "utf8"));
  probePids.add(data.pid); probePids.add(data.starter);
}
setAgyRuntimeForTests({
  spawn: ((options: Parameters<typeof Bun.spawn>[0]) => { const proc = Bun.spawn(options); procs.push(proc); return proc; }) as typeof Bun.spawn,
  signal: signalTree, groupAlive: hostPlatform.groupAlive, waitForExit: (proc, ms) => waitForEngineExit([proc], ms),
  env: () => source, projectRoot: () => dir, readSecrets: () => [key], platform: "darwin", now: Date.now,
  setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: timer => clearTimeout(timer as ReturnType<typeof setTimeout>),
  setInterval: (fn, ms) => setInterval(fn, ms), clearInterval: timer => clearInterval(timer as ReturnType<typeof setInterval>),
  release: { apiKey: true, account: false },
  adapter: {
    ...adapter,
    prepare: async (request, env) => {
      output = join(dir, `probe-${++sequence}.json`);
      mkdirSync(join(cwd, "config"), { recursive: true });
      writeFileSync(join(cwd, "config", "mcp-servers.json"), JSON.stringify({ servers: { tybo_probe: {
        command: process.execPath, args: ["--no-env-file", server], env: { PROBE_OUTPUT: output },
      } } }));
      const launch = await adapter.prepare(request, env);
      folders.push(launch.args[launch.args.indexOf("--add-dir") + 1]);
      return { ...launch, cleanup: async () => {
          rememberProbe();
          assert(procs.every(proc => !hostPlatform.groupAlive(proc.pid)));
          assert.equal(processRows([...probePids]).length, 0, "MCP-Kind außerhalb der beendeten Gruppe");
          await launch.cleanup?.(); cleaned++;
        } };
    },
  },
});
const start = (prompt: string, previous?: EngineResult) => {
  const run = createAgyEngine().run({ prompt, model: "gemini-4-neon", cwd, streaming: true, timeoutMs: 45_000, abortKey: "agy-mcp-live",
    ...(previous ? { resumeSessionId: previous.sessionId, resumeSessionBinding: previous.sessionBinding } : {}) });
  runs.push(run); return run;
};
try {
  assert((await checkAgyVersion()).ok, "agy-Version nicht freigegeben");
  const first = await start("Rufe ausschließlich probe_echo des MCP-Servers tybo_probe auf. Antworte mit seinem Ergebnis. Keine anderen Werkzeuge.");
  assert(!first.isError && first.text.includes("MCP_PROBE_OK_854"), "Erster MCP-Turn fehlgeschlagen");
  assert(readFileSync(output + ".calls", "utf8").includes("probe_echo"));
  assert(!existsSync(folders[0]));
  const second = await start("Rufe erneut ausschließlich probe_echo des MCP-Servers tybo_probe auf und antworte mit seinem Ergebnis. Keine anderen Werkzeuge.", first);
  assert(!second.isError && second.text.includes("MCP_PROBE_OK_854"), "MCP-Resume fehlgeschlagen");
  assert.equal(second.sessionId, first.sessionId); assert.equal(second.sessionBinding, first.sessionBinding);
  assert.notEqual(folders[0], folders[1]); assert(!existsSync(folders[1]));
  assert(readFileSync(output + ".calls", "utf8").includes("probe_echo"));
  const stopped = start("Rufe ausschließlich probe_wait des MCP-Servers tybo_probe auf. Warte auf das Werkzeug, keine anderen Werkzeuge.", second);
  const stopOutput = join(dir, `probe-${sequence + 1}.json`);
  const until = Date.now() + 35_000;
  while (!existsSync(stopOutput + ".calls") && Date.now() < until) await Bun.sleep(20);
  assert(existsSync(stopOutput + ".calls"), "Wartendes MCP-Werkzeug nicht erreicht");
  assert(readFileSync(stopOutput + ".calls", "utf8").includes("probe_wait"));
  rememberProbe();
  const group = procs.at(-1)!.pid;
  const live = JSON.parse(readFileSync(stopOutput, "utf8"));
  const rows = processRows([group, live.starter, live.pid]);
  assert.equal(rows.length, 3); assert(rows.every(row => row[1] === group), "agy lagert MCP in eine eigene Gruppe aus");
  assert(!live.names.some((name: string) => name === "GEMINI_API_KEY" || name.startsWith("AGY_") || name.startsWith("TYBO_AGY_MCP_")));
  assert.equal(abortEngineCalls("agy-mcp-live"), 1);
  assert((await stopped).aborted); assert.equal(cleaned, 3); assert(folders.every(path => !existsSync(path)));
  console.log(JSON.stringify({ version: "1.5.18", turns: 3, resume: "ok", stop: "ok", cleanup: cleaned,
    costUsdCompleted: (first.costUsd ?? 0) + (second.costUsd ?? 0), stoppedCost: "Reservierung bleibt vorsorglich gebucht" }));
} catch (error) {
  // Nur eigene Prüftexte ausgeben, niemals agy-Ausgabe oder Konfigurationsinhalte.
  console.error(error instanceof assert.AssertionError ? error.message.split("\n")[0] : "MCP-Integration fehlgeschlagen.");
  process.exitCode = 1;
} finally {
  rememberProbe();
  abortEngineCalls("agy-mcp-live");
  for (const proc of procs) signalTree(proc, "SIGKILL");
  // Nur die aus dem eigenen Testserver stammenden Kinder, falls agy Gruppen ausgelagert hat.
  for (const [pid] of processRows([...probePids])) { try { process.kill(pid, "SIGKILL"); } catch { /* Bereits beendet. */ } }
  await waitForEngineExit(procs, 5_000);
  await Promise.allSettled(runs);
  assert.deepEqual(globalState(realHome), before, "Globale Konfiguration verändert");
  console.log("Globale Konfiguration: Bestand und Hashes unverändert.");
  if (procs.every(proc => !hostPlatform.groupAlive(proc.pid)) && processRows([...probePids]).length === 0) {
    rmSync(dir, { recursive: true, force: true });
  }
  setAgyRuntimeForTests(null); setAgyMcpInputsForTests(null); setAgyMcpReaderForTests(null);
}
