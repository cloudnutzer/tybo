/**
 * Issue #933: Jede Logzeile des Bots beginnt mit einem ISO-Zeitstempel.
 * Geprüft an einer Konsolen-Attrappe; die echte Konsole bleibt unberührt.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { countLogIssues } from "../src/lib/log-lines";
import { installLogTimestamps, LOG_TIMESTAMP, stampLines } from "../src/lib/log-timestamps";
import { installLogMask } from "../src/lib/telegram-token-mask";

const AT = new Date("2026-12-01T09:47:20.123Z");

function fakeConsole() {
  const out: { level: string; text: string }[] = [];
  const write = (level: string) => (...args: unknown[]) => {
    // Wie die echte Konsole: das erste Argument ist ein Formatstring
    const [first, ...rest] = args;
    out.push({ level, text: first === "%s" ? String(rest[0]) : args.map(String).join(" ") });
  };
  const target = { log: write("log"), info: write("info"), warn: write("warn"), error: write("error"), debug: write("debug") };
  return { target, out };
}

/** Jede Zeile jeder Ausgabe trägt den Zeitstempel; sonst scheitert der Test */
function expectStamped(out: { text: string }[]) {
  expect(out.length).toBeGreaterThan(0);
  for (const { text } of out) {
    for (const line of text.split("\n")) expect(line).toMatch(LOG_TIMESTAMP);
  }
}

describe("Zeitstempel im Log", () => {
  test("alle Stufen, mehrzeilig, Objekte und Fehler mit Stacktrace", () => {
    const { target, out } = fakeConsole();
    installLogTimestamps(target, () => AT);
    target.log("[Bot] gestartet");
    target.info("zwei\nZeilen");
    target.warn("[Motor] %s meldet %d", "Codex", 3);
    target.error("[Telegram] Antwort fehlgeschlagen:", new Error("weg"));
    target.debug({ a: 1, b: { c: [1, 2] } });
    expectStamped(out);
    expect(out.map(o => o.level)).toEqual(["log", "info", "warn", "error", "debug"]);
    expect(out[0].text).toBe("2026-12-01T09:47:20.123Z [Bot] gestartet");
    expect(out[1].text).toBe("2026-12-01T09:47:20.123Z zwei\n2026-12-01T09:47:20.123Z Zeilen");
    expect(out[2].text).toBe("2026-12-01T09:47:20.123Z [Motor] Codex meldet 3");
    expect(out[3].text.split("\n").length).toBeGreaterThan(1);
    expect(out[3].text).toContain("Error: weg");
  });

  test("Prozentzeichen im fertigen Text werden nicht noch einmal ersetzt", () => {
    const { target, out } = fakeConsole();
    installLogTimestamps(target, () => AT);
    target.log("100%s sicher", "");
    expect(out[0].text).toBe("2026-12-01T09:47:20.123Z 100 sicher");
  });

  test("zweiter Aufruf setzt keinen zweiten Zeitstempel", () => {
    const { target, out } = fakeConsole();
    installLogTimestamps(target, () => AT);
    installLogTimestamps(target, () => AT);
    target.log("einmal");
    expect(out[0].text).toBe("2026-12-01T09:47:20.123Z einmal");
  });

  test("eine Zeile ohne Zeitstempel fällt auf", () => {
    expect(() => expectStamped([{ text: "2026-12-01T09:47:20.123Z gut\nohne Zeitstempel" }])).toThrow();
  });

  test("der Nachtcheck zählt dieselben Zeilen auch mit Zeitstempel", () => {
    const raw = [
      "[ClaudeFailure] errorKind=auth textLength=12",
      "Claude streaming timeout/idle, kein Fallback (steps=3, sessionId=ja)",
      "🔄 Fallback: versuche OpenRouter (minimax/minimax-m2.7)",
      "[saveMessage] Edge Function nicht erreichbar",
    ].join("\n");
    expect(countLogIssues(stampLines(raw, AT))).toEqual(countLogIssues(raw));
    expect(countLogIssues(stampLines(raw, AT)).size).toBe(4);
  });

  test("der Bot lädt Maske und Zeitstempel als erste Importe und setzt die Zeitstempel nach der Token-Maske erneut", () => {
    const source = readFileSync(join(import.meta.dir, "..", "src", "bot.ts"), "utf8");
    const imports = source.split("\n").filter(line => line.startsWith("import "));
    // Issue #948: die Maske vor allem anderen, dann die Zeitstempel (Issue #933)
    expect(imports.slice(0, 2)).toEqual(['import "./app/log-mask-install";', 'import "./app/log-timestamps-install";']);
    const mask = source.indexOf("\ninstallLogMask();");
    expect(mask).toBeGreaterThan(0);
    expect(source.indexOf("\ninstallLogTimestamps();", mask)).toBeGreaterThan(mask);
  });

  test("Reihenfolge wie im Bot seit #948: Maske, Zeitstempel, Maske, Zeitstempel; genau ein Stempel, maskiert", () => {
    // Erfundenes Token im Format der Bot-API, kein echtes
    const token = "123456789:AAFakeTokenForTestsOnly_abcdefghijklmn";
    const written: string[] = [];
    const stream = { write: (chunk: unknown) => { written.push(String(chunk)); return true; } };
    const { target } = fakeConsole();
    const options = { console: target as never, stdout: stream, stderr: stream, tokens: () => [token] };
    installLogMask(options);
    installLogTimestamps(target, () => AT);
    installLogMask(options);
    installLogTimestamps(target, () => AT);
    target.log(`[Telegram] https://api.telegram.org/bot${token}/getMe`);
    target.error("[Bot] 3 Versuche, 42 ms");
    expect(written.join("").split("\n").filter(Boolean)).toEqual([
      "2026-12-01T09:47:20.123Z [Telegram] https://api.telegram.org/bot<verborgen>/getMe",
      "2026-12-01T09:47:20.123Z [Bot] 3 Versuche, 42 ms",
    ]);
  });

  test("Reihenfolge wie im Bot: Zeitstempel, Token-Maske, Zeitstempel; jede Zeile gestempelt und maskiert", () => {
    // Erfundenes Token im Format der Bot-API, kein echtes
    const token = "123456789:AAFakeTokenForTestsOnly_abcdefghijklmn";
    const written: { stdout: string[]; stderr: string[] } = { stdout: [], stderr: [] };
    const stream = (name: "stdout" | "stderr") => ({ write: (chunk: unknown) => { written[name].push(String(chunk)); return true; } });
    const { target } = fakeConsole();
    installLogTimestamps(target, () => AT);
    installLogMask({ console: target as never, stdout: stream("stdout"), stderr: stream("stderr"), tokens: () => [token] });
    installLogTimestamps(target, () => AT);
    installLogTimestamps(target, () => AT);
    target.log(`[Telegram] https://api.telegram.org/bot${token}/getMe`);
    target.error("[Bot] Fehler:", new Error(`kaputt ${token}`));
    target.warn("%d Versuche", 3);
    const out = [...written.stdout, ...written.stderr].join("").split("\n").filter(Boolean);
    expect(out.length).toBeGreaterThan(3);
    for (const line of out) expect(line).toMatch(LOG_TIMESTAMP);
    expect(out.join("\n")).not.toContain(token);
    expect(out[0]).toBe("2026-12-01T09:47:20.123Z [Telegram] https://api.telegram.org/bot<verborgen>/getMe");
    // Genau ein Zeitstempel je Zeile
    for (const line of out) expect(line.match(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/g)).toHaveLength(1);
    expect(written.stderr.join("")).toContain("3 Versuche");
  });
});
