/**
 * Issue #1061: Die Schlüssel-Seite der WebUI sperrt die Variablen des
 * Bauordners. Einschalten und Pfad gehen nur über die Einrichtung am Rechner,
 * denn der Pfad entscheidet über Schreibrechte von Claude Code. Die Ablehnung
 * nennt deshalb den Schritt der Einrichtung und nicht die .env: Ein Eintrag
 * von Hand legte den Ordner nicht an.
 *
 * Drei Ebenen:
 * - Der echte Server mit createBotKeys und einer .env im temporären Ordner,
 *   nie die echte .env (wie tests/web-keys-api.test.ts). Der Server lauscht
 *   auf einem zufälligen Port.
 * - createKeysApi allein mit einer .env im Speicher: die Reihenfolge der
 *   Prüfungen (Tunnel, Name, Sperre, erst dann .env und Opt-in).
 * - Der Reiter „Schlüssel“ aus settings.js mit einer kleinen DOM-Attrappe und
 *   derselben API (wie tests/web-app-keys.test.ts): Hinweis je Zeile und
 *   Hinweis der Gruppe.
 */

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createBotKeys } from "../src/web/bot-keys";
import { createKeysApi, KEYS_TEXT, type KeysPort } from "../src/web/keys";
import type { WebServer } from "../src/web/server";
import { TYBO_BRAND } from "./brand-fixture";
import { topicServer } from "./topic-fixture";

// Echter Pfad: unter macOS ist der Temp-Ordner ein Symlink
const root = await realpath(await mkdtemp(join(tmpdir(), "tybo-bo-keys-")));
afterAll(() => rm(root, { recursive: true, force: true }));
const servers: WebServer[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) await server.stop({ graceMs: 50 });
});

// Erfundene Werte, eindeutig, damit sie nirgends zufällig vorkommen
const OLD_ANTHROPIC = "sk-ant-test-Bauordner-Keys-alt-3K7m";
const NEW_ANTHROPIC = "sk-ant-test-Bauordner-Keys-neu-8P2x";
const STORED_PATH = "/Users/demo/tybo-projekte";
const OTHER_PATH = "/Users/demo/dokumente";
const FOLDER_LINES = ["TYBO_BAUORDNER=true", `TYBO_BAUORDNER_PFAD=${STORED_PATH}`, "TYBO_BAUORDNER_PAKETE=true"];

/** Alles, was das Kernmodul liest */
const FOLDER_NAMES = ["TYBO_BAUORDNER", "TYBO_BAUORDNER_PFAD", "TYBO_BAUORDNER_PAKETE", "TYBO_BAUORDNER_BEFEHLE"];
/** Erfundene Namen mit demselben Anfang: es zählt der Anfang, keine feste Liste */
const INVENTED_NAMES = ["TYBO_BAUORDNER_NEU", "TYBO_BAUORDNERX"];
/** Gesperrt aus einem anderen Grund: Zugang zu WebUI und Telegram */
const ACCESS_NAMES = ["WEB_PASSWORD", "WEB_ALLOW_KEY_EDIT", "WEB_ENABLED", "WEB_UNBEKANNT", "TELEGRAM_BOT_TOKEN", "TELEGRAM_USER_ID"];

// Wortlaut der beiden Ablehnungen, hier ausgeschrieben: vertauschte oder angeglichene Texte fielen sonst nicht auf
const LOCKED_FOLDER = "Der Bauordner lässt sich nicht über die WebUI ändern. Bitte am Rechner „tybo setup bauordner“ ausführen.";
const LOCKED_ACCESS = "Diese Variable lässt sich nicht über die WebUI ändern. Bitte direkt in .env bearbeiten.";

let counter = 0;

