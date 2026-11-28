/** Fristen je Aufrufart und kurze Pause nach einer hängenden Datenbank. */
import { AsyncLocalStorage } from "node:async_hooks";

type Policy = { deadline?: number; timeoutMs?: number; recovery?: boolean };
const policy = new AsyncLocalStorage<Policy>();
const turnBudget = new AsyncLocalStorage<{ deadline?: number; finished: boolean }>();
let unavailableUntil = 0;
let outageSource: (() => boolean) | undefined;

export function positiveSetting(value: string | undefined, fallback: number): number {
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : fallback;
}

export const databaseTimeoutMs = () => positiveSetting(process.env.TYBO_SUPABASE_TIMEOUT_MS, 10_000);

/** Der dauerhafte Störungszustand kommt später aus der Nachrichten-Warteschlange. */
export function setSupabaseOutageSource(source?: () => boolean): void { outageSource = source; }
export function supabaseUnavailable(): boolean { return Date.now() < unavailableUntil || !!outageSource?.(); }
export function resetSupabaseAvailability(): void { unavailableUntil = 0; outageSource = undefined; }
export function markSupabaseUnavailable(): void { unavailableUntil = Date.now() + 30_000; }
export function markSupabaseAvailable(): void { unavailableUntil = 0; }

/** Vom ersten Datenbankzugriff des laufenden Turns bis zum Motorstart gilt eine gemeinsame Frist. */
export function withSupabaseTurnBudget<T>(run: () => Promise<T>): Promise<T> {
  const runAndFinish = async () => {
    try { return await run(); }
    finally { finishSupabaseTurnBudget(); }
  };
  return turnBudget.getStore() ? runAndFinish() : turnBudget.run({ finished: false }, runAndFinish);
}
export function finishSupabaseTurnBudget(): void {
  const budget = turnBudget.getStore();
  if (budget) budget.finished = true;
}

/** Auch vorgelagerte Embeddings dürfen den Kontext nicht über die Turn-Frist hinaus blockieren. */
export async function readSupabaseContext<T>(read: () => Promise<T>, empty: T): Promise<T> {
  if (supabaseUnavailable()) return empty;
  const budget = turnBudget.getStore();
  if (budget && !budget.finished) budget.deadline ??= performance.now() + databaseTimeoutMs();
  const remaining = budget && !budget.finished ? budget.deadline! - performance.now() : databaseTimeoutMs();
  if (remaining <= 0) return empty;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([read(), new Promise<T>(resolve => { timer = setTimeout(() => resolve(empty), remaining); })]);
  } finally { clearTimeout(timer); }
}

/** Edge, Vorprüfung und Rückfall teilen eine Frist, statt sie aufzuaddieren. */
export function withSupabaseDeadline<T>(run: () => Promise<T>, timeoutMs = databaseTimeoutMs()): Promise<T> {
  const current = policy.getStore();
  return policy.run({ ...current, deadline: Math.min(current?.deadline ?? Infinity, performance.now() + timeoutMs) }, run);
}

/** Nachtragen und ausdrücklich angeforderte Wartung dürfen die Störung prüfen. */
export function withSupabaseRecovery<T>(run: () => Promise<T>, timeoutMs?: number): Promise<T> {
  return policy.run({ ...policy.getStore(), recovery: true, ...(timeoutMs === undefined ? {} : { timeoutMs }) }, run);
}

export function supabaseRequestTimeout(input: string, method: string): number {
  if (new URL(input).pathname.startsWith("/storage/v1/")) return 120_000;
  if (method === "DELETE") return 60_000;
  return databaseTimeoutMs();
}

/**
 * Auch der Antwortkörper gehört zur Frist. Die zusätzliche Race beendet das
 * Warten selbst dann, wenn ein Transport den Abort nicht beachtet. Fehler
 * enthalten keine URL, Schlüssel oder Nachrichtentexte.
 */
export async function supabaseFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const current = policy.getStore();
  if (!current?.recovery && supabaseUnavailable()) throw new Error("Datenbank vorübergehend nicht erreichbar");
  const url = input instanceof Request ? input.url : String(input);
  const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
  const budget = turnBudget.getStore();
  // Dateiübertragung, Löschläufe und Importe behalten ihre eigene längere Frist.
  const kindTimeout = current?.timeoutMs ?? supabaseRequestTimeout(url, method);
  if (budget && !budget.finished && kindTimeout <= databaseTimeoutMs()) budget.deadline ??= performance.now() + databaseTimeoutMs();
  const turnDeadline = budget && !budget.finished && kindTimeout <= databaseTimeoutMs() ? budget.deadline : undefined;
  const timeout = Math.min(kindTimeout, Math.min(current?.deadline ?? Infinity, turnDeadline ?? Infinity) - performance.now());
  if (timeout <= 0) {
    // Ohne gesendete Anfrage ist ein verbrauchtes Budget keine Datenbankstörung.
    throw new DOMException("Datenbankfrist abgelaufen", "TimeoutError");
  }
  const controller = new AbortController();
  const parent = init?.signal ?? (input instanceof Request ? input.signal : undefined);
  if (parent?.aborted) throw parent.reason;
  const signal = parent ? AbortSignal.any([controller.signal, parent]) : controller.signal;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) onAbort();
    timer = setTimeout(() => controller.abort(new DOMException("Datenbankfrist abgelaufen", "TimeoutError")), timeout);
  });
  try {
    const response = await Promise.race([aborted, (async () => {
      const received = await fetch(input, { ...init, signal });
      const body = await received.arrayBuffer();
      return new Response([101, 204, 205, 304].includes(received.status) || method === "HEAD" ? null : body, {
        status: received.status, statusText: received.statusText, headers: received.headers,
      });
    })()]);
    return response;
  } catch (error) {
    // Ein absichtlicher Abbruch des Aufrufers ist keine Datenbankstörung.
    if (!parent?.aborted && (controller.signal.aborted || new URL(url).pathname.startsWith("/rest/v1/"))) markSupabaseUnavailable();
    throw error instanceof DOMException ? error : new TypeError("Datenbankanfrage fehlgeschlagen");
  } finally {
    clearTimeout(timer);
    if (onAbort) signal.removeEventListener("abort", onAbort);
  }
}
