// Gemeinsame Helfer und Erwartungen der Browser-Durchläufe
// (scripts/web-check-shared.ts) ohne Chrome. Die Durchläufe selbst laufen
// nicht in der CI; diese Tests binden ihre Erwartungen an index.html und
// app.js und stellen den Wettlauf um das gemerkte Gespräch als Modell nach.
import { describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
  COMPOSER_BUTTONS, SIDEBAR_META_READER, composerNeighbours, createRememberedNavigation, createTurnHold, isRecentSidebarMeta, sidebarMetaExpression,
  waitUntil,
  type CdpSend, type SidebarMeta,
} from "../scripts/web-check-shared";
import { setup, settle, WEB } from "./app-mobile-fixture";

const ROOT = resolve(import.meta.dir, "..");
const read = (path: string) => readFile(resolve(ROOT, path), "utf8");
const KEY = "tybo-last-conversation";

/**
 * Modell des Wettlaufs: Die zuvor geladene Seite ist noch im Start. Zwischen
 * dem Beginn der Navigation und dem neuen Dokument öffnet sie ihr eigenes
 * Gespräch und merkt es sich. Das neue Dokument führt zuerst die
 * eingeschleusten Skripte aus und liest dann den Merker.
 */
function racingBrowser(oldPageOpens: string, options: { gotoFails?: boolean; identifier?: unknown } = {}) {
  const storage = new Map<string, string>();
  const localStorage = { setItem(key: string, value: string) { storage.set(key, value); } };
  const injected = new Map<string, string>();
  const calls: string[] = [];
  let serial = 0;
  let seenAtStart: string | undefined;
  const field = (params: object | undefined, name: string) => (params as Record<string, unknown> | undefined)?.[name];
  const cdp: CdpSend = async (method, params) => {
    calls.push(method);
    if (method === "Page.addScriptToEvaluateOnNewDocument") {
      const identifier = "identifier" in options ? options.identifier : String(++serial);
      if (typeof identifier === "string") injected.set(identifier, String(field(params, "source")));
      return { identifier };
    }
    if (method === "Page.removeScriptToEvaluateOnNewDocument") {
      injected.delete(String(field(params, "identifier")));
      return {};
    }
    throw new Error(`unerwarteter Aufruf ${method}`);
  };
  const goto = async (_url: string) => {
    calls.push("goto");
    if (options.gotoFails) throw new Error("Navigation gescheitert");
    storage.set(KEY, oldPageOpens);
    for (const source of injected.values()) new Function("localStorage", source)(localStorage);
    seenAtStart = storage.get(KEY);
  };
  /** Früherer Weg der Durchläufe: Merker in die noch startende Seite schreiben, dann navigieren */
  const writeThenGoto = async (url: string, id: string) => {
    storage.set(KEY, id);
    await goto(url);
  };
  return { cdp, goto, writeThenGoto, injected, calls, seenAtStart: () => seenAtStart };
}

