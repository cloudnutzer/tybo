/**
 * Issue #322: der Tag `[REMIND: wann | Text]`. Belegt: Zeitangaben in
 * USER_TIMEZONE (Uhrzeit, Dauer, Tag mit und ohne Uhrzeit, Sommerzeit,
 * unlesbar); direkt angewendet legt er genau eine Erinnerung im Gespräch des
 * Turns an (Telegram-Topic, Web-Gespräch, Turn ohne Telegram, ohne Gespräch
 * der Direktchat); Turns ohne Telegram im Direktchat, im Topic und im
 * Web-Gespräch, direkt und nach Zustimmung, bis zur Zustellung nur in der
 * WebUI; aus fremden Inhalten nur als Vorschlag mit festem
 * Zeitpunkt und Vorschau, angelegt erst nach Zustimmung, verworfen nie;
 * unlesbare Zeiten legen nichts an. Dazu Anzeige-Filter und Prompt.
 *
 * Ablage: die Datei unter einem Temp-Ordner (GO_PROJECT_ROOT), Vorschläge in
 * einer Temp-Datei; feste Uhr.
 */
import { afterAll, afterEach, beforeEach, describe, expect, setSystemTime, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decideReview, processTurnIntents, type IntentGateDeps } from "../src/lib/intent-gate";
import { processIntents, setMemoryFailureNotice, type IntentConversation } from "../src/lib/memory";
import { createMemoryChoices } from "../src/lib/memory/choices";
import { createReminderSender } from "../src/lib/reminder-choices";
import { listChoices, setChoicesFileForTests } from "../src/lib/choices";
import { sendAndRecord, type OutboxDeps } from "../src/lib/outbox";
import type { WebPost } from "../src/lib/review-choices";
import { createReminderPlanner } from "../src/lib/schedule/planner";
import { formatReminderList } from "../src/lib/schedule/overview";
import { describeReminder, fixReminderTimes, parseReminderTime, webOnlyChatId } from "../src/lib/schedule/remind";
import type { Message } from "../src/lib/store/types";
import { createUserDelivery } from "../src/lib/user-notify";
import { getScheduleStore, resetScheduleStore } from "../src/lib/schedule/store";
import { describeTags, setPendingReviewsFileForTests, setReviewNotifier, type ReviewProposal } from "../src/lib/session-distill";
import { stripControlTags } from "../src/web/markdown";
import { callMemoryNotice } from "../src/web/bot-call";
import { buildPromptContext } from "../src/lib/prompt-builder";
import { isolateAgentCatalog } from "./catalog-fixture";
import { PROTECTED_TAG_CONTEXTS } from "./fixtures/protected-tags";

isolateAgentCatalog();

const ZONE = "Europe/Berlin";
// Sonntag, 18.10.2026 12:00 in Berlin (UTC+2)
const NOW = Date.parse("2026-10-18T10:00:00.000Z");
const MIN = 60_000;
const WEB_ID = "3f2a9c1e-5b7d-4e8f-9a0b-1c2d3e4f5a6b";

const base = mkdtempSync(join(tmpdir(), "tybo-remind-tag-"));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const iso = (input: string, now = NOW, timeZone = ZONE) => parseReminderTime(input, { now: new Date(now), timeZone })?.toISOString();

