/**
 * Kopflose agy-Läufe außerhalb des Chats (M16-03, zunächst nur so weit, wie
 * Prüfer und Eskalation der Pipeline ihn brauchen). Reine Funktionen ohne
 * Prozessstart: Argumente, Umgebung, Eingabezeile, Auswertung des
 * Ereignisstroms und Übersetzung der Claude-Werkzeugmuster in agy-Sperrregeln.
 *
 * Belege (tmp/agy-ersatz/belege, 4. und 5.12.2026, agy 1.5.24):
 * - Ohne -p startet agy mit --input-format stream-json kopflos; der Auftrag
 *   kommt als eine NDJSON-Zeile über stdin, nie als Argument.
 * - --json-schema liefert structured_output im abschließenden result-Ereignis.
 * - --settings '{"permissions":{"deny":[…]}}' gilt nur für diesen Lauf und
 *   sperrt auch mit --dangerously-skip-permissions; ein gesperrter Schritt endet
 *   als step_update mit state ERROR und „Matches user-configured deny rule“,
 *   der Lauf selbst endet trotzdem mit SUCCESS und Exit 0.
 * - --mode plan wirkt laut agy nicht, solange --disable-slash-commands gesetzt
 *   ist (init meldet permission_mode "request-review" mit und ohne); deshalb
 *   fehlt die Option, nur lesend bleibt die Stufe "lesen" allein durch die
 *   Sperrregeln (Probe 5.12.2026, agy 1.5.25: Schreibversuch abgelehnt).
 *
 * Nachtrag 1.5.25 (Prüfer issue-290 in tage, 5.12.2026): Seit 1.5.24 schützt agy
 * auch in request-review Pfade wie .git und .env, und Lesen außerhalb der
 * Workspace-Wurzeln fragt nach. Kopflos wird eine solche Rückfrage abgelehnt und
 * der Lauf endet sofort mit Exit 0, SUCCESS, leerer Antwort, denied_actions im
 * result und dem Hinweis „headless mode cannot prompt for“ auf stderr. Eine
 * Sperrregel dagegen beendet den Lauf nicht. Abhilfe: permissions.allow mit
 * read_file(<wurzel>) für jede Lesewurzel (agyReadAllow); Sperrregeln schlagen
 * Erlaubnisse weiterhin. Mit --dangerously-skip-permissions (Stufe "voll") fragt
 * agy nie, die Erlaubnisse ändern dort nichts.
 */
import { realpathSync } from "node:fs";
import { parseAgyError } from "./agy-errors";
import { AGY_NO_AUTO_UPDATE } from "./agy-version";
import { isAgyProtectedEnv } from "./agy-auth";

/**
 * lesen: Prüfer. Keine Befehle, kein Schreiben, kein MCP, keine Browser-Aktionen.
 * voll: Eskalation. Alles außer den Sperrregeln, ohne Rückfragen (wie Codex
 * danger-full-access, aber mit echter Sperrliste).
 */
export type AgyRights = "lesen" | "voll";

/** Sperrregeln der Stufe "lesen" (Entwurf M16-09) */
export const AGY_READ_DENY: readonly string[] = Object.freeze([
  "command(*)", "write_file(*)", "mcp(*)", "execute_url(*)", "download_url(*)",
]);

/** Immer gesperrt, auch bei "voll": Dienste, Prozesse, Rechte und Zugangsdaten anderer Programme */
export function agyFixedDeny(home: string): string[] {
  const h = home.replace(/\/+$/, "");
  return [
    "command(launchctl)", "command(kill)", "command(killall)", "command(sudo)",
    ...(h ? [".ssh", ".gemini", ".codex", ".claude.json", ".config/gh"].map((p) => `read_file(${h}/${p})`) : []),
  ];
}

const WORD = /^[^\s*()]+$/;
const REGEX_SPECIAL = /[.+?^${}()|[\]\\]/g;

