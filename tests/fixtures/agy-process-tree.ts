// Synthetischer agy-/MCP-/Shell-Baum für Issue #849, ohne Modell und ohne Bot.
import { appendFileSync, existsSync, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";

const [role, dir, mode] = process.argv.slice(2) as [string, string, string];
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => appendFileSync(join(dir, `${role}.signals`), `${signal}\n`));
}
writeFileSync(join(dir, `${role}.pid`), String(process.pid));
// Zusätzliche Absicherung der Testattrappe; afterEach räumt alle eigenen Gruppen auf.
setTimeout(() => process.exit(2), 25_000);
const script = import.meta.path;
const pipes = mode === "early" ? "ignore" : "inherit";
if (role === "root") {
  Bun.spawn([process.execPath, script, "mcp", dir, mode], { stdin: "ignore", stdout: pipes, stderr: pipes });
  for (let i = 0; i < 500 && !existsSync(join(dir, "leaf.pid")); i++) await Bun.sleep(10);
  if (!existsSync(join(dir, "leaf.pid"))) process.exit(2);
  const send = (value: object) => writeSync(1, JSON.stringify(value) + "\n");
  send({ event: "init", conversation_id: "agy-tree" });
  send({ event: "step_update", step_update: { conversation_id: "agy-tree", step_index: 1,
    state: "DONE", step_type: "agent_response", text_delta: "Teiltext" } });
  send({ event: "step_update", step_update: { conversation_id: "agy-tree", step_index: 2,
    state: "ACTIVE", step_type: "tool", tool_name: "run_command",
    tool_info: { name: "run_command", parameters: { CommandLine: "synthetischer Prozessbaum" } } } });
  // Mehr als die übliche Pipe-Kapazität. Beide Leser müssen unabhängig arbeiten.
  writeSync(2, "Diagnose\n".repeat(16_384));
  writeFileSync(join(dir, "ready"), "bereit");
  if (mode === "early" || mode === "pipes") {
    send({ event: "result", result: { conversation_id: "agy-tree", status: "SUCCESS", response: "Fertig" } });
    if (mode === "early") process.exit(0);
  }
} else if (role === "mcp") {
  if (mode === "escape") {
    // Eigene Session/Gruppe wie setsid: absichtlicher, dokumentierter Grenzfall.
    Bun.spawn([process.execPath, script, "leaf", dir, mode], { detached: true, stdin: "ignore", stdout: pipes, stderr: pipes });
  } else {
    Bun.spawn(["/bin/sh", "-c", 'trap "" INT TERM\necho $$ > "$1/shell.pid"\n"$2" "$3" leaf "$1" "$4" &\nwait',
      "agy-test-shell", dir, process.execPath, script, mode], { stdin: "ignore", stdout: pipes, stderr: pipes });
  }
}
