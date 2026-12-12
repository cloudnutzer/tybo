/**
 * Issue #65, Checkbox 1: Ablauf und Übersicht von `tybo setup` mit
 * simulierten Eingaben. Jeder Fall hat seinen eigenen temporären
 * Projektordner (tests/setup-fixture.ts); Anbieter, launchctl und PM2 sind
 * Attrappen.
 */

import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { parseEnvContent } from "../src/lib/env-file";
import { parseAnswer, parseSelection } from "../src/setup/terminal";
import { DATABASE_FIELDS } from "../src/setup/steps/database";
import { prerequisitesStep } from "../src/setup/steps/prerequisites";
import { backupsOf, cleanup, FAKE, SELF_DB_URL, FULL_ENV, fakeRun, leakedSecrets, makeCtx } from "./setup-fixture";
import { linuxCtx, runWith, scripted } from "./setup-terminal-fixture";

afterAll(cleanup);

describe("Issue #813: Forum-Gruppe aus topics.json im Terminal", () => {
  test.each(["", "TELEGRAM_GROUP_ID=ungueltig\n"])("Enter behält die Topic-Gruppe bei .env-Zusatz %j", async extra => {
    const env = `TELEGRAM_BOT_TOKEN=${FAKE.token}\nTELEGRAM_USER_ID=${FAKE.userId}\n${extra}`;
    const ctx = await makeCtx({ env });
    const topics = JSON.stringify({ [FAKE.groupId]: { "1": "general" } });
    await writeFile(join(ctx.root, "config", "topics.json"), topics);
    const overview = await runWith({ mode: "list" }, ctx, scripted([]));
    expect(overview.code).toBe(0);
    expect(overview.out).toMatch(/Forum-Gruppe \(optional\)\s+erledigt/);
    expect(overview.out).toContain("aus config/topics.json");
    const prompt = scripted([""]);
    const result = await runWith({ mode: "step", step: "gruppe" }, ctx, prompt);
    expect(result.code).toBe(0);
    expect(prompt.asked).toHaveLength(1);
    expect(result.out).toContain("Keine neuen Eingaben, alles bleibt, wie es ist.");
    expect(result.out).not.toContain("Gruppen-ID der Forum-Gruppe fehlt");
    expect(overview.out + result.out).not.toContain(FAKE.groupId);
    expect(ctx.providers.calls.filter(c => c.method === "telegramCheckGroup")).toEqual([{ method: "telegramCheckGroup", args: [FAKE.token, FAKE.groupId] }]);
    expect(await readFile(ctx.envPath, "utf8")).toBe(env);
    expect(await readFile(join(ctx.root, "config", "topics.json"), "utf8")).toBe(topics);
    expect(await backupsOf(ctx)).toEqual([]);
  });
});

describe("Autostart-Text im Terminal", () => {
  test("macOS: Beschreibung und Bestätigung nennen Dienst und Anmeldung", async () => {
    const ctx = await makeCtx({ overrides: { run: fakeRun({ "which bun": { stdout: "/opt/bun/bin/bun" } }) } });
    const result = await runWith({ mode: "step", step: "autostart" }, ctx, scripted(["n"]));
    expect(result.code).toBe(0);
    expect(result.out).toContain("tybo läuft als Dienst und startet nach Abstürzen von selbst.");
    expect(result.out).toContain("Autostart einrichten (launchd)");
    expect(result.out).toContain("und künftig ab deiner Anmeldung an diesem Mac und nach Abstürzen von selbst.");
    expect(result.out).not.toContain("mit dem Rechner");
    expect(result.out).toContain("Nicht gespeichert.");
  });
});

