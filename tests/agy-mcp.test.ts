import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { checkAgyVersion, createAgyEngine, createDefaultAgyAdapter } from "../src/lib/engines/agy";
import { prepareAgyMcp } from "../src/lib/engines/agy-mcp";
import { createAgyStream } from "../src/lib/engines/agy-stream";
import { abortEngineCalls } from "../src/lib/engines/calls";
import { ag, installAgyFake, type AgyFake } from "./agy-fixture";
import { agyMcpScene } from "./agy-mcp-fixture";
import { until } from "./codex-fixture";

let scene: ReturnType<typeof agyMcpScene>;
let fake: AgyFake | undefined;
const cleanup: (() => void)[] = [];
beforeEach(() => { scene = agyMcpScene(); });
afterEach(() => { fake?.restore(); fake = undefined; cleanup.splice(0).forEach(fn => fn()); scene.restore(); });
const request = (abortKey: string) => ({ prompt: "Test", model: "gemini-4-neon", cwd: scene.cwd, streaming: true, timeoutMs: 60_000, abortKey });

test("zwei parallele Turns: eigener privater Zusatzordner, cwd unverändert, Bereinigung nur des beendeten Laufs", async () => {
  scene.sources({ probe: { command: process.execPath, args: ["--version"], env: { TOOL_VALUE: "synthetischer-werkzeugwert" } } });
  fake = installAgyFake({ env: scene.env, projectRoot: scene.cwd });
  fake.runtime.release = { apiKey: true, account: true };
  fake.runtime.adapter = createDefaultAgyAdapter();
  fake.next({ hang: true, events: [ag.init("lauf-eins")] });
  fake.next({ hang: true, events: [ag.init("lauf-zwei")] });
  const first = createAgyEngine().run(request("mcp-eins"));
  const second = createAgyEngine().run(request("mcp-zwei"));
  try {
    await until(() => fake!.modelSpawns.length === 2);
    const dirs = fake.modelSpawns.map(call => call.cmd[call.cmd.indexOf("--add-dir") + 1]);
    expect(dirs[0]).not.toBe(dirs[1]);
    for (const dir of dirs) {
      expect(dir.startsWith(scene.cwd)).toBe(false);
      expect(statSync(dir).mode & 0o777).toBe(0o700);
      expect(statSync(join(dir, ".agents")).mode & 0o777).toBe(0o700);
      const config = join(dir, ".agents", "mcp_config.json");
      expect(statSync(config).mode & 0o777).toBe(0o600);
      expect(readFileSync(config, "utf8")).not.toContain("synthetischer-werkzeugwert");
    }
    expect(fake.modelSpawns.every(call => call.cwd === scene.cwd)).toBe(true);
    abortEngineCalls("mcp-eins");
    expect(await first).toMatchObject({ aborted: true });
    expect(existsSync(dirs[0])).toBe(false);
    expect(existsSync(join(dirs[1], ".agents", "mcp_config.json"))).toBe(true);
    abortEngineCalls("mcp-zwei");
    expect(await second).toMatchObject({ aborted: true });
    expect(existsSync(dirs[1])).toBe(false);
  } finally {
    abortEngineCalls("mcp-eins"); abortEngineCalls("mcp-zwei");
    await Promise.allSettled([first, second]);
  }
});

test("fehlender Gruppen-Endnachweis lässt genau den eigenen Zusatzordner liegen", async () => {
  scene.sources({ probe: { command: process.execPath } });
  fake = installAgyFake({ env: scene.env, projectRoot: scene.cwd });
  fake.runtime.release = { apiKey: true, account: true };
  fake.runtime.adapter = { prepare: () => {
    const mcp = prepareAgyMcp(scene.plan()); cleanup.push(mcp.cleanup);
    return { ...mcp, env: {}, accounting: { auth: "apiKey", billing: "usage" } };
  }, createStream: createAgyStream };
  await checkAgyVersion();
  fake.runtime.waitForExit = async () => 1;
  fake.next({ events: ag.reply("Antwort") });
  expect(await createAgyEngine().run(request("mcp-endnachweis"))).toMatchObject({ aborted: true });
  const cmd = fake.command();
  expect(existsSync(join(cmd[cmd.indexOf("--add-dir") + 1], ".agents", "mcp_config.json"))).toBe(true);
});

test("Werkzeugwerte aus dem Laufplan werden auch ohne Eintrag in der allgemeinen Geheimnisquelle maskiert", async () => {
  const secret = "synthetischer-werkzeugwert-854";
  scene.sources({ probe: { command: process.execPath, env: { VALUE: secret } } });
  fake = installAgyFake({ env: scene.env, projectRoot: scene.cwd });
  fake.runtime.readSecrets = () => [];
  fake.runtime.release = { apiKey: true, account: true };
  fake.runtime.adapter = createDefaultAgyAdapter();
  fake.next({ hang: true, events: [ag.init("maskierung"), ag.tool("call_mcp_tool", { ServerName: secret, ToolName: "echo" })] });
  const progress: string[] = [];
  const running = createAgyEngine().run({ ...request("mcp-maskierung"), onToolStart: name => progress.push(name) });
  try {
    await until(() => progress.length > 0);
    abortEngineCalls("mcp-maskierung");
    const result = await running;
    expect(progress).toEqual(["Werkzeug: [verborgen]"]);
    expect(result.steps).toEqual([{ name: "Werkzeug: [verborgen]" }]);
    expect(JSON.stringify([progress, result.steps])).not.toContain(secret);
  } finally {
    abortEngineCalls("mcp-maskierung"); await running;
  }
});
