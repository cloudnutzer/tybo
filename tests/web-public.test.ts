import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { toolLabel } from "../src/lib/engines/tool-labels";
import { createWebServer, type WebServer } from "../src/web/server";
import { TYBO_BRAND } from "./brand-fixture";

const root = resolve(import.meta.dir, "..");
const dir = await mkdtemp(join(tmpdir(), "tybo-web-public-"));
let server: WebServer;

beforeAll(async () => {
  // echte Dateien aus src/web/public, Sessions nur im temporären Verzeichnis
  server = await createWebServer(
    { host: "127.0.0.1", port: 0, password: "test-passwort-lang", allowedHosts: [] },
    { sessionFile: join(dir, "web-sessions.json"), dataDir: join(dir, "web"), log: () => {} }
  );
});
afterAll(async () => {
  await server.stop();
  await rm(dir, { recursive: true, force: true });
});

const publicDir = join(root, "src", "web", "public");

test("keine HTML-Datei in src/web/public hat Inline-Skripte, on...-Attribute oder Inline-Styles", async () => {
  const files = (await readdir(publicDir)).filter(f => f.endsWith(".html"));
  // offline.html (Issue #224): Seite „nicht erreichbar" aus dem Service Worker;
  // sprachagent.html (Issue #494): Gesprächsseite /sa/<kennung>;
  // sprachagenten.html (Issue #495): Liste und Detail unter /sprachagenten
  expect(files.sort()).toEqual(["index.html", "login.html", "offline.html", "sprachagent.html", "sprachagenten.html"]);
  for (const f of files) {
    const html = await readFile(join(publicDir, f), "utf8");
    expect(html).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/i);
    expect(html).not.toMatch(/\son[a-z]+\s*=/i);
    expect(html).not.toMatch(/\sstyle\s*=|<style/i);
    expect(html).not.toMatch(/https?:\/\//i); // kein CDN, keine fremden Quellen
  }
});