describe("Claude-Pfad im Terminal übernehmen", () => {
  async function localCtx() {
    const ctx = await linuxCtx({ env: "# CLAUDE_PATH=claude\n" });
    const local = join(ctx.home, ".local", "bin", "claude");
    await mkdir(dirname(local), { recursive: true });
    await writeFile(local, "#!/bin/sh\n", { mode: 0o755 });
    ctx.providers.claudeVersion = async path => path === local
      ? { ok: true, message: "Claude CLI 2.1.300" }
      : { ok: false, message: "Claude CLI nicht gefunden.", notFound: true };
    return { ctx, local };
  }

  test.each(["J", ""])("Antwort %s: genau eine Frage, Pfad gespeichert und Schritt erledigt", async answer => {
    const { ctx, local } = await localCtx();
    const prompt = scripted([answer]);
    const result = await runWith({ mode: "step", step: "voraussetzungen" }, ctx, prompt);
    expect(result.code).toBe(0);
    expect(prompt.asked.map(a => a.question)).toEqual(["Claude liegt in ~/.local/bin. Diesen Pfad verwenden? [J/n] "]);
    expect(parseEnvContent(await readFile(ctx.envPath, "utf8")).CLAUDE_PATH).toBe(local);
    expect((await prerequisitesStep.status(ctx)).state).toBe("erledigt");
    expect(result.out).toContain("Voraussetzungen: gespeichert");
    expect(result.out).not.toContain("Zusammenfassung");
  });

  test("Nein: genau eine Frage, nichts geschrieben, Schritt offen und PATH-Abhilfe sichtbar", async () => {
    const { ctx } = await localCtx();
    const before = await readFile(ctx.envPath, "utf8");
    const prompt = scripted(["n"]);
    const result = await runWith({ mode: "step", step: "voraussetzungen" }, ctx, prompt);
    expect(result.code).toBe(0);
    expect(prompt.asked).toHaveLength(1);
    expect(result.out).toContain('$HOME/.local/bin:$PATH');
    expect(await readFile(ctx.envPath, "utf8")).toBe(before);
    expect(await backupsOf(ctx)).toEqual([]);
    expect((await prerequisitesStep.status(ctx)).state).not.toBe("erledigt");
  });

  test("Nochmal prüfen nach Reparatur bietet den lokalen Pfad an", async () => {
    const { ctx, local } = await localCtx();
    const working = ctx.providers.claudeVersion;
    ctx.providers.claudeVersion = async () => ({ ok: false, message: "Claude startet nicht." });
    const prompt = scripted([() => { ctx.providers.claudeVersion = working; return "e"; }, "J"]);
    expect((await runWith({ mode: "step", step: "voraussetzungen" }, ctx, prompt)).code).toBe(0);
    expect(prompt.asked).toHaveLength(2);
    expect(prompt.asked[1].question).toBe("Claude liegt in ~/.local/bin. Diesen Pfad verwenden? [J/n] ");
    expect(parseEnvContent(await readFile(ctx.envPath, "utf8")).CLAUDE_PATH).toBe(local);
  });

  test.each(["im PATH", "konfiguriert", "defekt", "anderer Motor"])("%s: keine Übernahme- oder Speicherfrage", async state => {
    const { ctx, local } = await localCtx();
    if (state === "im PATH") ctx.providers.claudeVersion = async () => ({ ok: true, message: "Claude CLI 2.1.300" });
    if (state === "konfiguriert") await writeFile(ctx.envPath, `CLAUDE_PATH=${local}\n`);
    if (state === "defekt") ctx.providers.claudeVersion = async path => ({ ok: false, message: "Claude startet nicht.", ...(path === local ? {} : { notFound: true }) });
    if (state === "anderer Motor") await writeFile(ctx.settingsPath, JSON.stringify({ engine: { default: "codex" } }));
    const before = await readFile(ctx.envPath, "utf8");
    const prompt = scripted(state === "defekt" ? ["ü"] : []);
    expect((await runWith({ mode: "step", step: "voraussetzungen" }, ctx, prompt)).code).toBe(0);
    expect(prompt.asked.every(a => !a.question.includes("Pfad verwenden") && !a.question.includes("Speichern"))).toBe(true);
    expect(await readFile(ctx.envPath, "utf8")).toBe(before);
    expect(await backupsOf(ctx)).toEqual([]);
  });
});

describe("Kimi K3 im Terminal", () => {
  test.each([["", true], ["n", false]] as const)("neuer OpenRouter-Schlüssel: %s speichert k3=%s nach Erklärung", async (answer, k3) => {
    const ctx = await linuxCtx({ env: "SESSION_MODE=off\n" });
    const prompter = scripted(["", "", "", FAKE.openrouterKey, answer, "", "", "", "", "", "", ""]);
    const result = await runWith({ mode: "step", step: "modelle" }, ctx, prompter);
    expect(result.code).toBe(0);
    expect(prompter.left()).toBe(0);
    expect(result.out).toContain("Erste Stufe ist standardmäßig Kimi K3");
    expect(result.out).toContain("Fireworks");
    expect(result.out).toContain("OpenRouter darf vom Unteranbieter abweichen");
    expect(prompter.asked.map(a => a.question)).toContain("Kimi K3 als erste Ersatzstufe nutzen? [j]: ");
    expect(JSON.parse(await readFile(ctx.settingsPath, "utf8"))).toEqual({ fallback: { k3 } });
    expect(parseEnvContent(await readFile(ctx.envPath, "utf8")).OPENROUTER_API_KEY).toBe(FAKE.openrouterKey);
    expect(parseEnvContent(await readFile(ctx.envPath, "utf8")).FALLBACK_K3).toBeUndefined();
    expect(leakedSecrets(result.out)).toEqual([]);
  });
});

