/** Fester Anfang der API-Unterhaltung, auch über wechselnde Aufrufer und Neustarts hinweg. */
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createApiEngine, type EngineRequest } from "../src/lib/engines";
import { installApiFake, textReply, toolReply, type ApiFake } from "./api-fixture";

let fake: ApiFake;
let warn: ReturnType<typeof spyOn>;
beforeEach(() => {
  fake = installApiFake();
  warn = spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => { fake.restore(); warn.mockRestore(); });
const request = (extra: Partial<EngineRequest> = {}): EngineRequest => ({
  prompt: "Nutzer-Turn", streaming: false, timeoutMs: 60_000, cwd: process.cwd(), ...extra,
});
const def = (name: string) => ({ name, description: name, input_schema: { type: "object" } });
const file = (id: string) => join(fake.sessionDir, `${id}.json`);

test("Nutzer-Turn, Ziel-Turn, Nutzer-Turn: gleiche Sitzung, bytegleiche Werkzeuge trotz wechselnder Quellreihenfolge", async () => {
  let reverse = false;
  fake.use({ tools: {
    offered: () => reverse ? [def("zulu"), def("alpha")] : [def("alpha"), def("zulu")],
    call: async () => ({ content: "ok", isError: false }), serverOf: () => undefined,
  } });
  fake.respond(textReply("eins"));
  const first = await createApiEngine().run(request({ questions: true, system: "Regeln" }));
  const tools = JSON.stringify(fake.lastBody().tools);
  const names = fake.lastBody().tools.map((t: any) => t.name);
  expect(names).toContain("ask_user");
  expect(names).toEqual([...names].sort());
  for (const questions of [undefined, true]) {
    reverse = !reverse;
    fake.respond(textReply("weiter"));
    const next = await createApiEngine().run(request({ questions, prompt: questions ? "Nutzer-Turn" : "Ziel-Turn", resumeSessionId: first.sessionId }));
    expect(next).toMatchObject({ isError: false, sessionId: first.sessionId });
    expect(JSON.stringify(fake.lastBody().tools)).toBe(tools);
    expect(fake.lastBody().system[0].text).toBe("Regeln");
  }
  expect(warn).not.toHaveBeenCalled();
});

for (const change of ["Bereitschaft", "Verfügbarkeit", "Beschreibung", "Schema", "allowedTools", "system"] as const) {
  test(`${change} geändert: gezielter Fehler vor dem Abruf, bisherige Sitzung bleibt unberührt`, async () => {
    let changed = false;
    fake.use({ tools: {
      offered: () => {
        if (change === "Bereitschaft" && !changed || change === "Verfügbarkeit" && changed) return [];
        return [{ ...def("lesen"), ...(changed && change === "Beschreibung" ? { description: "Neue Beschreibung" } : {}),
          ...(changed && change === "Schema" ? { input_schema: { type: "object", properties: { path: { type: "string" } } } } : {}) }];
      }, call: async () => ({ content: "ok", isError: false }), serverOf: () => undefined,
    } });
    fake.respond(textReply("eins"));
    const first = await createApiEngine().run(request({ system: "Regeln" }));
    const before = readFileSync(file(first.sessionId!), "utf8");
    expect(JSON.parse(before).prefixHash).toMatch(/^[0-9a-f]{64}$/);
    changed = true;
    const next = await createApiEngine().run(request({ resumeSessionId: first.sessionId,
      ...(change === "allowedTools" ? { allowedTools: [] } : {}), ...(change === "system" ? { system: "Neue Regeln" } : {}),
    }));
    expect(next).toMatchObject({ isError: true, errorKind: "prefix_mismatch" });
    expect(fake.calls()).toBe(1);
    expect(readFileSync(file(first.sessionId!), "utf8")).toBe(before);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("source=local_prefix"));
  });
}

