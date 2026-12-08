/**
 * Telefonhörer stumm in beide Richtungen (Hotfix #1031), Serverseite:
 * Diagnose diag aus dem Browser (nur geprüfte Zustände und Zahlen ins Log,
 * nie ein Protokollfehler), Log-Zeilen zur Begrüßung und ihre längere Frist
 * für die Mikrofon-Frage der iPhone-App.
 */
import { describe, expect, test } from "bun:test";
import { CALL_DIAG_SPEC, formatCallDiag, parseCallMessage } from "../src/web/call-protocol";
import { CALL_DIAG_LOGS, CallSession, GREETING_GRACE_MS, PLAYED_GRACE_MS } from "../src/web/call-session";
import { fakeClock, fakeLine, fakePort, fakeSocket, flush, type FakeLineOptions } from "./call-fixture";

function setup(o: { line?: FakeLineOptions } = {}) {
  const clock = fakeClock();
  const s = fakeSocket();
  const port = fakePort({ line: () => fakeLine(o.line) });
  const logs: string[] = [];
  const session = new CallSession({
    socket: s.socket,
    port: port.port,
    checkConversation: async () => ({ ok: true, agent: "research" }),
    clock,
    log: l => logs.push(l),
    onEnd: () => {},
  });
  session.begin();
  const send = (msg: Record<string, unknown>) => session.receive(JSON.stringify(msg));
  const ready = async () => {
    send({ type: "start", conversationId: "abc", tts: "server" });
    await flush();
  };
  return { clock, s, session, send, ready, logs };
}

const SAMPLE = {
  type: "diag",
  moment: "pruefung",
  context: "suspended",
  rate: 48000,
  clock: false,
  capture: true,
  track: "live",
  trackRate: 24000,
  trackMuted: false,
  trackEnabled: true,
  trackMutes: 1,
  blocks: 0,
  channels: 0,
  peak: 0.12345,
  speechStarts: 0,
  chunks: 0,
  speechEnds: 0,
  begins: 0,
  played: 0,
  greeting: "erhalten",
  env: "webapp",
  session: "play-and-record",
  sessionState: "active",
  route: "audio",
  resumes: 1,
  rebuilds: 0,
  fallback: false,
  muted: false,
  hidden: false,
};

describe("diag im Protokoll", () => {
  test("gültige Felder bleiben, der Pegel wird gerundet", () => {
    const msg = parseCallMessage(JSON.stringify(SAMPLE));
    expect(msg?.type).toBe("diag");
    const fields = (msg as { fields: Record<string, unknown> }).fields;
    expect(Object.keys(fields).sort()).toEqual(Object.keys(SAMPLE).filter(k => k !== "type").sort());
    expect(fields.peak).toBe(0.1235);
    expect(fields.session).toBe("play-and-record");
  });

  test("unbekannte und ungültige Felder fallen weg, die Nachricht bleibt gültig (kein Protokollfehler)", () => {
    const msg = parseCallMessage(JSON.stringify({ type: "diag", moment: "bereit", context: "<script>", rate: -1, blocks: 1.5, peak: 7, env: "android", text: "Hallo Welt", token: "geheim", capture: "ja" }));
    expect(msg).toEqual({ type: "diag", fields: { moment: "bereit" } });
    expect(parseCallMessage(JSON.stringify({ type: "diag" }))).toEqual({ type: "diag", fields: {} });
  });

  test("formatCallDiag: feste Reihenfolge, ja/nein, nur geprüfte Werte, ohne moment", () => {
    const msg = parseCallMessage(JSON.stringify(SAMPLE)) as { fields: Record<string, string | number | boolean> };
    const line = formatCallDiag(msg.fields);
    expect(line.startsWith("context=suspended rate=48000 clock=nein capture=ja track=live trackRate=24000")).toBe(true);
    expect(line).toContain("greeting=erhalten env=webapp session=play-and-record sessionState=active route=audio");
    expect(line).not.toContain("moment");
    // Jedes Feld der Spezifikation außer moment steht genau einmal da
    for (const key of Object.keys(CALL_DIAG_SPEC).filter(k => k !== "moment")) expect(line.split(" ").filter(p => p.startsWith(`${key}=`)).length).toBe(1);
  });
});