describe("Session-Frage im Terminal", () => {
  test.each([["", "resume"], ["n", "off"]])("bestehende .env ohne Wert: Antwort %s speichert %s erst nach Bestätigung", async (answer, mode) => {
    const before = "# bestehende Installation\nUSER_NAME=Alex\n";
    const ctx = await linuxCtx({ env: before });
    const prompter = scripted(["", "", "", "", "", "", "", "", "", answer, () => {
      expect(parseEnvContent(readFileSync(ctx.envPath, "utf8")).SESSION_MODE).toBeUndefined();
      return "";
    }]);
    const result = await runWith({ mode: "step", step: "modelle" }, ctx, prompter);
    expect(result.code).toBe(0);
    expect(prompter.left()).toBe(0);
    expect(prompter.asked.map(a => a.question)).toContain("Fortlaufende Gespräche je Topic? [j]: ");
    expect(parseEnvContent(await readFile(ctx.envPath, "utf8")).SESSION_MODE).toBe(mode);
    expect(existsSync(ctx.settingsPath)).toBe(false);
  });

  test("Speichern abgelehnt: Vorschlag Ja ändert die bestehende .env nicht", async () => {
    const before = "# bestehende Installation\nUSER_NAME=Alex\n";
    const ctx = await linuxCtx({ env: before });
    const prompter = scripted(["", "", "", "", "", "", "", "", "", "", "n"]);
    expect((await runWith({ mode: "step", step: "modelle" }, ctx, prompter)).code).toBe(0);
    expect(prompter.left()).toBe(0);
    expect(await readFile(ctx.envPath, "utf8")).toBe(before);
    expect(await backupsOf(ctx)).toEqual([]);
  });

  test.each(["resume", "off"])("vorhandenes %s bleibt bei Enter erhalten", async mode => {
    const before = `SESSION_MODE=${mode}\n`;
    const ctx = await linuxCtx({ env: before });
    // Ohne Änderung entfällt die Speicherfrage.
    const prompter = scripted(["", "", "", "", "", "", "", "", "", ""]);
    expect((await runWith({ mode: "step", step: "modelle" }, ctx, prompter)).code).toBe(0);
    expect(prompter.left()).toBe(0);
    expect(await readFile(ctx.envPath, "utf8")).toBe(before);
    expect(await backupsOf(ctx)).toEqual([]);
  });
});

/** Antworten für einen vollständigen Durchlauf auf leerer Konfiguration */
const FULL_RUN = [
  "", // Auswahl nach der Übersicht: nur offene Schritte
  // Telegram (optional seit Issue #228)
  "j",
  FAKE.token,
  FAKE.userId,
  "", // Speichern? (Standard Ja)
  // Forum-Gruppe (optional)
  "n",
  // Datenbank
  "3", // Datenbank: Supabase, Zugangsdaten selbst eintragen (Convex entfällt mit Issue #324)
  SELF_DB_URL,
  FAKE.serviceKey,
  "", // anon-Schlüssel (optional) leer
  "j",
  // Semantische Suche (optional, Issue #166)
  "n",
  // Profil
  "Testperson",
  "Europe/Berlin",
  "", // Beruf leer
  "",
  // Modelle (optional)
  "n",
  // Sprache (optional, Issue #251)
  "n",
  // WebUI (optional)
  "j",
  "j", // einschalten
  FAKE.webPassword,
  "2", // Heimnetz
  "", // Port Standard
  "",
  // Zugang vom Handy (optional, Issue #231)
  "n",
  // Google-Kalender und Gmail (optional, Issue #356)
  "n",
  // Bauordner (optional, Issue #1061)
  "n",
  // Autostart
  "j",
];

