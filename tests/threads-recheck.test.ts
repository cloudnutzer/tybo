import { test, expect, describe, beforeEach, afterEach } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import type { AuxPurpose, AuxResult } from "../src/lib/aux-model";
import {
  buildRecheckPrompt,
  formatEvidence,
  gatherEvidence,
  jobsSinceIn,
  messagePlace,
  parseRecheckVerdict,
  recheckThread,
  remindRecheck,
  webMessagesSince,
  searchQuery,
  webSearchSince,
  RECHECK_EVIDENCE_CHARS,
  RECHECK_MEMORY_MAX,
  RECHECK_MESSAGE_CHARS,
  type EvidenceJob,
  type EvidenceSearch,
  type EvidenceMemory,
  type EvidenceMessage,
  type ThreadEvidence,
  type ThreadRecheckDeps,
} from "../src/lib/threads/recheck";
import { ConversationStore } from "../src/web/store";
import { fakeClock, gate } from "./call-fixture";

// Prüfung vor einer Erinnerung (Nachtrag zu Entscheidung 0025): callAux und
// alle Belegquellen sind Attrappen, nie ein echtes Modell oder ein echter Speicher.

const CREATED = Date.parse("2026-11-21T19:00:00Z");
const NOW = new Date("2026-11-25T09:00:00Z");
// Fall Nr. 18 aus data/threads.json vom 29.11.2026
const THREAD = {
  id: "Faden18abc",
  topic: "Umstellung auf Opus 5.5 high",
  context: "tybo wurde auf Opus 5.5 high umgestellt.",
  question: "Soll die Umstellung auf Opus 5.5 high später erneut angesagt werden, damit sie im Gedächtnis festgehalten wird?",
  createdAt: CREATED,
};

let calls: { purpose: AuxPurpose; prompt: string; opts: unknown }[];
let logs: string[];

beforeEach(() => {
  calls = [];
  logs = [];
});

const msg = (at: string, role: "user" | "assistant", text: string, place = "Topic 7"): EvidenceMessage => ({ at, role, place, text });

function deps(
  reply: string | (() => Promise<AuxResult>),
  sources: { messages?: EvidenceMessage[] | Error; memory?: EvidenceMemory | Error; jobs?: EvidenceJob[] | Error; search?: EvidenceSearch | Error } = {},
  extra: Partial<ThreadRecheckDeps> = {}
): Partial<ThreadRecheckDeps> {
  const src = <T>(v: T | Error | undefined, empty: T) => async () => {
    if (v instanceof Error) throw v;
    return v ?? empty;
  };
  return {
    callAux: async (purpose, prompt, opts) => {
      calls.push({ purpose, prompt, opts });
      return typeof reply === "string" ? { text: reply, isError: false } : reply();
    },
    messagesSince: src(sources.messages, []),
    memorySince: src(sources.memory, { facts: [], goals: [] }),
    jobsSince: src(sources.jobs, []),
    searchSince: src(sources.search, { facts: [], messages: [] }),
    now: () => NOW,
    timeZone: () => "Europe/Berlin",
    timeoutMs: 1_000,
    log: m => logs.push(m),
    ...extra,
  };
}

const FACT_SAVED: EvidenceMemory = { facts: [{ at: "2026-11-21T19:20:00Z", text: "tybo läuft seit 21.11.2026 mit Opus 5.5 high (config/settings.json)" }], goals: [] };

