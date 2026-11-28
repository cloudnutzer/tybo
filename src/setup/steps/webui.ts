/**
 * Schritt „webui“: Browser-Zugang an oder aus, Passwort, Erreichbarkeit.
 * Die Regeln kommen aus src/web/config.ts (mindestens 12 Zeichen, gezählt in
 * Unicode-Codepoints, Standard nur dieser Rechner). WEB_* darf nur hier und
 * im Terminal gesetzt werden (Entscheidung 0011); die Schlüssel-Seite der
 * WebUI sperrt sie weiter.
 *
 * Mit eingeschalteter WebUI legt der Schritt auch die Push-Schlüssel an
 * (Issue #225, ./../../web/bot-push), wenn beide fehlen; vorhandene bleiben.
 */

import { DEFAULT_WEB_HOST, loadWebConfig, MIN_PASSWORD_LENGTH } from "../../web/config";
import { fieldStates, mergeValues, type SetupField, type SetupStep, type SetupValues } from "../model";
import { enteredChanges, envValues, invalid, writeEnv } from "./common";
import { ensurePushKeys, PUSH_KEY_TEXT } from "../../web/bot-push";
import type { ApplyResult } from "../model";
import type { SetupContext } from "../context";
import { publicNetwork } from "../network";

const enabled = (v: SetupValues) => v.WEB_ENABLED?.trim().toLowerCase() === "true";
export const PUBLIC_NETWORK_CONFIRM = "WEB_PUBLIC_NETWORK_CONFIRM";
export const PUBLIC_NETWORK_WARNING = "Dieser Rechner hat eine öffentliche Adresse. Mit „Heimnetz“ kann die WebUI aus dem Internet erreichbar sein, ohne HTTPS und nur durch das Passwort geschützt.";
export const NETWORK_UNKNOWN_WARNING = "Die Netzadressen ließen sich nicht prüfen. Eine öffentliche Adresse ist nicht ausgeschlossen. Bitte erneut versuchen oder „Nur dieser Rechner“ wählen.";
const allInterfaces = (v: SetupValues) => enabled(v) && v.WEB_HOST?.trim() === "0.0.0.0";

export const WEBUI_FIELDS: SetupField[] = [
  {
    name: "WEB_ENABLED",
    label: "WebUI einschalten",
    kind: "yesno",
    required: true,
    help: "Chat und Einstellungen im Browser, im selben Prozess wie der Bot.",
  },
  {
    name: "WEB_PASSWORD",
    label: "Passwort der WebUI",
    kind: "secret",
    required: true,
    help: `Mindestens ${MIN_PASSWORD_LENGTH} Zeichen. Damit meldest du dich im Browser an.`,
    visible: enabled,
    validate: v => ([...v].length >= MIN_PASSWORD_LENGTH ? null : `Passwort ist kürzer als ${MIN_PASSWORD_LENGTH} Zeichen`),
  },
  {
    name: "WEB_HOST",
    label: "Erreichbar von",
    kind: "choice",
    help: "Nur dieser Rechner ist am sichersten. Heimnetz erlaubt das Handy im selben WLAN.",
    choices: [
      { value: DEFAULT_WEB_HOST, label: "Nur dieser Rechner" },
      { value: "0.0.0.0", label: "Heimnetz" },
    ],
    visible: enabled,
  },
  {
    name: "WEB_PORT",
    label: "Port (optional)",
    kind: "text",
    help: "Standard 3100.",
    visible: enabled,
    validate: v => (/^\d{1,5}$/.test(v) && Number(v) >= 1 && Number(v) <= 65535 ? null : "Port muss eine Zahl von 1 bis 65535 sein"),
  },
  {
    name: PUBLIC_NETWORK_CONFIRM,
    label: `${PUBLIC_NETWORK_WARNING} Trotzdem?`,
    kind: "confirm",
    transient: true,
    help: "Nur für dieses Speichern. Eine Firewall kann den Zugang verhindern; tybo prüft sie nicht und richtet keine ein.",
    visible: allInterfaces,
  },
];

const NAMES = WEBUI_FIELDS.filter(f => !f.transient).map(f => f.name);

function describeFields(ctx: SetupContext): SetupField[] {
  const network = publicNetwork(ctx);
  return WEBUI_FIELDS.map(field => {
    if (field.name === PUBLIC_NETWORK_CONFIRM) return { ...field, visible: (v: SetupValues) => network === "public" && allInterfaces(v) };
    if (field.name === "WEB_HOST" && network !== "local") {
      return { ...field, help: `${field.help} ${network === "public" ? PUBLIC_NETWORK_WARNING : NETWORK_UNKNOWN_WARNING}` };
    }
    return field;
  });
}

export const webuiStep: SetupStep = {
  id: "webui",
  title: "WebUI",
  description: "Optional: mit dem Bot im Browser chatten, auch vom Handy im Heimnetz.",
  optional: true,
  fields: WEBUI_FIELDS,
  describeFields,

  async status(ctx) {
    const existing = await envValues(ctx, NAMES);
    const fields = fieldStates(WEBUI_FIELDS, existing);
    const config = loadWebConfig(existing);
    if (config.status === "disabled") return { state: "fehlt", detail: "WebUI ist aus.", fields };
    if (config.status === "invalid") return { state: "teilweise", detail: `WebUI startet nicht: ${config.reason}.`, fields };
    return { state: "erledigt", detail: "WebUI ist an.", fields };
  },

  async apply(values, ctx) {
    const existing = await envValues(ctx, NAMES);
    const problem = invalid(WEBUI_FIELDS, values, existing);
    if (problem) return { ...problem, changed: [] };
    const merged = mergeValues(existing, values);
    const config = loadWebConfig(merged);
    if (config.status === "invalid") return { ok: false, message: config.reason, changed: [] };
    // Vor .env, Sicherung und Push-Schlüsseln: gespeicherter Host und
    // Wiederaktivierung zählen ebenso; eine alte Zustimmung zählt nie.
    if (allInterfaces(merged)) {
      const network = publicNetwork(ctx);
      if (network === "unknown") return { ok: false, message: `${NETWORK_UNKNOWN_WARNING} Nichts wurde geändert.`, changed: [] };
      if (network === "public" && values[PUBLIC_NETWORK_CONFIRM] !== "true") {
        return { ok: false, message: `${PUBLIC_NETWORK_WARNING} Bitte ausdrücklich bestätigen. Nichts wurde geändert.`, changed: [] };
      }
    }
    const result = await writeEnv(ctx, enteredChanges(WEBUI_FIELDS, values, merged));
    if (!result.ok || !enabled(merged)) return result;
    return withPushKeys(result, ctx);
  },
};

/** Push-Schlüssel wie beim Start des Bots; ein Fehler dabei macht den Schritt nicht ungültig */
async function withPushKeys(result: ApplyResult, ctx: SetupContext): Promise<ApplyResult> {
  const ensure = () => ensurePushKeys({ envPath: ctx.envPath, backupDir: ctx.backupDir, io: ctx.envIo, now: () => ctx.now() });
  const push = await (ctx.writeLock ? ctx.writeLock(ensure) : ensure());
  if (push.status !== "ok") return { ...result, message: `${result.message} ${push.reason}.` };
  if (!push.created) return result;
  return {
    ...result,
    message: result.changed.length ? `${result.message} ${PUSH_KEY_TEXT.created}.` : `${PUSH_KEY_TEXT.created}.`,
    changed: [...result.changed, "WEB_PUSH_PUBLIC_KEY", "WEB_PUSH_PRIVATE_KEY"],
  };
}