describe("Gemerktes Gespräch für den nächsten Seitenaufruf", () => {
  test("übersteht den Start der vorigen Seite; der frühere Weg verliert den Wettlauf", async () => {
    const before = racingBrowser("web-der-alten-seite");
    await before.writeThenGoto("http://127.0.0.1:1/", "topic-12");
    expect(before.seenAtStart()).toBe("web-der-alten-seite");

    const browser = racingBrowser("web-der-alten-seite");
    const gotoRemembered = createRememberedNavigation({ cdp: browser.cdp, goto: browser.goto, key: KEY });
    await gotoRemembered("http://127.0.0.1:1/", "topic-12");
    expect(browser.seenAtStart()).toBe("topic-12");
    expect(browser.calls).toEqual(["Page.addScriptToEvaluateOnNewDocument", "goto", "Page.removeScriptToEvaluateOnNewDocument"]);
  });

  test("gilt nur für diese eine Navigation, auch wenn sie scheitert", async () => {
    const browser = racingBrowser("web-der-alten-seite");
    const gotoRemembered = createRememberedNavigation({ cdp: browser.cdp, goto: browser.goto, key: KEY });
    await gotoRemembered("http://127.0.0.1:1/", "topic-60");
    expect(browser.injected.size).toBe(0);
    await browser.goto("http://127.0.0.1:1/");
    expect(browser.seenAtStart()).toBe("web-der-alten-seite");

    const failing = racingBrowser("web-der-alten-seite", { gotoFails: true });
    const failingGoto = createRememberedNavigation({ cdp: failing.cdp, goto: failing.goto, key: KEY });
    await expect(failingGoto("http://127.0.0.1:1/", "topic-60")).rejects.toThrow("Navigation gescheitert");
    expect(failing.injected.size).toBe(0);
    expect(failing.calls.at(-1)).toBe("Page.removeScriptToEvaluateOnNewDocument");
  });

  test("ohne Kennung vom Browser wird nicht navigiert", async () => {
    const browser = racingBrowser("web-der-alten-seite", { identifier: undefined });
    const gotoRemembered = createRememberedNavigation({ cdp: browser.cdp, goto: browser.goto, key: KEY });
    await expect(gotoRemembered("http://127.0.0.1:1/", "topic-12")).rejects.toThrow("keine Kennung");
    expect(browser.calls).toEqual(["Page.addScriptToEvaluateOnNewDocument"]);
  });

  test("Schlüssel und Kennung sind als Text eingebettet; ein gesperrter Speicher stört nicht", async () => {
    const sources: string[] = [];
    const cdp: CdpSend = async (method, params) => {
      if (method === "Page.addScriptToEvaluateOnNewDocument") sources.push(String((params as { source?: unknown }).source));
      return { identifier: "1" };
    };
    await createRememberedNavigation({ cdp, goto: async () => {}, key: 'schlüssel"mit' })("http://127.0.0.1:1/", 'a"); alert(1); ("');
    const written: string[][] = [];
    new Function("localStorage", sources[0]!)({ setItem: (key: string, value: string) => written.push([key, value]) });
    expect(written).toEqual([['schlüssel"mit', 'a"); alert(1); ("']]);
    expect(() => new Function("localStorage", sources[0]!)({ setItem() { throw new Error("gesperrt"); } })).not.toThrow();
  });

  test("kein Durchlauf schreibt den Merker noch selbst in die laufende Seite", async () => {
    const app = await read("src/web/public/app.js");
    const key = /const LAST_CONVERSATION_KEY = "([^"]+)";/.exec(app)?.[1];
    expect(key).toBe(KEY);
    const scripts = [...new Bun.Glob("scripts/{web-*-check,setup-browser-check}.ts").scanSync(ROOT)].sort();
    expect(scripts).toContain("scripts/web-browser-check.ts");
    for (const path of scripts) {
      const source = await read(path);
      expect({ path, direct: /localStorage\.setItem\([^)\n]*(LAST_KEY|tybo-last-conversation)/.test(source) }).toEqual({ path, direct: false });
    }
    const browserCheck = await read("scripts/web-browser-check.ts");
    expect(browserCheck).toContain(`const LAST_KEY = "${KEY}";`);
    expect(browserCheck).toContain("createRememberedNavigation({ cdp, goto, key: LAST_KEY })");
    expect(browserCheck.match(/await gotoRemembered\(/g)?.length ?? 0).toBeGreaterThanOrEqual(16);
  });
});

describe("Warten auf den Start der Seite", () => {
  test("waitUntil sieht einen Zustand, der erst nach dem ersten Blick eintritt", async () => {
    // Wie der Ereignisstrom nach der Anmeldung: beim ersten Blick noch 0, kurz darauf offen
    let streams = 0;
    let looks = 0;
    setTimeout(() => { streams = 1; }, 20);
    expect(streams > 0).toBe(false);
    expect(await waitUntil(() => { looks++; return streams > 0; }, 2000, 5)).toBe(true);
    expect(looks).toBeGreaterThan(1);
  });

  test("waitUntil gibt nach der Frist auf, schaut aber mindestens einmal und wartet auf Zusagen", async () => {
    let looks = 0;
    expect(await waitUntil(() => { looks++; return false; }, 30, 5)).toBe(false);
    expect(looks).toBeGreaterThan(1);
    expect(await waitUntil(() => true, 0)).toBe(true);
    expect(await waitUntil(async () => { await Bun.sleep(1); return true; }, 0)).toBe(true);
    expect(await waitUntil(async () => false, 0)).toBe(false);
  });

  test("der Browser-Durchlauf liest Serverzähler und Seitenleiste nicht mehr mit einem einzelnen Blick", async () => {
    const source = await read("scripts/web-browser-check.ts");
    const counters = source.match(/.{0,20}\.eventStreamCount\(\)/g) ?? [];
    expect(counters.length).toBeGreaterThan(0);
    for (const use of counters) expect(use).toContain("waitUntil(() => ");
    expect(source).toContain(`const clickEntry = async (id: string) => {
  await waitFor(\`document.querySelector('.conversation[data-id="\${id}"]')\`);`);
  });
});

