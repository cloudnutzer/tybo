/**
 * Telefonhörer stumm in beide Richtungen (Hotfix #1031), Browserseite mit
 * Attrappen (tests/call-mode-fixture.ts):
 * - Ton vor dem Spieler (Mikrofon-Frage der iPhone-App, Worklets laden)
 *   wartet und spielt danach, statt still zu verfallen
 * - Wächter: Uhr des AudioContext steht → fortsetzen, neu aufbauen (mit dem
 *   offenen Mikrofon), dann „Ich höre dich nicht“ und die Browser-Stimme;
 *   Mikrofon vom System stumm → neu aufbauen, dann der Hinweis
 * - Diagnose diag an den Server: bereit, Prüfung, Auflegen, nur bekannte
 *   Felder (der Server behält jedes)
 * - Lebenszeichen des Aufnahme-Worklets (createCallStats)
 */
import { describe, expect, test } from "bun:test";
import { parseCallMessage } from "../src/web/call-protocol";
import { CALL_RELEASED, CALL_STATUS, callHarness } from "./call-mode-fixture";
import { FakeStream, WORKLET_SOURCE } from "./speech-mode-fixture";

type Harness = ReturnType<typeof callHarness>;

/** Uhr am letzten AudioContext setzen */
function clock(h: Harness, value: number, state = "running") {
  const ctx = h.fakes.contexts.at(-1);
  ctx.currentTime = value;
  ctx.state = state;
  return ctx;
}

/** Lebenszeichen des Aufnahme-Worklets (ohne Laufnummer) */
async function stats(h: Harness, channels = 1, peak = 0.01) {
  h.vadNode().port.onmessage?.({ data: { type: "stats", blocks: 188, channels, peak } });
  await h.flush();
}

/** n Sekunden: Uhr läuft weiter, das Worklet meldet sich jede Sekunde */
async function running(h: Harness, seconds: number, channels = 1) {
  for (let i = 0; i < seconds; i++) {
    const ctx = h.fakes.contexts.at(-1);
    ctx.currentTime = (typeof ctx.currentTime === "number" ? ctx.currentTime : 0) + 1;
    if (!ctx.state) ctx.state = "running";
    await stats(h, channels);
    await h.advance(1000);
  }
}

/** n Sekunden: Uhr steht, kein Lebenszeichen */
async function stuck(h: Harness, seconds: number) {
  for (let i = 0; i < seconds; i++) await h.advance(1000);
}

async function ready(h: Harness, status: any = CALL_STATUS) {
  h.ws().receive({ type: "ready", model: "claude-sonnet-5-5", via: "api", stt: "parakeet", tts: status.tts.where, sampleRate: 24000 });
  await h.flush();
}

/** Server spricht Abschnitt id mit Ton */
async function serverSays(h: Harness, id: number, text: string) {
  const ws = h.ws();
  ws.receive({ type: "state", state: "spricht" });
  ws.receive({ type: "sentence", id, text });
  ws.receive({ type: "audio_begin", id });
  ws.receiveBinary(4800);
  ws.receive({ type: "audio_end", id });
  await h.flush();
}

