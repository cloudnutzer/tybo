/**
 * Issue #66, Checkbox 4: Oberfläche des Einrichtungsmodus ohne Browser.
 * setup.js und setup-code.js laufen gegen eine DOM-Attrappe; setup.js spricht
 * über HTTP mit dem echten Einrichtungs-Server im temporären Projekt
 * (Anbieter und Befehle sind Attrappen). Geprüft wird jeder erzeugte Knoten:
 * Text, Attribute und value; nie innerHTML.
 */

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { parseEnvContent } from "../src/lib/env-file";
import { REPO_LINK_FIX } from "../src/setup/steps/prerequisites";
import { cleanup, FAKE, FULL_ENV, SECRETS, makeCtx, backupsOf } from "./setup-fixture";
import { CODE, login, PROFILE, startSetup, type Started, type TestCtx } from "./setup-web-fixture";
import { TYBO_BRAND } from "./brand-fixture";
import { linuxCtx } from "./systemd-fixture";

const publicDir = resolve(import.meta.dir, "..", "src", "setup", "public");
const setupSource = await readFile(resolve(publicDir, "setup.js"), "utf8");
const codeSource = await readFile(resolve(publicDir, "setup-code.js"), "utf8");

interface Node {
  tagName: string;
  children: Node[];
  attributes: Record<string, string>;
  [key: string]: any;
}

let htmlWrites: string[] = [];
let created: Node[] = [];
const elements: Record<string, Node> = {};

function node(tag = "div"): Node {
  const n: Node = {
    tagName: tag.toUpperCase(),
    children: [],
    attributes: {},
    className: "",
    textContent: "",
    hidden: false,
    disabled: false,
    checked: false,
    value: "",
    type: "",
    id: "",
    focused: 0,
    appendChild(child: Node) {
      this.children.push(child);
      return child;
    },
    replaceChildren(...list: Node[]) {
      this.children = list;
    },
    setAttribute(name: string, value: string) { this.attributes[name] = String(value); },
    getAttribute(name: string) { return this.attributes[name] ?? null; },
    listeners: {} as Record<string, ((e: any) => unknown)[]>,
    addEventListener(type: string, fn: (e: any) => unknown) { (this.listeners[type] ??= []).push(fn); },
    async dispatch(type: string, event: any = {}) {
      for (const fn of this.listeners[type] ?? []) await fn({ preventDefault() {}, ...event });
    },
    focus() { this.focused++; },
    select() {},
  };
  Object.defineProperty(n, "innerHTML", { set(v: string) { htmlWrites.push(v); }, get() { return ""; } });
  created.push(n);
  return n;
}

const doc = {
  getElementById(id: string) { return (elements[id] ??= node()); },
  createElement(tag: string) { return node(tag); },
  createTextNode(text: string) { const t = node("#text"); t.textContent = text; return t; },
};

function all(root: Node | undefined): Node[] {
  if (!root) return [];
  return [root, ...root.children.flatMap(c => all(c))];
}

function reset() {
  htmlWrites = [];
  created = [];
  for (const k of Object.keys(elements)) delete elements[k];
}

/** Offene Anfragen an den Einrichtungs-Server (api in openApp) */
let inflight = 0;

/**
 * Wartet, bis die Oberfläche fertig ist: mindestens fünf kurze Runden und
 * danach, bis keine Anfrage mehr läuft. „Weiter“ ruft open() ohne await auf;
 * eine feste Wartezeit reichte im vollen bun run check nicht immer für den
 * HTTP-Umlauf (Schritt blieb stehen).
 */
async function settle() {
  const deadline = Date.now() + 10_000;
  for (let quiet = 0, i = 0; i < 5 || quiet < 3; i++) {
    await Bun.sleep(5);
    quiet = inflight === 0 ? quiet + 1 : 0;
    if (Date.now() > deadline) throw new Error(`settle: ${inflight} Anfrage(n) offen nach 10 s`);
  }
}

const running: Started[] = [];
afterEach(async () => {
  for (const s of running.splice(0)) await s.server.stop();
});
afterAll(cleanup);

interface Sent { method: string; path: string; body: any }

