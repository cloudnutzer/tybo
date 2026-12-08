import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { reserveExecution } from "../src/lib/execution-context";
import { createIdleSessionDistiller, idleDistillEnabled, idleDistillTime, startIdleSessionDistiller } from "../src/lib/session-idle-distill";
import { IDLE_DISTILL_MAX_AGE_MS, isIdleDistillCandidate, listStoredSessions, recordSessionTurn, SESSION_IDLE_MS, setSessionsFileForTests, takeIdleSession, type BotSession } from "../src/lib/session-manager";
import { distillBlock, distillSession, setPendingReviewsFileForTests, setReviewNotifier, shouldDistill } from "../src/lib/session-distill";
import { getSettingsPath, setSettingsPath } from "../src/lib/settings";
import { setMemoryFailureNotice } from "../src/lib/memory";
import { agySidepath } from "./agy-sidepath-fixture";

const HOUR = 3_600_000;

test.each(["budget_exhausted", "budget_unavailable", "account_blocked", "access_unreadable"] as const)(
  "agy-Idle: %s ohne Ersatzstufen lässt Kandidaten liegen, 0 Spawns und fester Loggrund", async reason => {
    const s = agySidepath(reason.startsWith("budget") ? "apiKey" : "account");
    try {
      if (reason === "budget_exhausted") process.env.DAILY_API_BUDGET = "0";
      if (reason === "budget_unavailable") process.env.BUDGET_DB_PATH = s.dir;
      if (reason === "account_blocked") s.block();
      if (reason === "access_unreadable") {
        await mkdir(join(s.dir, "data"), { recursive: true });
        await writeFile(join(s.dir, "data", "agy-access"), "synthetischer-privatmarker");
      }
      await seed([{ ...s.session, startedAt: NOW - 24 * HOUR, lastActivity: NOW - 19 * HOUR }]);
      const before = await readFile(file, "utf8");
      const logs: string[] = [];
      const { runner } = rig({ distill: session => distillSession(session, s.distill), log: line => { logs.push(line); } });
      expect(await runner.tick()).toBe(0);
      expect(await readFile(file, "utf8")).toBe(before);
      expect(await listStoredSessions()).toHaveLength(1);
      expect(s.fake.modelSpawns).toHaveLength(0);
      expect(logs).toHaveLength(1);
      expect(logs[0]).toContain(reason);
      expect(logs[0]).not.toContain("synthetischer-privatmarker");
      expect(logs[0]).not.toContain(process.env.GEMINI_API_KEY!);
      expect(logs[0]).not.toContain(process.env.AGY_ACCOUNT_EMAIL!);
    } finally { s.restore(); }
  });

test("agy-Idle: account mit leerem Dollarbudget entnimmt genau einen Kandidaten und startet einmal", async () => {
  const s = agySidepath("account");
  try {
    process.env.DAILY_API_BUDGET = "0"; s.reply();
    await seed([{ ...s.session, startedAt: NOW - 24 * HOUR, lastActivity: NOW - 19 * HOUR }]);
    const { runner } = rig({ distill: session => distillSession(session, s.distill) });
    expect(await runner.tick()).toBe(1);
    expect(await listStoredSessions()).toHaveLength(0);
    expect(s.fake.modelSpawns).toHaveLength(1);
  } finally { s.restore(); }
});
const NOW = Date.parse("2026-11-25T12:00:00Z");
let dir: string;
let file: string;
let previousSettings: string;
let now: number;
let delivered: unknown[];
let env: Record<string, string | undefined>;

