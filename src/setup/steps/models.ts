/**
 * Schritt „modelle“: Motor, Standardmodell, Standard-Effort, Fallback und Sessions.
 *
 * Motor (Issue #566): engine.default in config/settings.json, wie die
 * Einstellungsseite; die Datei hat Vorrang vor TYBO_ENGINE in .env. Ist
 * ein anderer Motor als Claude Code gewählt, prüft der Test ihn
 * (installiert und angemeldet, src/setup/engine.ts). Wer kein Claude-Konto
 * hat, wählt hier etwa Codex; der Schritt „voraussetzungen“ verlangt die
 * Claude CLI danach nicht mehr.
 *
 * Geschrieben wird config/settings.json (Schema aus src/lib/settings.ts),
 * weil die Laufzeit dort zuerst nachsieht: für Agenten-Modelle gibt es keine
 * Stufe in .env, und gespeicherte Fallback-Werte übersteuern .env. Vorhandene
 * Einstellungen (Agenten, Aux-Modelle) bleiben unberührt.
 * OpenRouter-Schlüssel und Session-Modus landen in .env. Modell-Strings im
 * Code ändert der Schritt nicht; leere Modellfelder behalten den Standard.
 * Scheitert danach die .env, nennt die Meldung die schon gespeicherte
 * settings.json.
 */

import { readFile } from "node:fs/promises";
import { atomicWriteFile } from "../../lib/atomic-file";
import { resolveSessionMode } from "../../lib/session-mode";
import { EFFORT_LEVELS, settingsSchema, type EffortLevel, type Settings } from "../../lib/settings";
import { readSetupEnv, type SetupContext } from "../context";
import {
  enteredValues,
  fieldStates,
  mergeValues,
  type SetupField,
  type SetupStep,
  type SetupValues,
  type StatusItem,
} from "../model";
import { envValues, invalid, writeEnv, writeProblem } from "./common";
import { engineItem, isSetupEngine, SETUP_ENGINE_LABELS, setupAgyEnv } from "../engine";
import { SELECTABLE_ENGINES, type SelectableEngine } from "../../lib/settings";
import { AGY_SETUP_FIELDS, agyDescribeFields, agySetupItems, agySetupProblem, agySetupValues, saveAgyConsent } from "../agy";
import { AGY_CONSENT_STORE_ERROR } from "../../lib/engines/agy-access";

const MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._:/@\[\]-]{0,127}$/;
const modelRule = (label: string) => (v: string) => (MODEL_NAME.test(v) ? null : `${label}: ungültiger Modellname`);

