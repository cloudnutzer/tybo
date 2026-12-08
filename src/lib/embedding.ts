/**
 * Embeddings des Bots für die Supabase-Datenbank (Issue #167): Fakten
 * (memory), Bilder (assets) und Suchanfragen gegen diese Spalten. Anbieter und
 * Modell aus EMBEDDING_PROVIDER/EMBEDDING_MODEL, dieselbe Logik wie in den
 * Edge Functions (supabase/functions/_shared/embedding.ts). Vor jedem
 * Embedding prüft embedForDatabase die Anbieterkennung der Datenbank
 * (Abschnitt Anbieterkennung); passt sie nicht, entsteht kein Vektor.
 *
 * Seit Issue #168 prüft die Datenbank selbst beim Schreiben und Vergleichen:
 * Schreiber geben mit embedding_model an, womit der Vektor entstand
 * (embedWithConfig, embeddingColumns), das Ranking der Fakten holt die
 * Vektoren über embedding_fact_vectors mit Anbieter und Modell des
 * Suchvektors (factVectorsFor). Eine zwischengespeicherte Freigabe allein
 * lässt also keinen Vergleich verschiedener Anbieter zu. Seit Issue #742
 * rechnet die Datenbank die Ähnlichkeit der Fakten selbst
 * (factSimilaritiesFor), mit derselben Prüfung; die Vektoren verlassen sie
 * dann nicht mehr.
 *
 * Gibt null zurück, wenn kein Embedding entstehen kann oder darf; Aufrufer
 * fallen dann auf Text bzw. lexikalisches Ranking zurück. Im Log stehen nur
 * feste Sätze, nie Schlüssel oder Antworten der Anbieter.
 */

import { drainQueue, ReindexStoreError, restReindexStore, type DrainOutcome } from "./embedding-reindex";
import { supabaseFetch } from "./supabase-request";
import { timed } from "./turn-timing";
import {
  checkProviderSetup,
  embedForDatabase as embedChecked,
  embeddingConfig,
  firstReport,
  hasCredentials,
  MISSING_FUNCTION_CODES,
  REGISTRY_TIMEOUT_MS,
  restHeaders,
  type EmbeddingConfig,
  type EnvReader,
  type FetchLike,
  type ProviderCheck,
  type RegistryTarget,
} from "../../supabase/functions/_shared/embedding";

const processEnv: EnvReader = name => process.env[name];
/** Registry-Zugriffe teilen die Datenbankfrist; Anbieter behalten ihren eigenen Transport. */
const embeddingFetch: FetchLike = (url, init) => {
  const database = process.env.SUPABASE_URL;
  return database && new URL(String(url)).origin === new URL(database).origin ? supabaseFetch(url, init) : fetch(url, init);
};

/** Supabase-Adresse und Server-Schlüssel des Bots; null ohne Supabase */
export function registryTarget(env: EnvReader = processEnv): RegistryTarget | null {
  const url = (env("SUPABASE_URL") ?? "").trim();
  const key = (env("SUPABASE_SERVICE_ROLE_KEY") ?? "").trim();
  return url && key ? { url, key } : null;
}

/** Vektor samt Anbieter und Modell, womit er entstand */
export interface ConfiguredEmbedding {
  vector: number[];
  config: EmbeddingConfig;
}

export async function embedWithConfig(text: string, env: EnvReader = processEnv, fetchFn: FetchLike = embeddingFetch): Promise<ConfiguredEmbedding | null> {
  // Phasenzeiten (Issue #933): alle Embeddings eines Turns zusammen
  const result = await timed("embedding", () => embedChecked(text, env, fetchFn, registryTarget(env)));
  if (result.ok && result.config) return { vector: result.vector, config: result.config };
  if (result.ok) return null;
  // Fehlender Schlüssel ist der Normalfall ohne semantische Suche, kein Fehler
  if (result.reason !== "kein-zugang" && firstReport(result.message)) console.warn(`[embedding] Kein Embedding: ${result.message}`);
  return null;
}

export async function embedForDatabase(text: string, env: EnvReader = processEnv, fetchFn: FetchLike = embeddingFetch): Promise<number[] | null> {
  return (await embedWithConfig(text, env, fetchFn))?.vector ?? null;
}

/** PostgREST liefert vector-Spalten als Text „[…]“ */
export function parseVector(raw: unknown): number[] | null {
  if (Array.isArray(raw)) return raw.every(v => typeof v === "number") ? (raw as number[]) : null;
  if (typeof raw !== "string") return null;
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) && parsed.every(v => typeof v === "number") ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Ruft eine der Funktionen für das Ranking der Fakten und liefert ihre Zeilen.
 * „fehlt“: die Datenbank kennt die Funktion nicht (PostgREST meldet sie
 * unbekannt). null: nicht erreichbar, Fehler oder unlesbare Antwort.
 */
async function factRankingRows(
  fn: "embedding_fact_vectors" | "embedding_fact_similarities",
  body: Record<string, unknown>,
  target: RegistryTarget,
  fetchFn: FetchLike,
): Promise<unknown[] | "fehlt" | null> {
  let res: Response;
  try {
    res = await fetchFn(`${target.url.replace(/\/+$/, "")}/rest/v1/rpc/${fn}`, {
      method: "POST",
      headers: restHeaders(target.key),
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(REGISTRY_TIMEOUT_MS),
    });
  } catch {
    return null;
  }
  if (res.status === 404) {
    try {
      const data = (await res.json()) as { code?: unknown } | null;
      return typeof data?.code === "string" && MISSING_FUNCTION_CODES.includes(data.code) ? "fehlt" : null;
    } catch {
      return null;
    }
  }
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    return null;
  }
  try {
    const rows = await res.json();
    return Array.isArray(rows) ? rows : null;
  } catch {
    return null;
  }
}