function session(id = 1, extra: Partial<BotSession> = {}): BotSession {
  return { key: `topic:-100824:${id}:general`, agentName: "general", engine: "claude", model: "test",
    engineSessionId: `session-${id}`, startedAt: NOW - 24 * HOUR, lastActivity: NOW - 19 * HOUR,
    messageCount: 6, ...extra };
}
async function seed(sessions: BotSession[]) {
  await writeFile(file, JSON.stringify(Object.fromEntries(sessions.map(s => [s.key, s]))));
  setSessionsFileForTests(file);
}
const stored = async () => JSON.parse(await readFile(file, "utf8")) as Record<string, BotSession>;
function rig(overrides: Partial<Parameters<typeof createIdleSessionDistiller>[0]> = {}) {
  const calls: BotSession[] = [];
  const runner = createIdleSessionDistiller({
    now: () => now, env: () => env, conversationGone: async () => false,
    distill: async s => { calls.push(s); }, ...overrides,
  });
  return { runner, calls };
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "tybo-idle-distill-"));
  file = join(dir, "sessions.json");
  previousSettings = getSettingsPath();
  setSettingsPath(join(dir, "settings.json"));
  setSessionsFileForTests(file);
  setPendingReviewsFileForTests(join(dir, "reviews.json"));
  now = NOW;
  env = { SESSION_MODE: "resume", USER_TIMEZONE: "UTC" };
  delivered = [];
  setReviewNotifier(async p => { delivered.push(p); });
});
afterEach(async () => {
  setReviewNotifier(null);
  setSessionsFileForTests(null);
  setPendingReviewsFileForTests(null);
  setSettingsPath(previousSettings);
  await rm(dir, { recursive: true, force: true });
});

test("stille Session wird einmal entnommen, auch nach Neustart kein weiterer Rückblick", async () => {
  await seed([session()]);
  const { runner, calls } = rig();
  expect(await runner.tick()).toBe(1);
  expect(calls).toHaveLength(1);
  expect(await stored()).toEqual({});
  now += HOUR;
  setSessionsFileForTests(file);
  expect(await rig().runner.tick()).toBe(0);
});

test("240 Sessions über sieben Tage bleiben bytegleich, ohne Modellaufruf", async () => {
  await seed(Array.from({ length: 240 }, (_, i) => session(i + 1, { lastActivity: NOW - IDLE_DISTILL_MAX_AGE_MS - HOUR })));
  const before = await readFile(file, "utf8");
  const { runner, calls } = rig();
  expect(await runner.tick()).toBe(0);
  expect(calls).toEqual([]);
  expect(await readFile(file, "utf8")).toBe(before);
});

test("höchstens drei Destillate je Stunde, kurze Sessions blockieren den Rückstand nicht", async () => {
  const short = [1, 2, 3].map(i => session(i, { messageCount: 4 }));
  await seed([...short, ...[4, 5, 6, 7, 8, 9, 10].map(i => session(i))]);
  const { runner, calls } = rig();
  expect(await runner.tick()).toBe(3);
  for (const s of short) expect((await stored())[s.key].idleDistillChecked).toBe(true);
  expect(await runner.tick()).toBe(0);
  now += HOUR - 1;
  expect(await runner.tick()).toBe(0);
  now++;
  expect(await runner.tick()).toBe(3);
  setSessionsFileForTests(file);
  // Ein Neustart verliert den Prüfmerker der zu kurzen Sessions nicht.
  const check = mock(async () => false);
  expect(await rig({ conversationGone: check }).runner.tick()).toBe(1);
  expect(check).toHaveBeenCalledTimes(1);
  expect(calls).toHaveLength(6);
  expect(Object.keys(await stored())).toHaveLength(3);
});

test("belegtes Topic (auch anderer Agent) bleibt bis zum nächsten Lauf liegen", async () => {
  await seed([session()]);
  const reservation = reserveExecution("topic:-100824:1", "research")!;
  expect(reservation).not.toBeNull();
  const { runner, calls } = rig();
  try {
    expect(await runner.tick()).toBe(0);
    expect((await stored())[session().key].idleDistillChecked).toBeUndefined();
  } finally { reservation.release(); }
  now += HOUR;
  expect(await runner.tick()).toBe(1);
  expect(calls).toHaveLength(1);
});

test("Turn beginnt während Zielprüfung: vor dem Entnehmen nochmals prüfen", async () => {
  await seed([session()]);
  const state: { reservation: ReturnType<typeof reserveExecution> } = { reservation: null };
  const { runner, calls } = rig({ conversationGone: async () => {
    state.reservation = reserveExecution("topic:-100824:1", "general");
    return false;
  } });
  try {
    expect(await runner.tick()).toBe(0);
    expect(calls).toEqual([]);
    expect(await listStoredSessions()).toHaveLength(1);
  } finally { state.reservation?.release(); }
});