export const MODEL_FIELDS: SetupField[] = [
  {
    name: "TYBO_ENGINE",
    label: "Motor (optional)",
    kind: "choice",
    help: "Wer die Antworten schreibt. Ohne Claude-Konto etwa Codex (vorher installieren und „codex login“). Leer lassen: Claude Code.",
    choices: SELECTABLE_ENGINES.map(e => ({ value: e, label: SETUP_ENGINE_LABELS[e] })),
  },
  {
    name: "DEFAULT_MODEL",
    label: "Standardmodell (optional)",
    kind: "text",
    help: "Claude-Modell für alle Agenten ohne eigene Einstellung. Leer lassen: Standard aus dem Code.",
    link: "https://docs.anthropic.com/en/docs/about-claude/models",
    validate: modelRule("Standardmodell"),
  },
  {
    name: "DEFAULT_EFFORT",
    label: "Standard-Effort (optional)",
    kind: "choice",
    help: "Wie gründlich Claude nachdenkt. Höher ist langsamer und teurer.",
    choices: EFFORT_LEVELS.map(e => ({ value: e, label: e })),
  },
  {
    name: "OPENROUTER_API_KEY",
    label: "OpenRouter-Schlüssel (optional)",
    kind: "secret",
    help: "Cloud-Ersatzmodelle bei Ausfall des Motors. Erste Stufe ist standardmäßig Kimi K3 (moonshotai/kimi-k3), bevorzugt über Fireworks. OpenRouter darf vom Unteranbieter abweichen. Abschaltbar hier oder unter Einstellungen, Modelle, Fallback.",
    link: "https://openrouter.ai/keys",
  },
  {
    name: "FALLBACK_K3",
    label: "Kimi K3 als erste Ersatzstufe nutzen?",
    kind: "yesno",
    default: "true",
    visible: values => !!values.OPENROUTER_API_KEY,
    help: "Standard an. Nur mit OpenRouter-Schlüssel und ohne „Nur offline“ gehen Nachricht, Gedächtnis und Verlauf an diese Stufe. Nein schaltet nur die erste Ersatzstufe ab. Die Wahl wird in config/settings.json gespeichert und geht FALLBACK_K3 in .env vor.",
  },
  {
    name: "OPENROUTER_MODEL",
    label: "OpenRouter-Modell (optional)",
    kind: "text",
    help: "Dritte Ersatzstufe nach Kimi K3 und Claude-CLI, etwa anbieter/modell.",
    link: "https://openrouter.ai/models",
    validate: modelRule("OpenRouter-Modell"),
  },
  {
    name: "OLLAMA_MODEL",
    label: "Ollama-Modell (optional)",
    kind: "text",
    help: "Lokales Modell als letzter Rückfall, vorher mit „ollama pull <modell>“ laden.",
    link: "https://ollama.com/library",
    validate: modelRule("Ollama-Modell"),
  },
  {
    name: "FALLBACK_OFFLINE_ONLY",
    label: "Nur lokal zurückfallen",
    kind: "yesno",
    help: "Ja: Kimi K3, Claude-CLI und OpenRouter-Modell überspringen, nur Ollama.",
  },
  ...AGY_SETUP_FIELDS,
  {
    name: "SESSION_MODE",
    label: "Fortlaufende Gespräche je Topic?",
    kind: "yesno",
    default: "true",
    help: "Ja: Der gewählte Motor (Claude Code, Codex, OpenCode oder API) führt das Gespräch fort. Folgenachrichten schicken nur einen schlanken Prompt, /new beginnt neu. Nein: Session-Modus aus. Gilt nach einem Neustart des Bots.",
  },
];

type ReadSettings = { ok: true; settings: Settings } | { ok: false };

async function readSettings(path: string): Promise<ReadSettings> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code === "ENOENT") return { ok: true, settings: {} };
    return { ok: false };
  }
  try {
    const parsed = settingsSchema.safeParse(JSON.parse(raw));
    return parsed.success ? { ok: true, settings: parsed.data } : { ok: false };
  } catch {
    return { ok: false };
  }
}

async function existingValues(ctx: SetupContext): Promise<{ values: SetupValues; settings: ReadSettings }> {
  const env = await envValues(ctx, ["OPENROUTER_API_KEY", "OPENROUTER_MODEL", "OLLAMA_MODEL", "FALLBACK_OFFLINE_ONLY", "TYBO_ENGINE"]);
  // Auch ein unbekannter Wert bleibt eine vorhandene Wahl (aus), kein Vorschlag Ja.
  const rawEnv = await readSetupEnv(ctx);
  const sessionMode = rawEnv.SESSION_MODE;
  const settings = await readSettings(ctx.settingsPath);
  const s = settings.ok ? settings.settings : {};
  const values: SetupValues = {};
  Object.assign(values, agySetupValues(rawEnv));
  const put = (name: string, v: string | boolean | undefined) => {
    if (v !== undefined && v !== "") values[name] = String(v);
  };
  // Wie engine-choice.ts: Einstellungsdatei vor .env, ein unbekannter Wert zählt nicht
  const envEngine = env.TYBO_ENGINE?.toLowerCase();
  put("TYBO_ENGINE", s.engine?.default ?? (isSetupEngine(envEngine) ? envEngine : undefined));
  put("DEFAULT_MODEL", s.defaults?.model);
  put("DEFAULT_EFFORT", s.defaults?.effort);
  put("OPENROUTER_API_KEY", env.OPENROUTER_API_KEY);
  // Wie fallback/chain.ts: Einstellungsdatei vor .env
  put("FALLBACK_K3", s.fallback?.k3 ?? (rawEnv.FALLBACK_K3 !== undefined ? rawEnv.FALLBACK_K3 !== "false" : undefined));
  put("OPENROUTER_MODEL", s.fallback?.openrouterModel ?? env.OPENROUTER_MODEL);
  put("OLLAMA_MODEL", s.fallback?.ollamaModel ?? env.OLLAMA_MODEL);
  const offlineEnv = env.FALLBACK_OFFLINE_ONLY?.toLowerCase();
  put("FALLBACK_OFFLINE_ONLY", s.fallback?.offlineOnly ?? (offlineEnv ? offlineEnv === "true" : undefined));
  if (sessionMode?.trim()) put("SESSION_MODE", resolveSessionMode(sessionMode).enabled);
  return { values, settings };
}