describe("Antwort der Attrappe offen halten", () => {
  const fakeChat = () => {
    const turns: string[] = [];
    return { turns, stop: () => true, runTurn: async (options: { text: string }) => { turns.push(options.text); return { text: `Antwort auf ${options.text}` }; } };
  };

  test("eine gehaltene Antwort endet erst nach der Freigabe, mit unverändertem Ergebnis", async () => {
    const hold = createTurnHold();
    const inner = fakeChat();
    const chat = hold.wrap(inner);
    expect(chat.stop).toBe(inner.stop);
    hold.hold();
    let done = false;
    const turn = chat.runTurn({ text: "Probe" }).then(result => { done = true; return result; });
    // Länger als jedes Zeitfenster der Attrappe: Die Antwort läuft, bis das Skript freigibt
    await Bun.sleep(30);
    expect(inner.turns).toEqual(["Probe"]);
    expect(done).toBe(false);
    hold.release();
    expect(await turn).toEqual({ text: "Antwort auf Probe" });
    expect(done).toBe(true);
  });

  test("ohne Halten und nach der Freigabe laufen Antworten wie zuvor durch", async () => {
    const hold = createTurnHold();
    const chat = hold.wrap(fakeChat());
    hold.release();
    expect(await chat.runTurn({ text: "eins" })).toEqual({ text: "Antwort auf eins" });
    hold.hold();
    hold.hold();
    hold.release();
    expect(await chat.runTurn({ text: "zwei" })).toEqual({ text: "Antwort auf zwei" });
  });

  test("Fehler der Attrappe kommen durch, auch während gehalten wird", async () => {
    const hold = createTurnHold();
    const chat = hold.wrap({ runTurn: async (_options: { text: string }): Promise<{ text: string }> => { throw new Error("Motor fehlt"); } });
    hold.hold();
    await expect(chat.runTurn({ text: "Probe" })).rejects.toThrow("Motor fehlt");
    hold.release();
  });

  test("der Abschnitt Motor hält die Antwort, solange er „während einer Antwort“ prüft", async () => {
    const source = await read("scripts/web-browser-check.ts");
    const held = source.indexOf("turns.hold();");
    const checked = source.indexOf("während einer Antwort Wahl gesperrt, Hinweis und Link erreichbar");
    const released = source.indexOf("turns.release();");
    expect(held).toBeGreaterThan(0);
    expect(checked).toBeGreaterThan(held);
    expect(released).toBeGreaterThan(checked);
    expect(source).toContain("chat: turns.wrap(createFakeChat(engineExample)), telegramChat: turns.wrap(createFakeChat(engineExample))");
  });
});

