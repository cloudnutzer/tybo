/** Ereignisausgabe bleibt im Speicher; Meldungen und job log zeigen maskierten Motor-Text. */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { closeSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { jobLog } from "../src/lib/jobs/control";
import { createJobDeps, pumpMasked } from "../src/lib/jobs/default-deps";
import { MASK } from "../src/lib/jobs/mask";
import { composeNotice } from "../src/lib/jobs/notice";
import { realProcessOps } from "../src/lib/jobs/process";
import { runWatcher, type SpawnedClaude } from "../src/lib/jobs/runner";
import { jobFile, readStatus, writeStatus } from "../src/lib/jobs/store";
import { fakeDeps, tempRoot } from "./jobs-fixture";

let root: string, cleanup: () => void;
beforeEach(() => { ({ root, cleanup } = tempRoot("jobs-output-")); });
afterEach(() => cleanup());

const session = "11111111-1111-4111-8111-111111111111";
const secret = "synthetischer-schluessel";
const message = `Prüfung beendet.\nBericht fehlt: ${secret}`;
const errorMessage = `Anmeldung abgelaufen: ${secret}`;
const toolResult = "Gelesener Datei- oder Webseiteninhalt darf nicht im Log stehen.";

for (const engine of ["claude", "codex"] as const) {
  test.each([
    { code: 0, type: engine === "codex" ? "turn.completed" : "result" },
    { code: 7, type: engine === "codex" ? "turn.failed" : "result" },
    ...(engine === "codex" ? [{ code: 7, type: "error" }] : []),
  ])(`${engine}: Exit $code ($type) ohne Bericht meldet lesbaren Text, auch über jobLog`, async ({ code, type }) => {
    const id = "20261129-120000-000877";
    await writeStatus(root, { version: 1, id, title: "Log-Ausgabe prüfen", createdAt: new Date().toISOString(),
      phase: "starting", engine, sessionId: engine === "claude" ? session : undefined,
      maxHours: 1, fullAccess: false, target: { chatId: "123", topicId: 7 } });
    writeFileSync(jobFile(root, id, "brief"), "Prüfe die Datei.");
    const events = engine === "claude" ? [
      { type: "system", subtype: "init", session_id: session },
      { type: "assistant", message: { content: [{ type: "tool_use", name: "Read", input: { path: "lokal.txt" } }] } },
      { type: "user", message: { content: [{ type: "tool_result", content: toolResult }] } },
      { type: "assistant", message: { content: [{ type: "thinking", thinking: toolResult }, { type: "text", text: message }] } },
      { type: "result", subtype: code ? "error_during_execution" : "success", session_id: session, is_error: code !== 0, result: message },
    ] : [
      { type: "thread.started", thread_id: "synthetischer-thread" },
      { type: "turn.started" },
      { type: "item.completed", item: { id: "1", type: "command_execution", command: "cat lokal.txt", aggregated_output: toolResult } },
      { type: "item.completed", item: { id: "2", type: "mcp_tool_call", server: "suche", tool: "lesen", result: { content: [{ type: "text", text: toolResult }] } } },
      { type: "item.completed", item: { id: "3", type: "agent_message", text: message } },
      type === "error" ? { type, message: errorMessage } : { type, error: code ? { message: errorMessage } : undefined },
    ];
    const real = createJobDeps({ root, env: { LOG_SECRET: secret } });
    const deps = fakeDeps(root);
    deps.secrets = real.secrets;
    deps.proc = { ...realProcessOps, listProcesses: () => [] };
    deps.sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
    let child: SpawnedClaude | undefined;
    // Nur ein synthetischer Ausgabeschreiber, kein echter Motor und kein Versand.
    deps.spawnClaude = spec => (child = real.spawnClaude({ ...spec, cmd: [process.execPath, "--no-env-file", "-e", `
      const bytes = new TextEncoder().encode(${JSON.stringify(events.map(event => JSON.stringify(event)).join("\n"))});
      for (let i = 0; i < bytes.length; i += 13) {
        process.stdout.write(bytes.slice(i, i + 13));
        await Bun.sleep(1);
      }
      process.stderr.write(${JSON.stringify(`Diagnose: ${secret}\n`)});
      process.exit(${code});
    `] }));
    expect(await runWatcher(id, deps)).toBe(0);
    await child!.drained;
    const status = (await readStatus(root, id))!;
    expect(status).toMatchObject({ phase: "ended", outcome: code ? "failed" : "no_report", exitCode: code });
    const log = readFileSync(jobFile(root, id, "log"), "utf8");
    expect(log).toContain(`Prüfung beendet.\nBericht fehlt: ${MASK}\n`);
    expect(log).toContain(`Diagnose: ${MASK}\n`);
    expect(log.match(/Prüfung beendet\./g)).toHaveLength(1);
    const logged = await jobLog(id, deps);
    expect(logged).toBe(log);
    expect(deps.sent).toHaveLength(1);
    expect(deps.sent[0]).toMatchObject({ chatId: "123", topicId: 7 });
    expect(deps.sent[0].text).toContain(code ? "Job fehlgeschlagen" : "Job ohne Bericht");
    const notices = [deps.sent[0].text!, ...await Promise.all((["timeout", "aborted"] as const).map(outcome =>
      composeNotice(root, { ...status, outcome }, deps.secrets(), deps.now())))];
    for (const text of [log, logged, ...notices]) {
      expect(text).toContain(`Bericht fehlt: ${MASK}`);
      expect(text).toContain(`Diagnose: ${MASK}`);
      if (engine === "codex" && code !== 0) expect(text).toContain(`Fehler: Anmeldung abgelaufen: ${MASK}`);
      for (const raw of [secret, toolResult, '"type":', '"message":', "tool_result", "agent_message", "turn.failed", session]) expect(text).not.toContain(raw);
    }
    for (const notice of notices) expect(notice).toContain(log.trimEnd());
  });

  test(`${engine}: letzte Textzeile ohne Umbruch, UTF-8 und JSON-Escapes werden vor Maskierung dekodiert`, async () => {
    const escapedSecret = "synthetisch\ngeheim";
    const text = `Ergebnis prüfen: ${escapedSecret}`;
    const last = engine === "claude" ? { type: "result", result: text } :
      { type: "item.completed", item: { id: "1", type: "agent_message", text } };
    const output = ["null", '{"type":"user","message":', toolResult, JSON.stringify({ type: "unbekannt", text: toolResult }), JSON.stringify(last)].join("\n");
    const stream = new ReadableStream<Uint8Array>({ start(controller) {
      // Jedes Byte einzeln: auch mehrbyteige Zeichen und JSON-Escapes werden geteilt.
      for (const byte of new TextEncoder().encode(output)) controller.enqueue(new Uint8Array([byte]));
      controller.close();
    } });
    const path = join(root, "output.log");
    const fd = openSync(path, "w", 0o600);
    try { await pumpMasked([stream], fd, [escapedSecret], { outputFormat: engine }); }
    finally { closeSync(fd); }
    expect(readFileSync(path, "utf8")).toBe(`Ergebnis prüfen: ${MASK}\n`);
  });
}
