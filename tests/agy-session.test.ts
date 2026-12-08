import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAgyEngine, captureAgyStartContext, agyAccessForStatus } from "../src/lib/engines/agy";
import { agySessionBinding, currentAgySessionBinding, resolveAgyAuth } from "../src/lib/engines/agy-auth";
import { ABORT_REPLY, canRetryResume, finalizeClaudeSession, prepareClaudeCall, runJsonTurn, type ChatTurnDeps, type TurnQuestion } from "../src/lib/chat-turn";
import { parseAgyError } from "../src/lib/engines/agy-stream";
import { getResumableSession, getSessionsForKey, normalizeSession, recordSessionTurn, resetSession, SESSION_IDLE_MS, setSessionsFileForTests, takeExpiredSession, takeHandover } from "../src/lib/session-manager";
import { resumeMacTask, taskSessionMetadata } from "../src/lib/task-resume";
import { turnInfoCollector } from "../src/lib/turn-collector";
import { sessionKeyFor } from "../src/lib/store/message-rules";
import type { EngineRequest } from "../src/lib/engines/types";
import { ag, enableAgyRun, installAgyFake, type AgyFake, type AgySpawnOptions } from "./agy-fixture";
import { until } from "./codex-fixture";
import { handoverSources } from "./handover-fixture";
import { buildPromptContext, buildResumePrompt } from "../src/lib/prompt-builder";
import { abortEngineCalls } from "../src/lib/engines/calls";
import { createRoutineFromSession } from "../src/lib/session-routine";
import { distillSession } from "../src/lib/session-distill";
import { runCancelable } from "../src/lib/execution-context";

const ID = "11111111-1111-4111-8111-111111111111";
const OTHER_ID = "22222222-2222-4222-8222-222222222222";
const CHAT = "web:848";
const KEY = sessionKeyFor(CHAT, null);
const MODEL = "gemini-4-neon";
const cwd = process.cwd();
const sink = { progress() {}, notice() {} };
const envNames = ["HOME", "AGY_AUTH", "GEMINI_API_KEY", "AGY_ACCOUNT_EMAIL"] as const;
let previous: (string | undefined)[];
let dir: string;
let fake: AgyFake;

beforeEach(async () => {
  previous = envNames.map(name => process.env[name]);
  dir = await mkdtemp(join(tmpdir(), "tybo-agy-session-"));
  Object.assign(process.env, { HOME: dir, AGY_AUTH: "apiKey", GEMINI_API_KEY: "synthetischer-agy-schluessel", AGY_ACCOUNT_EMAIL: "alpha@example.test" });
  setSessionsFileForTests(join(dir, "sessions.json"));
  fake = installAgyFake({ env: process.env, projectRoot: dir });
  enableAgyRun(fake);
  // Die Testlaufzeit liest Änderungen ebenso wie der echte nächste Start.
  fake.runtime.env = () => ({ ...process.env });
});
afterEach(async () => {
  fake.restore();
  setSessionsFileForTests(null);
  envNames.forEach((name, i) => { if (previous[i] === undefined) delete process.env[name]; else process.env[name] = previous[i]; });
  await rm(dir, { recursive: true, force: true });
});
const binding = () => currentAgySessionBinding(cwd)!;
const request = (extra: Partial<EngineRequest> = {}): EngineRequest => ({ prompt: "Test", model: "gemini-4-neon", cwd, streaming: false, timeoutMs: 60_000, ...extra });
const save = (id = ID, value = binding(), agent = "general", key = KEY) =>
  recordSessionTurn(key, agent, MODEL, "agy", id, undefined, undefined, undefined, undefined, undefined, value);
// Der Herkunftsmerker kann durch unbekannte Werkzeuge auch bei Abbruch strenger werden.
const sessionProgress = async () => (await getSessionsForKey(KEY)).map(({ foreignSeen: _foreignSeen, ...progress }) => progress);
function deps(extra: Partial<ChatTurnDeps> = {}): Partial<ChatTurnDeps> {
  return { getEngine: () => createAgyEngine(), isSessionModeEnabled: () => true,
    buildPromptContext: async input => ({ fullPrompt: `Gedächtnis und tybo-Verlauf${input.handover ? ": Übergabe" : ""}`, fallbackContext: "Verlauf" }),
    buildResumePrompt: async () => "Folgemeldung", shouldDistill: () => false,
    getSettings: () => ({}), getAgentConfig: () => undefined, log: async () => {}, reportSecrets: () => [],
    setTimer: () => 0, clearTimer() {}, runFallbackChain: async () => { throw new Error("Unerwarteter Ersatzlauf"); }, ...extra };
}
const turn = (extra: Partial<Parameters<typeof runJsonTurn>[0]> = {}) => runJsonTurn({
  userMessage: "Frage", chatId: CHAT, agentName: "general", engine: "agy", sink, deps: deps(), ...extra,
});

