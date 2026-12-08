/** Tägliche Merk-Sammelfragen: Bot-Zeitgeber, gemeinsame Ablage mit Prozesssperre. */
import { randomUUID } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { atomicWriteFile } from "./atomic-file";
import { acquireFileLock, releaseFileLock } from "./file-lock";
import type { ReviewDecision } from "./intent-gate";
import { clockMinutes, localMoment, proactiveTimeZone } from "./proactive/clock";
import { getSettings } from "./settings";
import { sessionKeyFor } from "./store/message-rules";
import { hasReviewNotifier, listPendingReviews, notifyReviewProposal, pendingReviewProposal, pendingReviewsPath,
  REVIEW_MAX_AGE_MS, type ReviewNotifier, type ReviewProposal } from "./session-distill";

export const REVIEW_BATCH_PREFIX = "daily:";
export const REVIEW_BATCH_INTERVAL_MS = 60_000;
interface Batch {
  id: string;
  ids: string[];
  proposal: ReviewProposal;
  state: "pending" | "offered" | "decided";
  day: string;
  /** Der letzte Eintrag verfällt dann; bis dahin bleiben alle IDs reserviert. */
  retireAt: number;
}
interface BatchState {
  version: 1;
  asked: Record<string, Record<string, number>>;
  batches: Record<string, Batch>;
}

let tail: Promise<unknown> = Promise.resolve();
function withBatches<T>(fn: (state: BatchState, save: () => Promise<void>) => Promise<T>): Promise<T> {
  const file = `${pendingReviewsPath()}.batches.json`;
  const run = tail.catch(() => {}).then(async () => {
    await mkdir(dirname(file), { recursive: true });
    const lock = await acquireFileLock(`${file}.lock`);
    try {
      let state: BatchState;
      try { state = JSON.parse(await readFile(file, "utf8")); }
      catch (error: any) {
        if (error.code !== "ENOENT") throw error;
        state = { version: 1, asked: {}, batches: {} };
      }
      if (state?.version !== 1 || !state.asked || !state.batches) throw new Error("Sammelfragen-Ablage ungültig");
      return await fn(state, () => atomicWriteFile(file, JSON.stringify(state, null, 2)));
    } finally { await releaseFileLock(`${file}.lock`, lock); }
  });
  tail = run;
  return run;
}

export interface ReviewBatchDeps {
  now(): number;
  env(): Record<string, string | undefined>;
  dailyAt?(): string;
  notify?: ReviewNotifier;
  ready?(): boolean;
  log?(line: string): void;
}

