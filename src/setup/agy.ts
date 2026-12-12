/** agy im Assistenten: lokale Einstellungen; Anmeldung nur durch den Nutzer selbst, kein Modellaufruf. */
import { join } from "node:path";
import { AGY_ACCOUNT_NOTICE, AGY_CONSENT_STORE_ERROR, acceptAgyAccountConsent, agyAccountConsentState, getAgyAccessStatus } from "../lib/engines/agy-access";
import { resolveAgyAuth, type AgyEnv } from "../lib/engines/agy-auth";
import { agyIdentityText, agyKeyText } from "../lib/engines/agy-status";
import type { SetupContext } from "./context";
import type { SetupField, SetupValues, StatusItem } from "./model";

export const AGY_SETUP_FIELDS: SetupField[] = [
  {
    name: "AGY_AUTH", label: "agy: Anmeldeart (optional)", kind: "choice",
    help: "apiKey rechnet nach Verbrauch mit GEMINI_API_KEY ab, account nutzt das Abo deines Google-Kontos (Google AI Pro oder Ultra). Leer behalten: apiKey wird sicher abgeleitet, ein fehlender GEMINI_API_KEY sperrt den Start. account wird nie abgeleitet. Für account vorher im Terminal agy starten und im Browser anmelden.",
    choices: [{ value: "apiKey", label: "apiKey (Gemini-Schlüssel)" }, { value: "account", label: "account (Google-Konto mit Abo)" }],
  },
  {
    name: "AGY_ACCOUNT_EMAIL", label: "agy: lokale Solladresse", kind: "text", viewValue: true,
    visible: values => values.AGY_AUTH === "account",
    help: "Wählt kein Konto. tybo pruefen vergleicht sie mit dem Konto, mit dem agy angemeldet ist, und zeigt beide nur maskiert. Workspace oder Enterprise werden weder aus der Adresse noch aus einem Plannamen abgeleitet. Anmelden: im Terminal agy starten.",
    validate: value => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) ? null : "agy: Bitte eine gültige Solladresse eintragen.",
  },
  {
    name: "AGY_ACCOUNT_CONSENT", label: "Kontomodus nur für deinen eigenen tybo nutzen, Abo nicht teilen?", kind: "confirm", transient: true,
    visible: values => values.AGY_AUTH === "account", help: AGY_ACCOUNT_NOTICE.risk,
    links: [{ label: "FAQ", url: AGY_ACCOUNT_NOTICE.faq }, { label: "Bedingungen", url: AGY_ACCOUNT_NOTICE.terms }],
  },
  {
    name: "TYBO_AGY_PATH", label: "agy: Programmpfad (optional)", kind: "text",
    help: "Pfad zur bereits installierten agy CLI, falls agy im Dienst-Suchpfad fehlt. Geprüfte Stände: 1.5.18, 1.5.20, 1.5.21, 1.5.24, 1.5.25 und 1.5.27 unter macOS; tybo startet agy ohne Selbst-Update. Keine Installation, Aktualisierung oder Anmeldung durch die Einrichtung.",
  },
];

/** Nur tatsächlich gespeicherte, gültige Auswahl; niemals die Ableitung oder einen ungültigen Rohwert. */
export function agySetupValues(env: AgyEnv): SetupValues {
  const values: SetupValues = {};
  const raw = env.AGY_AUTH?.trim();
  if (raw === "apiKey" || raw === "account") values.AGY_AUTH = raw;
  for (const name of ["AGY_ACCOUNT_EMAIL", "TYBO_AGY_PATH"]) if (env[name]?.trim()) values[name] = env[name]!.trim();
  return values;
}

export function agySetupProblem(ctx: SetupContext, env: AgyEnv, values: SetupValues): string | undefined {
  const email = values.AGY_ACCOUNT_EMAIL?.trim();
  if (email) {
    const problem = AGY_SETUP_FIELDS.find(field => field.name === "AGY_ACCOUNT_EMAIL")!.validate!(email, values);
    if (problem) return problem;
  }
  const auth = resolveAgyAuth({ ...env, HOME: ctx.home }, ctx.uid);
  if (!auth.mode) return auth.problem;
  if (auth.mode === "account") {
    try {
      if (agyAccountConsentState(auth.bindingId, undefined, consentDirectory(ctx)) !== "accepted" && values.AGY_ACCOUNT_CONSENT !== "true") {
        return "agy: Bitte bestätigen, dass du den Kontomodus nur für deinen eigenen tybo nutzt.";
      }
    } catch { return AGY_CONSENT_STORE_ERROR; }
  }
  return undefined;
}

const consentDirectory = (ctx: SetupContext) => join(ctx.root, "data", "agy-account-consent");

/** Sichtbarkeit wird auch bei geänderter Solladresse neu berechnet, ohne gespeicherte Zustimmung als Eingabe. */
export function agyDescribeFields(ctx: SetupContext, fields: SetupField[]): SetupField[] {
  return fields.map(field => field.name !== "AGY_ACCOUNT_CONSENT" ? field : { ...field, visible: values => {
    if (values.AGY_AUTH !== "account") return false;
    const auth = resolveAgyAuth({ ...values, HOME: ctx.home }, ctx.uid);
    try { return agyAccountConsentState(auth.bindingId, undefined, consentDirectory(ctx)) !== "accepted"; }
    catch { return true; }
  } });
}

/** Nur nach bestätigter Eingabe speichern, niemals aus einem Status- oder Berichtslauf. */
export function saveAgyConsent(ctx: SetupContext, env: AgyEnv, values: SetupValues): boolean {
  const auth = resolveAgyAuth({ ...env, HOME: ctx.home }, ctx.uid);
  return auth.mode === "account" && values.AGY_ACCOUNT_CONSENT === "true"
    ? acceptAgyAccountConsent(auth.bindingId, undefined, consentDirectory(ctx)) : false;
}

export function agySetupItems(ctx: SetupContext, env: AgyEnv): StatusItem[] {
  const auth = resolveAgyAuth({ ...env, HOME: ctx.home }, ctx.uid);
  if (!env.AGY_AUTH && !env.GEMINI_API_KEY && !env.TYBO_AGY_PATH && !env.AGY_ACCOUNT_EMAIL) return [];
  const item = (label: string, detail: string): StatusItem => ({ label, detail, ok: true, optional: true });
  const access = getAgyAccessStatus({ ...env, HOME: ctx.home }, ctx.root, { uid: ctx.uid,
    noticeDirectory: join(ctx.root, "data", "agy-account-notices"), accessDirectory: join(ctx.root, "data", "agy-access") });
  return [
    item("agy Anmeldeart", auth.mode === "account"
      ? "account ausdrücklich gewählt. GEMINI_API_KEY bleibt für Suche und Sprache und erreicht den agy-Prozess nicht. Kontingente zeigt agy mit /usage; Zusatzguthaben bleiben aus."
      : auth.mode === "apiKey"
        ? `apiKey (${auth.source === "setting" ? "ausdrücklich gewählt" : "abgeleitet"}). ${agyKeyText(access)} Abrechnung nach Verbrauch mit Budgetprüfung vor jedem Start.`
        : auth.problem!),
    item("agy Kurztest", "Kein Modelltest in der Einrichtung. Ob agy antwortet, zeigt die erste Nachricht mit /motor agy; die Anmeldung zeigt tybo pruefen."),
    ...(auth.mode === "account" ? [item("agy Kontoidentität", agyIdentityText(access)),
      item("agy Zugang", access.message!)] : []),
  ];
}