describe("Zeitangaben", () => {
  test("Uhrzeit, Dauer und ISO wie parseWhen", () => {
    expect(iso("in 2 Minuten")).toBe("2026-10-18T10:02:00.000Z");
    expect(iso("in 3 Stunden")).toBe("2026-10-18T13:00:00.000Z");
    expect(iso("17:30")).toBe("2026-10-18T15:30:00.000Z");
    expect(iso("9 Uhr")).toBe("2026-10-19T07:00:00.000Z");
    expect(iso("um 9")).toBe("2026-10-19T07:00:00.000Z");
    expect(iso("5pm")).toBe("2026-10-18T15:00:00.000Z");
    expect(iso("2026-10-20T18:00:00Z")).toBe("2026-10-20T18:00:00.000Z");
  });

  test("Tag mit Uhrzeit", () => {
    expect(iso("morgen 9 Uhr")).toBe("2026-10-19T07:00:00.000Z");
    expect(iso("Morgen um 14:30")).toBe("2026-10-19T12:30:00.000Z");
    expect(iso("morgen um 9")).toBe("2026-10-19T07:00:00.000Z");
    expect(iso("morgen 9.30 Uhr")).toBe("2026-10-19T07:30:00.000Z");
    expect(iso("Freitag 8:15")).toBe("2026-10-23T06:15:00.000Z");
    expect(iso("tomorrow at 7pm")).toBe("2026-10-19T17:00:00.000Z");
    expect(iso("2026-10-20 18 Uhr")).toBe("2026-10-20T16:00:00.000Z");
  });

  test("nur ein Tag: 9 Uhr an diesem Tag", () => {
    expect(iso("morgen")).toBe("2026-10-19T07:00:00.000Z");
    expect(iso("in 3 Tagen")).toBe("2026-10-21T07:00:00.000Z");
    expect(iso("Montag")).toBe("2026-10-19T07:00:00.000Z");
  });

  test("über das Ende der Sommerzeit: Ortszeit bleibt", () => {
    // Samstag 24.10. 12:00, Sonntag 25.10. gilt wieder UTC+1
    const saturday = Date.parse("2026-10-24T10:00:00.000Z");
    expect(iso("morgen 9 Uhr", saturday)).toBe("2026-10-25T08:00:00.000Z");
    expect(iso("morgen 9 Uhr", saturday, "UTC")).toBe("2026-10-25T09:00:00.000Z");
  });

  test("unlesbar: undefined", () => {
    for (const bad of ["", "irgendwann", "morgen 25 Uhr", "morgen 9", "morgen 9.30", "13pm", "2026-02-30", "in drei Tagen"]) expect(iso(bad)).toBeUndefined();
  });

  test("Vorschlag: feste Zeitpunkte, unlesbare Tags fallen weg, andere bleiben", () => {
    const tags = "[REMEMBER: a]\n[REMIND: in 2 Stunden | Test]\n[REMIND: irgendwann | weg]\n[REMIND: morgen | ]";
    expect(fixReminderTimes(tags, { now: new Date(NOW), timeZone: ZONE })).toEqual({
      tags: "[REMEMBER: a]\n[REMIND: 2026-10-18T12:00:00.000Z | Test]",
      failures: [{ reason: "time" }, { reason: "format" }],
    });
    expect(describeReminder("2026-10-18T12:00:00.000Z | Test", { timeZone: ZONE })).toBe("Test (18.10. 14:00)");
    expect(describeReminder("irgendwann | Test", { timeZone: ZONE })).toBeNull();
  });
});

describe("deutsche Erinnerungsdaten (Issue #1070)", () => {
  for (const date of ["15.1.2027", "15.01.2027", "15.1.", "15.01.", "15. Januar", "15. Januar 2027", "15. Jan.", "15. Jan. 2027", "15. 1. 2027"]) {
    test(`${date}: ohne Uhrzeit sowie mit 9:00, 9 Uhr und am/um`, () => {
      for (const input of [date, `${date} 9:00`, `${date} 9 Uhr`, `am ${date} um 9:00`]) {
        expect(iso(input)).toBe("2027-01-15T08:00:00.000Z");
      }
    });
  }

  test("ein- und zweistellige Tage und Monate bleiben in deutscher Reihenfolge", () => {
    expect(iso("1.2.2027 9:00")).toBe("2027-02-01T08:00:00.000Z");
    expect(iso("01.02.2027 9:00")).toBe("2027-02-01T08:00:00.000Z");
    expect(iso("15. September 2027 9:00")).toBe("2027-09-15T07:00:00.000Z");
    expect(iso("15. MA\u0308RZ 2027 um 9 Uhr")).toBe("2027-03-15T08:00:00.000Z");
  });

  test("heute bleibt trotz vergangener Uhrzeit sofort fällig wie ein ISO-Datum", () => {
    for (const input of ["18.10.", "18. Oktober 9:00", "18.10. 9:00", "2026-10-18 9:00"]) {
      expect(iso(input)).toBe("2026-10-18T07:00:00.000Z");
    }
    expect(iso("17.10. 9:00")).toBe("2027-10-17T07:00:00.000Z");
    expect(iso("19.10. 9:00")).toBe("2026-10-19T07:00:00.000Z");
  });

  test("Jahreswechsel vor und nach Berliner Mitternacht", () => {
    const before = Date.parse("2026-12-31T22:30:00Z");
    const after = Date.parse("2026-12-31T23:30:00Z");
    expect(iso("31.12. 9:00", before)).toBe("2026-12-31T08:00:00.000Z");
    expect(iso("1.1. 9:00", before)).toBe("2027-01-01T08:00:00.000Z");
    expect(iso("1.1.", after)).toBe("2027-01-01T08:00:00.000Z");
    expect(iso("31.12. 9:00", after)).toBe("2027-12-31T08:00:00.000Z");
  });

  test("Schalttag ohne Jahr nur im gewählten Jahr, mit Jahr ausdrücklich", () => {
    expect(iso("29.2. 9:00")).toBeUndefined();
    expect(iso("29.2.2028 9:00")).toBe("2028-02-29T08:00:00.000Z");
    expect(iso("29.2. 9:00", Date.parse("2027-12-31T22:30:00Z"))).toBe("2028-02-29T08:00:00.000Z");
  });

  for (const input of ["30.2.2027", "30.2.", "31.4.", "31. April 2027", "0.1.2027", "15.13.2027", "15.1.27", "15. Januar 27", "15.1", "1/15/2027", "15. January 2027", "15. constructor"]) {
    test(`ungültiges Datum mit und ohne Uhrzeit: ${input}`, () => {
      expect(iso(input)).toBeUndefined();
      expect(iso(`${input} 9:00`)).toBeUndefined();
    });
  }

  test("Punkt-Uhrzeiten brauchen weiterhin Uhr, keine bloßen Stunden nach einem Datum", () => {
    for (const input of ["9.30", "15.10", "15.1.2027 9.30", "15.1.2027 9", "15.1.2027 25:00", "15.1.2027 9:60"]) {
      expect(iso(input)).toBeUndefined();
    }
    expect(iso("9.30 Uhr")).toBe("2026-10-19T07:30:00.000Z");
    expect(iso("15.1.2027 9.30 Uhr")).toBe("2027-01-15T08:30:00.000Z");
  });

  test("deutscher REMIND-Vorschlag wird fixiert und in der Vorschau lesbar", () => {
    const options = { now: new Date(NOW), timeZone: ZONE };
    expect(fixReminderTimes("[REMIND: 15.1.2027 9:00 | Pflanzen gießen]", options)).toEqual({
      tags: "[REMIND: 2027-01-15T08:00:00.000Z | Pflanzen gießen]", failures: [],
    });
    expect(describeReminder("15.1.2027 9:00 | Pflanzen gießen", options)).toBe("Pflanzen gießen (15.01. 09:00)");
  });
});

