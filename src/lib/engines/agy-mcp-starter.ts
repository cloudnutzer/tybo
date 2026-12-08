/** Startet genau einen lokalen MCP-Server mit neu aufgebauter Umgebung. Kein Bot-Import. */
import { isAbsolute } from "node:path";
import { CODEX_MCP_NAME_PATTERN } from "../settings";
import { isProtectedSubprocessVar } from "../subprocess-env";

export const AGY_MCP_PREFIX = "TYBO_AGY_MCP_";
export const AGY_MCP_BASE = ["PATH", "HOME", "LANG", "TMPDIR"] as const;
const VARIABLE = /^[A-Za-z_][A-Za-z0-9_]*(?![\s\S])/;
const CONTROL = /[\u0000-\u001f\u007f]/;
const INVALID = "agy: Ungültiger MCP-Startvertrag.";

/** Hex bewahrt Großschreibung und unterscheidet insbesondere a-b von a_b. */
export function agyMcpEnvVar(server: string, name: string): string {
  return `${AGY_MCP_PREFIX}${Buffer.from(server, "utf8").toString("hex")}_${name}`;
}

export function agyMcpVariableAllowed(name: string): boolean {
  return VARIABLE.test(name) && !isProtectedSubprocessVar(name, "agy") && !name.startsWith("TYBO_MCP_");
}

/** Vor -- stehen ausschließlich der Servername und Variablennamen, niemals ihre Werte. */
export function parseAgyMcpStarterArgs(args: readonly string[]): { server: string; names: string[]; cmd: string[] } {
  const separator = args.indexOf("--");
  const server = args[0];
  const names = args.slice(1, separator);
  const cmd = args.slice(separator + 1);
  if (!CODEX_MCP_NAME_PATTERN.test(server ?? "") || separator < 1 || !cmd[0] || !isAbsolute(cmd[0])
    || cmd.some(value => CONTROL.test(value)) || names.some(name => !agyMcpVariableAllowed(name))
    || new Set(names).size !== names.length) throw new Error(INVALID);
  return { server, names, cmd };
}

export function agyMcpChildEnv(server: string, names: readonly string[], parent: Readonly<Record<string, string | undefined>>): Record<string, string> {
  if (!CODEX_MCP_NAME_PATTERN.test(server) || names.some(name => !agyMcpVariableAllowed(name))) throw new Error(INVALID);
  const env: Record<string, string> = Object.create(null);
  for (const name of AGY_MCP_BASE) if (parent[name] !== undefined) env[name] = parent[name]!;
  for (const name of names) {
    const value = parent[agyMcpEnvVar(server, name)];
    if (value === undefined || CONTROL.test(value)) throw new Error(INVALID);
    env[name] = value;
  }
  return env;
}

if (import.meta.main) {
  try {
    const { server, names, cmd } = parseAgyMcpStarterArgs(process.argv.slice(2));
    const env = agyMcpChildEnv(server, names, process.env);
    // Keine eigene Gruppe: signalTree muss agy, Starter und Server gemeinsam erreichen.
    const child = Bun.spawn(cmd, { env, stdin: "inherit", stdout: "inherit", stderr: "inherit", detached: false });
    const forward = (signal: "SIGINT" | "SIGTERM") => { try { child.kill(signal); } catch { /* Bereits beendet. */ } };
    process.on("SIGINT", () => forward("SIGINT"));
    process.on("SIGTERM", () => forward("SIGTERM"));
    process.exit(await child.exited);
  } catch {
    // Spawn- und Parserfehler können Umgebungswerte oder Argumente enthalten.
    console.error(INVALID);
    process.exit(1);
  }
}
