/** Maskierte Ablehnungen und eine gemeinsame Meldungsgrenze, auch über Neustarts. */
import { mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { atomicWriteFile } from "../atomic-file";
import { outboxDelivered } from "../channels";
import { acquireFileLock, releaseFileLock } from "../file-lock";
import type { OutboxSender } from "../outbox";

const NOTICE_INTERVAL_MS = 60 * 60_000;
export type AccessDenialReason = "proof" | "number" | "unidentified";
export type DeniedAccessNotifier = (text: string) => Promise<void>;
type PhoneNumbers = { caller: string; called: string };

/** Die Eingabe stammt aus checkCaller; auch versehentliche Rohwerte geben höchstens drei Ziffern aus. */
export function maskPhone(number: string): string {
  const digits = number.replace(/\D/g, "");
  return digits ? `***${digits.slice(-3)}` : "-";
}

const REASONS: Record<AccessDenialReason, string> = {
  proof: "zweiter Nachweis fehlt",
  number: "Rufnummer nicht freigeschaltet",
  unidentified: "keine Rufnummer gemeldet",
};

/** Eine Zeile je abgelehntem Zug. Weder Gesprächs-ID noch Kanal oder andere freie Header werden ausgegeben. */
export async function reportDeniedAccess(
  numbers: PhoneNumbers, reason: AccessDenialReason, notify?: DeniedAccessNotifier, log: (line: string) => void = console.warn,
): Promise<void> {
  const text = `Persönlicher Zugriff an der Sprach-Brücke abgewiesen: ${REASONS[reason]}. ` +
    `Anrufer=${maskPhone(numbers.caller)}, angerufen=${maskPhone(numbers.called)}.`;
  log(`[bridge] ${text}`);
  try {
    await notify?.(text);
  } catch {
    // Ein Fehler des Meldungswegs ändert die Ablehnung nicht und verrät keine Fehlertexte.
    log("[bridge] Meldung über abgewiesenen Zugriff fehlgeschlagen.");
  }
}

async function lastAttemptAt(path: string): Promise<number | null> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  const state: unknown = JSON.parse(raw);
  const at = state && typeof state === "object" && "lastAttemptAt" in state ? state.lastAttemptAt : undefined;
  if (typeof at !== "number" || !Number.isFinite(at) || at < 0) throw new Error("Ungültiger Meldungszustand");
  return at;
}

async function claimNotice(path: string, now: () => number): Promise<boolean> {
  await mkdir(dirname(path), { recursive: true });
  const lockPath = `${path}.lock`;
  const lock = await acquireFileLock(lockPath);
  try {
    const previous = await lastAttemptAt(path);
    const at = now();
    if (!Number.isFinite(at) || at < 0) throw new Error("Ungültige Uhrzeit");
    if (previous !== null && at - previous < NOTICE_INTERVAL_MS) return false;
    // Vor dem Versand reservieren: auch unklare Zustellung, Absturz und parallele Züge zählen.
    await atomicWriteFile(path, JSON.stringify({ lastAttemptAt: at }) + "\n");
    return true;
  } finally {
    await releaseFileLock(lockPath, lock);
  }
}

export function createDeniedAccessNotifier(options: {
  stateFile: string;
  send: OutboxSender;
  now?: () => number;
  log?: (line: string) => void;
}): DeniedAccessNotifier {
  return async text => {
    try {
      if (!await claimNotice(options.stateFile, options.now ?? Date.now)) return;
      const result = await options.send({ source: "voice-bridge", text, format: "plain" });
      if (!outboxDelivered(result)) throw new Error("Meldung nicht zugestellt");
    } catch {
      // Bei beschädigter Ablage keine neue Meldung; eine unklare Zustellung nie sofort wiederholen.
      (options.log ?? console.warn)("[bridge] Zugriffsmeldung nicht gesendet oder nicht festgehalten; Stundengrenze bleibt bestehen.");
    }
  };
}
