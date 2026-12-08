import { afterEach, beforeEach, expect, test } from "bun:test";
import { closeSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { claudeProjectDir } from "../src/lib/engines/claude-notes";
import { combinedJobOrigin, createJobOrigin } from "../src/lib/jobs/origin";
import { pumpMasked } from "../src/lib/jobs/default-deps";
import { jobReportForeignInput, jobReportInput } from "../src/lib/jobs/report-input";
import { runWatcher } from "../src/lib/jobs/runner";
import { jobFile, readStatus, writeStatus, type JobStatus } from "../src/lib/jobs/store";
import { fakeChild, fakeDeps, tempRoot } from "./jobs-fixture";

const session = "11111111-1111-4111-8111-111111111111";
const claudeEvents = (foreign: boolean) => [
  { type: "system", subtype: "init", session_id: session },
  { type: "assistant", session_id: session, message: { content: [{ type: "tool_use", name: foreign ? "WebSearch" : "Read", input: { path: "lokal.txt", query: "Beispiel" } }] } },
  { type: "result", subtype: "success", session_id: session, is_error: false },
];
const codexEvents = (foreign: boolean) => [
  { type: "thread.started", thread_id: "synthetic-thread" },
  { type: "turn.started" },
  { type: "item.completed", item: { id: "1", type: foreign ? "web_search" : "command_execution", query: "Beispiel", command: "cat lokal.txt" } },
  { type: "turn.completed" },
];
let root: string;
let cleanup: () => void;
beforeEach(() => { ({ root, cleanup } = tempRoot("job-origin-")); });
afterEach(() => cleanup());

for (const engine of ["claude", "codex"] as const) {
  test.each([false, true])(`${engine}: echte Ereignisse vor Maskierung, fremd=%s`, foreign => {
    const origin = createJobOrigin(engine, root, root, session);
    const text = (engine === "claude" ? claudeEvents(foreign) : codexEvents(foreign)).map(event => JSON.stringify(event)).join("\n");
    // Stückgrenzen dürfen auch mitten in UTF-8-dekodiertem Ereignistext liegen.
    for (let i = 0; i < text.length; i += 11) origin.push(text.slice(i, i + 11));
    expect(origin.foreignContent()).toBe(true);
    origin.end(true);
    expect(origin.foreignContent()).toBe(foreign);
  });
}

test("fehlende, abgeschnittene, unklare und agy-Ausgabe bleiben fremd", () => {
  for (const engine of ["claude", "codex", "agy"]) {
    for (const lines of [[], ['{"type":"result"}'], ["Text statt Ereignis"], ['{"type":"unbekannt"}']]) {
      const origin = createJobOrigin(engine, root, root, session);
      lines.forEach(line => origin.push(`${line}\n`)); origin.end(true);
      expect(origin.foreignContent()).toBe(true);
    }
  }
  const unknown = createJobOrigin("codex", root, root);
  for (const event of [...codexEvents(false), { type: "item.completed", item: { id: "2", type: "future_tool" } }]) unknown.push(`${JSON.stringify(event)}\n`);
  unknown.end(true); expect(unknown.foreignContent()).toBe(true);
});

test("Fortsetzungen bilden ODER, unbekannte frühere Läufe bleiben fremd", () => {
  expect(combinedJobOrigin(undefined, 1, false)).toBe(false);
  for (const prior of [true, undefined]) expect(combinedJobOrigin(prior, 2, false)).toBe(true);
  expect(combinedJobOrigin(false, 2, false)).toBe(false);
  expect(combinedJobOrigin(false, 2, true)).toBe(true);
});

test("Ausgabepumpe prüft nur stdout vor Maskierung; stderr wird nicht als Werkzeugereignis gelesen", async () => {
  const origin = createJobOrigin("claude", root, root, session);
  const output = claudeEvents(false).map(event => JSON.stringify(event)).join("\n");
  const stream = (text: string) => new ReadableStream<Uint8Array>({ start(controller) {
    const bytes = new TextEncoder().encode(text);
    for (let i = 0; i < bytes.length; i += 13) controller.enqueue(bytes.slice(i, i + 13));
    controller.close();
  } });
  const path = join(root, "stream.log"); const fd = openSync(path, "w", 0o600);
  try { await pumpMasked([stream(output), stream(`Diagnose ${session}`)], fd, [session], { outputFormat: "claude", onStdout: origin.push, onStdoutEnd: origin.end }); }
  finally { closeSync(fd); }
  expect(origin.foreignContent()).toBe(false);
  expect(readFileSync(path, "utf8")).toBe("Diagnose [verborgen]");
});

for (const engine of ["claude", "codex"] as const) test.each([false, true])(`${engine}: Wächter speichert Herkunft vor Berichtsrückgabe, fremd=%s`, async foreign => {
  const id = "20260405-120000-aabbcc";
  const status: JobStatus = { version: 1, id, title: "Lokaler Auftrag", createdAt: new Date().toISOString(), phase: "starting", engine,
    sessionId: engine === "claude" ? session : undefined, maxHours: 1, fullAccess: false, target: { chatId: "123" } };
  await writeStatus(root, status);
  writeFileSync(jobFile(root, id, "brief"), "Prüfe die Datei.");
  const deps = fakeDeps(root, { spawnClaude: spec => {
    const events = engine === "claude" ? claudeEvents(foreign) : codexEvents(foreign);
    for (const event of events) spec.onStdout?.(`${JSON.stringify(event)}\n`);
    spec.onStdoutEnd?.(true);
    writeFileSync(jobFile(root, id, "report"), "Das Ergebnis.");
    return fakeChild(55555, Promise.resolve({ code: 0, signal: null }));
  } });
  expect(await runWatcher(id, deps)).toBe(0);
  const saved = (await readStatus(root, id))!;
  expect(saved.foreignContent).toBe(foreign);
  const input = (await jobReportInput(root, saved, []))!;
  expect(input.foreignContent).toBe(foreign);
  expect(jobReportForeignInput(input)).toBe(foreign ? "Job-Bericht" : undefined);
});

test.each([false, true, undefined])("Wächter übernimmt früheren Herkunftsstand %s beim Fortsetzen", async previous => {
  const id = "20260405-120000-aabbcd";
  const home = join(root, "home");
  const project = claudeProjectDir(root, home); mkdirSync(project, { recursive: true });
  writeFileSync(join(project, `${session}.jsonl`), "{}\n");
  await writeStatus(root, { version: 1, id, title: "Fortsetzung", createdAt: new Date().toISOString(), phase: "starting", run: 2,
    sessionId: session, maxHours: 1, fullAccess: false, target: { chatId: "123" }, foreignContent: previous });
  writeFileSync(jobFile(root, id, "brief"), "Prüfe die Datei.");
  const deps = fakeDeps(root, { spawnClaude: spec => {
    claudeEvents(false).forEach(event => spec.onStdout?.(`${JSON.stringify(event)}\n`)); spec.onStdoutEnd?.(true);
    writeFileSync(jobFile(root, id, "report"), "Das Ergebnis.");
    return fakeChild(55555, Promise.resolve({ code: 0, signal: null }));
  } });
  deps.claudeEnv = () => ({ HOME: home });
  await runWatcher(id, deps);
  expect((await readStatus(root, id))?.foreignContent).toBe(previous !== false);
});

test("alter Bericht ohne Merkmal bleibt fremd", () => {
  expect(jobReportForeignInput({ id: "alt", run: 1, chain: 1, text: "Bericht" })).toBe("Job-Bericht");
});