/**
 * Claude-Muster wie "Bash(git push origin *)" als agy-Sperrregeln.
 * - Sternchen nur am Ende nach einem Leerzeichen: Präfixregel command(git push origin);
 *   agy vergleicht Wort für Wort, weitere Wörter dürfen folgen.
 * - Sternchen am Ende an ein Wort geklebt (master*): dieselbe Präfixregel und dazu eine
 *   regex-Regel für das angefangene Wort (master:webui, master-neu).
 * - Führende Zuweisungen (DEVELOPER_DIR=* xcodebuild archive*) fallen weg: agy prüft bei
 *   `VAR=wert befehl` und `env VAR=wert befehl` nur den inneren Befehl (Probe 5.12.2026,
 *   eine regex-Regel mit der Zuweisung griff nicht). Gesperrt wird also xcodebuild archive
 *   mit und ohne Zuweisung; strenger als das Muster, nie lockerer.
 * - Sternchen mitten im Befehl: nur regex-Regel, jedes Wort ein verankerter Ausdruck.
 * - Alles andere (Read, Edit, leere Muster, Klammern im Befehl): nicht übersetzbar,
 *   der Aufrufer meldet es.
 */
export function claudeToolPatternToAgy(pattern: string): { rules: string[] } | { untranslatable: string } {
  const m = /^Bash\((.*)\)$/s.exec(pattern.trim());
  if (!m) return { untranslatable: pattern };
  const inner = m[1].trim();
  const glued = /\S\*$/.test(inner);
  const body = inner.replace(/\s*\*$/, "").trim();
  if (!body || /[\r\n\0]/.test(body)) return { untranslatable: pattern };
  const all = body.split(/\s+/);
  const first = all.findIndex((w) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(w));
  const words = first < 0 ? [] : all.slice(first);
  if (!words.length || words.some((w) => /[()]/.test(w))) return { untranslatable: pattern };
  const regex = (ws: string[]) => `command(regex:${ws.map((w) => w.split("*").map((part) => part.replace(REGEX_SPECIAL, "\\$&")).join("\\S*")).join(" ")})`;
  if (!words.every((w) => WORD.test(w))) return { rules: [regex(glued ? [...words.slice(0, -1), `${words.at(-1)}*`] : words)] };
  const prefix = `command(${words.join(" ")})`;
  return { rules: glued ? [prefix, regex([...words.slice(0, -1), `${words.at(-1)}*`])] : [prefix] };
}

/** Alle Muster übersetzen; nicht übersetzbare kommen als eigene Liste zurück, nie still weggelassen */
export function agyDenyRules(patterns: readonly string[]): { rules: string[]; untranslatable: string[] } {
  const rules: string[] = [];
  const untranslatable: string[] = [];
  for (const p of patterns) {
    const t = claudeToolPatternToAgy(p);
    if ("rules" in t) {
      for (const r of t.rules) if (!rules.includes(r)) rules.push(r);
    } else untranslatable.push(t.untranslatable);
  }
  return { rules, untranslatable };
}

export interface AgyHeadlessOptions {
  /** Vollständige Modellkennung aus `agy models`, Effort im Namen (gemini-4-neon-xhigh) */
  model: string;
  rights: AgyRights;
  /** Zusätzliche Sperrregeln (bei "lesen" zu AGY_READ_DENY) */
  deny?: readonly string[];
  /** Datei mit JSON-Schema für structured_output */
  jsonSchemaFile?: string;
  /**
   * Rückhalt, falls der Aufrufer sein Zeitlimit nicht durchsetzt. Etwas länger als dessen
   * eigenes Limit wählen, damit dessen Weg (Sicherung, Rettung) zuerst greift.
   */
  printTimeoutMs: number;
  addDirs?: readonly string[];
  /**
   * Ordner, in denen agy ohne Rückfrage lesen darf (permissions.allow), absolute Pfade.
   * Der Arbeitsordner gehört dazu: Sonst endet ein Lesen von .git oder .env kopflos ohne Antwort.
   */
  readRoots?: readonly string[];
}

/**
 * Lesewurzeln als agy-Erlaubnisregeln read_file(<pfad>), jeweils wie angegeben und
 * aufgelöst: agy prüft den echten Pfad (/var/folders… liegt unter /private/var).
 * Nur absolute Pfade, nie die Wurzel "/" und keine Klammern, die die Regel sprengen.
 */
