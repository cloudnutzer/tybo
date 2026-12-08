/** Stille Sessions im Bot beenden (Issue #824), ohne eigenen Dienst. */
import type { ChoiceConversation } from "./choices";
import { isExecutionActive } from "./execution-context";
import { distillBlock, distillBlockMessage, distillSession, hasReviewNotifier, parseStorageKey, shouldDistill } from "./session-distill";
import { isIdleDistillCandidate, listStoredSessions, takeIdleSession, type BotSession } from "./session-manager";
import { resolveSessionMode } from "./session-mode";
import { localParts, reminderTimeZone } from "./threads/schedule";

type Env = Record<string, string | undefined>;
export const IDLE_DISTILL_INTERVAL_MS = 3_600_000;
export const IDLE_DISTILL_BATCH_MAX = 3;

export function idleDistillEnabled(env: Env): boolean {
  const value = env.SESSION_IDLE_DISTILL?.trim().toLowerCase();
  return resolveSessionMode(env.SESSION_MODE).enabled && (!value || value === "true");
}

/** 08:00 einschließlich bis 22:00 ausschließlich, USER_TIMEZONE mit Rückfall UTC. */
export function idleDistillTime(now: number, env: Env): boolean {
  const hour = localParts(now, reminderTimeZone(env)).hour;
  return hour >= 8 && hour < 22;
}

/** Nur vollständig auflösbare Speicherschlüssel, ohne Agent im Ausführungsschlüssel. */
function conversationFor(session: BotSession): ChoiceConversation | null {
  const target = parseStorageKey(session.key);
  if (!target || !session.agentName || !session.key.endsWith(`:${session.agentName}`)) return null;
  const key = session.key.slice(0, -(session.agentName.length + 1));
  if (key === target.chatId && key.startsWith("web:")) return { type: "web", conversationId: key.slice(4) };
  if (target.topicId !== undefined) {
    return /^-?\d+$/.test(target.chatId) && Number.isSafeInteger(target.topicId) && target.topicId > 0
      && key === `topic:${target.chatId}:${target.topicId}`
      ? { type: "telegram", ...target } : null;
  }
  return (/^-?\d+$/.test(target.chatId) || target.chatId === "web")
    && (key === `dm:${target.chatId}` || key === `group:${target.chatId}`)
    ? { type: "telegram", ...target } : null;
}

export interface IdleDistillDeps {
  now(): number;
  env(): Env;
  /** Bei unbekanntem Zustand bleibt die Session vorsichtshalber liegen. */
  conversationGone(conversation: ChoiceConversation): Promise<boolean | null>;
  distill?(session: BotSession): Promise<void>;
  blocked?(session: BotSession): boolean;
  log?(line: string): void;
}

export function createIdleSessionDistiller(deps: IdleDistillDeps) {
  const log = deps.log ?? console.log;
  const blocked = deps.blocked ?? (session => {
    const block = distillBlock(session, { now: deps.now });
    if (block) log(distillBlockMessage(session, block));
    return !!block;
  });
  const distill = deps.distill ?? (session => distillSession(session, undefined, { requireNotifier: true }));
  let running: Promise<number> | null = null;
  let lastRun: number | undefined;
  let stopped = false;
  const allowed = () => !stopped && idleDistillEnabled(deps.env()) && hasReviewNotifier() && idleDistillTime(deps.now(), deps.env());

  async function sweep(): Promise<number> {
    let count = 0;
    const sessions = (await listStoredSessions()).filter(s => isIdleDistillCandidate(s, deps.now()))
      .sort((a, b) => a.lastActivity - b.lastActivity);
    for (const session of sessions) {
      if (count >= IDLE_DISTILL_BATCH_MAX || !allowed()) break;
      const conversation = conversationFor(session);
      if (!conversation) continue;
      try {
        if (await deps.conversationGone(conversation) !== false) continue;
        const taken = await takeIdleSession(session, {
          now: deps.now, shouldDistill,
          // Diese Prüfung läuft im Session-Manager ohne await vor dem Entnehmen.
          canTake: key => allowed() && !isExecutionActive(key) && !blocked(session),
        });
        if (!taken) continue;
        count++;
        // Ein Modellprozess zur Zeit, auch wenn der vorige Versuch scheitert.
        await distill(taken);
      } catch {
        log("[Distill] Stiller Rückblick fehlgeschlagen; entnommene Sessions werden nicht wiederholt");
      }
    }
    return count;
  }

  return {
    tick(): Promise<number> {
      if (running) return running;
      const now = deps.now();
      if (!allowed() || (lastRun !== undefined && now - lastRun < IDLE_DISTILL_INTERVAL_MS)) return Promise.resolve(0);
      lastRun = now;
      running = sweep().catch(() => { log("[Distill] Stille Sessions nicht lesbar, Lauf ausgelassen"); return 0; })
        .finally(() => { running = null; });
      return running;
    },
    stop() { stopped = true; },
    async idle() { await running; },
  };
}

/** Einmal beim Start, dann stündlich; laufende Durchgänge überlappen nie. */
export function startIdleSessionDistiller(
  deps: IdleDistillDeps,
  timers: { setInterval?: typeof setInterval; clearInterval?: typeof clearInterval } = {}
) {
  const distiller = createIdleSessionDistiller(deps);
  const run = () => { void distiller.tick().catch(() => { /* Der nächste Zeitgeber bleibt aktiv. */ }); };
  const timer = (timers.setInterval ?? setInterval)(run, IDLE_DISTILL_INTERVAL_MS);
  (timer as { unref?: () => void }).unref?.();
  run();
  return {
    stop() { distiller.stop(); (timers.clearInterval ?? clearInterval)(timer); },
    idle: distiller.idle,
  };
}
