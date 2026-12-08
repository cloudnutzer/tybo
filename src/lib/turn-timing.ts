/**
 * Phasenzeiten je Turn (Issue #933): ein kleiner Zeitnehmer, den der Kanal
 * beim Annehmen einer Nachricht anlegt. Marken sind Zeitpunkte in
 * Millisekunden ab der Annahme, Spannen summierte Dauern (etwa alle
 * Embeddings eines Turns). Chat-Kern, Prompt-Bau, Motor und Abschluss
 * erreichen den Zeitnehmer über currentTurnTimer(), ohne dass jede Schicht
 * ihn weiterreicht.
 *
 * Der Eintrag enthält nur feste Namen und Zahlen: keine Nachrichteninhalte,
 * keine Kennungen, keine Geheimnisse. Ohne Zeitnehmer (Routinen, Tests,
 * Befehle) sind alle Aufrufe wirkungslos.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { freemem, loadavg } from "node:os";
import { readFile } from "node:fs/promises";

/** Zeitpunkte im Turn, in der Reihenfolge des Ablaufs */
export const TIMING_MARKS = [
  /** vor der Warteschlange des Gesprächs (runExecution) */
  "queueEnter",
  /** Chat-Kern beginnt: Warteschlange verlassen */
  "turnStart",
  /** Kanal gestartet (Statusnachricht, Issue #932) */
  "channelStarted",
  /** Prompt fertig gebaut */
  "contextReady",
  /** Motor aufgerufen */
  "engineCall",
  /** Prozess der Claude CLI gestartet */
  "processStart",
  /** erstes gültiges Stream-Ereignis */
  "firstEvent",
  /** erstes Werkzeug */
  "firstTool",
  /** erster Text */
  "firstText",
  /** Motor fertig (letzter Lauf des Turns) */
  "engineEnd",
  /** Antwort steht fest */
  "replyReady",
] as const;
export type TimingMark = (typeof TIMING_MARKS)[number];

/** Dauern im Turn; mehrere Läufe derselben Phase summieren sich */
export const TIMING_SPANS = [
  "mirror",
  "threadHint",
  "session",
  "context",
  "history",
  "search",
  "memory",
  "knowledge",
  "profile",
  "embedding",
  "save",
  "send",
] as const;
export type TimingSpan = (typeof TIMING_SPANS)[number];

export interface TurnLoad {
  /** Load-Durchschnitt über eine Minute */
  load1: number;
  /** freier Arbeitsspeicher in MB */
  freeMb: number;
  /** belegter Swap in MB; fehlt, solange kein Messwert da ist */
  swapMb?: number;
}

export type TurnOutcome = "ok" | "aborted" | "failed";

export interface TurnTiming {
  /** Millisekunden von der Annahme bis zum Abzug */
  totalMs: number;
  /** Zeitpunkte ab der Annahme; fehlende Marken fehlen */
  at: Partial<Record<TimingMark, number>>;
  /** Dauern; fehlende Phasen fehlen */
  ms: Partial<Record<TimingSpan, number>>;
  /** Warteschlange: turnStart minus queueEnter, wenn beide da sind */
  queueMs?: number;
  load?: TurnLoad;
  outcome?: TurnOutcome;
}

export interface TurnTimer {
  /** Zeitpunkt setzen; eine spätere Marke gleichen Namens ersetzt die frühere */
  mark(name: TimingMark): void;
  /** Zeitpunkt nur beim ersten Mal setzen */
  markOnce(name: TimingMark): void;
  /** Ist die Marke schon gesetzt? */
  has(name: TimingMark): boolean;
  /**
   * Der Chat-Kern meldet sich an: true nur beim ersten Mal. Ein verschachtelter
   * Turn (Konsultation, /goal) läuft dann ohne diesen Zeitnehmer.
   */
  claimTurn(): boolean;
  /** Dauer addieren */
  add(name: TimingSpan, ms: number): void;
  /** fn ausführen und ihre Dauer unter name addieren, auch wenn sie wirft */
  span<T>(name: TimingSpan, fn: () => Promise<T>): Promise<T>;
  setLoad(load: TurnLoad | undefined): void;
  setOutcome(outcome: TurnOutcome): void;
  snapshot(): TurnTiming;
}

const round = (ms: number) => Math.max(0, Math.round(ms));