describe("Ton vor dem Spieler (Mikrofon-Frage)", () => {
  test("Begrüßung wartet und spielt, sobald der Spieler steht; played geht hinaus", async () => {
    const h = callHarness({ microphone: "manual", ios: true });
    await h.start();
    await ready(h);
    await serverSays(h, 1, "Hallo Alex, ich höre.");
    // Noch kein Spieler: vorher fiel der Ton hier still weg
    expect(h.playerNode()).toBeUndefined();
    expect(h.view().label).toBe("Verbindet …");
    h.fakes.mic.pending[0]!.resolve(new FakeStream());
    await h.flush();
    // Erst die Laufnummer, dann der wartende Abschnitt in Reihenfolge
    expect(h.player().map(m => m.type)).toEqual(["flush", "begin", "audio", "end"]);
    expect(h.player()[1]).toEqual({ type: "begin", id: 1 });
    expect(h.player()[2].buffer.byteLength).toBe(4800);
    await h.played("begin", 1);
    expect(h.view().lines).toEqual([{ who: "tybo", text: "Hallo Alex, ich höre." }]);
    await h.played("played", 1);
    expect(h.ws().json().at(-1)).toEqual({ type: "played", id: 1 });
    h.mode.hangUp();
    const last = h.ws().diags().at(-1);
    expect(last).toMatchObject({ moment: "aufgelegt", greeting: "gespielt", begins: 1, played: 1, env: "webapp" });
  });

  test("hört der Server schon zu, bevor der Spieler steht, verfällt der wartende Ton (sonst käme er mitten ins Zuhören)", async () => {
    const h = callHarness({ microphone: "manual" });
    await h.start();
    await ready(h);
    await serverSays(h, 1, "Hallo, ich höre.");
    h.ws().receive({ type: "state", state: "hoert-zu" });
    await h.flush();
    h.fakes.mic.pending[0]!.resolve(new FakeStream());
    await h.flush();
    expect(h.player().map(m => m.type)).toEqual(["flush"]);
    expect(h.view().phase).toBe("listening");
  });

  test("Unterbrechen und Auflegen leeren den wartenden Ton", async () => {
    const h = callHarness({ microphone: "manual" });
    await h.start();
    await ready(h);
    await serverSays(h, 1, "Hallo, ich höre.");
    expect(h.mode.state.backlog.length).toBe(3);
    h.mode.tap();
    expect(h.mode.state.backlog.length).toBe(0);
    await serverSays(h, 2, "Noch ein Satz.");
    h.mode.hangUp();
    expect(h.mode.state.backlog.length).toBe(0);
    h.fakes.mic.pending[0]!.resolve(new FakeStream());
    await h.flush();
    expect(h.released()).toEqual(CALL_RELEASED);
  });
});

