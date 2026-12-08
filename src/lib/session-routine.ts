import { runExecution } from "./execution-context";
/**
 * /routine — Session in eine wiederholbare Routine einfrieren ("Teach a Task").
 *
 * Resumes the current topic's session once, über den Motor der Session
 * (Issue #122, mit dem Modell der Session), and asks it to
 * crystallize the workflow just performed into a durable artifact:
 * either a Claude Code skill (.claude/skills/<name>/SKILL.md) for flows
 * that still need judgment, or a deterministic script (src/<name>.ts,
 * direct REST calls, no Claude subprocess) following the existing watcher
 * pattern — optionally with a launchd schedule when the user named one.
 * Scheduled plists call the wrapper src/routine-run.ts (Issue #286), and
 * every script follows the rule "keine alten Daten" (Entscheidung 0025).
 *
 * The subprocess runs with the project's tool permissions and writes the
 * files itself; its report goes back to the user. Unlike distillation this
 * turn continues the session: the caller records the returned session ID.
 */

import { storeOr } from "./store";
import type { LogLevel } from "./store/types";
import { getEngine } from "./engines";
import { validAgySessionId } from "./engines/agy-auth";
import { AGY_ERROR_TEXT } from "./engines/agy-errors";
import { bookRunOutcome } from "./spend/credit";
import { sessionRunBlock, type SessionRunBlockDeps } from "./session-run-block";
import { recordSessionTurn, getSessionsForKey, sessionEpoch, normalizeSession, sessionBindingMatches, type BotSession, type LegacyBotSession } from "./session-manager";

/** Logzeile im Store (Issue #314); ohne Datenbank still */
const sbLog = (level: LogLevel, service: string, message: string, metadata?: Record<string, unknown>) =>
  storeOr(undefined, store => store.logs.write(level, service, message, metadata));

const ROUTINE_TIMEOUT_MS = 900_000; // 15 min — Claude writes real files here

export function buildRoutinePrompt(hint: string): string {
  return `Der User moechte den in dieser Session erarbeiteten Ablauf als wiederholbare Routine einfrieren (Kommando /routine).
${hint ? `\nHinweis des Users, welcher Ablauf gemeint ist und ggf. Zeitplan: "${hint}"\n` : ""}
Identifiziere den Workflow, der in dieser Session vorgemacht oder erarbeitet wurde, und friere ihn ein:

1. Waehle die passende Form:
   - Claude Code Skill (.claude/skills/<kebab-name>/SKILL.md) fuer Ablaeufe, die weiterhin Urteilsvermoegen brauchen (Recherche, Texte, Analysen). Frontmatter mit name und description; die description so formulieren, dass der Skill bei passenden Anfragen automatisch triggert. Danach die Schritte als praezise Anleitung mit allen in der Session gelernten Details: konkrete URLs, Datenquellen, Formate, Schwellwerte und vor allem die Korrekturen, die der User unterwegs gegeben hat.
   - Deterministisches Script (src/<kebab-name>.ts, Bun/TypeScript) fuer mechanische Ablaeufe (Checks, Abrufe, Reports): Datenabrufe per direkten REST-Calls statt Claude-Subprozess. Telegram-Meldungen nie per direktem REST-Call an die Bot-API, sondern ueber \`bun run notify --source watcher --text "<Meldung>"\` (Datei: \`--file <pfad> [--caption <text>]\`, Topic: \`--topic <id>\`), im Script z.B. per Bun.spawn im Projektordner; so landet die Meldung auch in der WebUI. Exit-Code 0 heisst gesendet. Dateinamen nach dem Muster src/preis-watch.ts (nur ein Namensbeispiel, keine vorhandene Datei).

   Regel "keine alten Daten" fuer jedes Script: Fehlen die Quelldaten oder sind sie älter als erwartet, schreibe eine Zeile, was fehlt, und beende das Skript mit Exit-Code 1. Nie mit alten oder zwischengespeicherten Daten weitermachen. Exit-Code 0 nur, wenn der Lauf mit frischen Daten wirklich fertig ist.

2. Zeitplan nur, wenn der User einen genannt hat (im Hinweis oben oder in der Session): dann eine launchd-Plist mit Label ai.tybo.<name> nach dem Plist-Muster in docs/routinen.md (Abschnitt "Neue Routine anlegen") erzeugen und laden; PATH-Regel aus CLAUDE.md beachten. Die Plist ruft immer den Wrapper src/routine-run.ts, der jeden Lauf festhaelt (Verlauf in /routinen): ProgramArguments sind <bun> --no-env-file src/routine-run.ts --id ai.tybo.<name> -- <bun> run src/<name>.ts, mit WorkingDirectory Projektordner; die --id ist genau das Label der Plist, das -- trennt den Wrapper vom eigentlichen Befehl. Ohne genannten Zeitplan kein launchd — stattdessen im Bericht erklaeren, wie man das Script manuell startet ("bun run src/<name>.ts") und dass ein Zeitplan per Nachricht nachruestbar ist.

3. Schreibe die Dateien jetzt wirklich (Write/Edit/Bash sind erlaubt). Erfinde nichts, was in der Session nicht vorkam. Fehlt ein Detail (URL, Schwellwert, Empfaenger), triff die konservative Wahl und markiere sie im Bericht ausdruecklich als Annahme.

Antworte zum Schluss mit einem kurzen Bericht fuer Telegram: was erstellt wurde (Dateipfade), wie man es ausloest, welche Annahmen du getroffen hast. Keine Codebloecke im Bericht. Falls diese Session keinen einfrierbaren Ablauf enthaelt, erstelle nichts und sage klar, was dir als Ablauf fehlt.`;
}