/** Server mit eigener .env; folder: der Bauordner steht schon darin, optIn: Schlüssel sind über die WebUI änderbar */
async function setup(options: { folder?: boolean; optIn?: boolean } = {}) {
  const folder = options.folder ?? true;
  const optIn = options.optIn ?? true;
  const dir = join(root, `fall-${++counter}`);
  await mkdir(dir, { recursive: true });
  const envPath = join(dir, ".env");
  const content = [
    "# tybo",
    `ANTHROPIC_API_KEY=${OLD_ANTHROPIC}`,
    "WEB_ENABLED=true",
    ...(optIn ? ["WEB_ALLOW_KEY_EDIT=true"] : []),
    ...(folder ? FOLDER_LINES : []),
    "",
  ].join("\n");
  await writeFile(envPath, content, { mode: 0o600 });
  // Laufender Prozess: Stand beim Start, gleich der Datei
  const running: Record<string, string> = {
    ANTHROPIC_API_KEY: OLD_ANTHROPIC,
    ...(optIn ? { WEB_ALLOW_KEY_EDIT: "true" } : {}),
    ...(folder ? { TYBO_BAUORDNER: "true", TYBO_BAUORDNER_PFAD: STORED_PATH, TYBO_BAUORDNER_PAKETE: "true" } : {}),
  };
  const ctx = await topicServer(root, servers, null, { keys: createBotKeys(running, { envPath }) });
  return { ...ctx, envPath, content, dir };
}

async function backupCount(dir: string): Promise<number> {
  return (await readdir(join(dir, "data", "backups")).catch(() => [])).length;
}