describe("tybo setup: Durchlauf", () => {
  test("leere Konfiguration bis zur fertigen .env im temporären Ordner", async () => {
    const ctx = await linuxCtx();
    expect(existsSync(ctx.envPath)).toBe(false);
    const prompter = scripted(FULL_RUN);
    const r = await runWith({ mode: "all" }, ctx, prompter);

    expect(r.code).toBe(0);
    expect(prompter.left()).toBe(0);
    const env = parseEnvContent(await readFile(ctx.envPath, "utf8"));
    expect(env).toMatchObject({
      TELEGRAM_BOT_TOKEN: FAKE.token,
      TELEGRAM_USER_ID: FAKE.userId,
      SUPABASE_URL: SELF_DB_URL,
      SUPABASE_SERVICE_ROLE_KEY: FAKE.serviceKey,
      USER_NAME: "Testperson",
      USER_TIMEZONE: "Europe/Berlin",
      WEB_ENABLED: "true",
      WEB_PASSWORD: FAKE.webPassword,
      WEB_HOST: "0.0.0.0",
    });
    expect(env.TELEGRAM_GROUP_ID).toBeUndefined();
    expect(existsSync(ctx.profilePath)).toBe(true);
    // Autostart nur nach Bestätigung, über die PM2-Attrappe, nie echt
    expect(ctx.run.calls.some(c => c.join(" ").startsWith("pm2 start bun"))).toBe(true);

    // Übersicht vor den Schritten, mit Status
    expect(r.out).toMatch(/1\. Voraussetzungen\s+erledigt/);
    expect(r.out).toMatch(/2\. Telegram \(optional\)\s+fehlt/);
    expect(r.out).toMatch(/3\. Forum-Gruppe \(optional\)\s+fehlt/);
    expect(r.out).toContain("14. Gesamtprüfung");
    expect(r.out.indexOf("14. Gesamtprüfung")).toBeLessThan(r.out.indexOf("Schritt 1 von"));

    // Verbindungstests mit Ergebnis, Gesamtprüfung am Ende
    expect(r.out).toContain("Verbindungstest: bestanden. Verbunden mit @test_bot");
    expect(r.out).toContain("Verbindungstest: bestanden. Supabase erreichbar. Schreibprobe bestanden.");
    expect(r.out).toContain("Alles eingerichtet und erreichbar.");

    // Ende: Zusammenfassung, nächster Schritt, tybo und WebUI-Adresse
    expect(r.out).toContain("Gespeichert: Telegram, Datenbank, Profil, WebUI, Autostart");
    expect(r.out).toContain("Übersprungen: Forum-Gruppe, Semantische Suche, Modelle und Fallback");
    expect(r.out).toContain("Alle Pflichtschritte sind erledigt.");
    expect(r.out).toContain("tybo läuft über den Autostart");
    expect(r.out).toContain("Chat im Terminal mit tybo");
    expect(r.out).toContain("http://127.0.0.1:3100");
    expect(r.out).toContain("http://192.168.1.50:3100");

    // Geheime Felder verdeckt gefragt, nie in der Ausgabe
    const secretQuestions = prompter.asked.filter(a => a.secret).map(a => a.question);
    expect(secretQuestions).toEqual(["Bot-Token: ", "Supabase service_role- oder Secret-Schlüssel: ", "Supabase anon- oder Publishable-Schlüssel (optional): ", "Passwort der WebUI: "]);
    expect(leakedSecrets(r.out)).toEqual([]);
  });

  test("erneuter Lauf überspringt Erledigtes und ändert nichts", async () => {
    const ctx = await linuxCtx();
    await runWith({ mode: "all" }, ctx, scripted(FULL_RUN));
    const before = await readFile(ctx.envPath, "utf8");

    // Nur noch die offenen optionalen Schritte werden angeboten
    const prompter = scripted(["", "n", "n", "n", "n", "n", "n", "n"]);
    const r = await runWith({ mode: "all" }, ctx, prompter);
    expect(r.code).toBe(0);
    expect(prompter.left()).toBe(0);
    expect(prompter.asked.map(a => a.question)).toEqual([
      expect.stringContaining("Erledigte trotzdem bearbeiten?"),
      "Jetzt einrichten? [J/n] ",
      "Jetzt einrichten? [J/n] ",
      "Jetzt einrichten? [J/n] ",
      "Jetzt einrichten? [J/n] ",
      "Jetzt einrichten? [J/n] ",
      "Jetzt einrichten? [J/n] ",
      "Jetzt einrichten? [J/n] ",
    ]);
    expect(r.out).toContain("Schritt 1 von 7: Forum-Gruppe (optional)");
    expect(r.out).toContain("Schritt 2 von 7: Semantische Suche (optional)");
    expect(r.out).toContain("Schritt 3 von 7: Modelle und Fallback (optional)");
    expect(r.out).toContain("Schritt 4 von 7: Sprache (optional)");
    expect(r.out).toContain("Schritt 5 von 7: Zugang vom Handy (optional)");
    expect(r.out).toContain("Schritt 6 von 7: Google-Kalender und Gmail (optional)");
    expect(r.out).toContain("Schritt 7 von 7: Bauordner (optional)");
    expect(r.out).not.toContain("Bot-Token");
    expect(await readFile(ctx.envPath, "utf8")).toBe(before);
    // Gesamtprüfung läuft trotzdem mit den gespeicherten Werten
    expect(r.out).toContain("Alles eingerichtet und erreichbar.");
  });

  test("erledigten Schritt auswählen: wird gezeigt, leere Eingaben behalten die Werte", async () => {
    const ctx = await linuxCtx({ env: FULL_ENV, profile: "# Testperson\n" });
    const before = await readFile(ctx.envPath, "utf8");
    // Auswahl 2 = Telegram; Enter behält Token und Nutzer-ID; offen sind noch Semantische Suche, Sprache, Zugang vom Handy, Google, Bauordner und Autostart (alle abgelehnt)
    const prompter = scripted(["2", "", "", "n", "n", "n", "n", "n", "n"]);
    const r = await runWith({ mode: "all" }, ctx, prompter);
    expect(r.code).toBe(0);
    expect(prompter.left()).toBe(0);
    expect(r.out).toContain("Schritt 1 von 7: Telegram");
    expect(r.out).toContain("Ist gesetzt. Enter behält den bisherigen Wert.");
    expect(r.out).toContain("Keine neuen Eingaben, alles bleibt, wie es ist.");
    // Gesetzte Werte werden nie angezeigt
    expect(r.out).not.toContain(FAKE.userId);
    expect(leakedSecrets(r.out)).toEqual([]);
    expect(await readFile(ctx.envPath, "utf8")).toBe(before);
  });

  test.each(["linux", "darwin"] as const)("%s: übersprungener Pflichtschritt bleibt als offen gemeldet", async platform => {
    const ctx = await linuxCtx({ overrides: { platform } });
    if (platform === "darwin") ctx.run = fakeRun({
      "git --version": { stdout: "git version 2.50.0" },
      "which bun": { stdout: "/opt/bun/bin/bun" },
    });
    const answers = [...FULL_RUN];
    answers[answers.length - 1] = "n"; // Autostart ablehnen
    const r = await runWith({ mode: "all" }, ctx, scripted(answers));
    expect(r.code).toBe(0);
    expect(r.out).toContain("Nicht gespeichert.");
    expect(r.out).toContain("Noch offen (Pflicht): Autostart");
    expect(r.out).toContain(`Zum Ausprobieren starten: cd ${ctx.root} && bun run start`);
    expect(r.out).toContain(platform === "darwin"
      ? "Dauerhaft ab der Anmeldung am Mac starten: tybo setup autostart"
      : "Dauerhaft mit dem Rechner starten: tybo setup autostart");
    if (platform === "darwin") expect(r.out).not.toContain("mit dem Rechner");
    expect(ctx.run.calls.some(c => c[1] === "start")).toBe(false);
  });

  test("WebUI aus: kein Versprechen von Terminal-Chat oder Adresse", async () => {
    const ctx = await linuxCtx();
    const answers = [...FULL_RUN];
    const at = answers.indexOf(FAKE.webPassword);
    // WebUI-Schritt überspringen: statt "j", "j", Passwort, "2", "", "" nur "n"; ohne WebUI kommt der Zugang vom Handy ohne Frage
    answers.splice(at - 2, 7, "n");
    const r = await runWith({ mode: "all" }, ctx, scripted(answers));
    expect(r.code).toBe(0);
    expect(r.out).toContain("WebUI ist aus.");
    expect(r.out).toContain("Ohne WebUI gibt es keinen Zugang vom Handy: übersprungen.");
    // Keine WebUI-Adresse (der Hilfetext der Supabase-Adresse nennt http://127.0.0.1 ohne Port)
    expect(r.out).not.toContain("http://127.0.0.1:");
    expect(r.out).not.toContain("Chat im Terminal mit tybo");
  });
});