test("Sessionbindung unterscheidet Modus, Konto, Schlüssel, uid, HOME und Arbeitsordner ohne Rohwerte", () => {
  const source = { HOME: dir, AGY_AUTH: "apiKey", GEMINI_API_KEY: "synthetischer-agy-schluessel", AGY_ACCOUNT_EMAIL: "alpha@example.test" };
  const original = agySessionBinding(resolveAgyAuth(source, 501), cwd);
  const others = [
    agySessionBinding(resolveAgyAuth(source, 502), cwd),
    agySessionBinding(resolveAgyAuth(source, 501), join(cwd, "anderer-ordner")),
    ...[{ AGY_AUTH: "account" }, { AGY_ACCOUNT_EMAIL: "beta@example.test" }, { GEMINI_API_KEY: "neuer-synthetischer-schluessel" }, { HOME: join(dir, "anderes-home") }]
      .map(change => agySessionBinding(resolveAgyAuth({ ...source, ...change }, 501), cwd)),
  ];
  expect(original).toMatch(/^[a-f0-9]{64}$/);
  for (const value of others) expect(value).not.toBe(original);
  expect(agySessionBinding(resolveAgyAuth({ ...source, AGY_AUTH: "" }, 501), cwd)).toBe(original);
});

for (const change of [{ AGY_AUTH: "account" }, { AGY_ACCOUNT_EMAIL: "beta@example.test" }, { GEMINI_API_KEY: "zweiter-synthetischer-schluessel" }]) {
  test(`Wechsel ${Object.keys(change)[0]} entnimmt alte Session und übergibt nur tybo-Verlauf`, async () => {
    await save();
    Object.assign(process.env, change);
    expect(await getResumableSession(KEY, "general", MODEL, "agy")).toBeUndefined();
    const prepared = await prepareClaudeCall("weiter", CHAT, "general", undefined, MODEL, deps(), "agy");
    expect(prepared.resumeId).toBeUndefined();
    expect(prepared.fullPrompt).toContain("tybo-Verlauf: Übergabe");
    expect(prepared.expiredSession?.engineSessionId).toBe(ID);
    expect(await getSessionsForKey(KEY)).toEqual([]);
    expect(JSON.stringify(await takeHandover(KEY, "general"))).not.toContain(ID);
  });
}

test("alte oder ungültige Bindungen werden nicht normalisiert, fortgesetzt oder neu gespeichert", async () => {
  await save();
  const s = (await getSessionsForKey(KEY))[0];
  for (const invalid of [undefined, "", "kein-hash", 42, "F".repeat(64)]) {
    expect(normalizeSession({ ...s, sessionBinding: invalid as string }).sessionBinding).toBeUndefined();
    expect(await recordSessionTurn(KEY, "general", MODEL, "agy", ID, undefined, undefined, undefined, undefined, undefined, invalid as string)).toBe(false);
  }
  expect(normalizeSession({ ...s, engine: "claude" }).sessionBinding).toBeUndefined();
  expect(await recordSessionTurn(KEY, "general", MODEL, "agy", ID)).toBe(false);
  expect(await save("--continue")).toBe(false);
  expect(await takeExpiredSession(KEY, "general", MODEL, "agy", "a".repeat(64))).toMatchObject({ engineSessionId: ID });
});

test("Engine prüft Zugang unmittelbar vor Start erneut und startet fremde Kennungen nicht", async () => {
  const expected = binding();
  process.env.AGY_AUTH = "account";
  const result = await createAgyEngine().run(request({ resumeSessionId: ID, resumeSessionBinding: expected }));
  expect(result).toMatchObject({ isError: true, errorKind: "context", sessionLost: true, tools: { uses: [] }, sessionBinding: binding() });
  expect(result.sessionId).toBeUndefined();
  expect(fake.modelSpawns).toHaveLength(0);
});

for (const mode of ["apiKey", "account"]) test(`laufender ${mode}-Turn speichert seine ursprüngliche Bindung auch nach Kontowechsel`, async () => {
  process.env.AGY_AUTH = mode;
  const expected = captureAgyStartContext(request(), process.env).sessionBinding;
  fake.next({ events: [ag.init(ID)], hang: true });
  const collected = turnInfoCollector();
  const running = turn({ onSessionId: collected.onSessionId, onSessionMeta: collected.onSessionMeta });
  await until(() => fake.modelSpawns.length === 1);
  process.env.AGY_AUTH = mode === "apiKey" ? "account" : "apiKey";
  process.env.AGY_ACCOUNT_EMAIL = "beta@example.test";
  fake.emit(ag.result("Fertig", ID)); fake.finish();
  expect(await running).toBe("Fertig");
  expect((await getSessionsForKey(KEY))[0]).toMatchObject({ engineSessionId: ID, sessionBinding: expected });
  expect(collected.taskMetadata("general")).toMatchObject({ engine: "agy", sessionBinding: expected });
  expect(await getResumableSession(KEY, "general", MODEL, "agy")).toBeUndefined();
});

test("offene Rückfrage prüft ihre eigene Bindung vor Fortsetzung, auch ohne eigene Kennung", async () => {
  const expected = binding();
  await save();
  const task = { chat_id: CHAT, session_id: ID, metadata: { engine: "agy", model: MODEL, effort: "medium", sessionBinding: expected } };
  const options = { getEngine: () => createAgyEngine(), isSessionModeEnabled: () => true, allowedTools: () => undefined, resolveEffort: () => undefined, cwd };
  process.env.AGY_ACCOUNT_EMAIL = "beta@example.test";
  await save(OTHER_ID);
  for (const candidate of [task, { ...task, session_id: undefined }, { ...task, metadata: { engine: "agy", model: MODEL } }]) {
    expect(await resumeMacTask(candidate, CHAT, "Ja", options)).toEqual({ status: "no-session" });
  }
  expect(fake.modelSpawns).toHaveLength(0);
  expect((await getSessionsForKey(KEY))[0]?.engineSessionId).toBe(OTHER_ID);
});

