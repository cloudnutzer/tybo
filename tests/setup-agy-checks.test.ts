import { afterAll, expect, test } from "bun:test";
import { chmod, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createProviders } from "../src/setup/providers";
import { agyFindings } from "../src/setup/checks/agy";
import { collectReport, reportExitCode } from "../src/setup/checks/report";
import { engineToolChecks } from "../src/setup/checks/engine-tools";
import { modelsStep } from "../src/setup/steps/models";
import { getAgyAccessStatus, blockAgyBinding, AGY_SETTINGS_CONFLICT, AGY_SETTINGS_UNREADABLE, AGY_NOTICE_STORE_ERROR, AGY_KEY_REJECTED, recordAgyKeyStatus, claimFirstAccountNotice } from "../src/lib/engines/agy-access";
import { resolveAgyAuth, agyIdentityHash, agyAuthCacheKey, AGY_API_KEY_MISSING } from "../src/lib/engines/agy-auth";
import { AGY_INSTALL_FIX, agyIdentityText } from "../src/lib/engines/agy-status";
import { AGY_ERROR_TEXT } from "../src/lib/engines/agy-errors";
import { cleanup, fakeRun, makeCtx } from "./setup-fixture";
import { defaultRun, type SetupContext } from "../src/setup/context";
import { BOT_SERVICE, launchdLabel } from "../src/lib/service-names";

afterAll(cleanup);
const channel = "WEB_ENABLED=true\nWEB_PASSWORD=synthetisches-passwort-859\n";
const account = "AGY_AUTH=account\nAGY_ACCOUNT_EMAIL=pilot@example.invalid\n";
const SIGN_IN = "Error: Please sign in to view available models. Launch the CLI without arguments to sign in.\n";
/** Attrappe für Version und Anmeldeabfrage; schreibt bei Anmeldung eine synthetische Protokollzeile in die Datei des Aufrufs. */
function loginRun(login: { code: number; stdout?: string; stderr?: string; email?: string }, version = "agy 1.5.18") {
  const calls: string[][] = [];
  const run = async (cmd: string[]) => {
    calls.push(cmd);
    if (cmd[1] === "--version") return { code: 0, stdout: version, stderr: "" };
    if (cmd[1] === "--log-file" && cmd.at(-1) === "models") {
      if (login.email) await writeFile(cmd[2], `I1201 00:00:00.000000 1 server_oauth.go:221] applyAuthResult: email=${login.email}, authMethod=oauth, quotaProject=\n`);
      return { code: login.code, stdout: login.stdout ?? "", stderr: login.stderr ?? "" };
    }
    throw new Error(`Unzulässiger Aufruf: ${cmd.join(" ")}`);
  };
  return Object.assign(run, { calls });
}
async function context(env: string, settings = "{}"): Promise<SetupContext> {
  const run = fakeRun({ "agy --version": { stdout: "agy 1.5.18" }, "agy --log-file": { code: 1, stderr: SIGN_IN } });
  const fetch = async () => { throw new Error("Kein Netz im Prüfbericht"); };
  return makeCtx({ env: channel + env, settings, overrides: { uid: 4242, enginePath: "", run, fetch, providers: createProviders({ run, fetch }) } });
}
const text = (value: unknown) => JSON.stringify(value);

test("Prüfbericht und Setup nennen gesetzt oder zuletzt abgelehnt, niemals Schlüsselwerte oder Verifikation", async () => {
  const secret = "synthetischer-schluessel-859";
  const ctx = await context(`AGY_AUTH=apiKey\nGEMINI_API_KEY=${secret}\n`);
  expect(text(await agyFindings(ctx))).toContain("gesetzt; Gültigkeit nicht geprüft");
  const key = agyAuthCacheKey({ AGY_AUTH: "apiKey", GEMINI_API_KEY: secret, HOME: ctx.home }, ctx.uid);
  expect(recordAgyKeyStatus(key, "rejected", join(ctx.root, "data", "agy-key-status"))).toBe(true);
  for (const output of [await agyFindings(ctx), await modelsStep.status(ctx)]) {
    expect(text(output)).toContain(AGY_KEY_REJECTED);
    expect(text(output)).not.toContain(secret);
  }
  await writeFile(ctx.envPath, channel + `AGY_AUTH=apiKey\nGEMINI_API_KEY=neuer-${secret}\n`);
  expect(text(await agyFindings(ctx))).not.toContain("zuletzt abgelehnt");
});