/** Issue #228: Durchlauf ohne Telegram, nur mit WebUI */
const WEB_ONLY_RUN = [
  "", // Auswahl: nur offene Schritte
  "n", // Telegram: Jetzt einrichten? nein
  // WebUI kommt als nächster Schritt
  "j",
  "j", // einschalten
  FAKE.webPassword,
  "1", // Nur dieser Rechner
  "", // Port Standard
  "", // Speichern
  // Forum-Gruppe: ohne Telegram ohne Frage übersprungen
  // Datenbank
  "3", // Datenbank: Supabase, Zugangsdaten selbst eintragen (Convex entfällt mit Issue #324)
  SELF_DB_URL,
  FAKE.serviceKey,
  "", // anon-Schlüssel (optional) leer
  "j",
  "n", // Semantische Suche
  "Testperson",
  "Europe/Berlin",
  "",
  "",
  "n", // Modelle
  "n", // Sprache (Issue #251)
  "n", // Zugang vom Handy (Issue #231)
  "n", // Google-Kalender und Gmail (Issue #356)
  "n", // Bauordner (Issue #1061)
  "j", // Autostart
];

describe("Issue #228: tybo setup ohne Telegram", () => {
  test("Telegram übersprungen, WebUI eingerichtet: fertig, WebUI als nächster Schritt, Gruppe ohne Frage übersprungen", async () => {
    const ctx = await linuxCtx();
    const prompter = scripted(WEB_ONLY_RUN);
    const r = await runWith({ mode: "all" }, ctx, prompter);
    expect(r.code).toBe(0);
    expect(prompter.left()).toBe(0);
    const env = parseEnvContent(await readFile(ctx.envPath, "utf8"));
    expect(env.TELEGRAM_BOT_TOKEN).toBeUndefined();
    expect(env.WEB_ENABLED).toBe("true");
    // Die WebUI kommt direkt nach Telegram, vor Forum-Gruppe und Datenbank
    expect(r.out).toContain("Ohne Telegram brauchst du die WebUI, sonst erreicht dich tybo nirgends. Sie kommt als nächster Schritt.");
    expect(r.out).toContain("Schritt 2 von 12: WebUI (optional)");
    expect(r.out).toContain("Ohne Telegram gibt es keine Forum-Gruppe: übersprungen.");
    expect(r.out.indexOf("WebUI (optional)")).toBeLessThan(r.out.indexOf("Forum-Gruppe (optional)\n"));
    expect(r.out).toContain("Alle Pflichtschritte sind erledigt.");
    expect(r.out).not.toContain("Noch offen");
    // Endtext passend zum Kanal: WebUI, kein Telegram-Satz
    expect(r.out).toContain("tybo läuft über den Autostart. Öffne die WebUI unter http://127.0.0.1:3100.");
    expect(r.out).not.toContain("Schreib deinem Bot in Telegram");
    expect(ctx.providers.calls.filter(c => c.method.startsWith("telegram"))).toEqual([]);
    expect(leakedSecrets(r.out)).toEqual([]);
  });

  test("Telegram und WebUI übersprungen: WebUI nur nach Rückfrage mit dem Kanal-Satz, danach offen", async () => {
    const ctx = await linuxCtx();
    const answers = [...WEB_ONLY_RUN];
    // WebUI: nein, dann „Trotzdem überspringen?“ ja
    answers.splice(2, 6, "n", "j");
    answers.splice(answers.length - 4, 1); // ohne WebUI kommt der Zugang vom Handy ohne Frage
    answers[answers.length - 1] = "n"; // Autostart ablehnen
    const prompter = scripted(answers);
    const r = await runWith({ mode: "all" }, ctx, prompter);
    expect(r.code).toBe(0);
    expect(prompter.left()).toBe(0);
    expect(prompter.asked.map(a => a.question)).toContain("Trotzdem überspringen? [j/N] ");
    expect(r.out).toContain("Noch offen: Richte Telegram oder die WebUI ein, sonst erreicht dich tybo nirgends.");
    expect(r.out).not.toContain("Noch offen (Pflicht): Telegram");
    expect(r.out).not.toContain("Alle Pflichtschritte sind erledigt.");
    expect(r.out).toContain("Erst fertig einrichten: tybo setup (oder einzeln: tybo setup telegram, tybo setup webui)");
  });

  test("Rückfrage verneint: die WebUI wird doch eingerichtet", async () => {
    const ctx = await linuxCtx();
    const answers = [...WEB_ONLY_RUN];
    // WebUI: nein, dann „Trotzdem überspringen?“ Enter (nein), danach die Felder wie sonst
    answers.splice(2, 1, "n", "");
    const prompter = scripted(answers);
    const r = await runWith({ mode: "all" }, ctx, prompter);
    expect(r.code).toBe(0);
    expect(prompter.left()).toBe(0);
    expect(parseEnvContent(await readFile(ctx.envPath, "utf8")).WEB_ENABLED).toBe("true");
    expect(r.out).toContain("Alle Pflichtschritte sind erledigt.");
  });

  test("Telegram halb eingerichtet und übersprungen: offen, auch mit WebUI", async () => {
    const env = FULL_ENV.split("\n").filter(l => !l.startsWith("TELEGRAM_USER_ID=")).join("\n");
    const ctx = await linuxCtx({ env, profile: "# Testperson\n" });
    // Auswahl Enter, Telegram nein, Semantische Suche nein, Sprache nein, Zugang vom Handy nein, Google nein, Bauordner nein, Autostart nein
    const prompter = scripted(["", "n", "n", "n", "n", "n", "n", "n"]);
    const r = await runWith({ mode: "all" }, ctx, prompter);
    expect(r.code).toBe(0);
    expect(prompter.left()).toBe(0);
    expect(r.out).toMatch(/2\. Telegram \(optional\)\s+teilweise/);
    expect(r.out).toContain("Noch offen: Telegram halb eingerichtet: TELEGRAM_BOT_TOKEN ist gesetzt, TELEGRAM_USER_ID fehlt. Beide Werte setzen oder beide entfernen.");
    // Mit gültiger WebUI kein Zwang zur WebUI, aber auch kein „fertig“
    expect(r.out).not.toContain("Sie kommt als nächster Schritt.");
    expect(r.out).not.toContain("Alle Pflichtschritte sind erledigt.");
  });

  test("Endtext mit Telegram und WebUI: beides", async () => {
    const ctx = await linuxCtx();
    const r = await runWith({ mode: "all" }, ctx, scripted(FULL_RUN));
    expect(r.out).toContain("tybo läuft über den Autostart. Schreib deinem Bot in Telegram oder öffne die WebUI unter http://127.0.0.1:3100.");
  });
});