test("Rückfrage erhält Bindung des Ergebnisses über Turn-Metadaten und offerAsk", async () => {
  let question: TurnQuestion | undefined;
  const offers: unknown[] = [];
  fake.next({ events: ag.reply("[FRAGE: Welche Farbe? | Rot | Blau]", ID) });
  await turn({ onQuestion: q => { question = q; }, deps: deps({
    questionConversation: async () => ({ type: "web", conversationId: "848" }),
    offerAsk: async offer => { offers.push(offer); return { status: "unavailable" }; },
  }) });
  expect(question).toBeDefined();
  await question!.offer();
  expect(offers[0]).toMatchObject({ engine: "agy", model: MODEL, effort: "medium", sessionId: ID, sessionBinding: binding() });
  expect(taskSessionMetadata({ engine: "claude", model: "m" }, { sessionBinding: binding(), agent_name: "general" }))
    .toEqual({ engine: "claude", model: "m", agent_name: "general" });
  expect(await readFile(join(dir, "sessions.json"), "utf8")).not.toContain("synthetischer-agy-schluessel");
});

test("agy-Frage speichert tatsächlich gestartetes Modell und Effort trotz Einstellungswechsel während des Laufs", async () => {
  let settings: import("../src/lib/settings").Settings = { engine: { agy: { model: MODEL, effort: "low" } } };
  let question: TurnQuestion | undefined;
  const offers: unknown[] = [];
  const collected = turnInfoCollector();
  fake.next({ events: [ag.init(ID)], hang: true });
  const running = turn({ onQuestion: q => { question = q; }, onSessionId: collected.onSessionId, onSessionMeta: collected.onSessionMeta,
    deps: deps({ getSettings: () => settings,
      questionConversation: async () => ({ type: "web", conversationId: "848" }),
      offerAsk: async offer => { offers.push(offer); return { status: "unavailable" }; },
    }) });
  await until(() => fake.modelSpawns.length === 1);
  settings = { engine: { default: "codex", agy: { model: "gemini-4-carbon", effort: "high" } } };
  fake.emit(ag.result("[FRAGE: Welche Farbe? | Rot | Blau]", ID)); fake.finish();
  await running;
  expect(collected.taskMetadata("general")).toMatchObject({ engine: "agy", model: MODEL, effort: "low", sessionBinding: binding() });
  await question!.offer();
  expect(offers[0]).toMatchObject({ engine: "agy", model: MODEL, effort: "low", sessionId: ID, sessionBinding: binding() });
});

for (const mode of ["apiKey", "account"]) test(`${mode}: Kontrollwortvertrag setzt Turn 2 mit konkreter Kennung aus init/result fort`, async () => {
  process.env.AGY_AUTH = mode;
  fake.next({ events: [ag.init(ID), ag.step("KIESEL731", ID, 1, "DONE"), ag.result("KIESEL731", ID)] });
  expect(await turn({ userMessage: "Merke das Kontrollwort KIESEL731" })).toBe("KIESEL731");
  const s = await getResumableSession(KEY, "general", MODEL, "agy");
  expect(s).toMatchObject({ engineSessionId: ID, sessionBinding: binding(), messageCount: 1 });
  fake.next({ events: [ag.init(ID), ag.step("KIESEL731", ID, 2, "DONE", { input_tokens: 12 }), ag.result("KIESEL731", ID)] });
  expect(await turn({ userMessage: "Was war das Kontrollwort?" })).toBe("KIESEL731");
  expect(fake.modelSpawns[0].cmd).not.toContain("--conversation");
  expect(fake.modelSpawns[1].cmd.slice(-2)).toEqual(["--conversation", ID]);
  expect(fake.modelSpawns[1].stdin).not.toContain("KIESEL731");
  expect(fake.modelSpawns.every(spawn => !spawn.cmd.includes("--continue"))).toBe(true);
  expect((await getSessionsForKey(KEY))[0]?.messageCount).toBe(2);
});

for (const id of ["--continue", "-x", "", `${ID}\n`, `${ID} --continue`, "agy-session"]) {
  test(`ungültige Fortsetzungskennung ${JSON.stringify(id)} erreicht keinen Prozess`, async () => {
    expect(await createAgyEngine().run(request({ resumeSessionId: id, resumeSessionBinding: binding() })))
      .toMatchObject({ isError: true, sessionLost: true });
    expect(fake.modelSpawns).toHaveLength(0);
  });
}

