/**
 * Motor-Schnittstelle (Entscheidung 0018, Issue #121): ein Chat-Turn läuft
 * über einen Motor: Claude Code, Codex (Issue #123), OpenCode (Issue #127),
 * die Anthropic API (Issue #347) oder agy (Issue #845), alle hinter derselben
 * Schnittstelle.
 */

import type { RunStep } from "../claude";
import type { TurnTools } from "../turn-tools";
import type { StallPhase } from "../stream-phase";
import type { AgyUsageBinding, UsageWindow } from "./usage";

export type EngineId = "claude" | "codex" | "opencode" | "api" | "agy";

export const ENGINE_IDS: readonly EngineId[] = ["claude", "codex", "opencode", "api", "agy"];

export interface EngineRequest {
  prompt: string;
  /** Nur api: stabiler Systemtext einer neuen Sitzung, beim Fortsetzen aus deren Datei. */
  system?: string;
  /** true: Fortschritt während des Laufs (Rückrufe, Leerlauf-Grenze); false: Ergebnis am Ende */
  streaming: boolean;
  /** Modell des Motors; agy verlangt einen Basisnamen, sonst gilt ohne Wert der Motorstandard. */
  model?: string;
  /** Effort-Stufe; agy setzt ohne Wert ausdrücklich medium, sonst gilt der Motorstandard. */
  effort?: string;
  /** Session des Motors fortsetzen */
  resumeSessionId?: string;
  /** agy: erwartete lokale Bindung der fortzusetzenden Session, am Motorstart erneut geprüft. */
  resumeSessionBinding?: string;
  /** agy: bei der Stufenwahl erfasste Laufbindung, keine wählbare Anmeldeart. */
  agyBinding?: AgyUsageBinding;
  /**
   * Der Prompt ist die Antwort auf eine Rückfrage des Registers (Knopf,
   * task-resume.ts). Motor api: eine schon beantwortete Rückfrage wird dann
   * nicht noch einmal fortgesetzt. Schließt questions ein: wer per Knopf
   * fortsetzt, legt eine Folgefrage selbst im Register an. Andere Motoren
   * ignorieren das Feld.
   */
  answersQuestion?: boolean;
  /**
   * Der Aufrufer legt eine Rückfrage aus der Antwort im Register an (Chat-Kern
   * mit onQuestion). Nur dann darf ask_user im Motor api eine Pause erzeugen,
   * und nur dann beantwortet der Prompt eine offene Pause. Ohne Angabe (Konsultation,
   * Denkauftrag, Befehl, Anruf, jeder künftige Aufrufer) bleibt eine offene
   * Pause offen und es entsteht keine neue: die Freigabe muss ausdrücklich
   * kommen, nicht das Verbot (Issue #348).
   */
  questions?: boolean;
  /**
   * Turn ohne Telegram (Denkauftrag aus dem Telefonhörer, Issue #259) im
   * WebUI-Gespräch conversationId: Planungswerkzeuge des Motors api legen
   * Erinnerungen dann wie [REMIND:] nur für die WebUI an.
   */
  noTelegram?: { conversationId: string };
  /** Obergrenze der Gesamtzeit */
  timeoutMs: number;
  /**
   * Nur streaming: so lange ohne Lebenszeichen des Motors wird der Lauf
   * beendet (timeoutKind "idle"). Fehlt: nur timeoutMs gilt.
   */
  idleTimeoutMs?: number;
  cwd: string;
  /**
   * Bauordner (Issue #1061, Entscheidung 0035): Der Aufrufer nimmt
   * [DATEI:]-Tags aus der Antwort und stellt die Dateien zu (takeBuildFiles).
   * Nur dann gibt der Motor Claude Code die Rechte für den Bauordner mit. Ohne
   * Angabe (Konsultation, /board, Befehl, Denkauftrag, Routine, jeder künftige
   * Aufrufer) bleibt der Aufruf unverändert: die Freigabe muss ausdrücklich
   * kommen, nicht das Verbot. Andere Motoren ignorieren das Feld.
   */
  buildFolder?: boolean;
  /** Schlüssel für /stop (abortEngineCalls); meist der Session-Schlüssel des Gesprächs */
  abortKey?: string;
  allowedTools?: string[];
  maxTurns?: number;
  /** Nur streaming: ein Werkzeug startet (Anzeigename), gedrosselt */
  onToolStart?: (toolName: string) => void;
  /** Nur streaming: erster Textblock; fullText ist der ungekürzte Block */
  onFirstText?: (snippet: string, fullText: string) => void;
}

/** Token-Verbrauch eines Laufs, soweit der Motor ihn meldet */
export interface EngineUsage {
  /** Gesamteingabe einschließlich Cache; frisch = inputTokens - cachedInputTokens. */
  inputTokens?: number;
  outputTokens?: number;
  cachedInputTokens?: number;
  /** Codex und OpenCode: Anteil der Ausgabe fürs Nachdenken (reasoning_output_tokens bzw. tokens.reasoning) */
  reasoningOutputTokens?: number;
}

