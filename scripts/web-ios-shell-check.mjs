#!/usr/bin/env bun
// Issue #642: echte Seiten im Playwright-Browser, Browser-APIs als Attrappen.
// Eigener Demo-Server im temporären Verzeichnis, kein Bot und kein Telegram.
// Aufruf: PLAYWRIGHT_MODULE=<Pfad zu playwright/index.mjs> bun run scripts/web-ios-shell-check.mjs --screenshots
// Optional --browser chromium; Standard webkit. Playwright bleibt außerhalb des Repos.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startDemoServer, DEMO_FILES } from "../src/web/demo.ts";
import { DEFAULT_PUSH_SUBJECT, generateVapidKeys } from "../src/web/push.ts";
import { createWebServer } from "../src/web/server.ts";

const playwright = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const browserAt = process.argv.indexOf("--browser");
const engine = browserAt < 0 ? "webkit" : process.argv[browserAt + 1];
assert.ok(["webkit", "chromium"].includes(engine), "Browser: webkit oder chromium");
const screenshots = process.argv.includes("--screenshots");
const out = join(import.meta.dir, "../docs/webui/screenshots/issue-642");
if (screenshots) await mkdir(out, { recursive: true });
const demo = await startDemoServer(
  { host: "127.0.0.1", port: 0, password: "shell-check-passwort", allowedHosts: [] },
  { log() {}, push: { keys: await generateVapidKeys(), subject: DEFAULT_PUSH_SUBJECT, fetch: async () => { throw new Error("Kein Push-Versand im Test"); } } },
);
let browser;
let loginServer;
const loginDir = await mkdtemp(join(tmpdir(), "tybo-shell-login-"));
let shots = 0;
try {
  // Die Demo ist automatisch angemeldet. Der Login braucht einen eigenen
  // Server ohne Demo-Sitzung, ebenfalls nur mit temporären Daten.
  loginServer = await createWebServer(
    { host: "127.0.0.1", port: 0, password: "shell-check-passwort", allowedHosts: [] },
    { sessionFile: join(loginDir, "sessions.json"), dataDir: join(loginDir, "web"), log() {} },
  );
  browser = await playwright[engine].launch({ headless: true });
  const cases = [
    ...["light", "dark"].flatMap(theme => [
      { name: "browser", shell: false, standalone: "none", theme, photo: true },
      { name: "huelle", shell: true, standalone: "navigator", theme, photo: true },
    ]),
    { name: "web-app", shell: false, standalone: "navigator", theme: "light" },
    { name: "huelle-display-mode", shell: true, standalone: "media", theme: "light" },
    { name: "huelle-ohne-standalone", shell: true, standalone: "none", theme: "light" },
    { name: "huelle-http-ohne-vapid", shell: true, standalone: "navigator", theme: "light", insecure: true },
  ];
  for (const config of cases) {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 }, deviceScaleFactor: 1,
      isMobile: true, hasTouch: true, colorScheme: config.theme,
      reducedMotion: "reduce",
      userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1 tyboiOS/1.0",
      acceptDownloads: true,
    });
    try {
      // WKUserScript setzt die Attribute vor Seitenskripten. Auch ein anfangs
      // fehlendes <html> wird vor dem ersten externen Skript berücksichtigt.
      await context.addInitScript(({ shell, standalone, theme, insecure, origins }) => {
        // Fremde und isolierte HTML-Vorschauen bekommen keine Hüllen-APIs.
        if (window.top !== window || !origins.includes(location.origin)) return;
        const calls = [];
        window.__shellCheck = { calls, initiallyMissing: !document.documentElement };
        if (shell) {
          const mark = () => {
            if (!document.documentElement) return false;
            document.documentElement.setAttribute("data-tybo-shell", "ios");
            return true;
          };
          if (!mark()) {
            const observer = new MutationObserver(() => { if (mark()) observer.disconnect(); });
            observer.observe(document, { childList: true, subtree: true });
          }
        }
        localStorage.setItem("tybo-theme", theme);
        if (shell) {
          localStorage.setItem("tybo-push-device", "0f8fad5b-d9cb-469f-a165-70867728950e");
          localStorage.setItem("tybo-push-off-pending", "0f8fad5b-d9cb-469f-a165-70867728950e");
        }
        if (insecure) Object.defineProperty(window, "isSecureContext", { value: false });
        Object.defineProperty(navigator, "standalone", { value: standalone === "navigator" });
        Object.defineProperty(navigator, "share", { value: undefined });
        Object.defineProperty(navigator, "canShare", { value: undefined });
        const media = window.matchMedia.bind(window);
        window.matchMedia = query => query === "(display-mode: standalone)"
          ? { matches: standalone === "media", addEventListener() {}, removeEventListener() {} }
          : media(query);
        const registration = { pushManager: { getSubscription: async () => { calls.push("getSubscription"); return null; } } };
        Object.defineProperty(navigator, "serviceWorker", { value: {
          register: async () => { calls.push("register"); return registration; },
          getRegistration: async () => { calls.push("getRegistration"); return registration; },
          getRegistrations: async () => { calls.push("getRegistrations"); return []; },
          addEventListener: type => { calls.push("listen:" + type); },
          startMessages: () => { calls.push("startMessages"); },
          ready: Promise.resolve(registration),
        } });
        window.PushManager = function () {};
        window.Notification = Object.assign(function () {}, {
          permission: "default",
          requestPermission: async () => { calls.push("requestPermission"); return "granted"; },
        });
      }, { ...config, origins: [new URL(demo.server.url).origin, new URL(loginServer.url).origin] });
      const page = await context.newPage();
      const errors = [];
      const pushWrites = [];
      page.on("pageerror", error => errors.push(error.message));
      page.on("request", request => {
        if (request.url().includes("/api/push/") && request.method() !== "GET") pushWrites.push(request.method());
      });
      // Nur Beobachtung im ersten Hüllen-Skript, kein nachträgliches Setzen.
      await page.route("**/shell.js", async route => {
        const response = await route.fetch();
        await route.fulfill({ response, body: (await response.text()) + '\nwindow.__shellCheck.atScript = document.documentElement.getAttribute("data-tybo-shell");' });
      });
      // Die Browseransicht kennt den Kopplungsstand dieser App nicht. Ein
      // erfundenes APNs-Gerät belegt, dass die fremden Schalter sichtbar bleiben.
      await page.route("**/api/push", async route => {
        const response = await route.fetch();
        const data = await response.json();
        data.devices = [{ id: "7c9e6679-7425-40de-944b-e07fc1f90ae7", name: "Beispiel-App", kind: "apns", settings: { replies: true, choices: true, notices: false, preview: false } }];
        if (config.insecure) Object.assign(data, { available: false, publicKey: null, reason: "Web Push nicht eingerichtet" });
        await route.fulfill({ response, json: data });
      });
      const shoot = async name => {
        if (!screenshots || !config.photo) return;
        await page.screenshot({ path: join(out, `${config.name}-${config.theme}-${name}.png`), fullPage: true });
        shots++;
      };
      const noWorker = async () => {
        const state = await page.evaluate(() => window.__shellCheck);
        assert.equal(state.atScript, config.shell ? "ios" : null, "Attribut beim ersten Skript");
        if (config.shell) {
          assert.deepEqual(state.calls, [], "Kein Zugriff auf Service Worker oder Browser-Push");
          assert.deepEqual(pushWrites, [], "Kein Abgleich oder Ausschalten vorhandener Web-Push-Abos");
        } else assert.ok(state.calls.includes("register"), "Gegenprobe registriert weiter");
      };
      await page.goto(loginServer.url + "/login");
      await page.locator("#login-form").waitFor();
      await page.locator("#password").focus();
      await noWorker();
      await shoot("login");
      await page.goto(demo.server.url + "/#/einstellungen/benachrichtigungen");
      const expected = config.shell ? "ios-shell" : config.standalone === "none" ? "ios-install" : "off";
      const checkPush = async () => {
        await page.locator(`[data-push-state="${expected}"]`).waitFor();
        const own = page.locator('section[aria-labelledby="settings-g-title-push-this"]');
        const text = await own.innerText();
        if (config.shell) {
          assert.match(text, /über Apple, sobald die App gekoppelt ist/);
          assert.match(text, /Bis dahin erhältst du sie über Telegram/);
          assert.doesNotMatch(text, /Home-Bildschirm|Safari|https:|Web Push nicht eingerichtet/);
          assert.equal(await own.locator('[role="radio"]').count(), 0);
        }
        assert.equal(await page.locator('section[aria-labelledby="settings-g-title-push-others"] [role="radiogroup"]').count(), 4);
        assert.equal(await page.evaluate(() => callIosApp(window)), !config.shell && config.standalone !== "none");
        await noWorker();
      };
      await checkPush();
      await page.reload();
      await checkPush();
      // Deterministischer Rückkehrpfad: dieselbe pageshow-Meldung wie beim bfcache.
      await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
      await checkPush();
      await shoot("benachrichtigungen");
      await page.goto(demo.server.url + "/#/gespraech/topic-60");
      const image = page.locator(".file").filter({ has: page.locator(".file-name", { hasText: DEMO_FILES.image.name }) });
      const report = page.locator(".file").filter({ has: page.locator(".file-name", { hasText: DEMO_FILES.report.name }) });
      await image.waitFor();
      await image.scrollIntoViewIfNeeded();
      await shoot("dateikarte");
      const before = page.url();
      await image.locator(".file-zoom").click();
      await page.locator("dialog[open] .viewer-image").waitFor();
      await page.locator(".viewer-close").click();
      assert.equal(page.url(), before);
      if (config.shell) {
        assert.equal(await image.locator("a.file-download[download]").count(), 1);
        assert.equal(await page.locator(".file-note").count(), 0);
        assert.equal(await report.locator("button.file-open").count(), 1);
        await report.locator(".file-open").click();
        await page.locator("dialog[open] iframe").waitFor();
        assert.equal(await page.locator("dialog iframe").getAttribute("src"), `/api/files/${DEMO_FILES.report.id}?inline=1`);
        await page.locator(".viewer-close").click();
        const [download] = await Promise.all([page.waitForEvent("download"), image.locator(".file-download").click()]);
        assert.equal(download.suggestedFilename(), DEMO_FILES.image.name);
        assert.equal(await download.failure(), null);
        assert.equal(page.url(), before);
      } else {
        assert.equal(await image.locator(config.standalone === "none" ? "a.file-download" : "button.file-download").count(), 1);
      }
      await noWorker();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, "Kein horizontaler Seitenüberlauf bei 390 Punkten");
      assert.deepEqual(errors, [], "Keine JavaScript-Fehler");
      console.log(`OK ${engine}: ${config.name}, ${config.theme}, Login, Mitteilungen, Neuladen, pageshow, Dateien`);
    } finally {
      await context.close();
    }
  }
  console.log(`OK: ${cases.length} Browserfälle, ${shots} Fotos, 390 × 844 Punkte`);
} finally {
  await browser?.close();
  await loginServer?.stop();
  await rm(loginDir, { recursive: true, force: true });
  await demo.stop();
}