for (const where of ["init", "result"] as const) test(`stiller Sessionwechsel im ${where} wird abgebrochen und nicht gespeichert`, async () => {
  fake.next({ events: where === "init" ? ag.reply("Falsches Gespräch", OTHER_ID) : [ag.init(ID), ag.result("Falsches Gespräch", OTHER_ID)], hang: true });
  const result = await createAgyEngine().run(request({ resumeSessionId: ID, resumeSessionBinding: binding() }));
  expect(result).toMatchObject({ isError: true, errorKind: "context", sessionLost: true });
  expect(result.sessionId).toBeUndefined();
  expect(await finalizeClaudeSession(KEY, "general", result, undefined, MODEL, deps())).toBe(false);
  expect(fake.signals).toContain("SIGINT");
  expect(await getSessionsForKey(KEY)).toEqual([]);
});

test("passend gebundene Rückfrage setzt konkrete Session fort und speichert die Bindung des Laufs", async () => {
  await save();
  const expected = binding();
  fake.next({ events: ag.reply("Erledigt", ID) });
  const result = await resumeMacTask({ chat_id: CHAT, session_id: ID,
    metadata: { engine: "agy", model: MODEL, effort: "medium", sessionBinding: expected } }, CHAT, "Ja", {
    getEngine: () => createAgyEngine(), isSessionModeEnabled: () => true, allowedTools: () => undefined, resolveEffort: () => undefined, cwd,
    finalizeClaudeSession: (key, agent, run, watermark, model, _deps, epoch) => finalizeClaudeSession(key, agent, run, watermark, model, deps(), epoch),
  });
  expect(result).toMatchObject({ status: "done", result: { sessionId: ID, sessionBinding: expected } });
  expect(fake.modelSpawns[0].cmd.slice(-2)).toEqual(["--conversation", ID]);
  expect((await getSessionsForKey(KEY))[0]).toMatchObject({ messageCount: 2, sessionBinding: expected });
});

for (const separateAgent of [false, true]) test(`parallele Turns mit umgekehrtem Ende bleiben getrennt (${separateAgent ? "Agent" : "Gespräch"})`, async () => {
  const otherChat = separateAgent ? CHAT : "web:849";
  const otherAgent = separateAgent ? "research" : "general";
  const controllers: ReadableStreamDefaultController<Uint8Array>[] = [];
  for (let i = 0; i < 2; i++) fake.next({ stdoutStream: new ReadableStream<Uint8Array>({ start: c => { controllers.push(c); } }) });
  const first = turn();
  await until(() => fake.modelSpawns.length === 1);
  const second = turn({ chatId: otherChat, agentName: otherAgent });
  await until(() => fake.modelSpawns.length === 2);
  const send = (index: number, event: object) => controllers[index].enqueue(new TextEncoder().encode(JSON.stringify(event) + "\n"));
  send(0, ag.init(ID)); send(1, ag.init(OTHER_ID));
  send(1, ag.step("Zwei", OTHER_ID, 1, "DONE")); send(1, ag.result("Zwei", OTHER_ID)); controllers[1].close();
  expect(await second).toBe("Zwei");
  send(0, ag.step("Eins", ID, 1, "DONE")); send(0, ag.result("Eins", ID)); controllers[0].close();
  expect(await first).toBe("Eins");
  expect(await getResumableSession(KEY, "general", MODEL, "agy")).toMatchObject({ engineSessionId: ID });
  expect(await getResumableSession(sessionKeyFor(otherChat, null), otherAgent, MODEL, "agy")).toMatchObject({ engineSessionId: OTHER_ID });
  fake.next({ events: ag.reply("Eins weiter", ID) }); await turn();
  fake.next({ events: ag.reply("Zwei weiter", OTHER_ID) }); await turn({ chatId: otherChat, agentName: otherAgent });
  expect(fake.modelSpawns[2].cmd.slice(-2)).toEqual(["--conversation", ID]);
  expect(fake.modelSpawns[3].cmd.slice(-2)).toEqual(["--conversation", OTHER_ID]);
  setSessionsFileForTests(join(dir, "sessions.json"));
  expect(await getResumableSession(KEY, "general", MODEL, "agy")).toMatchObject({ engineSessionId: ID, messageCount: 2 });
  expect(await getResumableSession(sessionKeyFor(otherChat, null), otherAgent, MODEL, "agy"))
    .toMatchObject({ engineSessionId: OTHER_ID, messageCount: 2 });
});

function historyDeps(extra: Partial<ChatTurnDeps> = {}): Partial<ChatTurnDeps> {
  const sources = handoverSources(CHAT, Date.now());
  return deps({ buildPromptContext: input => buildPromptContext(input, sources),
    buildResumePrompt: input => buildResumePrompt(input, sources), ...extra });
}

for (const engine of ["codex", "claude"] as const) test(`agy zu ${engine} und zurück: echter Übergabeprompt, keine fremde Kennung`, async () => {
  const requests: EngineRequest[] = [];
  const d = historyDeps({ getEngine: id => id === "agy" ? createAgyEngine() : {
    id, describe: () => id, run: async req => {
      requests.push(req);
      return { engine: id, text: "Übernommen", isError: false, sessionId: `${id}-eigene-session` };
    },
  } });
  fake.next({ events: ag.reply("Anfang", ID) }); await turn({ deps: d });
  await turn({ engine, deps: d });
  expect(requests[0].resumeSessionId).toBeUndefined();
  expect(requests[0].resumeSessionBinding).toBeUndefined();
  expect(requests[0].prompt).toContain("Erste Frage mit der Zahl 7319");
  expect(requests[0].prompt).toContain("Gedächtnis");
  expect(requests[0].prompt).not.toContain(ID);
  fake.next({ events: ag.reply("Zurück", OTHER_ID) }); await turn({ deps: d });
  expect(fake.modelSpawns[1].cmd).not.toContain("--conversation");
  expect(fake.modelSpawns[1].stdin).toContain("Erste Frage mit der Zahl 7319");
  expect(fake.modelSpawns[1].stdin).not.toContain(`${engine}-eigene-session`);
  expect((await getSessionsForKey(KEY))[0]).toMatchObject({ engine: "agy", engineSessionId: OTHER_ID, messageCount: 1 });
});

