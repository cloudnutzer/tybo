/**
 * Anmeldestand von agy für Prüfbericht und Einrichtung (Issue #930, Nachtrag 0032).
 *
 * Einzige Quelle ist `agy --log-file <eigene Datei> models`: ein unterstützter
 * Befehl ohne Modell-Turn. tybo liest dabei keine Tokens und keinen Speicher
 * von agy, sondern nur die Protokolldatei dieses einen Aufrufs, und löscht sie
 * danach. Ohne Anmeldung endet der Befehl mit Exit 1 und „Please sign in“,
 * ohne Browser (Probe mit agy 1.5.20 am 1.12.2026). Wie Ausgabe und Protokoll
 * nach einer echten Anmeldung aussehen, ist noch nicht belegt; deshalb bleibt
 * jeder unklare Befund „unbekannt“ und nie „angemeldet“.
 */
import { AGY_ERROR_TEXT } from "./agy-errors";
import { agyIdentityHash } from "./agy-auth";
import { AGY_MODEL_IDS } from "./agy-model-ids";

export type AgyLoginState = "signed-in" | "signed-out" | "unknown";
export interface AgyLogin {
  readonly state: AgyLoginState;
  /** Maskierte Adresse, etwa „a…@gmail.com“; nie die volle Adresse. */
  readonly account?: string;
  /** Nur zum Vergleich mit AGY_ACCOUNT_EMAIL, nie angezeigt. */
  readonly identityHash?: string;
  /** Bekannte Modellnamen aus der Liste von `agy models`; leer, wenn nicht auswertbar. */
  readonly models: readonly string[];
  readonly message: string;
}

export const AGY_LOGIN_TIMEOUT_MS = 15_000;
export const AGY_NOT_SIGNED_IN = AGY_ERROR_TEXT.not_signed_in;

/** Nur diese Form; keine Konto-, Projekt- oder Modellauswahl, kein -p. */
export function agyLoginCommand(bin: string, logFile: string): string[] {
  return [bin, "--log-file", logFile, "models"];
}

/** Erstes Zeichen des lokalen Teils, dann „…“, Domain bleibt sichtbar. */
export function maskAgyEmail(email: string): string {
  const [local, domain] = email.trim().toLowerCase().split("@");
  if (!local || !domain) return "…";
  return `${local[0]}…@${domain}`;
}

const SIGNED_OUT = /Please sign in|You are not logged into Antigravity|authentication required/i;
const LOG_IDENTITY = [
  /applyAuthResult: email=([^,\s]+@[^,\s]+), authMethod=([^,\s]*)/g,
  /authenticated successfully as ([^\s,]+@[^\s,]+)/g,
];

/** Letzte belegte Adresse aus dem eigenen Protokoll, sonst undefined. Schlüsselanmeldung zählt nicht. */
export function agyLoginEmailFromLog(log: string | undefined): string | undefined {
  if (!log) return undefined;
  let found: string | undefined;
  for (const pattern of LOG_IDENTITY) {
    for (const match of log.matchAll(pattern)) {
      if (match[2] === "gemini_api_key") continue;
      found = match[1];
    }
  }
  return found?.toLowerCase();
}

export interface AgyLoginRun {
  code: number;
  stdout: string;
  stderr: string;
  timedOut?: boolean;
  aborted?: boolean;
  spawnError?: string;
}

export function parseAgyLogin(run: AgyLoginRun, log?: string): AgyLogin {
  const models = AGY_MODEL_IDS.filter(id => run.stdout.includes(id));
  if (run.spawnError) return { state: "unknown", models: [], message: "agy models ließ sich nicht starten." };
  if (run.aborted) return { state: "unknown", models: [], message: "agy models wurde abgebrochen." };
  if (run.timedOut) return { state: "unknown", models: [], message: `agy models antwortet nicht (Zeitlimit nach ${AGY_LOGIN_TIMEOUT_MS / 1000} Sekunden).` };
  if (run.code !== 0 && SIGNED_OUT.test(run.stderr)) return { state: "signed-out", models: [], message: AGY_NOT_SIGNED_IN };
  if (run.code !== 0) return { state: "unknown", models: [], message: `agy models endete mit Exit-Code ${run.code}; Anmeldung unklar.` };
  const email = agyLoginEmailFromLog(log);
  const hash = agyIdentityHash(email);
  return {
    state: "signed-in", models, ...(email ? { account: maskAgyEmail(email) } : {}), ...(hash ? { identityHash: hash } : {}),
    message: email ? `agy angemeldet als ${maskAgyEmail(email)}.` : "agy angemeldet; die Adresse des Kontos war im Protokoll nicht erkennbar.",
  };
}