describe("Ergebnis", () => {
  test("erledigt mit Begründung: done, ein Aufruf mit Zweck threads", async () => {
    const r = await recheckThread(THREAD, deps(JSON.stringify({ open: false, evidence: "Fakt vom 21.11. hält die Umstellung fest." }), { memory: FACT_SAVED }));
    expect(r).toEqual({ status: "done", evidence: "Fakt vom 21.11. hält die Umstellung fest." });
    expect(calls.length).toBe(1);
    expect(calls[0].purpose).toBe("threads");
    expect(calls[0].opts).toMatchObject({ quiet: true });
  });

  test("offen: open", async () => {
    const r = await recheckThread(THREAD, deps(JSON.stringify({ open: true, evidence: "" }), { messages: [msg("2026-11-22T10:00:00Z", "user", "Was gibt es Neues?")] }));
    expect(r).toEqual({ status: "open" });
  });

  test("ungültiges JSON, Fehler, Ausnahme, Zeitüberschreitung: failed, je eine Log-Zeile nur mit Faden-ID", async () => {
    const m = { memory: FACT_SAVED };
    expect(await recheckThread(THREAD, deps("Ja, erledigt.", m))).toEqual({ status: "failed", reason: "ungültige Antwort" });
    expect(await recheckThread(THREAD, deps(async () => ({ text: "", isError: true }), m))).toEqual({ status: "failed", reason: "fehler" });
    expect(await recheckThread(THREAD, deps(async () => { throw new Error(THREAD.question); }, m))).toEqual({ status: "failed", reason: "fehler" });
    const clock = fakeClock();
    const scheduled = gate<number>();
    let finished = false;
    const pending = recheckThread(THREAD, deps(() => new Promise(() => {}), m, {
      timeoutMs: 1,
      setTimer: (fn, ms) => {
        const timer = clock.setTimeout(fn, ms);
        scheduled.open(ms);
        return () => clock.clearTimeout(timer);
      },
    })).then(result => { finished = true; return result; });
    expect(await scheduled.promise).toBe(5_001);
    await clock.advance(5_000);
    expect(finished).toBe(false);
    expect(logs.length).toBe(3);
    await clock.advance(1);
    expect(await pending).toEqual({ status: "failed", reason: "zeitüberschreitung" });
    expect(clock.pending()).toBe(0);
    expect(logs.length).toBe(4);
    for (const line of logs) {
      expect(line).toContain(THREAD.id);
      expect(line).not.toContain("Opus");
      expect(line).not.toContain("Umstellung");
    }
  });

  test("Erfolg und Fehler vor der Schutzfrist melden den Zeitgeber ab", async () => {
    for (const fails of [false, true]) {
      const clock = fakeClock();
      const scheduled = gate<void>();
      const answer = gate<AuxResult>();
      const pending = recheckThread(THREAD, deps(() => answer.promise, { memory: FACT_SAVED }, {
        setTimer: (fn, ms) => {
          expect(ms).toBe(6_000);
          const timer = clock.setTimeout(fn, ms);
          scheduled.open();
          return () => clock.clearTimeout(timer);
        },
      }));
      await scheduled.promise;
      await clock.advance(5_999);
      answer.open({ text: '{"open": true}', isError: fails });
      expect(await pending).toEqual(fails ? { status: "failed", reason: "fehler" } : { status: "open" });
      expect(clock.pending()).toBe(0);
      const count = logs.length;
      await clock.advance(6_000);
      expect(logs.length).toBe(count);
    }
  });

  test("Nebenmodell abgeschaltet: disabled, keine Log-Zeile", async () => {
    const r = await recheckThread(THREAD, deps(async () => ({ text: "", isError: true, disabled: true }), { memory: FACT_SAVED }));
    expect(r).toEqual({ status: "disabled" });
    expect(logs).toEqual([]);
  });

  test("seit dem Anlegen nichts passiert: kein Aufruf", async () => {
    const r = await recheckThread(THREAD, deps("{}", { messages: [msg("2026-11-20T10:00:00Z", "user", "älter als der Faden")] }));
    expect(r).toEqual({ status: "no-evidence" });
    expect(calls.length).toBe(0);
  });

  test("keine Quelle lesbar: failed, kein Aufruf", async () => {
    const boom = new Error("weg");
    const r = await recheckThread(THREAD, deps("{}", { messages: boom, memory: boom, jobs: boom }));
    expect(r).toEqual({ status: "failed", reason: "keine Quelle" });
    expect(calls.length).toBe(0);
  });

  test("eine Quelle nicht lesbar: die anderen zählen, im Prompt steht „nicht lesbar“, ins Log nur der Name der Quelle", async () => {
    const r = await recheckThread(THREAD, deps(JSON.stringify({ open: false, evidence: "Fakt" }), { messages: new Error("x"), memory: FACT_SAVED }));
    expect(r.status).toBe("done");
    expect(calls[0].prompt).toContain("(nicht lesbar)");
    expect(logs).toEqual([`Faden ${THREAD.id}: Prüfung ohne Nachrichten`]);
  });

  test("remindRecheck: nur done ergibt done, alles andere open", async () => {
    expect(await remindRecheck(deps(JSON.stringify({ open: false, evidence: "x" }), { memory: FACT_SAVED }))(THREAD as never)).toBe("done");
    expect(await remindRecheck(deps(JSON.stringify({ open: true }), { memory: FACT_SAVED }))(THREAD as never)).toBe("open");
    expect(await remindRecheck(deps("kaputt", { memory: FACT_SAVED }))(THREAD as never)).toBe("open");
    expect(await remindRecheck(deps(async () => ({ text: "", isError: true, disabled: true }), { memory: FACT_SAVED }))(THREAD as never)).toBe("open");
    expect(await remindRecheck(deps("{}"))(THREAD as never)).toBe("open");
  });
});