test("Modellwechsel erzeugt neue agy-Kennung mit Gedächtnis und Übergabeverlauf", async () => {
  process.env.AGY_AUTH = "account";
  await recordSessionTurn(KEY, "general", "neon-alt", "agy", ID, undefined, undefined, undefined, undefined, undefined, binding());
  const prepared = await prepareClaudeCall("weiter", CHAT, "general", undefined, MODEL, historyDeps(), "agy");
  expect(prepared.resumeId).toBeUndefined();
  expect(prepared.handover).toMatchObject({ engine: "agy", model: "neon-alt" });
  expect(prepared.fullPrompt).toContain("Gedächtnis");
  expect(prepared.fullPrompt).toContain("Erste Frage mit der Zahl 7319");
  fake.next({ events: ag.reply("Neues Modell", OTHER_ID) });
  const result = await createAgyEngine().run(request({ prompt: prepared.fullPrompt, model: MODEL, resumeSessionId: prepared.resumeId }));
  await finalizeClaudeSession(KEY, "general", result, undefined, MODEL, deps());
  expect(fake.modelSpawns[0].cmd).not.toContain("--conversation");
  expect(await getResumableSession(KEY, "general", MODEL, "agy")).toMatchObject({ engineSessionId: OTHER_ID });
  expect(await getResumableSession(KEY, "general", "neon-alt", "agy")).toBeUndefined();
});

for (const reset of ["/new", "Leerlauf"] as const) test(`${reset}: frische agy-Session, tybo-Gedächtnis bleibt im Prompt`, async () => {
  await save();
  if (reset === "/new") await resetSession(KEY);
  else {
    const s = (await getSessionsForKey(KEY))[0];
    await writeFile(join(dir, "sessions.json"), JSON.stringify({ [s.key]: { ...s, lastActivity: Date.now() - SESSION_IDLE_MS - 1 } }));
    setSessionsFileForTests(join(dir, "sessions.json"));
  }
  fake.next({ events: ag.reply("Frisch", OTHER_ID) });
  await turn({ deps: historyDeps() });
  expect(fake.modelSpawns[0].cmd).not.toContain("--conversation");
  expect(fake.modelSpawns[0].stdin).toContain("Gedächtnis");
  expect(fake.modelSpawns[0].stdin).toContain("Beitrag 13");
  expect((await getSessionsForKey(KEY))[0]).toMatchObject({ engineSessionId: OTHER_ID, messageCount: 1 });
});

test("/new während eines Turns verhindert das Zurückschreiben seiner agy-Kennung", async () => {
  fake.next({ events: [ag.init(ID)], hang: true });
  const running = turn();
  await until(() => fake.modelSpawns.length === 1);
  await resetSession(KEY);
  fake.emit(ag.result("Spätes Ergebnis", ID)); fake.finish();
  await running;
  expect(await getSessionsForKey(KEY)).toEqual([]);
  fake.next({ events: ag.reply("Frisch", OTHER_ID) }); await turn();
  expect(fake.modelSpawns[1].cmd).not.toContain("--conversation");
  expect((await getSessionsForKey(KEY))[0]?.engineSessionId).toBe(OTHER_ID);
});

const missingSession = `Session not found: ${ID}`;
for (const stderr of [missingSession, `AGY_ERROR:${JSON.stringify({ short_error: missingSession })}`]) {
  test(`synthetische unbekannte Session: ${stderr.startsWith("AGY_ERROR") ? "strukturierte" : "rohe"} Diagnose vor Stream`, async () => {
    fake.next({ stderr, exitCode: 3 });
    const result = await createAgyEngine().run(request({ resumeSessionId: ID, resumeSessionBinding: binding() }));
    expect(result).toMatchObject({ isError: true, errorKind: "context", sessionLost: true, tools: { uses: [] } });
    expect(result.tools?.unknown).toBeUndefined();
    expect(result.sessionId).toBeUndefined();
    expect(result.text).not.toContain(ID);
    expect(canRetryResume(result)).toBe(true);
  });
}

test("unbelegte oder widersprüchliche Fehlerdiagnose beweist keinen Sessionverlust", () => {
  for (const stderr of ["Session not found: fremde-session", `${missingSession}\nweitere Diagnose`,
    `AGY_ERROR:${JSON.stringify({ short_error: missingSession, status: "PERMISSION_DENIED" })}`,
    `AGY_ERROR:${JSON.stringify({ short_error: "conversation database corrupt" })}`]) {
    expect(parseAgyError(stderr, undefined, ID)?.sessionLost).not.toBe(true);
  }
  expect(parseAgyError(missingSession)?.sessionLost).not.toBe(true);
});

