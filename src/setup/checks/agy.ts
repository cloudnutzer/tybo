/** agy-Befunde aus dem Prüfprojekt; kein Login durch tybo, kein Modell-Turn, keine Zustimmung. */
import { join } from "node:path";
import { getAgyAccessStatus } from "../../lib/engines/agy-access";
import { AGY_INSTALL_FIX, agyAccessFix, agyKeyText, agyLoginFindings } from "../../lib/engines/agy-status";
import { AGY_NOT_INSTALLED } from "../../lib/engines/agy";
import { readSetupSettings, setupAgyEnv, setupAgySelected } from "../engine";
import type { SetupContext } from "../context";
import type { Finding } from "./report";
import { agyBudgetFindings } from "./agy-budget";

export async function agyFindings(ctx: SetupContext, signal?: AbortSignal): Promise<Finding[]> {
  const env = await setupAgyEnv(ctx);
  const access = getAgyAccessStatus(env, ctx.root, { uid: ctx.uid,
    noticeDirectory: join(ctx.root, "data", "agy-account-notices"), accessDirectory: join(ctx.root, "data", "agy-access") });
  const failure = await setupAgySelected(ctx) ? "fail" : "warn";
  const item = await ctx.providers.engineCheck("agy", { cwd: ctx.root, env, path: env.TYBO_AGY_PATH, platform: ctx.platform, uid: ctx.uid, signal });
  let fix = agyAccessFix(access);
  if (item.installation?.message === AGY_NOT_INSTALLED) {
    fix = access.auth.mode === "account" ? `${AGY_INSTALL_FIX} ${fix}` : AGY_INSTALL_FIX;
  }
  const found: Finding[] = [
    { label: "agy Binary/Version", status: item.installation?.ok ? "pass" : failure,
      detail: `${env.TYBO_AGY_PATH ? "TYBO_AGY_PATH" : ctx.enginePath ? "Dienst-PATH" : "Shell-PATH, Dienstpfad nicht belegt"}: ${item.installation?.message ?? "Installation nicht getrennt prüfbar."}` },
    { label: "agy (Bestandsanzeige)", status: item.ok ? "pass" : failure, detail: access.message ?? item.message },
    { label: "agy Abhilfe", status: "warn", detail: fix },
    { label: "agy Startbereitschaft", status: item.ok ? "pass" : failure, detail: item.message },
  ];
  if (access.auth.mode === "account") {
    found.push({ label: "agy Anmeldeart", status: "pass", detail: "account ausdrücklich gewählt. GEMINI_API_KEY bleibt für Suche und Sprache und erreicht agy nicht. Zusatzguthaben bleiben aus." },
      ...agyLoginFindings(item.login, access, failure, (await readSetupSettings(ctx))?.engine?.agy?.model ?? "gemini-4-neon"),
      { label: "agy Kontingente", status: "warn", detail: "Abo-Kontingente zeigt agy selbst mit /usage. Ist das Kontingent erschöpft, antwortet der nächste freie Motor, ohne Anmeldung Claude Code." });
  } else if (access.auth.mode === "apiKey") {
    found.push({ label: "agy Anmeldeart", status: "pass", detail: `apiKey (${access.auth.source === "setting" ? "ausdrücklich gewählt" : "sicher abgeleitet"}). Abrechnung nach Verbrauch; Budgetprüfung vor jedem Start.` },
      { label: "agy Schlüssel", status: access.auth.keyPresent && !access.message ? "pass" : failure, detail: agyKeyText(access) },
      ...agyBudgetFindings(ctx, env, failure));
  }
  return found;
}