describe("Wächter: AudioContext steht", () => {
  test("erst fortsetzen, dann neu aufbauen mit dem offenen Mikrofon, danach läuft das Gespräch", async () => {
    const h = callHarness();
    await h.listening();
    const first = clock(h, 5);
    const resumedAtStart = first.resumed;
    await stuck(h, 3);
    // Schritt 1: fortsetzen, Diagnose „ton-steht“
    expect(first.resumed).toBe(resumedAtStart + 1);
    expect(h.ws().diags().map(d => d.moment)).toEqual(["bereit", "ton-steht"]);
    expect(h.ws().diags().at(-1)).toMatchObject({ context: "running", clock: false, capture: true, resumes: 1 });
    await stuck(h, 3);
    // Schritt 2: neuer Kontext, neue Worklets, dasselbe Mikrofon (keine zweite Frage)
    expect(h.fakes.contexts.length).toBe(2);
    expect(first.closed).toBe(true);
    expect(h.fakes.mic.calls.length).toBe(1);
    expect(h.tracks().map(t => t.stopped)).toEqual([false]);
    expect(h.ws().diags().map(d => d.moment).filter(m => m !== "pruefung")).toEqual(["bereit", "ton-steht", "neu-aufgebaut"]);
    expect(h.ws().diags().at(-1)).toMatchObject({ rebuilds: 1 });
    expect(h.view()).toMatchObject({ phase: "listening", note: "" });
    // Der neue Kontext läuft: keine weiteren Eingriffe, die Erkennung ist scharf
    await running(h, 8);
    expect(h.fakes.contexts.length).toBe(2);
    expect(h.vad()).toMatchObject({ active: true, strict: false });
    await h.utter();
    expect(h.ws().types().slice(-2)).toEqual(["utterance_pause", "utterance_end"]);
  });

  test("bleibt er auch nach dem Neuaufbau stehen: „Ich höre dich nicht“, Browser-Stimme spricht, Tipp baut neu auf", async () => {
    const h = callHarness();
    await h.listening();
    clock(h, 1);
    await stuck(h, 6);
    expect(h.fakes.contexts.length).toBe(2);
    clock(h, 1);
    await stuck(h, 6);
    expect(h.view()).toMatchObject({ note: h.api.CALL_TEXT.micSilent, tappable: true });
    expect(h.mode.state.playerDead).toBe(true);
    expect(h.ws().diags().at(-1)).toMatchObject({ moment: "aufgegeben", fallback: true });
    // Der nächste Satz kommt über die Browser-Stimme; sein Ton fällt weg; played nach dem Sprechen
    await h.speaking("Ich bin da.", 7);
    h.ws().receive({ type: "audio_begin", id: 7 });
    h.ws().receiveBinary(4800);
    h.ws().receive({ type: "audio_end", id: 7 });
    await h.flush();
    expect(h.player().filter(m => m.type === "audio")).toEqual([]);
    const spoken = h.fakes.synth.spoken;
    expect(spoken.map(u => u.text)).toEqual(["Ich bin da."]);
    spoken[0]!.onend?.();
    await h.flush();
    expect(h.ws().json().at(-1)).toEqual({ type: "played", id: 7 });
    // Tipp: Aufnahme neu (im Tipp entsteht ein neuer Kontext), nicht unterbrechen
    const interrupts = h.ws().types().filter(t => t === "interrupt").length;
    h.mode.tap();
    await h.flush();
    expect(h.fakes.contexts.length).toBe(3);
    expect(h.ws().types().filter(t => t === "interrupt").length).toBe(interrupts);
    expect(h.view().note).not.toBe(h.api.CALL_TEXT.micSilent);
  });

  test("Kontext meldet suspended, während die Seite sichtbar ist: gleich fortsetzen (nicht auflegen)", async () => {
    const h = callHarness();
    await h.listening();
    const ctx = clock(h, 1, "suspended");
    const before = ctx.resumed;
    ctx.onstatechange();
    await h.advance(300);
    expect(ctx.resumed).toBe(before + 1);
    expect(h.view().phase).toBe("listening");
    // Unsichtbar bleibt es beim Auflegen wie bisher
    h.mode.visibility(false);
    await h.flush();
    expect(h.view()).toMatchObject({ phase: "ended", note: h.api.CALL_TEXT.background });
  });

  test("ohne Uhr am Kontext (alte Browser, Attrappen) greift der Wächter nie ein", async () => {
    const h = callHarness();
    await h.listening();
    await h.advance(60_000);
    expect(h.fakes.contexts.length).toBe(1);
    expect(h.view().note).toBe("");
  });
});

describe("Wächter: Mikrofon stumm", () => {
  test("vom System stumm geschaltete Spur: einmal neu aufbauen mit neuem Mikrofon, danach der Hinweis; kommt wieder Ton, verschwindet er", async () => {
    const h = callHarness();
    await h.listening();
    clock(h, 0);
    h.tracks()[0]!.muted = true;
    h.tracks()[0]!.onmute?.();
    await running(h, 6);
    expect(h.ws().diags().map(d => d.moment)).toContain("mikrofon-still");
    expect(h.ws().diags().find(d => d.moment === "mikrofon-still")).toMatchObject({ trackMuted: true, trackMutes: 1 });
    // Die stumme Spur taugt nicht: neues Mikrofon, die alte Spur ist gestoppt
    expect(h.fakes.mic.calls.length).toBe(2);
    expect(h.tracks()[0]!.stopped).toBe(true);
    // Auch die neue Spur bleibt stumm: Hinweis statt weiterer Versuche
    h.tracks()[1]!.muted = true;
    clock(h, 0);
    await running(h, 6);
    expect(h.view().note).toBe(h.api.CALL_TEXT.micSilent);
    expect(h.fakes.mic.calls.length).toBe(2);
    // Ton kommt wieder an: Hinweis weg
    h.tracks()[1]!.muted = false;
    await running(h, 1);
    expect(h.view().note).toBe("");
  });

  test("reine Stille zählt nicht (iOS darf ein ruhiges Zimmer auf Null drücken), Stumm per Knopf auch nicht", async () => {
    const h = callHarness();
    await h.listening();
    clock(h, 0);
    for (let i = 0; i < 10; i++) {
      h.fakes.contexts.at(-1).currentTime += 1;
      await stats(h, 1, 0);
      await h.advance(1000);
    }
    h.mode.mute(true);
    await running(h, 8, 0);
    expect(h.fakes.contexts.length).toBe(1);
    expect(h.ws().diags().map(d => d.moment)).not.toContain("mikrofon-still");
  });
});