export function agyReadAllow(roots: readonly string[], realpath: (p: string) => string = realpathSync): string[] {
  const rules: string[] = [];
  const add = (p: string) => {
    const rule = `read_file(${p})`;
    if (!rules.includes(rule)) rules.push(rule);
  };
  for (const root of roots) {
    const r = root.replace(/(.)\/+$/, "$1");
    if (!r.startsWith("/") || r === "/" || /[()\r\n\0]/.test(r)) throw new Error(`agy: Lesewurzel "${root}" ungültig`);
    add(r);
    let real: string | undefined;
    try {
      real = realpath(r);
    } catch {
      // Fehlt der Ordner, bleibt die Regel wie angegeben
    }
    if (real && real !== "/") add(real);
  }
  return rules;
}

/** Argumente ohne Programmnamen und ohne Auftrag (der kommt über stdin, agyHeadlessInput) */
export function agyHeadlessArgs(o: AgyHeadlessOptions): string[] {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(o.model)) throw new Error(`agy: Modellkennung "${o.model}" ungültig`);
  const deny = [...new Set([...(o.rights === "lesen" ? AGY_READ_DENY : []), ...(o.deny ?? [])])];
  // "lesen" ohne --mode: plan wirkt neben --disable-slash-commands nicht (siehe oben)
  const rights = o.rights === "lesen" ? [] : ["--dangerously-skip-permissions", "--mode", "accept-edits"];
  const allow = agyReadAllow(o.readRoots ?? []);
  return [
    "--model", o.model,
    "--input-format", "stream-json", "--output-format", "stream-json",
    ...rights,
    "--settings", JSON.stringify({ permissions: allow.length ? { allow, deny } : { deny } }),
    "--disable-slash-commands",
    "--print-timeout", `${Math.max(1, Math.ceil(o.printTimeoutMs / 1000))}s`,
    ...(o.jsonSchemaFile ? ["--json-schema", o.jsonSchemaFile] : []),
    ...(o.addDirs ?? []).flatMap((d) => ["--add-dir", d]),
  ];
}

/**
 * Obergrenze einer Eingabezeile. agy 1.5.24 kürzt längere Aufträge still in der Mitte
 * (Probe 5.12.2026: von 432 KB kamen rund 254 KB an, Hinweis „<truncated … bytes>“ an das
 * Modell, Exit 0). Mit Abstand darunter, damit der Auftrag nie unbemerkt fehlt.
 */
export const AGY_INPUT_MAX_BYTES = 200_000;

/** Die eine Eingabezeile für --input-format stream-json (wie der Chat-Adapter); zu lang wirft */
export function agyHeadlessInput(prompt: string): string {
  const line = JSON.stringify({ event: "user", message: { content: prompt } }) + "\n";
  const bytes = Buffer.byteLength(line);
  if (bytes > AGY_INPUT_MAX_BYTES) {
    throw new Error(`agy: Auftrag mit ${bytes} Bytes zu lang (Grenze ${AGY_INPUT_MAX_BYTES}); agy würde ihn still kürzen.`);
  }
  return line;
}

/**
 * Umgebung im Kontomodus: Selbst-Update aus, kein Schlüssel und kein zweiter
 * Anmeldeweg (GEMINI_API_KEY, GOOGLE_*, AGY_AUTH …, Vorsichtsregel aus agy-auth.ts).
 * Einen Schlüsselweg für Pipeline-Läufe gibt es bewusst nicht.
 */
export function agyHeadlessEnv(base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(base)) if (v !== undefined && !isAgyProtectedEnv(k)) env[k] = v;
  return { ...env, ...AGY_NO_AUTO_UPDATE };
}

export interface AgyDeniedStep {
  tool: string;
  /** Befehl oder Pfad, gekürzt */
  target: string;
  /** Kopflos abgelehnte Rückfrage statt Sperrregel; beendet den Lauf (agy ≥ 1.5.24) */
  prompt?: true;
}

export interface AgyHeadlessResult {
  status: "ok" | "error";
  text: string;
  structured: unknown;
  conversationId?: string;
  usage?: { input_tokens?: number; output_tokens?: number; thinking_tokens?: number; cache_read_tokens?: number; total_tokens?: number };
  deniedSteps: AgyDeniedStep[];
  error?: { kind: string; text: string };
}