test("fehlendes Binary und fehlender Schlüssel nennen verschiedene Abhilfen", async () => {
  const ctx = await context("AGY_AUTH=apiKey\n");
  const keyMissing = text(await agyFindings(ctx));
  expect(keyMissing).toContain(AGY_API_KEY_MISSING);
  expect(keyMissing).toContain("Schritt Suche oder Sprache");
  ctx.providers = createProviders({ run: fakeRun(), fetch: ctx.fetch });
  const binaryMissing = text(await agyFindings(ctx));
  expect(binaryMissing).toContain("TYBO_AGY_PATH");
  expect(binaryMissing).toContain("außerhalb von tybo installieren");
});

test.each([
  ["fehlend", { code: 1, stderr: SIGN_IN }],
  ["abgelaufen", { code: 1, stderr: "Error: authentication required. Run 'agy' to log in, then retry.\n" }],
  ["ohne-status", { code: 7, stderr: "synthetisch-unklar" }],
] as const)("Konto %s: Anmeldung über agy models, klare Abhilfe, kein Login durch tybo", async (state, login) => {
  const ctx = await context(account);
  const run = loginRun(login);
  ctx.run = run;
  ctx.providers = createProviders({ run: ctx.run, fetch: ctx.fetch });
  const before = await readFile(ctx.envPath, "utf8");
  const rows = await agyFindings(ctx);
  const found = text(rows);
  const row = rows.find(row => row.label === "agy Anmeldung")!;
  if (state === "ohne-status") expect(row).toMatchObject({ status: "warn", detail: expect.stringContaining("Anmeldung unklar") });
  else expect(row.detail).toContain(AGY_ERROR_TEXT.not_signed_in);
  expect(found).not.toMatch(/ist angemeldet|Tokenrechnung|Gültigkeit geprüft|synthetisch-unklar/);
  const fix = rows.find(row => row.label === "agy Abhilfe")!.detail;
  expect(fix).toContain("im Terminal agy starten");
  expect(fix).toContain("tybo meldet sich nie selbst an");
  // Genau Version und Anmeldeabfrage; nie -p, nie ein Modell-Turn.
  expect(run.calls.map(cmd => cmd[1])).toEqual(["--version", "--log-file"]);
  expect(run.calls.flat()).not.toContain("-p");
  expect(await readFile(ctx.envPath, "utf8")).toBe(before);
  expect(await readdir(join(ctx.home, ".gemini")).catch(() => [])).toEqual([]);
});

test("angemeldet: Adresse nur maskiert, Abgleich mit AGY_ACCOUNT_EMAIL, Modell im Konto", async () => {
  const ctx = await context(account);
  const list = "gemini-4-neon\ngemini-4-carbon\n";
  for (const [email, identity] of [["pilot@example.invalid", "pass"], ["other@example.invalid", "warn"]] as const) {
    ctx.run = loginRun({ code: 0, stdout: list, email });
    ctx.providers = createProviders({ run: ctx.run, fetch: ctx.fetch });
    const rows = await agyFindings(ctx);
    expect(rows.find(row => row.label === "agy Anmeldung")).toMatchObject({ status: "pass", detail: `agy angemeldet als ${email[0]}…@example.invalid.` });
    // Nicht eingestellt: Abweichung ist gelb, nie rot.
    expect(rows.find(row => row.label === "agy Kontoidentität")!.status).toBe(identity);
    expect(rows.find(row => row.label === "agy Modell im Konto")).toMatchObject({ status: "pass" });
    expect(text(rows)).not.toContain(email);
  }
  ctx.run = loginRun({ code: 0, stdout: "nur-unbekannte-modelle\n" });
  ctx.providers = createProviders({ run: ctx.run, fetch: ctx.fetch });
  const rows = await agyFindings(ctx);
  expect(rows.find(row => row.label === "agy Anmeldung")!.detail).toContain("Adresse des Kontos war im Protokoll nicht erkennbar");
  expect(rows.find(row => row.label === "agy Modell im Konto")!.status).toBe("warn");
});

test("Sollwert fehlt, Sperre und unlesbarer Zugangsmerker sind getrennte lokale Befunde", async () => {
  const missing = await context("AGY_AUTH=account\n");
  missing.run = loginRun({ code: 0, email: "pilot@example.invalid" });
  missing.providers = createProviders({ run: missing.run, fetch: missing.fetch });
  expect(text(await agyFindings(missing))).toContain("AGY_ACCOUNT_EMAIL ist nicht gesetzt, kein Abgleich");
  const ctx = await context(account);
  const auth = resolveAgyAuth({ AGY_AUTH: "account", AGY_ACCOUNT_EMAIL: "pilot@example.invalid", HOME: ctx.home }, ctx.uid);
  const directory = join(ctx.root, "data", "agy-access");
  blockAgyBinding(auth, directory);
  expect(text(await agyFindings(ctx))).toContain(AGY_ERROR_TEXT.account_blocked);
  expect(text(await modelsStep.status(ctx))).toContain(AGY_ERROR_TEXT.account_blocked);
  await writeFile(join(directory, `${auth.bindingId}.json`), "defekt");
  expect(text(await agyFindings(ctx))).toContain(AGY_ERROR_TEXT.access_unreadable);
});