async function openApp(options: { env?: string; profile?: string; ctx?: TestCtx; location?: { port: string } } = {}) {
  reset();
  const s = await startSetup(options);
  running.push(s);
  const cookie = await login(s);
  const sent: Sent[] = [];
  const navigations: string[] = [];
  let loggedOut = false;
  const api = async (method: string, path: string, body?: unknown) => {
    sent.push({ method, path, body });
    inflight++;
    try {
      const res = await fetch(`${s.base}${path}`, {
        method,
        headers: { "Content-Type": "application/json", Origin: s.origin, Cookie: loggedOut ? "" : cookie },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: res.status, ok: res.ok, data: await res.json().catch(() => null) };
    } finally {
      inflight--;
    }
  };
  const view = new Function("document", "window", `${setupSource}\nreturn createSetupView;`)(doc, { TYBO_BRAND, location: options.location })({
    api,
    navigate: (path: string) => navigations.push(path),
    scrollTop: () => {},
  });
  await view.start();
  await settle();

  const panel = () => elements["setup-panel"];
  const nav = () => elements["setup-steps"];
  const panelNodes = () => all(panel());
  const stepButtons = () => all(nav()).filter(n => n.tagName === "BUTTON");
  const button = (action: string) => panelNodes().find(n => n.tagName === "BUTTON" && n.attributes["data-action"] === action);
  const field = (name: string) => panelNodes().find(n => n.attributes["data-field"] === name);
  const input = (name: string) => panelNodes().find(n => n.id === `field-${name}`);
  const text = () => panelNodes().map(n => n.textContent).filter(Boolean).join("\n");
  const click = async (action: string) => {
    const b = button(action);
    if (!b) throw new Error(`Knopf ${action} fehlt`);
    await b.dispatch("click");
    await settle();
  };
  const openStep = async (id: string) => {
    await stepButtons().find(b => b.attributes["data-step"] === id)!.dispatch("click");
    await settle();
  };
  return { s, view, sent, navigations, panel, panelNodes, nav, stepButtons, button, field, input, text, click, openStep, logout: () => (loggedOut = true) };
}

/** Geheimnis irgendwo in erzeugten Knoten (Text, Attribute, value), außer in erlaubten Eingabefeldern */
function leaks(allowedInputs: Node[] = []): string[] {
  const found: string[] = [];
  for (const n of created) {
    const values = [n.textContent, ...Object.values(n.attributes)];
    if (!allowedInputs.includes(n)) values.push(n.value);
    for (const secret of [...SECRETS, FAKE.userId]) if (values.some(v => typeof v === "string" && v.includes(secret))) found.push(secret);
  }
  return found;
}

test("agy: neue Solladresse zeigt nach Bestätigung derselben Bindung erneut das unbestätigte Risikofeld", async () => {
  const ctx = await makeCtx({ env: "GEMINI_API_KEY=synthetischer-key-859\n", overrides: { uid: 4242 } });
  const app = await openApp({ ctx }); await app.openStep("modelle");
  app.input("AGY_AUTH")!.value = "account";
  await app.input("AGY_AUTH")!.dispatch("change"); await settle();
  const links = all(app.field("AGY_ACCOUNT_CONSENT")).filter(n => n.tagName === "A");
  expect(links.map(n => [n.textContent, n.href, n.rel])).toEqual([
    ["FAQ", "https://antigravity.google/docs/faq/", "noopener noreferrer"],
    ["Bedingungen", "https://antigravity.google/terms", "noopener noreferrer"],
  ]);
  app.input("AGY_ACCOUNT_EMAIL")!.value = "pilot@example.invalid";
  await app.input("AGY_ACCOUNT_EMAIL")!.dispatch("change"); await settle();
  app.input("AGY_ACCOUNT_CONSENT")!.checked = true;
  await app.click("apply");
  expect(app.field("AGY_ACCOUNT_CONSENT")!.hidden).toBe(true);
  const before = await readFile(ctx.envPath, "utf8");
  app.input("AGY_ACCOUNT_EMAIL")!.value = "other@example.invalid";
  await app.input("AGY_ACCOUNT_EMAIL")!.dispatch("input");
  await app.input("AGY_ACCOUNT_EMAIL")!.dispatch("change"); await settle();
  expect(app.field("AGY_ACCOUNT_CONSENT")!.hidden).toBe(false);
  expect(app.input("AGY_ACCOUNT_CONSENT")!.checked).toBe(false);
  expect(app.sent.filter(s => s.path.endsWith("/view")).at(-1)!.body.values).toMatchObject({ AGY_ACCOUNT_EMAIL: "other@example.invalid" });
  await app.click("apply");
  expect(app.text()).toContain("Bitte bestätigen, dass du den Kontomodus nur für deinen eigenen tybo nutzt");
  expect(await readFile(ctx.envPath, "utf8")).toBe(before);
  app.input("AGY_ACCOUNT_CONSENT")!.checked = true;
  await app.click("apply");
  expect(app.field("AGY_ACCOUNT_CONSENT")!.hidden).toBe(true);
  expect(await readFile(ctx.envPath, "utf8")).toContain("AGY_ACCOUNT_EMAIL=other@example.invalid");
});

describe("Aufbau", () => {
  test("links alle Schritte mit Status, rechts der erste offene Pflichtschritt", async () => {
    const app = await openApp({ env: "" });
    const buttons = app.stepButtons();
    expect(buttons.map(b => b.attributes["data-step"])).toEqual([
      "voraussetzungen", "telegram", "gruppe", "datenbank", "suche", "profil", "modelle", "sprache", "webui", "zugang", "google", "bauordner", "autostart", "pruefung",
    ]);
    expect(buttons[0].attributes["data-state"]).toBe("erledigt");
    expect(buttons[1].attributes["data-state"]).toBe("fehlt");
    expect(all(buttons[2]).map(n => n.textContent)).toContain("fehlt, optional");
    expect(buttons.filter(b => b.attributes["aria-current"] === "step").map(b => b.attributes["data-step"])).toEqual(["telegram"]);
    expect(app.view.state().current).toBe("telegram");
    expect(app.text()).toContain("Schritt 2 von 14");
    expect(app.text()).toContain("Noch kein Telegram-Bot eingerichtet.");
    expect(htmlWrites).toEqual([]);
  });

  test("Issue #305: Git-Hinweis ohne Verbindung zum Repo erscheint samt Abhilfe, obwohl der Eintrag ok ist", async () => {
    // Testordner ohne .git: wie ein ZIP-Download
    const app = await openApp({ env: "" });
    await app.openStep("voraussetzungen");
    const git = app.panelNodes().find(n => n.tagName === "LI" && all(n).some(c => c.textContent === "Git: "))!;
    expect(git.attributes["data-ok"]).toBe("true");
    const texts = all(git).map(n => n.textContent);
    expect(texts.join(" ")).toContain("kein Git-Ordner (etwa ein ZIP-Download)");
    expect(texts).toContain("So geht's: ");
    expect(texts).toContain(REPO_LINK_FIX);
    expect(app.stepButtons()[0].attributes["data-state"]).toBe("erledigt");
  });

  test("Felder mit Hilfetext und Link; geheime Felder verdeckt, nie vorausgefüllt, auch wenn gesetzt", async () => {
    const app = await openApp({ env: FULL_ENV, profile: PROFILE });
    await app.openStep("telegram");
    const token = app.input("TELEGRAM_BOT_TOKEN")!;
    expect(token.type).toBe("password");
    expect(token.attributes.autocomplete).toBe("new-password");
    expect(token.value).toBe("");
    expect(token.attributes.placeholder).toBe("Gesetzt. Leer lassen, um den Wert zu behalten.");
    const userId = app.input("TELEGRAM_USER_ID")!;
    expect(userId.type).toBe("text");
    expect(userId.value).toBe("");
    expect(app.text()).toContain("@userinfobot anschreiben");
    const link = all(app.field("TELEGRAM_BOT_TOKEN")).find(n => n.tagName === "A")!;
    expect(link.href).toBe("https://t.me/BotFather");
    expect(link.rel).toBe("noopener noreferrer");
    expect(all(app.field("TELEGRAM_BOT_TOKEN")).map(n => n.textContent)).toContain("gesetzt");
    expect(app.button("apply")!.textContent).toBe("Speichern");
    expect(app.button("test")!.textContent).toBe("Testen");
    for (const id of ["voraussetzungen", "gruppe", "datenbank", "suche", "profil", "modelle", "webui", "autostart", "pruefung"]) await app.openStep(id);
    expect(leaks()).toEqual([]);
    expect(htmlWrites).toEqual([]);
  });
});

describe("Testen und Speichern", () => {
  test("Claude-Pfad: erst nach lauffähigem Fund ein Knopf, Zustimmung ohne Pfadangabe, danach reine Prüfung", async () => {
    const ctx = await makeCtx({ env: "# bleibt\n" });
    const local = join(ctx.home, ".local", "bin", "claude");
    let working = false;
    ctx.providers.claudeVersion = async path => path === local && working
      ? { ok: true, message: "Claude CLI 2.1.300" }
      : { ok: false, message: "Claude CLI nicht gefunden.", notFound: true };
    const app = await openApp({ ctx });
    expect(app.view.state().current).toBe("voraussetzungen");
    expect(app.button("apply")).toBeUndefined();
    await mkdir(dirname(local), { recursive: true });
    await writeFile(local, "#!/bin/sh\n", { mode: 0o755 });
    working = true;
    await app.click("test");
    expect(app.button("apply")?.textContent).toBe("Pfad verwenden");
    expect(app.text()).toContain("Claude liegt in ~/.local/bin. Diesen Pfad verwenden?");
    expect(await readFile(ctx.envPath, "utf8")).toBe("# bleibt\n");
    await app.click("next");
    expect(await backupsOf(ctx)).toEqual([]);
    await app.openStep("voraussetzungen");
    await app.click("apply");
    expect(app.sent.find(s => s.path.endsWith("voraussetzungen/apply"))?.body).toEqual({ values: { useLocalClaude: "true" } });
    expect(parseEnvContent(await readFile(ctx.envPath, "utf8")).CLAUDE_PATH).toBe(local);
    expect(app.stepButtons()[0].attributes["data-state"]).toBe("erledigt");
    expect(app.button("apply")).toBeUndefined();
    expect(app.text()).toContain("~/.local/bin/claude");
    expect(app.text()).not.toContain(ctx.home);
    expect(leaks()).toEqual([]);
  });

  test("Voraussetzungen im Normalfall: nur Testen, kein Speichern", async () => {
    const app = await openApp();
    await app.openStep("voraussetzungen");
    expect(app.button("apply")).toBeUndefined();
    expect(app.button("test")?.textContent).toBe("Testen");
  });

  test("Telegram: Testen zeigt das Ergebnis, Speichern schreibt die .env und markiert den Schritt", async () => {
    const app = await openApp({ env: "" });
    app.input("TELEGRAM_BOT_TOKEN")!.value = FAKE.token;
    app.input("TELEGRAM_USER_ID")!.value = FAKE.userId;
    const typed = [app.input("TELEGRAM_BOT_TOKEN")!, app.input("TELEGRAM_USER_ID")!];

    await app.click("test");
    expect(app.text()).toContain("Verbunden mit @test_bot. Testnachricht verschickt.");
    expect(app.sent.at(-1)).toEqual({ method: "POST", path: "/api/setup/steps/telegram/test", body: { values: { TELEGRAM_BOT_TOKEN: FAKE.token, TELEGRAM_USER_ID: FAKE.userId } } });

    await app.click("apply");
    const env = parseEnvContent(await readFile(app.s.ctx.envPath, "utf8"));
    expect(env.TELEGRAM_BOT_TOKEN).toBe(FAKE.token);
    expect(app.text()).toContain("Gespeichert.");
    expect(app.text()).toContain("Token und Nutzer-ID sind gesetzt.");
    expect(app.stepButtons().find(b => b.attributes["data-step"] === "telegram")!.attributes["data-state"]).toBe("erledigt");
    // Neu aufgebaut: Felder wieder leer, nur „gesetzt“
    expect(app.input("TELEGRAM_BOT_TOKEN")!.value).toBe("");
    expect(leaks(typed)).toEqual([]);
  });

  test("Fehler beim Speichern: Meldung ohne Wert, Eingaben bleiben stehen", async () => {
    const app = await openApp({ env: "" });
    app.input("TELEGRAM_BOT_TOKEN")!.value = "kein-token-geheim";
    await app.click("apply");
    expect(app.text()).toContain("Bot-Token hat nicht das erwartete Format");
    expect(app.text()).not.toContain("kein-token-geheim");
    expect(app.input("TELEGRAM_BOT_TOKEN")!.value).toBe("kein-token-geheim");
  });

  test("Weiter öffnet den nächsten Schritt", async () => {
    const app = await openApp({ env: FULL_ENV, profile: PROFILE });
    await app.openStep("telegram");
    await app.click("next");
    expect(app.view.state().current).toBe("gruppe");
    expect(app.text()).toContain("optional");
  });

  test("Issue #228: Weiter bei Telegram ohne WebUI öffnet die WebUI, danach die übrigen Schritte (ohne Forum-Gruppe)", async () => {
    const app = await openApp({ env: "" });
    expect(app.view.state().current).toBe("telegram");
    await app.click("next");
    expect(app.view.state().current).toBe("webui");
    await app.click("next");
    // Zurück zu den ausgelassenen offenen Schritten, nicht direkt zum Autostart
    expect(app.view.state().current).toBe("datenbank");
    const order: string[] = [];
    // Acht Schritte bis zur Gesamtprüfung, seit Issue #1061 mit dem Bauordner
    for (let i = 0; i < 8 && app.button("next"); i++) {
      await app.click("next");
      order.push(app.view.state().current);
    }
    expect(order).toEqual(["suche", "profil", "modelle", "sprache", "google", "bauordner", "autostart", "pruefung"]);
  });

  test("Issue #231: nach der WebUI kommt der Zugang vom Handy, ohne WebUI wird er übersprungen", async () => {
    const on = await openApp({ env: `WEB_ENABLED=true\nWEB_PASSWORD=${FAKE.webPassword}\n` });
    await on.openStep("webui");
    await on.click("next");
    expect(on.view.state().current).toBe("zugang");
    expect(on.text()).toContain("Tailscale, privates Netz nur für deine Geräte (empfohlen)");
    const off = await openApp({ env: FULL_ENV.replace("WEB_ENABLED=true", "WEB_ENABLED=false"), profile: PROFILE });
    await off.openStep("webui");
    await off.click("next");
    // Ohne WebUI direkt zum nächsten offenen Schritt (seit Issue #356 Google)
    expect(off.view.state().current).toBe("google");
  });

  test("Issue #228: WebUI schon eingerichtet: Weiter bei Telegram geht normal weiter", async () => {
    const app = await openApp({ env: `WEB_ENABLED=true\nWEB_PASSWORD=${FAKE.webPassword}\n` });
    // Kanal bereit: erster offener Pflichtschritt, nicht Telegram
    expect(app.view.state().current).toBe("datenbank");
    await app.openStep("telegram");
    await app.click("next");
    expect(app.view.state().current).toBe("datenbank");
  });

  test("Sichtbarkeit: Auswahl der Datenbank blendet Felder um; geheime Felder gehen nur als Name hin", async () => {
    const app = await openApp({ env: "" });
    await app.openStep("datenbank");
    // Convex-Felder gibt es seit Issue #324 nicht mehr
    expect(app.field("CONVEX_URL")).toBeFalsy();
    expect(app.field("SUPABASE_URL")!.hidden).toBe(true);
    const select = app.input("DB_BACKEND")!;
    expect(select.tagName).toBe("SELECT");
    select.value = "supabase";
    app.input("SUPABASE_SERVICE_ROLE_KEY")!.value = FAKE.serviceKey;
    await select.dispatch("change");
    await settle();
    expect(app.field("SUPABASE_URL")!.hidden).toBe(false);
    expect(app.field("SUPABASE_SERVICE_ROLE_KEY")!.hidden).toBe(false);
    const viewCall = app.sent.find(r => r.path.endsWith("/view"))!;
    // Seit Issue #163 hat der Schritt einen Ablauf: Text geht mit, geheime Felder nur als Name in present
    expect(viewCall.body).toEqual({
      values: { DB_BACKEND: "supabase", SUPABASE_PROJECT_NAME: "tybo", SUPABASE_REGION: "eu-central-1" },
      present: ["SUPABASE_SERVICE_ROLE_KEY"],
    });
    expect(JSON.stringify(viewCall.body)).not.toContain(FAKE.serviceKey);
  });

  test("OpenRouter-Eingabe zeigt K3-Frage ohne Schlüsselwert in view; Nein bleibt gespeichert", async () => {
    const app = await openApp({ env: "SESSION_MODE=off\n" });
    await app.openStep("modelle");
    expect(app.field("FALLBACK_K3")!.hidden).toBe(true);
    const key = app.input("OPENROUTER_API_KEY")!;
    key.value = FAKE.openrouterKey;
    await key.dispatch("change");
    await settle();
    expect(app.field("FALLBACK_K3")!.hidden).toBe(false);
    expect(app.input("FALLBACK_K3")!.value).toBe("true");
    const views = app.sent.filter(r => r.path.endsWith("/view"));
    expect(views.at(-1)!.body.present).toEqual(["OPENROUTER_API_KEY"]);
    expect(JSON.stringify(views)).not.toContain(FAKE.openrouterKey);
    expect(app.text()).toContain("Erste Stufe ist standardmäßig Kimi K3");
    app.input("FALLBACK_K3")!.value = "false";
    await app.input("FALLBACK_K3")!.dispatch("change");
    await settle();
    await app.click("apply");
    expect(JSON.parse(await readFile(app.s.ctx.settingsPath, "utf8"))).toEqual({ fallback: { k3: false } });
    expect(leaks([key])).toEqual([]);
  });

  test("Autostart: kein Speichern, Hinweis auf „Fertig“", async () => {
    const app = await openApp({ env: "" });
    await app.openStep("autostart");
    expect(app.button("apply")).toBeUndefined();
    expect(app.button("test")).toBeDefined();
    expect(app.text()).toContain("Den Autostart richtet tybo erst bei „Fertig“ ein.");
  });
});

describe("Fertig", () => {
  test("fehlen Pflichtschritte, ist „Fertig“ gesperrt und nennt sie", async () => {
    const app = await openApp({ env: "" });
    await app.openStep("pruefung");
    expect(app.button("finish")!.disabled).toBe(true);
    expect(app.text()).toContain("Vor „Fertig“ fehlt noch: Datenbank, Profil. Richte Telegram oder die WebUI ein, sonst erreicht dich tybo nirgends.");
  });

  test("alles erledigt: Fertig zeigt den Startbefehl, sperrt die Schritte; der Code gilt nicht mehr", async () => {
    const app = await openApp({ env: FULL_ENV, profile: PROFILE });
    expect(app.view.state().current).toBe("autostart");
    await app.openStep("pruefung");
    // Offene optionale Schritte und Autostart: neutral, kein Fehlerzeichen
    const optionalRow = all(app.panel()).find(n => n.tagName === "LI" && n.attributes["data-optional"] === "true")!;
    expect(all(optionalRow).map(n => n.textContent)).toContain("–");
    expect(all(app.panel()).filter(n => n.tagName === "LI" && n.attributes["data-ok"] === "false" && !n.attributes["data-optional"])).toEqual([]);
    const autostart = all(app.panel()).find(n => n.id === "setup-autostart")!;
    expect(autostart.type).toBe("checkbox");
    expect(autostart.checked).toBe(false);
    expect(app.button("finish")!.disabled).toBe(false);
    await app.click("finish");
    expect(app.sent.at(-1)).toEqual({ method: "POST", path: "/api/setup/finish", body: { autostart: false } });
    expect(app.text()).toContain("Einrichtung abgeschlossen");
    expect(app.text()).toContain(`cd ${app.s.ctx.root} && bun run start`);
    expect(app.text()).toContain("Der Einmal-Code gilt jetzt nicht mehr.");
    expect(app.stepButtons().every(b => b.disabled)).toBe(true);
    expect(app.s.server.isFinished()).toBe(true);
    expect(app.navigations).toEqual([]);
    const again = await fetch(`${app.s.base}/api/setup/code`, { method: "POST", headers: { Origin: app.s.origin }, body: JSON.stringify({ code: CODE }) });
    expect(again.status).toBe(401);
  });

  test("Issue #228: nur WebUI, Telegram übersprungen: Fertig geht, Endtext nennt die WebUI, nicht Telegram", async () => {
    const env = FULL_ENV.split("\n").filter(l => !l.startsWith("TELEGRAM_")).join("\n");
    const app = await openApp({ env, profile: PROFILE });
    await app.openStep("pruefung");
    expect(app.button("finish")!.disabled).toBe(false);
    expect(app.text()).toContain("Ohne Autostart steht nach „Fertig“ der Befehl zum Starten da.");
    await app.click("finish");
    expect(app.text()).toContain("Einrichtung abgeschlossen");
    expect(app.text()).toContain("Nach dem Start: Öffne die WebUI unter http://127.0.0.1:3100.");
    expect(app.text()).not.toContain("Telegram");
  });

  test("Issue #228: Assistent auf 3100, WEB_PORT auf 3456 geändert: Endtext nennt 3456", async () => {
    const env = FULL_ENV.split("\n").filter(l => !l.startsWith("TELEGRAM_")).join("\n");
    const app = await openApp({ env, profile: PROFILE, location: { port: "3100" } });
    await app.openStep("webui");
    app.input("WEB_PORT")!.value = "3456";
    await app.click("apply");
    expect(parseEnvContent(await readFile(app.s.ctx.envPath, "utf8")).WEB_PORT).toBe("3456");
    await app.openStep("pruefung");
    await app.click("finish");
    expect(app.text()).toContain("Nach dem Start: Öffne die WebUI unter http://127.0.0.1:3456.");
    expect(app.text()).not.toContain("127.0.0.1:3100");
  });

  test("Issue #228: Telegram und WebUI: Endtext nennt beides", async () => {
    const app = await openApp({ env: FULL_ENV, profile: PROFILE });
    await app.openStep("pruefung");
    await app.click("finish");
    expect(app.text()).toContain("Nach dem Start: Schreib deinem Bot in Telegram oder öffne die WebUI unter http://127.0.0.1:3100.");
  });

  test("Issue #228: nur Telegram: Endtext nennt Telegram", async () => {
    const env = FULL_ENV.split("\n").filter(l => !l.startsWith("WEB_")).join("\n");
    const app = await openApp({ env, profile: PROFILE });
    await app.openStep("pruefung");
    await app.click("finish");
    expect(app.text()).toContain("Nach dem Start: Schreib deinem Bot in Telegram.");
    expect(app.text()).not.toContain("WebUI unter");
  });

  test("Issue #228: halbes Telegram mit WebUI: Fertig gesperrt mit Grund", async () => {
    const env = FULL_ENV.split("\n").filter(l => !l.startsWith("TELEGRAM_USER_ID=")).join("\n");
    const app = await openApp({ env, profile: PROFILE });
    // Kanal nicht bereit: Telegram ist der erste offene Schritt
    expect(app.view.state().current).toBe("telegram");
    await app.openStep("pruefung");
    expect(app.button("finish")!.disabled).toBe(true);
    expect(app.text()).toContain("Telegram halb eingerichtet: TELEGRAM_BOT_TOKEN ist gesetzt, TELEGRAM_USER_ID fehlt. Beide Werte setzen oder beide entfernen.");
  });

  test("Linux mit systemd: Auswahl systemd/PM2 erst mit Häkchen, gewählter Weg geht mit „Fertig“ mit (Issue #207)", async () => {
    const ctx = await linuxCtx({ pm2: "absent" }, { env: FULL_ENV, profile: PROFILE });
    const app = await openApp({ ctx: ctx as unknown as TestCtx });
    await app.openStep("pruefung");
    const select = all(app.panel()).find(n => n.id === "setup-manager")!;
    expect(select.tagName).toBe("SELECT");
    expect(select.children.map(o => [o.value, o.textContent])).toEqual([
      ["systemd", "systemd-Benutzerdienst (Vorschlag)"],
      ["pm2", "PM2"],
    ]);
    expect(select.value).toBe("systemd");
    expect(select.disabled).toBe(true);
    const autostart = all(app.panel()).find(n => n.id === "setup-autostart")!;
    autostart.checked = true;
    await autostart.dispatch("change");
    expect(select.disabled).toBe(false);
    select.value = "pm2";
    await app.click("finish");
    expect(app.sent.at(-1)).toEqual({ method: "POST", path: "/api/setup/finish", body: { autostart: true, manager: "pm2" } });
    expect(app.text()).toContain("den Autostart (PM2) ein");
  });

  test("macOS: keine Auswahl, Körper wie bisher", async () => {
    const app = await openApp({ env: FULL_ENV, profile: PROFILE });
    await app.openStep("pruefung");
    expect(all(app.panel()).find(n => n.id === "setup-manager")).toBeUndefined();
  });

  test("abgemeldet (401): zurück zur Code-Seite", async () => {
    const app = await openApp({ env: "" });
    app.logout();
    await app.openStep("gruppe");
    expect(app.navigations).toEqual(["/code"]);
  });
});

describe("Code-Seite", () => {
  function codePage(reply: (body: any) => { status: number; body?: any } | Error) {
    reset();
    const form = doc.getElementById("code-form");
    const input = doc.getElementById("code");
    const errorBox = doc.getElementById("code-error");
    errorBox.hidden = true;
    const location = { href: "/code" };
    const bodies: any[] = [];
    const fetchStub = async (_path: string, init: any) => {
      bodies.push(JSON.parse(init.body));
      const r = reply(JSON.parse(init.body));
      if (r instanceof Error) throw r;
      return { ok: r.status === 200, status: r.status, json: async () => r.body ?? {} };
    };
    new Function("document", "window", "fetch", codeSource)(doc, { TYBO_BRAND, location }, fetchStub);
    const submit = async (value: string) => {
      input.value = value;
      await form.dispatch("submit");
    };
    return { submit, errorBox, location, bodies };
  }

  test("leer, falsch, gesperrt, abgeschlossen, nicht erreichbar: klare Meldungen", async () => {
    const cases: Array<[any, string]> = [
      [{ status: 401 }, "Falscher Code."],
      [{ status: 429 }, "Zu viele Fehlversuche. Bitte in 15 Minuten erneut versuchen."],
      [{ status: 401, body: { finished: true } }, "Die Einrichtung ist abgeschlossen. Der Code gilt nicht mehr."],
      [new TypeError("offline"), "tybo ist nicht erreichbar. Läuft die Einrichtung noch?"],
    ];
    for (const [reply, message] of cases) {
      const page = codePage(() => reply);
      await page.submit("K7MP-2QXR");
      expect(page.errorBox.textContent).toBe(message);
      expect(page.errorBox.hidden).toBe(false);
      expect(page.location.href).toBe("/code");
    }
    const empty = codePage(() => ({ status: 200 }));
    await empty.submit("   ");
    expect(empty.errorBox.textContent).toBe("Bitte den Code aus dem Terminal eingeben.");
    expect(empty.bodies).toEqual([]);
  });

  test("richtiger Code: weiter zum Assistenten", async () => {
    const page = codePage(() => ({ status: 200 }));
    await page.submit("k7mp-2qxr");
    expect(page.bodies).toEqual([{ code: "k7mp-2qxr" }]);
    expect(page.location.href).toBe("/");
    expect(htmlWrites).toEqual([]);
  });
});

describe("Seiten ohne Inline-Skripte", () => {
  test("setup.html und setup-code.html laden nur Dateien, keine Inline-Skripte oder -Stile", async () => {
    for (const file of ["setup.html", "setup-code.html"]) {
      const html = await readFile(resolve(publicDir, file), "utf8");
      expect(html).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/);
      expect(html).not.toMatch(/\son[a-z]+=/i);
      expect(html).not.toMatch(/<style|style=/);
    }
  });
});