describe("Antwort streng geprüft", () => {
  test("gültige Formen", () => {
    expect(parseRecheckVerdict('{"open": true}')).toEqual({ open: true });
    expect(parseRecheckVerdict('{"open": true, "evidence": null}')).toEqual({ open: true });
    expect(parseRecheckVerdict('{"open": false, "evidence": " Job meldet Erfolg. "}')).toEqual({ open: false, evidence: "Job meldet Erfolg." });
    expect(parseRecheckVerdict('```json\n{"open": false, "evidence": "x"}\n```')).toEqual({ open: false, evidence: "x" });
  });

  test("ungültig: kein Objekt, eingebettet, open kein boolean, erledigt ohne Begründung, Begründung kein Text", () => {
    for (const text of [
      "",
      "erledigt",
      "[]",
      '[{"open": false, "evidence": "x"}]',
      'Ergebnis: {"open": false, "evidence": "x"}',
      '{"open": "false", "evidence": "x"}',
      '{"open": false}',
      '{"open": false, "evidence": "  "}',
      '{"open": false, "evidence": 3}',
      '{"open": true, "evidence": ["x"]}',
    ]) {
      expect(parseRecheckVerdict(text)).toBeNull();
    }
  });

  test("Begründung wird auf 300 Zeichen gekürzt", () => {
    const v = parseRecheckVerdict(JSON.stringify({ open: false, evidence: "x".repeat(1_000) }));
    expect(v && !v.open && v.evidence.length).toBe(300);
  });
});

describe("Belege und Prompt", () => {
  test("nur Belege ab dem Anlegen; Fakten, Ziele, Jobs und Nachrichten aller Gespräche im Prompt", async () => {
    const evidence = await gatherEvidence(new Date(CREATED), {
      messagesSince: async () => [
        msg("2026-11-24T08:00:00Z", "user", "Regelzeit #247 bis #249: alle drei wie vorgeschlagen.", "Topic 12"),
        msg("2026-11-23T08:00:00Z", "assistant", "Ich habe die Umstellung erledigt.", "Web-Gespräch"),
        msg("2026-11-20T08:00:00Z", "user", "VOR DEM FADEN"),
      ],
      memorySince: async () => ({ facts: FACT_SAVED.facts, goals: [{ at: "2026-11-24T09:00:00Z", text: "nota.win live schalten" }] }),
      jobsSince: async () => [{ at: "2026-11-24T10:00:00Z", title: "nota.win und audio.win zusammenlegen", outcome: "success", report: "Live seit heute." }],
    });
    const prompt = buildRecheckPrompt({ thread: THREAD, evidence, now: NOW, timeZone: "Europe/Berlin" });
    expect(prompt).toContain(THREAD.question);
    expect(prompt).toContain("2026-11-25 (Mittwoch)");
    expect(prompt).toContain("2026-11-21 19:00");
    expect(prompt).toContain("tybo läuft seit 21.11.2026 mit Opus 5.5 high");
    expect(prompt).toContain("Seitdem erreichte Ziele:\n- [2026-11-24 09:00] nota.win live schalten");
    expect(prompt).toContain("nota.win und audio.win zusammenlegen (success): Live seit heute.");
    expect(prompt).toContain("[2026-11-24 08:00, Topic 12] Nutzer: Regelzeit #247 bis #249");
    expect(prompt).toContain("[2026-11-23 08:00, Web-Gespräch] Assistent: Ich habe die Umstellung erledigt.");
    expect(prompt).not.toContain("VOR DEM FADEN");
    // Regeln: anderswo beantwortet zählt, Wiederholen durch den Assistenten nicht, im Zweifel offen
    expect(prompt).toContain("auch in einem anderen Gespräch");
    expect(prompt).toContain("der Assistent die Frage nur wiederholt, ankündigt oder anbietet");
    expect(prompt).toContain("Im Zweifel offen.");
    expect(prompt).toContain('{"open": true|false, "evidence":');
  });

  test("Nachrichten gekürzt und im Zeichenbudget, neueste zuerst; der Rest als ausgelassen gezählt", () => {
    const messages = Array.from({ length: 200 }, (_, i) => msg(new Date(CREATED + (200 - i) * 60_000).toISOString(), "user", `Nachricht ${i} ` + "x".repeat(2_000)));
    const evidence: ThreadEvidence = { messages, memory: { facts: [], goals: [] }, jobs: [], unavailable: [] };
    const text = formatEvidence(evidence);
    expect(text.length).toBeLessThanOrEqual(RECHECK_EVIDENCE_CHARS + 500);
    expect(text).toContain("Nachricht 0 ");
    expect(text).not.toContain("Nachricht 199 ");
    expect(text).toMatch(/\(\d+ weitere ausgelassen\)/);
    const first = text.split("\n").find(l => l.includes("Nachricht 0 "))!;
    expect(first.length).toBeLessThan(RECHECK_MESSAGE_CHARS + 60);
  });

  test("leere Quellen heißen „keine“, unlesbare „nicht lesbar“", () => {
    const text = formatEvidence({ messages: [], memory: { facts: [], goals: [] }, jobs: [], unavailable: ["Jobs"] });
    expect(text).toContain("Seitdem gespeicherte Fakten:\n(keine)");
    expect(text).toContain("Seitdem beendete Hintergrund-Jobs:\n(nicht lesbar)");
  });

  test("Ort einer Nachricht nur aus Metadaten", () => {
    expect(messagePlace({ channel: "web" }, null)).toBe("Web-Gespräch");
    expect(messagePlace({ topicId: 7 }, 7)).toBe("Topic 7");
    expect(messagePlace({}, 1)).toBe("General");
    expect(messagePlace(null, null)).toBe("Telegram");
  });
});

