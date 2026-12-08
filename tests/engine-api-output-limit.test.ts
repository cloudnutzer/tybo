/** Ausgabegrenze ist ein erfolgreiches Turn-Ende ohne Werkzeuge oder automatischen Neuversuch. */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createApiEngine, type EngineRequest } from "../src/lib/engines";
import { API_MAX_TOKENS, API_TEXT } from "../src/lib/engines/api";
import { validHistory } from "../src/lib/engines/api-sessions";
import { installApiFake, maxTokensReply, textReply, toolReply, type ApiFake } from "./api-fixture";

let fake: ApiFake;
let called: number;
beforeEach(() => {
  called = 0;
  fake = installApiFake({ tools: {
    offered: () => [{ name: "schreiben", description: "Schreiben", input_schema: { type: "object" } }],
    call: async () => { called++; return { content: "geschrieben", isError: false }; },
    serverOf: () => undefined,
  } });
});
afterEach(() => fake.restore());
const request = (extra: Partial<EngineRequest> = {}): EngineRequest => ({
  prompt: "Frage", streaming: false, timeoutMs: 60_000, cwd: process.cwd(), ...extra,
});

for (const streaming of [false, true]) {
  for (const [label, opts] of [
    ["Text", { text: "Abgeschnittener Satz" }],
    ["Werkzeug-JSON", { tools: [{ id: "t1", name: "schreiben", json: '{"text":' }] }],
    ["gültiges JSON und zweiter abgeschnittener Aufruf", { text: "Beginn", tools: [
      { id: "t1", name: "schreiben", json: '{"text":"vollständig"}' }, { id: "t2", name: "schreiben", json: '{"text":' },
    ] }],
    ["Denken ohne Signatur", { thinking: { text: "Unvollständig" } }],
    ["signiertes Denken vor abgeschnittenem Werkzeug", { thinking: { text: "Fertig gedacht", signature: "sig-test" }, tools: [{ id: "t1", name: "schreiben", json: '{"text":' }] }],
    ["leere Ausgabe", {}],
  ] as const) {
    test(`${streaming ? "Streaming" : "JSON"}: ${label}, Hinweis und dieselbe Sitzung fortsetzbar`, async () => {
      // Kopie der schreibgeschützten Testdaten für die Attrappe.
      fake.respond(maxTokensReply(JSON.parse(JSON.stringify(opts))));
      const first = await createApiEngine().run(request({ streaming, system: "Regeln" }));
      expect(first.isError).toBe(false);
      expect(first.text).toContain(API_TEXT.outputLimit);
      if ("text" in opts) expect(first.text).toContain(opts.text);
      expect(first.tools?.uses).toEqual([]);
      expect(first.usage?.outputTokens).toBe(32_000);
      expect(called).toBe(0);
      expect(fake.calls()).toBe(1);
      const saved = JSON.parse(readFileSync(join(fake.sessionDir, `${first.sessionId}.json`), "utf8"));
      expect(validHistory(saved.messages)).toBe(true);
      expect(JSON.stringify(saved.messages)).not.toContain('"tool_use"');
      if ("thinking" in opts && "signature" in opts.thinking) expect(JSON.stringify(saved.messages)).toContain("sig-test");
      else expect(JSON.stringify(saved.messages)).not.toContain('"thinking"');
      fake.respond(textReply("Fortgesetzt"));
      const next = await createApiEngine().run(request({ streaming, prompt: "weiter", resumeSessionId: first.sessionId }));
      expect(next).toMatchObject({ isError: false, sessionId: first.sessionId, text: "Fortgesetzt" });
      expect(fake.lastBody().messages.slice(0, saved.messages.length)).toEqual(saved.messages);
      expect(called).toBe(0);
    });
  }
}

for (const [model, limit] of [
  ["claude-fable-5-2", API_MAX_TOKENS], ["claude-fable-5-2-20261109", API_MAX_TOKENS],
  ["claude-opus-5-5", 16_000], ["claude-opus-4-1", 16_000], ["claude-haiku-4-5-20251001", 16_000],
  ["claude-3-haiku-20240307", 4096], ["claude-unbekannt-9", 16_000],
  ["claude-opus-6", 16_000], ["claude-sonnet-6-1-20270101", 16_000],
  ["claude-fable-5-3", 16_000], ["claude-fable-6", 16_000], ["claude-mythos-6", 16_000],
  ["claude-30-opus", 16_000],
  ["claude-3-opus-20240229", 4096], ["claude-3-5-sonnet-20241022", 4096],
  ["claude-3-7-sonnet-latest", 4096], ["claude-2.1", 4096], ["claude-2.0", 4096],
  ["claude-instant-1.2", 4096],
] as const) test(`Ausgabegrenze für ${model}: ${limit}`, async () => {
  fake.respond(textReply("ok"));
  await createApiEngine().run(request({ model }));
  expect(fake.lastBody().max_tokens).toBe(limit);
});


test("Ausgabegrenze in Runde 2 bewahrt frühere signierte Runden und schon ausgeführte Werkzeuge", async () => {
  fake.respond(toolReply([{ id: "alt", name: "schreiben" }], { thinking: { text: "Früherer Gedanke", signature: "sig-alt" } }));
  fake.respond(maxTokensReply({ thinking: { text: "Neuer Gedanke ohne Signatur" }, tools: [{ id: "neu", name: "schreiben", json: "{}" }] }));
  const first = await createApiEngine().run(request());
  expect(first.isError).toBe(false);
  expect(first.tools?.uses).toHaveLength(1);
  expect(called).toBe(1);
  const sent = fake.bodies()[1].messages;
  fake.respond(textReply("Fortgesetzt"));
  const next = await createApiEngine().run(request({ resumeSessionId: first.sessionId }));
  expect(next.sessionId).toBe(first.sessionId);
  expect(fake.lastBody().messages.slice(0, sent.length)).toEqual(sent);
  expect(JSON.stringify(fake.lastBody().messages)).toContain("sig-alt");
  expect(JSON.stringify(fake.lastBody().messages)).not.toContain("Neuer Gedanke ohne Signatur");
  expect(called).toBe(1);
});