test("verlorene Session ohne Werkzeuge: genau ein frischer agy-Versuch mit vollständiger Übergabe", async () => {
  await save();
  fake.next({ stderr: missingSession, exitCode: 3 });
  fake.next({ events: ag.reply("Frisch übernommen", OTHER_ID) });
  expect(await turn({ deps: historyDeps() })).toBe("Frisch übernommen");
  expect(fake.modelSpawns).toHaveLength(2);
  expect(fake.modelSpawns[0].cmd.slice(-2)).toEqual(["--conversation", ID]);
  expect(fake.modelSpawns[1].cmd).not.toContain("--conversation");
  expect(fake.modelSpawns[1].stdin).toContain("Erste Frage mit der Zahl 7319");
  expect(fake.modelSpawns[1].stdin).toContain("Der vorige Versuch");
  expect(fake.modelSpawns[1].stdin).toContain("Er hat noch kein Werkzeug benutzt.");
  expect(fake.modelSpawns[1].stdin).not.toContain(ID);
  expect((await getSessionsForKey(KEY))[0]).toMatchObject({ engineSessionId: OTHER_ID, messageCount: 1 });
});

test("auch der frische Versuch scheitert: keine Schleife, Claude Code springt einmal ein, Ersatz bekommt beide agy-Fehlversuche", async () => {
  await save();
  fake.next({ stderr: missingSession, exitCode: 3 });
  fake.next({ stderr: missingSession, exitCode: 3 });
  const contexts: string[] = [];
  const claudeCalls: string[] = [];
  await turn({ deps: historyDeps({
    getEngine: id => id === "agy" ? createAgyEngine() : { id: "claude", describe: () => "claude", run: async () => {
      claudeCalls.push(id);
      return { engine: "claude", text: "", isError: true, errorKind: "other", tools: { uses: [] } };
    } },
    runFallbackChain: async req => {
      contexts.push(req.context ?? "");
      return { text: "Ersatz", source: "openrouter", model: "synthetisch" };
    } }) });
  expect(fake.modelSpawns).toHaveLength(2);
  // Seit der Freigabe vom 1.12.2026 springt Claude Code ohne Ersatzstufen genau einmal ein.
  expect(claudeCalls).toEqual(["claude"]);
  expect(contexts).toHaveLength(1);
  // Ohne Ersatzstufen zählen wie bisher nur die beiden agy-Versuche als Fehlversuche.
  expect(contexts[0].match(/Der vorige Versuch/g)).toHaveLength(2);
  // Ersatzmodelle behalten die bestehende Begrenzung auf zehn Beiträge.
  expect(contexts[0]).toContain("Beitrag 13");
  expect(contexts[0]).toContain("Gedächtnis");
  expect(await takeHandover(KEY, "general", { preserveUntilRecorded: true })).toMatchObject({ engine: "agy" });
  expect(await getSessionsForKey(KEY)).toEqual([]);
});

for (const kind of ["Schreibaktion", "beschädigtes JSON", "stiller Neustart"] as const) {
  test(`${kind}: kein frischer agy-Retry, Claude erhält Werkzeuge und Verlauf ohne Ersatzstufen`, async () => {
    await save();
    fake.next(kind === "stiller Neustart" ? { events: [ag.init(OTHER_ID)] }
      : { events: kind === "Schreibaktion" ? [ag.init(ID), ag.tool("run_command", { CommandLine: "touch /tmp/beleg-848" }, 2, ID)] : [],
        stdout: kind === "beschädigtes JSON" ? "{kaputt\n" : undefined, stderr: missingSession, exitCode: 3 });
    const requests: EngineRequest[] = [];
    await turn({ deps: historyDeps({ getEngine: id => id === "agy" ? createAgyEngine() : {
      id, describe: () => id, run: async req => {
        requests.push(req);
        return { engine: id, text: "Stand geprüft", isError: false, sessionId: "claude-eigene-session" };
      },
    } }) });
    expect(fake.modelSpawns).toHaveLength(1);
    expect(requests).toHaveLength(1);
    expect(requests[0].resumeSessionId).toBeUndefined();
    expect(requests[0].resumeSessionBinding).toBeUndefined();
    expect(requests[0].prompt).toContain("Erste Frage mit der Zahl 7319");
    expect(requests[0].prompt).toContain("Prüfe den Stand, bevor du etwas wiederholst.");
    expect(requests[0].prompt).not.toContain("Er hat noch kein Werkzeug benutzt.");
    expect(requests[0].prompt).not.toContain(ID);
    if (kind === "Schreibaktion") expect(requests[0].prompt).toContain("Bash: touch /tmp/beleg-848");
  });
}

test("sonstiger Fehler nach Schreibaktion: kein agy-Retry, Ersatzmodell erfährt Werkzeug trotz fehlender Ersatzstufen", async () => {
  await save();
  fake.next({ events: [ag.init(ID), ag.tool("run_command", { CommandLine: "touch /tmp/beleg-848" }, 2, ID)],
    stderr: "AGY_ERROR:{\"short_error\":\"conversation database corrupt\"}", exitCode: 3 });
  const contexts: string[] = [];
  await turn({ deps: historyDeps({ runFallbackChain: async req => {
    contexts.push(req.context ?? "");
    return { text: "Ersatz", source: "openrouter", model: "synthetisch" };
  } }) });
  expect(fake.modelSpawns).toHaveLength(1);
  expect(contexts).toHaveLength(1);
  expect(contexts[0]).toContain("Bash: touch /tmp/beleg-848");
  expect(contexts[0]).toContain("Prüfe den Stand, bevor du etwas wiederholst.");
});

