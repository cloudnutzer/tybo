#!/usr/bin/env bun
// Issue #863: synthetische Browserprobe gegen web:dev auf Port 3199, keine Produktfreigabe.
// Kontoansicht: WEB_DEV_AGY_ACCOUNT=1 beim Server, hier --account.
// Puppeteer bleibt ein lokales Prüfwerkzeug, optional über PUPPETEER_MODULE.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";

const { default: puppeteer } = await import(process.env.PUPPETEER_MODULE || "puppeteer-core");
const account = process.argv.includes("--account");
const out = join(import.meta.dir, "../docs/webui/screenshots/issue-863");
const screenshots = process.argv.includes("--screenshots");
if (screenshots) await mkdir(out, { recursive: true });
const browser = await puppeteer.launch({ headless: true,
  executablePath: process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  args: ["--no-first-run", "--no-default-browser-check"] });
let checks = 0;
try {
  for (const width of [1280, 390]) for (const theme of ["light", "dark"]) {
    const context = await browser.createBrowserContext();
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.setViewport({ width, height: 900, deviceScaleFactor: 1 });
    await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: theme }]);
    await page.goto("http://127.0.0.1:3199/");
    const api = (url, method = "GET", body) => page.evaluate(async (url, method, body) => {
      const response = await fetch(url, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: response.status, body: await response.json() };
    }, url, method, body);
    assert.equal((await api("/api/login", "POST", { password: process.env.WEB_DEV_PASSWORD || "dev-passwort-123" })).status, 200);
    const demoRelease = (await api("/api/settings")).body.engineOptions.agy;
    assert.deepEqual(demoRelease, { auth: account ? "account" : "apiKey", released: !account });
    if (!account) assert.equal((await api("/api/settings", "PATCH", {
      engine: { default: "claude", agy: { model: null, effort: null } }, agents: { research: { engine: null } },
    })).status, 200);
    const go = async route => {
      await page.goto("http://127.0.0.1:3199/" + route);
      await page.waitForSelector(route.endsWith("agenten") ? ".settings-agent" : route.includes("einstellungen") ? "#settings-panel .settings-field" : "#input");
    };
    const check = (value, message) => { assert.ok(value, `${width} ${theme}: ${message}`); checks++; };
    const shot = async (name, selector) => {
      if (selector) await page.$eval(selector, e => e.scrollIntoView({ block: "center" }));
      if (screenshots) await page.screenshot({ path: join(out, `${account ? "konto" : "schluessel"}-${width}-${theme}-${name}.png`) });
    };
    const click = async selector => {
      try {
        // Einstellungen rendern nach jeder Auswahl neu. Einen frischen Knoten
        // bedienen; den Erfolg prüfen die folgenden API-/DOM-Abfragen.
        await page.waitForSelector(selector, { visible: true });
        if (selector.startsWith('[data-focus-key="save:')) {
          // Tastaturbedienung übersteht das Neuzeichnen während des Scrollens.
          await page.focus(selector);
          await page.keyboard.press("Enter");
        } else await page.click(selector);
      }
      catch (error) {
        console.error("Klick fehlgeschlagen", width, theme, selector, await page.$eval(selector, e => ({ disabled: e.disabled, text: e.textContent, rect: e.getBoundingClientRect().toJSON() })));
        await shot("fehler");
        throw error;
      }
    };
    const layout = async () => check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "keine seitlich überlaufende Seite");
    await go("#/einstellungen/modelle");
    await page.waitForSelector('.settings-motor-usage [data-engine="agy"]');
    const select = "#settings-g-engine-default";
    const option = await page.$eval(select, e => { const o = [...e.options].find(o => o.value === "agy"); return { text: o.textContent, disabled: o.disabled }; });
    check(option.text.includes("Google Antigravity"), "Motor beschriftet");
    check(option.disabled === account, "Freigabe passend zur Anmeldeart");
    const usage = await page.$eval('.settings-motor-usage [data-engine="agy"]', e => e.textContent);
    if (account) {
      for (const text of ["Google-Konto, Abo-Kontingent", "5 Stunden, neon", "Woche, neon", "5 Stunden, hydrogen: unbekannt", "0 Credits", "Zusatzcredits ausgeschaltet", "Konto und Anmeldung zeigt tybo pruefen", "Quelle:"])
        check(usage.includes(text), text);
      check(!/\$|kostenlos|erschöpft/.test(usage), "kein Dollarrest oder Credits-Sperrhinweis im Kontomodus");
      check((await api("/api/models")).body.agy.models.length === 0, "kein erfundener Kontokatalog");
    } else {
      check(usage.includes("4,30 $") && usage.includes("Schlüssel, bezahlt je Verbrauch"), "Schlüsselbudget sichtbar");
      await page.select(select, "agy");
      await page.select("#settings-g-engine-agyModel", "gemini-4-neon");
      await page.select("#settings-g-engine-agyEffort", "medium");
      await click('[data-focus-key="save:section-engine"]');
      await page.waitForFunction(async () => (await (await fetch("/api/settings")).json()).settings.engine?.default === "agy");
      await page.reload();
      await page.waitForSelector(select);
      check(await page.$eval(select, e => e.value === "agy"), "Standard nach Neuladen gewählt");
      check(await page.$eval("#settings-g-engine-agyModel", e => e.value === "gemini-4-neon"), "Modell nach Neuladen gewählt");
    }
    await page.focus(select);
    await page.keyboard.press("Tab");
    await page.keyboard.down("Shift");
    await page.keyboard.press("Tab");
    await page.keyboard.up("Shift");
    check(await page.$eval(select, e => document.activeElement === e && getComputedStyle(e).outlineStyle !== "none" && e.labels.length > 0), "Tastaturfokus und Label vorhanden");
    await layout();
    await shot("verbrauch", '.settings-motor-usage [data-engine="agy"]');
    await shot("auswahl", select);
    console.log(`OK ${width} px, ${theme}: Modelle, Verbrauch, Fokus`);

    if (account) {
      await go("#/einstellungen/agenten");
      await click('[data-focus-key="agent:research"]');
      check(await page.$eval("#settings-engine-research", e => [...e.options].find(o => o.value === "agy").disabled), "account auch beim Agent gesperrt");
      await shot("agent-gesperrt", "#settings-engine-research");
      const response = await api("/api/conversations", "POST", { agent: "research" });
      check(response.status === 201, "synthetisches Kontoprüfgespräch angelegt");
      const id = response.body.id ?? response.body.conversation?.id;
      await go("#/gespraech/" + id);
      await click("#engine-name");
      await page.waitForSelector('#engine-menu:not([hidden]) [data-engine-choice="agy"]', { visible: true });
      await page.waitForFunction(() => document.querySelector('[data-engine-choice="agy"]')?.textContent.includes("Konto und Anmeldung zeigt tybo pruefen"));
      check(await page.$eval('[data-engine-choice="agy"]', e => e.getAttribute("aria-disabled") === "true" && e.textContent.includes("Konto und Anmeldung zeigt tybo pruefen")), "account im Gespräch gesperrt und Identität unbekannt");
      await layout();
      await shot("menue-gesperrt");
      await page.keyboard.press("Escape");

      // Nur eine Browser-Antwort ersetzen: synthetischer Sperrzustand, kein Kontoereignis.
      const blocked = (await api("/api/engines")).body;
      blocked.availability.find(a => a.engine === "agy").message = "agy: Der Konto-Zugang ist gesperrt. agy wird für diese Bindung übersprungen.";
      await page.setRequestInterception(true);
      page.on("request", request => {
        if (new URL(request.url()).pathname === "/api/engines") void request.respond({ status: 200, contentType: "application/json", body: JSON.stringify(blocked) });
        else void request.continue();
      });
      await go("#/einstellungen/modelle");
      await page.waitForFunction(() => document.querySelector('.settings-engines [data-engine="agy"]')?.textContent.includes("Konto-Zugang ist gesperrt"));
      check(await page.$eval(select, e => [...e.options].find(o => o.value === "agy").disabled), "synthetische Zugangssperre bleibt nicht auswählbar");
      check(await page.$eval('.settings-engines [data-engine="agy"] .settings-key-name', e => e.getBoundingClientRect().height <= 2 * parseFloat(getComputedStyle(e).lineHeight)), "Motorname bleibt bei langem Sperrtext lesbar");
      await layout();
      await shot("synthetische-zugangssperre", '.settings-engines [data-engine="agy"]');
    } else {
      await go("#/einstellungen/agenten");
      await click('[data-focus-key="agent:research"]');
      await page.select("#settings-engine-research", "agy");
      await click('[data-focus-key="save:research"]');
      await page.waitForFunction(async () => (await (await fetch("/api/settings")).json()).settings.agents?.research?.engine === "agy");
      check(await page.$eval("#settings-model-research", e => e.disabled), "Agent nutzt Motormodell");
      check(await page.$eval('[data-focus-key="agent:research"] .settings-agent-meta', e => e.textContent.includes("Google Antigravity") && e.textContent.includes("gemini-4-neon") && !e.textContent.includes("claude")), "Agentenübersicht nennt den gespeicherten Motor und sein Modell");
      await layout();
      await shot("agent", "#settings-engine-research");
      const response = await api("/api/conversations", "POST", { agent: "research" });
      check(response.status === 201, "Prüfgespräch angelegt");
      const id = response.body.id ?? response.body.conversation?.id;
      assert.ok(id, "Gesprächskennung fehlt");
      await go("#/gespraech/" + id);
      await page.waitForFunction(() => document.getElementById("engine-name").textContent.includes("Google Antigravity"));
      await page.type("#input", "Synthetische agy-Anzeigeprobe");
      await page.keyboard.press("Enter");
      await page.waitForFunction(() => document.querySelector(".messages")?.textContent.includes("Schlüssel, bezahlt je Verbrauch"), { timeout: 20000 });
      await layout();
      await shot("antwort", "#engine-name");
      await click("#engine-name");
      await page.waitForSelector('#engine-menu:not([hidden]) [data-engine-choice="agy"]', { visible: true });
      await page.waitForFunction(() => document.querySelector('[data-engine-choice="agy"]')?.textContent.includes("Schlüssel, bezahlt je Verbrauch"));
      const menu = await page.$eval('[data-engine-choice="agy"]', e => ({ text: e.textContent, height: e.getBoundingClientRect().height }));
      await shot("menue");
      check(menu.text.includes("Schlüssel, bezahlt je Verbrauch") && menu.height >= 44, "Menü beschriftet, mindestens 44 Pixel hoch: " + JSON.stringify(menu));
      await page.keyboard.press("Escape");
      check(await page.$eval("#engine-name", e => document.activeElement === e), "Escape gibt Fokus zurück");
    }
    check(errors.length === 0, "keine Browserfehler: " + errors.join(", "));
    console.log(`OK ${account ? "Konto" : "Schlüssel"}, ${width} px, ${theme}`);
    await context.close();
  }
  console.log(`${checks} Browserprüfungen bestanden. Demo-Freigabe, Kontingente und Zugangssperre sind synthetisch; keine Live-Abnahme.`);
} finally { await browser.close(); }
