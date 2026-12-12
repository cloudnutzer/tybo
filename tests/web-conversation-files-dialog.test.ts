// Dialog „Dateien“ (Issue #1046): Kopf mit Titel, Zähler, Schließen, Suche und
// Filtern steht fest, nur der Bereich darunter scrollt; Einträge kompakt mit
// Name, Zeile darunter und Symbolknöpfen. Ohne Browser: app.js liefert die
// echten Dateikarten, conversation-files.js ordnet sie in einer kleinen
// DOM-Attrappe neu an. Die gerenderte Prüfung in WebKit steht im Bericht des
// Hotfix-Jobs, hier stehen Aufbau, Verhalten und die tragenden CSS-Regeln.
import { describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

const publicDir = resolve(import.meta.dir, "..", "src", "web", "public");
const appSource = await readFile(resolve(publicDir, "app.js"), "utf8");
const callSource = await readFile(resolve(publicDir, "call.js"), "utf8");
const shellSource = await readFile(resolve(publicDir, "shell.js"), "utf8");
const filesSource = await readFile(resolve(publicDir, "conversation-files.js"), "utf8");
const css = await readFile(resolve(publicDir, "style.css"), "utf8");

interface Node {
  tagName: string;
  children: Node[];
  parent: Node | null;
  attributes: Record<string, string>;
  listeners: Record<string, ((e: any) => void)[]>;
  [key: string]: any;
}

const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148";
const DESKTOP = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15";
const ids = (n: number) => `92700000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const at = (h: number, m: number, s = 44) => new Date(2026, 11, 8, h, m, s).toISOString();

function entry(n: number, file: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  const id = ids(n);
  return { key: `outbox:${id}`, rowId: `r${n}`, messageId: `m${n}`, createdAt: at(3, 30), kind: "document", uploaded: false, source: "agent",
    file: { id, size: 1234, url: `/api/files/${id}`, ...file }, ...extra };
}
const IMAGE = entry(1, { name: "dateien-knopf-duo-quer.png", mime: "image/png" }, { kind: "image" });
const REPORT = entry(2, { name: "Projektbericht.html", mime: "text/html" });
const NOTE = entry(3, { name: "Bericht 001.md", mime: "text/markdown" });
const GONE = entry(4, { name: "Rundgang.mp4", mime: "video/mp4", expired: true }, { kind: "video" });
const UPLOAD = entry(5, { name: "Eigenes Bild.png", mime: "image/png", url: `/api/conversations/topic-927/attachments/${ids(5)}`,
  previewUrl: `/api/conversations/topic-927/attachments/${ids(5)}?inline=1` }, { kind: "image", uploaded: true, key: `upload:${ids(5)}`, source: undefined });

function matches(n: Node, selector: string): boolean {
  return selector.split(",").some(part => {
    const m = /^([a-z0-9]*)((?:\.[\w-]+)*)$/i.exec(part.trim());
    if (!m) throw new Error(`Selektor nicht unterstützt: ${part}`);
    if (m[1] && n.tagName !== m[1].toUpperCase()) return false;
    const classes = String(n.className || "").split(/\s+/);
    return m[2].split(".").filter(Boolean).every(c => classes.includes(c));
  });
}

interface Options { shell?: boolean; userAgent?: string; standalone?: boolean }

function setup(options: Options = {}) {
  const state = { dialogs: [] as Node[], api: [] as string[], replies: [] as any[], shown: [] as any[] };
  const byId: Record<string, Node> = {};
  const document: Record<string, any> = {
    activeElement: null as Node | null,
    getElementById: (id: string) => byId[id] ?? null,
    createElement(tag: string) {
      const n = node(tag);
      if (tag === "dialog") {
        n.open = false;
        n.showModal = () => { n.open = true; };
        n.close = () => { if (!n.open) return; n.open = false; n.dispatch("close"); };
        state.dialogs.push(n);
      }
      return n;
    },
    createElementNS: (_ns: string, tag: string) => node(tag),
  };
  function detach(child: Node) {
    if (child.parent) child.parent.children = child.parent.children.filter((c: Node) => c !== child);
    child.parent = null;
  }
  function node(tag: string): Node {
    const n: Node = {
      tagName: tag.toUpperCase(),
      children: [],
      parent: null,
      attributes: {},
      listeners: {},
      dataset: {},
      className: "",
      hidden: false,
      isConnected: true,
      scrollTop: 0,
      style: {} as Record<string, string>,
      get textContent(): string { return (this._text ?? "") + this.children.map((c: Node) => c.textContent).join(""); },
      set textContent(value: string) { this.children = []; this._text = String(value); },
      get classList() {
        return {
          add: (...names: string[]) => { const set = new Set(String(n.className).split(/\s+/).filter(Boolean)); for (const x of names) set.add(x); n.className = [...set].join(" "); },
          contains: (name: string) => String(n.className).split(/\s+/).includes(name),
        };
      },
      get id() { return this.attributes.id ?? ""; },
      set id(value: string) { this.attributes.id = value; byId[value] = this; },
      append(...list: (Node | string)[]) {
        for (const child of list) {
          if (typeof child === "string") { this._text = (this._text ?? "") + child; continue; }
          detach(child);
          child.parent = this;
          this.children.push(child);
        }
      },
      appendChild(child: Node) { this.append(child); return child; },
      replaceChildren(...list: Node[]) { for (const c of this.children) c.parent = null; this.children = []; this._text = undefined; this.append(...list); },
      remove() { detach(this); },
      setAttribute(name: string, value: string) { this.attributes[name] = String(value); },
      getAttribute(name: string) { return this.attributes[name] ?? null; },
      removeAttribute(name: string) { delete this.attributes[name]; },
      addEventListener(type: string, fn: (e: any) => void) { (this.listeners[type] ??= []).push(fn); },
      dispatch(type: string, event: any = {}) { for (const fn of this.listeners[type] ?? []) fn(event); },
      click() { this.dispatch("click"); },
      focus() { document.activeElement = this; },
      querySelectorAll(selector: string) { return all(this).slice(1).filter(c => matches(c, selector)); },
      querySelector(selector: string) { return this.querySelectorAll(selector)[0] ?? null; },
    };
    return n;
  }
  document.body = node("body");
  const trigger = node("button");
  trigger.id = "conversation-files";
  const count = node("span");
  count.id = "conversation-files-count";
  const navigator: Record<string, unknown> = { userAgent: options.userAgent ?? DESKTOP, maxTouchPoints: options.standalone ? 5 : 0 };
  if (options.standalone !== undefined) navigator.standalone = options.standalone;
  const window: Record<string, any> = {
    document: { documentElement: { getAttribute: () => options.shell ? "ios" : null } },
    navigator,
    matchMedia: () => ({ matches: false }),
    setTimeout: (fn: () => void) => { fn(); return 1; },
  };
  const app = new Function("document", "window", "navigator", "fetch",
    `${shellSource}\n${callSource}\n${appSource}\nreturn { fileCard, fileCardElement };`,
  )(document, window, navigator, async () => new Response("")) as { fileCard(f: object): Node | null; fileCardElement(f: object, href: string | null, preview: string | null): Node };
  new Function("document", "window", filesSource)(document, window);
  const files = window.TyboConversationFiles.create({
    api: async (_method: string, path: string) => {
      state.api.push(path);
      return state.replies.shift() ?? { ok: true, data: { keys: [] } };
    },
    fileCard: app.fileCard,
    attachmentCard: (file: any) => app.fileCardElement(file, file.expired ? null : file.url, file.expired ? null : file.previewUrl),
    sourceLabel: (source?: string) => source || "Datei",
    showMessage: async (e: any) => { state.shown.push(e); return true; },
  });
  return { state, document, trigger, count, files, window };
}

function all(n: Node): Node[] {
  return [n, ...n.children.flatMap(all)];
}

async function opened(list: object[], options: Options = {}) {
  const ctx = setup(options);
  ctx.state.replies.push({ ok: true, data: { keys: list.map((e: any) => e.key) } });
  ctx.files.select("topic-927");
  await Bun.sleep(0);
  ctx.state.replies.push({ ok: true, data: { files: list, total: 197, matched: list.length === 197 ? 197 : 197, nextCursor: null } });
  ctx.trigger.dispatch("click");
  await Bun.sleep(0);
  const dialog = ctx.state.dialogs[0];
  const items = dialog.querySelectorAll("li");
  return { ...ctx, dialog, items, body: dialog.querySelector(".conversation-files-body") as Node, header: dialog.querySelector(".conversation-files-header") as Node };
}

describe("Aufbau", () => {
  test("Kopf hält Titel mit Zähler, Schließen, Suche und Filter; Liste und Weitere laden im Scrollbereich", async () => {
    const { dialog, header, body } = await opened([IMAGE, REPORT]);
    expect(dialog.children.map((c: Node) => c.className)).toEqual(["conversation-files-header", "conversation-files-body"]);
    const title = header.children[0];
    expect(title.tagName).toBe("H2");
    expect(title.textContent).toBe("Dateien · 197");
    expect(dialog.attributes["aria-labelledby"]).toBe(title.id);
    expect(header.children.map((c: Node) => c.tagName)).toEqual(["H2", "BUTTON", "LABEL", "INPUT", "DIV"]);
    expect(header.querySelectorAll("button").map((b: Node) => b.textContent)).toEqual(["Schließen", "Alle", "Dokumente", "Bilder", "Audio und Video", "Von mir hochgeladen"]);
    expect(body.querySelector("ul")).not.toBeNull();
    expect(body.querySelectorAll("button").some((b: Node) => b.textContent === "Weitere Dateien laden")).toBe(true);
  });

  test("Suche: Label nur für Screenreader, mit dem Feld verbunden, Platzhalter „Dateiname suchen“", async () => {
    const { header } = await opened([REPORT]);
    const label = header.querySelector("label") as Node;
    const input = header.querySelector("input") as Node;
    expect(label.className).toBe("visually-hidden");
    expect(label.textContent).toBe("Dateiname suchen");
    expect(label.htmlFor).toBe(input.id);
    expect(input.placeholder).toBe("Dateiname suchen");
    expect(input.type).toBe("search");
  });

  test("der Zähler im Titel nennt bei Filtern beide Zahlen, die Meldung im Scrollbereich bleibt für Screenreader", async () => {
    const { state, header, body } = await opened([REPORT]);
    state.replies.push({ ok: true, data: { files: [REPORT], total: 197, matched: 12, nextCursor: null } });
    header.querySelectorAll("button").find((b: Node) => b.dataset.filter === "document")!.click();
    await Bun.sleep(0);
    expect(header.children[0].textContent).toBe("Dateien · 12 von 197");
    const status = body.children[0];
    expect(status.attributes.role).toBe("status");
    expect(status.textContent).toBe("12 von 197 Dateien, neueste zuerst");
    expect(status.className).toContain("visually-hidden");
  });

  test("Meldungen wie „Keine Dateien passen“ bleiben sichtbar", async () => {
    const { state, header, body } = await opened([REPORT]);
    state.replies.push({ ok: true, data: { files: [], total: 197, matched: 0, nextCursor: null } });
    header.querySelectorAll("button").find((b: Node) => b.dataset.filter === "media")!.click();
    await Bun.sleep(0);
    expect(body.children[0].textContent).toBe("Keine Dateien passen zur Auswahl.");
    expect(body.children[0].className).not.toContain("visually-hidden");
  });
});

describe("Nach oben", () => {
  test("Filterwechsel, neue Suche und Tipp auf den Titel setzen die Liste nach oben", async () => {
    const { state, header, body } = await opened([REPORT]);
    body.scrollTop = 4000;
    state.replies.push({ ok: true, data: { files: [REPORT], total: 197, matched: 40, nextCursor: null } });
    header.querySelectorAll("button").find((b: Node) => b.dataset.filter === "image")!.click();
    expect(body.scrollTop).toBe(0);
    await Bun.sleep(0);
    body.scrollTop = 4000;
    const input = header.querySelector("input") as Node;
    input.value = "Bericht";
    state.replies.push({ ok: true, data: { files: [REPORT], total: 197, matched: 1, nextCursor: null } });
    input.dispatch("input");
    expect(body.scrollTop).toBe(0);
    await Bun.sleep(0);
    body.scrollTop = 900;
    header.children[0].dispatch("click");
    expect(body.scrollTop).toBe(0);
  });

  test("Weitere laden behält die Position", async () => {
    const ctx = setup();
    ctx.state.replies.push({ ok: true, data: { keys: [] } });
    ctx.files.select("topic-927");
    await Bun.sleep(0);
    ctx.state.replies.push({ ok: true, data: { files: [REPORT], total: 197, matched: 197, nextCursor: "c1" } });
    ctx.trigger.dispatch("click");
    await Bun.sleep(0);
    const body = ctx.state.dialogs[0].querySelector(".conversation-files-body") as Node;
    body.scrollTop = 3000;
    ctx.state.replies.push({ ok: true, data: { files: [NOTE], total: 197, matched: 197, nextCursor: null } });
    body.querySelectorAll("button").find((b: Node) => b.textContent === "Weitere Dateien laden")!.click();
    await Bun.sleep(0);
    expect(body.scrollTop).toBe(3000);
    expect(body.querySelectorAll("li")).toHaveLength(2);
  });
});

describe("kompakte Zeile", () => {
  test("Bild: kleine Vorschau, Name öffnet, Zeile ohne Sekunden, zwei Symbolknöpfe, kein doppeltes Symbol", async () => {
    const { items } = await opened([IMAGE]);
    const item = items[0];
    expect(item.children.map((c: Node) => c.className.split(" ").find((x: string) => x.startsWith("conversation-file-")))).toEqual(["conversation-file-thumb", "conversation-file-main", "conversation-file-actions"]);
    const thumb = item.children[0];
    expect(thumb.attributes["aria-hidden"]).toBe("true");
    expect(thumb.querySelector("img")?.className).toBe("file-preview");
    const main = item.children[1];
    expect(main.tagName).toBe("BUTTON");
    expect(main.attributes["aria-label"]).toBe("dateien-knopf-duo-quer.png öffnen");
    expect(main.querySelector(".conversation-file-name")?.textContent).toBe("dateien-knopf-duo-quer.png");
    const meta = main.querySelector(".conversation-file-meta") as Node;
    expect(meta.textContent).toBe("Bild · agent · 8.12., 03:30");
    expect(main.attributes["aria-describedby"]).toBe(meta.id);
    // Keine Karte mehr, kein Dokument-Symbol, keine Texte „Öffnen“ und „Herunterladen“
    expect(item.querySelectorAll(".file-card")).toHaveLength(0);
    expect(all(item).filter(n => n.textContent === "Öffnen")).toHaveLength(0);
    const buttons = item.children[2].children;
    expect(buttons.map((b: Node) => b.attributes["aria-label"])).toEqual(["dateien-knopf-duo-quer.png herunterladen", "dateien-knopf-duo-quer.png im Verlauf zeigen"]);
    for (const b of buttons) expect(b.className).toContain("conversation-file-icon");
    expect(buttons[1].querySelector("svg")).not.toBeNull();
    expect(buttons[0].title).toBe("Herunterladen");
    expect(buttons[1].title).toBe("Im Verlauf zeigen");
  });

  test("Tipp auf die Vorschau öffnet wie der Name", async () => {
    const { items } = await opened([IMAGE]);
    let opened_ = 0;
    items[0].children[1].addEventListener("click", () => opened_++);
    items[0].children[0].dispatch("click");
    expect(opened_).toBe(1);
  });

  test("in der Hülle ist der Name der Link mit target=_blank (Blatt der App)", async () => {
    const { items } = await opened([IMAGE], { shell: true, userAgent: IPHONE });
    const main = items[0].children[1];
    expect(main.tagName).toBe("A");
    expect(main.attributes.target).toBe("_blank");
    expect(main.className).toContain("conversation-file-main");
  });

  test("installierte App: Sichern bleibt der Knopf aus app.js, als Symbol; der Hinweis steht unter der Zeile", async () => {
    const { items } = await opened([NOTE], { userAgent: IPHONE, standalone: true });
    const item = items[0];
    const save = item.children[2].children[0];
    expect(save.tagName).toBe("BUTTON");
    expect(save.className).toBe("quiet-button file-download conversation-file-icon");
    expect(save.attributes["aria-label"]).toBe("Bericht 001.md herunterladen");
    const note = item.children.at(-1);
    expect(note.className).toBe("file-note");
    expect(note.hidden).toBe(true);
  });

  test("HTML öffnet über den Namen, Dokument ohne Öffnen lädt über den Namen herunter", async () => {
    const { items } = await opened([REPORT, NOTE]);
    expect(items[0].children[1].attributes["aria-label"]).toBe("Projektbericht.html öffnen");
    expect(items[0].children[0].querySelector("svg")).not.toBeNull();
    const main = items[1].children[1];
    expect(main.attributes["aria-label"]).toBe("Bericht 001.md herunterladen");
    const download = items[1].children[2].children[0];
    let clicks = 0;
    download.addEventListener("click", () => clicks++);
    main.click();
    expect(clicks).toBe(1);
  });

  test("abgelaufen: kein Knopf am Namen, kein Herunterladen, Hinweis in der Zeile", async () => {
    const { items } = await opened([GONE]);
    const main = items[0].children[1];
    expect(main.tagName).toBe("DIV");
    expect(main.querySelector(".conversation-file-meta")?.textContent).toBe("Video · agent · 8.12., 03:30 · abgelaufen");
    expect(items[0].children[2].children.map((b: Node) => b.className)).toEqual(["quiet-button conversation-file-icon conversation-file-jump"]);
  });

  test("eigener Upload heißt „Du“, älteres Jahr steht im Datum", async () => {
    const old = { ...UPLOAD, createdAt: new Date(2025, 2, 1, 9, 5, 7).toISOString() };
    const { items, window } = await opened([old]);
    expect(items[0].querySelector(".conversation-file-meta")?.textContent).toBe("Bild · Du · 1.3.2025, 09:05");
    expect(window.TyboConversationFiles.shortDate("kaputt")).toBe("");
  });

  test("Im Verlauf zeigen schließt den Dialog und springt", async () => {
    const { items, dialog, state } = await opened([REPORT]);
    items[0].children[2].children.at(-1).click();
    expect(dialog.open).toBe(false);
    await Bun.sleep(0);
    expect(state.shown).toHaveLength(1);
  });
});

describe("style.css", () => {
  const code = css.replace(/\/\*[\s\S]*?\*\//g, "");
  function rule(selector: string, from = code): string {
    const i = from.indexOf(`${selector} {`);
    expect(i).toBeGreaterThanOrEqual(0);
    return from.slice(i, from.indexOf("}", i));
  }
  const small = (() => {
    const i = code.indexOf("@media (max-width: 40rem), (max-height: 30rem) {");
    expect(i).toBeGreaterThanOrEqual(0);
    return code.slice(i, code.indexOf("\n}\n", i));
  })();

  test("Flex-Spalte nur geöffnet, Scrollbereich hält das Nachschwingen, kein sticky", () => {
    expect(rule(".conversation-files-dialog")).not.toMatch(/display\s*:/);
    const open = rule(".conversation-files-dialog[open]");
    for (const d of ["display: flex", "flex-direction: column", "overflow: hidden"]) expect(open).toContain(d);
    expect(rule(".conversation-files-header")).toContain("flex: none");
    const body = rule(".conversation-files-body");
    for (const d of ["flex: 1", "min-height: 0", "overflow-y: auto", "overscroll-behavior: contain"]) expect(body).toContain(d);
    expect(code.match(/\.conversation-file[^{]*\{[^}]*sticky/)).toBeNull();
  });

  test("Seite dahinter gesperrt, Höhe folgt bei offener Tastatur dem sichtbaren Bereich", () => {
    expect(rule("html:has(.conversation-files-dialog[open])")).toContain("overflow: hidden");
    const dialog = rule(".conversation-files-dialog");
    expect(dialog).toContain("var(--app-height, 100dvh)");
    expect(dialog).toContain("var(--app-top, 0px)");
    expect(rule(".conversation-files-dialog", small)).toContain("--files-height: var(--app-height, 100dvh)");
  });

  test("sichere Ränder: oben am Kopf, unten am Scrollbereich, seitlich am Dialog", () => {
    expect(rule(".conversation-files-header", small)).toContain("env(safe-area-inset-top)");
    expect(rule(".conversation-files-body", small)).toContain("env(safe-area-inset-bottom)");
    const dialog = rule(".conversation-files-dialog", small);
    expect(dialog).toContain("env(safe-area-inset-left)");
    expect(dialog).toContain("env(safe-area-inset-right)");
  });

  test("Filter in einer Zeile seitlich scrollbar, Name linksbündig in höchstens zwei Zeilen, Symbolknöpfe 44 px", () => {
    const filters = rule(".conversation-file-filters");
    expect(filters).toContain("flex-wrap: nowrap");
    expect(filters).toContain("overflow-x: auto");
    expect(rule(".conversation-file-filters .quiet-button")).toContain("white-space: nowrap");
    expect(rule(".conversation-file-main")).toContain("text-align: left");
    expect(rule(".conversation-file-name")).toContain("-webkit-line-clamp: 2");
    const icon = rule(".conversation-file-icon");
    expect(icon).toContain("width: 2.75rem");
    expect(icon).toContain("height: 2.75rem");
  });

  test("niedriger Dialog: Titel, Suche und Schließen in einer Zeile", () => {
    const i = code.indexOf("@container conversation-files (max-height: 26rem) {");
    expect(i).toBeGreaterThanOrEqual(0);
    expect(code.slice(i, code.indexOf("\n}\n", i))).toContain(`"title search close"`);
    expect(rule(".conversation-files-dialog[open]")).toContain("container: conversation-files / size");
  });
});
