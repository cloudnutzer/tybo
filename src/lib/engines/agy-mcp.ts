/** Lokale MCP-Brücke je agy-Lauf. Keine globale Änderung und keine Modellstartfreigabe. */
import { accessSync, chmodSync, constants, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { optionalCredential } from "../credentials";
import { projectSecrets } from "../jobs/mask";
import { getSettings, type AgyMcpSettings } from "../settings";
import { applyCodexMcpEnv, mcpEntryReason, orderedMcpEntries, planMcpServer, readCodexMcpSources, safeMcpName,
  type CodexMcpInput, type CodexMcpReaders, type CodexMcpSkipReason, type CodexMcpSource, type CodexOwnMcpNames, type CurrentInputs } from "./codex-mcp";
import { AGY_MCP_PREFIX, agyMcpEnvVar, parseAgyMcpStarterArgs } from "./agy-mcp-starter";
import { NAME } from "./codex-skills";
import type { AgySkillsPlan } from "./agy-skills";

export type AgyMcpSkipReason = Exclude<CodexMcpSkipReason, "codex_config_unreadable"> |
  "agy_config_unreadable" | "own" | "server_disabled" | "http_unproven" | "command_missing";
export interface AgyMcpPlan {
  passed: { name: string; kind: "stdio"; source: CodexMcpSource }[];
  own: string[];
  skipped: { name: string; source: CodexMcpSource; reason: AgyMcpSkipReason }[];
  state: "ok" | "unknown";
  servers: Record<string, { command: string; args: string[] }>;
  env: Record<string, string>;
  secretValues: string[];
}
export interface AgyMcpInput extends Omit<CodexMcpInput, "settings"> {
  cwd: string;
  settings: AgyMcpSettings;
  resolveCommand?: (command: string) => string | undefined;
}
const STARTER = fileURLToPath(new URL("./agy-mcp-starter.ts", import.meta.url));
const STARTER_ARGS = ["--no-env-file", STARTER];
const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
const defaultReader = (path: string) => readFileSync(path, "utf8");
let readFile = defaultReader;

export function setAgyMcpReaderForTests(reader: typeof defaultReader | null): void { readFile = reader ?? defaultReader; }

/** Dokumentierte Orte aus A04. Vorsorglich auch Eltern oberhalb der Repository-Grenze reservieren. */
export function agyNativeMcpPaths(home: string, cwd: string): string[] {
  const paths = new Set<string>();
  if (home) paths.add(join(home, ".gemini", "config", "mcp_config.json"));
  for (let dir = resolve(cwd);;) {
    for (const folder of [".agents", ".agent", "_agents", "_agent"]) paths.add(join(dir, folder, "mcp_config.json"));
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return [...paths];
}

/** Nur Servernamen; niemals Anmeldetokens oder Parserinhalte weiterreichen. */
export function readAgyOwnMcpNames(home: string, cwd: string, readers: CodexMcpReaders = {}): CodexOwnMcpNames {
  const names = new Set<string>();
  let readable = !!home && isAbsolute(home) && isAbsolute(cwd);
  for (const path of agyNativeMcpPaths(home, cwd)) {
    try {
      const data = readers.json ? readers.json(path) : record(JSON.parse((readers.text ?? readFile)(path)));
      if (data === undefined && readers.json) continue;
      if (!data || (data.mcpServers !== undefined && !record(data.mcpServers))) { readable = false; readers.onError?.(path); continue; }
      for (const [name, server] of Object.entries(record(data.mcpServers) ?? {})) {
        names.add(name);
        if (!record(server)) { readable = false; readers.onError?.(path); }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") { readable = false; readers.onError?.(path, error); }
    }
  }
  return { names, readable };
}

/** Auflösen ohne Shell, ohne Installation und ohne Rückfall auf das PATH des Bots. */
export function resolveAgyMcpCommand(command: string, cwd: string, path: string): string | undefined {
  try {
    const candidate = isAbsolute(command) ? command : command.includes("/") ? resolve(cwd, command)
      : Bun.which(command, { PATH: path, cwd });
    if (!candidate || !isAbsolute(candidate) || !statSync(candidate).isFile()) return;
    accessSync(candidate, constants.X_OK);
    return candidate;
  } catch { return undefined; }
}

export function planAgyMcp(input: AgyMcpInput): AgyMcpPlan {
  const plan: AgyMcpPlan = { passed: [], own: [...input.own.names].map(safeMcpName), skipped: [],
    state: input.own.readable ? "ok" : "unknown", servers: {}, env: {}, secretValues: [] };
  const servers = new Map<string, AgyMcpPlan["servers"][string]>();
  const env = new Map<string, string>();
  for (const entry of orderedMcpEntries(input.sources)) {
    const skip = (reason: AgyMcpSkipReason) => plan.skipped.push({ name: safeMcpName(entry.name), source: entry.source, reason });
    const reason = mcpEntryReason(entry, input);
    if (reason) { skip(reason === "codex_config_unreadable" ? "agy_config_unreadable" : reason); continue; }
    const raw = record(entry.config);
    if (raw && ["disabled", "enabled"].some(key => raw[key] !== undefined && typeof raw[key] !== "boolean")) {
      skip("invalid_value"); continue;
    }
    if (raw?.disabled === true || raw?.enabled === false) { skip("server_disabled"); continue; }
    // Auch öffentliche HTTP-Server können einen OAuth-Browserflow auslösen (A04).
    if (raw && (raw.type === "http" || raw.type === "sse" || "url" in raw || "serverUrl" in raw || "httpUrl" in raw)) {
      skip("http_unproven"); continue;
    }
    // Keine unbekannten Freigaben, Arbeitsordner oder Werkzeugbeschränkungen still verlieren.
    if (raw && Object.keys(raw).some(key => !["type", "command", "args", "env", "disabled", "enabled"].includes(key))) {
      skip("invalid_value"); continue;
    }
    const candidate = planMcpServer(entry, input, "agy");
    if (typeof candidate === "string") { skip(candidate === "codex_config_unreadable" ? "agy_config_unreadable" : candidate); continue; }
    if (!candidate.local) { skip("http_unproven"); continue; }
    const command = input.resolveCommand ? input.resolveCommand(candidate.local.command)
      : resolveAgyMcpCommand(candidate.local.command, input.cwd, input.baseEnv.PATH ?? "");
    if (!command || !isAbsolute(command)) { skip("command_missing"); continue; }
    // Auch die Auflösung über PATH darf kein Geheimnis in den gespeicherten Programmpfad bringen.
    const resolved = planMcpServer({ ...entry, config: { command } }, input, "agy");
    if (typeof resolved === "string") { skip(resolved === "codex_config_unreadable" ? "agy_config_unreadable" : resolved); continue; }
    const names = [...candidate.env.keys()].sort();
    servers.set(entry.name, { command: process.execPath,
      args: [...STARTER_ARGS, entry.name, ...names, "--", command, ...candidate.local.args] });
    for (const [name, value] of candidate.env) env.set(agyMcpEnvVar(entry.name, name), value);
    plan.passed.push({ name: entry.name, kind: "stdio", source: entry.source });
  }
  plan.servers = Object.fromEntries(servers);
  plan.env = Object.fromEntries(env);
  plan.secretValues = [...env.values()];
  return plan;
}

/** Zweite Grenze: nur belegte Variablennamen genau dieses Servers dürfen aus dem Plan kommen. */
export function applyAgyMcpEnv(baseEnv: Record<string, string>, plan: AgyMcpPlan,
  parentEnv: CodexMcpInput["parentEnv"] = baseEnv): Record<string, string> {
  const invalid = () => { throw new Error("agy: Ungültige MCP-Umgebung."); };
  if (Object.keys(baseEnv).some(name => name.toUpperCase().startsWith(AGY_MCP_PREFIX))) invalid();
  const expected = new Set<string>();
  if (new Set(plan.passed.map(entry => entry.name)).size !== plan.passed.length
    || Object.keys(plan.servers).length !== plan.passed.length) invalid();
  try {
    for (const entry of plan.passed) {
      const config = plan.servers[entry.name];
      if (!config || config.command !== process.execPath || !STARTER_ARGS.every((arg, i) => config.args[i] === arg)) invalid();
      const { server, names } = parseAgyMcpStarterArgs(config.args.slice(STARTER_ARGS.length));
      if (server !== entry.name || entry.kind !== "stdio") invalid();
      const plain: Record<string, string> = Object.fromEntries(names.map(name => {
        const prefixed = agyMcpEnvVar(server, name);
        expected.add(prefixed);
        return [name, plan.env[prefixed]];
      }));
      applyCodexMcpEnv({}, { passed: [], own: [], skipped: [], args: [], env: plain, secretValues: [] }, "agy", parentEnv);
    }
    if (Object.keys(plan.env).length !== expected.size || Object.keys(plan.env).some(name => !expected.has(name))) invalid();
  } catch { invalid(); }
  return { ...baseEnv, ...plan.env };
}

/** Ausschließlich der Besitzer dieses Laufplans darf nach bestätigtem Prozessende aufräumen. */
export function prepareAgyMcp(plan: AgyMcpPlan, skills?: Pick<AgySkillsPlan, "links">): { args: string[]; directory?: string; cleanup: () => void } {
  // Vor dem ersten Schreiben auch handgebaute oder veränderte Pläne zurückweisen.
  applyAgyMcpEnv({}, plan);
  const links = skills?.links ?? [];
  if (links.some(link => !NAME.test(link.name) || !isAbsolute(link.target))
    || new Set(links.map(link => link.name.toLowerCase())).size !== links.length) throw new Error("agy: Ungültige Skill-Verweise.");
  if (!plan.passed.length && !links.length) return { args: [], cleanup: () => {} };
  const directory = mkdtempSync(join(tmpdir(), "tybo-agy-mcp-"));
  let cleaned = false;
  const cleanup = () => { if (!cleaned) { rmSync(directory, { recursive: true, force: true }); cleaned = true; } };
  try {
    chmodSync(directory, 0o700);
    mkdirSync(join(directory, ".agents"), { mode: 0o700 });
    if (plan.passed.length) {
      writeFileSync(join(directory, ".agents", "mcp_config.json"), JSON.stringify({ mcpServers: plan.servers }), { flag: "wx", mode: 0o600 });
    }
    if (links.length) {
      const dest = join(directory, ".agents", "skills");
      mkdirSync(dest, { mode: 0o700 });
      for (const link of links) symlinkSync(link.target, join(dest, link.name), "dir");
    }
    return { args: ["--add-dir", directory], directory, cleanup };
  } catch { cleanup(); throw new Error("agy: Temporäre Laufdateien konnten nicht erstellt werden."); }
}

export interface AgyMcpInputs extends Omit<CurrentInputs, "settings"> { settings: () => AgyMcpSettings }
const defaultInputs: AgyMcpInputs = {
  parentEnv: () => process.env, projectRoot: () => process.env.GO_PROJECT_ROOT || process.cwd(),
  settings: () => getSettings().engine?.agy?.mcp ?? {}, lookup: optionalCredential, secrets: projectSecrets,
};
let currentInputs = defaultInputs;
export function setAgyMcpInputsForTests(inputs: AgyMcpInputs | null): void { currentInputs = inputs ?? defaultInputs; }

/** Momentaufnahme des Aufrufers; Tests ersetzen zusätzlich Leser und Credential-Quellen vollständig. */
export function currentAgyMcpPlan(input: { cwd: string; baseEnv: Record<string, string>; sandbox: CodexMcpInput["sandbox"];
  parentEnv?: CodexMcpInput["parentEnv"]; context?: AgyMcpInputs }, readers: CodexMcpReaders = {}): AgyMcpPlan {
  const inputs = input.context ?? currentInputs;
  const parentEnv = input.parentEnv ?? inputs.parentEnv();
  const root = inputs.projectRoot();
  const home = input.baseEnv.HOME ?? parentEnv.HOME ?? "";
  const io = { ...readers, text: readers.text ?? readFile };
  return planAgyMcp({ ...input, parentEnv, settings: inputs.settings(), lookup: inputs.lookup, knownSecrets: inputs.secrets(root, parentEnv),
    sources: readCodexMcpSources({ projectFile: join(root, "config", "mcp-servers.json"), extraFile: parentEnv.MCP_CONFIG_PATH || undefined,
      cwd: input.cwd, home }, io), own: readAgyOwnMcpNames(home, input.cwd, io) });
}