describe("Anwenden", () => {
  const saved = { ...process.env };
  let dir: string;
  let proposals: ReviewProposal[];
  let logs: string[];
  let notices: { where: IntentConversation; text: string }[];
  const gate: Partial<IntentGateDeps> = { log: line => logs.push(line), projectRoot: join(base, "projekt"), dmChatId: () => "4711" };
  const WEBFETCH = { uses: [{ name: "WebFetch" }], cwd: join(base, "projekt") };

  beforeEach(() => {
    setSystemTime(new Date(NOW));
    dir = mkdtempSync(join(base, "run-"));
    delete process.env.SUPABASE_URL;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    process.env.GO_PROJECT_ROOT = dir;
    process.env.USER_TIMEZONE = ZONE;
    process.env.TELEGRAM_BOT_TOKEN = "123:t";
    process.env.TELEGRAM_USER_ID = "4711";
    resetScheduleStore();
    setPendingReviewsFileForTests(join(dir, "pending-reviews.json"));
    proposals = [];
    logs = [];
    notices = [];
    setMemoryFailureNotice(async (where, text) => void notices.push({ where, text }));
    setReviewNotifier(async p => void proposals.push(p));
  });
  afterEach(() => {
    setSystemTime();
    setReviewNotifier(null);
    setMemoryFailureNotice(null);
    setPendingReviewsFileForTests(null);
    resetScheduleStore();
    for (const key of ["SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "GO_PROJECT_ROOT", "USER_TIMEZONE", "TELEGRAM_BOT_TOKEN", "TELEGRAM_USER_ID"]) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });

  const tasks = () => getScheduleStore().list();

  for (const foreign of [false, true]) {
    test(`deutsches Datum wird im Web-Gespräch gespeichert (${foreign ? "nach Zustimmung" : "direkt"})`, async () => {
      const outcome = await processTurnIntents("[REMIND: 15.1.2027 9:00 | Pflanzen gießen]", foreign ? WEBFETCH : { uses: [] }, { chatId: `web:${WEB_ID}`, origin: "Web" }, gate);
      expect(outcome).toBe(foreign ? "staged" : "applied");
      if (foreign) {
        expect(await tasks()).toEqual([]);
        expect(proposals[0].text).toContain("Pflanzen gießen (15.01. 09:00)");
        expect((await decideReview("ok", proposals[0].reviewId)).kind).toBe("applied");
      }
      const all = await tasks();
      expect(all).toHaveLength(1);
      expect(all[0]).toMatchObject({ chatId: `web:${WEB_ID}`, text: "Pflanzen gießen", dueAt: "2027-01-15T08:00:00.000Z", status: "pending" });
    });
  }

  test("derselbe REMIND: geschützt keine Erinnerung, im Fließtext genau eine im Topic", async () => {
    const tag = "[REMIND: in 2 Minuten | den Test]";
    const target = { chatId: "-1001234567890", topicId: 7, origin: "Telegram" };
    for (const { wrap } of PROTECTED_TAG_CONTEXTS) {
      expect(await processTurnIntents(wrap(tag), { uses: [] }, target, gate)).toBe("none");
      expect(stripControlTags(wrap(tag))).toBe(wrap(tag));
    }
    expect(await tasks()).toEqual([]);
    expect(notices).toEqual([]);
    const outcome = await processTurnIntents(`Mach ich. ${tag}`, { uses: [] }, target, gate);
    expect(outcome).toBe("applied");
    expect(stripControlTags(`Mach ich. ${tag}`)).toBe("Mach ich.");
    const all = await tasks();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ chatId: "-1001234567890", topicId: 7, kind: "reminder", text: "den Test", dueAt: "2026-10-18T10:02:00.000Z", status: "pending" });
  });

  test("Web-Gespräch, Turn ohne Telegram und ohne Gespräch", async () => {
    await processIntents("[REMIND: 17:30 | a]", { conversation: { type: "web", conversationId: WEB_ID } });
    await processIntents("[REMIND: 17:30 | b]", { conversation: { type: "telegram", chatId: "4711" }, noTelegram: { conversationId: WEB_ID } });
    await processIntents("[REMIND: 17:30 | c]");
    const chats = Object.fromEntries((await tasks()).map(t => [t.text, [t.chatId, t.topicId]]));
    expect(chats).toEqual({ a: [`web:${WEB_ID}`, null], b: [`web:${WEB_ID}`, null], c: ["4711", null] });
  });

  for (const confirmed of [false, true]) {
    test(`Turn ohne Telegram (${confirmed ? "nach Zustimmung" : "direkt"}): Direktchat, Topic und Web-Gespräch, zugestellt nur in der WebUI`, async () => {
      const GROUP = "-1001234567890";
      const turns = [
        { text: "dm", target: { chatId: "4711", noTelegram: { conversationId: "dm" } } },
        { text: "topic", target: { chatId: GROUP, topicId: 9, noTelegram: { conversationId: "topic-9" } } },
        { text: "web", target: { chatId: `web:${WEB_ID}`, noTelegram: { conversationId: WEB_ID } } },
      ];
      for (const turn of turns) {
        const outcome = await processTurnIntents(`[REMIND: in 2 Minuten | ${turn.text}]`, confirmed ? WEBFETCH : { uses: [] }, { ...turn.target, origin: "Sprach-Bruecke" }, gate);
        expect(outcome).toBe(confirmed ? "staged" : "applied");
      }
      if (confirmed) {
        expect(await tasks()).toEqual([]);
        expect(proposals).toHaveLength(3);
        for (const p of proposals) expect((await decideReview("ok", p.reviewId)).kind).toBe("applied");
      }
      const stored = Object.fromEntries((await tasks()).map(t => [t.text, [t.chatId, t.topicId]]));
      expect(stored).toEqual({ dm: [webOnlyChatId("4711"), null], topic: [webOnlyChatId(GROUP), 9], web: [`web:${WEB_ID}`, null] });

      // Zustellung: mit Telegram eingerichtet, trotzdem kein Aufruf an Telegram
      setChoicesFileForTests(join(dir, "choices.json"));
      try {
        const calls: unknown[] = [];
        const recorded: Message[] = [];
        const outbox: OutboxDeps = {
          botToken: "123:t",
          userId: "4711",
          groupId: GROUP,
          outboxDir: join(dir, "outbox"),
          fetch: async (_url, init) => (calls.push(init.body), Response.json({ ok: true, result: { message_id: 1 } })),
          record: async m => (recorded.push(m), true),
          log: () => {},
          newId: () => crypto.randomUUID(),
        };
        const posts: [string, WebPost][] = [];
        const planner = createReminderPlanner({
          store: () => getScheduleStore(),
          now: () => Date.now(),
          timeZone: () => ZONE,
          log: () => {},
          send: createReminderSender({
            deliver: createUserDelivery({ telegram: () => true, send: input => sendAndRecord(input, outbox), log: () => {} }),
            postWeb: async (conversationId, post) => (posts.push([conversationId, post]), true),
            telegram: () => true,
            log: () => {},
          }),
        });
        setSystemTime(new Date(NOW + 3 * MIN));
        expect(await planner.tick()).toMatchObject({ sent: 3, retry: 0, failed: 0 });
        expect(calls).toEqual([]);
        expect(posts.map(([id, post]) => [id, post.text])).toEqual([
          ["dm", "⏰ Erinnerung: dm"],
          ["topic-9", "⏰ Erinnerung: topic"],
        ]);
        expect(recorded.map(m => [m.chat_id, m.content])).toEqual([[`web:${WEB_ID}`, "⏰ Erinnerung: web"]]);
        const choices = await listChoices();
        expect(choices.map(c => c.noTelegram?.conversationId ?? c.conversation).sort()).toEqual(["dm", "topic-9", { type: "web", conversationId: WEB_ID }].sort() as never);
        expect((await tasks()).map(t => t.status)).toEqual(["done", "done", "done"]);
      } finally {
        setChoicesFileForTests(null);
      }
    });
  }

  test("Ergebnis nennt die Erinnerung, unlesbare Zeit legt nichts an", async () => {
    const result = await processIntents("[REMIND: irgendwann | x] [REMIND: morgen 9 Uhr | Arzt]");
    expect(result.remindersAdded).toEqual([{ text: "Arzt", dueAt: "2026-10-19T07:00:00.000Z" }]);
    expect((await tasks()).map(t => t.text)).toEqual(["Arzt"]);
  });

  test("aus fremden Inhalten nur als Vorschlag mit festem Zeitpunkt; erst die Zustimmung legt an", async () => {
    const outcome = await processTurnIntents("Laut Seite: [REMIND: in 2 Stunden | Paket abholen]", WEBFETCH, { chatId: "4711", origin: "Telegram" }, gate);
    expect(outcome).toBe("staged");
    expect(await tasks()).toEqual([]);
    expect(proposals).toHaveLength(1);
    expect(proposals[0].text).toContain("• Vorgeschlagen wird: Erinnerung: Paket abholen (18.10. 14:00).");
    // Zustimmung eine Stunde später: der Zeitpunkt zählt von der Antwort aus
    setSystemTime(new Date(NOW + 60 * MIN));
    const decision = await decideReview("ok", proposals[0].reviewId);
    expect(decision.kind).toBe("applied");
    if (decision.kind === "applied") expect(decision.text).toContain("1 Erinnerung(en)");
    const all = await tasks();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ chatId: "4711", text: "Paket abholen", dueAt: "2026-10-18T12:00:00.000Z" });
    // Zweiter Klick: abgelaufen, keine zweite Erinnerung
    expect((await decideReview("ok", proposals[0].reviewId)).kind).toBe("expired");
    expect(await tasks()).toHaveLength(1);
  });

  test("Vorschlag abgelehnt: nichts angelegt", async () => {
    await processTurnIntents("[REMIND: morgen | Rechnung zahlen]", WEBFETCH, { chatId: "4711", origin: "Telegram" }, gate);
    expect((await decideReview("no", proposals[0].reviewId)).kind).toBe("discarded");
    expect(await tasks()).toEqual([]);
  });

  test("aus fremden Inhalten mit unlesbarer Zeit: eine Meldung, kein Vorschlag, nichts angelegt", async () => {
    const outcome = await processTurnIntents("[REMIND: irgendwann | x]", WEBFETCH, { chatId: "4711", origin: "Telefonhörer", noTelegram: { conversationId: "dm" } }, gate);
    expect(outcome).toBe("none");
    expect(callMemoryNotice([], outcome === "staged" ? 1 : 0)).toBeNull();
    expect(proposals).toEqual([]);
    expect(await tasks()).toEqual([]);
    expect(logs.some(l => l.includes("verworfen"))).toBe(true);
    expect(notices).toHaveLength(1);
    expect(notices[0].text).toContain("Die Zeitangabe verstehe ich nicht");
  });

  for (const foreign of [false, true]) {
    test(`ungültiges deutsches Datum: Meldung nennt lesbare Beispiele (${foreign ? "Vorschlag" : "direkt"})`, async () => {
      await processTurnIntents("[REMIND: 30.2.2027 9:00 | Pflanzen gießen]", foreign ? WEBFETCH : { uses: [] }, { chatId: `web:${WEB_ID}`, origin: "Web" }, gate);
      expect(await tasks()).toEqual([]);
      expect(proposals).toEqual([]);
      expect(notices).toHaveLength(1);
      expect(notices[0].text).toContain("Die Zeitangabe verstehe ich nicht.");
      expect(notices[0].text).toContain("zum Beispiel „15.1.2027 9:00“ oder „morgen 9 Uhr“");
    });
  }

  for (const foreign of [false, true]) {
    for (const tag of ["[REMIND: irgendwann | Privattext]", "[REMIND: morgen 9 Uhr Arzt]", "[REMIND: morgen | ]", "[REMIND: | Arzt]", "[REMIND:]",
      "[REMIND: morgen | Privattext | täglich]", "[REMIND: morgen | Privattext | weekly mon 08:00]", "[REMIND: morgen | Test | mit Strich]",
      "[REMIND: morgen | Privattext | ]", "[REMIND: morgen | Privattext | every 0h]", "[REMIND: morgen | Privattext | every 1.5h]",
      "[REMIND: morgen | Privattext | daily | weekly]", "[REMIND: morgen | Privattext | every 999999999999h]"]) {
      test(`unlesbarer Tag (${foreign ? "Vorschlag" : "direkt"}): ${tag}`, async () => {
        const logged: string[] = [];
        const log = spyOn(console, "log").mockImplementation(line => void logged.push(String(line)));
        try {
          await processTurnIntents(tag, foreign ? WEBFETCH : { uses: [] }, { chatId: "4711", origin: "Telegram" }, gate);
          expect(await tasks()).toEqual([]);
          expect(proposals).toEqual([]);
          expect(notices).toHaveLength(1);
          expect(notices[0].text.match(/Die Erinnerung konnte ich nicht anlegen/g)).toHaveLength(1);
          expect(notices[0].text).not.toContain("Das Speichern ist gescheitert");
          expect(logged.join("\n")).not.toContain("Privattext");
          expect(logged.join("\n")).not.toContain("Arzt");
        } finally {
          log.mockRestore();
        }
      });
    }
  }

  for (const foreign of [false, true]) {
    test(`mehrere gescheiterte Tags ergeben eine Meldung mit mehreren Zeilen (${foreign ? "Vorschlag" : "direkt"})`, async () => {
      await processTurnIntents("[REMIND: irgendwann | a] [REMIND: morgen | ]", foreign ? WEBFETCH : { uses: [] }, { chatId: "4711", origin: "Telegram" }, gate);
      expect(await tasks()).toEqual([]);
      expect(notices).toHaveLength(1);
      expect(notices[0].text.split("\n")).toHaveLength(2);
    });
  }

  test("Ablage nicht erreichbar: im Turn sichtbar, kein Erfolg und kein Inhalt im Log", async () => {
    // Der Elternpfad ist eine Datei: keine echte Datenbank, kein Schreibrecht-Trick.
    writeFileSync(join(dir, "data"), "versperrt");
    const logged: string[] = [];
    const error = spyOn(console, "error").mockImplementation(line => void logged.push(String(line)));
    const log = spyOn(console, "log").mockImplementation(line => void logged.push(String(line)));
    try {
      await processTurnIntents("[REMIND: morgen | Privattext]", { uses: [] }, { chatId: "4711", origin: "Telegram" }, gate);
      expect(notices).toHaveLength(1);
      expect(notices[0].text).toContain("Die Ablage ist nicht erreichbar");
      expect(notices[0].text).toContain("Das Speichern ist gescheitert");
      expect(logged.join("\n")).not.toContain("Privattext");
      rmSync(join(dir, "data"));
      expect(await tasks()).toEqual([]);
    } finally {
      error.mockRestore();
      log.mockRestore();
    }
  });

  test("Vorschlagsablage scheitert: gültige und unlesbare Erinnerung gemeinsam gemeldet", async () => {
    await processTurnIntents("[REMIND: morgen | a] [REMIND: irgendwann | b]", WEBFETCH, { chatId: "4711", origin: "Telegram" }, {
      ...gate, stageMemoryReview: async () => { throw new Error("Privattext"); },
    });
    expect(await tasks()).toEqual([]);
    expect(notices).toHaveLength(1);
    expect(notices[0].text).toContain("Die Zeitangabe verstehe ich nicht");
    expect(notices[0].text).toContain("Die Ablage ist nicht erreichbar");
    expect(logs.join("\n")).not.toContain("Privattext");
  });

  test("nach Zustimmung scheitert die Ablage: genau die Ergebnis-Meldung, kein Erfolg", async () => {
    await processTurnIntents("[REMIND: morgen | a]", WEBFETCH, { chatId: "4711", origin: "Telegram" }, gate);
    writeFileSync(join(dir, "data"), "versperrt");
    const decision = await decideReview("ok", proposals[0].reviewId);
    expect(decision.kind).toBe("applied");
    if (decision.kind === "applied") {
      expect(decision.text).toContain("Die Ablage ist nicht erreichbar");
      expect(decision.text).not.toContain("Übernommen");
    }
    expect(notices).toEqual([]);
    rmSync(join(dir, "data"));
    expect(await tasks()).toEqual([]);
  });

  for (const foreign of [false, true]) for (const failure of ["time", "storage"] as const) {
    test(`Meldeweg aller Kanäle bei ${failure} (${foreign ? "Vorschlag" : "direkt"}), auch Terminal und Sprache`, async () => {
      const records: { chatId?: string; topicId?: number; text?: string }[] = [];
      const posts: { id: string; text: string }[] = [];
      setMemoryFailureNotice(createMemoryChoices({
        sendAndRecord: async input => (records.push(input), { sent: true, recorded: true }),
        postWeb: async (id, post) => (posts.push({ id, text: post.text }), true),
        dmChatId: () => undefined,
      }).failureNotice);
      const targets = [
        { chatId: "4711", origin: "Telegram" },
        { chatId: "-100123", topicId: 7, origin: "Telegram" },
        { chatId: "-100123", topicId: 7, origin: "Terminal" },
        { chatId: `web:${WEB_ID}`, origin: "Web-Gespräch" },
        { chatId: "web", origin: "Web-Direktchat" },
        { chatId: "4711", origin: "Sprach-Brücke" },
        { chatId: "-100123", topicId: 7, origin: "Telefonhörer", noTelegram: { conversationId: "topic-7" } },
      ];
      if (failure === "storage" && !foreign) writeFileSync(join(dir, "data"), "versperrt");
      const deps = failure === "storage" && foreign ? { ...gate, stageMemoryReview: async () => { throw new Error("Ablage versperrt"); } } : gate;
      for (const target of targets) {
        records.length = posts.length = 0;
        const tag = failure === "storage" ? "[REMIND: morgen | a]" : "[REMIND: irgendwann | a]";
        const outcome = await processTurnIntents(tag, foreign ? WEBFETCH : { uses: [] }, target, deps);
        expect(records.length + posts.length).toBe(1);
        expect((records[0] ?? posts[0]).text).toContain("Die Erinnerung konnte ich nicht anlegen");
        expect((records[0] ?? posts[0]).text).toContain(failure === "storage" ? "Die Ablage ist nicht erreichbar" : "Die Zeitangabe verstehe ich nicht");
        if (foreign) expect(outcome).toBe("none");
        if (target.noTelegram) expect(posts[0].id).toBe("topic-7");
        else if (target.chatId.startsWith("web:")) expect(posts[0].id).toBe(WEB_ID);
        else expect(records[0]).toMatchObject({ chatId: target.chatId, ...(target.topicId ? { topicId: target.topicId } : {}) });
      }
      if (failure === "storage" && !foreign) rmSync(join(dir, "data"));
      expect(await tasks()).toEqual([]);
    });
  }

  test("Vorschau zeigt die Erinnerung, auch neben anderen Tags", () => {
    process.env.USER_TIMEZONE = ZONE;
    expect(describeTags("[REMEMBER: a]\n[REMIND: 2026-10-19T07:00:00.000Z | Arzt]")).toBe("• Fakt merken: a\n• Erinnerung: Arzt (19.10. 09:00)");
  });

  const seriesCases = [
    { rule: "daily", when: "morgen 7:30", recurrence: "daily 07:30", due: "2026-10-19T05:30:00.000Z", next: "2026-10-20T05:30:00.000Z", label: "täglich 07:30" },
    { rule: "weekdays", when: "7:30", recurrence: "weekdays 07:30", due: "2026-10-19T05:30:00.000Z", next: "2026-10-20T05:30:00.000Z", label: "werktags 07:30" },
    { rule: "weekly", when: "Montag 8:00", recurrence: "weekly mon 08:00", due: "2026-10-19T06:00:00.000Z", next: "2026-10-26T07:00:00.000Z", label: "jeden Montag 08:00" },
    { rule: "every 2h", when: "in 2 Stunden", recurrence: "every 2h", due: "2026-10-18T12:00:00.000Z", next: "2026-10-18T14:00:00.000Z", label: "alle 2 Stunden" },
  ];
  for (const c of seriesCases) {
    test(`Serie ${c.rule}: ein Eintrag, Übersicht mit Regel, nach Zustellung nächster Termin`, async () => {
      const result = await processIntents(`[REMIND: ${c.when} | Wochenplan | ${c.rule}]`, { conversation: { type: "telegram", chatId: "4711" } });
      expect(result.remindersAdded).toEqual([{ text: "Wochenplan", dueAt: c.due, recurrence: c.recurrence }]);
      const all = await tasks();
      expect(all).toHaveLength(1);
      expect(all[0]).toMatchObject({ dueAt: c.due, recurrence: c.recurrence });
      expect(formatReminderList(all, { now: NOW, timeZone: ZONE })).toContain(c.label);
      const sent: string[] = [];
      const planner = createReminderPlanner({
        store: () => getScheduleStore(), now: () => Date.now(), timeZone: () => ZONE, log: () => {},
        send: async task => (sent.push(task.id), "delivered"),
      });
      setSystemTime(new Date(c.due));
      expect(await planner.tick()).toMatchObject({ sent: 1 });
      expect(await planner.tick()).toMatchObject({ sent: 0 });
      expect(sent).toEqual([all[0].id]);
      expect(await tasks()).toHaveLength(1);
      expect((await tasks())[0]).toMatchObject({ id: all[0].id, dueAt: c.next, recurrence: c.recurrence, status: "pending" });
    });

    test(`Vorschlag und Zustimmung behalten ${c.rule} mit festem ersten Termin`, async () => {
      const tags = `[REMIND: ${c.when} | Wochenplan | ${c.rule}]`;
      expect(fixReminderTimes(tags).tags).toBe(`[REMIND: ${c.due} | Wochenplan | ${c.rule}]`);
      await processTurnIntents(tags, WEBFETCH, { chatId: "4711", origin: "Telegram" }, gate);
      expect(await tasks()).toEqual([]);
      expect(proposals).toHaveLength(1);
      expect(proposals[0].text).toContain(c.label);
      setSystemTime(new Date(NOW + 60 * MIN));
      const decision = await decideReview("ok", proposals[0].reviewId);
      expect(decision.kind).toBe("applied");
      if (decision.kind === "applied") expect(decision.text).toContain("1 Serie(n)");
      expect(await tasks()).toHaveLength(1);
      expect((await tasks())[0]).toMatchObject({ dueAt: c.due, recurrence: c.recurrence });
      expect(notices).toEqual([]);
    });
  }

  for (const foreign of [false, true]) {
    test(`weekdays am Freitagabend beginnt am Montag, auch über Zeitumstellung (${foreign ? "Vorschlag" : "direkt"})`, async () => {
      setSystemTime(new Date("2026-10-23T18:00:00.000Z"));
      await processTurnIntents("[REMIND: 7:30 | Plan | weekdays]", foreign ? WEBFETCH : { uses: [] }, { chatId: "4711", origin: "Telegram" }, gate);
      if (foreign) {
        expect(proposals[0].text).toContain("26.10. 07:30; werktags 07:30");
        await decideReview("ok", proposals[0].reviewId);
      }
      expect((await tasks())[0]).toMatchObject({ dueAt: "2026-10-26T06:30:00.000Z", recurrence: "weekdays 07:30" });
    });
  }

  test("Sommerzeit beginnt: daily hält die Ortszeit, every 24h die echte Dauer", async () => {
    setSystemTime(new Date("2026-03-27T12:00:00.000Z"));
    for (const rule of ["daily", "every 24h"]) await processIntents(`[REMIND: morgen 7:30 | ${rule} | ${rule}]`);
    expect((await tasks()).map(t => t.dueAt)).toEqual(["2026-03-28T06:30:00.000Z", "2026-03-28T06:30:00.000Z"]);
    setSystemTime(new Date("2026-03-28T06:30:00.000Z"));
    const planner = createReminderPlanner({ store: () => getScheduleStore(), now: () => Date.now(), timeZone: () => ZONE, log: () => {}, send: async () => "delivered" });
    expect(await planner.tick()).toMatchObject({ sent: 2 });
    expect((await tasks()).map(t => [t.text, t.dueAt])).toEqual([
      ["daily", "2026-03-29T05:30:00.000Z"], ["every 24h", "2026-03-29T06:30:00.000Z"],
    ]);
  });

  test("Vergangener erster Termin bleibt sofort fällig, danach keine Nachholserie", async () => {
    await processIntents("[REMIND: 2026-10-15 8:00 | Plan | daily]");
    const sent: string[] = [];
    const planner = createReminderPlanner({ store: () => getScheduleStore(), now: () => Date.now(), timeZone: () => ZONE, log: () => {}, send: async (_task, text) => (sent.push(text), "delivered") });
    expect(await planner.tick()).toMatchObject({ sent: 1 });
    expect(sent[0]).toContain("verspätet");
    expect((await tasks())[0]).toMatchObject({ dueAt: "2026-10-19T06:00:00.000Z", recurrence: "daily 08:00" });
  });

  test("Regel wird vor der Ablage geprüft: ungültige Serie bleibt ein Regelfehler", async () => {
    writeFileSync(join(dir, "data"), "versperrt");
    const result = await processIntents("[REMIND: morgen | Test | täglich]");
    expect(result.remindersFailed).toEqual([{ reason: "rule" }]);
    expect(result.remindersAdded).toBeUndefined();
  });
});

describe("Anzeige und Prompt", () => {
  test("WebUI zeigt den Tag nicht", () => {
    expect(stripControlTags("Mach ich.\n[REMIND: in 2 Minuten | Test]")).toBe("Mach ich.");
  });

  test("Prompt beschreibt den Tag mit Zeit vor dem Text", async () => {
    const { fullPrompt } = await buildPromptContext({ userMessage: "erinnere mich in 2 Minuten an den Test", chatId: "4711", agentName: "general" });
    expect(fullPrompt).toContain("[REMIND: when | text]");
    expect(fullPrompt).toContain("[REMIND: when | text | rule]");
    expect(fullPrompt).toContain("[REMIND: Montag 8:00 | Wochenplan | weekly]");
    expect(fullPrompt).toContain("Kein |");
    for (const rule of ["daily", "weekdays", "weekly", "every 2h"]) expect(fullPrompt).toContain(rule);
    expect(fullPrompt).toContain("in 20 Minuten");
    expect(fullPrompt).toContain("15.1.2027 9:00");
  });
});
