/** Zugangsbausteine für agy. Kein CLI-Aufruf und kein Zugriff auf Anmeldetokens. */
import { closeSync, constants, fstatSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, readSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { isAbsolute, join, resolve } from "node:path";
import { PROJECT_ROOT } from "../env";
import { AgyAuthError, agyAuthCacheKey, agyHash, resolveAgyAuth, validAgyBinding, validAgySessionId, type AgyAuth, type AgyEnv } from "./agy-auth";
import { AGY_ERROR_TEXT } from "./agy-errors";

export type AgyPaymentPath = "personal-pro" | "personal-ultra" | "business-cloud" | "usage" | "unknown";
export type AgyIdentityState = "automatic" | "manual" | "mismatch" | "unknown";
export const AGY_IDENTITY_MISMATCH = "agy: Die festgestellte Kontoidentität weicht vom lokalen Sollwert ab. Kontostart gesperrt.";

/** Ein fehlender Ist- oder Sollwert darf niemals durch undefined === undefined übereinstimmen. */
export function agyIdentityStatus(expected: string | undefined, actual: string | undefined,
  method: "automatic" | "manual" | "unverified"): AgyIdentityState {
  if (!expected || !actual || !/^[a-f0-9]{64}$/.test(expected) || !/^[a-f0-9]{64}$/.test(actual)) return "unknown";
  if (expected !== actual) return "mismatch";
  return method === "unverified" ? "unknown" : method;
}

/**
 * Nachweis eines gesondert festgelegten manuellen Verfahrens. M15-02 richtet
 * dieses Verfahren nicht ein; derzeit liefert kein Produktivpfad einen Nachweis.
 * Die Bindung enthält ausschließlich die lokale Hash-Kennung.
 */
export interface AgyManualAccountBinding {
  readonly bindingId: string;
  readonly identityHash: string;
  readonly procedureId: string;
  readonly dedicatedOsUser: boolean;
  readonly dedicatedKeyring: boolean;
  readonly accountKind: "personal" | "workspace" | "enterprise" | "cloud" | "unknown";
  readonly planTier: "pro" | "ultra" | "unknown";
  readonly payment: "subscription" | "usage" | "unknown";
}

export interface AgyAccountAccess {
  readonly payment: AgyPaymentPath;
  readonly identity: AgyIdentityState;
  readonly billing?: "subscription";
  /** Auch ein manueller Nachweis ersetzt noch nicht den Startvertrag aus M15-20. */
  readonly ready: false;
}

export interface AgyAccountEvidence {
  readonly expectedIdentityHash?: string;
  readonly manualBinding?: AgyManualAccountBinding;
  readonly approvedProcedure?: string;
  /** Nur ein später belegter sicherer Leser darf automatic liefern. M15-02 hat keinen solchen Leser. */
  readonly observation?: { readonly identityHash?: string; readonly method: "automatic" | "unverified" };
}

/** Reine Statusfunktion; ein behauptetes plan_tier allein beweist kein Abo. */
export function agyAccountAccess(
  bindingId: string,
  evidence: AgyAccountEvidence = {},
): Readonly<AgyAccountAccess> {
  const { manualBinding: manual, approvedProcedure, observation, expectedIdentityHash } = evidence;
  const bound = !!(manual && bindingId && manual.bindingId === bindingId && approvedProcedure?.trim()
    && manual.procedureId === approvedProcedure && manual.dedicatedOsUser && manual.dedicatedKeyring);
  const identity = agyIdentityStatus(expectedIdentityHash,
    observation ? observation.identityHash : bound ? manual?.identityHash : undefined,
    observation ? observation.method : bound ? "manual" : "unverified");
  let payment: AgyPaymentPath = "unknown";
  if (manual && bound && (identity === "manual" || identity === "automatic")) {
    if (["workspace", "enterprise", "cloud"].includes(manual.accountKind)) payment = "business-cloud";
    else if (manual.payment === "usage") payment = "usage";
    else if (manual.accountKind === "personal" && manual.payment === "subscription") {
      if (manual.planTier === "pro") payment = "personal-pro";
      if (manual.planTier === "ultra") payment = "personal-ultra";
    }
  }
  const subscription = payment === "personal-pro" || payment === "personal-ultra";
  return Object.freeze({ payment, identity, ...(subscription ? { billing: "subscription" as const } : {}), ready: false });
}

export const AGY_SETTINGS_CONFLICT = "agy: Kontostart gesperrt. Gespeichertes modelProvider oder useG1Credits widerspricht dem Kontopfad; die Einstellungen bleiben unverändert.";
export const AGY_SETTINGS_UNREADABLE = "agy: Kontostart gesperrt. Die gespeicherten Einstellungen lassen sich nicht sicher prüfen.";

/** Nur die benannte reguläre Datei, begrenzt und ohne symbolischen Link. Kein Tokenpfad. */
function readBoundedFile(path: string, maxBytes: number): string | undefined {
  let fd: number | undefined;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > maxBytes || !(stat.mode & 0o444)) throw new Error("Datei nicht sicher lesbar");
    const buffer = Buffer.alloc(maxBytes + 1);
    let bytes = 0;
    while (bytes < buffer.length) {
      const count = readSync(fd, buffer, bytes, buffer.length - bytes, null);
      if (!count) break;
      bytes += count;
    }
    if (bytes > maxBytes) throw new Error("Datei zu groß");
    return buffer.subarray(0, bytes).toString("utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/**
 * Vorrang von modelProvider:"" ist noch nicht belegt. Deshalb beide vom
 * Issue vorgegebenen Orte lesen: global und settings.json im Arbeitsordner.
 * Keine globale Änderung, kein CLI-Aufruf, kein tolerantes Übergehen defekter Daten.
 */
export function agyAccountSettingsProblem(
  home: string,
  cwd: string,
  read: (path: string) => string | undefined = path => readBoundedFile(path, 262_144),
): string | undefined {
  if (!isAbsolute(home) || !isAbsolute(cwd)) return AGY_SETTINGS_UNREADABLE;
  try {
    for (const path of [join(home, ".gemini", "antigravity-cli", "settings.json"), join(cwd, "settings.json")]) {
      const text = read(path);
      if (text === undefined) continue;
      const data: unknown = JSON.parse(text);
      if (!data || typeof data !== "object" || Array.isArray(data)) return AGY_SETTINGS_UNREADABLE;
      const settings = data as Record<string, unknown>;
      if ((settings.modelProvider !== undefined && settings.modelProvider !== "")
        || (settings.useG1Credits !== undefined && settings.useG1Credits !== false)) return AGY_SETTINGS_CONFLICT;
    }
  } catch {
    return AGY_SETTINGS_UNREADABLE;
  }
  return undefined;
}

/**
 * Gemeinsamer Hinweis für ersten Kontostart, Setup und Prüfbericht. Fassung 2
 * nach den Antigravity-Bedingungen und der FAQ vom 1.12.2026 (Issue #930).
 */
const NOTICE_FAQ = "https://antigravity.google/docs/faq/";
const NOTICE_TERMS = "https://antigravity.google/terms";
const NOTICE_RISK = "agy läuft mit deinem Google-Konto und Abo. Nach den Antigravity-Bedingungen vom Dezember 2026 ist das unveränderte agy -p aus einem anderen Programm wie tybo erlaubt. "
  + "Nutze den Kontomodus nur für deinen eigenen tybo und teile das Abo nicht mit anderen Personen. "
  + "Bei einem Verstoß kann Google den Antigravity-Zugang sperren, nicht das übrige Google-Konto.";
export const AGY_ACCOUNT_NOTICE = Object.freeze({
  version: "2026-12-01-v2",
  faq: NOTICE_FAQ,
  terms: NOTICE_TERMS,
  risk: NOTICE_RISK,
  text: `${NOTICE_RISK} FAQ: ${NOTICE_FAQ} Bedingungen: ${NOTICE_TERMS}`,
});
export const AGY_NOTICE_STORE_ERROR = "agy: Der Hinweismerker lässt sich nicht sicher lesen oder speichern. Kontostart gesperrt; keine erneute oder stille Freigabe.";
export const AGY_NOTICE_DIRECTORY = join(PROJECT_ROOT, "data", "agy-account-notices");

export const AGY_CONSENT_STORE_ERROR = "agy: Die Risikobestätigung lässt sich nicht sicher lesen oder speichern. Bitte die lokale Ablage data/agy-account-consent prüfen.";
export const AGY_CONSENT_DIRECTORY = join(PROJECT_ROOT, "data", "agy-account-consent");

function consentEntry(bindingId: string, version: string) {
  if (!validAgyBinding(bindingId) || !version.trim() || version.length > 128) throw new AgyAuthError(AGY_CONSENT_STORE_ERROR);
  const versionHash = agyHash(["agy-consent-v1", version]);
  return { name: `${bindingId}-${versionHash}.json`, content: JSON.stringify({ format: 1, bindingId, versionHash, state: "accepted" }) };
}

/** Eigene Zustimmung; verändert weder Erststarthinweis noch Zugang oder Bereitschaft. */
export function agyAccountConsentState(bindingId: string, version: string = AGY_ACCOUNT_NOTICE.version,
  directory = AGY_CONSENT_DIRECTORY): "missing" | "accepted" {
  try {
    const entry = consentEntry(bindingId, version);
    try { checkNoticeDirectory(directory, false); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return "missing"; throw error; }
    const content = readBoundedFile(join(directory, entry.name), 1024);
    if (content === undefined) return "missing";
    if (content !== entry.content) throw new Error();
    return "accepted";
  } catch { throw new AgyAuthError(AGY_CONSENT_STORE_ERROR); }
}

/** Der Aufrufer muss die ausdrückliche Eingabe prüfen. Exklusiv und atomar je Bindung/Fassung. */
export function acceptAgyAccountConsent(bindingId: string, version: string = AGY_ACCOUNT_NOTICE.version,
  directory = AGY_CONSENT_DIRECTORY): boolean {
  try {
    const entry = consentEntry(bindingId, version);
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    checkNoticeDirectory(directory, true);
    if (agyAccountConsentState(bindingId, version, directory) === "accepted") return false;
    return publishEntry(directory, entry, () => {
      if (agyAccountConsentState(bindingId, version, directory) !== "accepted") throw new Error();
    });
  } catch { throw new AgyAuthError(AGY_CONSENT_STORE_ERROR); }
}

export const AGY_KEY_REJECTED = "agy: GEMINI_API_KEY gesetzt, zuletzt abgelehnt. Schlüssel im Schritt Suche oder Sprache ersetzen; kein Wechsel zur Kontoanmeldung.";
export const AGY_KEY_STATUS_UNREADABLE = "agy: GEMINI_API_KEY gesetzt; letzter Schlüsselstatus nicht sicher lesbar. data/agy-key-status prüfen, Gültigkeit nicht geprüft.";
export type AgyKeyState = "set" | "confirmed" | "missing" | "rejected";
const failedKeyWrites = new Set<string>();

/** Ausschließlich Hash und Ergebnis eines gestarteten Laufs, nie Schlüsselbestandteile oder CLI-Ausgaben. */
function readKeyRecord(cacheKey: string, directory: string): "used" | "rejected" | undefined {
  if (!validAgyBinding(cacheKey) || failedKeyWrites.has(join(directory, cacheKey))) throw new Error();
  try { checkNoticeDirectory(directory, false); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw error; }
  const raw = readBoundedFile(join(directory, `${cacheKey}.json`), 1024);
  if (raw === undefined) return undefined;
  const record = JSON.parse(raw);
  if (record?.format !== 1 || record.cacheKey !== cacheKey || !["used", "rejected"].includes(record.state)
    || Object.keys(record).sort().join() !== "cacheKey,format,state") throw new Error();
  return record.state;
}

export function agyKeyStatus(auth: AgyAuth, cacheKey: string, directory: string): { state: AgyKeyState; message?: string } {
  if (!auth.keyPresent) return { state: "missing" };
  try {
    const record = readKeyRecord(cacheKey, directory);
    return record === "rejected" ? { state: "rejected", message: AGY_KEY_REJECTED }
      : { state: record === "used" ? "confirmed" : "set" };
  } catch { return { state: "set", message: AGY_KEY_STATUS_UNREADABLE }; }
}

/** Letzter Anbieterbeleg, atomar und privat. Eine Ablehnung bleibt bis zum Schlüsselwechsel gesperrt. */
export function recordAgyKeyStatus(cacheKey: string, state: "used" | "rejected", directory: string): boolean {
  let fd: number | undefined;
  let temporary: string | undefined;
  try {
    if (readKeyRecord(cacheKey, directory) === "rejected" && state === "used") return true;
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    checkNoticeDirectory(directory, true);
    temporary = join(directory, `.${randomUUID()}.tmp`);
    fd = openSync(temporary, "wx", 0o600);
    writeFileSync(fd, JSON.stringify({ format: 1, cacheKey, state }));
    fsyncSync(fd); closeSync(fd); fd = undefined;
    renameSync(temporary, join(directory, `${cacheKey}.json`));
    fd = openSync(directory, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    fsyncSync(fd);
    return true;
  } catch { failedKeyWrites.add(join(directory, cacheKey)); return false; }
  finally {
    if (fd !== undefined) closeSync(fd);
    if (temporary) try { unlinkSync(temporary); } catch { /* Nach rename bereits weg. */ }
  }
}

function noticeEntry(bindingId: string, version: string): { name: string; content: string } {
  if (!/^[a-f0-9]{64}$/.test(bindingId) || !version.trim() || version.length > 128) throw new AgyAuthError(AGY_NOTICE_STORE_ERROR);
  const versionHash = agyHash(["agy-notice-v1", version]);
  return {
    name: `${bindingId}-${versionHash}.json`,
    content: JSON.stringify({ format: 1, bindingId, versionHash, state: "claimed" }),
  };
}

function checkNoticeDirectory(directory: string, writing: boolean): void {
  const stat = lstatSync(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink() || !(stat.mode & 0o444) || !(stat.mode & 0o111)
    || (writing && !(stat.mode & 0o222))) throw new AgyAuthError(AGY_NOTICE_STORE_ERROR);
}

/** Nur lesen. Beschädigte, unlesbare oder verlinkte Merker werden nie als fehlend behandelt. */
export function agyAccountNoticeState(bindingId: string, version: string = AGY_ACCOUNT_NOTICE.version,
  directory = AGY_NOTICE_DIRECTORY): "missing" | "claimed" {
  const entry = noticeEntry(bindingId, version);
  try {
    try { checkNoticeDirectory(directory, false); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return "missing"; throw error; }
    const content = readBoundedFile(join(directory, entry.name), 1024);
    if (content === undefined) return "missing";
    if (content !== entry.content) throw new AgyAuthError(AGY_NOTICE_STORE_ERROR);
    return "claimed";
  } catch {
    throw new AgyAuthError(AGY_NOTICE_STORE_ERROR);
  }
}

const noticeLocks = new Map<string, Promise<void>>();

/**
 * Beansprucht genau eine erste Anzeige je Bindung/Fassung, keine Zustimmung des
 * Nutzers und keine Startfreigabe. Promise-Sperre im Prozess; vollständig
 * geschriebene Datei per exklusivem Hardlink über Prozesse hinweg veröffentlichen.
 * Ein Absturz nach dem Claim ist kein Zustellnachweis; die Anzeige folgt im Start-Issue.
 */
export async function claimFirstAccountNotice(bindingId: string, version: string = AGY_ACCOUNT_NOTICE.version,
  directory = AGY_NOTICE_DIRECTORY): Promise<boolean> {
  const entry = noticeEntry(bindingId, version);
  const dir = resolve(directory);
  const key = join(dir, entry.name);
  const previous = noticeLocks.get(key) ?? Promise.resolve();
  const work = previous.then(() => {
    try { return claimNoticeSync(bindingId, version, dir, entry); }
    catch { throw new AgyAuthError(AGY_NOTICE_STORE_ERROR); }
  });
  const tail = work.then(() => {}, () => {});
  noticeLocks.set(key, tail);
  try { return await work; }
  finally { if (noticeLocks.get(key) === tail) noticeLocks.delete(key); }
}

function claimNoticeSync(bindingId: string, version: string, directory: string,
  entry: { name: string; content: string }): boolean {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  checkNoticeDirectory(directory, true);
  if (agyAccountNoticeState(bindingId, version, directory) === "claimed") return false;
  return publishEntry(directory, entry, () => {
    if (agyAccountNoticeState(bindingId, version, directory) !== "claimed") throw new AgyAuthError(AGY_NOTICE_STORE_ERROR);
  });
}

/** Vollständige Datei ohne Überschreiben veröffentlichen, danach Verzeichnis sichern. */
function publishEntry(directory: string, entry: { name: string; content: string }, exists: () => void): boolean {
  const temporary = join(directory, `.${randomUUID()}.tmp`);
  let fd: number | undefined;
  let created = false;
  try {
    fd = openSync(temporary, "wx", 0o600); created = true;
    writeFileSync(fd, entry.content); fsyncSync(fd); closeSync(fd); fd = undefined;
    try { linkSync(temporary, join(directory, entry.name)); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      exists();
      return false;
    }
    fd = openSync(directory, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    fsyncSync(fd);
    return true;
  } finally {
    if (fd !== undefined) closeSync(fd);
    if (created) unlinkSync(temporary);
  }
}

export const AGY_ACCESS_DIRECTORY = join(PROJECT_ROOT, "data", "agy-access");
export type AgyBindingAccess =
  | { readonly state: "available" }
  | { readonly state: "blocked"; readonly eventId: string; readonly message: string }
  | { readonly state: "unreadable"; readonly message: string };
// Falls ein Schreibversuch scheitert, bleibt diese Bindung auch im laufenden
// Prozess gesperrt. Keine M14-Operation und kein Prüf-Cache setzt das zurück.
const failedAccessWrites = new Set<string>();
const accessKey = (bindingId: string, directory: string) => join(resolve(directory), `${bindingId}.json`);

/** Keine Adressen, Fehlertexte oder Tokens; allein die Hash-Bindung und ein Ereignis. */
export function readAgyBindingAccess(auth: Pick<AgyAuth, "mode" | "bindingId">,
  directory = AGY_ACCESS_DIRECTORY): AgyBindingAccess {
  if (auth.mode !== "account") return { state: "available" };
  try {
    if (!validAgyBinding(auth.bindingId) || failedAccessWrites.has(accessKey(auth.bindingId, directory))) throw new Error();
    try { checkNoticeDirectory(directory, true); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return { state: "available" }; throw error; }
    const text = readBoundedFile(accessKey(auth.bindingId, directory), 1024);
    if (text === undefined) return { state: "available" };
    const value = JSON.parse(text);
    if (value?.format !== 1 || value.bindingId !== auth.bindingId || value.state !== "blocked"
      || !validAgySessionId(value.eventId) || Object.keys(value).sort().join() !== "bindingId,eventId,format,state") throw new Error();
    return { state: "blocked", eventId: value.eventId, message: AGY_ERROR_TEXT.account_blocked };
  } catch { return { state: "unreadable", message: AGY_ERROR_TEXT.access_unreadable }; }
}

/** Keine Aufhebung für dieselbe Bindung ohne späteren positiven Zugangsvertrag. */
export function blockAgyBinding(auth: Pick<AgyAuth, "mode" | "bindingId">,
  directory = AGY_ACCESS_DIRECTORY): AgyBindingAccess {
  if (auth.mode !== "account") return { state: "available" };
  const before = readAgyBindingAccess(auth, directory);
  if (before.state !== "available") return before;
  try {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    checkNoticeDirectory(directory, true);
    const entry = { name: `${auth.bindingId}.json`, content: JSON.stringify({
      format: 1, bindingId: auth.bindingId, state: "blocked", eventId: randomUUID(),
    }) };
    publishEntry(directory, entry, () => {
      if (readAgyBindingAccess(auth, directory).state !== "blocked") throw new Error();
    });
  } catch { failedAccessWrites.add(accessKey(auth.bindingId, directory)); }
  return readAgyBindingAccess(auth, directory);
}

/** Dauerhafter atomarer Anzeigemerker, unabhängig vom Gespräch und /motor. */
export async function claimAgyBlockNotice(auth: Pick<AgyAuth, "mode" | "bindingId">,
  directory = AGY_ACCESS_DIRECTORY): Promise<boolean> {
  const access = readAgyBindingAccess(auth, directory);
  if (access.state !== "blocked") return false;
  try { return await claimFirstAccountNotice(auth.bindingId, `blocked:${access.eventId}`, directory); }
  catch { failedAccessWrites.add(accessKey(auth.bindingId, directory)); return false; }
}

export interface AgyAccessStatus {
  readonly auth: AgyAuth;
  /** Für den späteren Katalog (M15-14); Status wird schon jetzt bei jedem Aufruf frisch ermittelt. */
  readonly cacheKey: string;
  /** Lokaler Zugang; die Auswahl prüft zusätzlich Freigabe, Adapter, Version und Konfiguration. */
  readonly ready: boolean;
  readonly access: AgyBindingAccess;
  readonly account?: AgyAccountAccess;
  readonly noticeState?: "missing" | "claimed";
  readonly message?: string;
  readonly keyState?: AgyKeyState;
}

/**
 * Nur lokale Daten, keine Ausgabe eines Kontobefehls und keine gespeicherten
 * Anmeldetokens. Keine Bereitschaft zwischenspeichern: auch geänderte Settings
 * und ein inzwischen beschädigter Merker müssen sofort sichtbar werden.
 */
export function getAgyAccessStatus(env: AgyEnv, cwd: string, options: {
  uid?: number;
  noticeDirectory?: string;
  accessDirectory?: string;
  evidence?: AgyAccountEvidence;
} = {}): Readonly<AgyAccessStatus> {
  const snapshot = Object.freeze({ ...env });
  const auth = resolveAgyAuth(snapshot, options.uid);
  const access = readAgyBindingAccess(auth, options.accessDirectory);
  const base = { auth, access, cacheKey: agyAuthCacheKey(snapshot, options.uid), ready: false as const };
  const key = auth.mode === "apiKey" ? agyKeyStatus(auth, base.cacheKey, join(cwd, "data", "agy-key-status")) : undefined;
  if (auth.problem) return Object.freeze({ ...base, ...(key ? { keyState: key.state } : {}), message: auth.problem });
  if (access.state !== "available") return Object.freeze({ ...base, message: access.message });
  if (auth.mode !== "account") return Object.freeze({ ...base, ready: !!key && !key.message && key.state !== "missing" && key.state !== "rejected",
    ...(key ? { keyState: key.state, ...(key.message ? { message: key.message } : {}) } : {}) });
  const account = agyAccountAccess(auth.bindingId, { ...options.evidence, expectedIdentityHash: auth.expectedIdentityHash });
  let message = account.identity === "mismatch" ? AGY_IDENTITY_MISMATCH : agyAccountSettingsProblem(snapshot.HOME ?? "", cwd);
  let noticeState: "missing" | "claimed" | undefined;
  if (!message) {
    try { noticeState = agyAccountNoticeState(auth.bindingId, AGY_ACCOUNT_NOTICE.version, options.noticeDirectory); }
    catch { message = AGY_NOTICE_STORE_ERROR; }
  }
  // Lokal startbereit. Die Anmeldung selbst prüft erst der Lauf oder tybo pruefen.
  return Object.freeze({ ...base, account, ...(noticeState ? { noticeState } : {}), ...(message ? { message } : { ready: true }) });
}