test("veralteter Schnappschuss darf einen inzwischen gespeicherten Turn nicht entnehmen", async () => {
  await seed([session()]);
  const [before] = await listStoredSessions();
  await recordSessionTurn("topic:-100824:1", "general", "test", "claude", "neu");
  expect(await takeIdleSession(before, { now: () => NOW, canTake: () => true, shouldDistill })).toBeUndefined();
  expect((await listStoredSessions())[0].engineSessionId).toBe("neu");
});

test("Schreibfehler bei Entnahme: kein Modellaufruf, Session bleibt im Speicher", async () => {
  await seed([session()]);
  await listStoredSessions();
  await rm(file);
  await mkdir(file);
  const error = spyOn(console, "error").mockImplementation(() => {});
  try {
    const { runner, calls } = rig();
    expect(await runner.tick()).toBe(0);
    expect(calls).toEqual([]);
    expect(await listStoredSessions()).toHaveLength(1);
    expect(error).toHaveBeenCalledTimes(1);
  } finally { error.mockRestore(); }
});

test("ein weiterer Turn erneuert die Prüfung einer zuvor zu kurzen Session", async () => {
  await seed([session(1, { messageCount: 3 })]);
  const { runner } = rig();
  expect(await runner.tick()).toBe(0);
  expect((await listStoredSessions())[0].idleDistillChecked).toBe(true);
  await recordSessionTurn("topic:-100824:1", "general", "test", "claude", "session-1", undefined, undefined, undefined, undefined, true);
  expect((await listStoredSessions())[0]).toMatchObject({ messageCount: 4, refutedPathSeen: true });
  expect((await listStoredSessions())[0].idleDistillChecked).toBeUndefined();
});

test("neuer Turn während des Destillats bleibt möglich und bekommt eine frische Session", async () => {
  await seed([session()]);
  const { runner } = rig({ distill: async () => {
    const turn = reserveExecution("topic:-100824:1", "general");
    expect(turn).not.toBeNull();
    try { await recordSessionTurn("topic:-100824:1", "general", "test", "claude", "neu"); }
    finally { turn?.release(); }
  } });
  expect(await runner.tick()).toBe(1);
  expect((await listStoredSessions())[0]).toMatchObject({ engineSessionId: "neu", messageCount: 1 });
});

test.each(["Zielprüfung", "Destillat"])("22-Uhr-Grenze während %s verhindert weitere Entnahme", async phase => {
  await seed([session(1), session(2)]);
  now = Date.parse("2026-11-25T21:59:59Z");
  let count = 0;
  const { runner } = rig({
    conversationGone: async () => { if (phase === "Zielprüfung") now += 1_000; return false; },
    distill: async () => { count++; now += 1_000; },
  });
  expect(await runner.tick()).toBe(phase === "Zielprüfung" ? 0 : 1);
  expect(count).toBe(phase === "Zielprüfung" ? 0 : 1);
  expect(await listStoredSessions()).toHaveLength(2 - count);
});

test("Alter: Leerlaufgrenze exklusiv, sieben Tage einschließlich, leeres Fenster", () => {
  expect(isIdleDistillCandidate(session(1, { lastActivity: NOW - SESSION_IDLE_MS }), NOW)).toBe(false);
  expect(isIdleDistillCandidate(session(1, { lastActivity: NOW - SESSION_IDLE_MS - 1 }), NOW)).toBe(true);
  expect(isIdleDistillCandidate(session(1, { lastActivity: NOW - IDLE_DISTILL_MAX_AGE_MS }), NOW)).toBe(true);
  expect(isIdleDistillCandidate(session(1, { lastActivity: NOW - IDLE_DISTILL_MAX_AGE_MS - 1 }), NOW)).toBe(false);
  expect(isIdleDistillCandidate(session(), NOW, IDLE_DISTILL_MAX_AGE_MS + 1)).toBe(false);
});