/** Letzte Limit-Meldung mit den je Kennung zuletzt gemessenen Fenstern des Laufs. */
export interface EngineRateLimit {
  status?: string;
  rateLimitType?: string;
  /** Reset der Meldung, unabhängig von einem gemessenen Prozentfenster */
  resetsAt?: string;
  errorCode?: string;
  overageStatus?: string;
  isUsingOverage?: boolean;
  windows: UsageWindow[];
}

/**
 * Art eines Motor-Fehlers, soweit erkennbar (Codex, Issue #123): Grundlage
 * für Hinweise wie „Nutzungsgrenze erreicht" oder „nicht angemeldet".
 */
export type EngineErrorKind =
  | "usage_limit"
  | "rate_limit"
  | "quota"
  | "capacity"
  | "auth"
  | "context"
  | "prefix_mismatch"
  | "not_installed"
  | "other";

/** Fester Zugangs-/Limitgrund, niemals eine rohe Anbieterfehlermeldung. */
export type EngineErrorDetail = "account_blocked" | "login_expired" | "not_signed_in" | "key_invalid"
  | "permission_denied" | "service_error" | "quota_exhausted" | "access_unreadable"
  | "budget_exhausted" | "budget_unavailable";

/** Beim Start festgelegte Zuordnung; eine spätere Einstellung ändert keine Buchung dieses Laufs. */
export type EngineAccounting =
  | { readonly auth: "apiKey"; readonly billing: "usage" }
  | { readonly auth: "account"; readonly billing: "subscription" };

export interface EngineResult {
  engine: EngineId;
  /** agy: tatsächlich gestarteter Modellprozess; false zählt weder als Verbrauch noch als Messanlass. */
  modelStarted?: boolean;
  /** Optional, sobald der Motor die Zuordnung vor dem Start aufgelöst hat; nie aus der aktuellen Umgebung ableiten. */
  accounting?: EngineAccounting;
  /** agy: Hash der beim Start gebundenen Anmeldung, unabhängig von Session und cwd. */
  accessBinding?: string;
  text: string;
  sessionId?: string;
  /** agy: Bindung aus dem Startkontext dieses Laufs, niemals nachträglich auflösen. */
  sessionBinding?: string;
  /** Fortsetzung abgelehnt oder Kennung verloren; keine erfolgreiche Sessionfortschreibung. */
  sessionLost?: boolean;
  /**
   * Nur Motor api: dieser Lauf hat die offene Rückfrage beantwortet, die
   * unter dieser sessionId gestellt wurde. Der Chat-Kern schließt damit die
   * Rückfrage im Register, wenn die Antwort getippt kam.
   */
  answeredQuestion?: string;
  isError: boolean;
  /** Nur bei isError und nur, wenn der Motor sie meldet (auch Claude: Start- und Limit-Fehler) */
  errorKind?: EngineErrorKind;
  errorDetail?: EngineErrorDetail;
  costUsd?: number;
  usage?: EngineUsage;
  /** Einzelne Modellanfragen; usage.inputTokens ist dagegen die Summe des Turns. Bisher nur Claude. */
  firstRequestContextTokens?: number;
  lastRequestContextTokens?: number;
  rateLimit?: EngineRateLimit;
  /** /stop, Shutdown oder agy-Kostenabbruch (M15-08): kein Retry, Fallback oder Speichern der Session. */
  aborted?: boolean;
  /** Kostengrenze nach dem Start; immer zusammen mit aborted, mit sichtbarem Zwischenstand. */
  budgetStopped?: boolean;
  /** Zeitlimit gegriffen: kein Retry, kein Fallback, Session bleibt fortsetzbar */
  timedOut?: boolean;
  /** Streaming bei timedOut; agy auch ohne Streaming: Leerlauf oder Obergrenze (einschließlich Print-Timeout). */
  timeoutKind?: "idle" | "total";
  /** Werkzeuge des Laufs; undefined heißt unbekannt, nicht leer */
  tools?: TurnTools;
  /** Streaming bei timedOut: letzte Werkzeugschritte, Eingabe ungekürzt. agy auch ohne Streaming und bei Abbruch, aus den erfassten Werkzeugen. */
  steps?: RunStep[];
  /** Streaming bei timedOut; agy auch ohne Streaming und bei Abbruch: bisheriger Text, ungekürzt. */
  lastText?: string;
  /** Streaming bei timedOut; agy auch ohne Streaming und bei Abbruch: Laufzeit bis zum Stop. */
  stoppedAfterMs?: number;
  /** Streaming bei timedOut; agy auch ohne Streaming und bei Abbruch: Zeit seit dem letzten Lebenszeichen beim Stop. */
  idleForMs?: number;
  /** Nur Claude streaming bei timedOut: wo der Lauf hing (API, Modell, Werkzeug) */
  stallPhase?: StallPhase;
}

export interface Engine {
  id: EngineId;
  run(request: EngineRequest): Promise<EngineResult>;
  /** Anzeigename, etwa „Claude Code" */
  describe(): string;
}
