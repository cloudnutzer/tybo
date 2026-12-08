import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDeniedAccessNotifier, maskPhone, reportDeniedAccess } from "../src/lib/voice-bridge/denied-access";
import type { OutboxSender, SendAndRecordInput } from "../src/lib/outbox";

const NUMBERS = { caller: "+49 151 1234567", called: "4930123456789" };
const HOUR = 60 * 60_000;
let root: string;
let stateFile: string;
let now: number;
let sent: SendAndRecordInput[];
let lines: string[];

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "voice-denied-access-"));
  stateFile = join(root, "data", "voice-bridge-denied-access.json");
  now = 0;
  sent = [];
  lines = [];
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

function notifier(send: OutboxSender = async input => { sent.push(input); return { sent: true }; }) {
  return createDeniedAccessNotifier({ stateFile, now: () => now, send, log: line => lines.push(line) });
}
const report = (notify = notifier(), numbers = NUMBERS) => reportDeniedAccess(numbers, "proof", notify, line => lines.push(line));

describe("abgewiesener persönlicher Zugriff", () => {
  test("Log und Outbox enthalten nur die letzten drei Ziffern beider Nummern", async () => {
    await report();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("Anrufer=***567, angerufen=***789");
    expect(sent).toEqual([{ source: "voice-bridge", text: lines[0].slice("[bridge] ".length), format: "plain" }]);
    const output = JSON.stringify({ lines, sent });
    for (const full of [NUMBERS.caller, "491511234567", NUMBERS.called, "1234567"]) expect(output).not.toContain(full);
    expect(maskPhone("")).toBe("-");
    expect(maskPhone("anonymous")).toBe("-");
    expect(maskPhone("1")).toBe("***1");
    expect(maskPhone("0049-151-1234567\nText")).toBe("***567");
    expect(JSON.parse(await readFile(stateFile, "utf8"))).toEqual({ lastAttemptAt: 0 });
    expect((await stat(stateFile)).mode & 0o777).toBe(0o600);
  });

  test("Log je Zug, Meldung höchstens stündlich, über Nummern und Neustarts hinweg", async () => {
    const notify = notifier();
    await report(notify);
    await report(notify);
    now = HOUR - 1;
    await report(notifier(), { caller: "12025550187", called: "" });
    expect(lines).toHaveLength(3);
    expect(sent).toHaveLength(1);
    now = HOUR;
    await report(notifier(), { caller: "12025550187", called: "" });
    await report(notifier());
    expect(lines).toHaveLength(5);
    expect(sent).toHaveLength(2);
    expect(JSON.parse(await readFile(stateFile, "utf8"))).toEqual({ lastAttemptAt: HOUR });
  });

  test("parallele Züge und getrennte Instanzen teilen eine Reservierung", async () => {
    await Promise.all(Array.from({ length: 12 }, () => report(notifier())));
    expect(lines).toHaveLength(12);
    expect(sent).toHaveLength(1);
  });

  test("noch laufender Versand reserviert vor weiteren Zügen", async () => {
    let release!: () => void;
    let started!: () => void;
    const waiting = new Promise<void>(resolve => { release = resolve; });
    const sending = new Promise<void>(resolve => { started = resolve; });
    const notify = notifier(async input => { sent.push(input); started(); await waiting; return { sent: true }; });
    const first = report(notify);
    try {
      await sending;
      await report(notifier());
      expect(sent).toHaveLength(1);
    } finally {
      release();
      await first;
    }
  });

  test("auch fehlgeschlagener oder unklarer Versand zählt, Fehlertext bleibt verborgen", async () => {
    const notify = notifier(async input => { sent.push(input); throw new Error(NUMBERS.caller); });
    await report(notify);
    now = HOUR - 1;
    await report(notifier());
    expect(sent).toHaveLength(1);
    expect(lines.join("\n")).not.toContain(NUMBERS.caller);
    expect(lines.join("\n")).toContain("Zugriffsmeldung nicht gesendet");
    now = HOUR;
    await report(notifier());
    expect(sent).toHaveLength(2);
  });

  test("Outbox ohne Telegram zählt als zugestellt; nicht zugestelltes Ergebnis wird protokolliert", async () => {
    await report(notifier(async input => { sent.push(input); return { sent: false, recorded: true }; }));
    expect(lines).toHaveLength(1);
    now = HOUR;
    await report(notifier(async input => { sent.push(input); return { sent: false, recorded: false }; }));
    expect(lines).toHaveLength(3);
    await report(notifier());
    expect(sent).toHaveLength(2);
  });

  test("zurückgestellte Uhr gibt keine Meldung frei", async () => {
    now = HOUR;
    await report();
    now = 0;
    await report();
    now = 2 * HOUR - 1;
    await report();
    expect(sent).toHaveLength(1);
    now++;
    await report();
    expect(sent).toHaveLength(2);
  });

  test("beschädigte oder nicht schreibbare Ablage: weiter loggen, keine Meldungsflut", async () => {
    await report();
    now = HOUR;
    for (const raw of ["kein JSON", "null", '{}', '{"lastAttemptAt":-1}']) {
      await writeFile(stateFile, raw);
      await report();
    }
    stateFile = join(stateFile, "keine-datei.json");
    await report();
    expect(sent).toHaveLength(1);
    expect(lines.filter(line => line.includes("Persönlicher Zugriff"))).toHaveLength(6);
    expect(lines.join("\n")).not.toContain(root);
  });

  test("werfender Anschluss verhindert die Logzeile nicht und gibt keine Inhalte aus", async () => {
    await reportDeniedAccess(NUMBERS, "number", async () => { throw new Error(NUMBERS.called); }, line => lines.push(line));
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain("Rufnummer nicht freigeschaltet");
    expect(lines[1]).toBe("[bridge] Meldung über abgewiesenen Zugriff fehlgeschlagen.");
  });
});