describe("Schlüssel-API: Variablen des Bauordners", () => {
  test("der Text für den Bauordner nennt den Schritt der Einrichtung, der für die übrigen Sperren weiter die .env", () => {
    expect(KEYS_TEXT.lockedBuildFolder).toBe(LOCKED_FOLDER);
    expect(KEYS_TEXT.locked).toBe(LOCKED_ACCESS);
    // Ein Eintrag von Hand in der .env legt den Ordner nicht an: der Text schickt niemanden dorthin
    expect(KEYS_TEXT.lockedBuildFolder).toContain("tybo setup bauordner");
    expect(KEYS_TEXT.lockedBuildFolder).not.toContain(".env");
    expect(KEYS_TEXT.locked).toContain(".env");
  });

  test("Setzen und Löschen von TYBO_BAUORDNER_PFAD wird abgelehnt, die .env bleibt unverändert", async () => {
    const ctx = await setup();
    const put = await ctx.api("/api/keys/TYBO_BAUORDNER_PFAD", "PUT", { value: OTHER_PATH });
    expect(put.status).toBe(403);
    expect(await put.json()).toEqual({ error: LOCKED_FOLDER, locked: true });
    const remove = await ctx.api("/api/keys/TYBO_BAUORDNER_PFAD", "DELETE");
    expect(remove.status).toBe(403);
    expect(await remove.json()).toEqual({ error: LOCKED_FOLDER, locked: true });
    expect(await readFile(ctx.envPath, "utf8")).toBe(ctx.content);
    expect(await backupCount(ctx.dir)).toBe(0);
    // Weder der abgelehnte noch der gespeicherte Pfad steht im Log
    expect(ctx.logs.join("\n")).not.toContain("/Users/demo");
    // Die Ablehnung liegt an der Sperre: ein anderer Schlüssel lässt sich mit demselben Opt-in ändern
    expect((await ctx.api("/api/keys/ANTHROPIC_API_KEY", "PUT", { value: NEW_ANTHROPIC })).status).toBe(200);
    const after = await readFile(ctx.envPath, "utf8");
    expect(after).toContain(`ANTHROPIC_API_KEY=${NEW_ANTHROPIC}`);
    for (const line of FOLDER_LINES) expect(after.split("\n")).toContain(line);
  });

  test.each([...FOLDER_NAMES, ...INVENTED_NAMES])(
    "%s ist gesperrt, mit und ohne Opt-in, vorhanden oder nicht",
    async name => {
      for (const options of [{}, { optIn: false }, { folder: false }, { folder: false, optIn: false }]) {
        const ctx = await setup(options);
        for (const value of ["true", "false", "aus", OTHER_PATH]) {
          const put = await ctx.api(`/api/keys/${name}`, "PUT", { value });
          expect(put.status).toBe(403);
          expect(await put.json()).toEqual({ error: LOCKED_FOLDER, locked: true });
        }
        const remove = await ctx.api(`/api/keys/${name}`, "DELETE");
        expect(remove.status).toBe(403);
        expect(await remove.json()).toEqual({ error: LOCKED_FOLDER, locked: true });
        expect(await readFile(ctx.envPath, "utf8")).toBe(ctx.content);
        expect(await backupCount(ctx.dir)).toBe(0);
        // Kein Wert aus der Anfrage oder der .env im Log
        expect(ctx.logs.join("\n")).not.toContain("/Users/demo");
      }
    }
  );

  test("andere gesperrte Namen behalten den allgemeinen Text mit dem Verweis auf die .env", async () => {
    for (const options of [{}, { optIn: false }]) {
      const ctx = await setup(options);
      for (const name of ACCESS_NAMES) {
        const put = await ctx.api(`/api/keys/${name}`, "PUT", { value: "anders-als-vorher" });
        expect(put.status).toBe(403);
        expect(await put.json()).toEqual({ error: LOCKED_ACCESS, locked: true });
        const remove = await ctx.api(`/api/keys/${name}`, "DELETE");
        expect(remove.status).toBe(403);
        expect(await remove.json()).toEqual({ error: LOCKED_ACCESS, locked: true });
      }
      expect(await readFile(ctx.envPath, "utf8")).toBe(ctx.content);
      expect(await backupCount(ctx.dir)).toBe(0);
    }
  });

  test("Namen, die nur ähnlich beginnen, sind nicht gesperrt: ohne Opt-in schreibgeschützt, mit Opt-in änderbar", async () => {
    const closed = await setup({ optIn: false });
    for (const name of ["TYBO_BAUORDNE", "TYBO_BAU_ORDNER", "MEIN_TYBO_BAUORDNER", "TYBO_ENGINE"]) {
      const put = await closed.api(`/api/keys/${name}`, "PUT", { value: "wert" });
      expect(put.status).toBe(403);
      // Weder der eine noch der andere Sperrtext, und kein locked
      expect(await put.json()).toEqual({ error: KEYS_TEXT.readOnly, editAllowed: false });
    }
    expect(await readFile(closed.envPath, "utf8")).toBe(closed.content);

    const open = await setup();
    expect((await open.api("/api/keys/TYBO_BAUORDNE", "PUT", { value: "wert" })).status).toBe(200);
    const after = (await readFile(open.envPath, "utf8")).split("\n");
    expect(after).toContain("TYBO_BAUORDNE=wert");
    for (const line of FOLDER_LINES) expect(after).toContain(line);
  });

  test("verkleidete Namen erreichen die Variablen nicht", async () => {
    const ctx = await setup();
    for (const name of ["tybo_bauordner_pfad", "TYBO%5FBAUORDNER_PFAD", "%54YBO_BAUORDNER_PFAD", "TYBO_BAUORDNER_PFAD%20", "X_KEY%0ATYBO_BAUORDNER"]) {
      const put = await ctx.api(`/api/keys/${name}`, "PUT", { value: OTHER_PATH });
      expect(put.status).toBe(400);
      expect((await put.json()).error).toBe(KEYS_TEXT.invalidName);
      expect((await ctx.api(`/api/keys/${name}`, "DELETE")).status).toBe(400);
    }
    expect(await readFile(ctx.envPath, "utf8")).toBe(ctx.content);
    expect(await backupCount(ctx.dir)).toBe(0);
  });

  test("auch über den Wert eines anderen Schlüssels kommt keine Zeile für den Bauordner in die .env", async () => {
    const ctx = await setup({ folder: false });
    for (const value of [`wert\nTYBO_BAUORDNER=true`, `wert\r\nTYBO_BAUORDNER_PFAD=${OTHER_PATH}`, `wert\rTYBO_BAUORDNER_BEFEHLE=sandbox`]) {
      const put = await ctx.api("/api/keys/EIGENER_WERT", "PUT", { value });
      expect(put.status).toBe(400);
      expect(JSON.stringify(await put.json())).not.toContain("TYBO_BAUORDNER");
    }
    expect(await readFile(ctx.envPath, "utf8")).toBe(ctx.content);
    expect(await backupCount(ctx.dir)).toBe(0);
    // Gegenprobe: derselbe Schlüssel nimmt einen Wert ohne Zeilenumbruch an
    expect((await ctx.api("/api/keys/EIGENER_WERT", "PUT", { value: "wert" })).status).toBe(200);
    const after = (await readFile(ctx.envPath, "utf8")).split("\n");
    expect(after).toContain("EIGENER_WERT=wert");
    expect(after.filter(line => line.includes("TYBO_BAUORDNER"))).toEqual([]);
  });

  test("die Liste zeigt sie als gesperrt und nennt kein Zeichen des Pfads", async () => {
    const ctx = await setup();
    const res = await ctx.api("/api/keys");
    expect(res.status).toBe(200);
    const raw = await res.text();
    expect(raw).not.toContain(STORED_PATH);
    expect(raw).not.toContain("/Users/demo");
    const body = JSON.parse(raw);
    expect(body.editAllowed).toBe(true);
    const byName = Object.fromEntries(body.keys.map((key: { name: string }) => [key.name, key]));
    for (const name of ["TYBO_BAUORDNER", "TYBO_BAUORDNER_PFAD", "TYBO_BAUORDNER_PAKETE"]) {
      // Nicht im Katalog: unter „Weitere“, ohne Beschreibung
      expect(byName[name]).toEqual({ name, group: "Weitere", description: null, set: true, last4: null, editable: false, locked: true, restartPending: false });
    }
    // Was nicht in der .env steht, erscheint nicht
    expect(byName.TYBO_BAUORDNER_BEFEHLE).toBeUndefined();
    // Vergleich: ein nicht gesperrter Schlüssel ist mit demselben Opt-in änderbar
    expect(byName.ANTHROPIC_API_KEY).toMatchObject({ editable: true, locked: false, last4: OLD_ANTHROPIC.slice(-4) });
  });
});

