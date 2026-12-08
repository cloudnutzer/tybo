/** Verdrahtung ohne Dienstimport: Import und web:dev starten keine Messprozesse. */
import type { EngineResult } from "./types";

export type AgyUsageTurn = Pick<EngineResult, "engine" | "accounting" | "accessBinding" | "aborted">;
export interface AgyUsageTriggers { afterTurn(result: AgyUsageTurn): void; activate(): void }
let installed: AgyUsageTriggers | undefined;
export function installAgyUsageTriggers(triggers: AgyUsageTriggers): () => void {
  installed = triggers;
  return () => { if (installed === triggers) installed = undefined; };
}
export function scheduleAgyUsageAfterTurn(result: AgyUsageTurn): void {
  try { installed?.afterTurn(result); } catch { /* Messfehler kosten keine Antwort. */ }
}
export function scheduleAgyUsageActivation(): void {
  try { installed?.activate(); } catch { /* Einstellungen bleiben auch ohne Messquelle nutzbar. */ }
}