for (const stored of [false, true]) test(`synthetischer Kostenabbruch: keine Fortschreibung oder Rückfrage (${stored ? "Resume" : "frisch"})`, async () => {
  if (stored) await save();
  const before = await sessionProgress();
  // M15-08 setzt bei Kostenabbruch aborted, niemals timedOut. Hier nur der Ergebnisvertrag.
  const result = { engine: "agy" as const, isError: true, aborted: true, sessionId: stored ? ID : OTHER_ID,
    sessionBinding: binding(), text: "[FRAGE: Fortfahren? | Ja | Nein]" };
  expect(await finalizeClaudeSession(KEY, "general", result, undefined, MODEL, deps())).toBe(false);
  const ids: string[] = [], questions: TurnQuestion[] = [];
  let runs = 0;
  expect(await turn({ onSessionId: id => { ids.push(id); }, onQuestion: q => { questions.push(q); }, deps: deps({ getEngine: () => ({
    id: "agy", describe: () => "agy", run: async () => { runs++; return result; },
  }) }) })).toBe(ABORT_REPLY);
  expect(runs).toBe(1);
  expect(ids).toEqual([]);
  expect(questions).toEqual([]);
  expect(await sessionProgress()).toEqual(before);
});

test("/stop im agy-Prozess: alte Session bleibt unverändert und keine Kennung erreicht Rückfragen", async () => {
  await save();
  const before = await sessionProgress();
  fake.next({ events: [ag.init(ID)], hang: true });
  const collected = turnInfoCollector();
  const running = turn({ onSessionId: collected.onSessionId, onSessionMeta: collected.onSessionMeta });
  await until(() => fake.modelSpawns.length === 1);
  abortEngineCalls(KEY);
  expect(await running).toBe(ABORT_REPLY);
  expect(fake.signals).toContain("SIGINT");
  expect(collected.sessionId()).toBeUndefined();
  expect(await sessionProgress()).toEqual(before);
});

for (const auth of ["apiKey", "account"] as const) for (const point of ["Vorbereitung", "Modell", "Werkzeug", "Register"] as const) {
  test(`${auth}: /stop bei ${point} endet im Chat ohne Ersatzmotor oder Ersatzmodell`, async () => {
    process.env.AGY_AUTH = auth;
    const requested: string[] = [];
    const d = deps({ getEngine: id => {
      requested.push(id);
      if (id !== "agy") throw new Error("Unerwarteter Ersatzmotor");
      return createAgyEngine();
    } });
    if (point === "Vorbereitung") {
      const prepare = fake.runtime.adapter!.prepare;
      fake.runtime.adapter!.prepare = async (req, env) => {
        const launch = await prepare(req, env); abortEngineCalls(KEY); return launch;
      };
    } else {
      fake.next({ events: [ag.init(ID), ...(point === "Werkzeug" ? [ag.tool("run_command", { CommandLine: "sleep 30" }, 1, ID)] : [])], hang: true });
      if (point === "Register") {
        const spawn = fake.runtime.spawn;
        fake.runtime.spawn = ((options: AgySpawnOptions) => {
          const proc = spawn(options); if (!options.cmd.includes("--version")) abortEngineCalls(KEY); return proc;
        }) as typeof spawn;
      }
    }
    const running = runCancelable(KEY, () => turn({ deps: d }));
    if (point === "Modell" || point === "Werkzeug") {
      await until(() => fake.modelSpawns.length === 1);
      await new Promise(resolve => setImmediate(resolve));
      abortEngineCalls(KEY);
    }
    expect(await running).toBe(ABORT_REPLY);
    expect(requested).toEqual(["agy"]);
    expect(fake.modelSpawns).toHaveLength(point === "Vorbereitung" ? 0 : 1);
  });
}

for (const reason of ["interrupted", "print_timeout"] as const) test(`${reason}: Abbruch und Zeitlimit haben verschiedene Speicherregeln`, async () => {
  const expected = binding();
  await recordSessionTurn(KEY, "general", MODEL, "agy", ID, undefined, undefined, undefined, ["vorher"], undefined, expected);
  const before = await sessionProgress();
  fake.next({ events: [ag.init(ID), { event: "result", result: {
    conversation_id: ID, status: "ERROR", response: "", finished_reason: reason,
  } }], exitCode: 1 });
  const collected = turnInfoCollector();
  await turn({ onSessionId: collected.onSessionId, onSessionMeta: collected.onSessionMeta,
    deps: deps({ buildResumePrompt: async input => { input.onKnowledgeShown?.(["vorher", "neu"]); return "Weiter"; } }) });
  if (reason === "interrupted") {
    expect(await sessionProgress()).toEqual(before);
    expect(collected.sessionId()).toBeUndefined();
  } else {
    expect((await getSessionsForKey(KEY))[0]).toMatchObject({ engineSessionId: ID, sessionBinding: expected, messageCount: 2, shownKnowledgeIds: ["vorher"] });
    expect(collected.sessionId()).toBe(ID);
    expect(collected.sessionMeta()?.sessionBinding).toBe(expected);
  }
  expect(fake.modelSpawns).toHaveLength(1);
});