// ---------------------------------------------------------------------------
// Reihenfolge der Prüfungen
// ---------------------------------------------------------------------------

/** Inhalt der .env im Speicher; der Pfad ist lang genug, dass eine nicht gesperrte Variable ihre letzten Zeichen zeigte */
const MEMORY_ENV: Record<string, string> = {
  ANTHROPIC_API_KEY: OLD_ANTHROPIC,
  TELEGRAM_BOT_TOKEN: "000000000:platzhalter-hauptbot-B4u0",
  WEB_ENABLED: "true",
  WEB_ALLOW_KEY_EDIT: "true",
  TYBO_BAUORDNER: "true",
  TYBO_BAUORDNER_PFAD: STORED_PATH,
  TYBO_BAUORDNER_PAKETE: "true",
  TYBO_BAUORDNER_BEFEHLE: "aus",
  EIGENER_WERT: "platzhalter-eigener-wert-5678",
};

interface MemoryOptions {
  file?: Record<string, string>;
  /** Werte, mit denen der Prozess läuft; Standard: wie die .env beim Start */
  running?: Record<string, string>;
  /** WEB_ALLOW_KEY_EDIT beim Start */
  editAtStart?: boolean;
  /** Die .env lässt sich nicht lesen */
  readFails?: boolean;
}

