import { afterEach, beforeEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { agyEnv, captureAgyStartContext } from "../src/lib/engines/agy";
import { applyAgyMcpEnv, planAgyMcp, prepareAgyMcp } from "../src/lib/engines/agy-mcp";
import { agyMcpChildEnv, agyMcpEnvVar } from "../src/lib/engines/agy-mcp-starter";
import { isProtectedSubprocessVar } from "../src/lib/subprocess-env";
import { agyMcpScene, MODEL_MARK } from "./agy-mcp-fixture";

let scene: ReturnType<typeof agyMcpScene>;
beforeEach(() => { scene = agyMcpScene(); });
afterEach(() => scene.restore());
const childScript = new URL("./fixtures/agy-mcp-server.ts", import.meta.url).pathname;
const forbidden = ["GEMINI_API_KEY", "gemini_api_key", "AGY_AUTH", "AGY_ACCOUNT_TOKEN", "AGY_NEUER_SCHALTER", "TYBO_AGY_MCP_FREMD_WERT",
  "HOME", "PATH", "TMPDIR", "LANG", "NODE_OPTIONS", "BUN_OPTIONS", "DYLD_INSERT_LIBRARIES", "LD_PRELOAD", "WEB_PASSWORD", "TYBO_CHAT_ID", "TYBO_SUBPROCESS_ENV_ALLOW"];

for (const mode of ["apiKey", "account"] as const) for (const allow of [false, true]) {
  test(`${mode}, allgemeine Freigabe=${allow}: echter MCP-Prozess erhält ausschließlich Mindestbasis und eigene Werkzeugwerte`, async () => {
    Object.assign(scene.env, { AGY_AUTH: mode, AGY_ACCOUNT_TOKEN: "synthetisches-kontotoken", AGY_NEUER_SCHALTER: "nicht-vererben",
      OTHER_SECRET: "synthetischer-fremdwert", UNRELATED: "auch-kein-geheimnis-wird-nicht-geerbt",
      ...(allow ? { TYBO_SUBPROCESS_ENV_ALLOW: "GEMINI_API_KEY,AGY_ACCOUNT_TOKEN,OTHER_SECRET,TYBO_AGY_MCP_FREMD_WERT" } : {}),
      TYBO_AGY_MCP_FREMD_WERT: "synthetische-praefix-injektion" });
    const servers = ["a-b", "a_b", "A_b"];
    scene.sources(Object.fromEntries(servers.map((name, i) => [name, { command: process.execPath,
      args: ["--no-env-file", childScript, "--once"], env: {
        PROBE_OUTPUT: join(scene.dir, `${name}.json`), PROBE_DUMP: "synthetic", SHARED_VALUE: `werkzeug-${i}-markierung`,
        [`TOOL_${i}_TOKEN`]: `eigener-token-${i}-markierung`,
      } }])));
    // Auch der Starter selbst darf Buns automatische .env-Lektüre nicht einschalten.
    scene.file(join(scene.cwd, ".env"), "INJECTED_SECRET=synthetische-datei-injektion\n");
    const plan = scene.plan();
    expect(plan.passed).toHaveLength(3); expect(plan.skipped).toEqual([]);
    const context = captureAgyStartContext({ cwd: scene.cwd }, scene.env);
    expect(context.env.GEMINI_API_KEY).toBeUndefined();
    expect(Object.keys(context.env).some(name => name.startsWith("TYBO_AGY_MCP_"))).toBe(false);
    const env = agyEnv(context, plan);
    if (mode === "apiKey") expect(env.GEMINI_API_KEY).toBe(MODEL_MARK);
    else expect(env.GEMINI_API_KEY).toBeUndefined();
    const prepared = prepareAgyMcp(plan);
    try {
      const config = readFileSync(join(prepared.directory!, ".agents", "mcp_config.json"), "utf8");
      for (const value of [MODEL_MARK, ...plan.secretValues]) expect(config).not.toContain(value);
      for (const [i, name] of servers.entries()) {
        const server = plan.servers[name];
        expect(server.command).toBe(process.execPath); expect(server.args[0]).toBe("--no-env-file");
        expect(server.args[1].startsWith("/")).toBe(true);
        const proc = Bun.spawn([server.command, ...server.args], { env, cwd: scene.cwd, stdout: "pipe", stderr: "pipe" });
        expect(await proc.exited).toBe(0);
        const child = JSON.parse(readFileSync(join(scene.dir, `${name}.json`), "utf8")).env;
        expect(child).toEqual({ HOME: scene.home, PATH: scene.env.PATH, LANG: "C", TMPDIR: scene.dir,
          PROBE_OUTPUT: join(scene.dir, `${name}.json`), PROBE_DUMP: "synthetic", SHARED_VALUE: `werkzeug-${i}-markierung`,
          [`TOOL_${i}_TOKEN`]: `eigener-token-${i}-markierung` });
        for (const value of [MODEL_MARK, "synthetisches-kontotoken", "synthetischer-fremdwert", "synthetische-praefix-injektion", "synthetische-datei-injektion"]) {
          expect(JSON.stringify(child)).not.toContain(value);
        }
      }
    } finally { prepared.cleanup(); }
  });
}

test("geschützte Namen, Referenzen, direkte und umbenannte Schlüsselwerte bleiben vor dem Starter gesperrt", () => {
  scene.env.AGY_ACCOUNT_TOKEN = "synthetisches-kontotoken";
  scene.env.KEY_ALIAS = MODEL_MARK;
  for (const name of forbidden) {
    scene.sources({ probe: { command: process.execPath, env: { [name]: "synthetischer-wert" } } });
    const plan = scene.plan();
    expect(plan.passed).toEqual([]); expect(plan.skipped[0].reason).toBe("reserved_env");
    expect(plan.env).toEqual({});
  }
  for (const value of ["${GEMINI_API_KEY}", "$GEMINI_API_KEY", "${GEMINI_API_KEY:-ersatz}", "${AGY_ACCOUNT_TOKEN}",
    "${AGY_NEUER_SCHALTER}", "${TYBO_AGY_MCP_FREMD_WERT}", "${KEY_ALIAS}", MODEL_MARK, `Bearer ${MODEL_MARK}`, "synthetisches-kontotoken"]) {
    scene.sources({ probe: { command: process.execPath, env: { X: value } } });
    const plan = scene.plan();
    expect(plan.skipped[0].reason).toBe("reserved_env"); expect(plan.passed).toEqual([]);
    expect(JSON.stringify(plan)).not.toContain(MODEL_MARK);
  }
  scene.env.GEMINI_API_KEY = ` ${MODEL_MARK} `;
  scene.sources({ probe: { command: process.execPath, env: { X: MODEL_MARK } } });
  expect(scene.plan().skipped[0].reason).toBe("reserved_env");
});

test("Anwenden prüft handgebaute Pläne und Umgebungswerte erneut vor withAgyAuth", () => {
  scene.sources({ probe: { command: process.execPath, env: { VALUE: "erlaubter-werkzeugwert" } } });
  const original = scene.plan();
  for (const mode of ["apiKey", "account"]) {
    const context = captureAgyStartContext({ cwd: scene.cwd }, { ...scene.env, AGY_AUTH: mode });
    for (const value of [MODEL_MARK, `Bearer ${MODEL_MARK}`, "steuerzeichen\n"]) {
      const plan = structuredClone(original); plan.env[agyMcpEnvVar("probe", "VALUE")] = value;
      expect(() => agyEnv(context, plan)).toThrow("agy: Ungültige MCP-Umgebung.");
    }
    for (const name of forbidden) {
      const plan = structuredClone(original);
      plan.servers.probe.args[3] = name;
      plan.env = { [agyMcpEnvVar("probe", name)]: "synthetischer-wert" };
      expect(() => agyEnv(context, plan)).toThrow("agy: Ungültige MCP-Umgebung.");
    }
  }
  for (const key of ["VALUE", "TYBO_AGY_MCP_FREMD_WERT", "GEMINI_API_KEY"]) {
    const plan = structuredClone(original); plan.env[key] = "fremder-wert";
    expect(() => applyAgyMcpEnv({}, plan)).toThrow("agy: Ungültige MCP-Umgebung.");
  }
  const missing = structuredClone(original); missing.env = {};
  expect(() => applyAgyMcpEnv({}, missing)).toThrow("agy: Ungültige MCP-Umgebung.");
  expect(() => applyAgyMcpEnv({ TYBO_AGY_MCP_FREMD_WERT: "alt" }, original)).toThrow("agy: Ungültige MCP-Umgebung.");
  expect(isProtectedSubprocessVar("TYBO_AGY_MCP_PROBE_VALUE", "codex")).toBe(true);
});

test("Starterfehler enthalten weder Variablenwerte noch fehlerhafte Argumente", async () => {
  scene.sources({ probe: { command: process.execPath, env: { VALUE: "synthetischer-geheimwert" } } });
  const plan = scene.plan();
  const env = agyEnv(captureAgyStartContext({ cwd: scene.cwd }, scene.env), plan);
  for (const args of [
    plan.servers.probe.args.map(arg => arg === "VALUE" ? "GEMINI_API_KEY" : arg),
    [...plan.servers.probe.args.slice(0, -1), join(scene.dir, "nicht-vorhanden-synthetischer-geheimwert")],
  ]) {
    const proc = Bun.spawn([process.execPath, ...args], { env, cwd: scene.cwd, stdout: "pipe", stderr: "pipe" });
    expect(await proc.exited).toBe(1);
    expect(await new Response(proc.stdout).text()).toBe("");
    expect(await new Response(proc.stderr).text()).toBe("agy: Ungültiger MCP-Startvertrag.\n");
  }
});

test("aufgelöster Programmpfad wird erneut auf Geheimnisse geprüft", () => {
  const plan = planAgyMcp({ cwd: scene.cwd, sources: [{ name: "probe", source: "tybo", config: { command: "programm" } }],
    own: { names: new Set(), readable: true }, baseEnv: {}, parentEnv: scene.env, settings: {}, sandbox: "full", lookup: () => undefined,
    knownSecrets: [MODEL_MARK], resolveCommand: () => `/tmp/${MODEL_MARK}/programm` });
  expect(plan.passed).toEqual([]); expect(plan.skipped[0].reason).toBe("secret_in_command");
  expect(JSON.stringify(plan)).not.toContain(MODEL_MARK);
});

test("Variablennamen wie __proto__ behalten ihre Bedeutung als Umgebungsname", () => {
  expect(Object.hasOwn(agyMcpChildEnv("probe", ["__proto__"], { [agyMcpEnvVar("probe", "__proto__")]: "wert" }), "__proto__")).toBe(true);
});