interface RoutineResult {
  text: string;
  sessionId?: string;
  sessionBinding?: string;
  isError: boolean;
  /** Sicherer Fehlergrund für den Befehl, niemals ein unvollständiger Erfolgsbericht. */
  errorText?: string;
}

function routineError(text = "Die Routine-Destillation ist fehlgeschlagen."): RoutineResult {
  return { text, errorText: text, isError: true };
}

/** Setzt die Session für den Routinenbau fort und erhält ihre Bindung. */
async function createRoutineUnlocked(
  session: BotSession,
  hint: string,
  d: RoutineDeps
): Promise<RoutineResult> {
  try {
    if (!sessionBindingMatches(session) || (session.engine === "agy" && !validAgySessionId(session.engineSessionId))) {
      return routineError("Die Sitzung ist für diesen Zugang nicht mehr fortsetzbar. Bitte den Ablauf im Gespräch erneut beschreiben.");
    }
    const blocked = sessionRunBlock(session.engine, session.model, d);
    if (blocked) return routineError(blocked.text);
    // Eine fremde Session-ID geht nie an Claude: ohne verfügbaren Motor wirft getEngine
    const engine = d.getEngine(session.engine);
    const run = await engine.run({
      prompt: buildRoutinePrompt(hint),
      streaming: false,
      ...(session.engineSessionId ? { resumeSessionId: session.engineSessionId } : {}),
      ...(session.engine === "agy" ? { resumeSessionBinding: session.sessionBinding } : {}),
      model: session.model,
      timeoutMs: ROUTINE_TIMEOUT_MS,
      cwd: process.cwd(),
    });
    void bookRunOutcome("routine", run.engine, session.model, run);
    const result = { text: run.text, sessionId: run.sessionId, ...(run.sessionBinding ? { sessionBinding: run.sessionBinding } : {}),
      isError: run.isError || !!run.aborted || !!run.budgetStopped || !!run.timedOut || !!run.sessionLost };

    if (result.isError || !result.text) {
      // agy liefert feste, bereinigte Fehlertexte. Teilantworten anderer Fehler
      // dürfen weder als Entwurf noch als vermeintlicher Erfolgsbericht erscheinen.
      const reason = run.engine === "agy"
        ? run.errorDetail ? AGY_ERROR_TEXT[run.errorDetail]
          : run.errorKind === "auth" ? run.text : undefined
        : undefined;
      return routineError(reason || undefined);
    }

    if (!result.isError && result.text) {
      await d.log("info", "bot", "Session frozen into routine", {
        sessionKey: session.key,
        hint: hint || undefined,
      });
    }
    return result;
  } catch (err) {
    console.error(`[Routine] ${session.key} failed:`, err);
    return routineError();
  }
}

/** Austauschbar für Tests (Issue #189), sonst die echten Funktionen */
export interface RoutineDeps extends SessionRunBlockDeps {
  getEngine: typeof getEngine;
  log: typeof sbLog;
}

export async function createRoutineFromSession(
  stored: BotSession | LegacyBotSession,
  hint: string,
  deps: Partial<RoutineDeps> = {},
  // Epoche von der Session-Auswahl (/routine); fehlt sie, gilt die jetzige:
  // ein /new ab hier verwirft die Session der Routine
  epoch = sessionEpoch(stored.key.slice(0, -(stored.agentName.length + 1)))
) {
  // Snapshot aus pending-reviews.json kann noch das alte Format haben
  const session = normalizeSession(stored);
  const d: RoutineDeps = { getEngine, log: sbLog, ...deps };
  return runExecution(session.key.slice(0, -(session.agentName.length + 1)), session.agentName,
    async () => {
      const key = session.key.slice(0, -(session.agentName.length + 1));
      const current = (await getSessionsForKey(key)).find(s => s.agentName === session.agentName);
      const result = await createRoutineUnlocked(session, hint, d);
      const sameSession = !current || (current.engine === session.engine && current.engineSessionId === session.engineSessionId
        && (session.engine !== "agy" || current.sessionBinding === session.sessionBinding));
      if (result.sessionId && !result.isError && sameSession) await recordSessionTurn(key, session.agentName, session.model, session.engine, result.sessionId,
        session.memoryWatermark, epoch, undefined, undefined, undefined, result.sessionBinding);
      return result;
    });
}
