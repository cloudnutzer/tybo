/** Lokaler MCP-Testserver: synthetische Ausgabe, Echo und bis zum Stop wartendes Werkzeug. */
import { appendFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";

const output = process.env.PROBE_OUTPUT!;
const dump = process.env.PROBE_DUMP === "synthetic";
writeFileSync(output, JSON.stringify({ pid: process.pid, starter: process.ppid,
  names: Object.keys(process.env).sort(), ...(dump ? { env: process.env } : {}) }));
if (process.argv.includes("--once")) process.exit(0);
const send = (id: unknown, result: object) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\n");
// Auch ein fehlerhafter Test darf keinen dauerhaften Prozess zurücklassen.
const watchdog = setTimeout(() => process.exit(2), 120_000);
const lines = createInterface({ input: process.stdin });
for await (const line of lines) {
  const message = JSON.parse(line);
  if (message.method === "initialize") send(message.id, { protocolVersion: message.params.protocolVersion,
    capabilities: { tools: {} }, serverInfo: { name: "synthetic-probe", version: "1.0.0" } });
  else if (message.method === "tools/list") send(message.id, { tools: [
    { name: "probe_echo", description: "Gibt die feste Testmarkierung zurück.", inputSchema: { type: "object", properties: {} } },
    { name: "probe_wait", description: "Wartet bis zum Abbruch des Tests.", inputSchema: { type: "object", properties: {} } },
  ] });
  else if (message.method === "tools/call") {
    const name = message.params.name;
    appendFileSync(`${output}.calls`, `${name}\n`);
    if (name === "probe_echo") send(message.id, { content: [{ type: "text", text: "MCP_PROBE_OK_854" }] });
    else if (name === "probe_wait") await new Promise<void>(resolve => setTimeout(resolve, 100_000));
  } else if (message.id !== undefined) send(message.id, {});
}
clearTimeout(watchdog);