test.each(["global", "projekt"])("gespeicherter Anbieter in %s wird nur gelesen, Konflikt und Lesefehler werden gemeldet", async where => {
  const ctx = await context(account);
  const dir = where === "global" ? join(ctx.home, ".gemini", "antigravity-cli") : ctx.root;
  await mkdir(dir, { recursive: true });
  const file = join(dir, "settings.json");
  await writeFile(file, '{"modelProvider":"gemni"}');
  expect(text(await agyFindings(ctx))).toContain(AGY_SETTINGS_CONFLICT);
  expect(await readFile(file, "utf8")).toBe('{"modelProvider":"gemni"}');
  await writeFile(file, "unlesbar");
  expect(text(await agyFindings(ctx))).toContain(AGY_SETTINGS_UNREADABLE);
});

test("defekter Erststarthinweis wird nicht verbraucht oder repariert", async () => {
  const ctx = await context(account);
  const auth = resolveAgyAuth({ AGY_AUTH: "account", AGY_ACCOUNT_EMAIL: "pilot@example.invalid", HOME: ctx.home }, ctx.uid);
  const directory = join(ctx.root, "data", "agy-account-notices");
  await claimFirstAccountNotice(auth.bindingId, undefined, directory);
  const file = join(directory, (await readdir(directory))[0]);
  await writeFile(file, "defekt");
  expect(text(await agyFindings(ctx))).toContain(AGY_NOTICE_STORE_ERROR);
  expect(await readFile(file, "utf8")).toBe("defekt");
});

test("synthetische Identitätsbelege: Abweichung ist kein Login, gleicher Hash ohne Verfahren kein Nachweis", async () => {
  const ctx = await context(account);
  const env = { HOME: ctx.home, AGY_AUTH: "account", AGY_ACCOUNT_EMAIL: "pilot@example.invalid" };
  const options = { uid: ctx.uid, noticeDirectory: join(ctx.root, "data", "agy-account-notices"), accessDirectory: join(ctx.root, "data", "agy-access") };
  const mismatch = getAgyAccessStatus(env, ctx.root, { ...options, evidence: { observation: { method: "automatic", identityHash: agyIdentityHash("other@example.invalid") } } });
  expect(agyIdentityText(mismatch)).toContain("weicht vom lokalen Sollwert ab");
  expect(mismatch.ready).toBe(false);
  const unknown = getAgyAccessStatus(env, ctx.root, { ...options, evidence: { observation: { method: "unverified", identityHash: agyIdentityHash(env.AGY_ACCOUNT_EMAIL) } } });
  // Gleicher Hash ohne belegtes Verfahren bleibt unbekannt; das sperrt den lokalen Start aber nicht mehr.
  expect(unknown.account?.identity).toBe("unknown");
  expect(agyIdentityText(unknown)).toContain("nicht bekannt");
  expect(unknown.ready).toBe(true);
});

test.each(["ungenutzt", "standard", "env", "ersatz", "agent", "topic"])("Exit-Code für %s: nur eingestelltes agy macht den Bericht rot", async selection => {
  const settings = selection === "standard" ? { engine: { default: "agy" } }
    : selection === "ersatz" ? { engine: { backups: [{ engine: "agy" }] } }
      : selection === "agent" ? { agents: { general: { engine: "agy" } } }
        : selection === "topic" ? { engine: { topics: { "web:test": "agy" } } } : {};
  // Kontomodus ohne Anmeldung: rot nur, wenn agy irgendwo eingestellt ist.
  const ctx = await context("GEMINI_API_KEY=synthetischer-suche-schluessel\n" + account + (selection === "env" ? "TYBO_ENGINE=agy\n" : ""), JSON.stringify(settings));
  const report = await collectReport({ ctx, steps: [], specials: engineToolChecks().filter(check => check.id === "motor-agy") });
  expect(reportExitCode(report)).toBe(selection === "ungenutzt" ? 0 : 1);
  for (const label of ["agy Startbereitschaft", "agy Anmeldung"]) {
    expect(report.lines.find(line => line.label === label)!.status).toBe(selection === "ungenutzt" ? "warn" : "fail");
  }
});

