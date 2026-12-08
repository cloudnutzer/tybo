import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decideChoice, listChoices, onChoiceDecided, setChoicesFileForTests, type Choice } from "../src/lib/choices";
import { decideReview, processTurnIntents } from "../src/lib/intent-gate";
import type { IntentConversation, ProcessedIntents } from "../src/lib/memory";
import { createReviewBatchScheduler, decideReviewBatch } from "../src/lib/review-batches";
import { createReviewNotifier, createReviewResults } from "../src/lib/review-choices";
import { listPendingReviews, REVIEW_MAX_AGE_MS, setPendingReviewsFileForTests, setReviewNotifier, stageMemoryReview, takePendingReview } from "../src/lib/session-distill";
import { setSettingsPath, writeSettings } from "../src/lib/settings";

let dir: string;
let sent: Choice[];
let applied: { text: string; where?: IntentConversation }[];
let notices: string[];
let removeHandler: () => void;
const EMPTY: ProcessedIntents = { factsAdded: [], factsRemoved: [], goalsAdded: [], goalsCompleted: [], goalsCancelled: [] };
const at = (time: string) => setSystemTime(new Date(time));
const scheduler = () => createReviewBatchScheduler({ now: Date.now, env: () => ({ USER_TIMEZONE: "Europe/Berlin" }) });
async function stage(text = "[REMEMBER: Kurze Antworten bevorzugt]", chatId = "123", topicId?: number) {
  expect(await processTurnIntents(text, { uses: [{ name: "WebSearch", query: "Fahrradpflege" }] }, { chatId, topicId, origin: "WebUI" }, {
    projectRoot: dir, readSecrets: () => [], log: () => {}, processIntents: async () => { throw new Error("Nicht direkt anwenden"); },
  })).toBe("staged");
}
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "review-batches-"));
  setPendingReviewsFileForTests(join(dir, "pending.json"));
  setChoicesFileForTests(join(dir, "choices.json"));
  setSettingsPath(join(dir, "settings.json"));
  at("2026-04-05T08:00:00Z");
  sent = []; applied = []; notices = [];
  setReviewNotifier(createReviewNotifier({ sendChoice: async choice => { sent.push(choice); return { sent: true }; } }));
  const results = createReviewResults({
    decideReview: (action, id) => decideReview(action, id, { takePendingReview,
      processIntents: async (text, where) => { applied.push({ text, where }); return { ...EMPTY, factsAdded: [text] }; } }),
    createRoutine: async () => ({}), sendTelegram: async () => {}, saveMessage: async () => {}, dmChatId: () => undefined,
    sendAndRecord: async input => { notices.push(input.text ?? ""); return { sent: true, recorded: true }; },
  });
  removeHandler = onChoiceDecided("review", results.handler);
});
afterEach(() => {
  removeHandler(); setReviewNotifier(null); setSystemTime(); setSettingsPath(); setChoicesFileForTests(null); setPendingReviewsFileForTests(null);
  rmSync(dir, { recursive: true, force: true });
});

test("Webrecherche wird erst zur örtlichen Uhrzeit als Sammelfrage zugestellt", async () => {
  await stage();
  expect(sent).toEqual([]);
  expect(await listChoices()).toEqual([]);
  expect((await listPendingReviews())[0]).toMatchObject({ delivery: "daily", tags: "[REMEMBER: Kurze Antworten bevorzugt]" });
  expect(await scheduler().tick()).toBe(0);
  at("2026-04-05T17:00:00Z");
  expect(await scheduler().tick()).toBe(1);
  expect(sent).toHaveLength(1);
  expect(sent[0].options.map(option => option.label)).toEqual(["Alle übernehmen", "Alle verwerfen", "Einzeln ansehen"]);
  expect(applied).toEqual([]);
});

test("keine Frage ohne Vorschlag; höchstens eine pro Tag und Gespräch, auch parallel und nach Neustart", async () => {
  at("2026-04-05T17:00:00Z");
  expect(await scheduler().tick()).toBe(0);
  await stage(); await stage("[GOAL: Rad warten]", "123", 7);
  await Promise.all([scheduler().tick(), scheduler().tick()]);
  expect(sent).toHaveLength(2);
  await stage("[REMEMBER: Ein weiterer Wunsch]");
  expect(await scheduler().tick()).toBe(0);
  at("2026-04-06T08:00:00Z");
  expect(await scheduler().tick()).toBe(0);
  at("2026-04-06T17:00:00Z");
  expect(await scheduler().tick()).toBe(1);
  expect(sent).toHaveLength(3);
});

test("verpasste Sammelfrage wird am nächsten Morgen genau einmal nachgeholt", async () => {
  await stage();
  at("2026-04-06T07:00:00Z");
  expect(await scheduler().tick()).toBe(1);
  expect(await scheduler().tick()).toBe(0);
  await stage("[GOAL: Neuer Wunsch]");
  at("2026-04-06T17:00:00Z");
  expect(await scheduler().tick()).toBe(0);
});

