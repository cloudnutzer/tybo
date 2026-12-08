/** Gemeinsame reine Regel für Session-Kern und Statusanzeige, ohne Bot-Importe. */
export const DEFAULT_SESSION_MAX_CONTEXT_TOKENS = 200_000;

export interface SessionContext {
  engine: string;
  lastRequestContextTokens?: number;
  /** Nach einem Zeitlimit darf der nächste Turn den Werkzeugstand noch einmal fortsetzen. */
  contextLimitDeferred?: boolean;
}

export function validContextTokens(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

export function sessionContextExceeded(session: SessionContext, maxTokens: number): boolean {
  return session.engine === "claude" && maxTokens > 0 && session.contextLimitDeferred !== true
    && validContextTokens(session.lastRequestContextTokens) && session.lastRequestContextTokens > maxTokens;
}