test("alte Datei ohne System und Fingerabdruck wird übernommen, unzulässiger Fingerabdruck gilt als beschädigt", async () => {
  fake.respond(textReply("eins"));
  const first = await createApiEngine().run(request());
  const saved = JSON.parse(readFileSync(file(first.sessionId!), "utf8"));
  delete saved.prefixHash;
  writeFileSync(file(first.sessionId!), JSON.stringify(saved));
  fake.respond(textReply("zwei"));
  const next = await createApiEngine().run(request({ resumeSessionId: first.sessionId, system: "Nicht nachtragen" }));
  expect(next).toMatchObject({ isError: false, sessionId: first.sessionId });
  expect(fake.lastBody().system).toBeUndefined();
  expect(JSON.parse(readFileSync(file(first.sessionId!), "utf8")).prefixHash).toMatch(/^[0-9a-f]{64}$/);
  saved.prefixHash = {};
  writeFileSync(file(first.sessionId!), JSON.stringify(saved));
  expect(await createApiEngine().run(request({ resumeSessionId: first.sessionId }))).toMatchObject({ isError: true, errorKind: "context" });
  expect(fake.calls()).toBe(2);
});


const boundError = "messages.1.content.0: Invalid `signature` in `thinking` block. The block is bound to a different conversation.";
for (const [status, body, kind] of [
  [400, { error: { type: "invalid_request_error", message: boundError } }, "prefix_mismatch"],
  [400, { error: { type: "invalid_request_error", message: boundError + " The system changed." } }, "prefix_mismatch"],
  [400, { error: { type: "invalid_request_error", message: "Invalid `signature` in `thinking` block" } }, "other"],
  [400, { error: { type: "invalid_request_error", message: "max_tokens is too large" } }, "other"],
  [400, { error: { type: "invalid_request_error", message: "prompt is too long" } }, "context"],
  [400, { error: { type: "invalid_request_error", message: "Bad request", details: boundError } }, "other"],
  [500, { error: { type: "api_error", message: boundError } }, "other"],
] as const) test(`HTTP ${status}, ${body.error.message}: ${kind}`, async () => {
  fake.respond(textReply("erste"));
  const first = await createApiEngine().run(request());
  const before = readFileSync(file(first.sessionId!), "utf8");
  fake.respondStatus(status, JSON.stringify(body));
  const result = await createApiEngine().run(request({ resumeSessionId: first.sessionId }));
  expect(result).toMatchObject({ isError: true, errorKind: kind, costUsd: 0 });
  expect(readFileSync(file(first.sessionId!), "utf8")).toBe(before);
  if (kind === "prefix_mismatch") expect(warn).toHaveBeenCalledWith(expect.stringContaining("source=http_400, resume=true"));
  else expect(warn).not.toHaveBeenCalled();
});


test("Werkzeugänderung während des Laufs ändert erst das Angebot des nächsten Turns", async () => {
  const tool = def("lesen");
  fake.use({ tools: { offered: () => [tool], call: async () => {
    tool.description = "Beschreibung geändert";
    return { content: "Ergebnis", isError: false };
  }, serverOf: () => undefined } });
  fake.respond(toolReply([{ id: "t1", name: "lesen" }]));
  fake.respond(textReply("fertig"));
  const first = await createApiEngine().run(request());
  expect(first.isError).toBe(false);
  expect(JSON.stringify(fake.bodies()[1].tools)).toBe(JSON.stringify(fake.bodies()[0].tools));
  expect(await createApiEngine().run(request({ resumeSessionId: first.sessionId }))).toMatchObject({ errorKind: "prefix_mismatch" });
  expect(fake.calls()).toBe(2);
});

test("beantworteter alter Knopf bleibt auch bei geänderten Werkzeugen ungültig", async () => {
  fake.respond(toolReply([{ id: "q1", name: "ask_user", input: { question: "Welche Farbe?" } }]));
  const first = await createApiEngine().run(request({ questions: true }));
  fake.respond(textReply("Blau"));
  expect((await createApiEngine().run(request({ prompt: "Blau", answersQuestion: true, resumeSessionId: first.sessionId }))).isError).toBe(false);
  fake.use({ tools: { offered: () => [def("neu")], call: async () => ({ content: "ok", isError: false }), serverOf: () => undefined } });
  expect(await createApiEngine().run(request({ prompt: "Rot", answersQuestion: true, resumeSessionId: first.sessionId }))).toMatchObject({ isError: true, errorKind: "context" });
  expect(fake.calls()).toBe(2);
  expect(warn).not.toHaveBeenCalled();
});