describe("Gesamtprüfung schlägt fehl", () => {
  /** Anderes, gültig aussehendes Token; das aus FULL_ENV lehnt Telegram ab */
  const NEW_TOKEN = "987654321:AANeuesTokenFuerTestsOnly_abcdefghijk";

  async function staleTokenCtx() {
    const ctx = await linuxCtx({ env: FULL_ENV, profile: "# Testperson\n" });
    const getMe = ctx.providers.telegramGetMe;
    ctx.providers.telegramGetMe = async token =>
      token === FAKE.token ? { ok: false, message: "Telegram kennt dieses Token nicht." } : getMe(token);
    return ctx;
  }

  test("Durchlauf: gespeichertes Token ungültig, erneut eingeben, danach bestanden", async () => {
    const ctx = await staleTokenCtx();
    // Auswahl Enter, Semantische Suche, Sprache, Zugang vom Handy, Google, Bauordner und Autostart ablehnen, dann Telegram erneut: neues Token, Nutzer-ID behalten, speichern
    const prompter = scripted(["", "n", "n", "n", "n", "n", "n", "e", NEW_TOKEN, "", ""]);
    const r = await runWith({ mode: "all" }, ctx, prompter);
    expect(r.code).toBe(0);
    expect(prompter.left()).toBe(0);
    expect(r.out).toContain("Fehlgeschlagen: Telegram.");
    expect(r.out).toContain("Telegram: Prüfung mit den gespeicherten Werten fehlgeschlagen.");
    expect(prompter.asked.map(a => a.question)).toContain("Telegram erneut eingeben [E] oder überspringen [ü]? ");
    expect(parseEnvContent(await readFile(ctx.envPath, "utf8")).TELEGRAM_BOT_TOKEN).toBe(NEW_TOKEN);
    // Zweite Prüfung bestanden: keine Fehlermeldung in der Zusammenfassung
    expect(r.out).toContain("Gespeichert: Telegram");
    expect(r.out).not.toContain("Gesamtprüfung fehlgeschlagen");
    expect(leakedSecrets(r.out)).toEqual([]);
  });

  test("Durchlauf: ungültiges Token übersprungen, Fehler steht in der Zusammenfassung", async () => {
    const ctx = await staleTokenCtx();
    const before = await readFile(ctx.envPath, "utf8");
    // Auswahl Enter, Semantische Suche, Sprache, Zugang vom Handy, Google, Bauordner und Autostart ablehnen, dann Telegram überspringen
    const prompter = scripted(["", "n", "n", "n", "n", "n", "n", "ü"]);
    const r = await runWith({ mode: "all" }, ctx, prompter);
    expect(r.code).toBe(0);
    expect(prompter.left()).toBe(0);
    const summary = r.out.slice(r.out.lastIndexOf("Zusammenfassung"));
    expect(summary).toContain("Gesamtprüfung fehlgeschlagen: Telegram");
    expect(summary).toContain("Erst die fehlgeschlagene Prüfung beheben: tybo setup telegram");
    expect(summary).not.toContain("Schreib deinem Bot");
    expect(await readFile(ctx.envPath, "utf8")).toBe(before);
    expect(leakedSecrets(r.out)).toEqual([]);
  });

  test("setup pruefung: fehlgeschlagener Schritt wird angeboten und bleibt gemeldet, wenn übersprungen", async () => {
    const ctx = await staleTokenCtx();
    const prompter = scripted(["ü"]);
    const r = await runWith({ mode: "step", step: "pruefung" }, ctx, prompter);
    expect(r.code).toBe(0);
    expect(prompter.left()).toBe(0);
    expect(prompter.asked[0].question).toBe("Telegram erneut eingeben [E] oder überspringen [ü]? ");
    expect(r.out).toContain("Gesamtprüfung fehlgeschlagen: Telegram. Beheben mit: tybo setup telegram");
  });

  test("setup pruefung: erneut eingeben repariert und prüft nochmal", async () => {
    const ctx = await staleTokenCtx();
    const prompter = scripted(["e", NEW_TOKEN, "", ""]);
    const r = await runWith({ mode: "step", step: "pruefung" }, ctx, prompter);
    expect(r.code).toBe(0);
    expect(prompter.left()).toBe(0);
    expect(parseEnvContent(await readFile(ctx.envPath, "utf8")).TELEGRAM_BOT_TOKEN).toBe(NEW_TOKEN);
    expect(r.out.match(/Prüfe alle eingerichteten Schritte/g)).toHaveLength(2);
    expect(r.out).not.toContain("Gesamtprüfung fehlgeschlagen");
  });
});

