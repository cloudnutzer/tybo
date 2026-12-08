/**
 * Issue #933: Zeitnehmer je Turn, Lastprobe und Logzeile [timing].
 * Nur Attrappen: keine Uhr des Rechners, kein Prozess, kein Log.
 */
import { describe, expect, spyOn, test } from "bun:test";
import {
  createLoadProbe,
  createTurnTimer,
  currentTurnTimer,
  logTurnTiming,
  markTurn,
  outcomeOf,
  runTimedTurn,
  swapFromMeminfo,
  swapFromSysctl,
  SWAP_REFRESH_MS,
  timed,
  timingLogLine,
  timingMetadata,
  TIMING_MARKS,
  TIMING_SPANS,
  withTurnTimer,
} from "../src/lib/turn-timing";

/** Uhr, die der Test weiterstellt */
function clock(start = 1000) {
  let t = start;
  return { now: () => t, advance: (ms: number) => { t += ms; } };
}

describe("Zeitnehmer", () => {
  test("Marken ab der Annahme, Spannen summiert, Warteschlange abgeleitet", async () => {
    const c = clock();
    const timer = createTurnTimer(c.now);
    c.advance(5);
    timer.mark("queueEnter");
    c.advance(20);
    timer.mark("turnStart");
    timer.markOnce("firstTool");
    c.advance(10);
    timer.markOnce("firstTool");
    timer.add("embedding", 30);
    timer.add("embedding", 12.4);
    await timer.span("search", async () => { c.advance(7); });
    c.advance(3);
    expect(timer.snapshot()).toEqual({
      totalMs: 45,
      at: { queueEnter: 5, turnStart: 25, firstTool: 25 },
      ms: { search: 7, embedding: 42 },
      queueMs: 20,
    });
  });

  test("fehlende Marken fehlen, Warteschlange nur mit beiden Marken", () => {
    const c = clock();
    const timer = createTurnTimer(c.now);
    timer.mark("turnStart");
    const snap = timer.snapshot();
    expect(snap.at).toEqual({ turnStart: 0 });
    expect(snap.ms).toEqual({});
    expect("queueMs" in snap).toBe(false);
  });

  test("abgebrochener Turn: Teil-Eintrag mit Ausgang, wirfende Spanne zählt trotzdem", async () => {
    const c = clock();
    const timer = createTurnTimer(c.now);
    timer.mark("turnStart");
    await expect(timer.span("context", async () => { c.advance(40); throw new Error("weg"); })).rejects.toThrow("weg");
    timer.setOutcome("aborted");
    expect(timer.snapshot()).toMatchObject({ at: { turnStart: 0 }, ms: { context: 40 }, outcome: "aborted" });
    expect(timer.snapshot().at.engineEnd).toBeUndefined();
  });

  test("eine spätere Marke ersetzt die frühere, markOnce nicht", () => {
    const c = clock();
    const timer = createTurnTimer(c.now);
    timer.mark("engineEnd");
    timer.markOnce("engineCall");
    c.advance(9);
    timer.mark("engineEnd");
    timer.markOnce("engineCall");
    expect(timer.snapshot().at).toEqual({ engineCall: 0, engineEnd: 9 });
  });

  test("1.000 Marken und Spannen kosten zusammen weniger als 5 ms", () => {
    const timer = createTurnTimer();
    const started = performance.now();
    for (let i = 0; i < 1000; i++) {
      timer.mark(TIMING_MARKS[i % TIMING_MARKS.length]);
      timer.add(TIMING_SPANS[i % TIMING_SPANS.length], 1);
    }
    timer.snapshot();
    expect(performance.now() - started).toBeLessThan(5);
  });

  test("ohne laufenden Turn sind Marken und Spannen wirkungslos", async () => {
    expect(currentTurnTimer()).toBeUndefined();
    markTurn("turnStart");
    expect(await timed("search", async () => 7)).toBe(7);
    expect(timingMetadata()).toEqual({});
  });

  test("über AsyncLocalStorage durch await und Promise.all hindurch", async () => {
    const c = clock();
    const timer = createTurnTimer(c.now);
    await withTurnTimer(timer, async () => {
      await Promise.all([
        timed("history", async () => { await Promise.resolve(); c.advance(3); }),
        (async () => { await Promise.resolve(); markTurn("firstEvent", true); })(),
      ]);
      expect(timingMetadata().timing).toMatchObject({ ms: { history: 3 }, outcome: "ok" });
    });
    expect(timer.snapshot().at.firstEvent).toBeDefined();
    expect(currentTurnTimer()).toBeUndefined();
  });
});

