/** Cache-Präfixe an echten Anfragerümpfen; API und Werkzeuge ausschließlich als Attrappen. */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createApiEngine, type EngineRequest } from "../src/lib/engines";
import { parseSessionRef } from "../src/lib/engines/api-sessions";
import { buildResumePrompt } from "../src/lib/prompt-builder";
import { installApiFake, textReply, toolReply, type ApiFake } from "./api-fixture";

let fake: ApiFake;
beforeEach(() => { fake = installApiFake(); });
afterEach(() => fake.restore());
const request = (extra: Partial<EngineRequest> = {}): EngineRequest => ({
  prompt: "Zeit, Gedächtnis und Frage", streaming: false, timeoutMs: 60_000, cwd: process.cwd(), ...extra,
});
const stored = (id: string) => JSON.parse(readFileSync(join(fake.sessionDir, `${id}.json`), "utf8"));

test("Runde 2 und 3 enthalten den ganzen Cache-Präfix der vorigen Runde bytegleich", async () => {
  fake.use({ tools: {
    offered: () => [{ name: "lesen", description: "Lesen", input_schema: { type: "object" } }],
    call: async () => ({ content: "Ein langes Ergebnis. ".repeat(400), isError: false }),
    serverOf: () => undefined,
  } });
  fake.respond(toolReply([{ id: "t1", name: "lesen" }], { thinking: { text: "Gedanke eins", signature: "sig-eins" } }));
  fake.respond(toolReply([{ id: "t2", name: "lesen" }], { thinking: { text: "Gedanke zwei", signature: "sig-zwei" } }));
  fake.respond(textReply("Fertig"));
  const first = await createApiEngine().run(request({ system: "Stabile Regeln. ".repeat(500) }));
  expect(first.isError).toBe(false);
  // Automatischer Cache: Grenze am Ende des letzten geeigneten Blocks, hier jeweils der Nutzernachricht.
  const prefix = (body: any, length = body.messages.length) => JSON.stringify({
    tools: body.tools, system: body.system, messages: body.messages.slice(0, length),
  });
  const bodies = fake.bodies();
  expect(bodies).toHaveLength(3);
  for (let i = 0; i < 2; i++) {
    expect(prefix(bodies[i + 1], bodies[i].messages.length)).toBe(prefix(bodies[i]));
    expect(bodies[i].cache_control).toEqual({ type: "ephemeral" });
    expect(bodies[i].system[0].cache_control).toEqual({ type: "ephemeral" });
  }
  const saved = stored(first.sessionId!);
  expect(JSON.stringify(saved)).not.toContain("cache_control");
  expect(saved.messages[1].content[0]).toEqual({ type: "thinking", thinking: "Gedanke eins", signature: "sig-eins" });
  expect(saved.messages[3].content[0]).toEqual({ type: "thinking", thinking: "Gedanke zwei", signature: "sig-zwei" });
  expect(JSON.stringify(saved.messages.slice(0, bodies[2].messages.length))).toBe(JSON.stringify(bodies[2].messages));
  fake.respond(textReply("Folgeturn"));
  const next = await createApiEngine().run(request({ resumeSessionId: first.sessionId }));
  expect(next.sessionId).toBe(first.sessionId);
  expect(prefix(fake.lastBody(), bodies[2].messages.length)).toBe(prefix(bodies[2]));
  expect(fake.lastBody().system[0].text).toBe(saved.system);
});

test("getippte Antwort über 4.000 Zeichen auf offene Rückfrage bleibt in Rumpf, Datei und Folgeturn vollständig", async () => {
  fake.respond(toolReply([{ id: "q1", name: "ask_user", input: { question: "Welche Farbe?" } }],
    { thinking: { text: "Die Farbe fehlt noch", signature: "sig-rueckfrage" } }));
  const paused = await createApiEngine().run(request({ questions: true, system: "Stabile Regeln" }));
  expect(paused.isError).toBe(false);
  const id = parseSessionRef(paused.sessionId!)!.id;
  expect(stored(id).pause.toolUseId).toBe("q1");

  const userMessage = "Bitte die Wände blau und die Decke weiß streichen.\n".repeat(120) + "Zum Schluss: Türrahmen grün lassen.";
  expect(userMessage.length).toBeGreaterThan(4_000);
  const prompt = await buildResumePrompt({ userMessage, chatId: "100", sinceMs: 1 }, {
    now: () => new Date("2026-11-21T12:00:00Z"),
    timeZone: () => "Europe/Berlin",
    recentIds: async () => [],
    memorySince: async () => "- Die alten Farbmuster liegen zum Vergleich bereit.\n".repeat(80),
    followUp: async () => ({ messages: [{ chat_id: "100", role: "user", content: "Die Türrahmen bleiben grün." }], facts: [] }),
  });
  // Zeit, Kanalregeln, Gedächtnis und Suchtreffer stehen vor der eigentlichen Antwort.
  expect(prompt.indexOf("## USER MESSAGE")).toBeGreaterThan(4_000);
  expect(prompt.endsWith(userMessage)).toBe(true);

  fake.respond(textReply("Die Farben sind vermerkt."));
  const answered = await createApiEngine().run(request({ prompt, questions: true, resumeSessionId: paused.sessionId }));
  expect(answered).toMatchObject({ isError: false, sessionId: id, answeredQuestion: paused.sessionId });
  const body = fake.lastBody();
  expect(body.messages.at(-1).content[0].content).toHaveLength(prompt.length);
  expect(body.messages.at(-1)).toEqual({
    role: "user", content: [{ type: "tool_result", tool_use_id: "q1", content: prompt }],
  });
  const saved = stored(id);
  expect(saved.pause).toBeUndefined();
  expect(saved.messages.at(-2)).toEqual(body.messages.at(-1));
  expect(JSON.stringify(saved.messages.slice(0, body.messages.length))).toBe(JSON.stringify(body.messages));

  fake.respond(textReply("Gern."));
  const next = await createApiEngine().run(request({ prompt: "Danke", questions: true, resumeSessionId: answered.sessionId }));
  expect(next).toMatchObject({ isError: false, sessionId: id });
  expect(JSON.stringify(fake.lastBody().tools)).toBe(JSON.stringify(body.tools));
  expect(JSON.stringify(fake.lastBody().system)).toBe(JSON.stringify(body.system));
  expect(JSON.stringify(fake.lastBody().messages.slice(0, saved.messages.length))).toBe(JSON.stringify(saved.messages));
  expect(fake.lastBody().messages.at(-1)).toEqual({ role: "user", content: "Danke" });
});

test("alte Sitzung ohne system bleibt ladbar und sendet auch im Folgeturn keines", async () => {
  fake.respond(textReply("erste"));
  const first = await createApiEngine().run(request());
  expect(stored(first.sessionId!).system).toBeUndefined();
  fake.respond(textReply("zweite"));
  const next = await createApiEngine().run(request({ resumeSessionId: first.sessionId, system: "Kein nachträgliches Einfügen" }));
  expect(next.sessionId).toBe(first.sessionId);
  expect(fake.lastBody().system).toBeUndefined();
});
