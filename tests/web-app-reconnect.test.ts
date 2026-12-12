// Ereignisströme beim Öffnen der App (Issue #1074): iOS trennt sie im
// Hintergrund. Sichtbar, pageshow und online bauen sofort neu auf, der Balken
// „Verbindung unterbrochen“ erscheint erst nach einer Frist ohne Verbindung.
// Ohne Browser: Attrappen für DOM, fetch, EventSource und Timer mit Uhr.
import { afterEach, expect, setSystemTime, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { TYBO_BRAND } from "./brand-fixture";

const source = await readFile(resolve(import.meta.dir, "..", "src", "web", "public", "app.js"), "utf8");

const START = new Date(2026, 11, 12, 12, 0, 0).getTime();
const ACTIVITY = "/api/telegram/events";
const LOST = "Verbindung unterbrochen, verbinde neu";

afterEach(() => setSystemTime());

interface Node {
  children: Node[];
  attributes: Record<string, string>;
  [key: string]: any;
}

function node(): Node {
  const n: Node = {
    children: [],
    attributes: {},
    style: {},
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    className: "",
    textContent: "",
    hidden: false,
    disabled: false,
    value: "",
    scrollHeight: 0,
    scrollTop: 0,
    clientHeight: 0,
    set innerHTML(_v: string) {},
    appendChild(child: Node) { this.children.push(child); return child; },
    replaceChildren(...list: Node[]) {
      this.children = list.flatMap(c => (c.fragment ? c.children : [c]));
    },
    setAttribute(name: string, value: string) { this.attributes[name] = value; },
    getAttribute(name: string) { return this.attributes[name]; },
    removeAttribute(name: string) { delete this.attributes[name]; },
    listeners: {} as Record<string, ((e: any) => void)[]>,
    addEventListener(type: string, fn: (e: any) => void) { (this.listeners[type] ??= []).push(fn); },
    dispatch(type: string, event: any = {}) { for (const fn of this.listeners[type] ?? []) fn(event); },
    focus() {},
  };
  return n;
}

/** EventSource mit readyState wie im Browser: 0 verbindet, 1 offen, 2 geschlossen */
class FakeEventSource {
  static all: FakeEventSource[] = [];
  listeners: Record<string, ((e: any) => void)[]> = {};
  readyState = 0;
  constructor(public url: string) { FakeEventSource.all.push(this); }
  get closed() { return this.readyState === 2; }
  addEventListener(type: string, fn: (e: any) => void) { (this.listeners[type] ??= []).push(fn); }
  close() { this.readyState = 2; }
  emit(type: string, event: any = {}) {
    if (type === "open") this.readyState = 1;
    for (const fn of this.listeners[type] ?? []) fn(event);
  }
  /** Abriss: der Browser meldet error ohne Daten */
  drop() {
    this.readyState = 2;
    this.emit("error", {});
  }
}

function setup() {
  setSystemTime(new Date(START));
  FakeEventSource.all = [];
  const elements: Record<string, Node> = {};
  const docListeners: Record<string, (() => void)[]> = {};
  const winListeners: Record<string, ((e?: any) => void)[]> = {};
  const document = {
    visibilityState: "visible",
    getElementById(id: string) { return (elements[id] ??= node()); },
    createElement() { return node(); },
    createElementNS() { return node(); },
    createDocumentFragment() { const f = node(); f.fragment = true; return f; },
    documentElement: { dataset: {} as Record<string, string> },
    querySelectorAll: () => [],
    querySelector: () => null,
    addEventListener(type: string, fn: () => void) { (docListeners[type] ??= []).push(fn); },
  };
  const stored: Record<string, string> = {};
  const window: Record<string, any> = {
    TYBO_BRAND,
    TyboConversationFiles: { create: () => ({ select() {}, live() {} }) },
    localStorage: {
      getItem: (key: string) => stored[key] ?? null,
      setItem: (key: string, value: string) => { stored[key] = value; },
      removeItem: (key: string) => { delete stored[key]; },
    },
    matchMedia: () => ({ matches: false }),
    getComputedStyle: () => ({ lineHeight: "22", paddingTop: "0", paddingBottom: "0", borderTopWidth: "0", borderBottomWidth: "0" }),
    addEventListener(type: string, fn: (e?: any) => void) { (winListeners[type] ??= []).push(fn); },
    location: { href: "/", hash: "", pathname: "/", search: "", reload() {} },
    history: { replaceState() {} },
  };

  // Timer mit Uhr: advance() lässt fällige Timer der Reihe nach laufen
  let timerSeq = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  const setTimeout = (fn: () => void, ms = 0) => {
    const id = ++timerSeq;
    timers.set(id, { at: Date.now() + Math.max(0, ms), fn });
    return id;
  };
  const clearTimeout = (id: number) => { timers.delete(id); };
  const advance = (ms: number) => {
    const end = Date.now() + ms;
    for (;;) {
      const due = [...timers.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      timers.delete(due[0]);
      setSystemTime(new Date(Math.max(Date.now(), due[1].at)));
      due[1].fn();
    }
    setSystemTime(new Date(end));
  };
  /** Nur die Uhr vorstellen, ohne Timer (iOS hält sie im Hintergrund an) */
  const pass = (ms: number) => setSystemTime(new Date(Date.now() + ms));

  const server = { me: 0, history: 0 };
  const fetch = async (path: string) => {
    if (path === "/api/presence") return { ok: true, status: 204, json: async () => ({}) } as any;
    if (path === "/api/conversations") return Response.json({ conversations: [{ id: "c1", agent: "general" }] });
    if (path === "/api/me") { server.me++; return Response.json({ ok: true }); }
    if (path === "/api/conversations/c1/messages") { server.history++; return Response.json({ messages: [], running: false }); }
    if (path.endsWith("/goal")) return Response.json({ card: null });
    return Response.json({}, { status: 404 });
  };

  elements["chat-log"] = node();
  new Function("document", "window", "fetch", "EventSource", "setTimeout", "clearTimeout", source)(
    document, window, fetch, FakeEventSource, setTimeout, clearTimeout
  );

  const conversationSources = () => FakeEventSource.all.filter(s => s.url !== ACTIVITY);
  const activitySources = () => FakeEventSource.all.filter(s => s.url === ACTIVITY);
  const conversationSource = () => conversationSources().at(-1)!;
  const activitySource = () => activitySources().at(-1)!;
  const connection = () => (elements["connection"].hidden ? "" : elements["connection"].textContent);
  const setVisibility = (state: "visible" | "hidden") => {
    document.visibilityState = state;
    for (const fn of docListeners["visibilitychange"] ?? []) fn();
  };
  const fireWindow = (type: string, event: any = {}) => {
    for (const fn of winListeners[type] ?? []) fn(event);
  };
  return {
    server, advance, pass, connection, setVisibility, fireWindow,
    conversationSources, activitySources, conversationSource, activitySource,
  };
}

async function settle() {
  for (let i = 0; i < 20; i++) await Bun.sleep(0);
}

/** Startet die Seite und öffnet beide Ströme */
async function started() {
  const app = setup();
  await settle();
  app.conversationSource().emit("open");
  app.activitySource().emit("open");
  await settle();
  expect(app.conversationSources()).toHaveLength(1);
  expect(app.activitySources()).toHaveLength(1);
  expect(app.connection()).toBe("");
  return app;
}

test("verborgen, Abriss, sichtbar: sofortiger Neuaufbau beider Ströme ohne Balken", async () => {
  const app = await started();
  const oldConversation = app.conversationSource();
  const oldActivity = app.activitySource();

  app.setVisibility("hidden");
  // iOS trennt im Hintergrund; die Timer laufen dort nicht weiter
  oldConversation.drop();
  oldActivity.drop();
  app.pass(10_000);
  expect(app.connection()).toBe("");
  expect(app.conversationSources()).toHaveLength(1);

  // Zurück in der App: ohne Wartezeit neue Leitungen, kein Balken
  app.setVisibility("visible");
  expect(app.conversationSources()).toHaveLength(2);
  expect(app.activitySources()).toHaveLength(2);
  expect(app.connection()).toBe("");

  app.conversationSource().emit("open");
  app.activitySource().emit("open");
  await settle();
  expect(app.connection()).toBe("");
  // Nach der Frist und allen alten Timern: weder Balken noch zusätzliche Leitung
  app.advance(15_000);
  await settle();
  expect(app.connection()).toBe("");
  expect(app.conversationSources()).toHaveLength(2);
  expect(app.activitySources()).toHaveLength(2);
});

test("Timer aus dem Hintergrund zeigen beim Zurückkehren keinen Balken", async () => {
  const app = await started();
  app.setVisibility("hidden");
  app.conversationSource().drop();
  // Der Balken-Timer feuert noch im Hintergrund, der Neuaufbau schlägt dort fehl
  app.advance(1000);
  await settle();
  app.conversationSource().drop();
  app.advance(3000);
  await settle();
  expect(app.connection()).toBe("");

  app.setVisibility("visible");
  expect(app.connection()).toBe("");
  app.conversationSource().emit("open");
  await settle();
  app.advance(5000);
  await settle();
  expect(app.connection()).toBe("");
});

test("ein Ausfall über die Frist zeigt den Balken, ein späteres open nimmt ihn weg", async () => {
  const app = await started();
  app.conversationSource().drop();
  expect(app.connection()).toBe("");

  // Jeder Versuch scheitert; kurz vor der Frist noch kein Balken
  app.advance(1000);
  await settle();
  expect(app.server.me).toBe(1);
  app.conversationSource().drop();
  app.advance(1900);
  await settle();
  expect(app.connection()).toBe("");

  // Frist um, Verbindung steht weiter nicht
  app.advance(100);
  expect(app.connection()).toBe(LOST);

  // Der nächste Versuch klappt, nach dem Abgleich ist der Balken weg
  app.advance(2000);
  await settle();
  app.conversationSource().emit("open");
  await settle();
  expect(app.connection()).toBe("");
});

test("wiederholte Fehlschläge schieben die Frist nicht hinaus", async () => {
  const app = await started();
  app.conversationSource().drop();
  for (let i = 0; i < 3; i++) {
    app.advance(900);
    await settle();
    // Sichtbar und online lösen sofortige Versuche aus, die ebenfalls scheitern
    app.fireWindow("online");
    app.conversationSource().drop();
  }
  app.advance(300);
  expect(app.connection()).toBe(LOST);
});

test("online baut sofort neu auf und verwirft den wartenden Versuch", async () => {
  const app = await started();
  app.conversationSource().drop();
  app.activitySource().drop();
  // Mehrere Fehlschläge: die Wartezeit ist gewachsen
  for (let i = 0; i < 3; i++) {
    app.advance(10_000);
    await settle();
    app.conversationSource().drop();
    app.activitySource().drop();
  }
  const conversations = app.conversationSources().length;
  const activities = app.activitySources().length;

  app.fireWindow("online");
  expect(app.conversationSources()).toHaveLength(conversations + 1);
  expect(app.activitySources()).toHaveLength(activities + 1);
  app.conversationSource().emit("open");
  app.activitySource().emit("open");
  await settle();
  expect(app.connection()).toBe("");

  // Kein alter Timer baut danach noch einmal auf
  app.advance(30_000);
  await settle();
  expect(app.conversationSources()).toHaveLength(conversations + 1);
  expect(app.activitySources()).toHaveLength(activities + 1);
  expect(app.connection()).toBe("");
});

test("Wartezeit ist nach dem sofortigen Neuaufbau wieder 1 s", async () => {
  const app = await started();
  app.conversationSource().drop();
  for (let i = 0; i < 4; i++) {
    app.advance(10_000);
    await settle();
    app.conversationSource().drop();
  }
  app.fireWindow("online");
  const count = app.conversationSources().length;
  app.conversationSource().drop();
  app.advance(1000);
  await settle();
  expect(app.conversationSources()).toHaveLength(count + 1);
});

test("offene Leitung nach kurzer Pause bleibt, nach langer Pause wird sie neu aufgebaut", async () => {
  const app = await started();
  const first = app.conversationSource();

  app.setVisibility("hidden");
  app.pass(5000);
  app.setVisibility("visible");
  expect(app.conversationSources()).toHaveLength(1);
  expect(app.activitySources()).toHaveLength(1);
  expect(first.closed).toBe(false);

  // iOS legt die Leitung oft stumm tot: nach über 30 s neu, auch ohne error
  app.setVisibility("hidden");
  app.pass(31_000);
  app.setVisibility("visible");
  expect(first.closed).toBe(true);
  expect(app.conversationSources()).toHaveLength(2);
  expect(app.activitySources()).toHaveLength(2);
  const historyBefore = app.server.history;
  app.conversationSource().emit("open");
  app.activitySource().emit("open");
  await settle();
  // Nach open gleicht die Seite den Verlauf ab, wie immer
  expect(app.server.history).toBe(historyBefore + 1);
  expect(app.connection()).toBe("");
});

test("pageshow und sichtbar kurz hintereinander bauen nur einmal neu auf", async () => {
  const app = await started();
  app.setVisibility("hidden");
  app.conversationSource().drop();
  app.activitySource().drop();
  app.pass(2000);
  app.fireWindow("pageshow", { persisted: false });
  app.setVisibility("visible");
  expect(app.conversationSources()).toHaveLength(2);
  expect(app.activitySources()).toHaveLength(2);
});

test("aus dem Zurück-Cache: pageshow holt beide Ströme zurück", async () => {
  const app = await started();
  app.fireWindow("pagehide");
  expect(app.conversationSource().closed).toBe(true);
  expect(app.activitySource().closed).toBe(true);
  app.pass(60_000);
  app.fireWindow("pageshow", { persisted: true });
  expect(app.conversationSources()).toHaveLength(2);
  expect(app.activitySources()).toHaveLength(2);
  expect(app.conversationSource().closed).toBe(false);
});

test("Verlassen der Seite räumt den wartenden Balken weg", async () => {
  const app = await started();
  app.conversationSource().drop();
  app.fireWindow("pagehide");
  app.advance(10_000);
  await settle();
  expect(app.connection()).toBe("");
});