/** createKeysApi mit einer .env im Speicher; zählt jeden Zugriff auf die Datei */
function memoryKeys(options: MemoryOptions = {}) {
  const file: Record<string, string> = { ...(options.file ?? MEMORY_ENV) };
  const atStart = options.running ?? { ...file };
  const calls = { read: 0, set: 0, remove: 0 };
  const logs: string[] = [];
  const port: KeysPort = {
    async read() {
      calls.read++;
      if (options.readFails) throw new Error("nicht lesbar");
      return { ...file };
    },
    async set(name, value) {
      calls.set++;
      file[name] = value;
    },
    async remove(name) {
      calls.remove++;
      const had = name in file;
      delete file[name];
      return had;
    },
    running: () => atStart,
    editEnabledAtStart: () => options.editAtStart ?? true,
  };
  const api = createKeysApi(port, message => {
    logs.push(message);
  });
  return { api, file, calls, logs };
}

describe("Schlüssel-API: Reihenfolge der Prüfungen", () => {
  const body = JSON.stringify({ value: OTHER_PATH });

  test("über den Tunnel kommt zuerst die Ablehnung für unterwegs, auch für den Bauordner und für ungültige Namen", async () => {
    const { api, file, calls, logs } = memoryKeys();
    const away = { status: 403, body: { error: KEYS_TEXT.homeOnly, editAllowed: false, homeOnly: true } };
    const names = [...FOLDER_NAMES, ...INVENTED_NAMES, "WEB_PASSWORD", "tybo_bauordner_pfad", "ANTHROPIC_API_KEY"];
    for (const name of names) {
      expect(await api.put(name, body, { tunneled: true })).toEqual(away);
      expect(await api.remove(name, { tunneled: true })).toEqual(away);
    }
    // Die .env wird dafür nicht einmal gelesen
    expect(calls).toEqual({ read: 0, set: 0, remove: 0 });
    expect(file).toEqual(MEMORY_ENV);
    expect(logs).toEqual(Array.from({ length: names.length * 2 }, () => "Schlüsseländerung über den Tunnel abgelehnt"));
  });

  test("im Heimnetz: erst der Name, dann die Sperre, erst danach .env und Opt-in", async () => {
    // .env nicht lesbar und kein Opt-in: für gesperrte Namen spielt beides keine Rolle
    const { api, file, calls, logs } = memoryKeys({ readFails: true, editAtStart: false });
    // Ungültige Schreibweisen mit dem Anfang des Bauordners: die Namensprüfung antwortet, nicht die Sperre
    for (const name of ["tybo_bauordner_pfad", "TYBO_BAUORDNER-PFAD", "TYBO_BAUORDNER PFAD", "TYBO_BAUORDNER_PFAD\n"]) {
      expect(await api.put(name, body)).toEqual({ status: 400, body: { error: KEYS_TEXT.invalidName } });
      expect(await api.remove(name)).toEqual({ status: 400, body: { error: KEYS_TEXT.invalidName } });
    }
    const folder = { status: 403, body: { error: LOCKED_FOLDER, locked: true } };
    for (const name of [...FOLDER_NAMES, ...INVENTED_NAMES]) {
      expect(await api.put(name, body)).toEqual(folder);
      expect(await api.remove(name)).toEqual(folder);
      // Auch der Inhalt der Anfrage wird nicht mehr angesehen
      expect(await api.put(name, "kein json")).toEqual(folder);
    }
    const access = { status: 403, body: { error: LOCKED_ACCESS, locked: true } };
    for (const name of ACCESS_NAMES) {
      expect(await api.put(name, body)).toEqual(access);
      expect(await api.remove(name)).toEqual(access);
    }
    expect(calls).toEqual({ read: 0, set: 0, remove: 0 });
    expect(logs).toEqual([]);
    // Gegenprobe: ein nicht gesperrter Name kommt bis zur .env
    expect(await api.put("ANTHROPIC_API_KEY", body)).toEqual({ status: 500, body: { error: KEYS_TEXT.notReadable } });
    expect(calls).toEqual({ read: 1, set: 0, remove: 0 });
    expect(file).toEqual(MEMORY_ENV);
  });

  test("die Liste nennt sie über den Tunnel und ohne Opt-in weiter als gesperrt, ohne ein Zeichen des Werts", async () => {
    const cases: Array<[MemoryOptions, boolean, string | null]> = [
      [{}, false, null],
      [{}, true, "tunnel"],
      [{ editAtStart: false }, false, "switch"],
    ];
    for (const [options, tunneled, reason] of cases) {
      const result = await memoryKeys(options).api.list({ tunneled });
      expect(result.status).toBe(200);
      expect(result.body.readOnlyReason).toBe(reason);
      const keys = result.body.keys as Array<Record<string, unknown>>;
      for (const name of FOLDER_NAMES) {
        expect(keys.find(key => key.name === name)).toEqual({ name, group: "Weitere", description: null, set: true, last4: null, editable: false, locked: true, restartPending: false });
      }
      expect(JSON.stringify(result.body)).not.toContain("/Users/demo");
    }
  });
});