describe("Diagnose im Gespräch", () => {
  test("eine Zeile ins Log mit Anlass, auch vor ready ohne Protokollfehler", async () => {
    const t = setup();
    t.send({ type: "start", conversationId: "abc", tts: "server" });
    t.send({ ...SAMPLE, moment: "bereit" });
    await flush();
    expect(t.s.state.closed).toBeNull();
    t.send(SAMPLE);
    await flush();
    const lines = t.logs.filter(l => l.startsWith("Telefonhörer: Diagnose"));
    expect(lines[0]!.startsWith("Telefonhörer: Diagnose (bereit) context=suspended")).toBe(true);
    expect(lines[1]!.startsWith("Telefonhörer: Diagnose (pruefung) ")).toBe(true);
    // Es geht nichts an den Browser zurück
    expect(t.s.types().filter(x => x === "diag")).toEqual([]);
  });

  test("ohne gültigen Anlass „ohne-anlass“, unbekannte Felder nie im Log", async () => {
    const t = setup();
    await t.ready();
    t.send({ type: "diag", moment: "egal", note: "Hallo Alex", blocks: 3 });
    await flush();
    const line = t.logs.find(l => l.startsWith("Telefonhörer: Diagnose"))!;
    expect(line).toBe("Telefonhörer: Diagnose (ohne-anlass) blocks=3");
    expect(t.logs.join("\n")).not.toContain("Hallo Alex");
  });

  test(`höchstens ${CALL_DIAG_LOGS} Zeilen je Gespräch`, async () => {
    const t = setup();
    await t.ready();
    for (let i = 0; i < CALL_DIAG_LOGS + 5; i++) t.send(SAMPLE);
    await flush();
    expect(t.logs.filter(l => l.startsWith("Telefonhörer: Diagnose")).length).toBe(CALL_DIAG_LOGS);
    expect(t.s.state.closed).toBeNull();
  });
});

describe("Begrüßung im Log und ihre Frist", () => {
  test("gesendet mit Bytes, abgespielt nach played", async () => {
    const t = setup({ line: { greeting: "Hallo Alex, ich höre." } });
    await t.ready();
    expect(t.logs).toContain("Telefonhörer: Begrüßung gesendet (1920 Bytes)");
    const [hello] = t.s.json("sentence");
    await t.clock.advance(1500);
    t.send({ type: "played", id: hello!.id });
    await flush();
    expect(t.logs).toContain("Telefonhörer: Begrüßung abgespielt nach 1500 ms");
    expect(t.session.currentState).toBe("hoert-zu");
  });

  test("wartet länger als ein normaler Satz (Mikrofon-Frage), dann „nicht bestätigt“ und zuhören", async () => {
    const t = setup({ line: { greeting: "Hallo, ich höre." } });
    await t.ready();
    // 1920 Bytes bei 24 kHz sind 40 ms Ton: nach der normalen Frist spricht die Begrüßung noch
    await t.clock.advance(40 + PLAYED_GRACE_MS + 100);
    expect(t.session.currentState).toBe("spricht");
    await t.clock.advance(GREETING_GRACE_MS - PLAYED_GRACE_MS);
    expect(t.session.currentState).toBe("hoert-zu");
    expect(t.logs.some(l => /^Telefonhörer: Begrüßung nicht bestätigt \(kein played nach \d+ ms\)$/.test(l))).toBe(true);
  });

  test("Browser-Stimme: Begrüßung als Text gesendet", async () => {
    const t = setup({ line: { greeting: "Hallo, ich höre.", speak: null } });
    await t.ready();
    expect(t.logs).toContain("Telefonhörer: Begrüßung als Text gesendet (Browser-Stimme)");
  });

  test("Ins-Wort-Fallen: kein „abgespielt“ und kein „nicht bestätigt“", async () => {
    const t = setup({ line: { greeting: "Hallo, ich höre." } });
    await t.ready();
    t.send({ type: "interrupt" });
    await flush();
    await t.clock.advance(GREETING_GRACE_MS * 2);
    expect(t.logs.some(l => l.includes("Begrüßung abgespielt") || l.includes("Begrüßung nicht bestätigt"))).toBe(false);
  });
});