test("einstellbare Uhrzeit und Frist des frühesten Eintrags", async () => {
  await writeSettings({ memoryReview: { dailyAt: "12:30" } });
  await stage();
  const first = (await listPendingReviews())[0];
  at("2026-04-05T10:00:00Z"); await stage("[GOAL: Rad warten]");
  expect(await scheduler().tick()).toBe(0);
  at("2026-04-05T10:30:00Z"); expect(await scheduler().tick()).toBe(1);
  expect(sent[0].expiresAt).toBe(first.createdAt + REVIEW_MAX_AGE_MS);
});

test("Session-Rückblicke und alte Einzelfragen erscheinen nicht zusätzlich im Tagespaket", async () => {
  await stageMemoryReview({ chatId: "123", tags: "[REMEMBER: Rückblick]", header: "Session-Rückblick" });
  expect(sent).toHaveLength(1);
  at("2026-04-05T17:00:00Z");
  expect(await scheduler().tick()).toBe(0);
  await stage(); expect(await scheduler().tick()).toBe(1);
  expect(sent[1].text).toContain("1 Merk-Vorschlag gesammelt");
});

test("REMIND kommt allein und gemischt sofort, mit festem Zeitpunkt und ohne zweite Sammelfrage", async () => {
  for (const prefix of ["", "[REMEMBER: Ein längerfristiger Wunsch]\n"]) {
    await stage(`${prefix}[REMIND: in 2 Stunden | Rad abholen]`);
  }
  expect(sent).toHaveLength(2);
  expect(sent.every(choice => choice.options.map(option => option.label).join(",") === "Übernehmen,Verwerfen")).toBe(true);
  const reviews = await listPendingReviews();
  expect(reviews.every(review => !review.delivery)).toBe(true);
  expect(reviews.every(review => review.tags?.includes("[REMIND: 2026-04-05T10:00:00.000Z | Rad abholen]"))).toBe(true);
  at("2026-04-05T09:00:00Z");
  for (const choice of sent) await decideChoice(choice.id, "ok", "web");
  expect(applied).toHaveLength(2);
  expect(applied.every(item => item.text.includes("2026-04-05T10:00:00.000Z"))).toBe(true);
  expect(applied[1].text).toContain("[REMEMBER: Ein längerfristiger Wunsch]");
  at("2026-04-05T17:00:00Z");
  expect(await scheduler().tick()).toBe(0);
  expect(sent).toHaveLength(2);
});

test("unlesbare Erinnerung löst für übrige Tags keine sofortige Frage aus", async () => {
  await stage("[REMEMBER: Ein Wunsch]\n[REMIND: irgendwann | Rad abholen]");
  expect(sent).toEqual([]);
  expect((await listPendingReviews())[0]).toMatchObject({ delivery: "daily", tags: "[REMEMBER: Ein Wunsch]" });
  at("2026-04-05T17:00:00Z");
  expect(await scheduler().tick()).toBe(1);
});

test("Einzeln ansehen erzeugt normale Einzelfragen mit Inhalt, Herkunft, Empfehlung und Verwerfen-Hilfe", async () => {
  await stage(); await stage("[GOAL: Rad warten]");
  at("2026-04-05T17:00:00Z"); await scheduler().tick();
  expect((await decideChoice(sent[0].id, "each", "web")).status).toBe("decided");
  expect(sent).toHaveLength(3);
  for (const choice of sent.slice(1)) {
    expect(choice.options.map(option => option.label)).toEqual(["Übernehmen", "Verwerfen"]);
    for (const part of ["Vorgeschlagen wird:", "Herkunft:", "Webrecherche zu „Fahrradpflege“", "Empfehlung: Prüfen, weil", "Verwerfen ist richtig"]) expect(choice.text).toContain(part);
  }
  expect(applied).toEqual([]);
  expect((await decideChoice(sent[1].id, "ok", "web")).status).toBe("decided");
  expect(applied).toHaveLength(1);
  expect(applied[0].where?.conversation).toEqual({ type: "telegram", chatId: "123" });
  expect((await decideChoice(sent[1].id, "ok", "telegram")).status).toBe("already");
  expect(applied).toHaveLength(1);
});

test.each(["ok", "no"])("Sammelentscheidung %s nimmt jeden Vorschlag genau einmal heraus", async action => {
  await stage(); await stage("[GOAL: Rad warten]");
  at("2026-04-05T17:00:00Z"); await scheduler().tick();
  const id = sent[0].id;
  const decisions = await Promise.all([decideChoice(id, action, "web"), decideChoice(id, action, "telegram")]);
  expect(decisions.map(result => result.status).sort()).toEqual(["already", "decided"]);
  expect(await listPendingReviews()).toEqual([]);
  expect(applied).toHaveLength(action === "ok" ? 2 : 0);
  expect(notices).toHaveLength(1);
});