/**
 * Vektoren der Fakten für das Ranking, geprüft in der Datenbank
 * (embedding_fact_vectors): nur ohne Umstellung, nur wenn die Datenbank genau
 * diesen Anbieter festhält, nur Fakten mit demselben embedding_model.
 * „fehlt“: der Datenbank fehlt die Migration 20260928 (dann gibt es auch
 * keine Umstellung, der Aufrufer rankt wie vor #168). null: nicht lesbar,
 * kein Ranking nach Vektoren.
 *
 * Die Antwort trägt alle Vektoren (rund 19 KB je Fakt). Seit Issue #742 ist
 * das nur noch der Rückfall für Datenbanken ohne embedding_fact_similarities.
 */
export async function factVectorsFor(
  config: EmbeddingConfig,
  target: RegistryTarget,
  fetchFn: FetchLike = (u, i) => fetch(u, i),
): Promise<Map<string, number[]> | "fehlt" | null> {
  const rows = await factRankingRows("embedding_fact_vectors", { p_provider: config.provider, p_model: config.model }, target, fetchFn);
  if (!rows || rows === "fehlt") return rows;
  const out = new Map<string, number[]>();
  for (const row of rows as { id?: unknown; embedding?: unknown }[]) {
    const v = parseVector(row?.embedding);
    if (v && row?.id !== undefined && row?.id !== null) out.set(String(row.id), v);
  }
  return out;
}

/**
 * Ähnlichkeit jedes Fakts zum Suchvektor, gerechnet und geprüft in der
 * Datenbank (embedding_fact_similarities, Issue #742): dieselben Filter wie
 * embedding_fact_vectors, aber die Antwort trägt je Fakt nur id und eine Zahl
 * statt des Vektors. „fehlt“: der Datenbank fehlt die Migration 20261122,
 * der Aufrufer nimmt den Weg über factVectorsFor. null: nicht lesbar, kein
 * Ranking nach Vektoren. Zeilen ohne id oder ohne endliche Zahl zählen nicht.
 */
export async function factSimilaritiesFor(
  query: ConfiguredEmbedding,
  target: RegistryTarget,
  fetchFn: FetchLike = (u, i) => fetch(u, i),
): Promise<Map<string, number> | "fehlt" | null> {
  const body = { p_provider: query.config.provider, p_model: query.config.model, query_embedding: query.vector };
  const rows = await factRankingRows("embedding_fact_similarities", body, target, fetchFn);
  if (!rows || rows === "fehlt") return rows;
  const out = new Map<string, number>();
  for (const row of rows as { id?: unknown; similarity?: unknown }[]) {
    const similarity = row?.similarity;
    if (typeof similarity === "number" && Number.isFinite(similarity) && row?.id !== undefined && row?.id !== null) out.set(String(row.id), similarity);
  }
  return out;
}

/** So oft zieht der Bot vorgemerkte Zeilen nach (drainEmbeddingQueue) */
export const DRAIN_INTERVAL_MS = 10 * 60_000;

/**
 * Nachzug (Issue #168): Zeilen, die die Datenbank ohne Vektor vorgemerkt hat,
 * weil ein verspäteter Schreiber für neuen oder geänderten Text einen Vektor
 * des alten Anbieters brachte, mit dieser Einstellung rechnen
 * (drainQueue). Nur mit Supabase und Zugang zum Anbieter; die Datenbank
 * schreibt nur, wenn sie genau diese Einstellung festhält und keine
 * Umstellung läuft. Der Bot ruft das beim Start und alle DRAIN_INTERVAL_MS
 * auf. Wirft nie; null: nichts zu tun oder nicht möglich.
 */
export async function drainEmbeddingQueue(env: EnvReader = processEnv, fetchFn: FetchLike = (u, i) => fetch(u, i)): Promise<DrainOutcome | null> {
  const target = registryTarget(env);
  const parsed = embeddingConfig(env);
  if (!target || !parsed.ok || !hasCredentials(parsed.config, env)) return null;
  try {
    return await drainQueue({ store: restReindexStore(target, fetchFn), config: parsed.config, env, fetch: fetchFn });
  } catch (e) {
    if (!(e instanceof ReindexStoreError)) console.warn("[embedding] Nachzug vorgemerkter Einträge gescheitert");
    return null;
  }
}

/**
 * Prüfung beim Start des Bots (nur mit Supabase):
 * passt EMBEDDING_PROVIDER/EMBEDDING_MODEL zur Kennung der Datenbank? Liefert
 * null ohne Supabase. Wirft nie.
 */
export async function checkEmbeddingAtStartup(env: EnvReader = processEnv, fetchFn: FetchLike = (u, i) => fetch(u, i)): Promise<ProviderCheck | null> {
  const target = registryTarget(env);
  if (!target) return null;
  try {
    return await checkProviderSetup(env, target, fetchFn);
  } catch {
    return { ok: false, message: "Embeddings: die Prüfung der Anbieterkennung ist fehlgeschlagen." };
  }
}
