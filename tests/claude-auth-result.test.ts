/** Anmeldefehler über alle Aufrufwege, ausschließlich mit Prozessattrappen. */
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { callClaude, callClaudeStreaming, setRuntimeForTests, setSpawnForTests } from "../src/lib/claude";
import { setMcpReaderForTests } from "../src/lib/subprocess-env";
import { isolateShellEnv } from "./shell-env";

isolateShellEnv({ CLAUDE_AUTH: "subscription", ANTHROPIC_API_KEY: undefined });
let log: ReturnType<typeof spyOn>;
beforeEach(() => {
  setMcpReaderForTests(() => new Set());
  setRuntimeForTests({ terminate: () => {} });
  setSpawnForTests((() => { throw new Error("Unerwarteter Prozessstart"); }) as any);
  log = spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  setSpawnForTests(null);
  setRuntimeForTests(null);
  setMcpReaderForTests(null);
  log.mockRestore();
});

const formats = ["text", "json", "list", "stream"] as const;
const authPhrases = ["not logged in", "invalid api key", "please run /login"];
const explanation = "Die Antwort erläutert die Anmeldung einer Anwendung und ihre möglichen Meldungen. ".repeat(20).trimEnd();
const longReplies = authPhrases.flatMap(phrase => [
  { phrase, position: "am Anfang", text: `${phrase}: ${explanation}` },
  { phrase, position: "im Text", text: `${explanation} Die Meldung „${phrase}“ wird hier nur erklärt. ${explanation}` },
]);

function setOutput(output: string) {
  setSpawnForTests((() => ({
    pid: 0, stdin: { write() {}, end() {} },
    stdout: new Response(output).body!, stderr: new Response("").body!,
    exited: Promise.resolve(0), kill() { throw new Error("Echtes Signal verboten"); },
  })) as any);
}

async function run(format: typeof formats[number], text: string, signal?: object) {
  const event = { type: "result", result: text, ...signal };
  const output = format === "text" ? text : format === "json" ? JSON.stringify(event)
    : format === "list" ? JSON.stringify([event]) : JSON.stringify(event) + "\n";
  setOutput(output);
  return format === "stream" ? callClaudeStreaming({ prompt: "Probe" })
    : callClaude({ prompt: "Probe", outputFormat: format === "text" ? "text" : "json" });
}

describe.each(formats)("Anmeldefehler in %s", format => {
  test.each([
    "Invalid API key · Please run /login", "Not logged in · Please run /login",
    "authentication_error", "API Error: 401", "OAuth token has expired",
    "Failed to authenticate", "invalid_api_key",
  ])("erkennt %s", async text => {
    expect(await run(format, text, { is_error: true })).toMatchObject({ text, isError: true, errorKind: "auth" });
  });

  test.each([...authPhrases, "Invalid API key · Please run /login"])("kurze Meldung auch ohne CLI-Signal: %s", async text => {
    expect(await run(format, text)).toMatchObject({ text, isError: true, errorKind: "auth" });
  });

  test.each([499, 500, 501])("Meldungsanfang mit %d Zeichen nach führendem Leerraum", async length => {
    const text = " \n" + "Invalid API key · Please run /login".padEnd(length, ".");
    const result = await run(format, text);
    expect(result.isError).toBe(length < 500);
    expect(result.errorKind).toBe(length < 500 ? "auth" : undefined);
  });

  test.each(longReplies)("lange Antwort mit $phrase $position bleibt erfolgreich", async ({ text }) => {
    const result = await run(format, text);
    expect(result.text).toBe(text);
    expect(result.isError).toBe(false);
    expect(result.errorKind).toBeUndefined();
  });

  test.each(authPhrases)("kurzes Zitat von %s im Text bleibt erfolgreich", async phrase => {
    const result = await run(format, `Die Meldung „${phrase}“ wird hier nur erklärt.`);
    expect(result.isError).toBe(false);
    expect(result.errorKind).toBeUndefined();
  });

  test("echte lange Antwort über authentication bleibt erfolgreich", async () => {
    const text = "Hier ist die Erklärung zur authentication einer Anwendung. ".repeat(20);
    const result = await run(format, text, { is_error: false, subtype: "success" });
    expect(result.isError).toBe(false);
    expect(result.errorKind).toBeUndefined();
  });

  test.each(["API Error: 429", "overloaded_error"])("%s ist weder Anmeldung noch Abo-Limit", async text => {
    const result = await run(format, text, { is_error: true });
    expect(result.isError).toBe(true);
    expect(result.errorKind).toBeUndefined();
  });

  if (format !== "text") {
    test("Erfolgssignal schützt auch ein wörtliches Zitat der Anmeldemeldung", async () => {
      const result = await run(format, "Invalid API key · Please run /login", { is_error: false, subtype: "success" });
      expect(result.isError).toBe(false);
      expect(result.errorKind).toBeUndefined();
    });
    test("HTTP-Status 401 klassifiziert auch einen Fehler ohne Meldung", async () => {
      expect(await run(format, "", { api_error_status: 401 })).toMatchObject({ isError: true, errorKind: "auth" });
    });
    test("anderer Fehler mit Modelltext über authentication bleibt unklassifiziert", async () => {
      const result = await run(format, "Die authentication ist erklärt. ".repeat(30), { subtype: "error_max_turns" });
      expect(result.isError).toBe(true);
      expect(result.errorKind).toBeUndefined();
    });
    test.each(longReplies)("error_max_turns mit $phrase $position bleibt unklassifiziert", async ({ text }) => {
      const result = await run(format, text, { subtype: "error_max_turns" });
      expect(result.text).toBe(text);
      expect(result.isError).toBe(true);
      expect(result.errorKind).toBeUndefined();
    });
    test.each(authPhrases)("error_max_turns mit kurzem Zitat von %s bleibt unklassifiziert", async phrase => {
      const result = await run(format, `Die Meldung „${phrase}“ wird hier nur erklärt.`, { subtype: "error_max_turns" });
      expect(result.isError).toBe(true);
      expect(result.errorKind).toBeUndefined();
    });
  }
});

test.each(longReplies)("ungültige JSON-Ausgabe mit $phrase $position bleibt erfolgreich", async ({ text }) => {
  setOutput(text);
  const result = await callClaude({ prompt: "Probe", outputFormat: "json" });
  expect(result.text).toBe(text);
  expect(result.isError).toBe(false);
  expect(result.errorKind).toBeUndefined();
});

test.each(longReplies)("Strom übernimmt Modelltext mit $phrase $position ohne auth", async ({ text }) => {
  setOutput([
    { type: "assistant", message: { id: "m1", content: [{ type: "text", text }] } },
    { type: "result", subtype: "error_max_turns", result: "" },
  ].map(event => JSON.stringify(event)).join("\n") + "\n");
  const result = await callClaudeStreaming({ prompt: "Probe" });
  expect(result.text).toBe(text);
  expect(result.isError).toBe(true);
  expect(result.errorKind).toBeUndefined();
});