export function createTurnTimer(now: () => number = () => performance.now()): TurnTimer {
  const origin = now();
  const at = new Map<TimingMark, number>();
  const ms = new Map<TimingSpan, number>();
  let load: TurnLoad | undefined;
  let outcome: TurnOutcome | undefined;
  let claimed = false;
  const timer: TurnTimer = {
    has(name) {
      return at.has(name);
    },
    claimTurn() {
      if (claimed) return false;
      claimed = true;
      return true;
    },
    mark(name) {
      at.set(name, now() - origin);
    },
    markOnce(name) {
      if (!at.has(name)) at.set(name, now() - origin);
    },
    add(name, value) {
      if (Number.isFinite(value)) ms.set(name, (ms.get(name) ?? 0) + Math.max(0, value));
    },
    async span(name, fn) {
      const started = now();
      try {
        return await fn();
      } finally {
        timer.add(name, now() - started);
      }
    },
    setLoad(value) {
      load = value;
    },
    setOutcome(value) {
      outcome = value;
    },
    snapshot() {
      const marks: Partial<Record<TimingMark, number>> = {};
      for (const name of TIMING_MARKS) if (at.has(name)) marks[name] = round(at.get(name)!);
      const spans: Partial<Record<TimingSpan, number>> = {};
      for (const name of TIMING_SPANS) if (ms.has(name)) spans[name] = round(ms.get(name)!);
      const queue = marks.turnStart !== undefined && marks.queueEnter !== undefined ? round(marks.turnStart - marks.queueEnter) : undefined;
      return {
        totalMs: round(now() - origin),
        at: marks,
        ms: spans,
        ...(queue !== undefined ? { queueMs: queue } : {}),
        ...(load ? { load: { ...load } } : {}),
        ...(outcome ? { outcome } : {}),
      };
    },
  };
  return timer;
}

const storage = new AsyncLocalStorage<TurnTimer>();

/** fn mit timer als Zeitnehmer des Turns ausführen */
export function withTurnTimer<T>(timer: TurnTimer, fn: () => Promise<T>): Promise<T> {
  return storage.run(timer, fn);
}

/**
 * fn ohne Zeitnehmer ausführen: Hintergrundarbeit und Nacharbeit, die der
 * Turn anstößt, aber nicht zu seinen Phasen gehört.
 */
export function withoutTurnTimer<T>(fn: () => T): T {
  return storage.exit(fn);
}

/** Zeitnehmer des laufenden Turns; undefined außerhalb eines Turns */
export function currentTurnTimer(): TurnTimer | undefined {
  return storage.getStore();
}

/** Dauer von fn unter name, wenn ein Turn läuft; sonst nur fn */
export function timed<T>(name: TimingSpan, fn: () => Promise<T>): Promise<T> {
  const timer = storage.getStore();
  return timer ? timer.span(name, fn) : fn();
}

/** Marke setzen, wenn ein Turn läuft */
export function markTurn(name: TimingMark, once = false): void {
  const timer = storage.getStore();
  if (!timer) return;
  if (once) timer.markOnce(name);
  else timer.mark(name);
}

// ---------------------------------------------------------------------------
// Lastprobe
// ---------------------------------------------------------------------------

/** Swap höchstens so oft neu lesen */
export const SWAP_REFRESH_MS = 60_000;

export interface LoadProbeDeps {
  loadavg(): number[];
  freemem(): number;
  /** belegter Swap in MB oder null; darf werfen */
  readSwapMb(): Promise<number | null>;
  now(): number;
}

/** Linux: SwapTotal minus SwapFree aus /proc/meminfo, ohne Prozess */
export function swapFromMeminfo(text: string): number | null {
  const total = /^SwapTotal:\s+(\d+)\s*kB/m.exec(text);
  const free = /^SwapFree:\s+(\d+)\s*kB/m.exec(text);
  if (!total || !free) return null;
  return Math.max(0, Math.round((Number(total[1]) - Number(free[1])) / 1024));
}

/** macOS: „total = 2048.00M  used = 1186.75M  free = 861.25M …“ aus sysctl vm.swapusage */
export function swapFromSysctl(text: string): number | null {
  const m = /used\s*=\s*([\d.]+)([KMG])/i.exec(text);
  if (!m) return null;
  const value = Number(m[1]);
  const unit = m[2].toUpperCase();
  return Math.round(unit === "G" ? value * 1024 : unit === "K" ? value / 1024 : value);
}

async function readSwapMbDefault(): Promise<number | null> {
  if (process.platform === "linux") return swapFromMeminfo(await readFile("/proc/meminfo", "utf8"));
  if (process.platform === "darwin") {
    const proc = Bun.spawn(["/usr/sbin/sysctl", "-n", "vm.swapusage"], { stdout: "pipe", stderr: "ignore", stdin: "ignore" });
    const timer = setTimeout(() => proc.kill(), 5_000);
    try {
      const [text] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
      return swapFromSysctl(text);
    } finally {
      clearTimeout(timer);
    }
  }
  return null;
}

const defaultLoadDeps: LoadProbeDeps = {
  loadavg,
  freemem,
  readSwapMb: readSwapMbDefault,
  now: () => Date.now(),
};