/** Ohne Zeitgeber auch in Tests und nach einem Neustart ausführbar. */
export function createReviewBatchScheduler(deps: ReviewBatchDeps) {
  let stopped = false;
  return {
    stop() { stopped = true; },
    async tick(): Promise<number> {
      if (stopped || !(deps.ready ?? hasReviewNotifier)()) return 0;
      const now = deps.now();
      const zone = proactiveTimeZone(deps.env());
      const local = localMoment(new Date(now), zone);
      const at = clockMinutes(deps.dailyAt?.() ?? getSettings().memoryReview?.dailyAt ?? "19:00");
      if (at === null) return 0;
      return withBatches(async (state, save) => {
        if (stopped) return 0;
        for (const [id, batch] of Object.entries(state.batches)) if (batch.retireAt <= now) delete state.batches[id];
        for (const [key, dates] of Object.entries(state.asked)) {
          for (const [date, askedAt] of Object.entries(dates)) if (askedAt < now - 9 * 86_400_000) delete dates[date];
          if (!Object.keys(dates).length) delete state.asked[key];
        }
        // Ein noch nicht angelegtes Paket vom Vortag verbraucht beim
        // Nachholen die heutige Frage. Es darf kein zweites daneben entstehen.
        for (const batch of Object.values(state.batches)) {
          if (batch.state !== "pending" || batch.proposal.createdAt + REVIEW_MAX_AGE_MS <= now) continue;
          const key = sessionKeyFor(batch.proposal.chatId, batch.proposal.topicId ?? null);
          const asked = state.asked[key] ?? {};
          if (batch.day !== local.date && asked[local.date] === undefined) {
            batch.day = local.date;
            state.asked[key] = { ...asked, [local.date]: now };
          }
        }
        const reserved = new Set(Object.values(state.batches).flatMap(batch => batch.ids));
        const pending = (await listPendingReviews(now)).filter(review => review.type === "memory" && review.delivery === "daily" && !reserved.has(review.id));
        const groups = new Map<string, typeof pending>();
        for (const review of pending) {
          const key = sessionKeyFor(review.chatId, review.topicId ?? null);
          groups.set(key, [...(groups.get(key) ?? []), review]);
        }
        for (const [key, reviews] of groups) {
          const asked = state.asked[key] ?? {};
          if (asked[local.date] !== undefined) continue;
          const missed = reviews.some(review => {
            const date = localMoment(new Date(review.createdAt), zone).date;
            return date < local.date && asked[date] === undefined;
          });
          if (local.minutes < at && !missed) continue;
          const first = reviews[0]!;
          const id = `${REVIEW_BATCH_PREFIX}${randomUUID()}`;
          const webOnly = reviews.find(review => review.noTelegram)?.noTelegram;
          state.batches[id] = { id, ids: reviews.map(review => review.id), state: "pending", day: local.date,
            retireAt: Math.max(...reviews.map(review => review.createdAt)) + REVIEW_MAX_AGE_MS,
            proposal: { reviewId: id, type: "memory", batch: true, chatId: first.chatId, topicId: first.topicId,
              createdAt: Math.min(...reviews.map(review => review.createdAt)),
              text: `🧠 ${reviews.length} Merk-Vorschlag${reviews.length === 1 ? "" : "e"} gesammelt. Möchtest du sie übernehmen, verwerfen oder einzeln prüfen?\n` +
                "Noch ist nichts übernommen. Beim einzelnen Ansehen stehen Inhalt, Herkunft und Empfehlung dabei.",
              ...(webOnly ? { noTelegram: webOnly } : {}) } };
          state.asked[key] = { ...asked, [local.date]: now };
        }
        // Tagesgrenze und Mitgliedschaft stehen vor der Zustellung auf Platte.
        await save();
        let count = 0;
        for (const batch of Object.values(state.batches)) {
          if (stopped || batch.state !== "pending" || batch.day !== local.date || batch.proposal.createdAt + REVIEW_MAX_AGE_MS <= now) continue;
          try {
            await (deps.notify ?? notifyReviewProposal)(batch.proposal);
            batch.state = "offered";
            await save();
            count++;
          } catch { deps.log?.("[Review] Sammelfrage nicht zugestellt; Register beim nächsten Versuch prüfen"); }
        }
        return count;
      });
    },
  };
}

/** Nur im Bot-Prozess starten, nachdem dort der Zustellweg installiert ist. */
export function startReviewBatchScheduler(deps: ReviewBatchDeps) {
  const scheduler = createReviewBatchScheduler(deps);
  let running: Promise<unknown> | undefined;
  const tick = () => {
    if (running) return;
    running = scheduler.tick().catch(() => deps.log?.("[Review] Sammelfragen nicht lesbar; nichts zugestellt"))
      .finally(() => { running = undefined; });
  };
  const timer = setInterval(tick, REVIEW_BATCH_INTERVAL_MS);
  timer.unref?.();
  tick();
  return { stop() { clearInterval(timer); scheduler.stop(); }, async idle() { await running; } };
}

/** Das Register entscheidet den Knopf, diese zweite Sperre schützt die Mitgliedsliste. */
export async function decideReviewBatch(action: string, id: string, decide: (action: string, id: string) => Promise<ReviewDecision>,
  notify: ReviewNotifier = notifyReviewProposal): Promise<string> {
  if (!["ok", "no", "each"].includes(action)) throw new Error("Ungültige Sammelentscheidung");
  const batch = await withBatches(async (state, save) => {
    const found = state.batches[id];
    if (!found || found.state === "decided" || found.proposal.createdAt + REVIEW_MAX_AGE_MS <= Date.now()) return undefined;
    found.state = "decided";
    await save();
    return found;
  });
  if (!batch) return "Diese Sammelfrage ist bereits erledigt oder abgelaufen.";
  const results: string[] = [];
  for (const reviewId of batch.ids) {
    try {
      if (action === "each") {
        const review = (await listPendingReviews()).find(review => review.id === reviewId);
        if (!review) { results.push("Ein Vorschlag ist bereits erledigt oder abgelaufen."); continue; }
        await notify(pendingReviewProposal(review));
        results.push("Einzelfrage gestellt.");
      } else {
        // decideReview entnimmt atomar und wendet mit conversationOf des
        // jeweiligen Vorschlags an, auch bei verschiedenen Rückfragezielen.
        const decision = await decide(action, reviewId);
        results.push(decision.kind === "applied" ? decision.text : decision.kind === "expired"
          ? "Ein Vorschlag ist bereits erledigt oder abgelaufen." : "Ein Vorschlag verworfen.");
      }
    } catch { results.push("Ein Vorschlag konnte nicht verarbeitet werden; bitte seinen Inhalt erneut prüfen."); }
  }
  return results.join("\n");
}