test("Teilfehler werden genannt, weitere Vorschläge im eigenen Gespräch angewendet", async () => {
  await stage("[REMEMBER: Erster]", "123", 7); await stage("[REMEMBER: Zweiter]", "123", 7);
  await stage("[GOAL: Anderes Gespräch]", "456", 8);
  at("2026-04-05T17:00:00Z"); await scheduler().tick();
  let count = 0;
  const summary = await decideReviewBatch("ok", sent[0].ref!, (action, id) => decideReview(action, id, {
    takePendingReview, processIntents: async (text, where) => {
      if (++count === 1) throw new Error("synthetischer Fehler");
      applied.push({ text, where }); return { ...EMPTY, factsAdded: [text] };
    },
  }));
  expect(summary).toContain("konnte nicht verarbeitet werden");
  expect(summary).toContain("Übernommen");
  expect(applied[0].where?.conversation).toEqual({ type: "telegram", chatId: "123", topicId: 7 });
  await decideChoice(sent[1].id, "ok", "web");
  expect(applied[1].where?.conversation).toEqual({ type: "telegram", chatId: "456", topicId: 8 });
  await decideReviewBatch("ok", sent[0].ref!, async () => { throw new Error("Doppelte Anwendung"); });
  expect(await listPendingReviews()).toEqual([]);
});

test("unsicherer Versand wird nicht doppelt gestellt; fehlende Frage wird am Folgetag allein nachgeholt", async () => {
  await stage(); at("2026-04-05T17:00:00Z");
  const failed = createReviewBatchScheduler({ now: Date.now, env: () => ({ USER_TIMEZONE: "Europe/Berlin" }),
    notify: async () => { throw new Error("Register nicht schreibbar"); } });
  expect(await failed.tick()).toBe(0);
  at("2026-04-06T17:00:00Z"); await stage("[GOAL: Neuer Vorschlag]");
  expect(await scheduler().tick()).toBe(1);
  expect(sent).toHaveLength(1);
  expect(await scheduler().tick()).toBe(0);

  // Ein Versandfehler nach dem Anlegen ist unklar. Der nächste Versuch
  // erkennt dieselbe Registerfrage und sendet sie nicht nochmals.
  at("2026-04-07T17:00:00Z");
  let attempts = 0;
  setReviewNotifier(createReviewNotifier({ sendChoice: async () => { attempts++; throw new Error("Netz"); }, log: () => {} }));
  expect(await scheduler().tick()).toBe(0);
  expect(await scheduler().tick()).toBe(1);
  expect(attempts).toBe(1);
  expect(await listChoices()).toHaveLength(2);
});

test("Tagesgrenze hält zwischen Prozessen und nach erneutem Start", async () => {
  await stage();
  const script = join(dir, "timer.ts");
  const src = join(import.meta.dir, "..", "src", "lib");
  writeFileSync(script, `
import { appendFileSync } from "node:fs";
import { setPendingReviewsFileForTests } from ${JSON.stringify(join(src, "session-distill.ts"))};
import { createReviewBatchScheduler } from ${JSON.stringify(join(src, "review-batches.ts"))};
setPendingReviewsFileForTests(process.argv[2]);
await createReviewBatchScheduler({ now: () => Date.parse("2026-04-05T17:00:00Z"), env: () => ({ USER_TIMEZONE: "Europe/Berlin" }),
  dailyAt: () => "19:00", ready: () => true, notify: async p => { appendFileSync(process.argv[3], p.reviewId + "\\n"); }
}).tick();
`);
  const output = join(dir, "sent.txt");
  const start = () => Bun.spawn(["bun", "--no-env-file", script, join(dir, "pending.json"), output], { stdout: "ignore", stderr: "pipe" });
  const first = start(), second = start();
  expect(await first.exited).toBe(0); expect(await second.exited).toBe(0);
  expect(await start().exited).toBe(0);
  expect(readFileSync(output, "utf8").trim().split("\n")).toHaveLength(1);
});

test("nur WebUI: auch Sammelfrage und Einzelfragen ohne Telegram-Kopie", async () => {
  const posted: string[] = [];
  setReviewNotifier(createReviewNotifier({ sendChoice: async choice => { sent.push(choice); return { sent: true }; },
    postWeb: async (_id, post) => { posted.push(post.text); return true; } }));
  await processTurnIntents("[REMEMBER: Nur hier]", { uses: [{ name: "WebFetch" }] }, {
    chatId: "123", topicId: 7, origin: "Telefonhörer", noTelegram: { conversationId: "topic-7" },
  }, { projectRoot: dir, readSecrets: () => [], log: () => {} });
  at("2026-04-05T17:00:00Z"); await scheduler().tick();
  const batch = (await listChoices())[0];
  expect(posted).toHaveLength(1); expect(sent).toEqual([]);
  await decideChoice(batch.id, "each", "web");
  expect(posted).toHaveLength(2); expect(sent).toEqual([]);
});
