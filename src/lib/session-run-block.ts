/** Synchrone Vorprüfung für Session-Nebenpfade. Nur der Motor reserviert Budget. */
import { agyAccessForStatus } from "./engines/agy";
import { AGY_ERROR_TEXT } from "./engines/agy-errors";
import type { EngineErrorDetail, EngineId } from "./engines/types";
import { engineLabel } from "./engine-choice";
import { agyGroupUnavailable, stageBlock, type Stage } from "./engine-switch";
import { readSwitchState } from "./engine-switch-state";
import { agyBudgetSettings, engineBackups, getSettings } from "./settings";
import { agyBudgetRemaining, dailyLimitUsd } from "./spend/ledger";

export interface SessionRunBlock {
  text: string;
  errorDetail?: EngineErrorDetail;
  until?: string;
}

export interface SessionRunBlockDeps {
  getSettings?: typeof getSettings;
  readSwitchState?: typeof readSwitchState;
  now?: () => number;
}

export function sessionRunBlock(engine: EngineId, model: string | undefined,
  deps: SessionRunBlockDeps = {}): SessionRunBlock | null {
  const now = (deps.now ?? Date.now)();
  let stage: Stage = { engine };
  if (engine === "agy") {
    // Derselbe lokale Leser wie im Motor, einschließlich seiner Testlaufzeit.
    const { auth, access } = agyAccessForStatus();
    if (auth.problem) return { text: auth.problem };
    if (access.state !== "available") return { text: access.message,
      errorDetail: access.state === "blocked" ? "account_blocked" : "access_unreadable" };
    if (auth.mode) stage = { engine, agy: { auth: auth.mode, bindingId: auth.bindingId } };
    if (auth.mode === "apiKey") {
      try {
        const limits = { ...agyBudgetSettings(), globalUsd: dailyLimitUsd() };
        const remaining = agyBudgetRemaining(limits, now);
        if (Math.min(remaining.globalUsd, remaining.agyUsd) < limits.runUsd) {
          return { text: AGY_ERROR_TEXT.budget_exhausted, errorDetail: "budget_exhausted" };
        }
      } catch {
        return { text: AGY_ERROR_TEXT.budget_unavailable, errorDetail: "budget_unavailable" };
      }
    }
  }
  // Wie beim Chat: M14-Kontingentsperren gelten nur mit Ersatzstufen.
  if (!engineBackups((deps.getSettings ?? getSettings)()).length) return null;
  const state = (deps.readSwitchState ?? readSwitchState)();
  if (agyGroupUnavailable(stage, model, state, now)) return { text: "agy: Die gemessene Modellgruppe ist deaktiviert.", errorDetail: "quota_exhausted" };
  const block = stageBlock(stage, model, state, now);
  return block ? { text: `${engineLabel(engine)} gesperrt bis ${block.until}`, until: block.until,
    ...(engine === "agy" && block.cause !== "outage" ? { errorDetail: "quota_exhausted" as const } : {}) } : null;
}