describe("Standardquellen ohne Datenbank", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "tybo-recheck-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  test("Web-Gespräche: nur Nachrichten ab dem Zeitpunkt, ohne Meldungen, neueste zuerst", async () => {
    let clock = Date.parse("2026-11-20T10:00:00Z");
    const store = new ConversationStore({ dir, now: () => clock });
    const c = await store.createConversation("general");
    await store.appendMessage(c.id, { role: "user", text: "alt" });
    clock = Date.parse("2026-11-22T10:00:00Z");
    await store.appendMessage(c.id, { role: "user", text: "Ja, live schalten." });
    clock = Date.parse("2026-11-22T10:01:00Z");
    await store.appendMessage(c.id, { role: "assistant", text: "Ist live." });
    await store.appendMessage(c.id, { role: "assistant", text: "Meldung", kind: "notice", source: "befehl" });
    const out = await webMessagesSince(new Date(CREATED), dir);
    expect(out.map(m => [m.role, m.text, m.place])).toEqual([
      ["assistant", "Ist live.", "Web-Gespräch"],
      ["user", "Ja, live schalten.", "Web-Gespräch"],
    ]);
  });

  test("Jobs: nur beendete ab dem Zeitpunkt, mit Titel, Ausgang und Anfang des Berichts", async () => {
    const write = (id: string, status: Record<string, unknown>, report?: string) => {
      const d = join(dir, "data", "jobs", id);
      mkdirSync(d, { recursive: true });
      writeFileSync(join(d, "status.json"), JSON.stringify({ version: 1, id, title: `Job ${id}`, createdAt: "2026-11-20T00:00:00Z", maxHours: 4, fullAccess: false, target: { chatId: "1" }, ...status }));
      if (report !== undefined) writeFileSync(join(d, "report.md"), report);
    };
    write("20261120-100000-aaaaaa", { phase: "ended", outcome: "success", endedAt: "2026-11-20T12:00:00Z" }, "zu alt");
    write("20261122-100000-bbbbbb", { phase: "ended", outcome: "success", endedAt: "2026-11-22T12:00:00Z" }, "Regelzeit #247 entschieden. " + "y".repeat(5_000));
    write("20261123-100000-cccccc", { phase: "running" });
    write("20261124-100000-dddddd", { phase: "ended", outcome: "failed", endedAt: "2026-11-24T12:00:00Z" });
    const out = await jobsSinceIn(dir, new Date(CREATED));
    expect(out.map(j => [j.title, j.outcome])).toEqual([
      ["Job 20261124-100000-dddddd", "failed"],
      ["Job 20261122-100000-bbbbbb", "success"],
    ]);
    expect(out[0].report).toBe("");
    expect(out[1].report.startsWith("Regelzeit #247 entschieden.")).toBe(true);
    expect(out[1].report.length).toBeLessThan(2_000);
  });
});