// ---------------------------------------------------------------------------
// Reiter „Schlüssel“
// ---------------------------------------------------------------------------

const settingsSource = await readFile(new URL("../src/web/public/settings.js", import.meta.url), "utf8");

const FOLDER_HINT = "Nur am Rechner mit „tybo setup bauordner“";
const ENV_HINT = "Nur direkt in der .env";
const PENDING_HINT = "Neustart ausstehend";
/** Hinweis über einer Gruppe mit gesperrtem Zugang: hier zählt, wo er steht, nicht sein voller Wortlaut */
const ACCESS_NOTE = expect.stringContaining("Zugang zu WebUI und Telegram lässt sich hier nicht ändern, nur in der .env");

interface PageNode {
  tagName: string;
  children: PageNode[];
  attributes: Record<string, string>;
  listeners: Record<string, Array<(event: unknown) => void>>;
  className: string;
  textContent: string;
  hidden: boolean;
  fragment: boolean;
  appendChild(child: PageNode): PageNode;
  replaceChildren(...list: PageNode[]): void;
  setAttribute(name: string, value: string): void;
  getAttribute(name: string): string | undefined;
  addEventListener(type: string, fn: (event: unknown) => void): void;
}

/** Knoten der DOM-Attrappe; htmlWrites sammelt jede Zuweisung an innerHTML */
function pageNode(tag: string, htmlWrites: string[], fragment = false): PageNode {
  const node: PageNode = {
    tagName: tag.toUpperCase(),
    children: [],
    attributes: {},
    listeners: {},
    className: "",
    textContent: "",
    hidden: false,
    fragment,
    appendChild(child) {
      this.children.push(child);
      return child;
    },
    replaceChildren(...list) {
      this.children = list.flatMap(child => (child.fragment ? child.children : [child]));
    },
    setAttribute(name, value) {
      this.attributes[name] = String(value);
    },
    getAttribute(name) {
      return this.attributes[name];
    },
    addEventListener(type, fn) {
      (this.listeners[type] ??= []).push(fn);
    },
  };
  Object.defineProperty(node, "innerHTML", {
    set(value: string) {
      htmlWrites.push(value);
    },
    get() {
      return "";
    },
  });
  return node;
}

const withChildren = (node: PageNode): PageNode[] => [node, ...node.children.flatMap(withChildren)];

async function settle() {
  for (let i = 0; i < 40; i++) await Bun.sleep(0);
}

