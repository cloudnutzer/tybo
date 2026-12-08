/**
 * Belegter Schlüsselkatalog aus M15, Basisname und Effort bleiben getrennt.
 * Kontokatalog seit 1.12.2026 dieselben Namen und Stufen, ohne Preisgrenze;
 * nach der ersten Anmeldung mit `agy models` (tybo pruefen) abgleichen.
 */
import { agyAuthCacheKey, resolveAgyAuth, type AgyAuthMode, type AgyEnv } from "./agy-auth";
import { AGY_EFFORT_LEVELS, AGY_MODEL_IDS } from "./agy-model-ids";

export { AGY_EFFORT_LEVELS, AGY_MODEL_IDS } from "./agy-model-ids";
export type AgyEffort = (typeof AGY_EFFORT_LEVELS)[number];
export interface AgyModel {
  readonly id: string;
  readonly efforts: readonly AgyEffort[];
}
const KEY_MODELS: readonly AgyModel[] = Object.freeze(AGY_MODEL_IDS.map(id => Object.freeze({
  id, efforts: Object.freeze(id === "gemini-4-neon" || id === "gemini-4-hydrogen"
    ? [...AGY_EFFORT_LEVELS] : ["low", "medium", "high"] as AgyEffort[]),
})));

const ACCOUNT_MODELS: readonly AgyModel[] = Object.freeze(KEY_MODELS.map(model => Object.freeze({ ...model })));

export interface AgyModelCatalog {
  readonly auth: AgyAuthMode | null;
  readonly bindingId: string;
  readonly cacheKey: string;
  readonly models: readonly AgyModel[];
}

/** Nur der aktuelle Zugang bleibt im Cache; auch ein Schlüsselwechsel verwirft ihn. */
export function createAgyModelCatalog() {
  let cached: AgyModelCatalog | undefined;
  return (env: AgyEnv = process.env): AgyModelCatalog => {
    const auth = resolveAgyAuth(env);
    const cacheKey = agyAuthCacheKey(env);
    if (cached?.cacheKey !== cacheKey) cached = Object.freeze({
      auth: auth.mode, bindingId: auth.bindingId, cacheKey,
      // Eigene Liste je Anmeldeart; ein Modell außerhalb des Abos meldet agy selbst als Fehler.
      models: auth.problem || !auth.mode ? Object.freeze([]) : auth.mode === "apiKey" ? KEY_MODELS : ACCOUNT_MODELS,
    });
    return cached;
  };
}

export const agyModelCatalog = createAgyModelCatalog();

export class AgyModelError extends Error {}

/** Fehlendes Modell ist ein Fehler; fehlender Effort wird ausdrücklich medium. */
export function requireAgyModel(request: { model?: string; effort?: string }, catalog: AgyModelCatalog): { model: string; effort: AgyEffort } {
  if (!request.model) throw new AgyModelError("agy: Ein ausdrückliches Modell ist erforderlich. Bitte engine.agy.model prüfen.");
  if (catalog.auth === "account" && !catalog.models.length) {
    throw new AgyModelError("agy: Für die Kontoanmeldung ist noch kein Modellkatalog belegt. Kontostart gesperrt.");
  }
  const model = catalog.models.find(model => model.id === request.model);
  if (!model) throw new AgyModelError("agy: Modell nicht im Katalog dieser Anmeldeart. Basisname ohne Effort-Endung verwenden.");
  const effort = request.effort ?? "medium";
  if (!model.efforts.some(level => level === effort)) {
    throw new AgyModelError(`agy: Effort für dieses Modell nicht zulässig. Erlaubt: ${model.efforts.join(", ")}.`);
  }
  if (catalog.auth === "apiKey" && model.id !== "gemini-4-neon") {
    throw new AgyModelError("agy: Modell ohne Preisfreigabe im Schlüsselmodus. Nur gemini-4-neon ist startbar.");
  }
  return { model: model.id, effort: effort as AgyEffort };
}