test("Print-Timeout ohne Streaming liefert im echten Chat-Bericht Teiltext und Werkzeug, ohne Ersatzlauf", async () => {
  fake.next({ events: [ag.init(ID), ag.step("Bis hier geprüft", ID, 1, "DONE"), ag.tool("read_file", { Path: "bericht.txt" }, 2, ID),
    { event: "result", result: { conversation_id: ID, status: "ERROR", response: "", finished_reason: "print_timeout" } }], exitCode: 3 });
  const reply = await turn();
  expect(reply).toContain("Zeitlimit");
  expect(reply).toContain("Bis hier geprüft");
  expect(reply).toContain("bericht.txt");
  expect(reply).toContain("Ich starte den Auftrag nicht neu");
  expect(fake.modelSpawns).toHaveLength(1);
});

test("fehlgeschlagener agy-Turn vererbt seine init-Kennung nicht an Rückfragen", async () => {
  fake.next({ events: [ag.init(ID)], exitCode: 3 });
  const collected = turnInfoCollector();
  await turn({ onSessionId: collected.onSessionId, onSessionMeta: collected.onSessionMeta, deps: deps({
    runFallbackChain: async () => ({ text: "Ersatz", source: "openrouter", model: "synthetisch" }),
  }) });
  expect(collected.sessionId()).toBeUndefined();
  expect(await getSessionsForKey(KEY)).toEqual([]);
});

test("Destillat und Routine reichen die erwartete Bindung weiter, laufende Routine speichert ihren Startkontext", async () => {
  await save();
  const s = (await getSessionsForKey(KEY))[0];
  const expected = binding();
  fake.next({ events: ag.reply("NONE", ID) });
  await distillSession(s, { getEngine: () => createAgyEngine(), getSettings: () => ({}),
    callAux: async () => { throw new Error("Kein Ersatz"); },
    processIntents: async () => ({ factsAdded: [], factsRemoved: [], goalsAdded: [], goalsCompleted: [], goalsCancelled: [] }),
  });
  expect(fake.modelSpawns[0].cmd.slice(-2)).toEqual(["--conversation", ID]);
  fake.next({ events: [ag.init(ID)], hang: true });
  const running = createRoutineFromSession(s, "", { getEngine: () => createAgyEngine(), log: async () => {} });
  await until(() => fake.modelSpawns.length === 2);
  process.env.AGY_AUTH = "account";
  fake.emit(ag.result("Routine erstellt", ID)); fake.finish();
  expect(await running).toMatchObject({ isError: false, sessionBinding: expected });
  expect(fake.modelSpawns[1].cmd.slice(-2)).toEqual(["--conversation", ID]);
  expect((await getSessionsForKey(KEY))[0]).toMatchObject({ sessionBinding: expected, messageCount: 2 });
  expect(await getResumableSession(KEY, "general", MODEL, "agy")).toBeUndefined();
});

test("Kontowechsel während der Bereitschaftsprüfung einer Knopf-Antwort wird vor engine.run erkannt", async () => {
  await save();
  let checks = 0;
  const result = await resumeMacTask({ chat_id: CHAT, session_id: ID,
    metadata: { engine: "agy", model: MODEL, effort: "medium", sessionBinding: binding() } }, CHAT, "Ja", {
    getEngine: () => createAgyEngine(), isSessionModeEnabled: () => true, allowedTools: () => undefined, resolveEffort: () => undefined, cwd,
    getSettings: () => ({ engine: { backups: [{ engine: "codex" }] } }),
    readSwitchState: () => ({ version: 1, blocks: [], counters: [] }),
    checkEngine: async engine => {
      await Promise.resolve(); checks++;
      process.env.AGY_ACCOUNT_EMAIL = "beta@example.test";
      return { engine, checked: true, installed: true, loggedIn: true, agy: { ...agyAccessForStatus(), ready: true } };
    },
    handoverTurn: async () => { throw new Error("Keine ungefragte Übergabe"); },
  }, "web", { originalPrompt: "Notiz anlegen", question: "Fortfahren?", options: ["Ja", "Nein"] });
  expect(checks).toBe(1);
  expect(result).toEqual({ status: "no-session" });
  expect(fake.modelSpawns).toEqual([]);
});

test("Knopf-Antwort in anderem Arbeitsordner setzt keine agy-Session fort", async () => {
  await save();
  expect(await resumeMacTask({ chat_id: CHAT, session_id: ID,
    metadata: { engine: "agy", model: MODEL, effort: "medium", sessionBinding: binding() } }, CHAT, "Ja", {
    getEngine: () => createAgyEngine(), isSessionModeEnabled: () => true, allowedTools: () => undefined,
    resolveEffort: () => undefined, cwd: join(cwd, "anderer-ordner"),
  })).toEqual({ status: "no-session" });
  expect(fake.modelSpawns).toEqual([]);
});