const obj = (v: unknown): Record<string, any> | undefined => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, any>) : undefined);
const DENIED = /deny rule|Permission denied for/i;
/** Rückfrage, die agy kopflos ablehnt („user denied permission“), Beleg 5.12.2026 */
const PROMPT_DENIED = /user denied permission/i;
const HEADLESS_PROMPT = /headless mode cannot prompt for/i;

/**
 * Ereignisstrom (stream-json) eines Laufs auswerten. Ohne result-Ereignis, mit
 * status ungleich SUCCESS oder Exit ungleich 0 ist das Ergebnis ein Fehler;
 * die Fehlerklasse kommt aus parseAgyError (Kontingent, Anmeldung, Dienst …).
 */
export function parseAgyHeadless(stdout: string, stderr: string, code: number): AgyHeadlessResult {
  const deniedSteps: AgyDeniedStep[] = [];
  let result: Record<string, any> | undefined;
  let conversationId: string | undefined;
  for (const line of stdout.split("\n")) {
    if (!line.trim().startsWith("{")) continue;
    let ev: Record<string, any> | undefined;
    try {
      ev = obj(JSON.parse(line));
    } catch {
      continue;
    }
    if (!ev) continue;
    if (ev.event === "init" && typeof ev.conversation_id === "string") conversationId = ev.conversation_id;
    const step = obj(ev.step_update);
    if (ev.event === "step_update" && step?.state === "ERROR") {
      const info = obj(step.tool_info);
      const message = String(obj(info?.error)?.message ?? "");
      const prompt = PROMPT_DENIED.test(message);
      if (prompt || DENIED.test(message)) {
        const p = obj(info?.parameters) ?? {};
        const target = String(p.CommandLine ?? p.Path ?? p.Url ?? p.url ?? "");
        deniedSteps.push({ tool: String(step.tool_name ?? info?.name ?? "?"), target: target.slice(0, 200), ...(prompt ? { prompt: true as const } : {}) });
      }
    }
    if (ev.event === "result") result = obj(ev.result);
  }
  const text = typeof result?.response === "string" ? result.response : "";
  const base = {
    text,
    structured: result?.structured_output,
    conversationId: (typeof result?.conversation_id === "string" && result.conversation_id) || conversationId,
    usage: obj(result?.usage),
    deniedSteps,
  };
  const deniedActions = Array.isArray(result?.denied_actions)
    ? result.denied_actions.map((a: unknown) => String(obj(a)?.action ?? "")).filter(Boolean) : [];
  const empty = !text && (base.structured === undefined || base.structured === null);
  if (result?.status === "SUCCESS" && code === 0 && empty && (HEADLESS_PROMPT.test(stderr) || deniedActions.length)) {
    // agy meldet Erfolg, hat den Lauf aber nach einer kopflos abgelehnten Rückfrage ohne Antwort beendet
    const tools = [...new Set([...deniedActions, ...deniedSteps.filter((d) => d.prompt).map((d) => d.tool)])];
    const targets = deniedSteps.filter((d) => d.prompt && d.target).map((d) => d.target);
    const what = `agy: Lauf ohne Antwort beendet, weil ${tools.join(", ") || "ein Werkzeug"} eine Rückfrage brauchte, die kopflos abgelehnt wurde` +
      `${targets.length ? ` (${[...new Set(targets)].join(", ").slice(0, 300)})` : ""}. Fehlt eine Lesewurzel (readRoots)?`;
    return { status: "error", ...base, error: { kind: "permission_prompt", text: what } };
  }
  if (result?.status === "SUCCESS" && code === 0) return { status: "ok", ...base };
  const parsed = parseAgyError(stderr);
  const reason = typeof result?.error === "string" ? result.error : "";
  const kind = parsed?.errorKind ?? (result ? "other" : "no_result");
  const what = parsed?.text ?? (reason ? `agy: ${reason.slice(0, 300)}` : `agy ohne Ergebnis (Exit ${code})`);
  return { status: "error", ...base, error: { kind, text: what } };
}