// Fall Nr. 16 aus data/threads.json vom 1.12.2026: am 24.11. entschieden, am
// 1.12. trotzdem erinnert, weil der Erledigungs-Fakt hinter 79 neueren Fakten
// und die Nachrichten hinter über 100 neueren lagen
describe("Suche nach der Frage", () => {
  const CREATED16 = Date.parse("2026-11-23T21:05:52Z");
  const NOW16 = new Date("2026-12-01T08:05:00Z");
  const THREAD16 = {
    id: "odxEaNtpXU",
    topic: "Formulierung im Hinweis zur natürlichen Verhütung",
    context: "Der Assistent fragt, ob im Hinweis zur natürlichen Verhütung „dafür“ durch „für natürliche Verhütung“ ersetzt werden soll.",
    question: "Soll im Hinweis zur natürlichen Verhütung „dafür“ durch „für natürliche Verhütung“ ersetzt werden?",
    createdAt: CREATED16,
  };
  const DONE_FACT = {
    at: "2026-11-24T06:14:56Z",
    text: "Regelzeit #310, angelegt 2026-11-24 auf Ja des Nutzers: im Hinweis unter Natürliche Verhütung wird das Wort dafür durch für natürliche Verhütung ersetzt. Die Frage ist damit entschieden und nicht mehr offen.",
  };
  const DONE_MESSAGE = msg("2026-11-24T06:07:00Z", "assistant", "Eingetragen als #310: „dafür“ wird durch „für natürliche Verhütung“ ersetzt.", "Topic 3556");
  // Was seit dem 24.11. alles dazukam: 120 Nachrichten und 79 Fakten ohne Bezug, neueste zuerst
  const noiseMessages = Array.from({ length: 120 }, (_, i) =>
    msg(new Date(NOW16.getTime() - (i + 1) * 30 * 60_000).toISOString(), i % 2 ? "assistant" : "user", `Pipeline-Lauf ${i}: alles grün. ` + "z".repeat(300), "Topic 9628")
  );
  const noiseFacts = Array.from({ length: 79 }, (_, i) => ({ at: new Date(NOW16.getTime() - (i + 1) * 90 * 60_000).toISOString(), text: `Fakt ohne Bezug Nummer ${i}` }));
  // Die neuesten Quellen schneiden wie die echten: 100 Nachrichten, die Fakten seit createdAt
  const newest = {
    messages: noiseMessages.slice(0, 100),
    memory: { facts: [...noiseFacts, DONE_FACT], goals: [] },
  };
  const deps16 = (reply: string, search: EvidenceSearch | Error, extra: Partial<ThreadRecheckDeps> = {}) =>
    deps(reply, { ...newest, search }, { now: () => NOW16, ...extra });

  test("Suchtext: die Frage; eine kurze Frage bekommt das Thema davor", () => {
    expect(searchQuery(THREAD16)).toBe(THREAD16.question);
    expect(searchQuery({ topic: "Urlaub 2027", question: "Hamburg oder München?" })).toBe("Urlaub 2027: Hamburg oder München?");
    expect(searchQuery({ topic: "", question: "Hamburg oder München?" })).toBe("Hamburg oder München?");
  });

  test("Fall Nr. 16: ohne Suche fehlt der Erledigungs-Fakt im Prompt", async () => {
    await recheckThread(THREAD16, deps16(JSON.stringify({ open: true }), { facts: [], messages: [] }));
    expect(calls[0].prompt).not.toContain("Regelzeit #310");
  });

  test("Fall Nr. 16: die Suche liefert den Fakt, er steht vorn im Prompt, Ergebnis geschlossen", async () => {
    const queries: string[] = [];
    const r = await recheckThread(
      THREAD16,
      deps16(JSON.stringify({ open: false, evidence: "Fakt vom 24.11.: Regelzeit #310 auf Ja des Nutzers angelegt." }), new Error("ungenutzt"), {
        searchSince: async (query, since) => {
          queries.push(query);
          expect(since.getTime()).toBe(CREATED16);
          return { facts: [DONE_FACT], messages: [DONE_MESSAGE] };
        },
      })
    );
    expect(r).toEqual({ status: "done", evidence: "Fakt vom 24.11.: Regelzeit #310 auf Ja des Nutzers angelegt." });
    expect(queries).toEqual([THREAD16.question]);
    const prompt = calls[0].prompt;
    const searchAt = prompt.indexOf("Treffer der Suche nach der Frage, Fakten");
    expect(searchAt).toBeGreaterThan(0);
    expect(prompt.indexOf("Regelzeit #310")).toBeGreaterThan(searchAt);
    expect(prompt.indexOf("Regelzeit #310")).toBeLessThan(prompt.indexOf("Seitdem gespeicherte Fakten:"));
    expect(prompt).toContain("[2026-11-24 06:07, Topic 3556] Assistent: Eingetragen als #310");
    // nur einmal, nicht zusätzlich unter den neuesten Fakten
    expect(prompt.split("Regelzeit #310").length).toBe(2);
    // Regel: festgehaltene oder laufende Umsetzung einer Entscheidung zählt als beantwortet
    expect(prompt).toContain("in einem Issue, Fakt oder Job festgehalten oder umgesetzt wurde");
    expect(prompt).toContain("auch wenn die Umsetzung noch läuft");
    expect(prompt).toContain("Im Zweifel offen.");
  });

  test("Suchtreffer vor dem Anlegen werden verworfen, Duplikate entfernt", async () => {
    const older = { at: "2026-11-20T10:00:00Z", text: "ALTER FAKT zur natürlichen Verhütung" };
    const evidence = await gatherEvidence(
      new Date(CREATED16),
      {
        messagesSince: async () => [DONE_MESSAGE, msg("2026-11-25T10:00:00Z", "user", "Sonst noch was?")],
        memorySince: async () => ({ facts: [DONE_FACT], goals: [] }),
        jobsSince: async () => [],
        searchSince: async () => ({
          facts: [older, DONE_FACT, { ...DONE_FACT, text: `  ${DONE_FACT.text}  ` }],
          messages: [msg("2026-11-22T10:00:00Z", "user", "ALTE NACHRICHT zur Verhütung"), DONE_MESSAGE, DONE_MESSAGE],
        }),
      },
      THREAD16.question
    );
    expect(evidence.search!.facts).toEqual([DONE_FACT]);
    expect(evidence.search!.messages).toEqual([DONE_MESSAGE]);
    // was die Suche schon hat, fällt aus den neuesten Belegen heraus
    expect(evidence.memory.facts).toEqual([]);
    expect(evidence.messages.map(m => m.text)).toEqual(["Sonst noch was?"]);
    const text = formatEvidence(evidence);
    expect(text).not.toContain("ALTER FAKT");
    expect(text).not.toContain("ALTE NACHRICHT");
  });

  test("ohne Suchtext oder ohne Suchquelle: keine Suche, sie fehlt aber nicht", async () => {
    let searched = 0;
    const base = { messagesSince: async () => [], memorySince: async () => ({ facts: [], goals: [] }), jobsSince: async () => [] };
    const e1 = await gatherEvidence(new Date(CREATED16), { ...base, searchSince: async () => (searched++, { facts: [DONE_FACT], messages: [] }) }, "  ");
    const e2 = await gatherEvidence(new Date(CREATED16), base, THREAD16.question);
    expect(searched).toBe(0);
    expect(e1.unavailable).toEqual([]);
    expect(e2.unavailable).toEqual([]);
  });

  test("Suche wirft: Prüfung läuft mit den übrigen Belegen, Log nur „Prüfung ohne Suche“", async () => {
    const r = await recheckThread(THREAD16, deps16(JSON.stringify({ open: true }), new Error(THREAD16.question)));
    expect(r).toEqual({ status: "open" });
    expect(calls.length).toBe(1);
    expect(calls[0].prompt).toContain("Treffer der Suche nach der Frage, Fakten seitdem, passendste zuerst:\n(nicht lesbar)");
    expect(calls[0].prompt).toContain("Pipeline-Lauf 0:");
    expect(logs).toEqual([`Faden ${THREAD16.id}: Prüfung ohne Suche`]);
  });

  test("Suche läuft in die Zeitüberschreitung: Prüfung läuft mit den übrigen Belegen", async () => {
    const r = await recheckThread(
      THREAD16,
      deps16(JSON.stringify({ open: true }), new Error("ungenutzt"), { searchSince: () => new Promise(() => {}), searchTimeoutMs: 5 })
    );
    expect(r).toEqual({ status: "open" });
    expect(calls.length).toBe(1);
    expect(logs).toEqual([`Faden ${THREAD16.id}: Prüfung ohne Suche`]);
    const lines = calls[0].prompt.split("\n").filter(l => l.startsWith("- [") && l.includes("Fakt ohne Bezug"));
    expect(lines.length).toBe(RECHECK_MEMORY_MAX);
  }, 5_000);

  test("Budget: Suchtreffer bleiben drin, wenn viele neueste Nachrichten das Budget füllen würden", () => {
    const flood = Array.from({ length: 300 }, (_, i) => msg(new Date(NOW16.getTime() - i * 60_000).toISOString(), "user", `Flut ${i} ` + "x".repeat(2_000)));
    const evidence: ThreadEvidence = {
      messages: flood,
      memory: { facts: noiseFacts.slice(0, 30), goals: [] },
      jobs: [],
      search: { facts: [DONE_FACT], messages: [DONE_MESSAGE] },
      unavailable: [],
    };
    const text = formatEvidence(evidence);
    expect(text.length).toBeLessThanOrEqual(RECHECK_EVIDENCE_CHARS + 1_000);
    expect(text).toContain("Regelzeit #310");
    expect(text).toContain("Eingetragen als #310");
    expect(text).toMatch(/\(\d+ weitere ausgelassen\)/);
    expect(text.indexOf("Regelzeit #310")).toBeLessThan(text.indexOf("Flut 0 "));
  });

  test("seit dem Anlegen nur ein Suchtreffer: das reicht für eine Prüfung", async () => {
    const r = await recheckThread(THREAD16, deps(JSON.stringify({ open: false, evidence: "Fakt" }), { search: { facts: [DONE_FACT], messages: [] } }, { now: () => NOW16 }));
    expect(r.status).toBe("done");
    expect(calls.length).toBe(1);
  });

  test("Nachrichten, Gedächtnis und Jobs nicht lesbar: keine Prüfung, auch wenn die Suche lief", async () => {
    const boom = new Error("weg");
    const r = await recheckThread(THREAD16, deps("{}", { messages: boom, memory: boom, jobs: boom, search: { facts: [DONE_FACT], messages: [] } }, { now: () => NOW16 }));
    expect(r).toEqual({ status: "failed", reason: "keine Quelle" });
    expect(calls.length).toBe(0);
  });
});