test("echte fake CLI im Dienst-PATH: Binary/Version und Start grün, kein Schlüssel am Versionsprozess", async () => {
  const ctx = await context("AGY_AUTH=apiKey\nGEMINI_API_KEY=synthetischer-schluessel-859\n", '{"engine":{"default":"agy"}}');
  const binDir = join(ctx.root, "dienst-bin");
  await mkdir(binDir);
  const binary = join(binDir, "agy");
  await writeFile(binary, '#!/bin/sh\n[ "$#" -eq 1 ] && [ "$1" = "--version" ] || exit 95\n[ -z "$GEMINI_API_KEY" ] || exit 96\nprintf "agy 1.5.18\\n"\n');
  await chmod(binary, 0o700);
  await mkdir(ctx.launchAgentsDir, { recursive: true });
  const plist = join(ctx.launchAgentsDir, `${launchdLabel(BOT_SERVICE)}.plist`);
  await writeFile(plist, `<plist><dict><key>EnvironmentVariables</key><dict><key>PATH</key><string>${binDir}</string></dict></dict></plist>`);
  const calls: string[][] = [];
  ctx.run = async (cmd, options) => { calls.push(cmd); return defaultRun(cmd, options); };
  ctx.providers = createProviders({ run: ctx.run, fetch: ctx.fetch });
  const report = () => collectReport({ ctx, steps: [], specials: engineToolChecks().filter(check => check.id === "motor-agy") });
  const first = await report();
  expect(first.lines.find(line => line.label === "agy Binary/Version")).toMatchObject({ status: "pass" });
  expect(text(first)).toContain("Dienst-PATH: agy 1.5.18");
  expect(first.lines.find(line => line.label === "agy Startbereitschaft")).toMatchObject({ status: "pass" });
  expect(calls).toEqual([["agy", "--version"]]);
  await writeFile(plist, '<plist><dict><key>EnvironmentVariables</key><dict><key>PATH</key><string>/kein-dienstpfad-859</string></dict></dict></plist>');
  const absent = await report();
  expect(absent.lines.find(line => line.label === "agy Binary/Version")).toMatchObject({ status: "fail" });
  expect(text(absent)).toContain("TYBO_AGY_PATH");
  await writeFile(ctx.envPath, channel + `AGY_AUTH=apiKey\nTYBO_AGY_PATH=${binary}\n`);
  expect((await report()).lines.find(line => line.label === "agy Binary/Version")!.status).toBe("pass");
});

test.each(["1.5.17", "1.5.19", "1.5.22", "1.5.18-preview", "defekte-ausgabe"])("separate Installationszeile lehnt Version %s ab", async version => {
  const ctx = await context("AGY_AUTH=apiKey\n", '{"engine":{"default":"agy"}}');
  ctx.providers = createProviders({ run: fakeRun({ "agy --version": { stdout: version } }), fetch: ctx.fetch });
  const rows = await agyFindings(ctx);
  expect(rows.find(row => row.label === "agy Binary/Version")!.status).toBe("fail");
  expect(rows.find(row => row.label === "agy Binary/Version")!.detail).toContain("nicht unterstützte Version");
  expect(rows.find(row => row.label === "agy Startbereitschaft")!.detail).toContain("nicht unterstützte Version");
});

test("account prüft Version und Anmeldung mit demselben Programmpfad, startet aber kein Modell", async () => {
  const ctx = await context(account);
  await writeFile(ctx.envPath, channel + account + "TYBO_AGY_PATH=/attrappe/agy\n");
  const calls: string[][] = [];
  ctx.run = async cmd => {
    calls.push(cmd);
    if (cmd[1] === "--version") return { code: 0, stdout: "agy 1.5.20", stderr: "" };
    return { code: 1, stdout: "", stderr: SIGN_IN };
  };
  ctx.providers = createProviders({ run: ctx.run, fetch: ctx.fetch });
  const rows = await agyFindings(ctx);
  expect(rows.find(row => row.label === "agy Binary/Version")!.detail).toContain("agy 1.5.20 gefunden");
  expect(calls.map(cmd => [cmd[0], cmd[1], cmd.at(-1)])).toEqual([["/attrappe/agy", "--version", "--version"], ["/attrappe/agy", "--log-file", "models"]]);
  const fix = rows.find(row => row.label === "agy Abhilfe")!.detail;
  expect(fix).not.toContain(AGY_INSTALL_FIX);
  expect(fix).toContain("im Terminal agy starten");
  expect(rows.find(row => row.label === "agy Anmeldung")!.detail).toContain(AGY_ERROR_TEXT.not_signed_in);
});