test("offline.html lädt nur theme.js und offline.js, beide als externe Datei (Issue #224)", async () => {
  const html = await readFile(join(publicDir, "offline.html"), "utf8");
  const scripts = [...html.matchAll(/<script\b[^>]*>/gi)].map(m => m[0]);
  expect(scripts).toEqual(['<script src="/theme.js">', '<script src="/offline.js" defer>']);
  // Nichts, was nur mit Sitzung erreichbar ist: kein app.js, kein brand.js, keine API
  expect(html).not.toMatch(/app\.js|settings\.js|brand\.js|\/api\//);
});

test("Login-Seite wird ausgeliefert", async () => {
  const res = await fetch(`${server.url}/login`);
  expect(res.status).toBe(200);
  const html = await res.text();
  expect(html).toContain('type="password"');
  expect(html).toContain('<script src="/login.js"');
  expect((await fetch(`${server.url}/login.js`)).headers.get("content-type")).toContain("javascript");
  expect((await fetch(`${server.url}/style.css`)).status).toBe(200);
  expect(html).toContain('<link rel="icon" href="/favicon.svg"');
  const icon = await fetch(`${server.url}/favicon.svg`);
  expect(icon.status).toBe(200);
  expect(icon.headers.get("content-type")).toContain("image/svg+xml");
  expect(html).toContain('<link rel="apple-touch-icon" href="/apple-touch-icon.png"');
  const touch = await fetch(`${server.url}/apple-touch-icon.png`);
  expect(touch.status).toBe(200);
  expect(touch.headers.get("content-type")).toContain("image/png");
});

test("Hüllen-Erkennung ist ohne Sitzung für Login und Chat erreichbar", async () => {
  const res = await fetch(`${server.url}/shell.js`, { redirect: "manual" });
  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toContain("javascript");
  expect(await res.text()).toContain("function isIosShell(win)");
});

test("Chat-Seite und app.js nach dem Login, vorher Umleitung", async () => {
  const origin = server.url;
  const anonymous = await fetch(`${origin}/`, { redirect: "manual" });
  expect(anonymous.status).toBe(302);
  expect((await fetch(`${origin}/app.js`, { redirect: "manual" })).status).toBe(302);

  const login = await fetch(`${origin}/api/login`, {
    method: "POST", headers: { origin }, body: JSON.stringify({ password: "test-passwort-lang" }),
  });
  const cookie = login.headers.get("set-cookie")!.split(";")[0];
  const page = await fetch(`${origin}/`, { headers: { cookie } });
  expect(page.status).toBe(200);
  const html = await page.text();
  // Issue #1042: eigene Skripte und das Stylesheet tragen die Oberflächen-Version,
  // damit kein Zwischenspeicher (Cloudflare setzt für .js/.css 4 Stunden) alten Code zur neuen Seite liefert
  const version = html.match(/<meta name="tybo-ui-version" id="ui-version" content="([0-9a-f]{16})">/)?.[1];
  expect(version).toBeDefined();
  const assets = [...html.matchAll(/<(?:script src|link rel="stylesheet" href)="(\/[^"]+)"/g)].map(m => m[1]);
  expect(assets.length).toBeGreaterThan(10);
  for (const asset of assets) expect(asset).toEndWith(`?v=${version}`);
  expect(html).toContain(`<script src="/app.js?v=${version}" defer></script>`);
  expect(html).toContain(`<script src="/conversation-files.js?v=${version}" defer></script>`);
  expect((await fetch(`${origin}/app.js?v=${version}`, { headers: { cookie } })).status).toBe(200);
  expect((await fetch(`${origin}/style.css?v=${version}`)).status).toBe(200);
  // Einstellungen (Issue #38): vor app.js geladen, nur nach dem Login
  expect(html.indexOf(`<script src="/settings.js?v=${version}" defer></script>`)).toBeGreaterThan(-1);
  expect(html.indexOf('<script src="/settings.js')).toBeLessThan(html.indexOf('<script src="/app.js'));
  expect((await fetch(`${origin}/settings.js`, { redirect: "manual" })).status).toBe(302);
  const settingsJs = await fetch(`${origin}/settings.js`, { headers: { cookie } });
  expect(settingsJs.status).toBe(200);
  expect(settingsJs.headers.get("content-type")).toContain("javascript");
  for (const id of ["chat-log", "messages", "activity", "progress", "stop", "composer", "input", "send", "agent-name", "new-chat", "open-settings"]) {
    expect(html).toContain(`id="${id}"`);
  }
  const js = await fetch(`${origin}/app.js`, { headers: { cookie } });
  expect(js.status).toBe(200);
  expect(js.headers.get("content-type")).toContain("javascript");
});

// ---------------------------------------------------------------------------
// app.js ohne Browser: kleine Attrappe für document, nur was der Renderer braucht
// ---------------------------------------------------------------------------

interface FakeNode {
  tagName: string;
  className: string;
  children: FakeNode[];
  attributes: Record<string, string>;
  textContent: string;
  innerHTMLWrites: string[];
  innerHTML: string;
  appendChild(child: FakeNode): FakeNode;
  setAttribute(name: string, value: string): void;
}

function fakeDocument() {
  return {
    getElementById: () => null,
    createElement(tag: string): FakeNode {
      const node: FakeNode = {
        tagName: tag.toUpperCase(),
        className: "",
        children: [],
        attributes: {},
        textContent: "",
        innerHTMLWrites: [],
        set innerHTML(v: string) { this.innerHTMLWrites.push(v); },
        get innerHTML() { return this.innerHTMLWrites.at(-1) ?? ""; },
        appendChild(child) { this.children.push(child); return child; },
        setAttribute(name, value) { this.attributes[name] = value; },
      };
      return node;
    },
  };
}

async function loadApp() {
  const source = await readFile(join(publicDir, "app.js"), "utf8");
  // Klassisches Skript: Funktionsdeklarationen sind im Funktionsrumpf sichtbar
  const factory = new Function("document", "window", `${source}\nreturn { messageElement, progressItem, toolLabel, agentLabel };`);
  return factory(fakeDocument(), { TYBO_BRAND }) as {
    messageElement(m: object): FakeNode;
    progressItem(kind: string, text: string): FakeNode;
    toolLabel(name: string): string;
    agentLabel(agent: string): string;
  };
}

const HOSTILE = '<img src=x onerror="alert(1)"><script>alert(2)</script>';

test("Nutzernachrichten landen als Text in der Seite, nie als HTML", async () => {
  const app = await loadApp();
  // auch mit html-Feld: bei Nutzernachrichten wird es ignoriert
  const node = app.messageElement({ id: "u1", role: "user", text: HOSTILE, html: HOSTILE });
  expect(node.className).toBe("msg msg-user");
  const body = node.children[0];
  expect(body.textContent).toBe(HOSTILE);
  expect(body.innerHTMLWrites).toEqual([]);
  expect(node.innerHTMLWrites).toEqual([]);
});

test("Fehler, Fortschritt und Hinweise ebenfalls nur als Text", async () => {
  const app = await loadApp();
  const error = app.messageElement({ id: "e1", role: "error", text: HOSTILE });
  expect(error.className).toBe("msg msg-error");
  expect(error.children[0].textContent).toBe(HOSTILE);
  expect(error.children[0].innerHTMLWrites).toEqual([]);

  // Unbekannte Rolle gilt als Nutzertext
  const odd = app.messageElement({ id: "x", role: "system", text: HOSTILE, html: HOSTILE });
  expect(odd.children[0].innerHTMLWrites).toEqual([]);

  const tool = app.progressItem("tool", "WebSearch");
  expect(tool.textContent).toBe("Websuche");
  const snippet = app.progressItem("snippet", HOSTILE);
  expect(snippet.className).toContain("step-snippet");
  expect(snippet.children[0].tagName).toBe("EM");
  expect(snippet.children[0].textContent).toBe(HOSTILE);
  const notice = app.progressItem("notice", HOSTILE);
  expect(notice.className).toContain("step-notice");
  expect(notice.textContent).toBe(HOSTILE);
  for (const n of [tool, snippet, notice, ...snippet.children]) expect(n.innerHTMLWrites).toEqual([]);
});

test("Antworten zeigen das HTML des Servers", async () => {
  const app = await loadApp();
  const node = app.messageElement({ id: "a1", role: "assistant", text: "**fett**", html: "<p><strong>fett</strong></p>" });
  expect(node.className).toBe("msg msg-assistant");
  expect(node.children[0].innerHTMLWrites).toEqual(["<p><strong>fett</strong></p>"]);
});

test("innerHTML kommt in app.js genau einmal vor, nur für message.html", async () => {
  const source = await readFile(join(publicDir, "app.js"), "utf8");
  const code = source.replace(/^\s*\/\/.*$/gm, "");
  const uses = code.match(/\.innerHTML\b|outerHTML|insertAdjacentHTML|document\.write/g) ?? [];
  expect(uses).toEqual([".innerHTML"]);
  expect(code).toMatch(/body\.innerHTML = message\.html;/);
});

test("settings.js setzt nie HTML: Modellnamen, Anweisungen und Meldungen nur als Text (Issue #38)", async () => {
  const source = await readFile(join(publicDir, "settings.js"), "utf8");
  const code = source.replace(/^\s*\/\/.*$/gm, "");
  expect(code.match(/\.innerHTML\b|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function/g) ?? []).toEqual([]);
});

test("Werkzeugnamen auf Deutsch, auch die früheren englischen Anzeigenamen", async () => {
  const app = await loadApp();
  expect(app.toolLabel("Read")).toBe("Datei lesen");
  expect(app.toolLabel("Reading file")).toBe("Datei lesen");
  expect(app.toolLabel("Searching the web")).toBe("Websuche");
  expect(app.toolLabel("Using notion")).toBe("Werkzeug: notion");
  expect(app.toolLabel("mcp__google-calendar__list")).toBe("Werkzeug: google calendar");
  // Deutsche Bezeichnungen aus src/lib/engines/tool-labels.ts gehen unverändert durch (Issue #326)
  for (const name of ["Read", "Grep", "WebSearch", "AskUserQuestion", "mcp__google-calendar__list", "NotebookEdit"]) {
    expect(app.toolLabel(toolLabel(name))).toBe(toolLabel(name));
  }
  expect(app.agentLabel("general")).toBe("General");
});

/**
 * Alle zur Laufzeit lokal importierten Dateien ab einem Einstieg, rekursiv.
 * Reine Typimporte ("import type ... from", "export type ... from") entfernt
 * TypeScript vollständig, sie laden nichts und werden übersprungen. Gemischte
 * Importe ("import { type A, b }") zählen weiter. Ein Ordner als Ziel
 * ("../src/lib/speech") steht für seine index.ts.
 */
async function localImports(entry: string, seen = new Set<string>(), skip = new Set<string>()): Promise<Set<string>> {
  if (seen.has(entry) || skip.has(entry)) return seen;
  seen.add(entry);
  const source = await readFile(entry, "utf8");
  // Statische Importe nur am Zeilenanfang, damit Wörter wie "importiert" in Kommentaren nicht zählen
  for (const m of source.matchAll(/^[ \t]*(?:import|export)\b[^'"]*?from\s*["']([^"']+)["']|\bimport\(\s*["']([^"']+)["']\s*\)|^[ \t]*import\s*["']([^"']+)["']/gm)) {
    if (/^\s*(?:import|export)\s+type\s/.test(m[0])) continue;
    const spec = m[1] ?? m[2] ?? m[3];
    if (!spec.startsWith(".")) continue;
    const target = resolve(dirname(entry), spec);
    await localImports(target.endsWith(".ts") ? target : existsSync(`${target}.ts`) ? `${target}.ts` : join(target, "index.ts"), seen, skip);
  }
  return seen;
}

// Nur diese zwei Namensmodule, nie pauschal src/agents; ihre Importe werden unten geprüft.
const WEB_AGENT_NAME_FILES = ["src/agents/names.ts", "src/agents/token-names.ts"];

/**
 * Was web:dev mit WEB_DEV_SPEECH=real zusätzlich lädt (Issue #250): die echte
 * Sprach-Schnittstelle und, über getSpeech() in src/lib/speech/index.ts, das
 * Lesen der Einstellungen. Ausdrücklich aufgezählt, damit nichts unbemerkt
 * dazukommt.
 */
const DEV_SPEECH_FILES = [
  "scripts/web-dev-speech.ts",
  "src/lib/speech/index.ts",
  "src/lib/speech/chain.ts",
  "src/lib/speech/ids.ts",
  "src/lib/speech/process.ts",
  "src/lib/speech/providers.ts",
  "src/lib/speech/types.ts",
  "src/lib/speech/wav.ts",
  // Parakeet über sherpa-onnx (Issue #251): nur Dateien und Prozesse, kein Telegram
  "src/lib/speech/parakeet.ts",
  // Telefonhörer (Issue #257): Parakeet im Dauerbetrieb (Kindprozess) und PCM-Helfer, kein Telegram
  "src/lib/speech/parakeet-warm.ts",
  "src/lib/speech/pcm.ts",
  // Pocket TTS und Piper (Issue #252): Kindprozess bzw. Programm, kein Telegram
  "src/lib/speech/pocket.ts",
  // ElevenLabs gestreamt (Issue #276): nur fetch, kein Telegram
  "src/lib/speech/elevenlabs.ts",
  // ElevenLabs Scribe für den Telefonhörer (Issue #279): nur fetch, kein Telegram
  "src/lib/speech/scribe.ts",
  "src/lib/speech/piper.ts",
  // Eigene Stimme (Issue #253): Ablage unter data/speech/voices und Klon-Engines, kein Telegram
  "src/lib/speech/clone.ts",
  "src/lib/speech/voices.ts",
  "src/lib/settings.ts",
  // agy im Einstellungsschema (Issue #858): nur Konstanten, ohne eigene Importe oder Anmeldelogik
  "src/lib/engines/agy-model-ids.ts",
  // Uhrzeit-Muster für den Block proactive im Schema (Issue #361): nur Intl, kein Telegram
  "src/lib/proactive/clock.ts",
  // Sperre der Einstellungsdatei über Prozesse (Issue #361): nur Dateien, kein Telegram
  "src/lib/file-lock.ts",
  "src/lib/atomic-file.ts",
  "src/agents/names.ts",
];

test("web:dev importiert src/bot.ts nicht, auch nicht über Umwege", async () => {
  const files = [...(await localImports(join(root, "scripts", "web-dev.ts")))].map(f => f.slice(root.length + 1));
  expect(files).not.toContain("src/bot.ts");
  // Ausnahme src/brand.ts (Issue #100): nur der Name, ohne eigene Importe.
  // Ausnahme src/lib/tag-protocol.ts (#581): reines Text-Protokoll, nur marked.
  // Ausnahmen aus src/agents (#601): nur die zwei Namensmodule.
  // Ausnahme echte Sprach-Schnittstelle (Issue #250): nur die aufgezählten Dateien
  expect(files.filter(f => !(f === "scripts/web-dev.ts" || f === "src/brand.ts" || f === "src/lib/tag-protocol.ts" || WEB_AGENT_NAME_FILES.includes(f) || f.startsWith("src/web/") || DEV_SPEECH_FILES.includes(f)))).toEqual([]);
  expect(files).toContain("scripts/web-dev-speech.ts");
  // Das Konstantenmodul darf auch keine Pakete laden, die localImports nicht erfasst.
  const modelIds = await readFile(join(root, "src/lib/engines/agy-model-ids.ts"), "utf8");
  expect(new Bun.Transpiler({ loader: "ts" }).scanImports(modelIds)).toEqual([]);
  // Nichts davon spricht mit Telegram: kein grammy, kein getUpdates, kein Bot-Token
  for (const f of files.filter(f => DEV_SPEECH_FILES.includes(f))) {
    const source = await readFile(join(root, f), "utf8");
    expect(source).not.toMatch(/grammy|getUpdates|TELEGRAM_BOT_TOKEN/);
  }
});

test("web:dev lädt die echte Sprach-Schnittstelle nur mit WEB_DEV_SPEECH=real (Issue #250)", async () => {
  const source = await readFile(join(root, "scripts", "web-dev.ts"), "utf8");
  // Kein statischer Import: ohne den Schalter bleibt es beim Zuschnitt src/web
  expect(source).not.toMatch(/^[ \t]*import\b[^;]*from\s*["']\.\/web-dev-speech["']/m);
  expect(source).toContain('speechMode === "real" ? (await import("./web-dev-speech")).createWebDevSpeech(demoAgents.settings) : null');
  // Ohne diesen Import nur src/web, src/brand.ts, die Namensmodule und das reine Text-Protokoll
  const skip = new Set([join(root, "scripts", "web-dev-speech.ts")]);
  const files = [...(await localImports(join(root, "scripts", "web-dev.ts"), new Set(), skip))].map(f => f.slice(root.length + 1));
  expect(files).toContain("src/web/server.ts");
  expect(files.every(f => f === "scripts/web-dev.ts" || f === "src/brand.ts" || f === "src/lib/tag-protocol.ts" || WEB_AGENT_NAME_FILES.includes(f) || f.startsWith("src/web/"))).toBe(true);
});

test("Prüf-Einstieg lädt nur die abgeschirmte Web-Demo, nie Bot oder echte Dienste", async () => {
  const files = [...(await localImports(join(root, "scripts", "web-review.ts")))].map(f => f.slice(root.length + 1));
  expect(files).toContain("src/web/demo.ts");
  expect(files.filter(f => !(f === "scripts/web-review.ts" || f === "src/brand.ts" || f === "src/lib/tag-protocol.ts" || WEB_AGENT_NAME_FILES.includes(f) || f.startsWith("src/web/")))).toEqual([]);
  const source = await readFile(join(root, "scripts", "web-review.ts"), "utf8");
  expect(source).not.toMatch(/dataRoot|GO_PROJECT_ROOT/);
  expect(source.indexOf("reviewEnvironmentError(process.env")).toBeLessThan(source.indexOf('await import("../src/web/demo")'));
});

test("Importprüfung überspringt nur reine Typimporte", async () => {
  const fixture = join(dir, "imports");
  await mkdir(fixture, { recursive: true });
  await writeFile(join(fixture, "entry.ts"), [
    'import type { A } from "./nur-typ";',
    'export type { B } from "./nur-typ-export";',
    'import { type C, d } from "./gemischt";',
    'import e from "./laufzeit";',
    'import "./seiteneffekt";',
    '// importiert nichts: from "./kommentar"',
  ].join("\n"));
  for (const f of ["nur-typ", "nur-typ-export", "gemischt", "laufzeit", "seiteneffekt", "kommentar"]) await writeFile(join(fixture, `${f}.ts`), "");
  const found = [...(await localImports(join(fixture, "entry.ts")))].map(f => f.slice(fixture.length + 1)).sort();
  expect(found).toEqual(["entry.ts", "gemischt.ts", "laufzeit.ts", "seiteneffekt.ts"]);
});

test("Web-Server lädt außerhalb von src/web nur Brand, Namensmodule und reines Text-Protokoll", async () => {
  const files = [...(await localImports(join(root, "src", "web", "server.ts")))].map(f => f.slice(root.length + 1));
  // Ausnahme src/brand.ts (Issue #100): Name für /brand.js und die HTML-Seiten
  expect(files.every(f => f === "src/brand.ts" || f === "src/lib/tag-protocol.ts" || WEB_AGENT_NAME_FILES.includes(f) || f.startsWith("src/web/"))).toBe(true);
  expect(files).toContain("src/web/chat.ts");
  expect(files).toContain("src/brand.ts");
  expect([...(await localImports(join(root, "src", "brand.ts")))]).toEqual([join(root, "src", "brand.ts")]);
  // names.ts bleibt importfrei; token-names.ts darf ausschließlich names.ts laden.
  // Auch Pakete sind verboten, sie würde localImports allein nicht erkennen.
  for (const f of WEB_AGENT_NAME_FILES) expect(files).toContain(f);
  const names = join(root, "src/agents/names.ts");
  const tokenNames = join(root, "src/agents/token-names.ts");
  expect([...(await localImports(names))]).toEqual([names]);
  expect([...(await localImports(tokenNames))]).toEqual([tokenNames, names]);
  const transpiler = new Bun.Transpiler({ loader: "ts" });
  expect(transpiler.scanImports(await readFile(names, "utf8")).map(i => i.path)).toEqual([]);
  expect(transpiler.scanImports(await readFile(tokenNames, "utf8")).map(i => i.path)).toEqual(["./names"]);
  expect(files).toContain("src/lib/tag-protocol.ts");
  const protocol = join(root, "src", "lib", "tag-protocol.ts");
  expect([...(await localImports(protocol))]).toEqual([protocol]);
  const imports = new Bun.Transpiler({ loader: "ts" }).scanImports(await readFile(protocol, "utf8"));
  expect(imports.map(i => i.path)).toEqual(["marked"]);
});

test("offline.js: „Erneut versuchen\" lädt die Startseite neu (Issue #224)", async () => {
  const source = await readFile(join(publicDir, "offline.js"), "utf8");
  const listeners: Record<string, () => void> = {};
  const button = { disabled: false, addEventListener: (type: string, fn: () => void) => { listeners[type] = fn; } };
  const window = { location: { href: "/offline.html" } };
  new Function("document", "window", source)({ getElementById: (id: string) => (id === "retry" ? button : null) }, window);
  expect(window.location.href).toBe("/offline.html");
  listeners.click();
  expect(window.location.href).toBe("/");
  expect(button.disabled).toBe(true);
});