describe("Schalter und Uhrzeit", () => {
  test.each([undefined, "off", "falsch"])("Session-Modus %s: aus", mode => {
    expect(idleDistillEnabled({ SESSION_MODE: mode })).toBe(false);
  });
  test.each([undefined, "true", " TRUE "])("resume, Schalter %s: an", value => {
    expect(idleDistillEnabled({ SESSION_MODE: "resume", SESSION_IDLE_DISTILL: value })).toBe(true);
  });
  test.each(["false", "off", "falsch"])("resume, Schalter %s: aus", value => {
    expect(idleDistillEnabled({ SESSION_MODE: "resume", SESSION_IDLE_DISTILL: value })).toBe(false);
  });
  test.each([
    ["2026-11-25T06:59:59Z", false], ["2026-11-25T07:00:00Z", true],
    ["2026-11-25T20:59:59Z", true], ["2026-11-25T21:00:00Z", false],
    ["2026-06-25T05:59:59Z", false], ["2026-06-25T06:00:00Z", true],
  ])("Berlin %s: %s", (at, expected) => {
    expect(idleDistillTime(Date.parse(at), { USER_TIMEZONE: "Europe/Berlin" })).toBe(expected);
  });
  test("fehlende und ungültige Zeitzone rechnen UTC", () => {
    for (const zone of [undefined, "unbekannte-zone"]) {
      expect(idleDistillTime(Date.parse("2026-11-25T07:59:59Z"), { USER_TIMEZONE: zone })).toBe(false);
      expect(idleDistillTime(Date.parse("2026-11-25T08:00:00Z"), { USER_TIMEZONE: zone })).toBe(true);
    }
  });
  test("nachts und ausgeschaltet keine Entnahme oder Prüfmarkierung", async () => {
    await seed([session()]);
    const before = await readFile(file, "utf8");
    const { runner } = rig();
    now = Date.parse("2026-11-25T22:00:00Z");
    expect(await runner.tick()).toBe(0);
    now = NOW;
    env.SESSION_IDLE_DISTILL = "false";
    expect(await runner.tick()).toBe(0);
    expect(await readFile(file, "utf8")).toBe(before);
  });
});

test("gelöschte, unbekannte und unauflösbare Ziele bleiben unangetastet", async () => {
  const web = session(4, { key: "web:12345678-1234-4123-8123-123456789abc:general" });
  const invalid = ["unbekannt:1:general", "topic:-1:NaN:general", "topic:-1:2:falsch:general", "dm::general"].map(key => session(5, { key }));
  await seed([session(1), session(2), session(3), web, ...invalid]);
  const before = await readFile(file, "utf8");
  const { runner, calls } = rig({ conversationGone: async c => {
    if (c.type === "web") return true;
    if (c.topicId === 3) throw new Error("Ablage nicht lesbar");
    return c.topicId === 1 ? true : null;
  } });
  expect(await runner.tick()).toBe(0);
  expect(calls).toEqual([]);
  expect(await readFile(file, "utf8")).toBe(before);
});

test("fehlender Zustellweg verhindert Entnahme; Verlust im Modellaufruf schreibt nie direkt", async () => {
  await seed([session()]);
  setReviewNotifier(null);
  const { runner, calls } = rig();
  expect(await runner.tick()).toBe(0);
  expect(calls).toEqual([]);
  expect(await listStoredSessions()).toHaveLength(1);
  setReviewNotifier(async () => {});
  const direct = mock(async () => { throw new Error("Still geschrieben"); });
  await distillSession(session(1, { foreignSeen: false }), {
    callAux: async () => { setReviewNotifier(null); return { text: "[REMEMBER: Beispiel]", isError: false }; },
    processIntents: direct,
  }, { requireNotifier: true });
  expect(direct).not.toHaveBeenCalled();
});

test("Motorsperre vor Entnahme: Session bleibt, nach Freigabe ein Rückblick", async () => {
  await seed([session()]);
  const until = NOW + HOUR;
  const blocked = (s: BotSession) => !!distillBlock(s, {
    now: () => now, getSettings: () => ({ engine: { backups: [{ engine: "codex" }] } }),
    resolveAuxTarget: () => ({ kind: "claude", model: "claude-test" }),
    readSwitchState: () => ({ version: 1, counters: [], blocks: [{ engine: "claude", cause: "limit", since: new Date(NOW).toISOString(), until: new Date(until).toISOString(), resetKnown: true }] }),
  });
  const { runner, calls } = rig({ blocked });
  expect(await runner.tick()).toBe(0);
  expect(await listStoredSessions()).toHaveLength(1);
  now += HOUR;
  expect(await runner.tick()).toBe(1);
  expect(calls).toHaveLength(1);
});