describe("Diagnose an den Server", () => {
  test("bereit, Prüfung nach 6 s, Auflegen vor hangup; Zähler und Umgebung; der Server behält jedes Feld", async () => {
    const h = callHarness({ audioSession: "ok" });
    await h.listening();
    clock(h, 0);
    await running(h, 6);
    await h.utter();
    h.mode.hangUp();
    const all = h.ws().allJson().map(m => m.type);
    expect(all.at(-1)).toBe("hangup");
    expect(all.at(-2)).toBe("diag");
    const diags = h.ws().diags();
    expect(diags.map(d => d.moment)).toEqual(["bereit", "pruefung", "aufgelegt"]);
    expect(diags[0]).toMatchObject({ capture: true, env: "browser", session: "play-and-record", route: "audio" });
    expect(diags[1]).toMatchObject({ clock: true, blocks: 188 * 6, channels: 1, peak: 0.01 });
    expect(diags[2]).toMatchObject({ speechStarts: 1, chunks: 3, speechEnds: 1 });
    for (const d of diags) {
      const parsed = parseCallMessage(JSON.stringify(d)) as { type: string; fields: Record<string, unknown> };
      expect(parsed.type).toBe("diag");
      const { type, ...rest } = d;
      expect(parsed.fields).toEqual(rest);
      expect(JSON.stringify(d).length).toBeLessThan(4096);
    }
  });

  test("vor ready keine Diagnose (der Server kennt das Gespräch noch nicht)", async () => {
    const h = callHarness();
    await h.start();
    h.mode.hangUp();
    expect(h.ws().diags()).toEqual([]);
  });

  test("Umgebung: Hülle, Web-App, Safari am iPhone", async () => {
    const shell = callHarness();
    shell.win.document = { documentElement: { getAttribute: (n: string) => (n === "data-tybo-shell" ? "ios" : null) } };
    shell.win.navigator.userAgent = "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X)";
    expect(shell.api.callEnvironment(shell.win)).toBe("huelle");
    const app = callHarness({ ios: true });
    expect(app.api.callEnvironment(app.win)).toBe("webapp");
    const safari = callHarness();
    safari.win.navigator.userAgent = "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X)";
    expect(safari.api.callEnvironment(safari.win)).toBe("safari");
    expect(callHarness().api.callEnvironment({})).toBe("browser");
  });
});

describe("Lebenszeichen des Aufnahme-Worklets", () => {
  const { createCallStats } = new Function(WORKLET_SOURCE + "\nreturn { createCallStats };")();

  test("meldet alle n Blöcke Blockzahl, Kanäle und Spitze seit der letzten Meldung", () => {
    const seen: any[] = [];
    const st = createCallStats(3, (m: any) => seen.push(m));
    const block = (v: number) => [Float32Array.from([0, v, -v / 2])];
    st.block(block(0.2));
    st.block(block(-0.5));
    expect(seen).toEqual([]);
    st.block([]);
    expect(seen).toEqual([{ type: "stats", blocks: 3, channels: 1, peak: 0.5 }]);
    st.block([]);
    st.block([]);
    st.block(undefined);
    expect(seen[1]).toEqual({ type: "stats", blocks: 3, channels: 0, peak: 0 });
  });

  test("Spitze höchstens 1, NaN zählt nicht", () => {
    const seen: any[] = [];
    const st = createCallStats(1, (m: any) => seen.push(m));
    st.block([Float32Array.from([NaN, 3])]);
    expect(seen[0]).toEqual({ type: "stats", blocks: 1, channels: 1, peak: 1 });
  });
});
