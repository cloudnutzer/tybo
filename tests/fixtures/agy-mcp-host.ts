/** agy-Attrappe mit echten MCP-Kindern; liest ausschließlich den neuen --add-dir-Ordner. */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const args = process.argv.slice(2);
const directory = args[args.indexOf("--add-dir") + 1];
const resume = args.indexOf("--conversation");
const sessionId = resume < 0 ? randomUUID() : args[resume + 1];
const input = await Bun.stdin.text();
const message = JSON.parse(input);
if (message.event !== "user" || typeof message.message?.content !== "string") throw new Error("Ungültige stream-json-Eingabe");
const prompt: string = message.message.content;
const config = JSON.parse(readFileSync(join(directory, ".agents", "mcp_config.json"), "utf8"));
const send = (value: object) => process.stdout.write(JSON.stringify(value) + "\n");
send({ event: "init", conversation_id: sessionId });
for (const server of Object.values(config.mcpServers) as { command: string; args: string[] }[]) {
  // Absichtlich die vollständige Modellumgebung vererben: die Grenze liegt im echten Starter.
  const proc = Bun.spawn([server.command, ...server.args], { env: process.env, stdin: "pipe", stdout: "pipe", stderr: "inherit" });
  const reader = proc.stdout.getReader();
  proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05" } }) + "\n");
  await reader.read();
  proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: prompt.includes("probe_wait") ? "probe_wait" : "probe_echo" } }) + "\n");
  const response = await reader.read();
  if (!response.value || !new TextDecoder().decode(response.value).includes("MCP_PROBE_OK_854")) process.exit(1);
  await proc.stdin.end();
  await proc.exited;
}
send({ event: "result", result: { conversation_id: sessionId, status: "SUCCESS", response: "MCP_PROBE_OK_854" } });
