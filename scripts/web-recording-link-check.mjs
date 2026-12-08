#!/usr/bin/env bun
// Issue #886: Chrome mit künstlichem Mikrofon gegen laufenden web:dev auf Port 3199.
// WEB_DEV_DEMO=1 WEB_ENABLED=true WEB_HOST=127.0.0.1 WEB_PORT=3199 bun run web:dev
// bun run scripts/web-recording-link-check.mjs --screenshots
// Puppeteer ist wie bei web-agy-check.mjs ein lokales Prüfwerkzeug, keine Produktabhängigkeit.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";

const { default: puppeteer } = await import(process.env.PUPPETEER_MODULE || "puppeteer-core");
const origin = "http://127.0.0.1:3199";
const screenshots = process.argv.includes("--screenshots");
const out = join(import.meta.dir, "../docs/webui/screenshots/issue-886");
if (screenshots) await mkdir(out, { recursive: true });
const browser = await puppeteer.launch({
  headless: true,
  executablePath: process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  args: ["--no-first-run", "--no-default-browser-check", "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"],
});
try {
  for (const width of [1280, 390]) for (const theme of ["light", "dark"]) {
    const context = await browser.createBrowserContext();
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    const errors = [];
    const writes = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("request", request => {
      const path = new URL(request.url()).pathname;
      if (request.method() === "POST" && path.startsWith("/api/conversations")) writes.push(path);
    });
    await page.setViewport({ width, height: 900, deviceScaleFactor: 1 });
    await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: theme }]);
    await page.evaluateOnNewDocument(() => {
      window.recordingLinkMicCalls = 0;
      const getUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getUserMedia = (...args) => {
        window.recordingLinkMicCalls++;
        return getUserMedia(...args);
      };
    });
    const link = async hash => page.evaluate(hash => { location.hash = hash; }, hash);
    const recording = async () => {
      await page.waitForSelector("#recorder:not([hidden])", { visible: true });
      await page.waitForFunction(() => document.getElementById("recorder-time").textContent !== "00:00");
      assert.equal(await page.evaluate(() => location.hash), "");
      assert.equal(await page.evaluate(() => localStorage.getItem("tybo-last-conversation")), "dm");
    };
    await page.goto(origin + "/#/aufnahme");
    await recording();
    assert.equal(await page.evaluate(() => window.recordingLinkMicCalls), 1);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    if (screenshots) await page.screenshot({ path: join(out, `aufnahme-${width}-${theme}.png`) });

    await page.reload();
    await page.waitForFunction(() => document.getElementById("chat-title").textContent && !document.getElementById("new-chat").disabled && !document.getElementById("input").disabled);
    assert.equal(await page.evaluate(() => window.recordingLinkMicCalls), 0);
    assert.equal(await page.$eval("#recorder", element => element.hidden), true);

    await link("#/gespraech/%64m/aufnahme");
    await recording();
    await link("#/aufnahme");
    await page.waitForFunction(() => document.getElementById("attach-note").textContent.includes("Eine Aufnahme läuft bereits"));
    assert.equal(await page.evaluate(() => window.recordingLinkMicCalls), 1);
    assert.equal(await page.$eval("#recorder", element => element.hidden), false);
    await page.click("#recorder-stop");
    await page.waitForSelector(".attachment-chip", { visible: true });
    assert.deepEqual(writes, []);
    await page.click(".attachment-remove");

    await link("#/gespraech/topic-999999/aufnahme");
    await page.waitForFunction(() => !document.getElementById("connection").hidden && document.getElementById("connection").textContent.includes("Dieses Gespräch gibt es nicht mehr"));
    assert.equal(await page.evaluate(() => location.hash), "");
    assert.equal(await page.evaluate(() => window.recordingLinkMicCalls), 1);

    // Ein ausdrücklich gesendeter Demo-Turn belegt das Gespräch für den Link.
    const status = await page.evaluate(async () => {
      const response = await fetch("/api/conversations/dm/messages", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: "Browserprobe für den Aufnahmelink" }),
      });
      location.hash = "#/aufnahme";
      return response.status;
    });
    assert.equal(status, 202);
    await page.waitForFunction(() => !document.getElementById("attach-note").hidden && document.getElementById("attach-note").textContent.includes("läuft gerade eine Antwort"));
    assert.equal(await page.evaluate(() => window.recordingLinkMicCalls), 1);
    assert.equal(await page.evaluate(() => location.hash), "");
    await page.waitForFunction(() => document.getElementById("stop").hidden);
    assert.deepEqual(writes, ["/api/conversations/dm/messages"]);
    assert.deepEqual(errors, []);
    console.log(`OK ${width} px, ${theme}: Aufnahmeleiste mit Uhr, Hash leer, Neuladen ohne Aufnahme, kodierte Kennung, laufende Aufnahme geschützt, Stopp nur als Chip, unbekanntes Ziel mit Hinweis, laufende Antwort abgewiesen, keine Browserfehler`);
    await context.close();
  }
} finally {
  await browser.close();
}