/** Überträgt die Eingaben in die Einstellungen; alles andere bleibt */
export function mergeSettings(settings: Settings, entered: SetupValues): Settings {
  const next: Settings = structuredClone(settings);
  if (entered.TYBO_ENGINE) next.engine = { ...next.engine, default: entered.TYBO_ENGINE as SelectableEngine };
  if (entered.DEFAULT_MODEL || entered.DEFAULT_EFFORT) {
    next.defaults = { ...next.defaults };
    if (entered.DEFAULT_MODEL) next.defaults.model = entered.DEFAULT_MODEL;
    if (entered.DEFAULT_EFFORT) next.defaults.effort = entered.DEFAULT_EFFORT as EffortLevel;
  }
  if (entered.FALLBACK_K3 || entered.OPENROUTER_MODEL || entered.OLLAMA_MODEL || entered.FALLBACK_OFFLINE_ONLY) {
    next.fallback = { ...next.fallback };
    if (entered.FALLBACK_K3) next.fallback.k3 = entered.FALLBACK_K3 === "true";
    if (entered.OPENROUTER_MODEL) next.fallback.openrouterModel = entered.OPENROUTER_MODEL;
    if (entered.OLLAMA_MODEL) next.fallback.ollamaModel = entered.OLLAMA_MODEL;
    if (entered.FALLBACK_OFFLINE_ONLY) next.fallback.offlineOnly = entered.FALLBACK_OFFLINE_ONLY === "true";
  }
  return next;
}

/** Auch ein mitgeschickter, gerade unsichtbarer K3-Schalter muss gültig sein. */
function invalidModels(values: SetupValues, existing: SetupValues) {
  const k3 = values.FALLBACK_K3?.trim();
  if (k3 && k3 !== "true" && k3 !== "false") return { ok: false, message: "Kimi K3: bitte ja oder nein" };
  return invalid(MODEL_FIELDS, values, existing);
}