test.each([false, true])("AUTO_APPLY bleibt unverändert, fremd gesehen: %s", async foreignSeen => {
  const before = process.env.DISTILL_AUTO_APPLY;
  process.env.DISTILL_AUTO_APPLY = "true";
  const receipts: string[] = [];
  setMemoryFailureNotice(async (_where, text) => { receipts.push(text); });
  try {
    await seed([session(1, { foreignSeen })]);
    const direct = mock(async () => ({ factsAdded: [], factsRemoved: [], goalsAdded: [], goalsCompleted: [], goalsCancelled: [], knowledgeAdded: ["Testwissen"] }));
    const { runner } = rig({ distill: s => distillSession(s, {
      callAux: async () => ({ text: "[KNOWLEDGE: reference | Testwissen | Ergebnis]", isError: false }),
      processIntents: direct,
    }, { requireNotifier: true }) });
    expect(await runner.tick()).toBe(1);
    expect(direct).toHaveBeenCalledTimes(foreignSeen ? 0 : 1);
    expect(delivered).toHaveLength(foreignSeen ? 1 : 0);
    expect(receipts).toHaveLength(foreignSeen ? 0 : 1);
    if (!foreignSeen) expect(receipts[0]).toContain("Wissen gespeichert:");
  } finally {
    setMemoryFailureNotice(null);
    if (before === undefined) delete process.env.DISTILL_AUTO_APPLY;
    else process.env.DISTILL_AUTO_APPLY = before;
  }
});

test("nicht fortsetzbar: genau eine Logzeile, kein Vorschlag, keine Wiederholung", async () => {
  await seed([session()]);
  const aux = mock(async () => ({ text: "Fehler", isError: true }));
  const log = spyOn(console, "log").mockImplementation(() => {});
  try {
    const { runner } = rig({ distill: s => distillSession(s, { callAux: aux, processIntents: async () => { throw new Error("unerwartet"); } }) });
    expect(await runner.tick()).toBe(1);
    now += HOUR;
    expect(await runner.tick()).toBe(0);
    expect(aux).toHaveBeenCalledTimes(1);
    expect(log.mock.calls).toEqual([[`[Distill] ${session().key}: Session nicht fortsetzbar, kein weiterer Versuch`]]);
    expect(delivered).toEqual([]);
  } finally { log.mockRestore(); }
});

test("Zeitgeber stündlich, unref, kein Überlappen, nacheinander; Stopp verhindert weitere Starts", async () => {
  await seed([session(1), session(2), session(3), session(4)]);
  let callback!: () => void;
  let finish!: () => void;
  const started: string[] = [];
  const unref = mock(() => {});
  const clear = mock(() => {});
  const timer = startIdleSessionDistiller({ now: () => now, env: () => env, conversationGone: async () => false,
    distill: async s => { started.push(s.key); await new Promise<void>(resolve => { finish = resolve; }); },
  }, {
    setInterval: ((fn: () => void, ms: number) => { expect(ms).toBe(HOUR); callback = fn; return { unref }; }) as never,
    clearInterval: clear as never,
  });
  try {
    while (started.length === 0) await Bun.sleep(1);
    now += HOUR;
    callback();
    expect(started).toHaveLength(1);
    const firstFinish = finish;
    firstFinish();
    while (started.length < 2) await Bun.sleep(1);
    expect(started).toHaveLength(2);
    timer.stop();
    finish();
    await timer.idle();
    callback();
    await timer.idle();
    expect(started).toHaveLength(2);
    expect(await listStoredSessions()).toHaveLength(2);
    expect(unref).toHaveBeenCalledTimes(1);
    expect(clear).toHaveBeenCalledTimes(1);
  } finally { timer.stop(); finish?.(); await timer.idle(); }
});