describe("Inhalt des Eintrags", () => {
  test("nur feste Namen und Zahlen, keine Inhalte und keine Geheimnisse", async () => {
    const secret = "sk-ant-geheim-123";
    const c = clock();
    const timer = createTurnTimer(c.now);
    timer.setLoad({ load1: 1.5, freeMb: 2048, swapMb: 10 });
    await withTurnTimer(timer, async () => {
      for (const name of TIMING_MARKS) markTurn(name);
      for (const name of TIMING_SPANS) await timed(name, async () => `${secret} Nachricht des Nutzers`);
    });
    timer.setOutcome("ok");
    const snap = timer.snapshot();
    const json = JSON.stringify(snap);
    expect(json).not.toContain(secret);
    expect(json).not.toContain("Nachricht");
    const keys = (o: object): string[] => Object.entries(o).flatMap(([k, v]) => [k, ...(v && typeof v === "object" ? keys(v) : [])]);
    const allowed = new Set<string>(["totalMs", "at", "ms", "queueMs", "load", "outcome", "load1", "freeMb", "swapMb", ...TIMING_MARKS, ...TIMING_SPANS]);
    for (const key of keys(snap)) expect(allowed.has(key)).toBe(true);
    for (const value of [...Object.values(snap.at), ...Object.values(snap.ms), snap.totalMs]) expect(typeof value).toBe("number");
    const line = timingLogLine("telegram", snap);
    expect(line).not.toContain(secret);
    expect(line).toMatch(/^\[timing\] channel=telegram outcome=ok total=\d+ queue=\d+ /);
    for (const name of TIMING_MARKS) expect(line).toContain(` at.${name}=`);
    for (const name of TIMING_SPANS) expect(line).toContain(` ms.${name}=`);
    expect(line).toEndWith(" load1=1.5 freeMb=2048 swapMb=10");
  });

  test("Kanalname bleibt auf Buchstaben und Bindestrich beschränkt", () => {
    const line = timingLogLine("web telegram\n[timing] fake", createTurnTimer(() => 0).snapshot());
    expect(line.split("\n")).toHaveLength(1);
    expect(line).toStartWith("[timing] channel=webtelegramtimingfake ");
  });

  test("logTurnTiming schreibt eine Zeile und stört nie", () => {
    const log = spyOn(console, "log").mockImplementation(() => {});
    try {
      logTurnTiming("web", createTurnTimer(() => 0), "aborted");
      expect(log).toHaveBeenCalledTimes(1);
      expect(String(log.mock.calls[0][0])).toStartWith("[timing] channel=web outcome=aborted total=0");
      logTurnTiming("web", undefined);
      expect(log).toHaveBeenCalledTimes(1);
      log.mockImplementation(() => { throw new Error("stdout zu"); });
      expect(() => logTurnTiming("web", createTurnTimer(() => 0))).not.toThrow();
    } finally {
      log.mockRestore();
    }
  });

  test("runTimedTurn: Ausgang aus dem Ergebnis, auch bei Wurf eine Zeile", async () => {
    const lines: string[] = [];
    const log = spyOn(console, "log").mockImplementation((line: unknown) => { lines.push(String(line)); });
    try {
      const start = () => createTurnTimer(() => 0);
      expect(await runTimedTurn("web", async () => ({ text: "x" }), start)).toEqual({ text: "x" });
      await runTimedTurn("web", async () => ({ aborted: true }), start);
      await runTimedTurn("web", async () => ({ failed: true }), start);
      await expect(runTimedTurn("web", async () => { throw new Error("kaputt"); }, start)).rejects.toThrow("kaputt");
      expect(lines.map(l => /outcome=(\w+)/.exec(l)?.[1])).toEqual(["ok", "aborted", "failed", "failed"]);
    } finally {
      log.mockRestore();
    }
    expect(outcomeOf({ deferred: true })).toBe("aborted");
  });
});

describe("Lastprobe", () => {
  test("Werte als Zahlen, Swap aus dem Zwischenspeicher höchstens einmal je Minute", async () => {
    const c = clock(0);
    let reads = 0;
    const probe = createLoadProbe({
      loadavg: () => [2.345, 1, 1],
      freemem: () => 3 * 1024 * 1024 * 1024,
      readSwapMb: async () => { reads++; return 512; },
      now: c.now,
    });
    expect(probe()).toEqual({ load1: 2.35, freeMb: 3072 });
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(probe()).toEqual({ load1: 2.35, freeMb: 3072, swapMb: 512 });
    c.advance(SWAP_REFRESH_MS - 1);
    probe();
    expect(reads).toBe(1);
    c.advance(1);
    probe();
    expect(reads).toBe(2);
  });

  test("Ausfall der Probe bricht nichts ab", async () => {
    const throwing = createLoadProbe({
      loadavg: () => { throw new Error("kein os"); },
      freemem: () => 1,
      readSwapMb: () => { throw new Error("kein sysctl"); },
      now: () => 0,
    });
    expect(throwing()).toBeUndefined();
    const rejected = createLoadProbe({ loadavg: () => [1], freemem: () => 1024 * 1024, readSwapMb: async () => { throw new Error("weg"); }, now: () => 0 });
    expect(rejected()).toEqual({ load1: 1, freeMb: 1 });
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(rejected()).toEqual({ load1: 1, freeMb: 1 });
    const nan = createLoadProbe({ loadavg: () => [Number.NaN], freemem: () => 1, readSwapMb: async () => null, now: () => 0 });
    expect(nan()).toBeUndefined();
  });

  test("Swap aus /proc/meminfo und sysctl vm.swapusage", () => {
    expect(swapFromMeminfo("MemTotal: 1 kB\nSwapTotal:     2097148 kB\nSwapFree:      1048574 kB\n")).toBe(1024);
    expect(swapFromMeminfo("MemTotal: 1 kB\n")).toBeNull();
    expect(swapFromSysctl("total = 2048.00M  used = 1186.75M  free = 861.25M  (encrypted)")).toBe(1187);
    expect(swapFromSysctl("total = 4.00G  used = 1.50G  free = 2.50G")).toBe(1536);
    expect(swapFromSysctl("unbekannt")).toBeNull();
  });
});

describe("Embedding im Turn", () => {
  test("embedWithConfig zählt unter ms.embedding, auch ohne Anbieter", async () => {
    const { embedWithConfig } = await import("../src/lib/embedding");
    const timer = createTurnTimer();
    await withTurnTimer(timer, () => embedWithConfig("Frage", () => undefined, async () => new Response("{}")));
    expect(timer.snapshot().ms.embedding).toBeNumber();
  });
});