export const modelsStep: SetupStep = {
  id: "modelle",
  title: "Modelle und Fallback",
  description: "Motor, Claude-Modell und Ersatzmodelle wählen und fortlaufende Gespräche einrichten.",
  optional: true,
  fields: MODEL_FIELDS,
  describeFields: ctx => agyDescribeFields(ctx, MODEL_FIELDS),

  async status(ctx) {
    const { values, settings } = await existingValues(ctx);
    const fields = fieldStates(MODEL_FIELDS, values);
    const items = agySetupItems(ctx, await readSetupEnv(ctx));
    if (!settings.ok) {
      return { state: "teilweise", detail: "config/settings.json ist ungültig, der Bot nutzt die letzte gültige Fassung.", fields };
    }
    const any = MODEL_FIELDS.some(f => values[f.name]);
    return any
      ? { state: "erledigt", detail: "Modelle, Fallback oder Session-Modus sind eingestellt.", fields, items }
      : { state: "fehlt", detail: "Nichts eingestellt, es gelten die Standardwerte.", fields, items };
  },

  async test(values, ctx) {
    const { values: existing } = await existingValues(ctx);
    const problem = invalidModels(values, existing);
    if (problem) return problem;
    const agyEnv = { ...await readSetupEnv(ctx), ...enteredValues(values) };
    const agyProblem = agySetupProblem(ctx, agyEnv, values);
    if (agyProblem) return { ok: false, message: agyProblem };
    const merged = mergeValues(existing, values);
    const offline = merged.FALLBACK_OFFLINE_ONLY === "true";
    const items: StatusItem[] = agySetupItems(ctx, agyEnv);
    if (items.length) {
      const env = { ...await setupAgyEnv(ctx), ...enteredValues(values) };
      const result = await ctx.providers.engineCheck("agy", { cwd: ctx.root, env, path: env.TYBO_AGY_PATH, platform: ctx.platform, uid: ctx.uid });
      items.push({ label: "agy Binary/Version", ok: !!result.installation?.ok, optional: true,
        detail: result.installation?.message ?? "agy: Installation nicht getrennt prüfbar." });
    }
    const engine = merged.TYBO_ENGINE;
    if (isSetupEngine(engine) && engine !== "claude") items.push({ ...(await engineItem(ctx, engine)), label: `Motor ${SETUP_ENGINE_LABELS[engine]}` });
    if (merged.OPENROUTER_API_KEY && !offline) {
      const r = await ctx.providers.openrouterKey(merged.OPENROUTER_API_KEY);
      items.push({ label: "OpenRouter", ok: r.ok, detail: r.message });
    }
    if (merged.OLLAMA_MODEL || offline) {
      const r = await ctx.providers.ollamaTags();
      let ok = r.ok;
      let detail = r.message;
      const model = merged.OLLAMA_MODEL;
      if (r.ok && model && !(r.models ?? []).some(m => m === model || m === `${model}:latest`)) {
        ok = false;
        detail = `Ollama läuft, das Modell ${model} fehlt aber. Laden mit: ollama pull ${model}`;
      }
      items.push({ label: "Ollama", ok, detail, fix: ok || !model ? undefined : `ollama pull ${model}` });
    }
    if (items.length === 0) return { ok: true, message: "Nichts zu testen: kein Fallback eingestellt, es gelten die Standardwerte." };
    const ok = items.every(i => i.ok || i.optional);
    return { ok, message: items.map(i => i.detail).join(" "), items };
  },

  async apply(values, ctx) {
    const { values: existing, settings } = await existingValues(ctx);
    const problem = invalidModels(values, existing);
    if (problem) return { ...problem, changed: [] };
    const agyEnv = { ...await readSetupEnv(ctx), ...enteredValues(values) };
    const agyProblem = agySetupProblem(ctx, agyEnv, values);
    if (agyProblem) return { ok: false, message: agyProblem, changed: [] };
    const entered = enteredValues(values);
    const changed: string[] = [];
    const touchesSettings = MODEL_FIELDS.some(f => !AGY_SETUP_FIELDS.includes(f) && f.name !== "OPENROUTER_API_KEY" && f.name !== "SESSION_MODE" && entered[f.name]);
    if (touchesSettings && !settings.ok) {
      return { ok: false, message: "config/settings.json ist ungültig. Bitte erst reparieren oder in der WebUI neu speichern; nichts wurde geändert.", changed: [] };
    }
    // Zustimmung zuerst: ohne sicheren Merker wird der Kontomodus nicht gespeichert.
    try {
      if (saveAgyConsent(ctx, agyEnv, values)) changed.push("data/agy-account-consent");
    } catch { return { ok: false, message: AGY_CONSENT_STORE_ERROR, changed }; }

    if (touchesSettings && settings.ok) {
      const next = mergeSettings(settings.settings, entered);
      if (JSON.stringify(next) !== JSON.stringify(settings.settings)) {
        try {
          await atomicWriteFile(ctx.settingsPath, JSON.stringify(settingsSchema.parse(next), null, 2) + "\n");
          changed.push(ctx.settingsPath);
        } catch (e) {
          return { ok: false, message: writeProblem("config/settings.json", e, changed), changed };
        }
      }
    }

    const envChanges: Array<[string, string]> = [];
    for (const name of ["AGY_AUTH", "AGY_ACCOUNT_EMAIL", "TYBO_AGY_PATH"]) if (entered[name]) envChanges.push([name, entered[name]]);
    if (entered.OPENROUTER_API_KEY) envChanges.push(["OPENROUTER_API_KEY", entered.OPENROUTER_API_KEY]);
    if (entered.SESSION_MODE) envChanges.push(["SESSION_MODE", entered.SESSION_MODE === "true" ? "resume" : "off"]);
    if (envChanges.length) {
      const env = await writeEnv(ctx, envChanges, changed.map(path => path === ctx.settingsPath ? "config/settings.json" : path));
      if (!env.ok) return { ...env, changed };
      changed.push(...env.changed);
    }
    return { ok: true, message: changed.length ? "Gespeichert." : "Nichts zu ändern.", changed };
  },

  async savedValues(ctx) {
    return (await existingValues(ctx)).values;
  },
};