describe("Eingaben deuten", () => {
  test("Auswahl nach Nummer oder Wert, ungültig ist undefined", () => {
    const backend = DATABASE_FIELDS.find(f => f.name === "DB_BACKEND")!;
    expect(parseAnswer(backend, "1")).toBe("supabase-cloud");
    expect(parseAnswer(backend, "2")).toBe("supabase-lokal");
    expect(parseAnswer(backend, "3")).toBe("supabase");
    // Convex gibt es seit Issue #324 nicht mehr: weder als Nummer noch als Wert
    expect(parseAnswer(backend, "Convex")).toBeUndefined();
    expect(parseAnswer(backend, "convex")).toBeUndefined();
    expect(parseAnswer(backend, "4")).toBeUndefined();
    expect(parseAnswer(backend, " ")).toBe("");
  });

  test("Schrittauswahl: Nummern und Namen, Unbekanntes ist null", () => {
    expect(parseSelection("")).toEqual([]);
    expect(parseSelection("2, 6 telegram")).toEqual(["telegram", "profil"]);
    expect(parseSelection("5 suche")).toEqual(["suche"]);
    expect(parseSelection("11 google")).toEqual(["google"]);
    expect(parseSelection("12 bauordner")).toEqual(["bauordner"]);
    expect(parseSelection("14")).toBeNull();
    expect(parseSelection("quatsch")).toBeNull();
  });
});