describe("Knöpfe der Eingabe", () => {
  test("Reihenfolge entspricht index.html, als direkte Geschwister", async () => {
    const html = await read("src/web/public/index.html");
    // Nur die Knöpfe rechts vom Textfeld; die Büroklammer steht links davor
    const input = html.indexOf('<textarea id="input"');
    expect(input).toBeGreaterThan(0);
    const buttons = [...html.matchAll(/<button\b[^>]*>/g)]
      .filter(tag => tag.index > input && /\bclass="round-button\b/.test(tag[0]))
      .map(tag => ({ id: /\bid="([^"]+)"/.exec(tag[0])?.[1], start: tag.index }));
    expect(buttons.map(button => button.id)).toEqual([...COMPOSER_BUTTONS]);
    for (let i = 1; i < buttons.length; i++) {
      const closed = html.indexOf("</button>", buttons[i - 1]!.start) + "</button>".length;
      expect({ before: buttons[i]!.id, between: html.slice(closed, buttons[i]!.start).trim() }).toEqual({ before: buttons[i]!.id, between: "" });
    }
  });

  test("Telefonhörer steht zwischen Sprechen und Senden", () => {
    expect(composerNeighbours("talk")).toEqual({ prev: "record", next: "call" });
    expect(composerNeighbours("call")).toEqual({ prev: "talk", next: "send" });
    expect(composerNeighbours("record").prev).toBeNull();
    expect(composerNeighbours("stop").next).toBeNull();
  });

  test("Sprechmodus und Telefonhörer prüfen die Nachbarn über dieselbe Erwartung", async () => {
    for (const path of ["scripts/web-sprechmodus-check.ts", "scripts/web-telefonhoerer-check.ts"]) {
      const source = await read(path);
      expect({ path, shared: source.includes('import { composerNeighbours } from "./web-check-shared";') }).toEqual({ path, shared: true });
      expect({ path, fixed: /button\.(next|prev|after) === "/.test(source) }).toEqual({ path, fixed: false });
    }
    expect(await read("scripts/web-sprechmodus-check.ts")).toContain('button.next === composerNeighbours("talk").next && button.after === composerNeighbours("call").next');
    expect(await read("scripts/web-telefonhoerer-check.ts")).toContain('button.prev === composerNeighbours("call").prev && button.next === composerNeighbours("call").next');
  });
});

describe("Zeile unter einem Eintrag der Seitenleiste", () => {
  const readMeta = new Function(`return ${SIDEBAR_META_READER}`)() as (meta: unknown) => SidebarMeta;
  const research = { agent: "research", name: "Research" };

  test("app.js zeigt bei einem frischen Web-Gespräch Agent und letzte Aktivität", async () => {
    const app = setup({ stored: WEB, topics: [], conversations: [{ id: WEB, agent: "research", title: "Neues Gespräch", updatedAt: new Date().toISOString() }] });
    await settle();
    const meta = readMeta(app.entry(WEB).children[1]);
    expect(meta).toEqual({ agent: "research", name: "Research", time: "gerade eben", text: "Researchgerade eben" });
    expect(isRecentSidebarMeta(meta, research)).toBe(true);
    // Stand vor Issue #609, den der Browser-Durchlauf noch erwartet hatte: nur der Name
    expect(meta.text).not.toBe("Research");
  });

  test("ohne Zeit, mit fremdem Agenten, älterer Zeit oder weiterem Text passt die Zeile nicht", () => {
    const fresh: SidebarMeta = { agent: "research", name: "Research", time: "gerade eben", text: "Researchgerade eben" };
    expect(isRecentSidebarMeta(fresh, research)).toBe(true);
    expect(isRecentSidebarMeta({ ...fresh, time: "vor 3 Min.", text: "Researchvor 3 Min." }, research)).toBe(true);
    expect(isRecentSidebarMeta({ ...fresh, time: "", text: "Research" }, research)).toBe(false);
    expect(isRecentSidebarMeta({ ...fresh, time: "gestern", text: "Researchgestern" }, research)).toBe(false);
    expect(isRecentSidebarMeta({ ...fresh, agent: "general" }, research)).toBe(false);
    expect(isRecentSidebarMeta({ ...fresh, name: "General", text: "Generalgerade eben" }, research)).toBe(false);
    expect(isRecentSidebarMeta({ ...fresh, text: "Researchgerade ebenEntwurf" }, research)).toBe(false);
  });

  test("der Browser-Durchlauf liest die Zeile mit demselben Leser", async () => {
    expect(sidebarMetaExpression('#liste .conversation-meta')).toBe(`${SIDEBAR_META_READER}(document.querySelector("#liste .conversation-meta"))`);
    const source = await read("scripts/web-browser-check.ts");
    expect(source).toContain('sidebarMetaExpression("#conversation-list .conversation .conversation-meta")');
    expect(source).toContain('isRecentSidebarMeta(createdMeta, { agent: "research", name: "Research" })');
    expect(source).not.toContain('m.textContent === "Research"');
  });
});
