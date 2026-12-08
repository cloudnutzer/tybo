import { DEFAULT_SESSION_MAX_CONTEXT_TOKENS, validContextTokens } from "../web/session-context";

/** Fehlende und ungültige Werte verwenden dieselbe Vorgabe; nur ausdrücklich 0 schaltet ab. */
export function resolveSessionMaxContextTokens(raw: string | undefined): { maxTokens: number; invalid: boolean } {
  const value = (raw ?? "").trim();
  if (!value) return { maxTokens: DEFAULT_SESSION_MAX_CONTEXT_TOKENS, invalid: false };
  const number = Number(value);
  if (/^\d+$/.test(value) && Number.isSafeInteger(number)) return { maxTokens: number, invalid: false };
  return { maxTokens: DEFAULT_SESSION_MAX_CONTEXT_TOKENS, invalid: true };
}

let warnedInvalid = false;
let warn: (line: string) => void = line => console.warn(line);

/** Nur für Tests: Warnziel und Einmal-Merker zurücksetzen. */
export function setSessionContextWarnForTests(fn: ((line: string) => void) | null): void {
  warn = fn ?? (line => console.warn(line));
  warnedInvalid = false;
}

export function sessionMaxContextTokens(raw = process.env.SESSION_MAX_CONTEXT_TOKENS): number {
  const setting = resolveSessionMaxContextTokens(raw);
  if (setting.invalid && !warnedInvalid) {
    warnedInvalid = true;
    warn("[session-context] SESSION_MAX_CONTEXT_TOKENS ist ungültig; es gilt die Vorgabe 200000 (ganze Zahl ab 0 erwartet).");
  }
  return setting.maxTokens;
}

/** Messwerte je Motorlauf, auch bei Retry und Zeitlimit; keine Inhalte oder Gesprächskennungen. */
export function logSessionContext(result: { firstRequestContextTokens?: number; lastRequestContextTokens?: number }, resumed: boolean, attempt: number): void {
  if (!validContextTokens(result.lastRequestContextTokens)) return;
  const first = validContextTokens(result.firstRequestContextTokens) ? ` first=${result.firstRequestContextTokens}` : "";
  console.info(`[session-context] at=${Date.now()}${first} last=${result.lastRequestContextTokens} resumed=${Number(resumed)} attempt=${attempt} max=${sessionMaxContextTokens()}`);
}
