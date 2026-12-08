/** Eigene Chat-MCP-Liste; niemals Kontoeinstellungen ändern oder Platzhalter selbst ersetzen. */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { z } from "zod";

const strings = z.record(z.string());
const stdio = z.object({
  type: z.literal("stdio").optional(), command: z.string().min(1),
  args: z.array(z.string()).optional(), env: strings.optional(),
}).strict();
const remote = z.object({
  type: z.enum(["http", "sse"]), url: z.string().min(1), headers: strings.optional(),
}).strict();
const configSchema = z.object({ mcpServers: z.record(z.union([stdio, remote])).optional() }).strict();
export type ClaudeMcpServers = NonNullable<z.infer<typeof configSchema>["mcpServers"]>;

let warned = false;

/** Fehlende Liste erhält den alten Weg; unlesbare oder ungültige Datei sperrt MCP vorsichtig ganz. */
export function readClaudeChatMcp(cwd = process.cwd()): ClaudeMcpServers | undefined {
  try {
    return configSchema.parse(JSON.parse(readFileSync(join(cwd, "config", "claude-chat.json"), "utf8"))).mcpServers;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    if (!warned) {
      warned = true;
      console.warn("[Claude MCP] config/claude-chat.json nicht lesbar oder ungültig; Chat startet ohne MCP-Server.");
    }
    return {};
  }
}

/**
 * Nur der Dateipfad steht im argv. Jede Liste bekommt eine eigene private
 * Datei unter data/, auch bei parallelen Turns. Aufräumen in jedem Ausgang.
 */
export async function withClaudeMcpConfig<T>(servers: ClaudeMcpServers | undefined, cwd: string, run: (args: string[]) => Promise<T>): Promise<T> {
  if (servers === undefined) return run([]);
  if (!Object.keys(servers).length) return run(["--strict-mcp-config"]);
  const data = resolve(cwd, "data");
  mkdirSync(data, { recursive: true });
  const dir = mkdtempSync(join(data, "claude-mcp-"));
  try {
    const file = join(dir, "mcp.json");
    writeFileSync(file, JSON.stringify({ mcpServers: servers }), { mode: 0o600, flag: "wx" });
    return await run(["--strict-mcp-config", "--mcp-config", file]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