/**
 * Lastprobe je Turn: Load und freier Speicher direkt (kein Prozess), Swap aus
 * einem Zwischenspeicher, der höchstens einmal je SWAP_REFRESH_MS im
 * Hintergrund neu gelesen wird. Wirft nie; ohne Werte undefined.
 */
export function createLoadProbe(deps: Partial<LoadProbeDeps> = {}): () => TurnLoad | undefined {
  const d = { ...defaultLoadDeps, ...deps };
  let swapMb: number | undefined;
  let swapAt = Number.NEGATIVE_INFINITY;
  let reading = false;
  const refreshSwap = () => {
    if (reading || d.now() - swapAt < SWAP_REFRESH_MS) return;
    reading = true;
    swapAt = d.now();
    let pending: Promise<number | null>;
    try {
      pending = d.readSwapMb();
    } catch {
      reading = false;
      return;
    }
    void pending
      .then(value => { if (typeof value === "number" && Number.isFinite(value)) swapMb = value; })
      .catch(() => {})
      .finally(() => { reading = false; });
  };
  return () => {
    try {
      refreshSwap();
      const load1 = d.loadavg()[0];
      const free = d.freemem();
      if (!Number.isFinite(load1) || !Number.isFinite(free)) return undefined;
      return {
        load1: Math.round(load1 * 100) / 100,
        freeMb: Math.round(free / 1024 / 1024),
        ...(swapMb !== undefined ? { swapMb } : {}),
      };
    } catch {
      return undefined;
    }
  };
}

const probeLoad = createLoadProbe();

/** Zeitnehmer für einen eben angenommenen Turn, mit Lastprobe */
export function startTurnTimer(): TurnTimer {
  const timer = createTurnTimer();
  timer.setLoad(probeLoad());
  return timer;
}

// ---------------------------------------------------------------------------
// Logzeile
// ---------------------------------------------------------------------------

export const TIMING_LOG_PREFIX = "[timing]";

/**
 * Eine Zeile je Turn, etwa
 * „[timing] channel=telegram outcome=ok total=15234 queue=0 at.turnStart=4 … ms.search=812 … load1=2.31 freeMb=1234 swapMb=512“.
 * channel ist ein fester Name, kein Inhalt.
 */
export function timingLogLine(channel: string, timing: TurnTiming): string {
  const parts = [TIMING_LOG_PREFIX, `channel=${channel.replace(/[^a-z-]/g, "") || "?"}`];
  if (timing.outcome) parts.push(`outcome=${timing.outcome}`);
  parts.push(`total=${timing.totalMs}`);
  if (timing.queueMs !== undefined) parts.push(`queue=${timing.queueMs}`);
  for (const name of TIMING_MARKS) if (timing.at[name] !== undefined) parts.push(`at.${name}=${timing.at[name]}`);
  for (const name of TIMING_SPANS) if (timing.ms[name] !== undefined) parts.push(`ms.${name}=${timing.ms[name]}`);
  if (timing.load) {
    parts.push(`load1=${timing.load.load1}`, `freeMb=${timing.load.freeMb}`);
    if (timing.load.swapMb !== undefined) parts.push(`swapMb=${timing.load.swapMb}`);
  }
  return parts.join(" ");
}

/** Logzeile schreiben; ein Fehler dabei stört den Turn nie */
export function logTurnTiming(channel: string, timer: TurnTimer | undefined, outcome?: TurnOutcome): void {
  if (!timer) return;
  try {
    if (outcome) timer.setOutcome(outcome);
    console.log(timingLogLine(channel, timer.snapshot()));
  } catch {
    // Messwerte sind verzichtbar
  }
}

/** metadata.timing für die gespeicherte Antwort; ohne laufenden Turn leer */
export function timingMetadata(): { timing?: TurnTiming } {
  const timer = storage.getStore();
  if (!timer) return {};
  try {
    return { timing: { ...timer.snapshot(), outcome: "ok" } };
  } catch {
    return {};
  }
}

/** Ausgang eines WebUI-Turns aus seinem Ergebnis */
export function outcomeOf(result: object | undefined): TurnOutcome {
  const r = result as { aborted?: unknown; failed?: unknown; deferred?: unknown } | undefined;
  if (!r || r.failed) return "failed";
  return r.aborted || r.deferred ? "aborted" : "ok";
}

/**
 * Einen ganzen Kanal-Turn mit eigenem Zeitnehmer ausführen und danach die
 * Zeile [timing] schreiben, auch bei Fehler oder Abbruch.
 */
export async function runTimedTurn<R extends object>(
  channel: string, fn: () => Promise<R>, start: () => TurnTimer = startTurnTimer): Promise<R> {
  const timer = start();
  let outcome: TurnOutcome = "failed";
  try {
    const result = await withTurnTimer(timer, fn);
    outcome = outcomeOf(result);
    return result;
  } finally {
    logTurnTiming(channel, timer, outcome);
  }
}