describe("Suche ohne Datenbank", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "tybo-recheck-suche-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  test("Web-Gespräche: alle Nachrichten ab dem Zeitpunkt, nicht nur die neuesten 100, nach gemeinsamen Wörtern", async () => {
    let clock = Date.parse("2026-11-20T10:00:00Z");
    const store = new ConversationStore({ dir, now: () => clock });
    const c = await store.createConversation("general");
    await store.appendMessage(c.id, { role: "user", text: "Hinweis natürliche Verhütung: vor dem Faden" });
    clock = Date.parse("2026-11-24T06:00:00Z");
    await store.appendMessage(c.id, { role: "user", text: "Ja, im Hinweis zur natürlichen Verhütung bitte ersetzen." });
    for (let i = 0; i < 150; i++) {
      clock += 60_000;
      await store.appendMessage(c.id, { role: i % 2 ? "assistant" : "user", text: `Pipeline-Lauf ${i}` });
    }
    expect((await webMessagesSince(new Date(CREATED), dir)).some(m => m.text.includes("Verhütung"))).toBe(false);
    const hits = await webSearchSince("Soll im Hinweis zur natürlichen Verhütung „dafür“ ersetzt werden?", new Date("2026-11-23T21:05:52Z"), dir);
    expect(hits.map(m => m.text)).toEqual(["Ja, im Hinweis zur natürlichen Verhütung bitte ersetzen."]);
    expect(hits[0].place).toBe("Web-Gespräch");
  }, 30_000);
});