/** Reiter „Schlüssel“ mit der Liste aus createKeysApi über eine .env im Speicher */
async function openKeysTab(options: MemoryOptions & { tunneled?: boolean } = {}) {
  const htmlWrites: string[] = [];
  const fixed: Record<string, PageNode> = {
    settings: pageNode("div", htmlWrites),
    "settings-tabs": pageNode("div", htmlWrites),
    "settings-notice": pageNode("div", htmlWrites),
    "settings-panel": pageNode("div", htmlWrites),
  };
  const document = {
    activeElement: null,
    getElementById: (id: string) => fixed[id] ?? null,
    createElement: (tag: string) => pageNode(tag, htmlWrites),
    createDocumentFragment: () => pageNode("fragment", htmlWrites, true),
  };
  const { createSettingsView } = new Function("document", "window", `${settingsSource}\nreturn { createSettingsView };`)(document, { TYBO_BRAND });
  const { api: keysApi } = memoryKeys(options);
  const requests: string[] = [];
  const view = createSettingsView({
    api: async (method: string, path: string) => {
      requests.push(`${method} ${path}`);
      if (method !== "GET" || path !== "/api/keys") return { ok: false, status: 404, data: { error: "unbekannt" } };
      const result = await keysApi.list({ tunneled: options.tunneled === true });
      // Wie über die Leitung: nur was JSON übersteht
      return { ok: result.status === 200, status: result.status, data: JSON.parse(JSON.stringify(result.body)) };
    },
    agentLabel: (name: string) => name,
    // Kein Nachfragen im Hintergrund: Timer laufen in diesen Tests nie ab
    setTimeout: () => 0,
    clearTimeout: () => undefined,
    logout: () => undefined,
  });
  view.show("schluessel");
  await settle();

  const nodes = () => withChildren(fixed["settings-panel"]);
  const row = (name: string) => {
    const found = nodes().filter(node => node.tagName === "LI" && node.attributes["data-key"] === name);
    expect(found).toHaveLength(1);
    return found[0];
  };
  return {
    requests,
    htmlWrites,
    row,
    /** Sichtbare Texte einer Zeile in der Reihenfolge der Seite: Name, Zustand, Beschreibung, Hinweis, Knöpfe */
    rowTexts: (name: string) => withChildren(row(name)).map(node => node.textContent).filter(Boolean),
    rowButtons: (name: string) => withChildren(row(name)).filter(node => node.tagName === "BUTTON").map(node => node.textContent),
    /** Überschriften der Gruppen in der Reihenfolge der Seite */
    groups: () => nodes().filter(node => node.tagName === "H3").map(node => node.textContent),
    /** Hinweistexte direkt unter der Überschrift einer Gruppe */
    groupHints: (group: string) => {
      const found = nodes().filter(node => node.attributes["aria-labelledby"] === `settings-g-title-keys-${group}`);
      expect(found).toHaveLength(1);
      return found[0].children.filter(node => node.tagName === "P" && node.className === "actions-hint").map(node => node.textContent);
    },
    /** Alles, was im Reiter steht: Texte und Attribute */
    everything: () => nodes().map(node => `${node.textContent} ${Object.values(node.attributes).join(" ")}`).join("\n"),
  };
}

