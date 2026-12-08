/** Optionale APNs-Einrichtung: nur Vorhandensein und Dateirechte, niemals Schlüssel lesen. */
import { stat } from "node:fs/promises";
import { resolve } from "node:path";
import { APNS_ENV_KEYS } from "../../web/apns";
import type { Finding, SpecialCheck } from "./report";

export async function apnsFinding(root: string, env: Record<string, string | undefined>): Promise<Finding> {
  const label = "APNs eingerichtet";
  if (!APNS_ENV_KEYS.every(key => env[key]?.trim())) return { label, status: "skip", detail: "Nein (optional)" };
  try {
    const file = await stat(resolve(root, env.APNS_KEY_FILE!.trim()));
    if (!file.isFile()) throw new Error();
    if ((file.mode & 0o777) !== 0o600) return { label, status: "warn", detail: "Nein: Schlüsseldatei braucht Rechte 0600" };
    return { label, status: "pass", detail: "Ja: Variablen gesetzt, Schlüsseldatei vorhanden mit Rechten 0600; keine Zustellprüfung" };
  } catch {
    return { label, status: "warn", detail: "Nein: Schlüsseldatei fehlt oder ist nicht zugänglich" };
  }
}

export const apnsCheck: SpecialCheck = {
  id: "apns", section: "WebUI",
  async run({ ctx, env }) { return [await apnsFinding(ctx.root, env)]; },
};
