/** Strikte Anmeldeauswahl für agy (M15-02, Entscheidung 0032). */
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { presentValue } from "../env-values";
import { AGY_NO_AUTO_UPDATE } from "./agy-version";

export type AgyEnv = Readonly<Record<string, string | undefined>>;
export type AgyAuthMode = "apiKey" | "account";
export const AGY_API_KEY_MISSING = "agy: GEMINI_API_KEY fehlt, ist leer oder ein Platzhalter. Kein Wechsel zur Kontoanmeldung.";
export const AGY_AUTH_INVALID = "agy: AGY_AUTH ist ungültig. Erlaubt sind apiKey und account; der Start bleibt gesperrt.";

/**
 * Vorsichtsregel von tybo (Beleg A03), keine Behauptung, dass agy jeden Namen
 * auswertet. Freigabelisten und MCP dürfen keinen zweiten Anmeldeweg öffnen.
 */
export const AGY_BLOCKED_ENV: readonly string[] = Object.freeze([
  "AGY_AUTH", "AGY_ADC_AUTH", "AGY_ENTERPRISE_AUTH", "GOOGLE_GEMINI_BASE_URL",
  "GOOGLE_GENAI_USE_VERTEXAI", "GOOGLE_GENAI_USE_ENTERPRISE", "GOOGLE_CLOUD_PROJECT",
  "GOOGLE_CLOUD_LOCATION", "GOOGLE_CLOUD_QUOTA_PROJECT", "GCLOUD_PROJECT",
  "GOOGLE_APPLICATION_CREDENTIALS", "GOOGLE_API_KEY", "GOOGLE_GENERATIVE_AI_API_KEY",
  "GEMINI_BASE_URL", "GEMINI_API_BASE_URL", "ANTHROPIC_API_KEY", "OPENAI_API_KEY", "OPENAI_BASE_URL",
]);

/** AGY_ACCOUNT* gehört bei agy zu Werkzeugkonten, nicht zur Modellauswahl. */
export function isAgyProtectedEnv(name: string): boolean {
  const upper = name.toUpperCase();
  return upper === "GEMINI_API_KEY" || upper.startsWith("AGY_ACCOUNT") || AGY_BLOCKED_ENV.includes(upper);
}

export interface AgyAuth {
  readonly mode: AgyAuthMode | null;
  readonly source: "setting" | "derived";
  readonly keyPresent: boolean;
  readonly bindingId: string;
  readonly expectedIdentityHash?: string;
  readonly problem?: string;
}

/** Schlüssel bleiben flüchtig und sind kein serialisierbarer Teil des Anmeldebefunds. */
const keys = new WeakMap<AgyAuth, string>();
export function agyHash(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

export function agyIdentityHash(email: string | undefined): string | undefined {
  const normalized = email?.trim().toLowerCase();
  return normalized ? agyHash(["agy-identity-v1", normalized]) : undefined;
}

/**
 * Lokale Bindung: Anmeldeart, normalisierter Sollwert, uid und HOME. Nur der
 * Hash verlässt diese Funktion. Ein anderes HOME isoliert keinen Schlüsselbund.
 * uid kommt vom Betriebssystem, nie aus einer frei gesetzten UID-Variablen.
 */
export function resolveAgyAuth(env: AgyEnv = process.env, uid: number | undefined = process.getuid?.()): Readonly<AgyAuth> {
  const raw = env.AGY_AUTH?.trim();
  const source = raw ? "setting" : "derived";
  const mode = !raw || raw === "apiKey" ? "apiKey" : raw === "account" ? "account" : null;
  const key = mode === "apiKey" ? presentValue(env, "GEMINI_API_KEY") : undefined;
  const email = env.AGY_ACCOUNT_EMAIL?.trim().toLowerCase() || "";
  const auth: AgyAuth = Object.freeze({
    mode, source, keyPresent: !!key,
    bindingId: agyHash(["agy-binding-v1", mode, email, uid ?? null, env.HOME ?? ""]),
    ...(agyIdentityHash(email) ? { expectedIdentityHash: agyIdentityHash(email) } : {}),
    ...(!mode ? { problem: AGY_AUTH_INVALID } : mode === "apiKey" && !key ? { problem: AGY_API_KEY_MISSING } : {}),
  });
  if (key) keys.set(auth, key);
  return auth;
}

/** Auch ein ersetzter Schlüssel invalidiert Status/Katalog. Kein Rohwert, Präfix oder Längenhinweis. */
export function agyAuthCacheKey(env: AgyEnv = process.env, uid: number | undefined = process.getuid?.()): string {
  const auth = resolveAgyAuth(env, uid);
  return agyHash(["agy-auth-v1", auth, keys.get(auth) ?? null]);
}

export function validAgyBinding(value: unknown): value is string {
  return typeof value === "string" && value.length === 64 && /^[a-f0-9]{64}$/.test(value);
}

export function validAgySessionId(value: unknown): value is string {
  return typeof value === "string" && value.length === 36 && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value);
}

/** Sessions gelten nur im selben Arbeitsordner und Zugang, einschließlich Schlüsselwechsel. */
export function agySessionBinding(auth: AgyAuth, cwd: string): string {
  return agyHash(["agy-session-v1", auth.bindingId, keys.get(auth) ?? null, resolve(cwd)]);
}

/** Nur lokale Werte, keine Anmeldung und kein Lesen des agy-Speichers. */
export function currentAgySessionBinding(cwd = process.cwd(), env: AgyEnv = process.env): string | undefined {
  const auth = resolveAgyAuth(env);
  return auth.problem ? undefined : agySessionBinding(auth, cwd);
}

/** Flüchtiger Kontext für die Wechselregel, keine neue Auswahl je Stufe. */
export function currentAgyUsageBinding(env: AgyEnv = process.env): import("./usage").AgyUsageBinding | undefined {
  const auth = resolveAgyAuth(env);
  return auth.mode && !auth.problem ? { auth: auth.mode, bindingId: auth.bindingId } : undefined;
}

/** Ein ungültiger Schlüssel endet im Schlüsselpfad; er wählt niemals das Konto. */
export function assertAgyAuth(auth: AgyAuth): void {
  if (auth.problem) throw new AgyAuthError(auth.problem);
}

export class AgyAuthError extends Error {}

/** Abschließende Schlüsselzuordnung aus genau dem beim Start erfassten Kontext. */
export function withAgyAuth(target: Readonly<Record<string, string>>, auth: AgyAuth): Record<string, string> {
  const out = { ...target };
  for (const name of Object.keys(out)) if (isAgyProtectedEnv(name)) delete out[name];
  const key = keys.get(auth);
  if (auth.mode === "apiKey" && !auth.problem && key) out.GEMINI_API_KEY = key;
  // Kein Selbst-Update während eines Laufs von tybo (Wert und Beleg: AGY_NO_AUTO_UPDATE).
  return { ...out, ...AGY_NO_AUTO_UPDATE };
}

/** Ausschließlich sitzungsbezogene Werte, laut Hilfe von agy 1.5.18 nie gespeichert. */
export function agyAuthSettingsArgs(auth: AgyAuth): readonly string[] {
  assertAgyAuth(auth);
  return Object.freeze(["--settings", JSON.stringify({ modelProvider: auth.mode === "apiKey" ? "gemini" : "", useG1Credits: false })]);
}