describe("Reiter „Schlüssel“: Variablen des Bauordners", () => {
  test("jede Zeile nennt den Schritt der Einrichtung statt der .env und hat keinen Knopf", async () => {
    const page = await openKeysTab();
    expect(page.requests.filter(request => request === "GET /api/keys")).toHaveLength(1);
    for (const name of FOLDER_NAMES) {
      expect(page.row(name).attributes["data-locked"]).toBe("true");
      // Name, Zustand ohne ein Zeichen des Werts, Hinweis: mehr steht in der Zeile nicht
      expect(page.rowTexts(name)).toEqual([name, "gesetzt", FOLDER_HINT]);
      expect(page.rowButtons(name)).toEqual([]);
    }
    // Die übrigen Sperren verweisen weiter auf die .env
    for (const name of ["WEB_ENABLED", "WEB_ALLOW_KEY_EDIT", "TELEGRAM_BOT_TOKEN"]) {
      expect(page.row(name).attributes["data-locked"]).toBe("true");
      expect(page.rowTexts(name).at(-1)).toBe(ENV_HINT);
      expect(page.rowTexts(name)).not.toContain(FOLDER_HINT);
      expect(page.rowButtons(name)).toEqual([]);
    }
    // Daneben bleibt alles änderbar wie bisher
    expect(page.row("EIGENER_WERT").attributes["data-locked"]).toBeUndefined();
    expect(page.rowTexts("EIGENER_WERT")).toEqual(["EIGENER_WERT", "gesetzt ••••5678", "Ersetzen", "Entfernen"]);
    // Kein Zeichen des Pfads im Reiter, nichts über innerHTML
    expect(page.everything()).not.toContain("/Users/demo");
    expect(page.htmlWrites).toEqual([]);
  });

  test("der Hinweis zum Zugang steht nur über Gruppen mit einer anderen gesperrten Variable", async () => {
    const page = await openKeysTab();
    expect(page.groups()).toEqual(["LLM-Anbieter", "Werkzeuge", "Dienste", "Telegram", "WebUI", "Datenbank", "Weitere"]);
    // Unter „Weitere“ sind nur Variablen des Bauordners gesperrt: dort passt der Verweis auf die .env nicht
    expect(page.groupHints("Weitere")).toEqual([]);
    expect(page.groupHints("Telegram")).toEqual([ACCESS_NOTE]);
    expect(page.groupHints("WebUI")).toEqual([ACCESS_NOTE]);
    for (const group of ["LLM-Anbieter", "Werkzeuge", "Dienste", "Datenbank"]) expect(page.groupHints(group)).toEqual([]);

    // Steht daneben eine andere gesperrte Variable, die der Katalog nicht kennt, erscheint er auch dort
    const mixed = await openKeysTab({ file: { ...MEMORY_ENV, WEB_UNBEKANNT: "platzhalter-unbekannt-9012" } });
    expect(mixed.groupHints("Weitere")).toEqual([ACCESS_NOTE]);
    expect(mixed.rowTexts("WEB_UNBEKANNT")).toEqual(["WEB_UNBEKANNT", "gesetzt", ENV_HINT]);
    expect(mixed.rowTexts("TYBO_BAUORDNER_PFAD")).toEqual(["TYBO_BAUORDNER_PFAD", "gesetzt", FOLDER_HINT]);
  });

  test("es zählt der Anfang des Namens, auch bei einem erfundenen", async () => {
    const page = await openKeysTab({ file: { ...MEMORY_ENV, TYBO_BAUORDNER_NEU: "platzhalter-neu-3456", TYBO_BAUORDNERX: "x", TYBO_BAU: "y" } });
    for (const name of INVENTED_NAMES) {
      expect(page.rowTexts(name)).toEqual([name, "gesetzt", FOLDER_HINT]);
      expect(page.rowButtons(name)).toEqual([]);
    }
    // Ein ähnlicher Name ist keine Variable des Bauordners
    expect(page.rowTexts("TYBO_BAU")).toEqual(["TYBO_BAU", "gesetzt", "Ersetzen", "Entfernen"]);
    expect(page.groupHints("Weitere")).toEqual([]);
  });

  test("nach der Einrichtung am Rechner: Hinweis und „Neustart ausstehend“ in einer Zeile", async () => {
    // Die .env nennt den Bauordner schon, der laufende Prozess kennt ihn noch nicht
    const running = Object.fromEntries(Object.entries(MEMORY_ENV).filter(([name]) => !name.startsWith("TYBO_BAUORDNER")));
    const page = await openKeysTab({ running });
    for (const name of FOLDER_NAMES) expect(page.rowTexts(name)).toEqual([name, "gesetzt", `${FOLDER_HINT} · ${PENDING_HINT}`]);
    expect(page.rowTexts("WEB_ENABLED").at(-1)).toBe(ENV_HINT);
  });

  test("ohne Opt-in und über den Tunnel bleibt der Hinweis derselbe", async () => {
    const cases: Array<MemoryOptions & { tunneled?: boolean }> = [{ editAtStart: false }, { tunneled: true }];
    for (const options of cases) {
      const page = await openKeysTab(options);
      for (const name of FOLDER_NAMES) expect(page.rowTexts(name)).toEqual([name, "gesetzt", FOLDER_HINT]);
      expect(page.groupHints("Weitere")).toEqual([]);
      expect(page.groupHints("WebUI")).toEqual([ACCESS_NOTE]);
      // Schreibgeschützt: auch der eigene Wert hat dann keinen Knopf
      expect(page.rowButtons("EIGENER_WERT")).toEqual([]);
    }
  });
});
