// Einstellungen im Browser (Issue #38): Ansicht unter #/einstellungen/agenten
// mit Modell, Effort und Anweisungen je Agent, dazu „Agent ändern …" im
// Topic-Menü. Ohne Browser: Attrappen für DOM, fetch, EventSource, Timer,
// localStorage, location und history wie in web-app-manage.test.ts. Geladen
// werden settings.js und app.js wie im Browser nacheinander.
import { describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createInstructionsApi, InstructionsChanged, instructionsDigest, type InstructionsPort } from "../src/web/instructions";
import { createRevisionClock } from "../src/web/revision";
import { createSettingsApi, inheritedAgentValues, SettingsFileInvalid, type SettingsPort } from "../src/web/settings";
import { conversationEngines, createEnginesApi, type EngineAvailability, type EnginePort } from "../src/web/engines";
import { createDemoSettings, DEMO_SPEECH_OPTIONS, DEMO_STATUS_ENGINES, demoLocalMode } from "../src/web/demo";
import { apiModel } from "../src/lib/engines/api";
import { FIXED_SHORT, MOTOR_TOOL_TEXT } from "../src/lib/engines/tool-display";
import { TOOL_GAP_IDS, type EngineToolsResponse } from "../src/web/tool-parity-types";
import { TYBO_BRAND } from "./brand-fixture";
import { speechHarness, SPEECH_SOURCE } from "./speech-mode-fixture";
import { CALL_SOURCE, CALL_STATUS } from "./call-mode-fixture";
import { createDemoStatus } from "../src/web/demo";
import { cleanClaudePermissions } from "../src/web/claude-permission-status";

const publicDir = resolve(import.meta.dir, "..", "src", "web", "public");
const settingsSource = await readFile(resolve(publicDir, "settings.js"), "utf8");
const appSource = await readFile(resolve(publicDir, "app.js"), "utf8");

interface Node {
  children: Node[];
  attributes: Record<string, string>;
  [key: string]: any;
}

/** Alle Zuweisungen an innerHTML, über alle Knoten */
let htmlWrites: string[] = [];

function node(tag = "div"): Node {
  const n: Node = {
    tagName: tag.toUpperCase(),
    children: [],
    attributes: {},
    style: {},
    className: "",
    textContent: "",
    hidden: false,
    disabled: false,
    value: "",
    scrollTop: 0,
    scrollHeight: 0,
    clientHeight: 0,
    focused: 0,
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
    focus() { this.focused++; },
    select() {},
  };
  Object.defineProperty(n, "innerHTML", {
    set(v: string) { htmlWrites.push(v); },
    get() { return ""; },
  });
  return n;
}

class FakeEventSource {
  static all: FakeEventSource[] = [];
  listeners: Record<string, ((e: any) => void)[]> = {};
  closed = false;
  constructor(public url: string) { FakeEventSource.all.push(this); }
  addEventListener(type: string, fn: (e: any) => void) { (this.listeners[type] ??= []).push(fn); }
  close() { this.closed = true; }
  emit(type: string, event: any = {}) { for (const fn of this.listeners[type] ?? []) fn(event); }
}

const AGENTS = [
  { name: "general", label: "General" },
  { name: "research", label: "Research" },
  { name: "critic", label: "Critic" },
];
const AGENT_NAMES = AGENTS.map(a => a.name);
const CLAUDE = ["claude-opus-5-5", "claude-sonnet-5", "claude-haiku-5-5"];
const CODE = { model: { value: "claude-opus-5-5", source: "code" }, effort: { value: "high", source: "code" } };
const recently = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

const CODE_AUX = {
  judge: "claude:claude-opus-5",
  distill: "claude:claude-haiku-5-5",
  review: "claude:claude-haiku-5-5",
  threads: "claude:claude-haiku-5-5",
  "call-summary": "claude:claude-haiku-5-5",
};
/** Werte „aus .env" der Attrappe; Tests setzen sie und räumen sie wieder ab */
const ENV_LAYER: { aux: Record<string, string | undefined>; fallback: Record<string, string | boolean | undefined>; engine?: string } = { aux: {}, fallback: {} };

/** Standard-Effort aus dem Code je Modell; fest "high", außer ein Test gibt eine Regel vor */
type CodeEffort = (model: string) => string | null;
const FLAT_EFFORT: CodeEffort = () => CODE.effort.value;

/** Wirksame Werte wie die Resolver: eigener Eintrag, dann Standard aus der Datei, dann Code */
/** speech wie im Bot: Datei, sonst SPEECH_STT aus der .env-Schicht (hier gemini), sonst auto */
function speechEffective(settings: any) {
  const sp = settings?.speech ?? {};
  return {
    stt: sp.stt ? { value: sp.stt, source: "settings" } : { value: "gemini", source: "env" },
    tts: sp.tts ? { value: sp.tts, source: "settings" } : { value: "auto", source: "code" },
    language: sp.language ? { value: sp.language, source: "settings" } : { value: "auto", source: "code" },
  };
}

function effectiveFor(settings: any, codeEffort: CodeEffort) {
  const agents: Record<string, any> = {};
  for (const name of AGENT_NAMES) {
    const own = settings.agents?.[name] ?? {};
    const modelValue = own.model ?? settings.defaults?.model;
    const model = modelValue ? { value: modelValue, source: "settings" } : CODE.model;
    const effortValue = own.effort ?? settings.defaults?.effort;
    const effort = effortValue ? { value: effortValue, source: "settings" } : { value: codeEffort(model.value), source: "code" };
    agents[name] = { model, effort };
  }
  // Aux und Fallback (Issue #39): Datei vor .env (ENV_LAYER) vor Code
  const layer = (own: unknown, env: unknown, code: unknown) =>
    own !== undefined ? { value: own, source: "settings" } : env !== undefined ? { value: env, source: "env" } : { value: code, source: "code" };
  const aux: Record<string, any> = {};
  for (const p of Object.keys(CODE_AUX)) aux[p] = layer(settings.aux?.[p], (ENV_LAYER.aux as any)[p], (CODE_AUX as any)[p]);
  const fb = settings.fallback ?? {};
  const fallback = {
    k3: layer(fb.k3, ENV_LAYER.fallback.k3, true),
    k3Model: layer(undefined, ENV_LAYER.fallback.k3Model, "moonshotai/kimi-k3"),
    k3Provider: layer(undefined, ENV_LAYER.fallback.k3Provider, "Fireworks"),
    openrouterModel: layer(fb.openrouterModel, ENV_LAYER.fallback.openrouterModel, "minimax/minimax-m2.7"),
    ollamaModel: layer(fb.ollamaModel, ENV_LAYER.fallback.ollamaModel, "qwen3:8b"),
    offlineOnly: layer(fb.offlineOnly, ENV_LAYER.fallback.offlineOnly, false),
  };
  // Motor (Issue #126): Datei vor .env (ENV_LAYER.engine) vor Claude Code
  const engine = { default: layer(settings.engine?.default, ENV_LAYER.engine, "claude") };
  return { agents, aux, fallback, engine };
}

/** Motoren und Stufen wie botSettings.engineOptions */
const ENGINE_OPTIONS = {
  engines: [
    { id: "claude", label: "Claude Code" },
    { id: "codex", label: "Codex" },
    { id: "opencode", label: "OpenCode" },
  ],
  codexEffortLevels: ["low", "medium", "high", "xhigh", "max"],
  codexSandboxLevels: ["read-only", "workspace-write", "full"],
  codexDefaultSandbox: "full",
  opencodePermissionLevels: ["ask-deny", "auto"],
  opencodeDefaultPermission: "auto",
};
/** Verfügbarkeit der Attrappe: Claude angemeldet, Codex nicht, OpenCode angemeldet */
const AVAILABILITY: EngineAvailability[] = [
  { engine: "claude", label: "Claude Code", installed: true, loggedIn: true, version: "2.1.281" },
  { engine: "codex", label: "Codex", installed: true, loggedIn: false, version: "0.155.1", message: "Codex ist nicht angemeldet: im Terminal `codex login` ausführen" },
  { engine: "opencode", label: "OpenCode", installed: true, loggedIn: true, version: "1.18.33" },
];
/** Session-Schlüssel wie im Bot, Gruppe -1001 und Nutzer 7 */
const sessionKeyOf = (id: string) =>
  id === "dm" ? "dm:7" : /^topic-\d+$/.test(id) ? `topic:-1001:${id.slice(6)}` : /^w-[a-z0-9]+$/.test(id) ? `web:${id}` : null;

/** Wirksame und geerbte Werte wie der Server; inherited über dieselbe Funktion wie in src/web/settings.ts */
function view(settings: any, extra: Record<string, unknown> = {}, codeEffort: CodeEffort = FLAT_EFFORT) {
  const port = { agents: AGENT_NAMES, effective: (s: any) => effectiveFor(s, codeEffort) as any };
  const inherited = inheritedAgentValues(port, settings);
  return { settings, effective: effectiveFor(settings, codeEffort), inherited, agents: AGENT_NAMES, effortLevels: ["low", "medium", "high", "xhigh"], ...extra };
}

interface Options {
  /** Issue #597: echtes Demo-Schema und wirksame Werte für Briefing und Check-in. */
  proactive?: boolean;
  /** Issue #674: Schlüsselanzeige und verzögerte bzw. fehlgeschlagene Abfrage. */
  openrouterKey?: any;
  openrouterOffline?: boolean;
  holdOpenrouter?: boolean;
  /** Issue #250: speech.js vor settings.js laden, mit Attrappen für Mikrofon, AudioContext und Stimme */
  speech?: boolean;
  /** Issue #258: call.js nach speech.js laden; GET /api/voice nennt modes.call */
  call?: boolean;
  /** Issue #260: modes.call in GET /api/voice (ohne call.js), Standard CALL_STATUS bei call */
  callStatus?: any;
  /** Issue #260: Antwort auf POST /api/voice/call/probe je Aufruf (1, 2, …) */
  probe?: (n: number) => { status: number; body: any };
  /** Issue #276: Antwort auf POST /api/voice/call/voice-probe je Aufruf (1, 2, …) */
  voiceProbe?: (n: number) => Response;
  hash?: string;
  settings?: any;
  fileInvalid?: boolean;
  instructions?: Record<string, string[]>;
  telegram?: { dm: any; topics: any[] };
  stored?: string;
  /** Verlauf je Telegram-Gespräch */
  history?: Record<string, any[]>;
  rights?: any;
  /** GET /api/settings antwortet mit 500 */
  settingsGetFails?: boolean;
  /** Standard-Effort aus dem Code je Modell */
  codeEffort?: CodeEffort;
  /** Antwort von /api/models (Issue #39) */
  models?: any;
  /** /api/models antwortet mit 500 */
  modelsFail?: boolean;
  /** Antwort von /api/status (Issue #39) */
  status?: any;
  /** Antwort von /api/routines (Issue #284); ohne: 503 */
  routines?: any;
  /** Antwort von /api/reminders (Issue #323); ohne: 503 */
  reminders?: any;
  /** Antworten von /api/routines/<id>/runs (Issue #285) nach id; fehlt die id: 404 */
  routineRuns?: Record<string, any>;
  /** Issue #111: Seite mit Version geladen, der Server nennt eine neuere */
  newVersion?: boolean;
  /** Verfügbarkeit der Motoren (Issue #126), Standard AVAILABILITY */
  availability?: EngineAvailability[];
  /** GET /api/engines antwortet mit 500 */
  enginesFail?: boolean;
  /** engineOptions in GET /api/settings, Standard ENGINE_OPTIONS */
  engineOptions?: typeof ENGINE_OPTIONS;
  engineView?: any;
  /** GET /api/conversations ohne Motor-Angaben (Server ohne Motor-Port) */
  noEngineInfo?: boolean;
  /** Ältere Web-Gespräche (IDs w-…), ohne sie keine */
  web?: { id: string; agent: string; title: string }[];
}

function setup(options: Options = {}) {
  FakeEventSource.all = [];
  htmlWrites = [];
  const elements: Record<string, Node> = {};
  const document: Record<string, any> = {
    activeElement: null,
    getElementById(id: string) { return (elements[id] ??= node()); },
    createElement(tag: string) { return node(tag); },
    createDocumentFragment() { const f = node(); f.fragment = true; return f; },
    visibilityState: "visible",
    addEventListener(type: string, fn: () => void) { (docListeners[type] ??= []).push(fn); },
  };
  const docListeners: Record<string, (() => void)[]> = {};
  if (options.newVersion) elements["ui-version"] = Object.assign(node(), { getAttribute: (n: string) => (n === "content" ? "0123456789abcdef" : null) });
  let reloads = 0;
  const store: Record<string, string> = {};
  if (options.stored) store["tybo-last-conversation"] = options.stored;
  const windowListeners: Record<string, ((e: any) => void)[]> = {};
  const fire = (type: string) => { for (const fn of windowListeners[type] ?? []) fn({}); };
  /** Verlauf der Adressen wie im Browser; hashchange nur bei Änderung */
  const nav = { entries: [options.hash ?? ""], index: 0, replaced: [] as string[], backs: 0 };
  const location: Record<string, any> = {
    href: "/",
    pathname: "/",
    search: "",
    reload() { reloads++; },
    get hash() { return nav.entries[nav.index]; },
    set hash(value: string) {
      const next = value && !value.startsWith("#") ? "#" + value : value;
      if (next === nav.entries[nav.index]) return;
      nav.entries = nav.entries.slice(0, nav.index + 1).concat(next);
      nav.index++;
      fire("hashchange");
    },
  };
  const history = {
    replaceState(_s: unknown, _t: string, url: string) {
      const hash = url.includes("#") ? url.slice(url.indexOf("#")) : "";
      nav.entries[nav.index] = hash;
      nav.replaced.push(url);
    },
    back() {
      nav.backs++;
      if (nav.index === 0) return;
      nav.index--;
      fire("hashchange");
    },
  };
  const window: Record<string, any> = {
    TYBO_BRAND,
    TyboConversationFiles: { create: () => ({ select() {}, live() {} }) },
    localStorage: {
      getItem: (key: string) => store[key] ?? null,
      setItem: (key: string, value: string) => { store[key] = value; },
      removeItem: (key: string) => { delete store[key]; },
    },
    matchMedia: () => ({ matches: false }),
    getComputedStyle: () => ({ lineHeight: "22", paddingTop: "0", paddingBottom: "0", borderTopWidth: "0", borderBottomWidth: "0" }),
    addEventListener(type: string, fn: (e: any) => void) { (windowListeners[type] ??= []).push(fn); },
    location,
    history,
    URL: { createObjectURL: () => "blob:hoerprobe", revokeObjectURL() {} },
  };
  const speechFakes = options.speech ? speechHarness() : null;
  if (speechFakes) Object.assign(window, { ...speechFakes.win, localStorage: window.localStorage });
  const timers = new Map<number, () => void>();
  let nextTimer = 1;
  const setTimeout = (fn: () => void) => { const id = nextTimer++; timers.set(id, fn); return id; };
  const clearTimeout = (id: number) => { timers.delete(id); };

  const server = {
    settings: structuredClone(options.settings ?? { agents: { research: { model: "claude-sonnet-5" }, critic: { effort: "xhigh" } } }),
    fileInvalid: options.fileInvalid ?? false,
    settingsGetFails: options.settingsGetFails ?? false,
    /** GET /api/settings scheitert ohne Antwort (Netzwerkfehler) */
    settingsGetOffline: false,
    instructions: structuredClone(options.instructions ?? { research: ["Antworte kürzer."] }) as Record<string, string[]>,
    telegram: structuredClone(options.telegram ?? { dm: null, topics: [] }),
    requests: [] as { method: string; path: string; body: any }[],
    /** Feste Antworten, sonst wie der Server */
    settingsPatch: null as null | { status: number; body: any } | "offline",
    instructionsWrite: null as null | { status: number; body: any },
    restart: { status: 202, body: { requested: true, supervisor: "launchd", message: "Neustart angefordert." } } as { status: number; body: any },
    logoutAll: { status: 200, body: { ok: true, loggedOut: false } } as { status: number; body: any } | "offline",
    devices: [] as { id: string; name: string; createdAt: string; lastUsedAt: string | null }[],
    devicesCode: 200,
    sessions: [] as { id: string; createdAt: number; lastUsedAt: number; origin: string; current: boolean }[],
    sessionsCode: 200,
    sessionDeleteCode: 200,
    deviceDelete: null as null | "offline" | { status: number; body: any },
    /** /api/models (Issue #39); modelsFails: HTTP 500, modelsOffline: Netzwerkfehler */
    models: structuredClone(options.models ?? { claude: { models: CLAUDE, custom: true }, openrouter: { models: [] }, ollama: { models: [] } }),
    modelsFails: options.modelsFail ?? false,
    modelsOffline: false,
    /** /api/status (Issue #39); statusOffline: Server weg (Neustart), statusCode: HTTP-Status */
    status: structuredClone(options.status ?? null) as any,
    statusOffline: false,
    statusCode: 200,
    /** /api/routines (Issue #284); routinesCode: HTTP-Status */
    routines: structuredClone(options.routines ?? null) as any,
    routinesCode: 200,
    routineRuns: structuredClone(options.routineRuns ?? {}) as Record<string, any>,
    /** HTTP-Status für /api/routines/<id>/runs nach id (Fehler einspielen) */
    routineRunsCode: {} as Record<string, number>,
    /** GET /api/routines scheitert ohne Antwort (Server weg) */
    routinesOffline: false,
    /**
     * POST /api/routines/<id>/<aktion> (Issue #288): Antwort je Aufruf;
     * "lost": die Aktion läuft (der Test ändert den Stand), die Antwort geht verloren
     */
    routineAct: null as null | ((id: string, action: string, body: any) => { status: number; body: any } | "lost"),
    /** /api/reminders (Issue #323); remindersCode: HTTP-Status; reminderCancel: Antwort je POST, "lost": Antwort geht verloren */
    reminders: structuredClone(options.reminders ?? null) as any,
    remindersCode: 200,
    reminderCancel: null as null | ((id: string) => { status: number; body: any } | "lost"),
    restartRequired: false,
    agentPatch: null as null | { status: number; body: any },
    /** Antwort auf PATCH { agent } zurückhalten, bis release() */
    holdAgentPatch: false,
    release: null as null | (() => void),
    /** Anweisungs-Anfragen mit dieser Methode zurückhalten; GET liest den Stand vorher */
    holdInstructions: new Set<string>(),
    instructionReleases: [] as { method: string; release: () => void }[],
    /** Anweisungs-Schreiben dieser Methode ausführen, die Antwort aber zurückhalten */
    holdInstructionReplies: new Set<string>(),
    /** GET /api/conversations: Stand beim Absenden, Antwort bis release zurückhalten */
    holdConversations: false,
    conversationReleases: [] as (() => void)[],
    /** Antworten auf /api/settings mit dieser Methode zurückhalten; der Stand steht vorher fest */
    holdSettings: new Set<string>(),
    settingsReleases: [] as { method: string; release: () => void }[],
    /** PATCH vor dem Schreiben anhalten (Stand noch alt), bis release */
    holdPatchBeforeWrite: false,
    patchWriteRelease: null as null | (() => void),
    /** Motor (Issue #126): Verfügbarkeit, GET /api/engines scheitert, Antwort auf „Auf Standard" */
    availability: structuredClone(options.availability ?? AVAILABILITY),
    enginesFails: options.enginesFail ?? false,
    openrouterKey: options.openrouterKey ?? { configured: false },
    openrouterOffline: options.openrouterOffline ?? false,
    holdOpenrouter: options.holdOpenrouter ?? false,
    openrouterReleases: [] as (() => void)[],
    engineView: structuredClone(options.engineView ?? { order: [], auto: { enabled: false, threshold: 95, returnBelow: 80 }, usage: {}, blocks: [] }),
    engineCheck: null as null | { status: number; body: any } | "offline",
    engineCheckedView: null as any,
    holdEngineMethods: new Set<string>(),
    engineReleases: [] as { method: string; release: () => void }[],
    engineReset: null as null | { status: number; body: any } | "offline",
    /** Session-Resets je Gespräch wie /motor standard */
    engineResets: [] as string[],
    /** Startzeit des simulierten Prozesses (boot der Versionsnummern) */
    boot: 1000,
    /** Bot neu gestartet: neue APIs mit späterem boot, Zähler beginnen neu */
    restartProcess() {
      server.boot += 1000;
      apis = createApis();
    },
  };
  /**
   * /api/settings und die Anweisungen laufen durch die echten
   * createSettingsApi und createInstructionsApi (Schreibkette, Versionsnummern,
   * Bedingung beim Löschen); nur Speicher und Resolver sind Attrappen.
   */
  const settingsPort: SettingsPort = {
    agents: AGENT_NAMES,
    effortLevels: ["low", "medium", "high", "xhigh"],
    current: () => structuredClone(server.settings),
    readForWrite: async () => {
      if (server.fileInvalid) throw new SettingsFileInvalid();
      return structuredClone(server.settings);
    },
    validate: value => options.proactive ? createDemoSettings({}).validate(value) : ({ ok: true, value: value as any }),
    write: async value => {
      if (server.holdPatchBeforeWrite) await new Promise<void>(r => { server.patchWriteRelease = r; });
      server.settings = structuredClone(value);
    },
    effective: settings => ({ ...effectiveFor(settings, options.codeEffort ?? FLAT_EFFORT), speech: speechEffective(settings),
      ...(options.proactive ? { proactive: createDemoSettings({}).effective(settings).proactive } : {}) }) as any,
    engineOptions: options.engineOptions ?? ENGINE_OPTIONS,
    // Hören und Sprechen (Issue #248): Anbieter der Demo, je Stufe verfügbare und nicht verfügbare
    speechOptions: () => structuredClone(DEMO_SPEECH_OPTIONS),
  };
  /** Motor-Port über server.settings (Issue #126); GET /api/engines und „Auf Standard" laufen durch createEnginesApi */
  const enginePort: EnginePort = {
    engines: ENGINE_OPTIONS.engines,
    resolvedModels: () => {
      const model = effectiveFor(server.settings, FLAT_EFFORT).agents.general.model.value;
      return { claude: model, api: apiModel(model), codex: server.settings.engine?.codex?.model ?? null, opencode: server.settings.engine?.opencode?.model ?? null };
    },
    timeZone: () => "Europe/Berlin",
    standard: () =>
      server.settings.engine?.default
        ? { engine: server.settings.engine.default, source: "settings" }
        : ENV_LAYER.engine
          ? { engine: ENV_LAYER.engine, source: "env" }
          : { engine: "claude", source: "code" },
    overrides: () => ({ ...(server.settings.engine?.topics ?? {}) }),
    agentEngines: () => Object.fromEntries(Object.entries(server.settings.agents ?? {}).filter(([, a]) => a.engine).map(([id, a]) => [id, a.engine!])),
    sessionKey: sessionKeyOf,
    availability: async () => structuredClone(server.availability),
    switchStatus: async () => structuredClone(server.engineView),
    check: async () => {
      if (server.engineCheckedView) server.engineView = structuredClone(server.engineCheckedView);
      return { notMeasured: ["codex"], measurementResults: { claude: "measured", codex: "not-measurable", opencode: "not-measurable", api: "not-measurable" } };
    },
    removeOverride: async key => {
      const topics = server.settings.engine?.topics;
      if (!topics || !(key in topics)) return false;
      delete topics[key];
      if (!Object.keys(topics).length) delete server.settings.engine.topics;
      if (!Object.keys(server.settings.engine).length) delete server.settings.engine;
      return true;
    },
  };
  /** Wie src/lib/agent-overrides.ts; server.instructions ist die Datei, Tests ändern sie wie /agent in Telegram */
  const unchanged = (agent: string, check?: (list: readonly string[]) => boolean) => {
    if (check && !check(server.instructions[agent] ?? [])) throw new InstructionsChanged();
  };
  const instructionsPort: InstructionsPort = {
    list: agent => [...(server.instructions[agent] ?? [])],
    add: async (agent, text) => (server.instructions[agent] ??= []).push(text),
    clear: async (agent, check) => {
      unchanged(agent, check);
      const n = (server.instructions[agent] ?? []).length;
      server.instructions[agent] = [];
      return n;
    },
    removeLast: async (agent, check) => {
      unchanged(agent, check);
      return (server.instructions[agent] ?? []).pop();
    },
  };
  const createApis = () => ({
    settings: createSettingsApi(settingsPort, () => {}, createRevisionClock(server.boot)),
    instructions: createInstructionsApi(instructionsPort, new Set(AGENT_NAMES), () => {}, createRevisionClock(server.boot)),
    engines: createEnginesApi(
      enginePort,
      {
        conversations: async () => [
          ...(server.telegram.dm ? [{ id: server.telegram.dm.id, title: server.telegram.dm.title }] : []),
          ...server.telegram.topics.map((t: any) => ({ id: t.id, title: t.title })),
        ],
        resetConversation: async (id, options) => {
          server.engineResets.push(id);
          await options.beforeReset?.();
          await options.whileBlocked?.();
          return "done";
        },
      },
      () => {},
      createRevisionClock(server.boot)
    ),
  });
  let apis = createApis();
  const holdSetting = (method: string) =>
    server.holdSettings.has(method)
      ? new Promise<void>(r => { server.settingsReleases.push({ method, release: r }); })
      : Promise.resolve();
  const holdInstruction = (method: string) =>
    server.holdInstructions.has(method)
      ? new Promise<void>(r => { server.instructionReleases.push({ method, release: r }); })
      : Promise.resolve();
  const fetch = async (path: string, init?: { method?: string; body?: string }) => {
    // Anwesenheit (Issue #226) läuft nebenher und zählt hier nicht mit
    if (path === "/api/presence") return { ok: true, status: 204, json: async () => ({}) } as any;
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(init.body) : undefined;
    server.requests.push({ method, path, body });
    if (path === "/api/version") return Response.json({ version: "fedcba9876543210" });
    if (path === "/api/agents") return Response.json({ agents: AGENTS, defaultAgent: "general" });
    // System-Prompt (Issue #51): hier nur Beiwerk, geprüft in web-app-agents-manage.test.ts
    const promptPath = path.match(/^\/api\/agents\/([^/]+)\/prompt$/);
    if (promptPath && method === "GET") {
      return Response.json({ name: promptPath[1], systemPrompt: "Beispiel-Prompt", codePrompt: "Beispiel-Prompt", promptSource: "code" });
    }
    if (path === "/api/conversations" && method === "GET") {
      // Motor je Gespräch und Standard wie server.ts (Issue #126), über dieselbe Funktion
      const telegram = structuredClone(server.telegram);
      if (!options.noEngineInfo) {
        const ids = [...(telegram.dm ? [telegram.dm] : []), ...telegram.topics];
        const engines = conversationEngines(enginePort, ids);
        if (telegram.dm) telegram.dm.engine = engines[telegram.dm.id];
        for (const t of telegram.topics) t.engine = engines[t.id];
      }
      const engine = options.noEngineInfo ? {} : { engine: { default: enginePort.standard().engine } };
      const web = structuredClone(options.web ?? []) as any[];
      if (!options.noEngineInfo) {
        const engines = conversationEngines(enginePort, web);
        for (const c of web) c.engine = engines[c.id];
      }
      const response = Response.json({ conversations: web, telegram, ...engine });
      if (server.holdConversations) await new Promise<void>(r => { server.conversationReleases.push(r); });
      return response;
    }
    if (path === "/api/telegram/rights") return Response.json(options.rights ?? { group: true, manageTopics: true, deleteMessages: true });
    if (path === "/api/models") {
      if (server.modelsOffline) throw new TypeError("offline");
      if (server.modelsFails) return Response.json({ error: "kaputt" }, { status: 500 });
      return Response.json(server.models);
    }
    if (path === "/api/voice" && method === "GET") {
      const call = options.callStatus ?? (options.call ? CALL_STATUS : null);
      return Response.json({ modes: { local: demoLocalMode(server.settings), ...(call ? { call } : {}) } });
    }
    if (path === "/api/voice/call/voice-probe" && method === "POST") {
      return options.voiceProbe ? options.voiceProbe(server.requests.filter(x => x.path === path).length) : Response.json({ error: "Hörprobe ist nicht eingerichtet" }, { status: 503 });
    }
    if (path === "/api/voice/call/probe" && method === "POST") {
      const r = options.probe ? options.probe(server.requests.filter(x => x.path === path).length) : { status: 503, body: { error: "Telefonhörer ist nicht eingerichtet" } };
      return Response.json(r.body, { status: r.status });
    }
    if (path === "/api/engines/openrouter" && method === "GET") {
      const offline = server.openrouterOffline;
      const body = structuredClone(server.openrouterKey);
      if (server.holdOpenrouter) await new Promise<void>(release => server.openrouterReleases.push(release));
      if (offline) throw new TypeError("Netzfehler TESTWERT-674-BROWSER");
      return Response.json(body);
    }
    if (path === "/api/engines" && method === "GET") {
      if (server.enginesFails) return Response.json({ error: "kaputt" }, { status: 500 });
      const result = await apis.engines.get();
      if (server.holdEngineMethods.has("GET")) await new Promise<void>(release => server.engineReleases.push({ method, release }));
      return Response.json(result.body, { status: result.status });
    }
    if (path === "/api/engines/check" && method === "POST") {
      if (server.engineCheck === "offline") throw new TypeError("offline");
      const result = server.engineCheck ?? await apis.engines.check();
      if (server.holdEngineMethods.has("POST")) await new Promise<void>(release => server.engineReleases.push({ method, release }));
      return Response.json(result.body, { status: result.status });
    }
    if (path === "/api/engines/reset" && method === "POST") {
      if (server.engineReset === "offline") throw new TypeError("offline");
      if (server.engineReset) return Response.json(server.engineReset.body, { status: server.engineReset.status });
      const result = await apis.engines.reset(init?.body ?? "");
      return Response.json(result.body, { status: result.status });
    }
    const reminderCancel = /^\/api\/reminders\/([^/]+)\/cancel$/.exec(path);
    if (reminderCancel && method === "POST") {
      const r = server.reminderCancel ? server.reminderCancel(decodeURIComponent(reminderCancel[1])) : { status: 503, body: { error: "nicht eingerichtet" } };
      if (r === "lost") throw new TypeError("Verbindung abgebrochen");
      return Response.json(r.body, { status: r.status });
    }
    if (path === "/api/reminders") {
      return Response.json(server.reminders ?? { error: "Erinnerungen sind hier nicht eingerichtet." }, { status: server.reminders ? server.remindersCode : 503 });
    }
    if (path === "/api/routines" && server.routinesOffline) throw new TypeError("offline");
    const routineAct = /^\/api\/routines\/([^/]+)\/(pause|resume|run)$/.exec(path);
    if (routineAct && method === "POST") {
      const r = server.routineAct ? server.routineAct(decodeURIComponent(routineAct[1]), routineAct[2], body) : { status: 503, body: { error: "nicht eingerichtet" } };
      if (r === "lost") throw new TypeError("Verbindung abgebrochen");
      return Response.json(r.body, { status: r.status });
    }
    if (path === "/api/routines") {
      return Response.json(server.routines ?? { error: "Routinen sind hier nicht eingerichtet." }, { status: server.routines ? server.routinesCode : 503 });
    }
    const routineRuns = /^\/api\/routines\/([^/]+)\/runs$/.exec(path);
    if (routineRuns) {
      const id = decodeURIComponent(routineRuns[1]);
      const code = server.routineRunsCode[id];
      if (code && code !== 200) return Response.json({ error: "Verlauf der Routine nicht lesbar (Test)." }, { status: code });
      const body = server.routineRuns[id];
      return Response.json(body ?? { error: "Keine solche Routine." }, { status: body ? 200 : 404 });
    }
    if (path === "/api/status") {
      if (server.statusOffline) throw new TypeError("offline");
      return Response.json(server.status ?? { error: "kein Status" }, { status: server.status ? server.statusCode : 500 });
    }
    if (path === "/api/settings" && method === "GET" && (server.settingsGetOffline || server.settingsGetFails)) {
      // Auch Fehler lassen sich zurückhalten; ob es scheitert, steht beim Absenden fest
      const offline = server.settingsGetOffline;
      await holdSetting(method);
      if (offline) throw new TypeError("offline");
      return Response.json({ error: "kaputt" }, { status: 500 });
    }
    if (path === "/api/settings" && method === "GET") {
      // Der Stand steht vor dem Zurückhalten fest
      const result = await apis.settings.get();
      await holdSetting(method);
      return Response.json(result.body, { status: result.status });
    }
    if (path === "/api/settings" && method === "PATCH") {
      if (server.settingsPatch === "offline") throw new TypeError("offline");
      if (server.settingsPatch) return Response.json(server.settingsPatch.body, { status: server.settingsPatch.status });
      const result = await apis.settings.patch(init?.body ?? "");
      if (result.status === 200 && server.restartRequired) result.body.restartRequired = true;
      await holdSetting(method);
      return Response.json(result.body, { status: result.status });
    }
    if (path === "/api/restart") {
      if ((server as any).restartThrows) throw new TypeError("offline");
      return Response.json(server.restart.body, { status: server.restart.status });
    }
    if (path === "/api/logout-all") {
      if (server.logoutAll === "offline") throw new TypeError("offline");
      if (server.logoutAll.status === 200) server.devices = [];
      return Response.json(server.logoutAll.body, { status: server.logoutAll.status });
    }
    if (path === "/api/sessions") return Response.json({ sessions: server.sessions }, { status: server.sessionsCode });
    if (path.startsWith("/api/sessions/") && method === "DELETE") {
      const target = server.sessions.find(s => s.id === path.split("/").at(-1));
      if (server.sessionDeleteCode === 200) server.sessions = server.sessions.filter(s => s !== target);
      return Response.json({ ok: server.sessionDeleteCode === 200, loggedOut: target?.current }, { status: server.sessionDeleteCode });
    }
    if (path === "/api/devices") return Response.json({ devices: server.devices }, { status: server.devicesCode });
    if (path.startsWith("/api/devices/") && method === "DELETE") {
      if (server.deviceDelete === "offline") throw new TypeError("offline");
      if (server.deviceDelete) return Response.json(server.deviceDelete.body, { status: server.deviceDelete.status });
      server.devices = server.devices.filter(d => d.id !== path.split("/").at(-1));
      return Response.json({ ok: true });
    }
    const inst = path.match(/^\/api\/agents\/([^/]+)\/instructions(\/last)?$/);
    if (inst) {
      const [, name, last] = inst;
      // GET liest den Stand vor dem Zurückhalten, Schreiben schreibt erst danach
      if (method === "GET") {
        const result = await apis.instructions.handle(name, !!last, method, "");
        await holdInstruction(method);
        return Response.json(result.body, { status: result.status });
      }
      await holdInstruction(method);
      if (server.instructionsWrite) return Response.json(server.instructionsWrite.body, { status: server.instructionsWrite.status });
      const result = await apis.instructions.handle(name, !!last, method, init?.body ?? "");
      if (server.holdInstructionReplies.has(method)) await new Promise<void>(r => { server.instructionReleases.push({ method, release: r }); });
      return Response.json(result.body, { status: result.status });
    }
    const topicPatch = path.match(/^\/api\/conversations\/(topic-\d+)$/);
    if (topicPatch && method === "PATCH") {
      if (server.holdAgentPatch) await new Promise<void>(r => { server.release = r; });
      if (server.agentPatch) return Response.json(server.agentPatch.body, { status: server.agentPatch.status });
      const t = server.telegram.topics.find((x: any) => x.id === topicPatch[1]);
      if (!t) return Response.json({ error: "Gespräch nicht gefunden" }, { status: 404 });
      t.agent = body.agent;
      return Response.json({ conversation: { ...t, engineStage: undefined }, note: "Gilt ab der nächsten Nachricht in diesem Topic." });
    }
    const messages = path.match(/^\/api\/conversations\/([^/]+)\/messages$/);
    if (messages) return Response.json({ messages: options.history?.[messages[1]] ?? [], hasMore: false, running: false });
    return Response.json({ error: "unbekannt" }, { status: 404 });
  };

  elements["chat-log"] = node();
  new Function("document", "window", "fetch", "EventSource", "setTimeout", "clearTimeout", `${options.speech ? SPEECH_SOURCE + "\n" : ""}${options.call ? CALL_SOURCE + "\n" : ""}${settingsSource}\n${appSource}`)(
    document, window, fetch, FakeEventSource, setTimeout, clearTimeout
  );

  const requests = (method: string, prefix = "") => server.requests.filter(r => r.method === method && r.path.startsWith(prefix));
  /** Tiefensuche im Einstellungsbereich */
  const all = (root: Node = elements["settings-panel"]): Node[] => [root, ...root.children.flatMap((c: Node) => all(c))];
  const byKey = (key: string) => all().find(n => n.attributes["data-focus-key"] === key);
  const agentHead = (name: string) => byKey(`agent:${name}`)!;
  const select = (id: string) => all().find(n => n.id === id)!;
  const byClass = (cls: string, root?: Node) => all(root).filter(n => String(n.className).split(" ").includes(cls));
  const texts = (cls: string, root?: Node) => byClass(cls, root).map(n => n.textContent);
  const choose = (id: string, value: string) => { const s = select(id); s.value = value; s.dispatch("change"); };
  const click = (key: string) => { const b = byKey(key); if (!b) throw new Error(`Knopf ${key} fehlt`); b.dispatch("click"); };
  const headerPanel = () => elements["conversation-actions"].children[0];
  const panelButtons = (panel: Node) => panel.children.filter((c: Node) => c.attributes["type"] === "button");
  /** Tab wird sichtbar (Issue #111) */
  const visible = () => { for (const fn of docListeners["visibilitychange"] ?? []) fn(); };
  return {
    server, elements, nav, window, requests, all, byKey, agentHead, select, byClass, texts, choose, click, headerPanel, panelButtons, timers, fire,
    visible, reloads: () => reloads, store, speechFakes, document,
  };
}

async function settle() {
  for (let i = 0; i < 40; i++) await Bun.sleep(0);
}

async function openAgent(app: ReturnType<typeof setup>, name: string) {
  app.agentHead(name).dispatch("click");
  await settle();
}

/** Über „Zurück" schließen und über das Zahnrad wieder öffnen */
async function closeSettings(app: ReturnType<typeof setup>) {
  app.elements["settings-back"].dispatch("click");
  await settle();
}

async function reopenSettings(app: ReturnType<typeof setup>) {
  app.elements["open-settings"].dispatch("click");
  await settle();
}

const helpers = new Function("document", "window", `${settingsSource}\nreturn { settingsTabFromHash, inheritedLabel, agentSettingsPatch, isNotOlder: typeof isNotOlder === "function" ? isNotOlder : undefined, MODEL_DEFAULT, MODEL_CUSTOM, EFFORT_DEFAULT };`)(
  { getElementById: () => null }, {}
) as any;

describe("Hilfsfunktionen", () => {
  test("Reiter aus der Adresse: unbekannte werden zu Agenten, fremde Adressen null", () => {
    expect(helpers.settingsTabFromHash("#/einstellungen/agenten")).toBe("agenten");
    expect(helpers.settingsTabFromHash("#/einstellungen")).toBe("agenten");
    // Seit Issue #39 fertig
    expect(helpers.settingsTabFromHash("#/einstellungen/modelle")).toBe("modelle");
    expect(helpers.settingsTabFromHash("#/einstellungen/status")).toBe("status");
    expect(helpers.settingsTabFromHash("#/einstellungen/quatsch")).toBe("agenten");
    for (const hash of ["", "#", "#/einstellungenX", "#/chat", undefined]) expect(helpers.settingsTabFromHash(hash)).toBeNull();
  });

  test("„Standard (…)\" nennt Wert und Quelle; ohne Effort entscheidet Claude", () => {
    expect(helpers.inheritedLabel({ value: "claude-opus-5-5", source: "code" })).toBe("Standard (claude-opus-5-5, Voreinstellung)");
    expect(helpers.inheritedLabel({ value: "medium", source: "env" })).toBe("Standard (medium, .env)");
    expect(helpers.inheritedLabel({ value: "claude-sonnet-5", source: "settings" })).toBe("Standard (claude-sonnet-5, allgemeine Einstellung)");
    expect(helpers.inheritedLabel({ value: null, source: "code" })).toBe("Standard (Claude entscheidet)");
  });

  test("Teiländerung: nur Geändertes, Standard als null, eigenes Modell getrimmt", () => {
    const { agentSettingsPatch: p, MODEL_DEFAULT: D, MODEL_CUSTOM: C, EFFORT_DEFAULT: E } = helpers;
    expect(p({ model: D, effort: E }, {})).toEqual({ patch: null });
    expect(p({ model: D, effort: E }, { model: "x", effort: "low" })).toEqual({ patch: { model: null, effort: null } });
    expect(p({ model: C, custom: "  vendor/m  ", effort: "low" }, { effort: "low" })).toEqual({ patch: { model: "vendor/m" } });
    expect(p({ model: C, custom: "   ", effort: E }, {}).error).toBeTruthy();
    expect(p({ model: "claude-sonnet-5", effort: E }, { model: "claude-sonnet-5" })).toEqual({ patch: null });
  });
});

describe("Einstellungsansicht: Einstieg, Adresse, Zurück", () => {
  test("Zahnrad in der Seitenleiste öffnet #/einstellungen/agenten; Zurück führt zum Chat", async () => {
    const app = setup();
    await settle();
    expect(app.elements["main"].attributes["data-view"]).toBeUndefined();
    expect(app.requests("GET", "/api/settings")).toHaveLength(0);

    app.elements["open-settings"].dispatch("click");
    await settle();
    expect(app.window.location.hash).toBe("#/einstellungen/agenten");
    expect(app.elements["settings"].hidden).toBe(false);
    expect(app.elements["main"].attributes["data-view"]).toBe("settings");
    expect(app.elements["open-settings"].attributes["aria-current"]).toBe("page");
    expect(app.elements["settings-title"].focused).toBe(1);
    expect(app.requests("GET", "/api/settings")).toHaveLength(1);
    expect(app.requests("GET", "/api/models")).toHaveLength(1);

    // Reiter: Agenten gewählt, Modelle und Status seit Issue #39 frei, Schlüssel seit #63, Sprechen seit #248, Erinnerungen seit #323, Farben seit #1055
    const tabs = app.elements["settings-tabs"].children;
    expect(tabs.map((t: Node) => t.textContent)).toEqual(["Agenten", "Modelle", "Sprechen", "Schlüssel", "Status", "Routinen", "Erinnerungen", "Farben", "Gerät"]);
    expect(tabs.map((t: Node) => t.attributes["role"])).toEqual(Array(9).fill("tab"));
    expect(tabs.map((t: Node) => t.attributes["aria-selected"])).toEqual(["true", ...Array(8).fill("false")]);
    expect(tabs.map((t: Node) => t.disabled)).toEqual(Array(9).fill(false));

    app.elements["settings-back"].dispatch("click");
    await settle();
    expect(app.nav.backs).toBe(1);
    expect(app.window.location.hash).toBe("");
    expect(app.elements["settings"].hidden).toBe(true);
    expect(app.elements["main"].attributes["data-view"]).toBe("chat");
    expect(app.elements["open-settings"].attributes["aria-current"]).toBeUndefined();
  });

  test("Direktaufruf und Neuladen: Adresse öffnet die Ansicht; Zurück entfernt den Hash ohne Verlaufsschritt", async () => {
    const app = setup({ hash: "#/einstellungen/agenten" });
    await settle();
    expect(app.elements["settings"].hidden).toBe(false);
    expect(app.elements["main"].attributes["data-view"]).toBe("settings");
    // Der Chat lädt trotzdem im Hintergrund
    expect(app.requests("GET", "/api/conversations").length).toBeGreaterThan(0);
    app.elements["settings-back"].dispatch("click");
    await settle();
    expect(app.nav.backs).toBe(0);
    expect(app.nav.replaced.at(-1)).toBe("/");
    expect(app.elements["settings"].hidden).toBe(true);
    expect(app.elements["main"].attributes["data-view"]).toBe("chat");
  });

  test("Zurück landet im Verlauf wieder auf den Einstellungen: Hash wird entfernt, Chat erscheint", async () => {
    const app = setup();
    await settle();
    app.elements["open-settings"].dispatch("click");
    await settle();
    // Der Eintrag davor ist ebenfalls eine Einstellungsadresse
    app.nav.entries[0] = "#/einstellungen/agenten";
    app.elements["settings-back"].dispatch("click");
    await settle();
    expect(app.nav.backs).toBe(1);
    expect(app.window.location.hash).toBe("");
    expect(app.elements["settings"].hidden).toBe(true);
    expect(app.elements["main"].attributes["data-view"]).toBe("chat");
  });

  test("#/einstellungen und unbekannte Reiter werden zu #/einstellungen/agenten, ohne neuen Verlaufseintrag", async () => {
    for (const hash of ["#/einstellungen", "#/einstellungen/quatsch"]) {
      const app = setup({ hash });
      await settle();
      expect(app.nav.replaced).toEqual(["/#/einstellungen/agenten"]);
      expect(app.nav.entries).toEqual(["#/einstellungen/agenten"]);
      expect(app.elements["settings"].hidden).toBe(false);
    }
  });

  test("#/einstellungen/modelle, /sprechen und /status öffnen ihren Reiter direkt (Issue #39, #248)", async () => {
    for (const tab of ["modelle", "sprechen", "status", "routinen", "erinnerungen", "geraet"]) {
      const app = setup({ hash: "#/einstellungen/" + tab });
      await settle();
      expect(app.nav.replaced).toEqual([]);
      expect(app.elements["settings"].hidden).toBe(false);
      const tabs = app.elements["settings-tabs"].children;
      expect(tabs.map((t: Node) => t.attributes["aria-selected"])).toEqual(["agenten", "modelle", "sprechen", "schluessel", "status", "routinen", "erinnerungen", "farben", "geraet"].map(id => String(id === tab)));
      expect(app.elements["settings-panel"].attributes["aria-labelledby"]).toBe("settings-tab-" + tab);
    }
  });

  test("Reiter anklicken ersetzt die Adresse ohne neuen Verlaufseintrag; Pfeiltasten wechseln reihum", async () => {
    const app = setup({ hash: "#/einstellungen/agenten" });
    await settle();
    const tab = (id: string) => app.elements["settings-tabs"].children.find((t: Node) => t.attributes["id"] === "settings-tab-" + id)!;
    tab("modelle").dispatch("click");
    await settle();
    expect(app.window.location.hash).toBe("#/einstellungen/modelle");
    expect(app.nav.entries).toHaveLength(1);
    expect(tab("modelle").attributes["aria-selected"]).toBe("true");
    tab("modelle").dispatch("keydown", { key: "ArrowRight", preventDefault() {} });
    await settle();
    expect(app.window.location.hash).toBe("#/einstellungen/sprechen");
    tab("sprechen").dispatch("keydown", { key: "ArrowRight", preventDefault() {} });
    await settle();
    expect(app.window.location.hash).toBe("#/einstellungen/schluessel");
    tab("schluessel").dispatch("keydown", { key: "ArrowRight", preventDefault() {} });
    await settle();
    expect(app.window.location.hash).toBe("#/einstellungen/status");
    tab("status").dispatch("keydown", { key: "ArrowRight", preventDefault() {} });
    await settle();
    expect(app.window.location.hash).toBe("#/einstellungen/routinen");
    tab("routinen").dispatch("keydown", { key: "ArrowRight", preventDefault() {} });
    await settle();
    expect(app.window.location.hash).toBe("#/einstellungen/erinnerungen");
    tab("erinnerungen").dispatch("keydown", { key: "ArrowRight", preventDefault() {} });
    await settle();
    expect(app.window.location.hash).toBe("#/einstellungen/farben");
    tab("farben").dispatch("keydown", { key: "ArrowRight", preventDefault() {} });
    await settle();
    expect(app.window.location.hash).toBe("#/einstellungen/geraet");
    tab("geraet").dispatch("keydown", { key: "ArrowRight", preventDefault() {} });
    await settle();
    expect(app.window.location.hash).toBe("#/einstellungen/agenten");
    expect(app.nav.entries).toHaveLength(1);
  });

  test("Browser-Zurück (hashchange) schließt die Ansicht, Vor öffnet sie wieder und lädt frisch", async () => {
    const app = setup();
    await settle();
    app.elements["open-settings"].dispatch("click");
    await settle();
    app.window.history.back();
    await settle();
    expect(app.elements["settings"].hidden).toBe(true);
    app.window.location.hash = "#/einstellungen/agenten";
    await settle();
    expect(app.elements["settings"].hidden).toBe(false);
    expect(app.requests("GET", "/api/settings")).toHaveLength(2);
  });

  test("Laden fehlgeschlagen: Meldung und „Erneut laden\"", async () => {
    const app = setup({ hash: "#/einstellungen/agenten", settingsGetFails: true });
    await settle();
    expect(app.texts("actions-error")).toEqual(["Einstellungen konnten nicht geladen werden."]);
    expect(app.byKey("agent:general")).toBeUndefined();
    app.server.settingsGetFails = false;
    app.click("settings-retry");
    await settle();
    expect(app.texts("actions-error")).toEqual([]);
    expect(app.byKey("agent:general")).toBeDefined();
  });
});

describe("Agenten-Reiter", () => {
  test("je Agent eine Zeile mit Farbpunkt, Name und wirksamem Modell/Effort", async () => {
    const app = setup({ hash: "#/einstellungen/agenten" });
    await settle();
    const heads = AGENT_NAMES.map(n => app.agentHead(n));
    expect(heads.map(h => h.children[0].attributes["data-agent"])).toEqual(AGENT_NAMES);
    expect(heads.map(h => h.children[0].children[0].className)).toEqual(["agent-dot", "agent-dot", "agent-dot"]);
    expect(heads.map(h => h.children[0].children[1].textContent)).toEqual(["General", "Research", "Critic"]);
    expect(heads.map(h => h.children[1].textContent)).toEqual([
      "claude-opus-5-5 · Effort high",
      "claude-sonnet-5 · Effort high",
      "claude-opus-5-5 · Effort xhigh",
    ]);
    expect(heads.map(h => h.attributes["aria-expanded"])).toEqual(["false", "false", "false"]);
  });

  test("Aufklappen: Modell mit Standard, Claude-Liste und Eigenem; Effort-Stufen; Anweisungen laden", async () => {
    const app = setup({ hash: "#/einstellungen/agenten" });
    await settle();
    await openAgent(app, "research");
    expect(app.agentHead("research").attributes["aria-expanded"]).toBe("true");
    const model = app.select("settings-model-research");
    expect(model.children.map((o: Node) => o.textContent)).toEqual([
      "Standard (claude-opus-5-5, Voreinstellung)",
      ...CLAUDE,
      "Eigenes Modell …",
    ]);
    expect(model.value).toBe("claude-sonnet-5");
    const effort = app.select("settings-effort-research");
    expect(effort.children.map((o: Node) => o.textContent)).toEqual(["Standard (high, Voreinstellung)", "low", "medium", "high", "xhigh"]);
    expect(effort.value).toBe(helpers.EFFORT_DEFAULT);
    expect(app.requests("GET", "/api/agents/research/instructions")).toHaveLength(1);
    expect(app.all().filter(n => n.tagName === "OL")[0].children.map((li: Node) => li.textContent)).toEqual(["Antworte kürzer."]);
    expect(app.texts("actions-hint")).toContain("Wirkt ab dem nächsten neuen Gespräch dieses Agenten. Sofort: in Telegram im betroffenen Topic /new senden.");
    // Ohne Änderung ist Speichern gesperrt
    expect(app.byKey("save:research")!.disabled).toBe(true);
  });

  test("Standardwert und Quelle bei bestehendem Override aus der allgemeinen Einstellung", async () => {
    const app = setup({ hash: "#/einstellungen/agenten", settings: { defaults: { model: "claude-haiku-5-5", effort: "medium" }, agents: { research: { model: "claude-sonnet-5", effort: "low" } } } });
    await settle();
    await openAgent(app, "research");
    expect(app.select("settings-model-research").children[0].textContent).toBe("Standard (claude-haiku-5-5, allgemeine Einstellung)");
    expect(app.select("settings-effort-research").children[0].textContent).toBe("Standard (medium, allgemeine Einstellung)");
    expect(app.select("settings-effort-research").value).toBe("low");
  });

  test("Modell „Standard\" sendet Entfernen (null), danach „Gespeichert.\" und neuer Stand", async () => {
    const app = setup({ hash: "#/einstellungen/agenten" });
    await settle();
    await openAgent(app, "research");
    app.choose("settings-model-research", helpers.MODEL_DEFAULT);
    expect(app.byKey("save:research")!.disabled).toBe(false);
    app.click("save:research");
    await settle();
    expect(app.requests("PATCH", "/api/settings")).toEqual([{ method: "PATCH", path: "/api/settings", body: { agents: { research: { model: null } } } }]);
    expect(app.server.settings.agents.research).toBeUndefined();
    expect(app.texts("settings-status", app.byClass("settings-agents")[0])).toEqual(["Gespeichert."]);
    expect(app.agentHead("research").children[1].textContent).toBe("claude-opus-5-5 · Effort high");
    expect(app.select("settings-model-research").value).toBe(helpers.MODEL_DEFAULT);
    expect(app.byKey("save:research")!.disabled).toBe(true);
    // Bestätigung verschwindet nach kurzer Zeit
    for (const fn of [...app.timers.values()]) fn();
    expect(app.texts("settings-status", app.byClass("settings-agents")[0])).toEqual([""]);
    // Kein Neustart-Hinweis ohne restartRequired
    expect(app.byKey("restart:research")).toBeUndefined();
  });

  test("erneutes Öffnen: unveränderte Felder übernehmen den neuen Serverstand, nur Effort wird gesendet", async () => {
    const app = setup({ hash: "#/einstellungen/agenten" });
    await settle();
    await openAgent(app, "research");
    expect(app.select("settings-model-research").value).toBe("claude-sonnet-5");
    // Unverändert verlassen, anderer Browser setzt Haiku
    await closeSettings(app);
    app.server.settings.agents.research.model = "claude-haiku-5-5";
    await reopenSettings(app);
    expect(app.select("settings-model-research").value).toBe("claude-haiku-5-5");
    expect(app.byKey("save:research")!.disabled).toBe(true);
    app.choose("settings-effort-research", "low");
    app.click("save:research");
    await settle();
    expect(app.requests("PATCH", "/api/settings").map(r => r.body)).toEqual([{ agents: { research: { effort: "low" } } }]);
    expect(app.server.settings.agents.research).toEqual({ model: "claude-haiku-5-5", effort: "low" });
  });

  test("erneutes Öffnen: echte lokale Änderung bleibt, das unveränderte Feld folgt dem Server", async () => {
    const app = setup({ hash: "#/einstellungen/agenten" });
    await settle();
    await openAgent(app, "research");
    app.choose("settings-model-research", "claude-opus-5-5");
    await closeSettings(app);
    app.server.settings.agents.research.effort = "medium";
    await reopenSettings(app);
    expect(app.select("settings-model-research").value).toBe("claude-opus-5-5");
    expect(app.select("settings-effort-research").value).toBe("medium");
    expect(app.byKey("save:research")!.disabled).toBe(false);
    app.click("save:research");
    await settle();
    expect(app.requests("PATCH", "/api/settings").map(r => r.body)).toEqual([{ agents: { research: { model: "claude-opus-5-5" } } }]);
    expect(app.server.settings.agents.research).toEqual({ model: "claude-opus-5-5", effort: "medium" });
  });

  test("Speichern eines Agenten: unveränderte Felder anderer Agenten übernehmen den neuen Serverstand", async () => {
    const app = setup({ hash: "#/einstellungen/agenten" });
    await settle();
    await openAgent(app, "research");
    await openAgent(app, "general");
    expect(app.select("settings-model-research").value).toBe("claude-sonnet-5");
    // Anderer Browser setzt Research auf Haiku, hier wird nur General gespeichert
    app.server.settings.agents.research.model = "claude-haiku-5-5";
    app.choose("settings-effort-general", "low");
    app.click("save:general");
    await settle();
    expect(app.select("settings-model-research").value).toBe("claude-haiku-5-5");
    expect(app.byKey("save:research")!.disabled).toBe(true);
    app.choose("settings-effort-research", "low");
    app.click("save:research");
    await settle();
    expect(app.requests("PATCH", "/api/settings").map(r => r.body)).toEqual([
      { agents: { general: { effort: "low" } } },
      { agents: { research: { effort: "low" } } },
    ]);
    expect(app.server.settings.agents.research).toEqual({ model: "claude-haiku-5-5", effort: "low" });
  });

  test("Speichern eines Agenten: echte lokale Änderung bei einem anderen Agenten bleibt stehen", async () => {
    const app = setup({ hash: "#/einstellungen/agenten" });
    await settle();
    await openAgent(app, "research");
    await openAgent(app, "general");
    app.choose("settings-model-research", "claude-opus-5-5");
    app.server.settings.agents.research.effort = "medium";
    app.choose("settings-effort-general", "low");
    app.click("save:general");
    await settle();
    expect(app.select("settings-model-research").value).toBe("claude-opus-5-5");
    expect(app.select("settings-effort-research").value).toBe("medium");
    app.click("save:research");
    await settle();
    expect(app.requests("PATCH", "/api/settings").map(r => r.body)[1]).toEqual({ agents: { research: { model: "claude-opus-5-5" } } });
    expect(app.server.settings.agents.research).toEqual({ model: "claude-opus-5-5", effort: "medium" });
  });

  test("erneutes Öffnen: Effort-Änderung bleibt, auch wenn das eigene Modell noch leer ist", async () => {
    const app = setup({ hash: "#/einstellungen/agenten" });
    await settle();
    await openAgent(app, "research");
    app.choose("settings-effort-research", "low");
    app.choose("settings-model-research", helpers.MODEL_CUSTOM);
    await closeSettings(app);
    await reopenSettings(app);
    expect(app.select("settings-effort-research").value).toBe("low");
    expect(app.select("settings-model-research").value).toBe(helpers.MODEL_CUSTOM);
    const custom = app.select("settings-custom-research");
    custom.value = "vendor/model";
    custom.dispatch("input");
    app.click("save:research");
    await settle();
    expect(app.requests("PATCH", "/api/settings").map(r => r.body)).toEqual([{ agents: { research: { model: "vendor/model", effort: "low" } } }]);
    expect(app.server.settings.agents.research).toEqual({ model: "vendor/model", effort: "low" });
  });

  test("Speichern eines Agenten: Effort-Änderung eines anderen bleibt, auch wenn dessen eigenes Modell leer ist", async () => {
    const app = setup({ hash: "#/einstellungen/agenten" });
    await settle();
    await openAgent(app, "research");
    await openAgent(app, "general");
    app.choose("settings-effort-research", "low");
    app.choose("settings-model-research", helpers.MODEL_CUSTOM);
    app.choose("settings-effort-general", "low");
    app.click("save:general");
    await settle();
    expect(app.select("settings-effort-research").value).toBe("low");
    expect(app.select("settings-model-research").value).toBe(helpers.MODEL_CUSTOM);
    const custom = app.select("settings-custom-research");
    custom.value = "vendor/model";
    custom.dispatch("input");
    app.click("save:research");
    await settle();
    expect(app.requests("PATCH", "/api/settings").map(r => r.body)).toEqual([
      { agents: { general: { effort: "low" } } },
      { agents: { research: { model: "vendor/model", effort: "low" } } },
    ]);
    expect(app.server.settings.agents.research).toEqual({ model: "vendor/model", effort: "low" });
  });

  test("Eigenes Modell sendet den Text; leer wird nicht gesendet", async () => {
    const app = setup({ hash: "#/einstellungen/agenten" });
    await settle();
    await openAgent(app, "general");
    app.choose("settings-model-general", helpers.MODEL_CUSTOM);
    const custom = app.select("settings-custom-general");
    expect(custom.attributes["type"]).toBe("text");
    app.click("save:general");
    await settle();
    expect(app.requests("PATCH")).toHaveLength(0);
    expect(app.texts("actions-error")).toContain("Bitte einen Modellnamen eingeben.");
    custom.value = "  vendor/modell-<b>x</b>  ";
    custom.dispatch("input");
    app.click("save:general");
    await settle();
    expect(app.requests("PATCH", "/api/settings")[0].body).toEqual({ agents: { general: { model: "vendor/modell-<b>x</b>" } } });
    // Nicht in der Liste: bleibt als eigenes Modell sichtbar
    expect(app.select("settings-model-general").value).toBe(helpers.MODEL_CUSTOM);
    expect(app.select("settings-custom-general").value).toBe("vendor/modell-<b>x</b>");
    expect(app.agentHead("general").children[1].textContent).toBe("vendor/modell-<b>x</b> · Effort high");
    expect(htmlWrites).toEqual([]);
  });

  test("Effort zurück auf Standard sendet null; Effort setzen sendet die Stufe", async () => {
    const app = setup({ hash: "#/einstellungen/agenten" });
    await settle();
    await openAgent(app, "critic");
    expect(app.select("settings-effort-critic").value).toBe("xhigh");
    app.choose("settings-effort-critic", helpers.EFFORT_DEFAULT);
    app.click("save:critic");
    await settle();
    expect(app.requests("PATCH", "/api/settings")[0].body).toEqual({ agents: { critic: { effort: null } } });
    app.choose("settings-effort-critic", "medium");
    app.click("save:critic");
    await settle();
    expect(app.requests("PATCH", "/api/settings")[1].body).toEqual({ agents: { critic: { effort: "medium" } } });
  });

  test("Speicherfehler (400, 500, offline): Meldung, Eingaben bleiben, erneut speichern möglich", async () => {
    const app = setup({ hash: "#/einstellungen/agenten" });
    await settle();
    await openAgent(app, "general");
    app.choose("settings-model-general", helpers.MODEL_CUSTOM);
    const custom = app.select("settings-custom-general");
    custom.value = "vendor/kaputt";
    custom.dispatch("input");
    app.choose("settings-effort-general", "low");
    for (const [failure, text] of [
      [{ status: 400, body: { error: "Ungültige Einstellungen: agents.general.model (ungültiger Wert)" } }, "Ungültige Einstellungen: agents.general.model (ungültiger Wert)"],
      [{ status: 500, body: { error: "Einstellungen konnten nicht gespeichert werden" } }, "Einstellungen konnten nicht gespeichert werden"],
      ["offline", "Server nicht erreichbar, nichts gespeichert."],
    ] as const) {
      app.server.settingsPatch = failure as any;
      app.click("save:general");
      await settle();
      expect(app.texts("actions-error")).toContain(text);
      expect(app.select("settings-model-general").value).toBe(helpers.MODEL_CUSTOM);
      expect(app.select("settings-custom-general").value).toBe("vendor/kaputt");
      expect(app.select("settings-effort-general").value).toBe("low");
      expect(app.byKey("save:general")!.disabled).toBe(false);
      expect(app.texts("settings-status", app.byClass("settings-agents")[0])).toEqual([""]);
    }
    app.server.settingsPatch = null;
    app.click("save:general");
    await settle();
    expect(app.texts("actions-error")).toEqual([]);
    expect(app.server.settings.agents.general).toEqual({ model: "vendor/kaputt", effort: "low" });
  });

  test("ungültige Datei: Hinweis oben, Speichern gesperrt; 409 beim Speichern zeigt den Hinweis", async () => {
    const app = setup({ hash: "#/einstellungen/agenten", fileInvalid: true });
    await settle();
    expect(app.elements["settings-notice"].hidden).toBe(false);
    expect(app.elements["settings-notice"].textContent).toContain("config/settings.json ist ungültig");
    await openAgent(app, "general");
    app.choose("settings-effort-general", "low");
    expect(app.byKey("save:general")!.disabled).toBe(true);

    const other = setup({ hash: "#/einstellungen/agenten" });
    await settle();
    expect(other.elements["settings-notice"].hidden).toBe(true);
    await openAgent(other, "general");
    other.choose("settings-effort-general", "low");
    other.server.settingsPatch = { status: 409, body: { error: "config/settings.json ist ungültig. Bitte die Datei reparieren oder löschen, dann erneut speichern." } };
    other.click("save:general");
    await settle();
    expect(other.texts("actions-error")[0]).toContain("reparieren oder löschen");
    expect(other.elements["settings-notice"].hidden).toBe(false);
    expect(other.select("settings-effort-general").value).toBe("low");
  });

  test("restartRequired: Hinweis mit „Jetzt neu starten\", Neustart nur nach Klick; 202 und 409 ohne Supervisor", async () => {
    const app = setup({ hash: "#/einstellungen/agenten" });
    await settle();
    app.server.restartRequired = true;
    await openAgent(app, "general");
    app.choose("settings-effort-general", "low");
    app.click("save:general");
    await settle();
    expect(app.texts("actions-hint")).toContain("Diese Änderung greift erst nach einem Neustart von tybo.");
    expect(app.byKey("restart:general")!.textContent).toBe("Jetzt neu starten");
    expect(app.requests("POST", "/api/restart")).toHaveLength(0);

    // Ohne Supervisor: 409 mit Erklärung, Knopf bleibt für einen neuen Versuch
    app.server.restart = { status: 409, body: { error: "tybo läuft nicht unter launchd oder PM2. Bitte tybo manuell neu starten.", supervisor: null } };
    app.click("restart:general");
    await settle();
    expect(app.requests("POST", "/api/restart")).toHaveLength(1);
    expect(app.texts("actions-error")).toContain("tybo läuft nicht unter launchd oder PM2. Bitte tybo manuell neu starten.");
    expect(app.byKey("restart:general")).toBeDefined();

    app.server.restart = { status: 202, body: { requested: true, supervisor: "launchd", message: "Neustart angefordert. tybo startet nach der laufenden Antwort neu." } };
    app.click("restart:general");
    await settle();
    expect(app.requests("POST", "/api/restart")).toHaveLength(2);
    expect(app.texts("actions-hint")).toContain("Neustart angefordert. tybo startet nach der laufenden Antwort neu.");
    expect(app.byKey("restart:general")).toBeUndefined();
  });
});

describe("Veraltete Gesamtstände (Codex-Befund Runde 5 zu PR #43)", () => {
  test("zurückgehaltenes GET nach Speichern setzt den bestätigten Stand nicht zurück", async () => {
    const app = setup({ hash: "#/einstellungen/agenten" });
    await settle();
    await openAgent(app, "research");
    expect(app.select("settings-model-research").value).toBe("claude-sonnet-5");
    // Einstellungen erneut öffnen, dessen GET hängt (liefert noch Sonnet)
    app.server.holdSettings = new Set(["GET"]);
    await closeSettings(app);
    await reopenSettings(app);
    app.server.holdSettings = new Set();
    // Research ist noch aufgeklappt; der alte Stand wird angezeigt, bis das GET kommt
    app.choose("settings-model-research", "claude-opus-5-5");
    app.click("save:research");
    await settle();
    expect(app.select("settings-model-research").value).toBe("claude-opus-5-5");
    // Jetzt kommt die alte GET-Antwort mit Sonnet
    for (const r of app.server.settingsReleases.splice(0)) r.release();
    await settle();
    expect(app.select("settings-model-research").value).toBe("claude-opus-5-5");
    expect(app.server.settings.agents.research.model).toBe("claude-opus-5-5");
  });

  test("verspätete PATCH-Antwort eines Agenten setzt den danach gespeicherten anderen Agenten nicht zurück", async () => {
    const app = setup({ hash: "#/einstellungen/agenten" });
    await settle();
    await openAgent(app, "research");
    await openAgent(app, "general");
    // Research wird serverseitig gespeichert, die Antwort hängt
    app.server.holdSettings = new Set(["PATCH"]);
    app.choose("settings-model-research", "claude-opus-5-5");
    app.click("save:research");
    await settle();
    app.server.holdSettings = new Set();
    // General danach speichern, Antwort kommt sofort (enthält beide Änderungen)
    app.choose("settings-effort-general", "low");
    app.click("save:general");
    await settle();
    expect(app.select("settings-effort-general").value).toBe("low");
    // Alte Research-Antwort (ohne General-low) trifft jetzt ein
    for (const r of app.server.settingsReleases.splice(0)) r.release();
    await settle();
    expect(app.select("settings-effort-general").value).toBe("low");
    expect(app.select("settings-model-research").value).toBe("claude-opus-5-5");
    expect(app.server.settings.agents.general).toEqual({ effort: "low" });
    // Beide Formulare gelten als gespeichert: nichts mehr zu senden
    expect(app.byKey("save:general")!.disabled).toBe(true);
    expect(app.byKey("save:research")!.disabled).toBe(true);
  });

  test("GET, das während des Speicherns startet und den alten Stand liest, setzt den bestätigten Wert nicht zurück (Runde 6)", async () => {
    const app = setup({ hash: "#/einstellungen/agenten" });
    await settle();
    await openAgent(app, "research");
    await openAgent(app, "general");
    app.choose("settings-effort-general", "high");
    expect(app.select("settings-model-research").value).toBe("claude-sonnet-5");
    // PATCH läuft, der Server hat noch nicht geschrieben
    app.server.holdPatchBeforeWrite = true;
    app.choose("settings-model-research", "claude-opus-5-5");
    app.click("save:research");
    await settle();
    // Während des Speicherns schließen und wieder öffnen: das GET liest noch Sonnet
    app.server.holdSettings = new Set(["GET"]);
    await closeSettings(app);
    await reopenSettings(app);
    app.server.holdSettings = new Set();
    app.server.holdPatchBeforeWrite = false;
    // Zuerst schließt das PATCH ab
    app.server.patchWriteRelease!();
    await settle();
    expect(app.select("settings-model-research").value).toBe("claude-opus-5-5");
    // Dann kommt das alte GET
    for (const r of app.server.settingsReleases.splice(0)) r.release();
    await settle();
    expect(app.select("settings-model-research").value).toBe("claude-opus-5-5");
    expect(app.byKey("save:research")!.disabled).toBe(true);
    expect(app.server.settings.agents.research.model).toBe("claude-opus-5-5");
    // Lokale Eingabe bei General bleibt
    expect(app.select("settings-effort-general").value).toBe("high");
  });

  test("neuer Prozessstart (anderer boot) wird übernommen, auch mit kleinerer Nummer", async () => {
    const app = setup({ hash: "#/einstellungen/agenten" });
    await settle();
    await openAgent(app, "research");
    app.choose("settings-model-research", "claude-opus-5-5");
    app.click("save:research");
    await settle();
    // Bot neu gestartet: Zähler beginnt neu, Datei hat inzwischen Haiku
    app.server.restartProcess();
    app.server.settings.agents.research.model = "claude-haiku-5-5";
    await closeSettings(app);
    await reopenSettings(app);
    expect(app.select("settings-model-research").value).toBe("claude-haiku-5-5");
  });

  test("lokale Eingabe bei einem dritten Agenten bleibt über alle Antworten hinweg stehen", async () => {
    const app = setup({ hash: "#/einstellungen/agenten" });
    await settle();
    await openAgent(app, "research");
    await openAgent(app, "general");
    app.choose("settings-effort-general", "high");
    app.server.holdSettings = new Set(["PATCH"]);
    app.choose("settings-model-research", "claude-opus-5-5");
    app.click("save:research");
    await settle();
    app.server.holdSettings = new Set();
    for (const r of app.server.settingsReleases.splice(0)) r.release();
    await settle();
    expect(app.select("settings-effort-general").value).toBe("high");
    expect(app.byKey("save:general")!.disabled).toBe(false);
  });
});

describe("Version gehört zum Inhalt, nicht zur Anfrage (Plan-Session 2 zu PR #43)", () => {
  test("verspätete Speicherantwort nach ungültig gewordener Datei: Hinweis bleibt, Speichern gesperrt", async () => {
    const app = setup({ hash: "#/einstellungen/agenten" });
    await settle();
    await openAgent(app, "research");
    // Research speichern: der Server schreibt, die Antwort hängt
    app.server.holdSettings = new Set(["PATCH"]);
    app.choose("settings-model-research", "claude-opus-5-5");
    app.click("save:research");
    await settle();
    app.server.holdSettings = new Set();
    expect(app.server.settings.agents.research.model).toBe("claude-opus-5-5");
    // Danach wird die Datei von Hand kaputt gemacht; erneutes Öffnen zeigt den Hinweis
    app.server.fileInvalid = true;
    await closeSettings(app);
    await reopenSettings(app);
    expect(app.elements["settings-notice"].hidden).toBe(false);
    // Jetzt trifft die ältere Speicherantwort ein (damals war die Datei gültig)
    for (const r of app.server.settingsReleases.splice(0)) r.release();
    await settle();
    expect(app.elements["settings-notice"].hidden).toBe(false);
    expect(app.elements["settings-notice"].textContent).toContain("config/settings.json ist ungültig");
    app.choose("settings-effort-research", "low");
    expect(app.byKey("save:research")!.disabled).toBe(true);
  });

  test("von Hand geänderte Datei: ein älteres GET mit gleichem Schreibzähler setzt den neueren Stand nicht zurück", async () => {
    const app = setup({ hash: "#/einstellungen/agenten" });
    await settle();
    await openAgent(app, "research");
    // Erstes erneutes Öffnen: GET liest Sonnet, die Antwort hängt
    app.server.holdSettings = new Set(["GET"]);
    await closeSettings(app);
    await reopenSettings(app);
    app.server.holdSettings = new Set();
    // Datei von Hand auf Haiku, noch einmal öffnen: dieses GET kommt sofort
    app.server.settings.agents.research.model = "claude-haiku-5-5";
    await closeSettings(app);
    await reopenSettings(app);
    expect(app.select("settings-model-research").value).toBe("claude-haiku-5-5");
    // Das ältere GET mit Sonnet trifft zuletzt ein
    for (const r of app.server.settingsReleases.splice(0)) r.release();
    await settle();
    expect(app.select("settings-model-research").value).toBe("claude-haiku-5-5");
    expect(app.byKey("save:research")!.disabled).toBe(true);
  });

  test("Antwort aus dem Prozess vor einem Neustart ist älter als eine aus dem neuen Prozess", async () => {
    const app = setup({ hash: "#/einstellungen/agenten" });
    await settle();
    await openAgent(app, "research");
    app.server.holdSettings = new Set(["GET"]);
    await closeSettings(app);
    await reopenSettings(app);
    app.server.holdSettings = new Set();
    // Bot neu gestartet, Datei inzwischen Haiku; der neue Prozess antwortet zuerst
    app.server.restartProcess();
    app.server.settings.agents.research.model = "claude-haiku-5-5";
    await closeSettings(app);
    await reopenSettings(app);
    expect(app.select("settings-model-research").value).toBe("claude-haiku-5-5");
    for (const r of app.server.settingsReleases.splice(0)) r.release();
    await settle();
    expect(app.select("settings-model-research").value).toBe("claude-haiku-5-5");
  });

  test("Helfer isNotOlder: späterer Prozess neuer, früherer älter, im Prozess nach seq, ohne Nummer übernehmen", () => {
    const { isNotOlder } = helpers;
    expect(isNotOlder({ boot: 1, seq: 5 }, { boot: 1, seq: 5 })).toBe(true);
    expect(isNotOlder({ boot: 1, seq: 5 }, { boot: 1, seq: 6 })).toBe(true);
    expect(isNotOlder({ boot: 1, seq: 5 }, { boot: 1, seq: 4 })).toBe(false);
    expect(isNotOlder({ boot: 1, seq: 5 }, { boot: 2, seq: 1 })).toBe(true);
    expect(isNotOlder({ boot: 2, seq: 1 }, { boot: 1, seq: 9 })).toBe(false);
    expect(isNotOlder(null, { boot: 1, seq: 1 })).toBe(true);
    expect(isNotOlder({ boot: 1, seq: 1 }, undefined)).toBe(true);
  });
});

describe("Abgleich mit dem Server sichtbar (Codex-Befund Runde 7 zu PR #43)", () => {
  const alerts = (app: ReturnType<typeof setup>) => app.all().filter(n => n.attributes["role"] === "alert").map(n => n.textContent);
  const STALE = "Einstellungen konnten nicht geladen werden. Angezeigt ist der zuletzt geladene Stand, er kann veraltet sein.";

  for (const [kind, fail] of [
    ["HTTP-Fehler", (app: ReturnType<typeof setup>, on: boolean) => { app.server.settingsGetFails = on; }],
    ["Netzwerkfehler", (app: ReturnType<typeof setup>, on: boolean) => { app.server.settingsGetOffline = on; }],
  ] as const) {
    test(`${kind} beim Wiederöffnen: Meldung und „Erneut laden", Formulare und lokale Eingaben bleiben`, async () => {
      const app = setup({ hash: "#/einstellungen/agenten" });
      await settle();
      await openAgent(app, "research");
      app.choose("settings-effort-research", "low");
      await closeSettings(app);
      fail(app, true);
      await reopenSettings(app);
      expect(alerts(app)).toEqual([STALE]);
      expect(app.byKey("settings-retry")!.disabled).toBe(false);
      // Vorhandener Stand und Eingabe bleiben, Speichern bleibt möglich
      expect(app.agentHead("research").children[1].textContent).toBe("claude-sonnet-5 · Effort high");
      expect(app.select("settings-effort-research").value).toBe("low");
      expect(app.byKey("save:research")!.disabled).toBe(false);
      // Erneut laden: Meldung weg, Eingabe bleibt, neuer Serverstand kommt an
      fail(app, false);
      app.server.settings.agents.research.model = "claude-haiku-5-5";
      app.click("settings-retry");
      await settle();
      expect(alerts(app)).toEqual([]);
      expect(app.select("settings-effort-research").value).toBe("low");
      expect(app.select("settings-model-research").value).toBe("claude-haiku-5-5");
    });
  }

  test("während „Erneut laden\" läuft, ist der Knopf gesperrt; scheitert es wieder, bleibt die Meldung", async () => {
    const app = setup({ hash: "#/einstellungen/agenten" });
    await settle();
    await closeSettings(app);
    app.server.settingsGetFails = true;
    await reopenSettings(app);
    app.server.holdSettings = new Set(["GET"]);
    app.click("settings-retry");
    await settle();
    expect(app.byKey("settings-retry")!.disabled).toBe(true);
    expect(alerts(app)).toEqual([STALE]);
    for (const r of app.server.settingsReleases.splice(0)) r.release();
    await settle();
    expect(app.byKey("settings-retry")!.disabled).toBe(false);
    expect(alerts(app)).toEqual([STALE]);
  });

  test("erfolgreiches Speichern liefert den ganzen Stand und hebt die Kennzeichnung auf", async () => {
    const app = setup({ hash: "#/einstellungen/agenten" });
    await settle();
    await openAgent(app, "research");
    await closeSettings(app);
    app.server.settingsGetFails = true;
    await reopenSettings(app);
    expect(alerts(app)).toEqual([STALE]);
    app.choose("settings-effort-research", "low");
    app.click("save:research");
    await settle();
    expect(alerts(app)).toEqual([]);
    expect(app.texts("settings-status", app.byClass("settings-agents")[0])).toEqual(["Gespeichert."]);
  });

  test("ein älteres Laden, das erst nach dem Speichern scheitert, kennzeichnet den bestätigten Stand nicht", async () => {
    const app = setup({ hash: "#/einstellungen/agenten" });
    await settle();
    await openAgent(app, "research");
    // Wiederöffnen startet ein GET, das später scheitert
    await closeSettings(app);
    app.server.settingsGetFails = true;
    app.server.holdSettings = new Set(["GET"]);
    await reopenSettings(app);
    app.server.holdSettings = new Set();
    app.server.settingsGetFails = false;
    // Danach speichern: die Antwort ist ein vollständiger, neuerer Stand
    app.choose("settings-model-research", "claude-opus-5-5");
    app.click("save:research");
    await settle();
    for (const r of app.server.settingsReleases.splice(0)) r.release();
    await settle();
    expect(alerts(app)).toEqual([]);
    expect(app.select("settings-model-research").value).toBe("claude-opus-5-5");
  });
});

describe("„Standard (…)\" beim Effort hängt vom Modell ab (Codex-Befund Runde 7 zu PR #43)", () => {
  /** Wie defaultEffort ohne CLAUDE_EFFORT: Opus und Fable xhigh, sonst entscheidet Claude */
  const byModel = (model: string) => (model.includes("opus") || model.includes("fable") ? "xhigh" : null);
  const settings = { agents: { research: { model: "claude-sonnet-5", effort: "low" }, critic: { effort: "medium" } } };
  const effortDefault = (app: ReturnType<typeof setup>, name: string) => app.select(`settings-effort-${name}`).children[0].textContent;

  test("eigenes Modell Sonnet: Standard-Effort nennt, was nach dem Zurücksetzen gilt", async () => {
    const app = setup({ hash: "#/einstellungen/agenten", settings, codeEffort: byModel });
    await settle();
    await openAgent(app, "research");
    expect(effortDefault(app, "research")).toBe("Standard (Claude entscheidet)");
    app.choose("settings-effort-research", helpers.EFFORT_DEFAULT);
    app.click("save:research");
    await settle();
    expect(app.requests("PATCH", "/api/settings").map(r => r.body)).toEqual([{ agents: { research: { effort: null } } }]);
    expect(app.agentHead("research").children[1].textContent).toBe("claude-sonnet-5 · Effort automatisch");
    expect(effortDefault(app, "research")).toBe("Standard (Claude entscheidet)");
  });

  test("Modell im Formular geändert: kein Wert statt eines falschen; nach dem Speichern der richtige", async () => {
    const app = setup({ hash: "#/einstellungen/agenten", settings, codeEffort: byModel });
    await settle();
    await openAgent(app, "research");
    app.choose("settings-model-research", "claude-opus-5-5");
    expect(effortDefault(app, "research")).toBe("Standard (richtet sich nach dem Modell)");
    app.choose("settings-effort-research", helpers.EFFORT_DEFAULT);
    app.click("save:research");
    await settle();
    expect(app.requests("PATCH", "/api/settings").map(r => r.body)).toEqual([{ agents: { research: { model: "claude-opus-5-5", effort: null } } }]);
    expect(app.agentHead("research").children[1].textContent).toBe("claude-opus-5-5 · Effort xhigh");
    expect(effortDefault(app, "research")).toBe("Standard (xhigh, Voreinstellung)");
    // Modell zurück auf Standard im Formular: wieder kein Wert, bis gespeichert ist
    app.choose("settings-model-research", helpers.MODEL_DEFAULT);
    expect(effortDefault(app, "research")).toBe("Standard (richtet sich nach dem Modell)");
    app.choose("settings-model-research", "claude-opus-5-5");
    expect(effortDefault(app, "research")).toBe("Standard (xhigh, Voreinstellung)");
  });

  test("für jeden Agenten und jedes Feld: der Wert hinter „Standard\" ist der nach dem Speichern wirksame", async () => {
    const start = { agents: { research: { model: "claude-sonnet-5", effort: "low" }, critic: { model: "claude-haiku-5-5", effort: "medium" }, general: { model: "claude-opus-5-5", effort: "low" } } };
    for (const name of AGENT_NAMES) {
      for (const field of ["model", "effort"] as const) {
        const app = setup({ hash: "#/einstellungen/agenten", settings: start, codeEffort: byModel });
        await settle();
        await openAgent(app, name);
        const promised = app.select(`settings-${field}-${name}`).children[0].textContent;
        app.choose(`settings-${field}-${name}`, field === "model" ? helpers.MODEL_DEFAULT : helpers.EFFORT_DEFAULT);
        app.click(`save:${name}`);
        await settle();
        const eff = view(app.server.settings, {}, byModel).effective.agents[name][field];
        expect({ name, field, promised }).toEqual({ name, field, promised: helpers.inheritedLabel(eff) });
      }
    }
  });
});

describe("Anweisungen", () => {
  const textarea = (app: ReturnType<typeof setup>, name: string) => app.byKey(`inst-text:${name}`)!;
  const lines = (app: ReturnType<typeof setup>) => app.all().filter(n => n.tagName === "OL").flatMap((ol: Node) => ol.children.map((li: Node) => li.textContent));

  test("Hinzufügen sendet POST { text } und zeigt die neue Liste; Text nur als textContent", async () => {
    const app = setup({ hash: "#/einstellungen/agenten" });
    await settle();
    await openAgent(app, "research");
    const text = "  Nenne Quellen <img src=x onerror=alert(1)>  ";
    textarea(app, "research").value = text;
    textarea(app, "research").dispatch("input");
    app.click("inst-add:research");
    await settle();
    expect(app.requests("POST", "/api/agents/research/instructions")).toEqual([
      { method: "POST", path: "/api/agents/research/instructions", body: { text: "Nenne Quellen <img src=x onerror=alert(1)>" } },
    ]);
    expect(lines(app)).toEqual(["Antworte kürzer.", "Nenne Quellen <img src=x onerror=alert(1)>"]);
    expect(textarea(app, "research").value).toBe("");
    expect(htmlWrites).toEqual([]);
  });

  test("leer oder zu lang: nichts senden, Meldung; Serverfehler: Text bleibt im Feld", async () => {
    const app = setup({ hash: "#/einstellungen/agenten" });
    await settle();
    await openAgent(app, "research");
    for (const value of ["   ", "x".repeat(1001)]) {
      textarea(app, "research").value = value;
      textarea(app, "research").dispatch("input");
      app.click("inst-add:research");
      await settle();
    }
    expect(app.requests("POST")).toHaveLength(0);
    expect(app.texts("actions-error")).toContain("Eine Anweisung muss 1 bis 1000 Zeichen lang sein, ohne Steuerzeichen.");
    app.server.instructionsWrite = { status: 500, body: { error: "Anweisungen konnten nicht gespeichert werden" } };
    textarea(app, "research").value = "Bleib da";
    textarea(app, "research").dispatch("input");
    app.click("inst-add:research");
    await settle();
    expect(app.texts("actions-error")).toContain("Anweisungen konnten nicht gespeichert werden");
    expect(textarea(app, "research").value).toBe("Bleib da");
    expect(lines(app)).toEqual(["Antworte kürzer."]);
  });

  test("„Letzte entfernen\" ruft DELETE .../last; ohne Anweisungen gesperrt", async () => {
    const app = setup({ hash: "#/einstellungen/agenten", instructions: { research: ["Eins", "Zwei"] } });
    await settle();
    await openAgent(app, "research");
    app.click("inst-last:research");
    await settle();
    expect(app.requests("DELETE")).toEqual([{ method: "DELETE", path: "/api/agents/research/instructions/last", body: { expected: instructionsDigest(["Eins", "Zwei"]) } }]);
    expect(lines(app)).toEqual(["Eins"]);
    await openAgent(app, "critic");
    expect(app.byKey("inst-last:critic")!.disabled).toBe(true);
    expect(app.byKey("inst-clear:critic")!.disabled).toBe(true);
  });

  test("„Alle entfernen\" erst nach Rückfrage: Abbrechen sendet nichts, Bestätigen ruft DELETE", async () => {
    const app = setup({ hash: "#/einstellungen/agenten", instructions: { research: ["Eins", "Zwei"] } });
    await settle();
    await openAgent(app, "research");
    app.click("inst-clear:research");
    expect(app.texts("actions-question")).toEqual(["Alle 2 Anweisungen für Research entfernen?"]);
    app.click("inst-clear-no:research");
    expect(app.requests("DELETE")).toHaveLength(0);
    expect(app.texts("actions-question")).toEqual([]);
    app.click("inst-clear:research");
    app.click("inst-clear-yes:research");
    await settle();
    expect(app.requests("DELETE")).toEqual([{ method: "DELETE", path: "/api/agents/research/instructions", body: { expected: instructionsDigest(["Eins", "Zwei"]) } }]);
    expect(lines(app)).toEqual([]);
    expect(app.texts("settings-empty")).toContain("Keine zusätzlichen Anweisungen.");
  });

  test("erneutes Öffnen lädt die Liste neu, ungesendeter Text bleibt; Löschen trifft die angezeigte letzte", async () => {
    const app = setup({ hash: "#/einstellungen/agenten", instructions: { research: ["Eins"] } });
    await settle();
    await openAgent(app, "research");
    textarea(app, "research").value = "Noch nicht gesendet";
    textarea(app, "research").dispatch("input");
    await closeSettings(app);
    // Zwischenzeitlich per Telegram ergänzt
    app.server.instructions.research.push("Zwei");
    await reopenSettings(app);
    expect(app.requests("GET", "/api/agents/research/instructions")).toHaveLength(2);
    expect(lines(app)).toEqual(["Eins", "Zwei"]);
    expect(textarea(app, "research").value).toBe("Noch nicht gesendet");
    app.click("inst-clear:research");
    expect(app.texts("actions-question")).toEqual(["Alle 2 Anweisungen für Research entfernen?"]);
    app.click("inst-clear-no:research");
    app.click("inst-last:research");
    await settle();
    expect(app.requests("DELETE")).toEqual([{ method: "DELETE", path: "/api/agents/research/instructions/last", body: { expected: instructionsDigest(["Eins", "Zwei"]) } }]);
    expect(app.server.instructions.research).toEqual(["Eins"]);
    expect(lines(app)).toEqual(["Eins"]);
    expect(textarea(app, "research").value).toBe("Noch nicht gesendet");
  });

  test("verspätete Ladeantwort nach bestätigtem Hinzufügen wird verworfen; Löschen trifft die angezeigte letzte", async () => {
    const app = setup({ hash: "#/einstellungen/agenten", instructions: { research: ["Eins"] } });
    await settle();
    await openAgent(app, "research");
    app.server.holdInstructions = new Set(["POST", "GET"]);
    textarea(app, "research").value = "Zwei";
    textarea(app, "research").dispatch("input");
    app.click("inst-add:research");
    await settle();
    // Während der POST läuft: schließen und wieder öffnen, der neue GET liest noch ["Eins"]
    await closeSettings(app);
    await reopenSettings(app);
    expect(app.server.instructionReleases.map(r => r.method)).toEqual(["POST", "GET"]);
    app.server.holdInstructions = new Set();
    const [post, get] = app.server.instructionReleases;
    post.release();
    await settle();
    expect(lines(app)).toEqual(["Eins", "Zwei"]);
    get.release();
    await settle();
    expect(lines(app)).toEqual(["Eins", "Zwei"]);
    expect(textarea(app, "research").value).toBe("");
    app.click("inst-last:research");
    await settle();
    expect(app.requests("DELETE")).toEqual([{ method: "DELETE", path: "/api/agents/research/instructions/last", body: { expected: instructionsDigest(["Eins", "Zwei"]) } }]);
    expect(app.server.instructions.research).toEqual(["Eins"]);
    expect(lines(app)).toEqual(["Eins"]);
  });

  test("erneutes Öffnen: zugeklappter Agent lädt seine Anweisungen beim nächsten Aufklappen neu", async () => {
    const app = setup({ hash: "#/einstellungen/agenten", instructions: { research: ["Eins"] } });
    await settle();
    await openAgent(app, "research");
    await openAgent(app, "research");
    await closeSettings(app);
    app.server.instructions.research.push("Zwei");
    await reopenSettings(app);
    expect(app.requests("GET", "/api/agents/research/instructions")).toHaveLength(1);
    await openAgent(app, "research");
    expect(app.requests("GET", "/api/agents/research/instructions")).toHaveLength(2);
    expect(lines(app)).toEqual(["Eins", "Zwei"]);
  });
});

describe("Anweisungen: Version vom Server und Löschen nur der angezeigten Liste (Plan-Session 2 zu PR #43)", () => {
  const textarea = (app: ReturnType<typeof setup>, name: string) => app.byKey(`inst-text:${name}`)!;
  const lines = (app: ReturnType<typeof setup>) => app.all().filter(n => n.tagName === "OL").flatMap((ol: Node) => ol.children.map((li: Node) => li.textContent));
  const alerts = (app: ReturnType<typeof setup>) => app.all().filter(n => n.attributes["role"] === "alert").map(n => n.textContent);
  const CHANGED = "Die Anweisungen wurden inzwischen geändert, zum Beispiel per /agent in Telegram. Nichts entfernt, bitte die Liste prüfen.";

  test("verspätete Antwort auf Hinzufügen ersetzt keine neuere Liste mit einer Änderung aus Telegram", async () => {
    const app = setup({ hash: "#/einstellungen/agenten", instructions: { research: ["Eins"] } });
    await settle();
    await openAgent(app, "research");
    // POST wird ausgeführt, seine Antwort hängt
    app.server.holdInstructionReplies = new Set(["POST"]);
    textarea(app, "research").value = "Zwei";
    textarea(app, "research").dispatch("input");
    app.click("inst-add:research");
    await settle();
    app.server.holdInstructionReplies = new Set();
    // Danach per /agent in Telegram ergänzt; erneutes Öffnen lädt die neue Liste
    app.server.instructions.research.push("Drei");
    await closeSettings(app);
    await reopenSettings(app);
    expect(lines(app)).toEqual(["Eins", "Zwei", "Drei"]);
    // Die ältere POST-Antwort ([Eins, Zwei]) trifft zuletzt ein
    for (const r of app.server.instructionReleases.splice(0)) r.release();
    await settle();
    expect(lines(app)).toEqual(["Eins", "Zwei", "Drei"]);
    // „Letzte entfernen" trifft die angezeigte letzte
    app.click("inst-last:research");
    await settle();
    expect(app.server.instructions.research).toEqual(["Eins", "Zwei"]);
    expect(lines(app)).toEqual(["Eins", "Zwei"]);
  });

  test("„Letzte entfernen\" nach Änderung in Telegram: nichts entfernt, aktuelle Liste und Hinweis", async () => {
    const app = setup({ hash: "#/einstellungen/agenten", instructions: { research: ["Eins", "Zwei"] } });
    await settle();
    await openAgent(app, "research");
    expect(lines(app)).toEqual(["Eins", "Zwei"]);
    // Während die Liste angezeigt wird, kommt per /agent eine dazu
    app.server.instructions.research.push("Drei");
    app.click("inst-last:research");
    await settle();
    expect(app.requests("DELETE")).toEqual([{ method: "DELETE", path: "/api/agents/research/instructions/last", body: { expected: instructionsDigest(["Eins", "Zwei"]) } }]);
    expect(app.server.instructions.research).toEqual(["Eins", "Zwei", "Drei"]);
    expect(lines(app)).toEqual(["Eins", "Zwei", "Drei"]);
    expect(alerts(app)).toContain(CHANGED);
    // Erneut geklickt: jetzt ist die angezeigte die gespeicherte, „Drei" geht
    app.click("inst-last:research");
    await settle();
    expect(app.server.instructions.research).toEqual(["Eins", "Zwei"]);
    expect(lines(app)).toEqual(["Eins", "Zwei"]);
    expect(alerts(app)).not.toContain(CHANGED);
  });

  test("„Alle entfernen\" nach Änderung in Telegram: nichts entfernt, Rückfrage mit veralteter Anzahl schließt", async () => {
    const app = setup({ hash: "#/einstellungen/agenten", instructions: { research: ["Eins", "Zwei"] } });
    await settle();
    await openAgent(app, "research");
    app.click("inst-clear:research");
    expect(app.texts("actions-question")).toEqual(["Alle 2 Anweisungen für Research entfernen?"]);
    app.server.instructions.research.push("Drei");
    app.click("inst-clear-yes:research");
    await settle();
    expect(app.requests("DELETE")).toEqual([{ method: "DELETE", path: "/api/agents/research/instructions", body: { expected: instructionsDigest(["Eins", "Zwei"]) } }]);
    expect(app.server.instructions.research).toEqual(["Eins", "Zwei", "Drei"]);
    expect(lines(app)).toEqual(["Eins", "Zwei", "Drei"]);
    expect(app.texts("actions-question")).toEqual([]);
    expect(alerts(app)).toContain(CHANGED);
    // Neue Rückfrage nennt die aktuelle Anzahl
    app.click("inst-clear:research");
    expect(app.texts("actions-question")).toEqual(["Alle 3 Anweisungen für Research entfernen?"]);
  });
});

describe("„Agent ändern …\" im Topic-Menü", () => {
  const DM = { id: "dm", title: "Direktchat", agent: "general", lastActivity: recently(1) };
  const TOPICS = () => ({
    dm: DM,
    topics: [
      { id: "topic-443", title: "Recherche", agent: "research", lastActivity: recently(5) },
      { id: "topic-12", title: "Zahlen", agent: "critic", lastActivity: recently(30) },
      { id: "topic-1", title: "General", agent: "general", lastActivity: recently(10) },
    ],
  });
  const HISTORY = {
    "topic-443": [
      { id: "m1", role: "user", text: "Frage", createdAt: "2026-09-24T08:00:00.000Z" },
      { id: "m2", role: "assistant", html: "<p>Antwort</p>", text: "Antwort", createdAt: "2026-09-24T08:00:05.000Z" },
    ],
  };
  const sidebarMeta = (app: ReturnType<typeof setup>, id: string) => {
    const li = app.elements["topic-list"].children.find((l: Node) => l.children[0].attributes["data-id"] === id);
    return li.children[0].children[1];
  };
  const speakers = (app: ReturnType<typeof setup>) =>
    app.elements["messages"].children.filter((m: Node) => m.className === "msg msg-assistant").map((m: Node) => m.children[1].attributes["data-agent"]);

  test("Kopfzeilen-Menü: Liste der Agenten, aktueller markiert; Wahl sendet PATCH { agent } und aktualisiert Kopfzeile und Seitenleiste", async () => {
    const app = setup({ telegram: TOPICS(), stored: "topic-443", history: HISTORY });
    await settle();
    expect(speakers(app)).toEqual(["research"]);
    app.elements["conversation-menu"].dispatch("click");
    await settle();
    const change = app.panelButtons(app.headerPanel()).find((b: Node) => b.textContent === "Agent ändern …")!;
    change.dispatch("click");
    const panel = app.headerPanel();
    const choices = panel.children.filter((c: Node) => c.attributes["data-agent-choice"]);
    expect(choices.map((c: Node) => c.children[0].children[1].textContent)).toEqual(["General", "Research (aktuell)", "Critic"]);
    expect(choices.map((c: Node) => c.attributes["aria-current"])).toEqual([undefined, "true", undefined]);
    expect(choices.map((c: Node) => c.children[0].attributes["data-agent"])).toEqual(["general", "research", "critic"]);
    choices[2].dispatch("click");
    await settle();
    expect(app.requests("PATCH")).toEqual([{ method: "PATCH", path: "/api/conversations/topic-443", body: { agent: "critic" } }]);
    expect(app.elements["agent-name"].textContent).toBe("Critic");
    expect(app.elements["agent-name"].attributes["data-agent"]).toBe("critic");
    expect(sidebarMeta(app, "topic-443").attributes["data-agent"]).toBe("critic");
    expect(sidebarMeta(app, "topic-443").children[1].textContent).toBe("Critic");
    expect(app.elements["conversation-actions"].hidden).toBe(true);
    expect(app.elements["connection"].textContent).toBe("Gilt ab der nächsten Nachricht in diesem Topic.");
    // Ältere Antwort behält ihren Sprecher
    expect(speakers(app)).toEqual(["research"]);
  });

  for (const stage of [
    { engine: "codex", label: "Codex", model: "gpt-6-astra", role: "backup" },
    { engine: null, label: null, role: "none" },
  ]) test(`Agentenwechsel behält ${stage.role} bis zur neuen Vorschau für das Agentenmodell`, async () => {
    const telegram = TOPICS();
    const reason = { label: "Claude Code", kind: "threshold", resetKnown: true };
    telegram.topics[0] = { ...telegram.topics[0], engineStage: { ...stage, reason } } as any;
    const app = setup({ telegram, stored: "topic-443" });
    await settle();
    const pill = app.elements["engine-name"];
    const text = stage.role === "backup" ? "Codex · springt ein" : "Kein Motor frei";
    const title = "Claude Code ist gesperrt. " + (stage.role === "backup"
      ? "Codex springt ein."
      : "Kein Motor ist frei. Es antworten Ersatzmodelle mit eingeschränktem Werkzeugumfang.");
    expect(pill.textContent).toBe(text);
    // Das neue Agentenmodell kommt erst mit der Liste; die PATCH-Antwort trägt keine Vorschau.
    app.server.telegram.topics[0].engineStage = {
      engine: "claude", label: "Claude Code (claude-opus-5-5)", model: "claude-opus-5-5", role: "backup", reason,
    };
    app.server.holdConversations = true;
    const before = app.requests("GET", "/api/conversations").length;
    app.elements["conversation-menu"].dispatch("click");
    await settle();
    app.panelButtons(app.headerPanel()).find((b: Node) => b.textContent === "Agent ändern …")!.dispatch("click");
    app.headerPanel().children.find((c: Node) => c.attributes["data-agent-choice"] === "critic")!.dispatch("click");
    await settle();
    expect(app.elements["agent-name"].textContent).toBe("Critic");
    expect(pill.textContent).toBe(text);
    expect(pill.attributes["data-engine"]).toBe(stage.engine ?? "");
    expect(pill.attributes.title).toBe(title);
    expect(app.elements["engine-status"].textContent).toBe(title);
    expect(app.requests("GET", "/api/conversations")).toHaveLength(before + 1);
    expect(app.server.conversationReleases).toHaveLength(1);
    app.server.holdConversations = false;
    for (const release of app.server.conversationReleases.splice(0)) release();
    await settle();
    expect(pill.attributes["data-engine"]).toBe("claude");
    expect(pill.attributes.title).toBe("Claude Code ist gesperrt. Claude Code (claude-opus-5-5) springt ein.");
    expect(app.elements["engine-status"].textContent).toBe(pill.attributes.title);
    expect(pill.children.find((c: Node) => c.className === "engine-pill-full")!.textContent).toBe("Claude Code (claude-opus-5-5) · springt ein");
  });

  test("aktuellen Agenten wählen schließt nur das Menü; auch ohne Löschrecht verfügbar", async () => {
    const app = setup({ telegram: TOPICS(), stored: "topic-443", rights: { group: true, manageTopics: true, deleteMessages: false } });
    await settle();
    app.elements["conversation-menu"].dispatch("click");
    await settle();
    const change = app.panelButtons(app.headerPanel()).find((b: Node) => b.textContent === "Agent ändern …")!;
    expect(change.disabled).toBe(false);
    change.dispatch("click");
    app.headerPanel().children.find((c: Node) => c.attributes["data-agent-choice"] === "research").dispatch("click");
    await settle();
    expect(app.requests("PATCH")).toHaveLength(0);
    expect(app.elements["conversation-actions"].hidden).toBe(true);
  });

  test("Eintrag in der Seitenleiste: nicht offenes Topic ändern, offene Kopfzeile bleibt", async () => {
    const app = setup({ telegram: TOPICS(), stored: "topic-443" });
    await settle();
    const row = () => app.elements["topic-list"].children.find((l: Node) => l.children[0].attributes["data-id"] === "topic-12");
    row().children[1].dispatch("click");
    await settle();
    app.panelButtons(row().children[2]).find((b: Node) => b.textContent === "Agent ändern …")!.dispatch("click");
    row().children[2].children.find((c: Node) => c.attributes["data-agent-choice"] === "general").dispatch("click");
    await settle();
    expect(app.requests("PATCH")).toEqual([{ method: "PATCH", path: "/api/conversations/topic-12", body: { agent: "general" } }]);
    expect(sidebarMeta(app, "topic-12").attributes["data-agent"]).toBe("general");
    expect(app.elements["agent-name"].textContent).toBe("Research");
  });

  test("Fehler: Meldung im Menü, Auswahl bleibt offen, nichts geändert", async () => {
    const app = setup({ telegram: TOPICS(), stored: "topic-443" });
    await settle();
    app.server.agentPatch = { status: 500, body: { error: "Agent-Zuordnung nicht gespeichert" } };
    app.elements["conversation-menu"].dispatch("click");
    await settle();
    app.panelButtons(app.headerPanel()).find((b: Node) => b.textContent === "Agent ändern …")!.dispatch("click");
    app.headerPanel().children.find((c: Node) => c.attributes["data-agent-choice"] === "critic").dispatch("click");
    await settle();
    const panel = app.headerPanel();
    expect(panel.children.filter((c: Node) => c.className === "actions-error").map((c: Node) => c.textContent)).toEqual(["Agent-Zuordnung nicht gespeichert"]);
    expect(panel.children.some((c: Node) => c.attributes["data-agent-choice"])).toBe(true);
    expect(app.elements["agent-name"].textContent).toBe("Research");
  });

  test("späte Antwort nach Gesprächswechsel überschreibt die Kopfzeile des anderen Gesprächs nicht", async () => {
    const app = setup({ telegram: TOPICS(), stored: "topic-443" });
    await settle();
    app.server.holdAgentPatch = true;
    app.elements["conversation-menu"].dispatch("click");
    await settle();
    app.panelButtons(app.headerPanel()).find((b: Node) => b.textContent === "Agent ändern …")!.dispatch("click");
    app.headerPanel().children.find((c: Node) => c.attributes["data-agent-choice"] === "critic").dispatch("click");
    await settle();
    // Anderes Gespräch öffnen, während die Antwort noch aussteht
    const dm = app.elements["dm-list"].children[0].children[0];
    dm.dispatch("click");
    await settle();
    expect(app.elements["agent-name"].textContent).toBe("General");
    app.server.release!();
    await settle();
    expect(app.elements["agent-name"].textContent).toBe("General");
    expect(sidebarMeta(app, "topic-443").attributes["data-agent"]).toBe("critic");
  });

  test("Liste, die vor dem bestätigten Agentenwechsel angefragt wurde, setzt Kopfzeile und Seitenleiste nicht zurück", async () => {
    const app = setup({ telegram: TOPICS(), stored: "topic-443", history: HISTORY });
    await settle();
    // Ein Topic-Ereignis holt die Liste; sie liest noch Research, die Antwort hängt
    app.server.holdConversations = true;
    const activity = FakeEventSource.all.find(e => e.url === "/api/telegram/events" && !e.closed)!;
    activity.emit("topic", { data: JSON.stringify({ id: "topic-12" }) });
    await settle();
    app.server.holdConversations = false;
    expect(app.server.conversationReleases).toHaveLength(1);
    // Agent ändern wird bestätigt
    app.elements["conversation-menu"].dispatch("click");
    await settle();
    app.panelButtons(app.headerPanel()).find((b: Node) => b.textContent === "Agent ändern …")!.dispatch("click");
    app.headerPanel().children.find((c: Node) => c.attributes["data-agent-choice"] === "critic")!.dispatch("click");
    await settle();
    expect(app.elements["agent-name"].textContent).toBe("Critic");
    // Die ältere Liste trifft ein: verworfen, eine neue wird geholt
    const before = app.requests("GET", "/api/conversations").length;
    for (const r of app.server.conversationReleases.splice(0)) r();
    await settle();
    expect(app.requests("GET", "/api/conversations").length).toBe(before + 1);
    expect(app.elements["agent-name"].textContent).toBe("Critic");
    expect(app.elements["agent-name"].attributes["data-agent"]).toBe("critic");
    expect(sidebarMeta(app, "topic-443").attributes["data-agent"]).toBe("critic");
  });

  test("General und Direktchat haben kein Menü, also kein „Agent ändern\"", async () => {
    const app = setup({ telegram: TOPICS(), stored: "topic-1" });
    await settle();
    expect(app.elements["conversation-menu"].hidden).toBe(true);
    const general = app.elements["topic-list"].children.find((l: Node) => l.children[0].attributes["data-id"] === "topic-1");
    expect(general.children).toHaveLength(1);
  });
});

// --- Issue #39: Reiter „Modelle" -------------------------------------------------

const OPENROUTER = Array.from({ length: 300 }, (_, i) => ({ id: `vendor${i % 7}/modell-${i}`, name: `Modell ${i}` }))
  .concat([{ id: "moonshotai/kimi-k3", name: "Kimi K3" }, { id: "minimax/minimax-m2.7", name: "MiniMax M2.7" }]);
const MODELS = {
  claude: { models: CLAUDE, custom: true },
  openrouter: { models: OPENROUTER },
  ollama: { models: ["qwen3:8b", "llama4:1b"] },
};

const modelHelpers = new Function("document", "window", `${settingsSource}\nreturn { splitAuxSpec, globalFieldValue, globalSectionPatch, globalFieldState, listEntries, filterEntries, formatUptime, formatSessions, engineToolsSummary, engineToolsDetails, toolText: SETTINGS_TEXT.tools, GLOBAL_SECTIONS, MODEL_DEFAULT, MODEL_CUSTOM, MODEL_NONE, PROVIDER_DEFAULT, OFFLINE_DEFAULT };`)(
  { getElementById: () => null }, {}
) as any;

async function openModels(options: Options = {}) {
  const app = setup({ hash: "#/einstellungen/modelle", models: MODELS, ...options });
  await settle();
  return app;
}

const tabButton = (app: ReturnType<typeof setup>, id: string) =>
  app.elements["settings-tabs"].children.find((t: Node) => t.attributes["id"] === "settings-tab-" + id)!;
const optionValues = (app: ReturnType<typeof setup>, id: string) => app.select(id).children.map((o: Node) => o.value);
const optionTexts = (app: ReturnType<typeof setup>, id: string) => app.select(id).children.map((o: Node) => o.textContent);
const patches = (app: ReturnType<typeof setup>) => app.requests("PATCH", "/api/settings").map(r => r.body);

describe("Reiter „Modelle\": Hilfsfunktionen", () => {
  test("Aux nur am ersten Doppelpunkt zerlegen, Anbieter claude/openrouter/ollama", () => {
    expect(modelHelpers.splitAuxSpec("ollama:qwen3:8b")).toEqual({ provider: "ollama", model: "qwen3:8b" });
    expect(modelHelpers.splitAuxSpec("openrouter:vendor/m")).toEqual({ provider: "openrouter", model: "vendor/m" });
    expect(modelHelpers.splitAuxSpec("Claude:claude-sonnet-5")).toEqual({ provider: "claude", model: "claude-sonnet-5" });
    for (const bad of ["", "qwen3", ":x", "gpt:x", "ollama:", null, undefined]) expect(modelHelpers.splitAuxSpec(bad)).toBeNull();
  });

  test("Aux-Wert: Format anbieter:modell, Standard ist null, ohne Modell ein Fehler", () => {
    const { globalFieldValue: v, MODEL_CUSTOM: C, MODEL_NONE: N, PROVIDER_DEFAULT: P } = modelHelpers;
    const aux = { key: "judge", kind: "aux" };
    expect(v(aux, { provider: "ollama", choice: "qwen3:8b", custom: "" })).toEqual({ value: "ollama:qwen3:8b" });
    expect(v(aux, { provider: "openrouter", choice: C, custom: "  vendor/x  " })).toEqual({ value: "openrouter:vendor/x" });
    expect(v(aux, { provider: P, choice: N, custom: "" })).toEqual({ value: null });
    expect(v(aux, { provider: "claude", choice: N, custom: "" }).error).toBeTruthy();
    expect(v(aux, { provider: "claude", choice: C, custom: " " }).error).toBeTruthy();
  });

  test("Abschnitt: nur Geändertes; offlineOnly false ist ein Wert, Standard ist null", () => {
    const { globalSectionPatch: p, globalFieldState: st } = modelHelpers;
    const lists = { claude: CLAUDE, openrouter: ["x/y"], ollama: ["qwen3:8b"] };
    const fields = (saved: any) => ({
      k3: st({ key: "k3", kind: "offline" }, saved.k3, lists),
      openrouterModel: st({ key: "openrouterModel", kind: "model", list: "openrouter" }, saved.openrouterModel, lists),
      ollamaModel: st({ key: "ollamaModel", kind: "model", list: "ollama" }, saved.ollamaModel, lists),
      offlineOnly: st({ key: "offlineOnly", kind: "offline" }, saved.offlineOnly, lists),
    });
    expect(p("fallback", fields({}), {})).toEqual({ patch: null });
    const f = fields({ offlineOnly: true });
    f.offlineOnly.choice = "false";
    expect(p("fallback", f, { offlineOnly: true })).toEqual({ patch: { offlineOnly: false } });
    f.offlineOnly.choice = modelHelpers.OFFLINE_DEFAULT;
    expect(p("fallback", f, { offlineOnly: true })).toEqual({ patch: { offlineOnly: null } });
    // Nicht in der Liste: eigenes Modell, gespeichert als reine ID
    const custom = fields({ openrouterModel: "vendor/eigen" });
    expect(custom.openrouterModel).toEqual({ choice: modelHelpers.MODEL_CUSTOM, custom: "vendor/eigen", filter: "" });
    expect(p("fallback", custom, { openrouterModel: "vendor/eigen" })).toEqual({ patch: null });
  });

  test("Listen: OpenRouter {id,name}, Claude und Ollama Texte; Filter nach ID und Name", () => {
    const entries = modelHelpers.listEntries([{ id: "a/b", name: "Alpha" }, "qwen3:8b", { id: "c/d" }, { name: "ohne id" }, 5, "a/b"]);
    expect(entries).toEqual([{ id: "a/b", label: "Alpha (a/b)" }, { id: "qwen3:8b", label: "qwen3:8b" }, { id: "c/d", label: "c/d" }]);
    expect(modelHelpers.filterEntries(entries, "ALPHA").map((e: any) => e.id)).toEqual(["a/b"]);
    expect(modelHelpers.filterEntries(entries, " qwen ").map((e: any) => e.id)).toEqual(["qwen3:8b"]);
    expect(modelHelpers.filterEntries(entries, "")).toHaveLength(3);
  });
});

describe("Reiter „Modelle\"", () => {
  test("Motor vor den drei Modellabschnitten; „Standard (…)\" nennt Wert und Quelle, auch bei Aux und Fallback", async () => {
    const app = await openModels({ settings: { agents: { research: { model: "claude-sonnet-5" }, critic: { effort: "xhigh" } } } });
    expect(app.all().filter(n => n.tagName === "H3").map(n => n.textContent)).toEqual(["Motor", "Standard für alle Agenten", "Nebenmodelle", "Fallback"]);
    expect(optionTexts(app, "settings-g-defaults-model")[0]).toBe("Standard (claude-opus-5-5, Voreinstellung)");
    expect(optionTexts(app, "settings-g-defaults-effort")[0]).toBe("Standard (high, Voreinstellung)");
    expect(optionValues(app, "settings-g-defaults-model")).toEqual([" standard", ...CLAUDE, " eigenes"]);
    expect(optionTexts(app, "settings-g-aux-judge-provider")).toEqual(["Standard (claude:claude-opus-5, Voreinstellung)", "Claude", "OpenRouter", "Ollama"]);
    expect(optionTexts(app, "settings-g-fallback-openrouterModel")[0]).toBe("Standard (minimax/minimax-m2.7, Voreinstellung)");
    expect(optionValues(app, "settings-g-fallback-ollamaModel")).toEqual([" standard", "qwen3:8b", "llama4:1b", " eigenes"]);
    // Agenten mit eigenen Werten werden genannt
    expect(app.texts("actions-hint").some(t => t === "Eigene Werte im Reiter Agenten behalten: Research (Modell), Critic (Effort).")).toBe(true);
    // Ohne Änderung ist Speichern gesperrt
    for (const s of ["defaults", "aux", "fallback"]) expect(app.byKey(`save:section-${s}`)!.disabled).toBe(true);
    expect(htmlWrites).toEqual([]);
  });

  test("Aux-Auswahl sendet anbieter:modell; nach Neuladen steht dasselbe wieder da (ollama:qwen3:8b)", async () => {
    const app = await openModels();
    app.choose("settings-g-aux-judge-provider", "ollama");
    await settle();
    // Nur die Ollama-Liste, ohne „Standard"
    expect(optionValues(app, "settings-g-aux-judge")).toEqual([" wählen", "qwen3:8b", "llama4:1b", " eigenes"]);
    app.click("save:section-aux");
    await settle();
    expect(patches(app)).toEqual([]);
    expect(app.texts("actions-error")).toEqual(["Bitte ein Modell wählen oder eingeben."]);
    app.choose("settings-g-aux-judge", "qwen3:8b");
    // Review: OpenRouter mit eigenem Modell
    app.choose("settings-g-aux-review-provider", "openrouter");
    await settle();
    app.choose("settings-g-aux-review", " eigenes");
    await settle();
    const custom = app.select("settings-g-aux-review-custom");
    custom.value = "  vendor/eigen  ";
    custom.dispatch("input");
    app.click("save:section-aux");
    await settle();
    expect(patches(app)).toEqual([{ aux: { judge: "ollama:qwen3:8b", review: "openrouter:vendor/eigen" } }]);
    expect(app.server.settings.aux).toEqual({ judge: "ollama:qwen3:8b", review: "openrouter:vendor/eigen" });
    expect(app.texts("settings-status")).toContain("Gespeichert.");

    // Neuladen: frische Seite mit dem gespeicherten Stand
    const again = await openModels({ settings: app.server.settings });
    expect(again.select("settings-g-aux-judge-provider").value).toBe("ollama");
    expect(again.select("settings-g-aux-judge").value).toBe("qwen3:8b");
    expect(again.select("settings-g-aux-review-provider").value).toBe("openrouter");
    expect(again.select("settings-g-aux-review").value).toBe(" eigenes");
    expect(again.select("settings-g-aux-review-custom").value).toBe("openrouter:vendor/eigen".slice("openrouter:".length));
  });

  test("Anruf-Zusammenfassung (Issue #306): Beschriftung, Hinweis, Speichern und Zurücksetzen", async () => {
    const app = await openModels();
    const title = app.all().find(n => n.attributes["id"] === "settings-g-aux-call-summary-title")!;
    expect(title.textContent).toBe("Anruf-Zusammenfassung");
    expect(app.texts("actions-hint")).toContain("Fasst Telefonanrufe zusammen und erkennt darin einen Auftrag.");
    // Reihenfolge der Nebenmodelle: die neue Zeile steht am Ende
    const titles = app.all().filter(n => /^settings-g-aux-.*-title$/.test(n.attributes["id"] ?? "")).map(n => n.textContent);
    expect(titles).toEqual(["Judge", "Destillat", "Review", "Offene Fäden", "Anruf-Zusammenfassung"]);
    expect(optionTexts(app, "settings-g-aux-call-summary-provider")).toEqual(["Standard (claude:claude-haiku-5-5, Voreinstellung)", "Claude", "OpenRouter", "Ollama"]);

    app.choose("settings-g-aux-call-summary-provider", "ollama");
    await settle();
    app.choose("settings-g-aux-call-summary", "qwen3:8b");
    await settle();
    app.click("save:section-aux");
    await settle();
    expect(patches(app)).toEqual([{ aux: { "call-summary": "ollama:qwen3:8b" } }]);
    expect(app.server.settings.aux).toEqual({ "call-summary": "ollama:qwen3:8b" });

    app.choose("settings-g-aux-call-summary-provider", " standard");
    await settle();
    app.click("save:section-aux");
    await settle();
    expect(patches(app)).toEqual([{ aux: { "call-summary": "ollama:qwen3:8b" } }, { aux: { "call-summary": null } }]);
    expect(app.server.settings.aux).toBeUndefined();
  });

  test("Aux auf Standard sendet null; der geerbte Wert nennt .env als Quelle", async () => {
    ENV_LAYER.aux.judge = "openrouter:vendor/env-judge";
    try {
      const app = await openModels({ settings: { aux: { judge: "ollama:qwen3:8b" } } });
      expect(optionTexts(app, "settings-g-aux-judge-provider")[0]).toBe("Standard (openrouter:vendor/env-judge, .env)");
      app.choose("settings-g-aux-judge-provider", " standard");
      await settle();
      expect(app.select("settings-g-aux-judge")).toBeUndefined();
      app.click("save:section-aux");
      await settle();
      expect(patches(app)).toEqual([{ aux: { judge: null } }]);
      expect(app.server.settings).toEqual({});
      // Anbieter wie beim geerbten Wert: dessen Modell ist vorgewählt
      app.choose("settings-g-aux-judge-provider", "openrouter");
      await settle();
      expect(app.select("settings-g-aux-judge").value).toBe(" eigenes");
      expect(app.select("settings-g-aux-judge-custom").value).toBe("vendor/env-judge");
    } finally {
      delete ENV_LAYER.aux.judge;
    }
  });

  test("Fallback-Filter filtert ohne Serveranfrage; gewählter Eintrag bleibt; gespeichert wird die reine ID", async () => {
    const app = await openModels();
    const before = app.server.requests.length;
    const filter = app.byKey("g-filter:fallback.openrouterModel")!;
    expect(filter.attributes["type"]).toBe("search");
    expect(optionValues(app, "settings-g-fallback-openrouterModel")).toHaveLength(1 + 200 + 1);
    expect(app.texts("actions-hint")).toContain("302 Modelle in der Liste.");
    filter.value = "KIMI";
    filter.dispatch("input");
    expect(optionValues(app, "settings-g-fallback-openrouterModel")).toEqual([" standard", "moonshotai/kimi-k3", " eigenes"]);
    expect(optionTexts(app, "settings-g-fallback-openrouterModel")[1]).toBe("Kimi K3 (moonshotai/kimi-k3)");
    expect(app.texts("actions-hint")).toContain("1 Treffer.");
    app.choose("settings-g-fallback-openrouterModel", "moonshotai/kimi-k3");
    await settle();
    // Der Filter bleibt nach dem Neuzeichnen stehen, ein anderer Filter blendet den gewählten nicht aus
    const again = app.byKey("g-filter:fallback.openrouterModel")!;
    expect(again.value).toBe("KIMI");
    again.value = "vendor3/";
    again.dispatch("input");
    expect(optionValues(app, "settings-g-fallback-openrouterModel")[1]).toBe("moonshotai/kimi-k3");
    expect(app.select("settings-g-fallback-openrouterModel").value).toBe("moonshotai/kimi-k3");
    again.value = "gibt-es-nicht";
    again.dispatch("input");
    expect(app.texts("actions-hint")).toContain("Keine Treffer.");
    // Nur Tippen im Filter: keine einzige Anfrage an den Server
    expect(app.server.requests.length).toBe(before);
    app.click("save:section-fallback");
    await settle();
    expect(patches(app)).toEqual([{ fallback: { openrouterModel: "moonshotai/kimi-k3" } }]);
  });

  test("Fallback nennt Reihenfolge, K3-Modell, bevorzugten Unteranbieter und Bedingungen", async () => {
    const app = await openModels();
    expect(app.texts("actions-hint").join(" ")).toContain("Reihenfolge: Kimi K3, Claude-CLI, OpenRouter-Modell, Ollama.");
    expect(app.texts("actions-hint").join(" ")).toContain("Modell: moonshotai/kimi-k3. Bevorzugter Unteranbieter: Fireworks. OpenRouter darf davon abweichen.");
    expect(app.texts("actions-hint").join(" ")).toContain("nur mit OpenRouter-Schlüssel und ohne „Nur offline“");
    expect(app.texts("actions-hint").join(" ")).toContain("Standard ist zurzeit an (Voreinstellung).");
    expect(app.byKey("g-k3: standard")!.attributes["aria-checked"]).toBe("true");
    expect(app.byKey("save:section-fallback")!.disabled).toBe(true);
    expect(patches(app)).toEqual([]);
  });

  test("K3 zeigt wirksame Modell- und Anbietervorgaben der API als Text", async () => {
    ENV_LAYER.fallback.k3Model = "vendor/alternative";
    ENV_LAYER.fallback.k3Provider = "<b>Anderer Anbieter</b>";
    try {
      const app = await openModels();
      expect(app.texts("actions-hint").join(" ")).toContain("Modell: vendor/alternative. Bevorzugter Unteranbieter: <b>Anderer Anbieter</b>.");
      expect(app.all().some(n => n.tagName === "B")).toBe(false);
    } finally {
      delete ENV_LAYER.fallback.k3Model;
      delete ENV_LAYER.fallback.k3Provider;
    }
  });

  test("K3: An und Aus speichern nur den Schalter, Standard entfernt ihn, Neuladen und Tastatur", async () => {
    ENV_LAYER.fallback.k3 = false;
    try {
      const app = await openModels();
      expect(app.texts("actions-hint").join(" ")).toContain("Standard ist zurzeit aus (.env).");
      app.byKey("g-k3: standard")!.dispatch("keydown", { key: "ArrowRight", preventDefault() {} });
      await settle();
      expect(app.byKey("g-k3:true")!.attributes["aria-checked"]).toBe("true");
      app.click("save:section-fallback");
      await settle();
      expect(patches(app)).toEqual([{ fallback: { k3: true } }]);
      const reloaded = await openModels({ settings: app.server.settings });
      expect(reloaded.byKey("g-k3:true")!.attributes["aria-checked"]).toBe("true");
      reloaded.click("g-k3:false");
      await settle();
      reloaded.click("save:section-fallback");
      await settle();
      expect(reloaded.server.settings.fallback).toEqual({ k3: false });
      const off = await openModels({ settings: reloaded.server.settings });
      expect(off.byKey("g-k3:false")!.attributes["aria-checked"]).toBe("true");
      off.byKey("g-k3:false")!.dispatch("keydown", { key: "Home", preventDefault() {} });
      await settle();
      off.click("save:section-fallback");
      await settle();
      expect(patches(off)).toEqual([{ fallback: { k3: null } }]);
      expect(off.server.settings.fallback).toBeUndefined();
    } finally {
      delete ENV_LAYER.fallback.k3;
    }
  });

  test("Nur offline: Aus speichert false, Standard entfernt (null); nach Neuladen ist Aus gewählt", async () => {
    ENV_LAYER.fallback.offlineOnly = true;
    try {
      const app = await openModels();
      const checked = (a: ReturnType<typeof setup>) => a.all().find(n => n.attributes["role"] === "radiogroup" && n.attributes["aria-labelledby"] === "settings-g-offline-label")!.children.filter(n => n.attributes["aria-checked"] === "true").map(n => n.textContent);
      expect(checked(app)).toEqual(["Standard"]);
      expect(app.texts("actions-hint").some(t => t.endsWith("Standard ist zurzeit an (.env)."))).toBe(true);
      app.click("g-offline:false");
      await settle();
      expect(checked(app)).toEqual(["Aus"]);
      app.click("save:section-fallback");
      await settle();
      expect(patches(app)).toEqual([{ fallback: { offlineOnly: false } }]);
      expect(app.server.settings.fallback).toEqual({ offlineOnly: false });
      const reloaded = await openModels({ settings: app.server.settings });
      expect(checked(reloaded)).toEqual(["Aus"]);
      // Pfeiltaste nach links: Standard; Speichern sendet null
      reloaded.byKey("g-offline:false")!.dispatch("keydown", { key: "ArrowLeft", preventDefault() {} });
      await settle();
      expect(checked(reloaded)).toEqual(["An"]);
      reloaded.click("g-offline: standard");
      await settle();
      reloaded.click("save:section-fallback");
      await settle();
      expect(patches(reloaded)).toEqual([{ fallback: { offlineOnly: null } }]);
      expect(reloaded.server.settings.fallback).toBeUndefined();
    } finally {
      delete ENV_LAYER.fallback.offlineOnly;
    }
  });

  test("Standardmodell und -Effort speichern und zurücksetzen; Effort-Standard folgt dem Modell", async () => {
    const app = await openModels({ codeEffort: m => (m.includes("sonnet") ? null : "high") });
    app.choose("settings-g-defaults-model", "claude-sonnet-5");
    await settle();
    expect(optionTexts(app, "settings-g-defaults-effort")[0]).toBe("Standard (richtet sich nach dem Modell)");
    app.choose("settings-g-defaults-effort", "low");
    app.click("save:section-defaults");
    await settle();
    expect(patches(app)).toEqual([{ defaults: { model: "claude-sonnet-5", effort: "low" } }]);
    // Wirkt bei allen Agenten ohne eigenen Wert
    expect(app.server.settings.defaults).toEqual({ model: "claude-sonnet-5", effort: "low" });
    expect(optionTexts(app, "settings-g-defaults-effort")[0]).toBe("Standard (Claude entscheidet)");
    app.choose("settings-g-defaults-model", " standard");
    app.choose("settings-g-defaults-effort", " standard");
    app.click("save:section-defaults");
    await settle();
    expect(patches(app).at(-1)).toEqual({ defaults: { model: null, effort: null } });
    expect(app.server.settings.defaults).toBeUndefined();
  });

  test("Listen nicht erreichbar: Hinweis je Anbieter bzw. insgesamt, eigenes Modell bleibt möglich", async () => {
    const app = await openModels({
      models: { claude: { models: CLAUDE, custom: true }, openrouter: { models: [], error: "OpenRouter ist nicht erreichbar" }, ollama: { models: [], error: "Ollama antwortet nicht (Zeitüberschreitung)" } },
    });
    expect(app.texts("actions-hint")).toContain("OpenRouter ist nicht erreichbar. Eigenes Modell bleibt möglich.");
    expect(app.texts("actions-hint")).toContain("Ollama antwortet nicht (Zeitüberschreitung). Eigenes Modell bleibt möglich.");
    expect(optionValues(app, "settings-g-fallback-openrouterModel")).toEqual([" standard", " eigenes"]);
    app.choose("settings-g-fallback-ollamaModel", " eigenes");
    await settle();
    const custom = app.select("settings-g-fallback-ollamaModel-custom");
    custom.value = "qwen3:32b";
    custom.dispatch("input");
    expect(app.byKey("save:section-fallback")!.disabled).toBe(false);
    custom.dispatch("keydown", { key: "Enter", preventDefault() {} });
    await settle();
    expect(patches(app)).toEqual([{ fallback: { ollamaModel: "qwen3:32b" } }]);

    const failed = setup({ hash: "#/einstellungen/modelle", modelsFail: true });
    await settle();
    expect(failed.byClass("settings-lists-failed").map(n => n.textContent)).toEqual(["Modelllisten konnten nicht geladen werden. Modellnamen lassen sich trotzdem eingeben."]);
    failed.choose("settings-g-aux-distill-provider", "claude");
    await settle();
    expect(optionValues(failed, "settings-g-aux-distill")).toEqual([" wählen", " eigenes"]);
  });

  test("Listen erst geladen, dann gescheitert (HTTP 500, Netzwerk): Hinweis sichtbar, alte Listen und eigenes Modell bleiben", async () => {
    const app = await openModels();
    const hint = () => app.byClass("settings-lists-failed").map(n => n.textContent);
    expect(hint()).toEqual([]);
    const reopenModels = async () => {
      await closeSettings(app);
      await reopenSettings(app);
      tabButton(app, "modelle").dispatch("click");
      await settle();
    };
    for (const fail of ["http", "offline"] as const) {
      if (fail === "http") app.server.modelsFails = true;
      else app.server.modelsOffline = true;
      await reopenModels();
      expect(hint()).toEqual(["Modelllisten konnten nicht geladen werden. Modellnamen lassen sich trotzdem eingeben."]);
      // Zwischengespeicherte Liste bleibt auswählbar
      expect(optionValues(app, "settings-g-fallback-ollamaModel")).toContain("llama4:1b");
      // Freitext bleibt nutzbar
      app.choose("settings-g-fallback-ollamaModel", " eigenes");
      await settle();
      const custom = app.select("settings-g-fallback-ollamaModel-custom");
      custom.value = "qwen3:32b-" + fail;
      custom.dispatch("input");
      app.click("save:section-fallback");
      await settle();
      expect(app.server.settings.fallback).toEqual({ ollamaModel: "qwen3:32b-" + fail });
      // Nächster Abruf klappt: Hinweis verschwindet
      app.server.modelsFails = false;
      app.server.modelsOffline = false;
      await reopenModels();
      expect(hint()).toEqual([]);
    }
  });

  test("Speicherfehler: Meldung, Eingaben bleiben; offline ebenso", async () => {
    const app = await openModels();
    app.choose("settings-g-fallback-ollamaModel", "llama4:1b");
    await settle();
    app.server.settingsPatch = { status: 400, body: { error: "Ungültige Einstellungen: fallback.ollamaModel (ungültiger Wert)" } };
    app.click("save:section-fallback");
    await settle();
    expect(app.texts("actions-error")).toEqual(["Ungültige Einstellungen: fallback.ollamaModel (ungültiger Wert)"]);
    expect(app.select("settings-g-fallback-ollamaModel").value).toBe("llama4:1b");
    app.server.settingsPatch = "offline";
    app.click("save:section-fallback");
    await settle();
    expect(app.texts("actions-error")).toEqual(["Server nicht erreichbar, nichts gespeichert."]);
    app.server.settingsPatch = null;
    app.click("save:section-fallback");
    await settle();
    expect(app.server.settings.fallback).toEqual({ ollamaModel: "llama4:1b" });
    expect(app.texts("actions-error")).toEqual([]);
  });

  test("erneutes Öffnen: unveränderte Felder folgen dem Server, ungespeicherte Eingaben bleiben", async () => {
    const app = await openModels();
    app.choose("settings-g-aux-distill-provider", "ollama");
    await settle();
    app.choose("settings-g-aux-distill", "llama4:1b");
    await settle();
    // Inzwischen anderswo gespeichert (anderer Browser)
    app.server.settings = { aux: { judge: "claude:claude-sonnet-5" }, fallback: { offlineOnly: true } };
    await closeSettings(app);
    await reopenSettings(app);
    tabButton(app, "modelle").dispatch("click");
    await settle();
    expect(app.select("settings-g-aux-judge-provider").value).toBe("claude");
    expect(app.select("settings-g-aux-judge").value).toBe("claude-sonnet-5");
    expect(app.select("settings-g-aux-distill-provider").value).toBe("ollama");
    expect(app.select("settings-g-aux-distill").value).toBe("llama4:1b");
    expect(app.byKey("g-offline:true")!.attributes["aria-checked"]).toBe("true");
    app.click("save:section-aux");
    await settle();
    expect(patches(app)).toEqual([{ aux: { distill: "ollama:llama4:1b" } }]);
    expect(app.server.settings.aux).toEqual({ judge: "claude:claude-sonnet-5", distill: "ollama:llama4:1b" });
  });

  test("veraltete Antwort: ein zurückgehaltenes GET setzt einen danach gespeicherten Wert nicht zurück", async () => {
    const app = await openModels();
    app.server.holdSettings.add("GET");
    await closeSettings(app);
    await reopenSettings(app);
    app.server.holdSettings.delete("GET");
    tabButton(app, "modelle").dispatch("click");
    await settle();
    app.choose("settings-g-fallback-ollamaModel", "llama4:1b");
    await settle();
    app.click("save:section-fallback");
    await settle();
    expect(app.server.settings.fallback).toEqual({ ollamaModel: "llama4:1b" });
    for (const r of app.server.settingsReleases.splice(0)) r.release();
    await settle();
    expect(app.select("settings-g-fallback-ollamaModel").value).toBe("llama4:1b");
    expect(app.byKey("save:section-fallback")!.disabled).toBe(true);
  });

  test("Modellnamen aus Listen und Datei nur als Text; ungültige Datei sperrt Speichern", async () => {
    const evil = "<img src=x onerror=alert(1)>";
    const app = await openModels({
      settings: { fallback: { openrouterModel: evil } },
      models: { claude: { models: CLAUDE, custom: true }, openrouter: { models: [{ id: "a/b", name: "<b>fett</b>" }] }, ollama: { models: [] } },
      fileInvalid: true,
    });
    expect(optionTexts(app, "settings-g-fallback-openrouterModel")).toContain("<b>fett</b> (a/b)");
    expect(app.select("settings-g-fallback-openrouterModel-custom").value).toBe(evil);
    expect(htmlWrites).toEqual([]);
    expect(app.elements["settings-notice"].hidden).toBe(false);
    app.choose("settings-g-fallback-openrouterModel", "a/b");
    await settle();
    expect(app.byKey("save:section-fallback")!.disabled).toBe(true);
  });
});

// --- Issue #39: Reiter „Status" --------------------------------------------------

const SECRET = "sk-or-v1-GEHEIM-9f3a";
function statusBody(overrides: Record<string, unknown> = {}) {
  return {
    version: { app: "2.12.0", commit: "abc1234" },
    startedAt: "2026-09-24T06:00:00.000Z",
    uptimeSeconds: 2 * 3600 + 17 * 60 + 5,
    supervisor: "launchd",
    storage: "supabase",
    sessions: { mode: "resume", stored: 4, resumable: 3 },
    running: { executions: 1, claudeCalls: 1 },
    restartRequested: false,
    keys: [
      { name: "ANTHROPIC_API_KEY", group: "Anthropic", set: true },
      // Falls der Server je mehr schickte: angezeigt wird nur gesetzt/fehlt
      { name: "OPENROUTER_API_KEY", group: "OpenRouter", set: true, value: SECRET, last4: "9f3a" },
      { name: "GEMINI_API_KEY", group: "Gemini", set: false },
    ],
    ...overrides,
  };
}

async function openStatus(options: Options = {}) {
  const app = setup({ hash: "#/einstellungen/status", status: statusBody(), ...options });
  await settle();
  return app;
}

/** Alle wartenden Timer einmal ausführen (Abfragen nach dem Neustart) */
async function runTimers(app: ReturnType<typeof setup>) {
  const pending = [...app.timers.values()];
  app.timers.clear();
  for (const fn of pending) fn();
  await settle();
}

const facts = (app: ReturnType<typeof setup>) => {
  const dl = app.all().find(n => n.tagName === "DL");
  if (!dl) return {};
  const out: Record<string, string> = {};
  for (let i = 0; i < dl.children.length; i += 2) out[dl.children[i].textContent] = dl.children[i + 1].textContent;
  return out;
};
const statusRequests = (app: ReturnType<typeof setup>) => app.requests("GET", "/api/status").length;
const restartPosts = (app: ReturnType<typeof setup>) => app.requests("POST", "/api/restart").length;

describe("Statusseite: Claude-Dateirechte (Issue #946)", () => {
  test("Demo-Warnungen mit Datum sichtbar, Aktualisieren liest neu, keine Schreibanfrage", async () => {
    const report = cleanClaudePermissions(await createDemoStatus().claudePermissions!());
    const app = await openStatus({ status: statusBody({ claudePermissions: report }) });
    expect(app.texts("settings-label")).toContain("Claude-Dateirechte");
    expect(app.texts("settings-permission-warning")).toEqual(report!.warnings.map(warning => "Warnung: " + warning.text));
    expect(app.texts("actions-hint").join(" ")).toContain("Werkzeugliste vom 2026-11-29");
    expect(app.texts("actions-hint").join(" ")).toContain("Änderungen erfolgen von Hand");
    app.server.status.claudePermissions = { ...report, warnings: [] };
    const before = statusRequests(app);
    app.click("status-refresh");
    await settle();
    expect(statusRequests(app)).toBe(before + 1);
    expect(app.texts("settings-permission-warning")).toEqual([]);
    expect(app.texts("actions-hint")).toContain("Keine Auffälligkeiten in den bekannten Regeln.");
    expect(app.requests("POST", "/api/status")).toHaveLength(0);
    expect(restartPosts(app)).toBe(0);
  });

  test("fehlende Dateien, unbekannte Quelle und gekürzte Ausgabe bleiben unterscheidbar", async () => {
    for (const [value, expected] of [
      [undefined, "Claude-Dateirechte sind gerade nicht prüfbar."],
      [null, "Claude-Dateirechte sind gerade nicht prüfbar."],
      [{ filesRead: 0, warnings: [], truncated: false }, "Keine Claude-Einstellungsdatei gefunden. Keine Dateirechte zu bewerten."],
      [{ filesRead: 1, warnings: [], truncated: true }, "Nicht alle Befunde sind darstellbar. Den vollständigen Prüfbericht mit tybo pruefen ansehen."],
    ] as const) {
      const app = await openStatus({ status: statusBody({ claudePermissions: value }) });
      expect(app.texts("actions-hint")).toContain(expected);
      expect(app.texts("actions-hint")).not.toContain("Keine Auffälligkeiten in den bekannten Regeln.");
    }
  });

  test("Texte nur als Textknoten, begrenzte Länge und Anzahl; keine fremden Zusatzfelder", async () => {
    const text = "<img src=x onerror=alert(1)>";
    const app = await openStatus({ status: statusBody({ claudePermissions: {
      filesRead: 1, warnings: Array.from({ length: 101 }, () => ({ text: text + "x".repeat(400), secret: SECRET })), truncated: true,
    } }) });
    expect(app.texts("settings-permission-warning")).toHaveLength(100);
    expect(app.texts("settings-permission-warning")[0]).toBe("Warnung: " + (text + "x".repeat(400)).slice(0, 300));
    expect(app.all().some(n => n.tagName === "IMG")).toBe(false);
    expect(htmlWrites.join(" ")).not.toContain(text);
    expect(app.all().map(n => n.textContent).join(" ")).not.toContain(SECRET);
  });
});

describe("Reiter „Status\"", () => {
  test("Sitzungen: Herkunft, Kennung, eigene Markierung, Abbrechen und einzelne Abmeldung", async () => {
    const app = await openStatus();
    app.document.querySelector = (selector: string) => app.byKey(selector.match(/data-focus-key="([^"]+)"/)?.[1] ?? "");
    app.server.sessions = [
      { id: "eigene-kennung", createdAt: 1_790_000_000_000, lastUsedAt: 1_790_000_001_000, origin: "loopback", current: true },
      { id: "werkzeug-kennung", createdAt: 1_790_000_000_000, lastUsedAt: 1_790_000_001_000, origin: "werkzeug", current: false },
    ];
    app.click("sessions-refresh");
    await settle();
    expect(app.all().map(n => n.textContent).join(" ")).toContain("Loopback · Dieser Browser");
    expect(app.texts("settings-device-meta").join(" ")).toContain("Kennung werkzeug-kennung");
    expect(app.texts("settings-device-meta").join(" ")).toContain("Zuletzt benutzt");
    app.click("session-revoke-werkzeug-kennung");
    await settle();
    expect(app.byKey("session-cancel-werkzeug-kennung")!.focused).toBeGreaterThan(0);
    app.click("session-cancel-werkzeug-kennung");
    expect(app.requests("DELETE", "/api/sessions/werkzeug-kennung")).toHaveLength(0);
    app.click("session-revoke-werkzeug-kennung");
    const confirm = app.byKey("session-confirm-werkzeug-kennung")!;
    confirm.dispatch("click");
    confirm.dispatch("click");
    await settle();
    expect(app.requests("DELETE", "/api/sessions/werkzeug-kennung")).toHaveLength(1);
    expect(app.byKey("session-revoke-werkzeug-kennung")).toBeUndefined();
    expect(app.byKey("sessions-refresh")!.focused).toBeGreaterThan(0);
    app.click("session-revoke-eigene-kennung");
    app.click("session-confirm-eigene-kennung");
    await settle();
    expect(app.window.location.href.startsWith("/login")).toBe(true);
  });

  test("Sitzungen: Lade- und Schreibfehler erhalten die Liste, erneuter Versuch ist möglich", async () => {
    const app = await openStatus();
    expect(app.texts("actions-hint")).toContain("Keine Browser-Sitzungen.");
    app.server.sessions = [{ id: "test", createdAt: 1_790_000_000_000, lastUsedAt: 1_790_000_001_000, origin: "unbekannt", current: false }];
    app.click("sessions-refresh");
    await settle();
    app.server.sessionsCode = 500;
    app.click("sessions-refresh");
    await settle();
    expect(app.byKey("session-revoke-test")!.disabled).toBe(true);
    expect(app.texts("actions-error")).toContain("Sitzungen konnten nicht geladen werden.");
    app.server.sessionsCode = 200;
    app.click("sessions-refresh");
    await settle();
    app.server.sessionDeleteCode = 500;
    app.click("session-revoke-test");
    app.click("session-confirm-test");
    await settle();
    expect(app.texts("actions-error")).toContain("Die Sitzung konnte nicht abgemeldet werden.");
    app.server.sessionDeleteCode = 200;
    app.click("session-confirm-test");
    await settle();
    expect(app.texts("actions-hint")).toContain("Keine Browser-Sitzungen.");
  });

  test("Gekoppelte Apps: Datum, Nutzung, Klartext, Rückfrage, Abbrechen und einmaliger Widerruf", async () => {
    const app = await openStatus();
    app.server.devices = [
      { id: "test-app", name: "<img src=x>", createdAt: "2026-11-28T12:00:00Z", lastUsedAt: null },
      { id: "zweite-app", name: "Zweite App", createdAt: "2026-11-27T12:00:00Z", lastUsedAt: "2026-11-28T13:00:00Z" },
    ];
    app.click("app-devices-refresh");
    await settle();
    app.document.querySelector = (selector: string) => app.byKey(selector.match(/data-focus-key="([^"]+)"/)?.[1] ?? "");
    expect(app.all().some(n => n.textContent === "<img src=x>" && n.tagName === "SPAN")).toBe(true);
    expect(app.texts("settings-device-meta").join(" ")).toContain("Gekoppelt am");
    expect(app.texts("settings-device-meta").join(" ")).toContain("Noch nie genutzt");
    expect(app.texts("settings-device-meta").join(" ")).toContain("Zuletzt genutzt");
    expect(app.all().filter(n => n.tagName === "IMG")).toHaveLength(0);
    app.click("app-device-revoke-test-app");
    expect(app.byKey("app-device-cancel-test-app")!.focused).toBeGreaterThan(0);
    app.click("app-device-cancel-test-app");
    expect(app.requests("DELETE", "/api/devices/test-app")).toHaveLength(0);
    app.click("app-device-revoke-test-app");
    const confirm = app.byKey("app-device-confirm-test-app")!;
    confirm.dispatch("click");
    confirm.dispatch("click");
    await settle();
    expect(app.requests("DELETE", "/api/devices/test-app")).toHaveLength(1);
    expect(app.byKey("app-device-revoke-test-app")).toBeUndefined();
    expect(app.byKey("app-device-revoke-zweite-app")).toBeDefined();
    expect(app.texts("settings-status").join(" ")).toContain("Die App ist widerrufen");
    expect(app.byKey("app-devices-refresh")!.focused).toBeGreaterThan(0);
    app.click("status-logout-all");
    app.click("status-logout-yes");
    await settle();
    expect(app.texts("actions-hint")).toContain("Keine gekoppelten Apps.");
  });

  test("Gekoppelte Apps: Lesefehler sperrt alte Liste, Widerrufsfehler bleibt sichtbar und ist wiederholbar", async () => {
    const app = await openStatus();
    app.server.devices = [{ id: "app", name: "Test-App", createdAt: "2026-11-28T12:00:00Z", lastUsedAt: null }];
    app.click("app-devices-refresh");
    await settle();
    app.server.devicesCode = 500;
    app.click("app-devices-refresh");
    await settle();
    expect(app.byKey("app-device-revoke-app")!.disabled).toBe(true);
    expect(app.texts("actions-error").join(" ")).toContain("Gekoppelte Apps konnten nicht geladen werden");
    app.server.devicesCode = 200;
    app.click("app-devices-refresh");
    await settle();
    app.click("app-device-revoke-app");
    app.server.deviceDelete = "offline";
    app.click("app-device-confirm-app");
    await settle();
    expect(app.texts("actions-error").join(" ")).toContain("Server nicht erreichbar");
    expect(app.byKey("app-device-confirm-app")!.disabled).toBe(false);
    app.server.deviceDelete = null;
    app.click("app-device-confirm-app");
    await settle();
    expect(app.texts("actions-hint")).toContain("Keine gekoppelten Apps.");
  });

  test("Alle Geräte abmelden: Rückfrage, sichere Vorauswahl, Abbrechen und kein doppelter POST", async () => {
    const app = await openStatus();
    app.document.querySelector = (selector: string) => app.byKey(selector.match(/data-focus-key="([^"]+)"/)?.[1] ?? "");
    app.click("status-logout-all");
    await settle();
    expect(app.byKey("status-logout-current")!.value).toBe("keep");
    expect(app.byKey("status-logout-no")!.focused).toBeGreaterThan(0);
    expect(app.requests("POST", "/api/logout-all")).toHaveLength(0);
    app.click("status-logout-no");
    await settle();
    expect(app.requests("POST", "/api/logout-all")).toHaveLength(0);
    app.click("status-logout-all");
    const yes = app.byKey("status-logout-yes")!;
    yes.dispatch("click");
    yes.dispatch("click");
    await settle();
    expect(app.requests("POST", "/api/logout-all").map(r => r.body)).toEqual([{ keepCurrent: true }]);
    expect(app.texts("settings-status")).toContain("Die anderen Browser sind abgemeldet und alle gekoppelten Apps widerrufen. Dieser Browser bleibt angemeldet.");
    expect(app.window.location.href).toBe("/");
  });

  test("Alle Geräte abmelden: Selbstabmelden führt zur Anmeldung, Demo bleibt", async () => {
    for (const loggedOut of [true, false]) {
      const app = await openStatus();
      app.server.logoutAll = { status: 200, body: { ok: true, loggedOut } };
      app.click("status-logout-all");
      const select = app.byKey("status-logout-current")!;
      select.value = "logout";
      select.dispatch("change");
      app.click("status-logout-yes");
      await settle();
      expect(app.requests("POST", "/api/logout-all").map(r => r.body)).toEqual([{ keepCurrent: false }]);
      expect(app.window.location.href.startsWith("/login")).toBe(loggedOut);
    }
  });

  test("Alle Geräte abmelden: Fehler sichtbar, erneuter Versuch und abgelaufene Anmeldung", async () => {
    for (const reply of ["offline", { status: 500, body: { error: "Speichern fehlgeschlagen" } }, { status: 401, body: {} }] as const) {
      const app = await openStatus();
      app.server.logoutAll = reply;
      app.click("status-logout-all");
      app.click("status-logout-yes");
      await settle();
      expect(app.texts("actions-error").length).toBeGreaterThan(0);
      expect(app.byKey("status-logout-all")).toBeDefined();
      expect(app.window.location.href.startsWith("/login")).toBe(typeof reply !== "string" && reply.status === 401);
    }
  });

  test("Hilfen: Laufzeit und Sessions in Worten, null als unbekannt", () => {
    expect(modelHelpers.formatUptime(30)).toBe("unter einer Minute");
    expect(modelHelpers.formatUptime(42 * 60)).toBe("42 Min");
    expect(modelHelpers.formatUptime(2 * 3600 + 17 * 60)).toBe("2 Std 17 Min");
    expect(modelHelpers.formatUptime(3 * 86400 + 4 * 3600)).toBe("3 Tage 4 Std");
    expect(modelHelpers.formatSessions(null)).toBe("unbekannt");
    expect(modelHelpers.formatSessions({ mode: "off", stored: 2, resumable: 0 })).toBe("Session-Modus aus (2 gespeichert)");
  });

  test("zeigt Version, Laufzeit, Supervisor, Speicher, Sessions und beide Zähler getrennt", async () => {
    const app = await openStatus();
    const f = facts(app);
    expect(f["Version"]).toBe("2.12.0 (abc1234)");
    expect(f["Laufzeit"].startsWith("2 Std 17 Min, seit ")).toBe(true);
    expect(f["Supervisor"]).toBe("launchd");
    expect(f["Speicher"]).toBe("Supabase");
    expect(f["Sessions"]).toBe("4 gespeichert, 3 fortsetzbar");
    // Nicht addiert: dieselbe Antwort steckt in beiden Zählern
    expect(f["Ausführungen (laufend und wartend)"]).toBe("1");
    expect(f["Claude-Aufrufe"]).toBe("1");
    expect(f["Neustart angefordert"]).toBe("nein");
    expect(Object.values(f)).not.toContain("2");
    expect(htmlWrites).toEqual([]);
  });

  test("null bei Sessions, Neustart-Marker und Supervisor heißt unbekannt bzw. keiner", async () => {
    const app = await openStatus({ status: statusBody({ sessions: null, restartRequested: null, supervisor: null, storage: "none", version: { app: "2.12.0", commit: null } }) });
    const f = facts(app);
    expect(f["Sessions"]).toBe("unbekannt");
    expect(f["Neustart angefordert"]).toBe("unbekannt");
    expect(f["Supervisor"]).toBe("keiner");
    expect(f["Speicher"]).toBe("keiner");
    expect(f["Version"]).toBe("2.12.0");
  });

  test("Semantische Suche (Issue #166): aktiv, nur Textsuche, unbekannt; ohne Supabase keine Zeile", async () => {
    const shown = async (overrides: Record<string, unknown>) => facts(await openStatus({ status: statusBody(overrides) }))["Semantische Suche"];
    expect(await shown({ storage: "supabase", semanticSearch: "aktiv" })).toBe("aktiv");
    expect(await shown({ storage: "supabase", semanticSearch: "textsuche" })).toBe("nur Textsuche");
    expect(await shown({ storage: "supabase", semanticSearch: null })).toBe("unbekannt");
    // Älterer Server ohne das Feld
    expect(await shown({ storage: "supabase" })).toBe("unbekannt");
    expect(await shown({ storage: "convex", semanticSearch: null })).toBeUndefined();
    expect(await shown({ storage: "none", semanticSearch: null })).toBeUndefined();
  });

  test("Telegram-Eingang (Issue #562): läuft, Meldung bei 409 und 401, ohne Zustand keine Zeile", async () => {
    const shown = async (telegramIntake: unknown) => facts(await openStatus({ status: statusBody({ telegramIntake }) }))["Telegram-Eingang"];
    const since = "2026-11-12T09:00:00.000Z";
    expect(await shown({ state: "ok", message: "Telegram-Eingang läuft.", since })).toBe("läuft");
    const conflict = "Telegram: Ein anderer Bot nutzt denselben Token (409). Telegram-Eingang pausiert, nächster Versuch in 15 Sekunden.";
    expect(await shown({ state: "conflict", message: conflict, since })).toBe(conflict);
    const unauthorized = "Telegram lehnt den Token ab (401). Telegram-Eingang aus, bis der Token stimmt.";
    expect(await shown({ state: "unauthorized", message: unauthorized, since })).toBe(unauthorized);
    expect(await shown({ state: "komisch", message: "x", since })).toBe("unbekannt");
    expect(await shown(null)).toBeUndefined();
    expect(await shown(undefined)).toBeUndefined();
  });

  test("Schlüssel nur als Name und gesetzt/fehlt, nie Werte oder Teile davon", async () => {
    const app = await openStatus();
    const rows = app.byClass("settings-keys").flatMap(ul => ul.children).map((li: Node) => li.children.map((c: Node) => c.textContent).join(" = "));
    expect(rows).toEqual(["ANTHROPIC_API_KEY = gesetzt", "OPENROUTER_API_KEY = gesetzt", "GEMINI_API_KEY = fehlt"]);
    expect(app.texts("settings-group-label")).toEqual(["Anthropic", "OpenRouter", "Gemini"]);
    const everything = app.all().map(n => `${n.textContent}|${n.value}|${JSON.stringify(n.attributes)}`).join("\n");
    expect(everything).not.toContain(SECRET);
    expect(everything).not.toContain("9f3a");
  });

  test("Neustart erst nach Rückfrage: Abbrechen sendet nichts, Doppelklick nur eine Anfrage", async () => {
    const app = await openStatus();
    app.click("status-restart");
    await settle();
    expect(restartPosts(app)).toBe(0);
    expect(app.texts("actions-question")).toEqual(["tybo jetzt neu starten?"]);
    expect(app.byKey("status-restart-no")).toBeDefined();
    app.click("status-restart-no");
    await settle();
    expect(restartPosts(app)).toBe(0);
    expect(app.texts("actions-question")).toEqual([]);
    expect(app.byKey("status-restart")).toBeDefined();

    app.click("status-restart");
    await settle();
    const yes = app.byKey("status-restart-yes")!;
    yes.dispatch("click");
    yes.dispatch("click");
    await settle();
    expect(restartPosts(app)).toBe(1);
    expect(app.texts("settings-status")).toContain("Neustart nach der laufenden Antwort. Die Seite verbindet sich danach selbst neu.");
    expect(app.texts("actions-hint")).toContain("Neustart angefordert.");
    // Während gewartet wird, gibt es keinen zweiten Knopf
    expect(app.byKey("status-restart")).toBeUndefined();
  });

  for (const [label, status, body, expected] of [
    ["409 ohne Supervisor", 409, { error: "tybo läuft nicht unter launchd oder PM2. Bitte tybo manuell neu starten.", supervisor: null }, "tybo läuft nicht unter launchd oder PM2. Bitte tybo manuell neu starten."],
    ["500", 500, { error: "Neustart konnte nicht angefordert werden" }, "Neustart konnte nicht angefordert werden"],
    ["500 ohne Text", 500, null, "Neustart konnte nicht angefordert werden (Fehler 500)."],
  ] as const) {
    test(`${label}: Fehler statt Erfolg, keine Abfragen danach`, async () => {
      const app = await openStatus();
      app.server.restart = { status, body };
      app.click("status-restart");
      await settle();
      app.click("status-restart-yes");
      await settle();
      expect(restartPosts(app)).toBe(1);
      expect(app.texts("actions-error")).toEqual([expected]);
      expect(app.texts("settings-status")).not.toContain("Neustart nach der laufenden Antwort. Die Seite verbindet sich danach selbst neu.");
      const before = statusRequests(app);
      await runTimers(app);
      expect(statusRequests(app)).toBe(before);
      // Erneut versuchen geht, wieder nur mit Rückfrage
      expect(app.byKey("status-restart")).toBeDefined();
    });
  }

  test("Server nicht erreichbar beim Anfordern: Meldung, kein Erfolg", async () => {
    const app = await openStatus();
    app.server.restart = { status: 0, body: null };
    const original = app.server.requests;
    // fetch wirft für /api/restart: über statusOffline nicht abbildbar, daher eigener Fall
    (app.server as any).restartThrows = true;
    app.click("status-restart");
    await settle();
    app.click("status-restart-yes");
    await settle();
    expect(original.filter(r => r.path === "/api/restart")).toHaveLength(1);
    expect(app.texts("actions-error")).toEqual(["Server nicht erreichbar, kein Neustart angefordert."]);
  });

  test("nach dem Neustart: Ausfall, dann neuer Prozess; die Seite verbindet sich ohne offenes Gespräch neu", async () => {
    const app = await openStatus();
    expect(FakeEventSource.all.filter(s => s.url.includes("/api/conversations/"))).toHaveLength(0);
    app.click("status-restart");
    await settle();
    app.click("status-restart-yes");
    await settle();
    // Noch derselbe Prozess: weiter warten
    await runTimers(app);
    expect(app.texts("settings-status")).toContain("Neustart nach der laufenden Antwort. Die Seite verbindet sich danach selbst neu.");
    // Bot beendet sich: Abfragen scheitern
    app.server.statusOffline = true;
    await runTimers(app);
    expect(app.texts("settings-status")).toContain("Verbindung getrennt, tybo startet neu …");
    expect(app.texts("actions-error")).toEqual([]);
    // Neuer Prozess mit anderem Start und neuer Version
    app.server.statusOffline = false;
    app.server.status = statusBody({ startedAt: "2026-09-24T08:30:00.000Z", uptimeSeconds: 12, version: { app: "2.13.0", commit: "def5678" }, running: { executions: 0, claudeCalls: 0 } });
    await runTimers(app);
    expect(app.texts("settings-status")).toContain("tybo ist neu gestartet, die Seite ist wieder verbunden.");
    expect(facts(app)["Version"]).toBe("2.13.0 (def5678)");
    expect(facts(app)["Laufzeit"].startsWith("unter einer Minute")).toBe(true);
    // Fertig: keine weiteren Abfragen, Knopf wieder da
    const before = statusRequests(app);
    await runTimers(app);
    expect(statusRequests(app)).toBe(before);
    expect(app.byKey("status-restart")).toBeDefined();
    expect(FakeEventSource.all.filter(s => s.url.includes("/api/conversations/"))).toHaveLength(0);
  });

  test("Reiter verlassen stoppt die Abfragen; zurück auf Status erkennt den Neustart", async () => {
    const app = await openStatus();
    app.click("status-restart");
    await settle();
    app.click("status-restart-yes");
    await settle();
    tabButton(app, "agenten").dispatch("click");
    await settle();
    const before = statusRequests(app);
    await runTimers(app);
    expect(statusRequests(app)).toBe(before);
    app.server.status = statusBody({ startedAt: "2026-09-24T08:30:00.000Z" });
    tabButton(app, "status").dispatch("click");
    await settle();
    expect(app.texts("settings-status")).toContain("tybo ist neu gestartet, die Seite ist wieder verbunden.");
  });

  test("ohne erkannten Neustart hören die Abfragen nach 30 Minuten auf, mit Hinweis", async () => {
    const realNow = Date.now;
    let clock = realNow();
    Date.now = () => clock;
    try {
      const app = await openStatus();
      app.click("status-restart");
      await settle();
      app.click("status-restart-yes");
      await settle();
      clock += 31 * 60_000;
      await runTimers(app);
      expect(app.texts("settings-status")).toContain('Noch kein Neustart erkannt. Vermutlich läuft noch eine Antwort. Mit „Aktualisieren" lässt sich später nachsehen.');
      const before = statusRequests(app);
      await runTimers(app);
      expect(statusRequests(app)).toBe(before);
      // „Aktualisieren" erkennt den Neustart später trotzdem
      app.server.status = statusBody({ startedAt: "2026-09-24T09:00:00.000Z" });
      app.click("status-refresh");
      await settle();
      expect(app.texts("settings-status")).toContain("tybo ist neu gestartet, die Seite ist wieder verbunden.");
    } finally {
      Date.now = realNow;
    }
  });

  test("Status nicht ladbar: Meldung und „Aktualisieren\"; kein Neustart-Knopf ohne Stand", async () => {
    const app = setup({ hash: "#/einstellungen/status" });
    await settle();
    expect(app.texts("actions-error")).toEqual(["kein Status"]);
    expect(app.byKey("status-restart")).toBeUndefined();
    app.server.status = statusBody();
    app.click("status-refresh");
    await settle();
    expect(facts(app)["Version"]).toBe("2.12.0 (abc1234)");
  });
});

describe("Neu laden mit ungespeicherten Einstellungen (Issue #111)", () => {
  const note = (app: ReturnType<typeof setup>) => app.elements["settings-update-note"];
  const press = (app: ReturnType<typeof setup>, label: string) =>
    note(app).children[1].children.find((b: Node) => b.textContent === label)!.dispatch("click");

  test("Hinweis in den Einstellungen; geändertes Modell fragt nach, gespeichert lädt sofort", async () => {
    const app = setup({ hash: "#/einstellungen/agenten", newVersion: true });
    await settle();
    app.visible();
    await settle();
    expect(note(app).children[0].textContent).toBe("Neue Version von tybo verfügbar");
    await openAgent(app, "research");
    app.choose("settings-model-research", helpers.MODEL_DEFAULT);
    press(app, "Neu laden");
    expect(app.reloads()).toBe(0);
    expect(note(app).children[0].textContent).toBe("Ungespeicherte Einstellungen gehen verloren. Trotzdem neu laden?");
    press(app, "Abbrechen");
    app.click("save:research");
    await settle();
    press(app, "Neu laden");
    expect(app.reloads()).toBe(1);
  });

  test("offener Editor für Anweisungen mit Text zählt als ungespeichert", async () => {
    const app = setup({ hash: "#/einstellungen/agenten", newVersion: true });
    await settle();
    app.visible();
    await settle();
    await openAgent(app, "research");
    const area = app.byKey("inst-text:research")!;
    area.value = "antworte kürzer";
    area.dispatch("input");
    press(app, "Neu laden");
    expect(app.reloads()).toBe(0);
    expect(note(app).children[0].textContent).toContain("Ungespeicherte Einstellungen");
  });
});

// --- Abschnitt „Motor" (Issue #126) ------------------------------------------

describe("Abschnitt „Motor\" (Issue #126)", () => {
  const TOPIC = "topic:-1001:443";
  const GONE = "topic:-1001:999";
  const telegram = {
    dm: { id: "dm", title: "Direktchat", agent: "general", lastActivity: null },
    topics: [{ id: "topic-443", title: "Recherche", agent: "research", lastActivity: null }],
  };
  async function open(options: Options = {}) {
    const app = setup({ hash: "#/einstellungen/modelle", telegram, ...options });
    await settle();
    const section = () => app.all().find(n => n.attributes["aria-labelledby"] === "settings-g-title-engine")!;
    return { app, section, first: section() };
  }
  const optionTexts = (app: ReturnType<typeof setup>, id: string) => app.select(id).children.map((o: any) => o.textContent);
  const optionValues = (app: ReturnType<typeof setup>, id: string) => app.select(id).children.map((o: any) => o.value);

  test("oben im Reiter Modelle: Verfügbarkeit je Motor, Standard-Motor, Codex mit Modell, Effort und Rechten", async () => {
    const { app, first } = await open();
    // Der Abschnitt steht zuerst, vor dem Standard für alle Agenten
    const panel = app.elements["settings-panel"].children;
    expect(panel.indexOf(first)).toBe(0);
    expect(app.texts("settings-label", first)[0]).toBe("Motor");
    expect(app.texts("settings-key-name", first)).toEqual(["Claude Code", "Codex", "OpenCode"]);
    expect(app.texts("settings-key-state", first)).toEqual([
      "angemeldet, Version 2.1.281",
      "nicht angemeldet: codex login im Terminal (Version 0.155.1)",
      "angemeldet, Version 1.18.33",
    ]);
    expect(optionTexts(app, "settings-g-engine-default")).toEqual(["Standard (Claude Code, Voreinstellung)", "Claude Code", "Codex", "OpenCode"]);
    const model = app.select("settings-g-engine-codexModel");
    expect(model.attributes.placeholder).toBe("Standard aus der Codex-Konfiguration");
    expect(model.value).toBe("");
    expect(optionTexts(app, "settings-g-engine-codexEffort")).toEqual(["Standard aus der Codex-Konfiguration", "low", "medium", "high", "xhigh", "max"]);
    expect(optionTexts(app, "settings-g-engine-codexSandbox")).toEqual(["Voller Zugriff (Standard)", "Projekt schreiben", "Nur lesen"]);
    expect(app.select("settings-g-engine-codexSandbox").value).toBe("full");
    expect(app.texts("actions-hint", first).some(t => t.startsWith("Voller Zugriff: Codex darf wie Claude Code alles"))).toBe(true);
    // Ohne Änderung ist Speichern gesperrt
    expect(app.byKey("save:section-engine")!.disabled).toBe(true);
    // Kein HTML aus Serverdaten
    expect(htmlWrites.filter(v => v.includes("Codex"))).toEqual([]);
  });

  test("Akzeptanz: Standard „Codex\" speichern sendet engine.default und lädt die Motor-Liste neu", async () => {
    const { app } = await open();
    const before = app.requests("GET", "/api/engines").filter(r => r.path === "/api/engines").length;
    app.choose("settings-g-engine-default", "codex");
    expect(app.byKey("save:section-engine")!.disabled).toBe(false);
    app.click("save:section-engine");
    await settle();
    expect(app.requests("PATCH", "/api/settings")).toEqual([{ method: "PATCH", path: "/api/settings", body: { engine: { default: "codex" } } }]);
    expect(app.server.settings.engine).toEqual({ default: "codex" });
    expect(app.requests("GET", "/api/engines").filter(r => r.path === "/api/engines").length).toBe(before + 1);
    expect(app.select("settings-g-engine-default").value).toBe("codex");
    expect(app.texts("settings-status", app.all().find(n => n.attributes["aria-labelledby"] === "settings-g-title-engine")!)).toContain("Gespeichert.");
    // Zurück auf „Standard" entfernt den eigenen Wert
    app.choose("settings-g-engine-default", " standard");
    app.click("save:section-engine");
    await settle();
    expect(app.requests("PATCH", "/api/settings").at(-1)!.body).toEqual({ engine: { default: null } });
    expect(app.server.settings.engine).toBeUndefined();
  });

  test("Codex: Modell getrimmt, Effort max, Rechte; leeres Modell und Voller Zugriff entfernen den Wert", async () => {
    const { app } = await open({ settings: { engine: { topics: { [TOPIC]: "codex" } } } });
    const model = app.select("settings-g-engine-codexModel");
    model.value = " gpt-5.6-sol ";
    model.dispatch("input");
    app.choose("settings-g-engine-codexEffort", "max");
    app.choose("settings-g-engine-codexSandbox", "read-only");
    app.click("save:section-engine");
    await settle();
    expect(app.requests("PATCH", "/api/settings").at(-1)!.body).toEqual({ engine: { codex: { model: "gpt-5.6-sol", effort: "max", sandbox: "read-only" } } });
    // Ausnahmen bleiben unberührt
    expect(app.server.settings.engine).toEqual({ topics: { [TOPIC]: "codex" }, codex: { model: "gpt-5.6-sol", effort: "max", sandbox: "read-only" } });

    const again = app.select("settings-g-engine-codexModel");
    expect(again.value).toBe("gpt-5.6-sol");
    again.value = "";
    again.dispatch("input");
    app.choose("settings-g-engine-codexSandbox", "full");
    app.click("save:section-engine");
    await settle();
    expect(app.requests("PATCH", "/api/settings").at(-1)!.body).toEqual({ engine: { codex: { model: null, sandbox: null } } });
    expect(app.server.settings.engine).toEqual({ topics: { [TOPIC]: "codex" }, codex: { effort: "max" } });
  });

  test("gespeichertes „Voller Zugriff\" gilt als Standard, keine Änderung; ungültiger Modellname: Meldung, nichts gesendet", async () => {
    const { app } = await open({ settings: { engine: { codex: { sandbox: "full" } } } });
    expect(app.select("settings-g-engine-codexSandbox").value).toBe("full");
    expect(app.byKey("save:section-engine")!.disabled).toBe(true);
    const model = app.select("settings-g-engine-codexModel");
    model.value = "gpt 5";
    model.dispatch("input");
    app.click("save:section-engine");
    await settle();
    expect(app.requests("PATCH", "/api/settings")).toEqual([]);
    expect(app.texts("actions-error")).toContain("Der Modellname darf höchstens 200 Zeichen lang sein, ohne Leerzeichen und Steuerzeichen.");
  });

  test("Meldung des Servers bei ungültiger Rechte-Stufe erscheint im Abschnitt, Auswahl bleibt", async () => {
    const { app } = await open();
    app.server.settingsPatch = { status: 400, body: { error: "Ungültige Einstellungen: engine.codex.sandbox (erlaubt: read-only, workspace-write, full)" } };
    app.choose("settings-g-engine-codexSandbox", "workspace-write");
    app.click("save:section-engine");
    await settle();
    const section = app.all().find(n => n.attributes["aria-labelledby"] === "settings-g-title-engine")!;
    expect(app.texts("actions-error", section)).toContain("Ungültige Einstellungen: engine.codex.sandbox (erlaubt: read-only, workspace-write, full)");
    expect(app.select("settings-g-engine-codexSandbox").value).toBe("workspace-write");
  });

  test("abweichende Gespräche: Name und Motor-Pille, nicht zuzuordnende am Ende; ohne Ausnahmen ein Hinweis", async () => {
    const { app, section } = await open({ settings: { engine: { topics: { [GONE]: "claude", [TOPIC]: "codex" } } } });
    const rows = app.byClass("settings-engine-overrides", section())[0].children;
    expect(rows.map((r: any) => app.texts("settings-engine-title", r)[0])).toEqual(["Recherche", "Nicht mehr zuzuordnen"]);
    expect(rows.map((r: any) => app.texts("engine-pill", r)[0])).toEqual(["Codex", "Claude Code"]);
    expect(app.byKey("engine-reset:" + TOPIC)!.textContent).toBe("Auf Standard");
    expect(app.byKey("engine-reset:" + TOPIC)!.className).toBe("quiet-button");
    expect(app.byKey("engine-reset:" + TOPIC)!.attributes["aria-label"]).toBe("Auf Standard: Recherche");

    const empty = await open();
    expect(empty.app.texts("settings-empty", empty.section())).toEqual(["Keine. Es gilt der Motor des Agenten, sonst der Standard."]);
  });

  test("Akzeptanz: „Auf Standard\" entfernt genau einen Eintrag, über den Session-Reset des Gesprächs", async () => {
    const { app, section } = await open({ settings: { engine: { default: "codex", topics: { [TOPIC]: "claude", [GONE]: "claude", "dm:7": "claude" } } } });
    app.click("engine-reset:" + TOPIC);
    await settle();
    expect(app.requests("POST", "/api/engines/reset")).toEqual([{ method: "POST", path: "/api/engines/reset", body: { key: TOPIC } }]);
    expect(app.server.settings.engine).toEqual({ default: "codex", topics: { [GONE]: "claude", "dm:7": "claude" } });
    expect(app.server.engineResets).toEqual(["topic-443"]);
    const titles = app.texts("settings-engine-title", section());
    expect(titles).toEqual(["Direktchat", "Nicht mehr zuzuordnen"]);
    expect(app.texts("settings-status", section())).toContain("Auf Standard gestellt.");
    // Nicht in der Liste, aber Topic der eigenen Gruppe: trotzdem über den Session-Reset
    app.click("engine-reset:" + GONE);
    await settle();
    expect(app.server.engineResets).toEqual(["topic-443", "topic-999"]);
    expect(app.server.settings.engine).toEqual({ default: "codex", topics: { "dm:7": "claude" } });
  });

  test("„Auf Standard\" scheitert (409, offline): Meldung an der Zeile, Eintrag bleibt", async () => {
    const { app, section } = await open({ settings: { engine: { topics: { [TOPIC]: "codex" } } } });
    app.server.engineReset = { status: 409, body: { error: "In diesem Gespräch läuft gerade eine Antwort. Erst stoppen, dann auf Standard stellen." } };
    app.click("engine-reset:" + TOPIC);
    await settle();
    const row = app.byClass("settings-engine-overrides", section())[0].children[0];
    expect(app.texts("actions-error", row)).toEqual(["In diesem Gespräch läuft gerade eine Antwort. Erst stoppen, dann auf Standard stellen."]);
    expect(app.server.settings.engine.topics).toEqual({ [TOPIC]: "codex" });
    app.server.engineReset = "offline";
    app.click("engine-reset:" + TOPIC);
    await settle();
    expect(app.texts("actions-error", section())).toContain("Server nicht erreichbar, nichts geändert.");
  });

  test("Verfügbarkeit: ungeprüfte Anmeldung nie „angemeldet\", nicht installiert; Laden gescheitert mit „Erneut laden\"", async () => {
    const { app, section } = await open({
      availability: [
        { engine: "claude", label: "Claude Code", installed: true, loggedIn: null, version: "2.1.281" },
        { engine: "codex", label: "Codex", installed: false, loggedIn: false, message: "Codex ist nicht installiert" },
      ],
    });
    expect(app.texts("settings-key-state", section())).toEqual(["installiert, Version 2.1.281; Anmeldung nicht feststellbar", "nicht installiert"]);

    const failing = setup({ hash: "#/einstellungen/modelle", telegram, enginesFail: true });
    await settle();
    const s = failing.all().find(n => n.attributes["aria-labelledby"] === "settings-g-title-engine")!;
    expect(failing.texts("actions-error", s)).toEqual(["kaputt"]);
    failing.server.enginesFails = false;
    failing.click("engine-reload");
    await settle();
    expect(failing.texts("settings-key-name", failing.all().find(n => n.attributes["aria-labelledby"] === "settings-g-title-engine")!)).toEqual(["Claude Code", "Codex", "OpenCode"]);
  });

  // --- OpenCode (Issue #129) ---
  const OC_MODELS = ["openai/gpt-5.5", "openrouter/anthropic/claude-opus-5.5", "ollama/qwen3:8b", "openrouter/openai/gpt-5.5"];
  const withOpenCode = (opencode: unknown) => ({ models: { claude: { models: CLAUDE, custom: true }, openrouter: { models: [] }, ollama: { models: [] }, opencode } });
  const ocGroup = (app: ReturnType<typeof setup>) => app.all().find(n => n.attributes["aria-labelledby"] === "settings-g-engine-opencode")!;

  test("OpenCode: Modell-Liste mit OpenRouter zuerst, Standard aus der OpenCode-Konfiguration, Variante, Rechte, Verfügbarkeit", async () => {
    const { app } = await open(withOpenCode({ models: OC_MODELS }));
    const group = ocGroup(app);
    expect(app.texts("settings-label", group)[0]).toBe("OpenCode");
    expect(optionTexts(app, "settings-g-engine-opencodeModel")).toEqual([
      "Standard aus der OpenCode-Konfiguration",
      "openrouter/anthropic/claude-opus-5.5",
      "openrouter/openai/gpt-5.5",
      "openai/gpt-5.5",
      "ollama/qwen3:8b",
      "Eigenes Modell …",
    ]);
    // Der Vorschlag setzt nichts: ohne eigenen Wert bleibt der Standard gewählt
    expect(app.select("settings-g-engine-opencodeModel").value).toBe(helpers.MODEL_DEFAULT);
    expect(app.select("settings-g-engine-opencodeVariant").attributes.placeholder).toBe("Standard von OpenCode");
    expect(optionTexts(app, "settings-g-engine-opencodePermission")).toEqual(["Automatisch freigeben (Standard)", "Fragen ablehnen"]);
    expect(app.select("settings-g-engine-opencodePermission").value).toBe("auto");
    expect(app.texts("settings-engine-state", group)).toEqual(["OpenCode: angemeldet, Version 1.18.33"]);
    expect(app.byKey("save:section-engine")!.disabled).toBe(true);
  });

  test("OpenCode speichern: Modell aus der Liste, Variante, Rechte; Codex und Ausnahmen bleiben unberührt", async () => {
    const { app } = await open({ ...withOpenCode({ models: OC_MODELS }), settings: { engine: { topics: { [TOPIC]: "opencode" }, codex: { model: "gpt-5.6-sol" } } } });
    app.choose("settings-g-engine-opencodeModel", "openrouter/anthropic/claude-opus-5.5");
    const variant = app.select("settings-g-engine-opencodeVariant");
    variant.value = " thinking-8k ";
    variant.dispatch("input");
    app.choose("settings-g-engine-opencodePermission", "ask-deny");
    app.choose("settings-g-engine-default", "opencode");
    app.click("save:section-engine");
    await settle();
    expect(app.requests("PATCH", "/api/settings").at(-1)!.body).toEqual({
      engine: { default: "opencode", opencode: { model: "openrouter/anthropic/claude-opus-5.5", variant: "thinking-8k", permission: "ask-deny" } },
    });
    expect(app.server.settings.engine).toEqual({
      default: "opencode",
      topics: { [TOPIC]: "opencode" },
      codex: { model: "gpt-5.6-sol" },
      opencode: { model: "openrouter/anthropic/claude-opus-5.5", variant: "thinking-8k", permission: "ask-deny" },
    });
    // Zurück: Standard-Modell, leere Variante, Automatisch freigeben entfernen die Werte
    app.choose("settings-g-engine-opencodeModel", helpers.MODEL_DEFAULT);
    const again = app.select("settings-g-engine-opencodeVariant");
    expect(again.value).toBe("thinking-8k");
    again.value = "";
    again.dispatch("input");
    app.choose("settings-g-engine-opencodePermission", "auto");
    app.click("save:section-engine");
    await settle();
    expect(app.requests("PATCH", "/api/settings").at(-1)!.body).toEqual({ engine: { opencode: { model: null, variant: null, permission: null } } });
    expect(app.server.settings.engine).toEqual({ default: "opencode", topics: { [TOPIC]: "opencode" }, codex: { model: "gpt-5.6-sol" } });
  });

  test("Akzeptanz: Modell-Liste gescheitert, das Feld bleibt frei eingebbar mit Hinweis", async () => {
    const { app } = await open(withOpenCode({ models: [], error: "OpenCode ist nicht installiert" }));
    const group = ocGroup(app);
    expect(optionTexts(app, "settings-g-engine-opencodeModel")).toEqual(["Standard aus der OpenCode-Konfiguration", "Eigenes Modell …"]);
    expect(app.texts("actions-hint", group)).toContain("OpenCode ist nicht installiert. Eigenes Modell bleibt möglich.");
    app.choose("settings-g-engine-opencodeModel", helpers.MODEL_CUSTOM);
    const custom = app.select("settings-g-engine-opencodeModel-custom");
    expect(custom.attributes.placeholder).toBe("anbieter/modell, z.B. openrouter/anthropic/claude-opus-5.5");
    custom.value = "openrouter/moonshotai/kimi-k2";
    custom.dispatch("input");
    app.click("save:section-engine");
    await settle();
    expect(app.requests("PATCH", "/api/settings").at(-1)!.body).toEqual({ engine: { opencode: { model: "openrouter/moonshotai/kimi-k2" } } });
    // Ein gespeichertes Modell außerhalb der Liste erscheint als „Eigenes"
    expect(app.select("settings-g-engine-opencodeModel").value).toBe(helpers.MODEL_CUSTOM);
    expect(app.select("settings-g-engine-opencodeModel-custom").value).toBe("openrouter/moonshotai/kimi-k2");
  });

  test("ohne OpenCode-Liste in der Antwort (ältere Server, Abruf gescheitert): Hinweis, freie Eingabe", async () => {
    const { app } = await open();
    expect(app.texts("actions-hint", ocGroup(app))).toContain("Keine Modell-Liste von OpenCode geladen. Eigenes Modell bleibt möglich.");
    expect(optionValues(app, "settings-g-engine-opencodeModel")).toContain(helpers.MODEL_CUSTOM);
  });

  test("ungültige Variante: Meldung, nichts gesendet; Grenzfälle wie im Schema", async () => {
    const { app } = await open();
    for (const bad of ["High", "a b", "a_b", "a".repeat(21)]) {
      const variant = app.select("settings-g-engine-opencodeVariant");
      variant.value = bad;
      variant.dispatch("input");
      app.click("save:section-engine");
      await settle();
      expect(app.requests("PATCH", "/api/settings")).toEqual([]);
      expect(app.texts("actions-error")).toContain("Die Variante besteht aus 1 bis 20 Zeichen: Kleinbuchstaben, Ziffern und Bindestrich.");
    }
    // Bindestrich vorn und beide Längengrenzen gehen wie im Schema durch
    for (const good of ["a".repeat(20), "-x", "-"]) {
      const variant = app.select("settings-g-engine-opencodeVariant");
      variant.value = good;
      variant.dispatch("input");
      app.click("save:section-engine");
      await settle();
      expect(app.requests("PATCH", "/api/settings").at(-1)!.body).toEqual({ engine: { opencode: { variant: good } } });
    }
  });

  test("OpenCode nicht bereit: Hinweis aus der Prüfung im Abschnitt OpenCode, Anmeldung per opencode auth login", async () => {
    const message = "OpenCode 2 wird noch nicht unterstützt (gefunden: 2.0.16); tybo braucht OpenCode 1 (npm i -g opencode-ai@1)";
    const { app } = await open({
      availability: [
        { engine: "claude", label: "Claude Code", installed: true, loggedIn: true, version: "2.1.281" },
        { engine: "opencode", label: "OpenCode", installed: false, loggedIn: false, message },
      ],
    });
    expect(app.texts("settings-engine-state", ocGroup(app))).toEqual(["OpenCode: " + message]);
    const notLoggedIn = await open({
      availability: [{ engine: "opencode", label: "OpenCode", installed: true, loggedIn: false, version: "1.18.33" }],
    });
    expect(notLoggedIn.app.texts("settings-engine-state", ocGroup(notLoggedIn.app))).toEqual(["OpenCode: nicht angemeldet: opencode auth login im Terminal (Version 1.18.33)"]);
  });

  test("Server ohne OpenCode unter den Motoren: kein Abschnitt OpenCode", async () => {
    const { app } = await open({ engineOptions: { ...ENGINE_OPTIONS, engines: ENGINE_OPTIONS.engines.slice(0, 2) } });
    expect(app.all().some(n => n.attributes["aria-labelledby"] === "settings-g-engine-opencode")).toBe(false);
  });

  test("Browser-Prüfung der Variante wie OPENCODE_VARIANT_PATTERN in src/lib/settings.ts", async () => {
    const { OPENCODE_VARIANT_PATTERN } = await import("../src/lib/settings");
    const source = await readFile(resolve(import.meta.dir, "../src/web/public/settings.js"), "utf8");
    expect(source).toContain(`const VARIANT_PATTERN = /${OPENCODE_VARIANT_PATTERN.source}/;`);
  });

  test("Agenten-Modelle mit Hinweis „gilt für Claude Code\"; Standard im Reiter Modelle ebenso", async () => {
    const { app } = await open();
    tabButton(app, "agenten").dispatch("click");
    await settle();
    expect(app.byClass("settings-engine-link")[0].children.map((n: Node) => n.textContent).join("")).toBe("Standard-Motor und Ersatzstufen stehen unter Modelle.");
    expect(app.byClass("settings-engine-link")[0].children[1].attributes.href).toBe("#/einstellungen/modelle");
    expect(app.all().some(n => n.attributes["aria-labelledby"] === "settings-g-title-engine")).toBe(false);
    await openAgent(app, "research");
    expect(app.texts("settings-engine-scope")).toEqual(["gilt für Claude Code und Anthropic API"]);
    const models = setup({ hash: "#/einstellungen/modelle" });
    await settle();
    expect(models.texts("actions-hint").some(t => t.includes("Gilt für Claude Code und die Anthropic API; Codex und OpenCode haben eigene Werte oben im Abschnitt Motor."))).toBe(true);
  });
});

// --- Kopfzeile: Motor-Pille (Issue #126) --------------------------------------

describe("Kopfzeile: Motor-Pille (Issue #126)", () => {
  const telegram = () => ({
    dm: { id: "dm", title: "Direktchat", agent: "general", lastActivity: recently(1) },
    topics: [
      { id: "topic-443", title: "Recherche", agent: "research", lastActivity: recently(5) },
      { id: "topic-12", title: "Zahlen", agent: "critic", lastActivity: recently(30) },
    ],
  });
  const pill = (app: ReturnType<typeof setup>) => app.elements["engine-name"];
  async function openConversation(app: ReturnType<typeof setup>, id: string) {
    const entry = app.all(app.elements["topic-list"]).concat(app.all(app.elements["dm-list"])).find(n => n.attributes["data-id"] === id);
    if (!entry) throw new Error(`Eintrag ${id} fehlt`);
    entry.dispatch("click");
    await settle();
  }
  const activity = () => FakeEventSource.all.filter(s => s.url === "/api/telegram/events" && !s.closed).at(-1)!;

  test("Akzeptanz: Pille immer sichtbar, auch beim Standard Claude Code", async () => {
    const app = setup({ telegram: telegram(), stored: "topic-443", settings: { engine: { topics: { "topic:-1001:443": "codex" } } } });
    await settle();
    expect(pill(app).hidden).toBe(false);
    expect(pill(app).textContent).toBe("Codex");
    expect(pill(app).attributes["data-engine"]).toBe("codex");
    expect(pill(app).attributes.title).toBe("Codex antwortet.");
    await openConversation(app, "topic-12");
    expect(app.elements["agent-name"].textContent).toBe("Critic");
    expect(pill(app).hidden).toBe(false);
    expect(pill(app).textContent).toBe("Claude Code");
    expect(pill(app).textContent).toBe("Claude Code");
  });

  test("Akzeptanz: Standard nicht Claude: Pille überall, auch mit Claude Code als Ausnahme", async () => {
    const app = setup({ telegram: telegram(), stored: "dm", settings: { engine: { default: "codex", topics: { "topic:-1001:12": "claude" } } } });
    await settle();
    expect(pill(app).textContent).toBe("Codex");
    await openConversation(app, "topic-12");
    expect(pill(app).hidden).toBe(false);
    expect(pill(app).textContent).toBe("Claude Code");
  });

  test("OpenCode (Issue #129): Pille im Topic mit /motor opencode, andere Topics Claude Code; Standard OpenCode überall", async () => {
    const app = setup({ telegram: telegram(), stored: "topic-443", settings: { engine: { topics: { "topic:-1001:443": "opencode" } } } });
    await settle();
    expect(pill(app).hidden).toBe(false);
    expect(pill(app).textContent).toBe("OpenCode");
    expect(pill(app).attributes["data-engine"]).toBe("opencode");
    expect(pill(app).attributes.title).toBe("OpenCode antwortet.");
    await openConversation(app, "topic-12");
    expect(pill(app).hidden).toBe(false);
    expect(pill(app).textContent).toBe("Claude Code");
    const standard = setup({ telegram: telegram(), stored: "dm", settings: { engine: { default: "opencode" } } });
    await settle();
    expect(pill(standard).textContent).toBe("OpenCode");
  });

  test("Server ohne Motor-Angaben: Claude Code als bisheriger Standard", async () => {
    const app = setup({ telegram: telegram(), stored: "topic-443", noEngineInfo: true, settings: { engine: { default: "codex" } } });
    await settle();
    expect(pill(app).hidden).toBe(false);
    expect(pill(app).textContent).toBe("Claude Code");
  });

  test("/motor aus einem anderen Kanal, Standard und „Auf Standard\": SSE engine wechselt die Pille ohne Neuladen", async () => {
    const app = setup({ telegram: telegram(), stored: "dm" });
    await settle();
    expect(pill(app).hidden).toBe(false);
    expect(pill(app).textContent).toBe("Claude Code");
    // /motor codex in Telegram schreibt die Ausnahme, der Server meldet engine
    app.server.settings.engine = { topics: { "dm:7": "codex" } };
    activity().emit("engine", { data: "{}" });
    await settle();
    expect(pill(app).textContent).toBe("Codex");
    expect(app.reloads()).toBe(0);
    // Standard auf der Einstellungsseite auf Codex: die Ausnahme ist dann kein Unterschied, Pille bleibt (Standard nicht Claude)
    app.server.settings.engine = { default: "codex", topics: { "dm:7": "codex" } };
    activity().emit("engine", { data: "{}" });
    await settle();
    expect(pill(app).textContent).toBe("Codex");
    // „Auf Standard" und Standard zurück auf Claude Code
    app.server.settings.engine = {};
    activity().emit("engine", { data: "{}" });
    await settle();
    expect(pill(app).hidden).toBe(false);
    expect(pill(app).textContent).toBe("Claude Code");
  });

  test("frische Vorschau nach engine, fehlende Vorschau verwirft den alten Zustand", async () => {
    const app = setup({ telegram: telegram(), stored: "dm" });
    await settle();
    app.server.telegram.dm.engineStage = { engine: "codex", label: "Codex", model: "gpt-6-astra", role: "backup" };
    activity().emit("engine", { data: "{}" });
    await settle();
    expect(pill(app).textContent).toBe("Codex · springt ein");
    expect(pill(app).attributes["data-engine"]).toBe("codex");
    expect(app.elements["engine-status"].textContent).toBe("Codex springt ein.");
    expect(pill(app).attributes.title).toBe(app.elements["engine-status"].textContent);
    delete app.server.telegram.dm.engineStage;
    activity().emit("engine", { data: "{}" });
    await settle();
    expect(pill(app).textContent).toBe("Claude Code");
    expect(pill(app).attributes["data-engine"]).toBe("claude");
    expect(pill(app).attributes.title).toBe("Claude Code antwortet.");
    expect(app.reloads()).toBe(0);
  });

  test("nach Verbindungsunterbrechung gleicht der Sammelstrom die Liste ab, auch die Pille", async () => {
    const app = setup({ telegram: telegram(), stored: "topic-443" });
    await settle();
    const source = activity();
    source.emit("open");
    await settle();
    expect(pill(app).hidden).toBe(false);
    expect(pill(app).textContent).toBe("Claude Code");
    // Während der Lücke: /motor codex, das Ereignis ging verloren
    app.server.settings.engine = { topics: { "topic:-1001:443": "codex" } };
    source.emit("open");
    await settle();
    expect(pill(app).textContent).toBe("Codex");
  });
});

describe("Kopfzeile: Motor-Pille im reinen Web-Gespräch, ohne Direktchat und Topics (Issue #126)", () => {
  const pill = (app: ReturnType<typeof setup>) => app.elements["engine-name"];
  const activity = () => FakeEventSource.all.filter(s => s.url === "/api/telegram/events" && !s.closed).at(-1);
  const web = [{ id: "w-1", agent: "general", title: "Notizen" }];

  test("/motor, Standard, „Auf Standard\" und Wiederverbinden wechseln die Pille ohne Neuladen", async () => {
    const app = setup({ web, stored: "w-1" });
    await settle();
    expect(app.elements["chat-title"].textContent).toBe("Notizen");
    expect(pill(app).hidden).toBe(false);
    expect(pill(app).textContent).toBe("Claude Code");
    // Sammelstrom offen, obwohl es kein Telegram-Gespräch gibt
    const source = activity();
    expect(source).toBeDefined();
    source!.emit("open");
    await settle();
    // /motor codex im Web-Gespräch schreibt die Ausnahme web:w-1, der Server meldet engine
    app.server.settings.engine = { topics: { "web:w-1": "codex" } };
    source!.emit("engine", { data: "{}" });
    await settle();
    expect(pill(app).hidden).toBe(false);
    expect(pill(app).textContent).toBe("Codex");
    // „Auf Standard" auf der Einstellungsseite
    app.server.settings.engine = {};
    source!.emit("engine", { data: "{}" });
    await settle();
    expect(pill(app).hidden).toBe(false);
    expect(pill(app).textContent).toBe("Claude Code");
    // Standard auf der Einstellungsseite auf Codex
    app.server.settings.engine = { default: "codex" };
    source!.emit("engine", { data: "{}" });
    await settle();
    expect(pill(app).textContent).toBe("Codex");
    // Verbindung weg, während der Lücke Standard zurück auf Claude Code: Wiederverbinden gleicht ab
    app.server.settings.engine = {};
    source!.emit("error");
    const pending = [...app.timers.values()];
    app.timers.clear();
    for (const fn of pending) fn();
    await settle();
    const again = activity();
    expect(again).toBeDefined();
    expect(again).not.toBe(source);
    again!.emit("open");
    await settle();
    expect(pill(app).hidden).toBe(false);
    expect(pill(app).textContent).toBe("Claude Code");
    expect(app.reloads()).toBe(0);
  });
});

function emptyEngineTools(): EngineToolsResponse {
  return {
    inventory: { mcp: [], skills: [], notes: "none", state: "ok" },
    gaps: { mcp: [], skills: [], hints: [], notes: false, plugins: 0, fixed: [] },
  };
}

describe("Statusseite: Werkzeug-Hilfen (Issue #667)", () => {
  const { engineToolsSummary: summary, engineToolsDetails: details, toolText } = modelHelpers;

  test("Bestand ohne Lücken, Einzahl und Mehrzahl; Claude Code ist der Maßstab", () => {
    const tools = emptyEngineTools();
    tools.inventory.mcp = [{ name: "dateien", origin: "tybo" }, { name: "suche", origin: "engine" }];
    tools.inventory.skills = [{ name: "gruss", origin: "tybo" }];
    tools.inventory.notes = "passed";
    expect(summary("codex", tools)).toBe("2 MCP-Server, 1 Skill, Notizen");
    expect(summary("claude", tools)).toBe("2 MCP-Server, 1 Skill, Notizen · Maßstab");
    tools.inventory.skills.push({ name: "plan", origin: "engine" });
    expect(summary("codex", tools)).toBe("2 MCP-Server, 2 Skills, Notizen");
    expect(details("codex", tools).slice(0, 3)).toEqual([
      { label: "MCP-Server", items: [{ name: "dateien", text: "von tybo" }, { name: "suche", text: "im Motor" }] },
      { label: "Skills", items: [{ name: "gruss", text: "von tybo" }, { name: "plan", text: "im Motor" }] },
      { label: "Notizen", items: [{ text: "von tybo" }] },
    ]);
  });

  test("leer, null, unbekannt und älterer Server sind verschiedene Zustände", () => {
    const tools = emptyEngineTools();
    expect(summary("codex", tools)).toBe("keine eingerichtet");
    expect(details("codex", tools)).toEqual([]);
    expect(summary("claude", tools)).toBe("keine eingerichtet · Maßstab");
    for (const engine of ["claude", "codex"]) {
      expect(summary(engine, null)).toBe("nicht vollständig ermittelbar");
      expect(details(engine, null)).toEqual([]);
      expect(summary(engine, undefined)).toBeNull();
      expect(details(engine, undefined)).toEqual([]);
    }
    tools.inventory.state = "unknown";
    expect(summary("codex", tools)).toBe("nicht vollständig ermittelbar");
    tools.inventory.mcp.push({ name: "dateien", origin: "engine" });
    expect(summary("codex", tools)).toBe("1 MCP-Server · nicht vollständig ermittelbar");
  });

  test("Bestand mit allen Arten von Lücken und Hinweisen: Namen und text unverändert", () => {
    const tools = emptyEngineTools();
    tools.inventory.skills.push({ name: "gruss", origin: "tybo" });
    tools.gaps.mcp = [{ name: "unzulaessig-a123", reason: "invalid_name", text: "Genau der Satz des Servers." }];
    tools.gaps.skills = [{ name: "plan", reason: "head", text: "Ein anderer Satz, unverändert." }];
    tools.gaps.hints = [{ name: "dienst", reason: "unsupported_source", text: "Der Hinweis des Servers." }];
    tools.gaps.notes = true;
    tools.gaps.plugins = 2;
    tools.gaps.fixed = [{ id: "connectors", text: "Der feste Satz des Servers." }];
    const before = JSON.stringify(tools);
    expect(summary("codex", tools)).toBe("1 Skill · Fehlt: 1 MCP-Server, 1 Skill, Notizen, Konnektoren des Claude-Kontos · 1 Hinweis");
    expect(details("codex", tools)).toEqual([
      { label: "Skills", items: [{ name: "gruss", text: "von tybo" }] },
      { label: "Notizen", items: [{ text: "keine vorhanden" }] },
      { label: "Fehlende MCP-Server", items: [{ name: "unzulaessig-a123", text: tools.gaps.mcp[0].text }] },
      { label: "Fehlende Skills", items: [{ name: "plan", text: tools.gaps.skills[0].text }] },
      { label: "Hinweise", items: [{ name: "dienst", text: tools.gaps.hints[0].text }] },
      { label: "", items: [{ text: MOTOR_TOOL_TEXT.notesMissing }] },
      { label: "", items: [{ text: "Plugins von Claude Code: 2" }] },
      { label: "Weitere Lücken", items: [{ text: tools.gaps.fixed[0].text }] },
    ]);
    expect(JSON.stringify(tools)).toBe(before);
    expect(summary("claude", tools)).toBe("1 Skill · Maßstab");
    expect(details("claude", tools).flatMap((g: any) => g.items).map((i: any) => i.text)).not.toContain(tools.gaps.fixed[0].text);
  });

  test("feste Lücken: unbekannte Kennungen zählen, ungültige Einträge werden übergangen", () => {
    const tools: any = emptyEngineTools();
    tools.gaps.fixed = [
      { id: "connectors", text: "Wörtlicher Grund." },
      { id: "neu", text: "Neuer Grund vom Server." },
      { id: "hooks" }, "plugins", null, { id: "builtin", text: 7 },
    ];
    expect(summary("codex", tools)).toBe("keine eingerichtet · Fehlt: Konnektoren des Claude-Kontos, 1 weitere Lücke");
    expect(details("codex", tools).at(-1)).toEqual({ label: "Weitere Lücken", items: [{ text: "Wörtlicher Grund." }, { text: "Neuer Grund vom Server." }] });
    tools.gaps.fixed.push({ id: "constructor", text: "Weiterer neuer Grund." });
    expect(summary("codex", tools)).toContain("2 weitere Lücken");
    tools.gaps.fixed = ["plugins", { id: "hooks" }];
    expect(summary("codex", tools)).toBe("keine eingerichtet");
    expect(details("codex", tools)).toEqual([]);
  });

  test("Notizen nur bei self/passed im Bestand, Pluginzahl auch unbekannt; fremde Werte bleiben verborgen", () => {
    const tools: any = emptyEngineTools();
    tools.inventory.mcp = [{ name: "dateien", origin: "engine", secret: SECRET }, { name: "verborgen", origin: SECRET }];
    tools.gaps.plugins = null;
    tools.secret = tools.inventory.secret = tools.gaps.secret = SECRET;
    for (const notes of ["self", "passed", "none", "off", SECRET]) {
      tools.inventory.notes = notes;
      expect(summary("codex", tools)).toBe("1 MCP-Server" + (["self", "passed"].includes(notes) ? ", Notizen" : ""));
      const rows = details("codex", tools);
      expect(rows.flatMap((g: any) => g.items).map((i: any) => i.text)).toContain(MOTOR_TOOL_TEXT.pluginsUnknown);
      expect(JSON.stringify(rows)).not.toContain(SECRET);
      expect(JSON.stringify(rows)).not.toContain("verborgen");
    }
  });

  test("Kurzbezeichnungen und feste Sätze bleiben gleich wie im Chat und Prüfbericht", () => {
    for (const id of TOOL_GAP_IDS) expect(toolText.fixedShort[id]).toBe(FIXED_SHORT[id]);
    expect(toolText.notesMissing).toBe(MOTOR_TOOL_TEXT.notesMissing);
    expect(toolText.pluginsUnknown).toBe(MOTOR_TOOL_TEXT.pluginsUnknown);
  });

  test("Demo: Notizen-Lücken, Hinweise und Pluginzahlen werden nicht verschwiegen", () => {
    for (const entry of DEMO_STATUS_ENGINES) {
      const text = summary(entry.engine, entry.tools);
      if (entry.engine === "claude") expect(text).toBe("2 MCP-Server, 1 Skill, Notizen · Maßstab");
      else if (entry.engine === "agy") {
        const lines = details(entry.engine, entry.tools).flatMap((g: any) => g.items).map((i: any) => i.text);
        expect(lines).toContain("Version für Skills nicht geprüft");
        expect(lines).not.toContain("Plugins von Claude Code: 2");
      }
      else {
        if (entry.engine !== "codex") expect(text).toContain("Fehlt: 1 MCP-Server, Notizen");
        else expect(text).toContain("1 Hinweis");
        expect(details(entry.engine, entry.tools).flatMap((g: any) => g.items).map((i: any) => i.text)).toContain("Plugins von Claude Code: 2");
      }
    }
  });
});

describe("Statusseite: Werkzeug-Anzeige (Issue #667)", () => {
  test("eine zweite Zeile und ein Aufklapper je Demo-Motor im selben li; Agenten bleiben unverändert", async () => {
    const app = await openStatus({ status: statusBody({ engines: DEMO_STATUS_ENGINES }) });
    const list = app.byClass("settings-status-engines")[0];
    expect(list.children).toHaveLength(5);
    expect(app.texts("settings-key-name", list)).toEqual(["Claude Code", "Codex", "OpenCode", "Anthropic API", "Google Antigravity"]);
    expect(app.texts("settings-engine-tools-label", list)).toEqual(Array(5).fill("Werkzeuge"));
    for (const [i, entry] of DEMO_STATUS_ENGINES.entries()) {
      const li = list.children[i];
      expect(app.texts("settings-engine-tools-summary", li)).toEqual([modelHelpers.engineToolsSummary(entry.engine, entry.tools)]);
      const details = app.byClass("settings-engine-details", li)[0];
      expect(details.tagName).toBe("DETAILS");
      expect(details.open).toBe(false);
      expect(details.children[0].tagName).toBe("SUMMARY");
      expect(details.children[0].textContent).toBe("Einzelheiten");
      expect(details.children[0].attributes["data-focus-key"]).toBe("engine-tools:" + entry.engine);
      for (const gap of [...entry.tools!.gaps.mcp, ...entry.tools!.gaps.hints, ...entry.tools!.gaps.skills]) {
        expect(app.texts("settings-engine-tool-name", details)).toContain(gap.name);
        expect(app.texts("settings-engine-tool-text", details)).toContain(gap.text);
      }
      const fixed = entry.tools!.gaps.fixed;
      if (fixed.length) expect(app.texts("settings-engine-tool-text", details).slice(-fixed.length)).toEqual(fixed.map(gap => gap.text));
    }
    tabButton(app, "agenten").dispatch("click");
    await settle();
    expect(app.byClass("settings-status-engines")).toHaveLength(0);
    expect(app.byClass("settings-engine-tools")).toHaveLength(0);
  });

  test("Doku-Link nutzt das Repo aus BRAND, HEAD und einen abgesicherten neuen Tab", async () => {
    const app = await openStatus({ status: statusBody({ engines: DEMO_STATUS_ENGINES }) });
    app.window.TYBO_BRAND = { ...TYBO_BRAND, repo: "beispiel/fork" };
    app.click("status-refresh");
    await settle();
    const note = app.byClass("settings-engine-tools-note")[0];
    expect(note.children[0].textContent).toBe(`Ein Ersatzmotor bekommt von ${TYBO_BRAND.name} die Werkzeuge, die sich übertragen lassen. Was fehlt, steht mit Grund dabei. `);
    const link = note.children[1];
    expect(link.tagName).toBe("A");
    expect(link.textContent).toBe("Werkzeuge im Ersatzmotor");
    expect(link.attributes).toEqual({
      href: "https://github.com/beispiel/fork/blob/HEAD/docs/erweiterungen.md#werkzeuge-im-ersatzmotor",
      target: "_blank", rel: "noopener noreferrer",
    });
  });

  test("erneutes Laden hält Aufklapper und Fokus je Motor; Schließen wird ebenso gemerkt", async () => {
    const app = await openStatus({ status: statusBody({ engines: DEMO_STATUS_ENGINES }) });
    const detailsFor = (engine: string) => app.all().find(n => n.attributes["data-engine"] === engine)!.children.at(-1)!;
    const codex = detailsFor("codex");
    codex.open = true;
    codex.dispatch("toggle");
    app.document.activeElement = app.byKey("engine-tools:codex");
    app.document.querySelector = (selector: string) => app.byKey(selector.match(/data-focus-key="([^"]+)"/)?.[1] ?? "");
    const before = statusRequests(app);
    app.click("status-refresh");
    await settle();
    expect(statusRequests(app)).toBe(before + 1);
    expect(detailsFor("codex")).not.toBe(codex);
    expect(detailsFor("codex").open).toBe(true);
    expect(detailsFor("claude").open).toBe(false);
    expect(app.byKey("engine-tools:codex")!.focused).toBeGreaterThan(0);
    // Ein verzögertes toggle des entfernten Elements überschreibt nichts.
    codex.isConnected = false;
    codex.open = false;
    codex.dispatch("toggle");
    app.click("status-refresh");
    await settle();
    expect(detailsFor("codex").open).toBe(true);
    detailsFor("codex").open = false;
    detailsFor("codex").dispatch("toggle");
    app.click("status-refresh");
    await settle();
    expect(detailsFor("codex").open).toBe(false);
  });

  test("ältere Antwort ohne tools bleibt wie bisher; null, unbekannt und leer ohne leeren Aufklapper", async () => {
    const engine = { engine: "codex", label: "Codex", installed: true, loggedIn: true };
    const app = await openStatus({ status: statusBody({ engines: [engine] }) });
    const legacyRow = app.byClass("settings-engines")[0].children[0];
    expect(legacyRow.children.map(n => n.className)).toEqual(["settings-key-name", "settings-key-state"]);
    expect(legacyRow.className).toBe("");
    expect(app.byClass("settings-engine-tools")).toHaveLength(0);
    expect(app.byClass("settings-engine-details")).toHaveLength(0);
    expect(app.byClass("settings-engine-tools-note")).toHaveLength(0);
    const unknown = emptyEngineTools();
    unknown.inventory.state = "unknown";
    for (const [tools, text] of [[null, "nicht vollständig ermittelbar"], [unknown, "nicht vollständig ermittelbar"], [emptyEngineTools(), "keine eingerichtet"]]) {
      app.server.status = statusBody({ engines: [{ ...engine, tools }] });
      app.click("status-refresh");
      await settle();
      expect(app.texts("settings-engine-tools-summary")).toEqual([text]);
      expect(app.byClass("settings-engine-details")).toHaveLength(0);
    }
  });

  test("auch HTML-artige Namen und Gründe sind nur Text; zusätzliche Antwortfelder bleiben verborgen", async () => {
    const tools: any = emptyEngineTools();
    tools.inventory.mcp = [{ name: "<img src=x>", origin: "tybo", address: SECRET }];
    tools.gaps.skills = [{ name: "<skill>", text: "<b>Wörtlicher Grund</b>", reason: SECRET, value: SECRET }];
    tools.gaps.fixed = [{ id: "connectors", text: "<script>nur Text</script>", secret: SECRET }, "hooks", { id: "plugins" }];
    tools.extra = tools.inventory.extra = tools.gaps.extra = SECRET;
    const app = await openStatus({ status: statusBody({ engines: [{ engine: "codex", tools }] }) });
    expect(app.texts("settings-engine-tool-name")).toEqual(["<img src=x>", "<skill>"]);
    expect(app.texts("settings-engine-tool-text")).toContain("<b>Wörtlicher Grund</b>");
    expect(app.texts("settings-engine-tool-text").at(-1)).toBe("<script>nur Text</script>");
    expect(app.all().map(n => n.textContent).join(" ")).not.toContain(SECRET);
    expect(htmlWrites).toEqual([]);
  });
});

describe("Statusseite: Motoren (Issue #126)", () => {
  test("Akzeptanz: „nicht angemeldet\" aus einer checkEngine-Attrappe über die echte Status-API", async () => {
    const { createBotStatus } = await import("../src/web/bot-status");
    const { createStatusApi } = await import("../src/web/status");
    const { CODEX_NOT_LOGGED_IN } = await import("../src/lib/engines/check");
    const port = createBotStatus({}, {
      gitHead: async () => "abc1234",
      readPackageJson: () => '{"version":"2.12.0"}',
      detectSupervisor: async () => "launchd",
      listSessions: async () => [],
      toolParity: () => { throw new Error("Werkzeuge nicht ermittelbar"); },
      inspectEngine: async id =>
        id === "codex"
          ? { engine: "codex", checked: true, installed: true, loggedIn: false, version: "0.155.1", message: CODEX_NOT_LOGGED_IN }
          : id === "opencode"
            ? { engine: "opencode", checked: true, installed: true, loggedIn: true, version: "1.18.33" }
            : id === "api"
              ? { engine: "api", checked: true, installed: true, loggedIn: false, message: "ANTHROPIC_API_KEY fehlt" }
              : id === "agy"
                ? { engine: "agy", checked: true, installed: false, loggedIn: false, message: "agy ließ sich nicht prüfen" }
              : { engine: "claude", checked: true, installed: true, loggedIn: true, version: "2.1.281" },
    });
    const body = (await createStatusApi(port, () => {}).get()).body;
    const app = await openStatus({ status: statusBody({ engines: body.engines }) });
    const section = app.all().find(n => n.attributes["aria-labelledby"] === "settings-g-title-engines")!;
    expect(app.texts("settings-label", section)).toEqual(["Motoren"]);
    expect(app.texts("settings-key-name", section)).toEqual(["Claude Code", "Codex", "OpenCode", "Anthropic API", "Google Antigravity"]);
    expect(app.texts("settings-key-state", section)).toEqual([
      "angemeldet, Version 2.1.281",
      "nicht angemeldet: codex login im Terminal (Version 0.155.1)",
      "angemeldet, Version 1.18.33",
      "nicht angemeldet: ANTHROPIC_API_KEY in der .env setzen",
      "nicht bereit; Anmeldeart unbekannt: Google Antigravity ist nicht bereit; Status nicht prüfbar.",
    ]);
    const items = app.byClass("settings-engines", section)[0].children;
    expect(items.map((li: any) => li.attributes["data-set"])).toEqual(["true", "false", "true", "false", "false"]);
    expect(app.texts("settings-engine-tools-summary", section)).toEqual(Array(5).fill("nicht vollständig ermittelbar"));
    expect(app.byClass("settings-engine-details", section)).toHaveLength(0);
  });

  test("nicht installiert, Anmeldung nicht feststellbar; ohne Angabe „unbekannt\"", async () => {
    const app = await openStatus({
      status: statusBody({
        engines: [
          { engine: "claude", label: "Claude Code", installed: true, loggedIn: null, version: "2.1.281" },
          { engine: "codex", label: "Codex", installed: false, loggedIn: false },
        ],
      }),
    });
    const section = app.all().find(n => n.attributes["aria-labelledby"] === "settings-g-title-engines")!;
    expect(app.texts("settings-key-state", section)).toEqual(["installiert, Version 2.1.281; Anmeldung nicht feststellbar", "nicht installiert"]);
    const old = await openStatus({ status: statusBody({ engines: null }) });
    const s = old.all().find(n => n.attributes["aria-labelledby"] === "settings-g-title-engines")!;
    expect(old.texts("actions-hint", s)).toEqual(["unbekannt"]);
  });
});

// --- Reiter „Sprechen" (Issue #248) --------------------------------------------

describe("Reiter „Sprechen\"", () => {
  const optionsOf = (app: ReturnType<typeof setup>, id: string) =>
    app.select(id).children.map((o: Node) => ({ value: o.attributes["value"] ?? (o as any).value, text: o.textContent, disabled: !!o.disabled }));

  test("Auswahl mit Standard, Automatisch und allen Anbietern; nicht verfügbare ausgegraut mit Grund; Status", async () => {
    const app = setup({ hash: "#/einstellungen/sprechen" });
    await settle();
    expect(app.requests("GET", "/api/voice")).toHaveLength(1);
    expect(app.elements["settings-panel"].attributes["aria-labelledby"]).toBe("settings-tab-sprechen");
    expect(optionsOf(app, "settings-g-speech-stt").map(o => o.text)).toEqual([
      "Standard (Gemini, .env)",
      "Automatisch",
      "Parakeet (nicht verfügbar: nicht installiert)",
      "whisper.cpp",
      "ElevenLabs (nicht verfügbar: ELEVENLABS_API_KEY fehlt)",
      "Gemini",
    ]);
    expect(optionsOf(app, "settings-g-speech-stt").map(o => o.disabled)).toEqual([false, false, true, false, true, false]);
    expect(optionsOf(app, "settings-g-speech-tts").map(o => o.text)[0]).toBe("Standard (Automatisch, Voreinstellung)");
    expect(optionsOf(app, "settings-g-speech-language").map(o => o.text)).toEqual(["Standard (Automatisch, Voreinstellung)", "Automatisch", "Deutsch", "Englisch"]);
    const hints = app.texts("actions-hint").join("\n");
    expect(hints).toContain("Sprechmodus bereit: Hören mit whisper.cpp, Sprechen mit Browser-Stimme.");
    // Standard beim Hören ist Gemini aus der .env: Cloud-Hinweis
    expect(hints).toContain("Cloud: Audio geht an Gemini.");
    expect(hints).toContain("Automatisch: im Sprechmodus die Browser-Stimme.");
  });

  test("Automatisch speichert auto ausdrücklich, Standard entfernt den Wert; Status wird neu geladen", async () => {
    const app = setup({ hash: "#/einstellungen/sprechen" });
    await settle();
    app.choose("settings-g-speech-stt", "auto");
    await settle();
    expect(app.texts("actions-hint").join("\n")).toContain("Scheitert einer, übernimmt der nächste");
    app.click("save:section-speech");
    await settle();
    expect(app.requests("PATCH", "/api/settings").map(r => r.body)).toEqual([{ speech: { stt: "auto" } }]);
    expect(app.server.settings.speech).toEqual({ stt: "auto" });
    expect(app.requests("GET", "/api/voice")).toHaveLength(2);
    // Neu laden: gespeicherter Wert steht in der Auswahl
    const again = setup({ hash: "#/einstellungen/sprechen", settings: app.server.settings });
    await settle();
    expect(again.select("settings-g-speech-stt").value).toBe("auto");
    again.choose("settings-g-speech-stt", " standard");
    await settle();
    again.click("save:section-speech");
    await settle();
    expect(again.requests("PATCH", "/api/settings").map(r => r.body)).toEqual([{ speech: { stt: null } }]);
    expect(again.server.settings.speech).toBeUndefined();
  });

  test("gespeicherter, nicht verfügbarer Anbieter bleibt ausgegraut und sichtbar; er und die fremde Sprache werden nicht überschrieben", async () => {
    const app = setup({ hash: "#/einstellungen/sprechen", settings: { speech: { stt: "parakeet", language: "fr" } } });
    await settle();
    const stt = optionsOf(app, "settings-g-speech-stt");
    expect(app.select("settings-g-speech-stt").value).toBe("parakeet");
    expect(stt.find(o => o.value === "parakeet")).toEqual({ value: "parakeet", text: "Parakeet (nicht verfügbar: nicht installiert)", disabled: true });
    expect(stt.map(o => o.disabled)).toEqual([false, false, true, false, true, false]);
    expect(app.select("settings-g-speech-language").value).toBe("fr");
    expect(optionsOf(app, "settings-g-speech-language").map(o => o.text)).toContain("fr");
    expect(app.texts("actions-error")).toContain("Nicht verfügbar: nicht installiert.");
    expect(app.texts("actions-hint").join("\n")).toContain("Sprechmodus nicht bereit: Hören: Parakeet ist nicht verfügbar (nicht installiert).");
    app.choose("settings-g-speech-tts", "gemini");
    await settle();
    expect(app.texts("actions-hint").join("\n")).toContain("Cloud: Text geht an Gemini.");
    app.click("save:section-speech");
    await settle();
    expect(app.requests("PATCH", "/api/settings").map(r => r.body)).toEqual([{ speech: { tts: "gemini" } }]);
    expect(app.server.settings.speech).toEqual({ stt: "parakeet", language: "fr", tts: "gemini" });
    // Nach dem Speichern weiter gewählt und ausgegraut
    expect(app.select("settings-g-speech-stt").value).toBe("parakeet");
    expect(optionsOf(app, "settings-g-speech-stt").find(o => o.value === "parakeet")!.disabled).toBe(true);
  });

  test("Browser-Stimme: Hinweis auf die Server-Stimmen in Telegram", async () => {
    const app = setup({ hash: "#/einstellungen/sprechen", settings: { speech: { tts: "browser" } } });
    await settle();
    const hints = app.texts("actions-hint").join("\n");
    expect(hints).toContain("Telegram-Sprachantworten nutzen weiter die Server-Stimmen.");
    expect(hints).toContain("Lokal.");
  });
});

// --- Reiter „Sprechen": Telefonhörer auf diesem Gerät (Issue #258) ---------------

describe("Reiter „Sprechen\": Telefonhörer auf diesem Gerät", () => {
  const section = (app: ReturnType<typeof setup>) =>
    app.all().find(n => n.tagName === "SECTION" && n.attributes["aria-labelledby"] === "settings-g-title-call-device");

  test("eigener Abschnitt nach dem Sprechmodus: „Ins Wort fallen“ per Stimme und Antippen / nur Antippen, nur in localStorage", async () => {
    const app = setup({ hash: "#/einstellungen/sprechen", speech: true, call: true });
    await settle();
    const s = section(app)!;
    expect(s).toBeDefined();
    expect(app.texts("settings-label", s)).toEqual(["Telefonhörer auf diesem Gerät", "Ins Wort fallen"]);
    const sections = app.all().filter(n => n.tagName === "SECTION").map(n => n.attributes["aria-labelledby"]);
    expect(sections.indexOf("settings-g-title-call-device")).toBeGreaterThan(sections.indexOf("settings-g-title-speech-device"));
    expect(app.byKey("call-device-barge:voice")!.attributes["aria-checked"]).toBe("true");
    app.click("call-device-barge:tap");
    await settle();
    expect(JSON.parse(app.store["tybo-call-device"]!)).toEqual({ bargeIn: "tap", hintSeen: false, iosHintSeen: false });
    expect(app.byKey("call-device-barge:tap")!.attributes["aria-checked"]).toBe("true");
    // Getrennt vom Sprechmodus und nie an den Server
    expect(app.store["tybo-speech-device"]).toBeUndefined();
    expect(app.requests("PATCH")).toEqual([]);
    expect(app.requests("POST")).toEqual([]);
  });

  test("ohne modes.call im Status (oder ohne call.js) kein Abschnitt", async () => {
    const app = setup({ hash: "#/einstellungen/sprechen", speech: true });
    await settle();
    expect(section(app)).toBeUndefined();
  });
});

// --- Reiter „Sprechen": Sprechmodus auf diesem Gerät (Issue #250) ---------------

describe("Reiter „Sprechen\": Sprechmodus auf diesem Gerät", () => {
  const DEVICE_KEY = "tybo-speech-device";
  const section = (app: ReturnType<typeof setup>) =>
    app.all().find(n => n.tagName === "SECTION" && n.attributes["aria-labelledby"] === "settings-g-title-speech-device");

  test("eigener Abschnitt unter „Hören und Sprechen“: Pause, Stimme, Tempo, Probe, Kopfhörer", async () => {
    const app = setup({ hash: "#/einstellungen/sprechen", speech: true });
    await settle();
    const s = section(app)!;
    expect(s).toBeDefined();
    expect(app.texts("settings-label", s)).toEqual([
      "Sprechmodus auf diesem Gerät",
      "Pause bis zum Senden",
      "Stimme",
      "Tempo",
      "Mit Kopfhörer: per Stimme unterbrechen",
    ]);
    // Nach dem globalen Formular, nicht darin
    const sections = app.all().filter(n => n.tagName === "SECTION").map(n => n.attributes["aria-labelledby"]);
    expect(sections.indexOf("settings-g-title-speech-device")).toBeGreaterThan(sections.indexOf("settings-g-title-speech"));
    const hints = app.texts("actions-hint", s).join("\n");
    expect(hints).toContain("Gilt nur für diesen Browser auf diesem Gerät und wird nur hier gespeichert.");
    expect(hints).toContain("Nur mit Kopfhörer sinnvoll");
    expect(hints).toContain("Ob ein Kopfhörer steckt, wird nicht geprüft.");
    expect(app.byKey("speech-device-pause:normal")!.attributes["aria-checked"]).toBe("true");
    expect(app.byKey("speech-device-headphones:off")!.attributes["aria-checked"]).toBe("true");
    expect(app.byKey("speech-device:probe")!.textContent).toBe("Probe");
    // Ohne speech.js gibt es den Abschnitt nicht
    const plain = setup({ hash: "#/einstellungen/sprechen" });
    await settle();
    expect(section(plain)).toBeUndefined();
  });

  test("Änderungen landen nur in localStorage, nie in PATCH /api/settings", async () => {
    const app = setup({ hash: "#/einstellungen/sprechen", speech: true });
    await settle();
    app.click("speech-device-pause:long");
    app.choose("speech-device-rate", "1.2");
    app.choose("speech-device-voice", "Anna");
    app.click("speech-device-headphones:on");
    await settle();
    expect(JSON.parse(app.store[DEVICE_KEY]!)).toEqual({ pause: "long", voice: "Anna", rate: 1.2, headphones: true });
    expect(app.byKey("speech-device-pause:long")!.attributes["aria-checked"]).toBe("true");
    expect(app.byKey("speech-device-headphones:on")!.attributes["aria-checked"]).toBe("true");
    expect(app.requests("PATCH")).toEqual([]);
    expect(app.requests("POST")).toEqual([]);
    expect(app.requests("PUT")).toEqual([]);
    // Das globale Formular gilt nicht als geändert: kein „Speichern" nötig
    expect(app.server.settings.speech).toBeUndefined();

    // Umgekehrt: das globale Speichern nimmt nichts vom Gerät mit und lässt es unberührt
    app.choose("settings-g-speech-stt", "whisper-cpp");
    app.click("save:section-speech");
    await settle();
    expect(app.requests("PATCH", "/api/settings").map(r => r.body)).toEqual([{ speech: { stt: "whisper-cpp" } }]);
    expect(JSON.stringify(app.server.settings)).not.toMatch(/pause|headphones|voice|rate/);
    expect(JSON.parse(app.store[DEVICE_KEY]!)).toEqual({ pause: "long", voice: "Anna", rate: 1.2, headphones: true });
  });

  test("„Probe“ spricht einen Satz mit gewählter Stimme und Tempo", async () => {
    const app = setup({ hash: "#/einstellungen/sprechen", speech: true });
    await settle();
    app.choose("speech-device-rate", "0.9");
    app.click("speech-device:probe");
    const spoken = app.speechFakes!.synth.spoken;
    expect(spoken).toHaveLength(1);
    expect(spoken[0]!.text).toBe("So klingt die Stimme für den Sprechmodus.");
    expect(spoken[0]!.rate).toBe(0.9);
    expect(spoken[0]!.voice.voiceURI).toBe("Anna");
    expect(spoken[0]!.lang).toBe("de-DE");
  });

  test("Stimmen, die später eintreffen (voiceschanged), füllen die Liste", async () => {
    const app = setup({ hash: "#/einstellungen/sprechen", speech: true });
    const synth = app.speechFakes!.synth;
    synth.voices = [];
    await settle();
    const options = () => app.select("speech-device-voice").children.map((o: Node) => o.textContent);
    expect(options()).toEqual(["Vorauswahl des Browsers"]);
    expect(app.select("speech-device-voice").disabled).toBe(true);
    synth.voices = [
      { voiceURI: "Online", name: "Online", lang: "de-DE", localService: false },
      { voiceURI: "Anna", name: "Anna", lang: "de-DE", localService: true },
    ];
    for (const fn of synth.listeners["voiceschanged"] ?? []) fn();
    await settle();
    expect(options()).toEqual(["Vorauswahl: Anna (de-DE)", "Anna (de-DE)", "Online (de-DE, online)"]);
    expect(app.select("speech-device-voice").disabled).toBe(false);
  });

  test("der Sprechmodus-Status wird nach dem Schließen der Einstellungen neu geholt; das Öffnen der Einstellungen legt auf", async () => {
    const telegram = { dm: null, topics: [{ id: "topic-443", title: "Recherche", agent: "research", lastActivity: recently(5) }] };
    const app = setup({ speech: true, telegram, stored: "topic-443" });
    await settle();
    // Beim Laden der App einmal
    expect(app.requests("GET", "/api/voice")).toHaveLength(1);
    expect(app.elements["talk"].hidden).toBe(false);
    app.elements["talk"].dispatch("click");
    await settle();
    expect(app.elements["talk-state"].textContent).toBe("Hört zu");
    const tracks = app.speechFakes!.mic.streams.flatMap(s => s.tracks);
    expect(tracks.every(t => !t.stopped)).toBe(true);

    await reopenSettings(app);
    // Kein offenes Mikrofon hinter den Einstellungen
    expect(tracks.every(t => t.stopped)).toBe(true);
    expect(app.elements["talk-panel"].hidden).toBe(true);
    const before = app.requests("GET", "/api/voice").length;
    await closeSettings(app);
    expect(app.requests("GET", "/api/voice")).toHaveLength(before + 1);
  });
});

// --- Reiter „Sprechen": Modell für gesprochene Fragen (Issue #249) --------------

describe("Reiter „Sprechen\": Modell für gesprochene Fragen", () => {
  const optionsOf = (app: ReturnType<typeof setup>, id: string) =>
    app.select(id).children.map((o: Node) => ({ value: o.attributes["value"] ?? (o as any).value, text: o.textContent }));
  const speechPatches = (app: ReturnType<typeof setup>) => app.requests("PATCH", "/api/settings").map(r => r.body);
  const MODELS = {
    claude: { models: CLAUDE, custom: true },
    openrouter: { models: [] },
    ollama: { models: [] },
    opencode: { models: ["openrouter/anthropic/claude-haiku-4.5", "anthropic/claude-sonnet-5"] },
  };

  test("Feld mit den Modellen aus der Modell-Liste (Claude und OpenCode), Standard „Wie das Gespräch\", Effort mit Standard medium", async () => {
    const app = setup({ hash: "#/einstellungen/sprechen", models: MODELS });
    await settle();
    expect(optionsOf(app, "settings-g-speech-model")).toEqual([
      { value: " standard", text: "Wie das Gespräch" },
      ...CLAUDE.map(id => ({ value: id, text: id })),
      { value: "openrouter/anthropic/claude-haiku-4.5", text: "openrouter/anthropic/claude-haiku-4.5" },
      { value: "anthropic/claude-sonnet-5", text: "anthropic/claude-sonnet-5" },
      { value: " eigenes", text: "Eigenes Modell …" },
    ]);
    expect(app.select("settings-g-speech-model").value).toBe(" standard");
    expect(optionsOf(app, "settings-g-speech-effort")).toEqual([
      { value: " standard", text: "Standard (medium)" },
      { value: "low", text: "low" },
      { value: "medium", text: "medium" },
      { value: "high", text: "high" },
      { value: "xhigh", text: "xhigh" },
    ]);
    const hints = app.texts("actions-hint").join("\n");
    expect(hints).toContain("Getippte Nachrichten im selben Gespräch laufen weiter mit dem Modell des Gesprächs.");
    expect(hints).toContain("Gilt nur zusammen mit einem eigenen Modell und nur bei Claude Code.");
    expect(app.texts("settings-label")).toContain("Modell für gesprochene Fragen");
  });

  test("Modell und Effort speichern nur diese Felder; „Wie das Gespräch\" entfernt das Modell wieder", async () => {
    const app = setup({ hash: "#/einstellungen/sprechen", models: MODELS, settings: { speech: { stt: "parakeet" } } });
    await settle();
    app.choose("settings-g-speech-model", "claude-haiku-5-5");
    await settle();
    app.choose("settings-g-speech-effort", "low");
    await settle();
    app.click("save:section-speech");
    await settle();
    expect(speechPatches(app)).toEqual([{ speech: { model: "claude-haiku-5-5", effort: "low" } }]);
    expect(app.server.settings.speech).toEqual({ stt: "parakeet", model: "claude-haiku-5-5", effort: "low" });

    const again = setup({ hash: "#/einstellungen/sprechen", models: MODELS, settings: app.server.settings });
    await settle();
    expect(again.select("settings-g-speech-model").value).toBe("claude-haiku-5-5");
    expect(again.select("settings-g-speech-effort").value).toBe("low");
    again.choose("settings-g-speech-model", " standard");
    await settle();
    again.choose("settings-g-speech-effort", " standard");
    await settle();
    again.click("save:section-speech");
    await settle();
    expect(speechPatches(again)).toEqual([{ speech: { model: null, effort: null } }]);
    expect(again.server.settings.speech).toEqual({ stt: "parakeet" });
  });

  test("eigenes Modell (etwa für Codex, das keine Liste hat) frei eingeben; ein gespeichertes fremdes Modell bleibt stehen", async () => {
    const app = setup({ hash: "#/einstellungen/sprechen", models: MODELS });
    await settle();
    app.choose("settings-g-speech-model", " eigenes");
    await settle();
    const custom = app.select("settings-g-speech-model-custom");
    custom.value = "  gpt-5.6-sol-mini  ";
    custom.dispatch("input");
    app.click("save:section-speech");
    await settle();
    expect(speechPatches(app)).toEqual([{ speech: { model: "gpt-5.6-sol-mini" } }]);

    const again = setup({ hash: "#/einstellungen/sprechen", models: MODELS, settings: app.server.settings });
    await settle();
    expect(again.select("settings-g-speech-model").value).toBe(" eigenes");
    expect(again.select("settings-g-speech-model-custom").value).toBe("gpt-5.6-sol-mini");
    // Ein anderes Feld speichern überschreibt das Modell nicht
    again.choose("settings-g-speech-tts", "gemini");
    await settle();
    again.click("save:section-speech");
    await settle();
    expect(speechPatches(again)).toEqual([{ speech: { tts: "gemini" } }]);
    expect(again.server.settings.speech).toEqual({ model: "gpt-5.6-sol-mini", tts: "gemini" });
  });

  test("eigenes Modell ohne Eingabe: Hinweis, nichts wird gesendet", async () => {
    const app = setup({ hash: "#/einstellungen/sprechen", models: MODELS });
    await settle();
    app.choose("settings-g-speech-model", " eigenes");
    await settle();
    app.click("save:section-speech");
    await settle();
    expect(speechPatches(app)).toEqual([]);
    expect(app.texts("actions-error").join("\n")).toContain("Bitte einen Modellnamen eingeben.");
  });
});

// --- Reiter „Sprechen": Abschnitt „Telefonhörer" (Issue #260) --------------------

describe("Reiter „Sprechen\": Telefonhörer", () => {
  const WAYS = [
    { id: "api", model: "claude:claude-sonnet-5-5", claudeVia: "api", label: "Claude Sonnet 5.5 über deinen API-Schlüssel", ready: false, reason: "VOICE_ANTHROPIC_API_KEY fehlt (claudeVia api ist eingestellt)", expectation: "x", billing: null },
    { id: "cli", model: "claude:claude-sonnet-5-5", claudeVia: "cli", label: "Claude Sonnet 5.5 über dein Claude-Abo", ready: true, expectation: "erster Satz nach rund 1,5 Sekunden, bei Überlegfragen bis 5 Sekunden", billing: "subscription" },
    { id: "openrouter", model: "openrouter:anthropic/claude-sonnet-5.5", label: "OpenRouter: anthropic/claude-sonnet-5.5", ready: false, reason: "OPENROUTER_API_KEY fehlt", expectation: "x", billing: null },
    { id: "ollama", model: "ollama:qwen3:8b", label: "Ollama: qwen3:8b", ready: true, expectation: "zäh", billing: "local" },
  ];
  const READY = {
    ready: true,
    model: "claude-sonnet-5-5",
    via: "cli",
    expectation: "erster Satz nach rund 1,5 Sekunden, bei Überlegfragen bis 5 Sekunden (Messung vom 30.09.2026 auf einem Mac mit Apple M4)",
    stt: { id: "parakeet", local: true, warm: true },
    tts: { id: "browser", where: "browser", stream: false },
    billing: "subscription",
    setting: "auto",
    ways: WAYS,
    probe: true,
  };
  const NOT_READY = {
    ready: false,
    reason: "Hören: kein lokaler Erkenner; Kein Weg für den Telefonhörer bereit: kein VOICE_ANTHROPIC_API_KEY; Claude Code ist nicht angemeldet; kein OPENROUTER_API_KEY",
    model: null,
    via: null,
    expectation: "kein Telefonhörer: es ist kein passender Weg eingerichtet",
    stt: { id: null, local: false, warm: false },
    tts: { id: "browser", where: "browser", stream: false },
    billing: null,
    setting: "auto",
    ways: WAYS.map(w => ({ ...w, ready: false, reason: w.reason ?? "nicht bereit" })),
    probe: true,
  };
  const section = (app: ReturnType<typeof setup>) => app.all().find(n => n.tagName === "SECTION" && n.attributes["aria-labelledby"] === "settings-g-title-call")!;
  const optionsOf = (app: ReturnType<typeof setup>, id: string) => app.select(id).children.map((o: Node) => ({ value: o.value, text: o.textContent, disabled: !!o.disabled }));

  test("bereit: Weg, Erwartung, Abo-Hinweis, Browser-Stimme, Wege zur Auswahl mit Klartext", async () => {
    const app = setup({ hash: "#/einstellungen/sprechen", callStatus: READY });
    await settle();
    const s = section(app);
    expect(s).toBeDefined();
    const hints = app.texts("actions-hint", s).join("\n");
    expect(app.texts("settings-call-status", s)).toEqual(["Telefonhörer bereit: Claude Sonnet 5.5 über dein Claude-Abo."]);
    expect(hints).toContain("Erwartung: erster Satz nach rund 1,5 Sekunden, bei Überlegfragen bis 5 Sekunden (Messung vom 30.09.2026 auf einem Mac mit Apple M4).");
    expect(hints).toContain("Zählt gegen die Limits deines Abos.");
    expect(hints).toContain("Ins Wort fallen per Stimme geht nur mit einer Stimme vom Server.");
    expect(hints).toContain("Kein Advanced Voice Mode");
    expect(optionsOf(app, "settings-call-model")).toEqual([
      { value: "default", text: "Standard (automatisch)", disabled: false },
      { value: "auto", text: "Automatisch", disabled: false },
      { value: "api", text: "Claude Sonnet 5.5 über deinen API-Schlüssel (nicht bereit)", disabled: true },
      { value: "cli", text: "Claude Sonnet 5.5 über dein Claude-Abo", disabled: false },
      { value: "openrouter", text: "OpenRouter: anthropic/claude-sonnet-5.5 (nicht bereit)", disabled: true },
      { value: "ollama", text: "Ollama: qwen3:8b", disabled: false },
      { value: "custom", text: "Eigenes Modell …", disabled: false },
    ]);
    // Nicht bereite Wege mit Grund
    expect(app.texts("settings-call-way", s)).toEqual([
      "Claude Sonnet 5.5 über deinen API-Schlüssel: VOICE_ANTHROPIC_API_KEY fehlt (claudeVia api ist eingestellt)",
      "OpenRouter: anthropic/claude-sonnet-5.5: OPENROUTER_API_KEY fehlt",
    ]);
    expect(app.select("settings-call-model").value).toBe("default");
    expect(app.requests("PATCH")).toEqual([]);
  });

  test("nicht bereit: Grund und nächster Schritt, keine Probe", async () => {
    const app = setup({ hash: "#/einstellungen/sprechen", callStatus: NOT_READY });
    await settle();
    const s = section(app);
    expect(app.texts("settings-call-status", s)[0]).toStartWith("Telefonhörer nicht bereit: Hören: kein lokaler Erkenner;");
    const hints = app.texts("actions-hint", s).join("\n");
    expect(hints).toContain("Kein lokaler Erkenner eingerichtet (Parakeet oder whisper.cpp).");
    expect(hints).toContain("Kein Modellweg bereit.");
    expect(app.texts("settings-call-next", s)).toEqual(["Nächster Schritt: im Terminal tybo setup sprache ausführen."]);
    expect(app.byKey("call-probe")!.disabled).toBe(true);
  });

  test("ohne sicheren Kontext: Hinweis auf tybo setup zugang", async () => {
    const app = setup({ hash: "#/einstellungen/sprechen", callStatus: READY });
    app.window.isSecureContext = false;
    await settle();
    app.click("call-probe");
    await settle();
    const s = section(app);
    expect(app.texts("settings-call-insecure", s)).toEqual(["Dieses Gerät erreicht tybo nicht über einen sicheren Zugang (HTTPS oder localhost). Ohne ihn gibt der Browser das Mikrofon nicht frei."]);
    expect(app.texts("actions-hint", s)).toContain("Nächster Schritt: im Terminal tybo setup zugang ausführen.");
  });

  test("Weg wählen speichert model und claudeVia; Automatisch speichert auto; Standard entfernt beides", async () => {
    const app = setup({ hash: "#/einstellungen/sprechen", callStatus: READY, settings: { speech: { stt: "parakeet" } } });
    await settle();
    app.choose("settings-call-model", "cli");
    await settle();
    app.click("save:call");
    await settle();
    expect(app.server.settings.speech).toEqual({ stt: "parakeet", call: { model: "claude:claude-sonnet-5-5", claudeVia: "cli" } });
    expect(app.select("settings-call-model").value).toBe("cli");
    // Nach dem Speichern wird der Status neu geholt (neuer Weg, neue Erwartung)
    expect(app.requests("GET", "/api/voice").length).toBeGreaterThanOrEqual(2);
    app.choose("settings-call-model", "auto");
    await settle();
    app.click("save:call");
    await settle();
    expect(app.server.settings.speech).toEqual({ stt: "parakeet", call: { model: "auto" } });
    expect(app.select("settings-call-model").value).toBe("auto");
    app.choose("settings-call-model", "default");
    await settle();
    app.click("save:call");
    await settle();
    expect(app.server.settings.speech).toEqual({ stt: "parakeet" });
    expect(app.requests("PATCH", "/api/settings").map(r => r.body)).toEqual([
      { speech: { call: { model: "claude:claude-sonnet-5-5", claudeVia: "cli" } } },
      { speech: { call: { model: "auto", claudeVia: null } } },
      { speech: { call: { model: null } } },
    ]);
  });

  test("freies Feld: nur im Format <claude|openrouter|ollama>:<modell>", async () => {
    const app = setup({ hash: "#/einstellungen/sprechen", callStatus: READY });
    await settle();
    app.choose("settings-call-model", "custom");
    await settle();
    const input = app.select("settings-call-custom");
    input.value = "gpt-5";
    input.dispatch("input");
    await settle();
    app.click("save:call");
    await settle();
    expect(app.texts("actions-error", section(app))).toContain("Bitte im Format claude:<modell>, openrouter:<modell> oder ollama:<modell> eingeben.");
    expect(app.requests("PATCH")).toEqual([]);
    const again = app.select("settings-call-custom");
    again.value = "openrouter:mistralai/mistral-medium-3.1";
    again.dispatch("input");
    await settle();
    app.click("save:call");
    await settle();
    expect(app.server.settings.speech).toEqual({ call: { model: "openrouter:mistralai/mistral-medium-3.1" } });
    // Gespeichertes eigenes Modell bleibt beim Neuladen als eigenes stehen
    expect(app.select("settings-call-model").value).toBe("custom");
    expect(app.select("settings-call-custom").value).toBe("openrouter:mistralai/mistral-medium-3.1");
  });

  test("Probe: Median und Spanne mit Einordnung; 429 als Meldung", async () => {
    const app = setup({
      hash: "#/einstellungen/sprechen",
      callStatus: READY,
      probe: n =>
        n <= 1
          ? { status: 200, body: { probe: { ok: true, medianMs: 1300, minMs: 1100, maxMs: 1600, measured: 3, count: 3, rating: "fluessig", text: "Antwort beginnt nach 1,3 s (3 Proben: 1,1 bis 1,6 s), flüssig", model: "claude-sonnet-5-5", via: "cli" } } }
          : { status: 429, body: { error: "Höchstens drei Proben in zehn Minuten. Bitte etwas warten.", reason: "zu-viele" } },
    });
    await settle();
    app.click("call-probe");
    await settle();
    const s = section(app);
    expect(app.texts("settings-status", s)).toContain("Antwort beginnt nach 1,3 s (3 Proben: 1,1 bis 1,6 s), flüssig.");
    app.click("call-probe");
    await settle();
    expect(app.texts("actions-error", section(app))).toContain("Höchstens drei Proben in zehn Minuten. Bitte etwas warten.");
    expect(app.requests("POST", "/api/voice/call/probe")).toHaveLength(2);
  });

  test("Probe ohne Messwert: Grund statt Einordnung", async () => {
    const app = setup({ hash: "#/einstellungen/sprechen", callStatus: READY, probe: () => ({ status: 200, body: { probe: { ok: false, reason: "Keine Probe kam an (api)" } } }) });
    await settle();
    app.click("call-probe");
    await settle();
    const s = section(app);
    expect(app.texts("actions-error", s)).toContain("Keine Probe kam an (api)");
    expect(app.texts("settings-status", s).join("")).not.toContain("flüssig");
  });

  // --- Stimme des Telefonhörers (Issue #276) ---
  const TTS_OPTIONS = [
    { id: "auto", label: "Automatisch", available: true },
    { id: "pocket", label: "Pocket TTS (Kyutai)", available: true },
    { id: "piper", label: "Piper", available: false, reason: "nicht eingerichtet" },
    { id: "elevenlabs", label: "ElevenLabs", available: true },
    { id: "browser", label: "Browser-Stimme", available: true },
  ];
  const MODELS = [
    { id: "eleven_v3_conversational", label: "v3 Conversational (am natürlichsten)" },
    { id: "eleven_flash_v2_5", label: "Flash v2.5 (am schnellsten)" },
    { id: "eleven_turbo_v2_5", label: "Turbo v2.5" },
    { id: "eleven_multilingual_v2", label: "Multilingual v2 (am langsamsten)" },
  ];
  const withTts = (tts: any) => ({ ...READY, tts: { setting: "auto", options: TTS_OPTIONS, models: MODELS, ...tts }, voiceProbe: true });

  test("Stimme: Auswahl mit Verfügbarkeit, ElevenLabs mit Kosten-, Daten- und Rückfallhinweis, speichern und neu laden", async () => {
    const status = withTts({ id: "pocket", where: "server", stream: true });
    const app = setup({ hash: "#/einstellungen/sprechen", callStatus: status, settings: { speech: { tts: "pocket" } } });
    await settle();
    expect(optionsOf(app, "settings-call-tts")).toEqual([
      { value: "auto", text: "Automatisch", disabled: false },
      { value: "pocket", text: "Pocket TTS (Kyutai)", disabled: false },
      { value: "piper", text: "Piper (nicht wählbar)", disabled: true },
      { value: "elevenlabs", text: "ElevenLabs", disabled: false },
      { value: "browser", text: "Browser-Stimme", disabled: false },
    ]);
    expect(app.select("settings-call-tts").value).toBe("auto");
    expect(app.texts("settings-call-tts-why", section(app))).toEqual(["Piper: nicht eingerichtet"]);
    app.choose("settings-call-tts", "elevenlabs");
    await settle();
    const hints = app.texts("settings-call-eleven", section(app));
    expect(hints).toEqual([
      "Kosten: ElevenLabs zieht für jedes gesprochene Zeichen Guthaben von deinem ElevenLabs-Konto ab.",
      "Datenschutz: Jeder Antwortsatz geht als Text an ElevenLabs.",
      "Der Schlüssel bleibt ELEVENLABS_API_KEY unter „Schlüssel“, nie in den Einstellungen.",
      "Ist ElevenLabs nicht erreichbar, spricht der Satz mit Pocket TTS weiter, nach zwei Fehlern in Folge bis zum Auflegen.",
    ]);
    expect(optionsOf(app, "settings-call-voice-model").map(o => o.value)).toEqual(["", "eleven_v3_conversational", "eleven_flash_v2_5", "eleven_turbo_v2_5", "eleven_multilingual_v2"]);
    const input = app.select("settings-call-voice");
    input.value = "../böse";
    input.dispatch("input");
    await settle();
    app.click("save:call");
    await settle();
    expect(app.texts("actions-error", section(app))).toContain("Die Stimmen-Kennung besteht nur aus Buchstaben, Ziffern, _ und -.");
    expect(app.requests("PATCH")).toEqual([]);
    const again = app.select("settings-call-voice");
    again.value = "anrufStimme";
    again.dispatch("input");
    app.choose("settings-call-voice-model", "eleven_turbo_v2_5");
    await settle();
    app.click("save:call");
    await settle();
    expect(app.requests("PATCH", "/api/settings").map(r => r.body)).toEqual([{ speech: { call: { tts: "elevenlabs", elevenlabsVoice: "anrufStimme", elevenlabsModel: "eleven_turbo_v2_5" } } }]);
    expect(app.server.settings.speech).toEqual({ tts: "pocket", call: { tts: "elevenlabs", elevenlabsVoice: "anrufStimme", elevenlabsModel: "eleven_turbo_v2_5" } });
    // Nach dem Speichern steht der gespeicherte Stand im Formular
    expect(app.select("settings-call-tts").value).toBe("elevenlabs");
    expect(app.select("settings-call-voice").value).toBe("anrufStimme");
    expect(app.select("settings-call-voice-model").value).toBe("eleven_turbo_v2_5");
    // Zurück auf Automatisch entfernt alle drei Felder
    app.choose("settings-call-tts", "auto");
    await settle();
    app.click("save:call");
    await settle();
    expect(app.requests("PATCH", "/api/settings").map(r => r.body)[1]).toEqual({ speech: { call: { tts: null } } });
  });

  test("ElevenLabs ohne Schlüssel nicht wählbar, mit Grund; ohne Pocket der Hinweis auf die Browser-Stimme", async () => {
    const options = TTS_OPTIONS.map(o => (o.id === "elevenlabs" ? { ...o, available: false, reason: "ELEVENLABS_API_KEY fehlt" } : o.id === "pocket" ? { ...o, available: false, reason: "nicht eingerichtet" } : o));
    const app = setup({ hash: "#/einstellungen/sprechen", callStatus: withTts({ id: "browser", where: "browser", stream: false, options }) });
    await settle();
    expect(optionsOf(app, "settings-call-tts").find(o => o.value === "elevenlabs")).toEqual({ value: "elevenlabs", text: "ElevenLabs (nicht wählbar)", disabled: true });
    expect(app.texts("settings-call-tts-why", section(app))).toContain("ElevenLabs: ELEVENLABS_API_KEY fehlt");
    // Schon gespeichertes elevenlabs bleibt wählbar sichtbar, mit dem Grund vom Server
    const kept = setup({
      hash: "#/einstellungen/sprechen",
      settings: { speech: { call: { tts: "elevenlabs" } } },
      callStatus: withTts({ id: "browser", where: "browser", stream: false, options, setting: "elevenlabs", reason: "ElevenLabs ist nicht wählbar (ELEVENLABS_API_KEY fehlt), es spricht der Browser" }),
    });
    await settle();
    expect(kept.select("settings-call-tts").value).toBe("elevenlabs");
    expect(kept.texts("settings-call-tts-reason", section(kept))).toEqual(["ElevenLabs ist nicht wählbar (ELEVENLABS_API_KEY fehlt), es spricht der Browser."]);
    expect(kept.texts("settings-call-eleven", section(kept))).toContain("Ist ElevenLabs nicht erreichbar, spricht die Browser-Stimme den Satz (Pocket TTS ist nicht eingerichtet).");
    // Browser-Stimme: keine Hörprobe
    expect(kept.byKey("call-listen")!.disabled).toBe(true);
  });

  test("Hörprobe: holt den Ton, zeigt die Wiedergabe mit Name der Stimme; Fehler als Meldung", async () => {
    const app = setup({
      hash: "#/einstellungen/sprechen",
      settings: { speech: { call: { tts: "elevenlabs" } } },
      callStatus: withTts({ id: "elevenlabs", where: "server", stream: true, setting: "elevenlabs", voice: "abc", voiceName: "Testa", model: "eleven_flash_v2_5", fallback: "pocket" }),
      voiceProbe: n => (n <= 1 ? new Response(new Uint8Array([82, 73, 70, 70]), { headers: { "content-type": "audio/wav" } }) : Response.json({ error: "Höchstens sechs Hörproben in zehn Minuten. Bitte etwas warten.", reason: "zu-viele" }, { status: 429 })),
    });
    await settle();
    expect(app.texts("settings-call-voice-now", section(app))[0]).toContain("Sprechen: elevenlabs (Testa).");
    app.click("call-listen");
    await settle();
    const audio = app.all().find(n => n.tagName === "AUDIO" && String(n.className).includes("settings-call-listen-audio"));
    expect(audio).toBeDefined();
    expect(audio!.attributes.src).toBe("blob:hoerprobe");
    app.click("call-listen");
    await settle();
    expect(app.texts("actions-error", section(app))).toContain("Höchstens sechs Hörproben in zehn Minuten. Bitte etwas warten.");
    expect(app.requests("POST", "/api/voice/call/voice-probe")).toHaveLength(2);
  });

  // --- Erkenner des Telefonhörers (Issue #279) ---
  const STT_OPTIONS = [
    { id: "auto", label: "Automatisch", available: true },
    { id: "parakeet", label: "Parakeet", available: true },
    { id: "whisper-cpp", label: "whisper.cpp", available: false, reason: "Modelldatei fehlt" },
    { id: "elevenlabs", label: "ElevenLabs Scribe", available: true },
  ];
  const withStt = (stt: any, tts: any = { id: "pocket", where: "server", stream: true }) => ({ ...withTts(tts), stt: { id: "parakeet", local: true, warm: true, setting: "auto", options: STT_OPTIONS, ...stt } });

  test("Erkennen im Gespräch: Auswahl mit Verfügbarkeit, Scribe mit Daten-, Kosten- und Rückfallhinweis, speichern und zurück auf Automatisch", async () => {
    const app = setup({ hash: "#/einstellungen/sprechen", callStatus: withStt({}), settings: { speech: { stt: "parakeet" } } });
    await settle();
    expect(optionsOf(app, "settings-call-stt")).toEqual([
      { value: "auto", text: "Automatisch", disabled: false },
      { value: "parakeet", text: "Parakeet", disabled: false },
      { value: "whisper-cpp", text: "whisper.cpp (nicht wählbar)", disabled: true },
      { value: "elevenlabs", text: "ElevenLabs Scribe", disabled: false },
    ]);
    expect(app.select("settings-call-stt").value).toBe("auto");
    expect(app.texts("settings-call-stt-why", section(app))).toEqual(["whisper.cpp: Modelldatei fehlt"]);
    expect(app.texts("settings-call-scribe", section(app))).toEqual([]);
    app.choose("settings-call-stt", "elevenlabs");
    await settle();
    expect(app.texts("settings-call-scribe", section(app))).toEqual([
      "Datenschutz: Jede Äußerung im Gespräch geht als Aufnahme an ElevenLabs.",
      "Kosten: ElevenLabs berechnet die Erkennung nach Länge der Aufnahme und zieht dafür Guthaben von deinem ElevenLabs-Konto ab.",
      "Der Schlüssel bleibt ELEVENLABS_API_KEY unter „Schlüssel“, nie in den Einstellungen.",
      "Ist ElevenLabs Scribe nicht erreichbar, erkennt Parakeet dieselbe Äußerung, nach zwei Fehlern in Folge bis zum Auflegen.",
    ]);
    app.click("save:call");
    await settle();
    expect(app.requests("PATCH", "/api/settings").map(r => r.body)).toEqual([{ speech: { call: { stt: "elevenlabs" } } }]);
    expect(app.server.settings.speech).toEqual({ stt: "parakeet", call: { stt: "elevenlabs" } });
    expect(app.select("settings-call-stt").value).toBe("elevenlabs");
    app.choose("settings-call-stt", "auto");
    await settle();
    app.click("save:call");
    await settle();
    expect(app.requests("PATCH", "/api/settings").map(r => r.body)[1]).toEqual({ speech: { call: { stt: null } } });
  });

  test("Scribe ohne Schlüssel nicht wählbar, mit Grund; gespeicherte Wahl zeigt, wer erkennt; ohne Parakeet kein Rückfall", async () => {
    const noKey = STT_OPTIONS.map(o => (o.id === "elevenlabs" ? { ...o, available: false, reason: "ELEVENLABS_API_KEY fehlt" } : o));
    const app = setup({ hash: "#/einstellungen/sprechen", callStatus: withStt({ options: noKey }) });
    await settle();
    expect(optionsOf(app, "settings-call-stt").find(o => o.value === "elevenlabs")).toEqual({ value: "elevenlabs", text: "ElevenLabs Scribe (nicht wählbar)", disabled: true });
    expect(app.texts("settings-call-stt-why", section(app))).toContain("ElevenLabs Scribe: ELEVENLABS_API_KEY fehlt");
    const kept = setup({
      hash: "#/einstellungen/sprechen",
      settings: { speech: { call: { stt: "elevenlabs" } } },
      callStatus: withStt({ options: noKey.map(o => (o.id === "parakeet" ? { ...o, available: false, reason: "nicht eingerichtet" } : o)), id: "whisper-cpp", setting: "elevenlabs", reason: "ElevenLabs Scribe ist nicht wählbar (ELEVENLABS_API_KEY fehlt), es erkennt whisper.cpp" }),
    });
    await settle();
    expect(kept.select("settings-call-stt").value).toBe("elevenlabs");
    expect(kept.texts("settings-call-stt-reason", section(kept))).toEqual(["ElevenLabs Scribe ist nicht wählbar (ELEVENLABS_API_KEY fehlt), es erkennt whisper.cpp."]);
    expect(kept.texts("settings-call-scribe", section(kept))).toContain("Ist ElevenLabs Scribe nicht erreichbar, gibt es keinen Rückfall (Parakeet ist nicht eingerichtet): tybo bittet dann, es noch einmal zu sagen.");
  });

  test("Stand nennt Scribe mit Rückfall; ohne Erkenner-Auswahl vom Server kein Feld", async () => {
    const app = setup({ hash: "#/einstellungen/sprechen", settings: { speech: { call: { stt: "elevenlabs" } } }, callStatus: withStt({ id: "elevenlabs", local: false, setting: "elevenlabs", fallback: "parakeet" }) });
    await settle();
    expect(app.texts("settings-call-voice-now", section(app))[0]).toStartWith("Hören: ElevenLabs Scribe, Rückfall parakeet, Sprechen: pocket.");
    const old = setup({ hash: "#/einstellungen/sprechen", callStatus: withTts({ id: "pocket", where: "server", stream: true }) });
    await settle();
    expect(old.byKey("call-stt")).toBeUndefined();
  });

  test("ohne modes.call kein Abschnitt", async () => {
    const app = setup({ hash: "#/einstellungen/sprechen" });
    await settle();
    expect(section(app)).toBeUndefined();
  });
});

// --- Issue #284: Reiter „Routinen" -----------------------------------------------

const routine = (r: Record<string, unknown>) => ({
  kind: "scheduled",
  scheduleText: "täglich 03:30",
  state: "active",
  lastExit: 0,
  logPath: "~/tybo/logs/x.log",
  errorLogPath: null,
  source: "launchd",
  own: true,
  wrapped: false,
  lastRun: null,
  nextRun: null,
  ...r,
});

function routinesBody(overrides: Record<string, unknown> = {}) {
  return {
    available: true,
    source: "launchd",
    routines: [
      routine({ id: "ai.tybo.health-check", name: "health-check" }),
      routine({ id: "com.example.backup", name: "com.example.backup", scheduleText: "werktags 08:00", state: "paused", lastExit: 1, own: false, plist: { geheim: "x" } }),
      routine({ id: "ai.tybo.telegram-relay", name: "telegram-relay", kind: "daemon", scheduleText: "Dauerdienst", state: "running", lastExit: null }),
    ],
    notes: ["Aus config/routines.json nicht gefunden: com.example.fehlt"],
    ...overrides,
  };
}

async function openRoutines(options: Options = {}) {
  const app = setup({ hash: "#/einstellungen/routinen", routines: routinesBody(), ...options });
  await settle();
  return app;
}

const routineRows = (app: ReturnType<typeof setup>) =>
  app.byClass("settings-routines").flatMap(ul => ul.children).map((li: Node) => {
    const [name, meta] = li.children[0].children.map((c: Node) => c.textContent);
    return `${name} | ${meta} | ${li.children[1].textContent}`;
  });

describe("Reiter „Routinen\"", () => {
  test("Aufbewahrung: ohne Änderung unbegrenzt, Speichern der Frist und Rückwechsel", async () => {
    const app = await openRoutines();
    expect(app.select("settings-retention-history").value).toBe("unlimited");
    expect(app.byKey("save:section-retention")!.disabled).toBe(true);
    expect(app.requests("PATCH", "/api/settings")).toEqual([]);
    for (const history of ["90d", "365d", "unlimited"]) {
      app.choose("settings-retention-history", history);
      app.click("save:section-retention"); await settle();
      expect(app.server.settings.retention).toEqual({ history });
      expect(app.texts("settings-status")).toContain("Gespeichert.");
      expect(app.byKey("save:section-retention")!.disabled).toBe(true);
    }
    const hints = app.texts("actions-hint").join(" ");
    expect(hints).toContain("Lokale Web-Gespräche und Sitzungen");
    expect(hints).toContain("auch bei „Unbegrenzt“");
    expect(hints).toContain("--dry-run");
  });

  test.each(["paused", "not-loaded", "unknown", "active"])("Frist gewählt, Wartung %s: zutreffender Hinweis", async state => {
    const app = await openRoutines({ settings: { retention: { history: "90d" } }, routines: routinesBody({ routines: [routine({ id: "ai.tybo.wartung", name: "wartung", state })] }) });
    const warning = app.texts("actions-error").join(" ");
    if (state === "active") expect(warning).not.toContain("Frist wird ohne Wartung nicht angewendet");
    else expect(warning).toContain("Frist wird ohne Wartung nicht angewendet");
    app.server.routinesCode = 500; app.click("routines-refresh"); await settle();
    expect(app.texts("actions-error").join(" ")).toContain("Frist wird ohne Wartung nicht angewendet");
  });

  test("ungültige Einstellungsdatei: Löschen gesperrt und Wahl nicht speicherbar", async () => {
    const app = await openRoutines({ fileInvalid: true, settings: { retention: { history: "90d" } } });
    expect(app.select("settings-retention-history").disabled).toBe(true);
    expect(app.byKey("save:section-retention")!.disabled).toBe(true);
    expect(app.texts("actions-error").join(" ")).toContain("Verlauf und Uploads werden nicht gelöscht");
  });

  test("zeitgesteuerte Routinen als Liste, Dauerdienste eingeklappt", async () => {
    const app = await openRoutines();
    expect(app.requests("GET", "/api/routines")).toHaveLength(1);
    expect(routineRows(app)).toEqual([
      "health-check | täglich 03:30 · letzter Exit: ok · kein Verlauf (nicht eingebunden) | aktiv",
      "com.example.backup | werktags 08:00 · letzter Exit: Fehler (Exit 1) · kein Verlauf (nicht eingebunden) · nächster Lauf: keiner (pausiert) | pausiert",
    ]);
    const toggle = app.byKey("routines-daemons");
    expect(toggle.textContent).toBe("Dauerdienste anzeigen (1)");
    expect(toggle.attributes["aria-expanded"]).toBe("false");
    app.click("routines-daemons");
    await settle();
    expect(app.byKey("routines-daemons").attributes["aria-expanded"]).toBe("true");
    expect(routineRows(app).at(-1)).toBe("telegram-relay | letzter Exit: unbekannt | läuft");
    expect(app.texts("actions-hint")).toContain("Aus config/routines.json nicht gefunden: com.example.fehlt");
    // Nur die angezeigten Felder, nie zusätzliche der Antwort
    const everything = app.all().map(n => `${n.textContent}|${JSON.stringify(n.attributes)}`).join("\n");
    expect(everything).not.toContain("geheim");
    expect(htmlWrites).toEqual([]);
  });

  test("leer und nicht verfügbar als ruhiger Hinweis", async () => {
    const empty = await openRoutines({ routines: routinesBody({ routines: [], notes: [] }) });
    expect(empty.texts("settings-empty")).toContain("Keine Routinen gefunden.");
    expect(empty.byKey("routines-daemons")).toBeUndefined();
    const off = await openRoutines({ routines: { available: false, source: null, routines: [], notes: [] } });
    expect(off.texts("settings-empty")).toContain("Routinen: auf diesem System nicht verfügbar (weder launchd noch systemd noch PM2).");
    expect(off.texts("actions-error")).toEqual([]);
  });

  test("Fehler beim Laden: Meldung und Aktualisieren", async () => {
    const app = setup({ hash: "#/einstellungen/routinen" });
    await settle();
    expect(app.texts("actions-error")).toEqual(["Routinen sind hier nicht eingerichtet."]);
    app.server.routines = routinesBody();
    app.click("routines-refresh");
    await settle();
    expect(app.texts("actions-error")).toEqual([]);
    expect(routineRows(app)).toHaveLength(2);
  });

  test("bei jedem Öffnen des Reiters frisch geladen", async () => {
    const app = await openRoutines();
    const tab = (id: string) => app.elements["settings-tabs"].children.find((t: Node) => t.attributes["id"] === "settings-tab-" + id)!;
    tab("status").dispatch("click");
    await settle();
    tab("routinen").dispatch("click");
    await settle();
    expect(app.requests("GET", "/api/routines")).toHaveLength(2);
  });
});

// --- Issue #288: Knöpfe, Auftragskennung, verlorene Antwort -------------------------

describe("Reiter „Routinen\": Aktionen (Issue #288)", () => {
  const HC = "ai.tybo.health-check";
  const withActions = (state: string, actions: string[]) =>
    routinesBody({ routines: [routine({ id: HC, name: "health-check", state, actions })], notes: [] });

  async function openHealth() {
    const app = await openRoutines({ routines: withActions("active", ["run", "pause"]), routineRuns: { [HC]: { routine: withActions("active", ["run", "pause"]).routines[0], runs: [] } } });
    app.click("routine-" + HC);
    await settle();
    return app;
  }

  test("jeder Auftrag trägt eine eigene Kennung; pause mit confirm", async () => {
    const app = await openHealth();
    app.server.routineAct = (_id, action) => ({ status: 200, body: { status: "done", text: action === "run" ? "▶️ health-check gestartet." : "⏸️ health-check ist pausiert.", routine: null } });
    app.click("routine-act-run");
    await settle();
    app.click("routine-act-pause");
    await settle();
    app.click("routine-act-yes");
    await settle();
    const posts = app.requests("POST", "/api/routines/");
    expect(posts.map(p => p.path)).toEqual([`/api/routines/${HC}/run`, `/api/routines/${HC}/pause`]);
    expect(posts[0].body).toEqual({ request: expect.stringMatching(/^[0-9a-f]{32}$/) });
    expect(posts[1].body).toEqual({ confirm: true, request: expect.stringMatching(/^[0-9a-f]{32}$/) });
    expect(posts[0].body.request).not.toBe(posts[1].body.request);
  });

  test("Antwort geht verloren, nachdem die Aktion lief: Ausgang unbekannt statt „nichts geändert“, Zustand neu geladen, sobald erreichbar", async () => {
    const app = await openHealth();
    app.server.routineAct = () => {
      // Der Server pausiert wirklich, nur die Antwort kommt nicht an; danach ist er kurz weg
      app.server.routines = withActions("paused", ["resume"]);
      app.server.routinesOffline = true;
      return "lost";
    };
    const before = app.requests("GET", "/api/routines").filter(r => r.path === "/api/routines").length;
    app.click("routine-act-pause");
    await settle();
    app.click("routine-act-yes");
    await settle();
    const message = app.texts("actions-error").join("\n");
    expect(message).toContain("ob die Aktion ausgeführt wurde, ist unbekannt");
    expect(message).not.toContain("nichts geändert");
    // Erster Nachlade-Versuch scheitert, der nächste ist geplant
    const gets = () => app.requests("GET", "/api/routines").filter(r => r.path === "/api/routines").length;
    expect(gets()).toBe(before + 1);
    expect(app.byClass("settings-routine-state").map(n => n.textContent)).toEqual(["aktiv"]);
    expect(app.timers.size).toBeGreaterThan(0);
    // Server wieder erreichbar: der geplante Versuch lädt den tatsächlichen Zustand
    app.server.routinesOffline = false;
    const pending = [...app.timers.values()];
    app.timers.clear();
    for (const fn of pending) fn();
    await settle();
    expect(gets()).toBe(before + 2);
    expect(app.byClass("settings-routine-state").map(n => n.textContent)).toEqual(["pausiert"]);
    expect(app.texts("actions-error").join("\n")).toContain("Oben steht der neu gelesene Zustand.");
    // Kein zweiter POST: unbekannter Ausgang wird nie selbst wiederholt
    expect(app.requests("POST", "/api/routines/")).toHaveLength(1);
  });
});

// --- Issue #285: letzter und nächster Lauf, Verlauf per Klick ------------------------

const HOUR_MS = 3_600_000;
const isoAgo = (hours: number) => new Date(Date.now() - hours * HOUR_MS).toISOString();
const run = (hoursAgo: number, seconds: number, exitCode: number, extra: Record<string, unknown> = {}) => ({
  startedAt: isoAgo(hoursAgo),
  endedAt: isoAgo(hoursAgo - seconds / 3600),
  durationMs: seconds * 1000,
  exitCode,
  signal: null,
  tail: [],
  logPath: null,
  ...extra,
});

function wrappedBody() {
  return routinesBody({
    routines: [
      routine({ id: "ai.tybo.health-check", name: "health-check", wrapped: true, lastRun: run(0, 12, 0), nextRun: new Date(Date.now() + 24 * HOUR_MS).toISOString() }),
      routine({ id: "ai.tybo.morning-briefing", name: "morning-briefing", wrapped: true, lastRun: null, nextRun: null }),
      routine({ id: "ai.tybo.watchdog", name: "watchdog", wrapped: true, lastRun: run(1, 3, 1), nextRun: isoAgo(0.5) }),
    ],
    notes: [],
  });
}

const pad2 = (n: number) => String(n).padStart(2, "0");
const clockOf = (iso: string) => {
  const d = new Date(iso);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
};

describe("Reiter „Routinen\": Verlauf (Issue #285)", () => {
  test("Zeile mit letztem und nächstem Lauf; ohne Lauf „noch keiner\"; Hinweis ohne „Verlauf folgt\"", async () => {
    const body = wrappedBody();
    const app = await openRoutines({ routines: body });
    const rows = routineRows(app);
    const health = body.routines[0] as any;
    expect(rows[0]).toMatch(new RegExp(`^health-check \\| täglich 03:30 · letzter Lauf: (heute|gestern) ${clockOf(health.lastRun.startedAt)}, 12 s, ok · nächster Lauf: (morgen|heute) ${clockOf(health.nextRun)} \\| aktiv$`));
    expect(rows[1]).toBe("morning-briefing | täglich 03:30 · letzter Lauf: noch keiner | aktiv");
    expect(rows[2]).toMatch(/^watchdog \| täglich 03:30 · letzter Lauf: (heute|gestern) \d\d:\d\d, 3 s, Fehler \(Exit 1\) · nächster Lauf: fällig seit (heute|gestern) \d\d:\d\d \| aktiv$/);
    const hints = app.texts("actions-hint").join("\n");
    // Issue #288: die Knöpfe sind da, der Hinweis „folgen" ist weg
    expect(hints).not.toContain("folgen");
    expect(app.texts("actions-hint", app.byClass("settings-routines-hints")[0]).join(" ")).not.toContain("Verlauf");
  });

  test("Klick öffnet den Verlauf: Läufe neueste oben, beim Fehler Ausgabe und Log-Pfad; zweiter Klick schließt", async () => {
    const runs = [run(1, 3, 1, { tail: ["Start", "Fehler: kaputt"], logPath: "~/tybo/logs/watchdog.error.log" }), run(2, 4, 0), run(3, 5, 0, { signal: "SIGTERM" })];
    const app = await openRoutines({ routines: wrappedBody(), routineRuns: { "ai.tybo.watchdog": { routine: wrappedBody().routines[2], runs } } });
    const head = app.byKey("routine-ai.tybo.watchdog");
    expect(head.tagName.toLowerCase()).toBe("button");
    expect(head.attributes["aria-expanded"]).toBe("false");
    app.click("routine-ai.tybo.watchdog");
    await settle();
    expect(app.requests("GET", "/api/routines/ai.tybo.watchdog/runs")).toHaveLength(1);
    expect(app.byKey("routine-ai.tybo.watchdog").attributes["aria-expanded"]).toBe("true");
    const items = app.byClass("settings-routine-runs").flatMap(ol => ol.children).map((li: Node) => li.textContent);
    expect(items).toHaveLength(3);
    expect(items[0]).toMatch(/, 3 s, Fehler \(Exit 1\)$/);
    expect(items[1]).toMatch(/, 4 s, ok$/);
    expect(items[2]).toMatch(/, 5 s, abgebrochen \(SIGTERM\)$/);
    expect(app.texts("settings-routine-tail")).toEqual(["Start\nFehler: kaputt"]);
    expect(app.texts("settings-routine-log")).toEqual(["Log: ~/tybo/logs/watchdog.error.log"]);
    app.click("routine-ai.tybo.watchdog");
    await settle();
    expect(app.byClass("settings-routine-history")).toEqual([]);
    expect(app.byKey("routine-ai.tybo.watchdog").attributes["aria-expanded"]).toBe("false");
  });

  test("neuester Lauf ok: keine Ausgabe; leerer Verlauf; Fehler beim Laden", async () => {
    const body = wrappedBody();
    const app = await openRoutines({
      routines: body,
      routineRuns: {
        "ai.tybo.health-check": { routine: body.routines[0], runs: [run(0, 12, 0, { tail: ["alles gut"] }), run(24, 3, 1, { tail: ["alt"] })] },
        "ai.tybo.morning-briefing": { routine: body.routines[1], runs: [] },
      },
    });
    app.click("routine-ai.tybo.health-check");
    await settle();
    expect(app.byClass("settings-routine-runs").flatMap(ol => ol.children)).toHaveLength(2);
    expect(app.byClass("settings-routine-tail")).toEqual([]);
    // Nur eine Routine offen: der Klick auf die nächste schließt die erste
    app.click("routine-ai.tybo.morning-briefing");
    await settle();
    expect(app.byClass("settings-routine-history")).toHaveLength(1);
    expect(app.texts("settings-routine-runs-empty")).toEqual(["Noch kein Lauf festgehalten."]);
    app.server.routineRunsCode["ai.tybo.watchdog"] = 500;
    app.click("routine-ai.tybo.watchdog");
    await settle();
    expect(app.texts("actions-error")).toEqual(["Verlauf der Routine nicht lesbar (Test)."]);
  });

  test("Routine ohne Wrapper: Verlauf sagt „nicht eingebunden\"; Dauerdienste klappen nichts auf", async () => {
    const app = await openRoutines({ routineRuns: { "ai.tybo.health-check": { routine: routinesBody().routines[0], runs: [] } } });
    app.click("routine-ai.tybo.health-check");
    await settle();
    expect(app.texts("actions-hint")).toContain("Verlauf: kein Verlauf (nicht eingebunden).");
    expect(app.texts("settings-routine-runs-empty")).toEqual([]);
    app.click("routines-daemons");
    await settle();
    expect(app.byKey("routine-ai.tybo.telegram-relay")).toBeUndefined();
  });
});

// --- Issue #323: Reiter „Erinnerungen" -----------------------------------------------

const reminder = (r: Record<string, unknown>) => ({
  ref: String(r.id).slice(0, 8),
  dueAt: "2026-10-18T12:00:00.000Z",
  dueText: "18.10. 14:00",
  recurrence: null,
  status: "pending",
  overdue: false,
  place: "Direktchat",
  ...r,
});

const remindersBody = (items: Record<string, unknown>[]) => ({ count: items.length, reminders: items });

const REMINDERS = [
  reminder({ id: "aaaa1111-0000-4000-8000-000000000000", text: "Paket abholen", dueText: "18.10. 11:00", overdue: true }),
  reminder({ id: "bbbb2222-0000-4000-8000-000000000000", text: "Wird verschickt", status: "running" }),
  reminder({ id: "cccc3333-0000-4000-8000-000000000000", text: "Tabletten", recurrence: "täglich 08:05", place: "Topic Reisen", geheim: "x" }),
];

async function openReminders(options: Options = {}) {
  const app = setup({ hash: "#/einstellungen/erinnerungen", reminders: remindersBody(REMINDERS), ...options });
  await settle();
  return app;
}

const reminderRows = (app: ReturnType<typeof setup>) =>
  app.byClass("settings-reminders").flatMap(ul => ul.children).map((li: Node) => {
    const [text, meta] = li.children[0].children.map((c: Node) => c.textContent);
    return `${text} | ${meta}`;
  });

describe("Reiter „Erinnerungen\" (Issue #323)", () => {
  test("unbestätigte Zustellungen als eigener Abschnitt, auch ohne offene; Klartext ohne Knöpfe", async () => {
    const unconfirmed = [{ id: "a", text: "Die Erinnerung von 14:00 kam möglicherweise nicht an: <b>Test</b>",
      place: "Direktchat", reportedText: "18.10. 14:01", stateText: "Nachmeldung zugestellt; ursprüngliche Zustellung bleibt unbestätigt.", lastError: "Intern" }];
    const app = await openReminders({ reminders: { ...remindersBody([]), unconfirmed } });
    expect(app.texts("settings-reminders-empty")).toEqual(["Keine offenen Erinnerungen."]);
    expect(app.texts("settings-label")).toContain("Unbestätigte Zustellungen");
    const rows = app.byClass("settings-reminders-unconfirmed")[0].children;
    expect(rows).toHaveLength(1);
    expect(rows[0].children[0].children.map(n => n.textContent)).toEqual([
      unconfirmed[0].text, "Direktchat · Stand 18.10. 14:01", unconfirmed[0].stateText,
    ]);
    expect(app.byClass("settings-reminders")).toHaveLength(0);
    expect(app.all().filter(n => n.tagName === "BUTTON" && n.textContent === "Absagen")).toHaveLength(0);
    expect(htmlWrites).toEqual([]);
  });

  test("Liste mit Zeit, Text, Ort, Wiederholung, Zustand und Kennung; laufende ohne Absage", async () => {
    const app = await openReminders();
    expect(app.requests("GET", "/api/reminders")).toHaveLength(1);
    expect(reminderRows(app)).toEqual([
      "18.10. 11:00 · Paket abholen | Direktchat · überfällig · Kennung aaaa1111",
      "18.10. 14:00 · Wird verschickt | Direktchat · wird gerade zugestellt · Kennung bbbb2222",
      "18.10. 14:00 · Tabletten | Topic Reisen · täglich 08:05 · Kennung cccc3333",
    ]);
    expect(app.byKey("reminder-aaaa1111-0000-4000-8000-000000000000").disabled).toBe(false);
    expect(app.byKey("reminder-bbbb2222-0000-4000-8000-000000000000").disabled).toBe(true);
    const everything = app.all().map(n => `${n.textContent}|${JSON.stringify(n.attributes)}`).join("\n");
    expect(everything).not.toContain("geheim");
    expect(htmlWrites).toEqual([]);
  });

  test("Leerzustand und Ladefehler mit Aktualisieren", async () => {
    const empty = await openReminders({ reminders: remindersBody([]) });
    expect(empty.texts("settings-empty")).toContain("Keine offenen Erinnerungen.");
    expect(empty.texts("actions-error")).toEqual([]);
    const failed = setup({ hash: "#/einstellungen/erinnerungen" });
    await settle();
    expect(failed.texts("actions-error")).toEqual(["Erinnerungen sind hier nicht eingerichtet."]);
    failed.server.reminders = remindersBody(REMINDERS);
    failed.click("reminders-refresh");
    await settle();
    expect(failed.texts("actions-error")).toEqual([]);
    expect(reminderRows(failed)).toHaveLength(3);
  });

  test("Absagen fragt nach; Abbrechen ändert nichts; Ja sagt ab, bestätigt und lädt neu", async () => {
    const app = await openReminders();
    const calls: string[] = [];
    app.server.reminderCancel = id => {
      calls.push(id);
      app.server.reminders = remindersBody(REMINDERS.filter(r => r.id !== id));
      return { status: 200, body: { cancelled: true, id, text: "Serie abgesagt: Tabletten (täglich 08:05). Es kommen keine weiteren Termine." } };
    };
    const id = "cccc3333-0000-4000-8000-000000000000";
    app.click("reminder-" + id);
    await settle();
    expect(app.texts("actions-question")).toEqual(["„Tabletten“ wirklich absagen?"]);
    expect(app.texts("actions-hint")).toContain("Die ganze Serie endet, es kommen keine weiteren Termine.");
    // Fokus auf „Abbrechen" prüft der Browser-Durchlauf (scripts/web-browser-check.ts)
    app.click("reminder-cancel-no");
    await settle();
    expect(calls).toEqual([]);
    expect(app.texts("actions-question")).toEqual([]);
    app.click("reminder-" + id);
    await settle();
    app.click("reminder-cancel-yes");
    await settle();
    expect(calls).toEqual([id]);
    expect(app.requests("POST", "/api/reminders/" + id + "/cancel")).toHaveLength(1);
    expect(app.texts("settings-status")).toContain("Serie abgesagt: Tabletten (täglich 08:05). Es kommen keine weiteren Termine.");
    expect(app.requests("GET", "/api/reminders")).toHaveLength(2);
    expect(reminderRows(app).map(r => r.split(" | ")[0])).toEqual(["18.10. 11:00 · Paket abholen", "18.10. 14:00 · Wird verschickt"]);
  });

  test("kein falscher Erfolg: 409 zeigt den Grund als Fehler, verlorene Antwort sagt „unbekannt“", async () => {
    const app = await openReminders();
    app.server.reminderCancel = () => ({ status: 409, body: { error: "„Paket abholen“ wird gerade zugestellt und lässt sich jetzt nicht absagen.", status: "sending" } });
    const id = "aaaa1111-0000-4000-8000-000000000000";
    app.click("reminder-" + id);
    await settle();
    app.click("reminder-cancel-yes");
    await settle();
    expect(app.texts("actions-error")).toEqual(["„Paket abholen“ wird gerade zugestellt und lässt sich jetzt nicht absagen."]);
    expect(app.texts("settings-status")).toEqual([]);
    app.server.reminderCancel = () => "lost";
    app.click("reminder-" + id);
    await settle();
    app.click("reminder-cancel-yes");
    await settle();
    expect(app.texts("actions-error")).toEqual(["Keine Antwort vom Server: ob abgesagt wurde, ist unbekannt. Die Liste wird neu geladen."]);
    expect(app.requests("GET", "/api/reminders")).toHaveLength(3);
  });

  test("bei jedem Öffnen des Reiters frisch geladen, alte Meldung weg", async () => {
    const app = await openReminders();
    const tab = (id: string) => app.elements["settings-tabs"].children.find((t: Node) => t.attributes["id"] === "settings-tab-" + id)!;
    tab("status").dispatch("click");
    await settle();
    tab("erinnerungen").dispatch("click");
    await settle();
    expect(app.requests("GET", "/api/reminders")).toHaveLength(2);
  });
});

// Reihenfolge und Modellvorschau im Abschnitt Motor (Issue #673).
describe("Motor bei den Modellen: Reihenfolge und Live-Stand", () => {
  const engines = { ...ENGINE_OPTIONS, engines: [...ENGINE_OPTIONS.engines, { id: "api", label: "Anthropic API" }] };
  const view = () => ({ order: [
    { id: "claude", engine: "claude", state: "blocked", cause: "threshold", window: "weekly_all", blockedUntil: "2026-11-22T15:00:00Z", resetKnown: true },
    { id: "codex", engine: "codex", state: "answering" },
    { id: "claude:opus", engine: "claude", state: "free" },
  ], blocks: [{ engine: "claude", cause: "threshold", window: "weekly_all", percent: 96 }], usage: {}, auto: { enabled: true, threshold: 95, returnBelow: 80 } });
  async function open(options: Options = {}) {
    const app = await openModels({ engineOptions: engines, ...options });
    app.document.querySelector = (selector: string) => app.byKey(selector.match(/data-focus-key="([^"]+)"/)?.[1] ?? "");
    return app;
  }
  const input = (app: Awaited<ReturnType<typeof open>>, key: string, value: string) => {
    const field = app.byKey(key)!; field.value = value; field.dispatch("input");
  };
  const rows = (app: Awaited<ReturnType<typeof open>>) => app.byClass("settings-motor-order")[0].children;

  test("Modell der ersten Stufe folgt dem Motor, auch vor dem Speichern und beim Tippen", async () => {
    const app = await open({ settings: { agents: { general: { model: "opus" } }, defaults: { model: "claude-haiku-5-5" },
      engine: { codex: { model: "codex-eigen" }, opencode: { model: "openrouter/test/eigen" } } } });
    expect(app.byKey("engine-model:0")!.textContent).toBe("opus · Modell des Agenten");
    expect(app.texts("actions-hint")).toContain("Bei Claude Code und Anthropic API gilt das Modell des Agenten. Codex und OpenCode nutzen die Einstellungen des Motors.");
    app.choose("settings-g-engine-default", "codex");
    expect(app.byKey("engine-model:0")!.textContent).toBe("codex-eigen");
    input(app, "g-engine:codexModel", "codex-neu");
    expect(app.byKey("engine-model:0")!.textContent).toBe("codex-neu");
    input(app, "g-engine:codexModel", "");
    expect(app.byKey("engine-model:0")!.textContent).toBe("Standard aus der Codex-Konfiguration");
    app.choose("settings-g-engine-default", "opencode");
    expect(app.byKey("engine-model:0")!.textContent).toBe("openrouter/test/eigen");
    expect(app.byKey("engine-paid:0")!.textContent).toBe("zahlt je Verbrauch");
    input(app, "g-custom:engine.opencodeModel", "openai/eigen");
    expect(app.byKey("engine-model:0")!.textContent).toBe("openai/eigen");
    expect(app.byKey("engine-paid:0")!.textContent).toBe("");
    app.choose("settings-g-engine-opencodeModel", " standard");
    expect(app.byKey("engine-model:0")!.textContent).toBe("Standard aus der OpenCode-Konfiguration");
    app.choose("settings-g-engine-default", "api");
    expect(app.byKey("engine-model:0")!.textContent).toBe(apiModel("opus") + " · Modell des Agenten");
    expect(app.byKey("engine-paid:0")!.textContent).toBe("zahlt je Verbrauch");
    expect(app.requests("PATCH")).toHaveLength(0);
  });

  test("Hinzufügen: Auswahl ohne API, Claude-Modell Pflicht, Doppelte abgelehnt und vier als Obergrenze", async () => {
    const app = await open({ settings: {} });
    app.click("engine-add");
    expect(app.select("settings-engine-add-engine").children.map(n => n.value)).toEqual(["claude", "codex", "opencode"]);
    app.click("engine-add-confirm");
    expect(app.texts("actions-error").join()).toContain("Claude-Modell");
    input(app, "engine-add-model", "opus");
    app.choose("settings-engine-add-effort", "high");
    app.click("engine-add-confirm");
    expect(rows(app)).toHaveLength(3);
    app.click("engine-add"); input(app, "engine-add-model", "opus"); app.click("engine-add-confirm");
    expect(app.texts("actions-error")).toContain("Diese Stufe ist schon vorhanden.");
    input(app, "engine-add-model", "sonnet"); app.click("engine-add-confirm");
    for (const engine of ["codex", "opencode"]) {
      app.click("engine-add"); app.choose("settings-engine-add-engine", engine); app.click("engine-add-confirm");
    }
    expect(app.byKey("engine-add")!.disabled).toBe(true);
    expect(rows(app)).toHaveLength(6);
    expect(app.byClass("settings-motor-order")[0].tagName).toBe("OL");
    expect(app.byKey("engine-fallback")!.textContent).toBe("Ersatzmodelle mit eingeschränktem Werkzeugumfang");
    app.click("save:section-engine"); await settle();
    expect(app.server.settings.engine.backups).toEqual([{ engine: "claude", model: "opus", effort: "high" }, { engine: "claude", model: "sonnet" }, { engine: "codex" }, { engine: "opencode" }]);
    app.click("engine-stage:codex:remove"); app.click("save:section-engine"); await settle();
    expect(app.server.settings.engine.backups.map((s: any) => s.engine)).toEqual(["claude", "claude", "opencode"]);
  });

  for (const released of [false, true]) test(`agy als neue Ersatzstufe nur mit Serverfreigabe=${released}`, async () => {
    const engineOptions = { ...ENGINE_OPTIONS,
      engines: [...ENGINE_OPTIONS.engines, { id: "agy", label: "Google Antigravity" }],
      agy: { auth: "apiKey" as const, released } };
    const app = await openModels({ engineOptions });
    app.click("engine-add");
    const choices = app.select("settings-engine-add-engine").children;
    expect(choices.some(choice => choice.value === "agy")).toBe(released);
    if (released) {
      expect(choices.find(choice => choice.value === "agy")!.textContent).toContain("Schlüssel, bezahlt je Verbrauch");
      app.choose("settings-engine-add-engine", "agy");
      app.click("engine-add-confirm");
      app.click("save:section-engine"); await settle();
      expect(patches(app)).toMatchObject([{ engine: { backups: [{ engine: "agy" }] } }]);
    } else expect(app.requests("PATCH")).toHaveLength(0);
  });

  test("Verschieben erhält Zustand und Fokus an der Stufe, live sagt neue Position; keine freie Stufe antwortet von selbst", async () => {
    const app = await open({ settings: { engine: { backups: [{ engine: "codex" }, { engine: "claude", model: "opus" }] } }, engineView: view() });
    const key = "engine-stage:claude:opus:up";
    app.document.activeElement = app.byKey(key);
    app.click(key);
    expect(rows(app).slice(0, -1).map(n => n.attributes["data-stage-id"])).toEqual(["claude", "claude:opus", "codex"]);
    expect(app.texts("settings-motor-state")).toEqual(["gesperrt bis So 16:00 (Woche, alle Modelle: 96 %)", "frei", "antwortet"]);
    expect(app.byKey(key)!.focused).toBeGreaterThan(0);
    expect(app.byKey(key)!.disabled).toBe(false);
    expect(app.byKey(key)!.attributes["aria-disabled"]).toBe("true");
    expect(app.texts("settings-engine-live", app.elements.settings)).toEqual(["Claude Code mit opus steht jetzt an Position 2."]);
    app.server.engineView.order = app.server.engineView.order.map((s: any) => ({ ...s, state: "free" }));
    FakeEventSource.all.find(s => s.url === "/api/telegram/events" && !s.closed)!.emit("engine");
    await settle();
    expect(app.texts("settings-motor-state")).toEqual(["frei", "frei", "frei"]);
    expect(rows(app)[1].attributes["data-stage-id"]).toBe("claude:opus");
    app.click("save:section-engine"); await settle();
    expect(app.server.settings.engine.backups).toEqual([{ engine: "claude", model: "opus" }, { engine: "codex" }]);
  });

  test("engine lädt die Ansicht neu, ungespeicherte Modell- und Stufeneingaben bleiben", async () => {
    const app = await open({ settings: { engine: { backups: [{ engine: "codex" }] } }, engineView: view() });
    input(app, "g-engine:codexModel", "ungespeichert");
    app.click("engine-add"); input(app, "engine-add-model", "opus");
    const before = app.requests("GET", "/api/engines").filter(r => r.path === "/api/engines").length;
    app.server.engineView.order[0] = { id: "claude", engine: "claude", state: "answering" };
    app.server.engineView.order[1].state = "free";
    FakeEventSource.all.find(s => s.url === "/api/telegram/events" && !s.closed)!.emit("engine");
    await settle();
    expect(app.requests("GET", "/api/engines").filter(r => r.path === "/api/engines")).toHaveLength(before + 1);
    expect(app.byKey("g-engine:codexModel")!.value).toBe("ungespeichert");
    expect(app.byKey("engine-add-model")!.value).toBe("opus");
    expect(app.texts("settings-motor-state")).toEqual(["antwortet", "frei"]);
    expect(app.reloads()).toBe(0);
  });

  test("geerbter Standard zählt; beim Wechsel auf eine Ersatzstufe ohne Modell entfällt nur diese beim Speichern", async () => {
    ENV_LAYER.engine = "codex";
    try {
      const app = await open({ settings: { engine: { backups: [{ engine: "claude" }, { engine: "opencode" }] } } });
      expect(app.byKey("engine-model:0")!.textContent).toBe("Standard aus der Codex-Konfiguration");
      app.click("engine-add"); app.choose("settings-engine-add-engine", "codex"); app.click("engine-add-confirm");
      expect(app.texts("actions-error")).toContain("Diese Stufe ist schon der Standard-Motor.");
      app.click("engine-add");
      input(app, "g-engine:codexModel", "eigen"); app.click("save:section-engine"); await settle();
      expect(app.server.settings.engine.backups).toEqual([{ engine: "claude" }, { engine: "opencode" }]);
      app.choose("settings-g-engine-default", "opencode");
      expect(rows(app)).toHaveLength(4);
      expect(app.texts("settings-motor-state").at(-1)).toBe("noch nicht gespeichert");
      app.click("save:section-engine"); await settle();
      expect(app.server.settings.engine.backups).toEqual([{ engine: "claude" }]);
      expect(app.texts("actions-hint")).toContain("Die Ersatzstufe OpenCode ohne eigenes Modell entfällt, weil sie jetzt der Standard-Motor ist.");
    } finally { delete ENV_LAYER.engine; }
  });
});

describe("OpenRouter-Schlüssel im Motorabschnitt (Issue #674)", () => {
  const reading = () => ({ configured: true, limit: 50, remaining: 12.4, limitReset: "monthly",
    usage: 37.6, usageMonthly: 3.2, fetchedAt: recently(3) });
  const row = (app: ReturnType<typeof setup>) => app.byClass("settings-openrouter-key")[0];
  const text = (app: ReturnType<typeof setup>) => app.texts("settings-motor-reading", row(app))[0];
  const requests = (app: ReturnType<typeof setup>) => app.requests("GET", "/api/engines/openrouter");

  test("Zeile unter dem Stand: Überschrift, Rest, Erneuerung, Alter, Hinweis; ohne Konfiguration keine Zeile", async () => {
    const app = await openModels({ openrouterKey: reading() });
    expect(app.texts("settings-label", row(app))).toEqual(["OpenRouter (Schlüssel der Ersatzmodelle)"]);
    expect(text(app)).toBe("12,40 $ von 50,00 $ übrig · Limit erneuert sich monatlich · vor 3 Minuten");
    expect(app.texts("actions-hint", row(app))).toEqual(["OpenCode nutzt seine eigene Anmeldung. Das kann ein anderer Schlüssel sein als dieser."]);
    expect(app.all().indexOf(row(app))).toBeGreaterThan(app.all().indexOf(app.byClass("settings-motor-usage")[0]));
    app.server.openrouterKey = { ...reading(), limit: null, remaining: null };
    app.click("engine-check"); await settle();
    expect(text(app)).toBe("kein Limit am Schlüssel, in diesem Monat 3,20 $ verbraucht · vor 3 Minuten");
    app.server.openrouterKey = { configured: false };
    app.click("engine-check"); await settle();
    expect(row(app)).toBeUndefined();
    expect(row(await openModels())).toBeUndefined();
  });

  test("nur Öffnen und Ende von Jetzt messen lösen Abruf aus, nie Speichern, Reiterwechsel oder Motorereignis", async () => {
    const app = await openModels({ openrouterKey: reading() });
    expect(requests(app)).toHaveLength(1);
    app.choose("settings-g-engine-codexEffort", "high");
    app.click("save:section-engine"); await settle();
    FakeEventSource.all.find(s => s.url === "/api/telegram/events" && !s.closed)!.emit("engine");
    await settle();
    tabButton(app, "agenten").dispatch("click"); await settle();
    tabButton(app, "modelle").dispatch("click"); await settle();
    expect(requests(app)).toHaveLength(1);
    app.server.holdEngineMethods.add("POST");
    app.click("engine-check"); await settle();
    expect(requests(app)).toHaveLength(1);
    app.server.engineReleases[0].release(); await settle();
    expect(requests(app)).toHaveLength(2);
    await closeSettings(app);
    app.elements["open-settings"].dispatch("click"); await settle();
    expect(requests(app)).toHaveLength(3);
  });

  test("Fehler sind gedämpft, Rohfehler bleiben unsichtbar, Eingaben und Messen bleiben benutzbar", async () => {
    const app = await openModels({ openrouterKey: reading() });
    app.choose("settings-g-engine-codexEffort", "high");
    for (const error of ["OpenRouter lehnt den Schlüssel ab", "OpenRouter antwortet nicht (Zeitüberschreitung)", "OpenRouter ist gerade nicht erreichbar"]) {
      app.server.openrouterKey = { configured: true, error };
      app.click("engine-check"); await settle();
      expect(text(app)).toBe(error);
      expect(app.texts("actions-hint", row(app))).toContain(error);
      expect(app.texts("actions-error")).toEqual([]);
      expect(app.byKey("engine-check")!.disabled).toBe(false);
      expect(app.select("settings-g-engine-codexEffort").value).toBe("high");
      expect(app.byKey("save:section-engine")!.disabled).toBe(false);
    }
    app.server.openrouterOffline = true;
    app.click("engine-check"); await settle();
    expect(text(app)).toBe("OpenRouter ist gerade nicht erreichbar");
    expect(app.all().some(n => n.textContent.includes("TESTWERT-674"))).toBe(false);
    app.click("save:section-engine"); await settle();
    expect(app.server.settings.engine.codex.effort).toBe("high");
  });

  test("hängender Schlüsselabruf blockiert keine Messung; ältere Antwort verdrängt keine neuere", async () => {
    const app = await openModels({ openrouterKey: reading(), holdOpenrouter: true });
    expect(row(app)).toBeUndefined();
    expect(app.byKey("engine-check")!.disabled).toBe(false);
    app.choose("settings-g-engine-codexEffort", "high");
    app.server.openrouterKey = { ...reading(), remaining: 8.5 };
    app.click("engine-check"); await settle();
    expect(app.byKey("engine-check")!.disabled).toBe(false);
    expect(app.server.openrouterReleases).toHaveLength(2);
    app.server.openrouterReleases[1](); await settle();
    expect(text(app)).toContain("8,50 $");
    app.server.openrouterReleases[0](); await settle();
    expect(text(app)).toContain("8,50 $");
    expect(app.select("settings-g-engine-codexEffort").value).toBe("high");
  });

  test("später Fehler nach Schließen und erneutem Öffnen überschreibt keinen Erfolg", async () => {
    const app = await openModels({ openrouterKey: reading(), holdOpenrouter: true, openrouterOffline: true });
    await closeSettings(app);
    app.server.holdOpenrouter = false;
    app.server.openrouterOffline = false;
    app.elements["open-settings"].dispatch("click"); await settle();
    tabButton(app, "modelle").dispatch("click"); await settle();
    expect(text(app)).toContain("12,40 $");
    app.server.openrouterReleases[0](); await settle();
    expect(text(app)).toContain("12,40 $");
    expect(app.texts("actions-error")).toEqual([]);
  });

  test("fehlgeschlagene Messung lädt die Zeile trotzdem; initialer Netzfehler erfindet keine Konfiguration", async () => {
    const app = await openModels({ openrouterOffline: true });
    expect(row(app)).toBeUndefined();
    expect(app.texts("actions-error")).toEqual([]);
    app.server.openrouterOffline = false;
    app.server.openrouterKey = reading();
    app.server.engineCheck = "offline";
    app.click("engine-check"); await settle();
    expect(text(app)).toContain("12,40 $");
    expect(requests(app)).toHaveLength(2);
    expect(app.byKey("engine-check")!.disabled).toBe(false);
  });
});

describe("Stand je Motor und Jetzt messen (Issue #673)", () => {
  const original = { order: [{ id: "claude", engine: "claude", state: "free" }], blocks: [], usage: {}, auto: { enabled: false, threshold: 95, returnBelow: 80 } };
  const fresh = () => ({ ...original, order: [{ id: "claude", engine: "claude", state: "answering" }],
    usage: { claude: [{ id: "weekly_all", state: "known", percent: 42, source: "report", measuredAt: new Date().toISOString() }] } });
  const activity = () => FakeEventSource.all.find(s => s.url === "/api/telegram/events" && !s.closed)!;

  test("Stand ohne Messungen, OpenCode und API ohne Prozent; genau ein POST, deaktiviert, Antwort und Eingaben bleiben", async () => {
    const app = await openModels({ engineOptions: { ...ENGINE_OPTIONS, engines: [...ENGINE_OPTIONS.engines, { id: "api", label: "Anthropic API" }] }, engineView: original });
    const usage = app.byClass("settings-motor-usage")[0];
    expect(app.texts("actions-hint", usage)).toEqual(["unbekannt, noch nicht gemessen", "unbekannt, noch nicht gemessen", "keine Messung in Prozent", "keine Messung in Prozent"]);
    app.choose("settings-g-engine-codexEffort", "high");
    app.server.engineCheckedView = fresh();
    app.server.holdEngineMethods.add("POST");
    const button = app.byKey("engine-check")!;
    button.dispatch("click"); button.dispatch("click"); await settle();
    expect(app.byKey("engine-check")!.disabled).toBe(true);
    expect(app.requests("POST", "/api/engines/check")).toHaveLength(1);
    app.server.engineReleases[0].release(); await settle();
    expect(app.byKey("engine-check")!.disabled).toBe(false);
    expect(app.texts("settings-motor-reading")[0]).toContain("42 % · Reset unbekannt · gerade eben · Verbrauchsbericht");
    expect(app.texts("settings-motor-state")).toEqual(["antwortet"]);
    expect(app.select("settings-g-engine-codexEffort").value).toBe("high");
    expect(app.texts("settings-motor-measure-result")).toEqual(["Neu gemessen.", "Ohne Nachricht nicht messbar.", "Ohne Nachricht nicht messbar.", "Ohne Nachricht nicht messbar."]);
  });

  test("älteres GET überholt die Messantwort nicht; engine-Ereignis während des Messens wird danach abgeglichen", async () => {
    const app = await openModels({ engineView: original });
    app.server.holdEngineMethods.add("GET");
    activity().emit("engine"); await settle();
    app.server.engineCheckedView = fresh();
    app.server.holdEngineMethods.add("POST");
    app.click("engine-check"); await settle();
    const before = app.requests("GET", "/api/engines").filter(r => r.path === "/api/engines").length;
    activity().emit("engine"); await settle();
    expect(app.requests("GET", "/api/engines").filter(r => r.path === "/api/engines")).toHaveLength(before);
    app.server.holdEngineMethods.clear();
    app.server.engineReleases.find(r => r.method === "POST")!.release(); await settle();
    expect(app.requests("GET", "/api/engines").filter(r => r.path === "/api/engines")).toHaveLength(before + 1);
    app.server.engineReleases.find(r => r.method === "GET")!.release(); await settle();
    expect(app.texts("settings-motor-state")).toEqual(["antwortet"]);
    expect(app.texts("settings-motor-reading")[0]).toContain("42 %");
    expect(app.texts("settings-motor-measure-result")[0]).toBe("Neu gemessen.");
  });

  test("Messen gescheitert: HTTP- und Netzfehler stehen darunter, alter Stand bleibt, erneuter Versuch möglich", async () => {
    const app = await openModels({ engineView: fresh() });
    for (const failure of [{ status: 503, body: { error: "Messung nicht möglich" } }, "offline"] as const) {
      app.server.engineCheck = failure;
      app.click("engine-check"); await settle();
      expect(app.byKey("engine-check")!.disabled).toBe(false);
      expect(app.texts("actions-error")).toContain(failure === "offline" ? "Server nicht erreichbar. Es liegt keine neue Messung vor." : "Messung nicht möglich");
      expect(app.texts("settings-motor-reading")[0]).toContain("42 %");
    }
  });
});

describe("Motor-Automatik (Issue #673)", () => {
  async function open(settings: any = { engine: { backups: [{ engine: "codex" }] } }) {
    const app = await openModels({ settings, engineView: { order: [{ id: "claude", engine: "claude", state: "free" }], blocks: [], usage: {}, auto: { enabled: false, threshold: 70, returnBelow: 55 } } });
    app.document.querySelector = (selector: string) => app.byKey(selector.match(/data-focus-key="([^"]+)"/)?.[1] ?? "");
    return app;
  }
  function input(app: Awaited<ReturnType<typeof open>>, key: string, value: string) {
    const field = app.byKey("g-engine:" + key)!; field.value = value; field.dispatch("input");
  }
  test("Segment liest die Einstellung, ohne Wert An trotz wirksam Aus; ohne Ersatzstufe gesperrt", async () => {
    const app = await open({});
    expect(app.byKey("engine-auto:true")!.attributes["aria-checked"]).toBe("true");
    expect(app.byKey("engine-auto:true")!.disabled).toBe(true);
    expect(app.byKey("engine-auto:false")!.disabled).toBe(true);
    expect(app.texts("actions-hint")).toContain("Erst eine Ersatzstufe hinzufügen");
    expect(app.byKey("g-engine:autoThreshold")!.value).toBe("95");
    expect(app.byKey("g-engine:autoReturnBelow")!.value).toBe("");
    expect(app.byKey("save:section-engine")!.disabled).toBe(true);
    const off = await open({ engine: { backups: [{ engine: "codex" }], auto: { enabled: false } } });
    expect(off.byKey("engine-auto:false")!.attributes["aria-checked"]).toBe("true");
    expect(off.byKey("engine-auto:false")!.disabled).toBe(false);
  });
  test("beide Erklärzeilen, Tastaturwahl, PATCH und Zustand nach Speichern ausschließlich vom Server", async () => {
    const app = await open();
    expect(app.texts("settings-engine-auto-explanation")).toEqual(["Erreicht ein Limit die Schwelle, antwortet ab der nächsten Nachricht die nächste freie Stufe. Zurück geht es nach dem Reset oder wenn der Stand unter die zweite Zahl fällt."]);
    app.byKey("engine-auto:true")!.dispatch("keydown", { key: "ArrowRight", preventDefault() {} });
    expect(app.byKey("engine-auto:false")!.focused).toBeGreaterThan(0);
    expect(app.texts("settings-engine-auto-explanation")).toEqual(["An der Schwelle wird nicht gewechselt, Sperren wegen der Schwelle sind aufgehoben. Nach einem Limit-Fehler oder Ausfall springt weiter die nächste Stufe ein."]);
    expect(app.texts("settings-motor-state")).toEqual(["frei", "noch nicht gespeichert"]);
    app.server.engineView.order[0].state = "answering";
    app.click("save:section-engine"); await settle();
    expect(app.requests("PATCH").at(-1)!.body).toEqual({ engine: { auto: { enabled: false } } });
    expect(app.texts("settings-motor-state")).toEqual(["antwortet", "noch nicht gespeichert"]);
  });
  test("Grenzen direkt am Feld: nur ganze 50 bis 99, Rückkehr mindestens 5 Punkte darunter; nichts Ungültiges gesendet", async () => {
    const app = await open();
    for (const value of ["49", "100", "75.5", ""]) {
      input(app, "autoThreshold", value);
      expect(app.byKey("g-engine:autoThreshold")!.attributes["aria-invalid"]).toBe("true");
      expect(app.texts("actions-error")).toContain("Wechseln ab: eine ganze Zahl von 50 bis 99 %.");
      app.click("save:section-engine"); await settle();
      expect(app.requests("PATCH")).toHaveLength(0);
    }
    input(app, "autoThreshold", "50");
    expect(app.byKey("g-engine:autoThreshold")!.attributes["aria-invalid"]).toBe("false");
    expect(app.byKey("g-engine:autoReturnBelow")!.attributes.max).toBe("45");
    expect(app.byKey("g-engine:autoReturnBelow")!.attributes.placeholder).toBe("35");
    for (const value of ["46", "-1", "30.5"]) {
      input(app, "autoReturnBelow", value);
      expect(app.byKey("g-engine:autoReturnBelow")!.attributes["aria-invalid"]).toBe("true");
      app.click("save:section-engine"); await settle();
      expect(app.requests("PATCH")).toHaveLength(0);
    }
    input(app, "autoReturnBelow", "45");
    app.click("save:section-engine"); await settle();
    expect(app.requests("PATCH").at(-1)!.body).toEqual({ engine: { auto: { threshold: 50, returnBelow: 45 } } });
    input(app, "autoThreshold", "99"); input(app, "autoReturnBelow", "");
    app.click("save:section-engine"); await settle();
    expect(app.requests("PATCH").at(-1)!.body).toEqual({ engine: { auto: { threshold: 99, returnBelow: null } } });
    expect(app.server.settings.engine.auto).toEqual({ threshold: 99 });
  });
  test("engine-Ereignis lässt ungespeicherte Automatik-Wahl und Zahlen stehen", async () => {
    const app = await open();
    app.click("engine-auto:false"); input(app, "autoThreshold", "80"); input(app, "autoReturnBelow", "65");
    FakeEventSource.all.find(s => s.url === "/api/telegram/events" && !s.closed)!.emit("engine"); await settle();
    expect(app.byKey("engine-auto:false")!.attributes["aria-checked"]).toBe("true");
    expect(app.byKey("g-engine:autoThreshold")!.value).toBe("80");
    expect(app.byKey("g-engine:autoReturnBelow")!.value).toBe("65");
  });
});

describe("Offenes Motor-Menü bleibt aktuell (Issue #676)", () => {
  const activity = () => FakeEventSource.all.filter(s => s.url === "/api/telegram/events" && !s.closed).at(-1)!;
  const choice = (app: ReturnType<typeof setup>, engine: string) => app.elements["engine-menu"].children.find(n => n.attributes["data-engine-choice"] === engine)!;
  async function menuApp() {
    const app = setup({ stored: "dm", telegram: { dm: { id: "dm", title: "Direktchat", agent: "general", lastActivity: null,
      engineStage: { engine: "codex", label: "Codex", role: "backup" }, engineChoices: [
        { engine: "claude", label: "Claude Code", state: "blocked", blockedUntil: "2026-11-22T15:00:00Z", resetKnown: true, cause: "threshold" },
        { engine: "codex", label: "Codex", state: "answering" },
      ],
    } as any, topics: [] } });
    await settle();
    const original = app.document.createElement;
    app.document.createElement = (tag: string) => {
      const n = original(tag);
      n.focus = () => { n.focused++; app.document.activeElement = n; };
      return n;
    };
    app.document.querySelector = (selector: string) => {
      const key = /^\[data-focus-key="(.*)"\]$/.exec(selector)?.[1];
      return Object.values(app.elements).flatMap(root => app.all(root)).find(n => n.attributes["data-focus-key"] === key) ?? null;
    };
    app.elements["engine-name"].dispatch("click"); await settle();
    return app;
  }
  test("engine lädt Liste und Ausnahmen neu, erhält Menü und Fokus; fehlende Felder löschen alten Stand", async () => {
    const app = await menuApp();
    expect(choice(app, "standard").attributes["aria-checked"]).toBe("true");
    choice(app, "claude").focus();
    const before = app.requests("GET", "/api/engines").length;
    app.server.telegram.dm.engineChoices[0] = { engine: "claude", label: "Claude Code", state: "free" };
    app.server.settings.engine = { topics: { "dm:7": "codex" } };
    activity().emit("engine"); await settle();
    expect(app.requests("GET", "/api/engines")).toHaveLength(before + 1);
    expect(app.elements["engine-name"].attributes["aria-expanded"]).toBe("true");
    expect(choice(app, "claude").children[1].textContent).toBe("frei");
    expect(choice(app, "codex").attributes["aria-checked"]).toBe("true");
    expect(app.document.activeElement).toBe(choice(app, "claude"));
    delete app.server.telegram.dm.engineChoices;
    delete app.server.telegram.dm.engineStage;
    activity().emit("engine"); await settle();
    expect(choice(app, "claude").children[1].textContent).toBe("");
    expect(app.document.activeElement).toBe(choice(app, "claude"));
    expect(app.reloads()).toBe(0);
    app.server.telegram.dm.engineChoices = [{ engine: "claude", label: "Claude Code", state: "answering" }];
    activity().emit("engine"); await settle();
    expect(choice(app, "claude").children[1].textContent).toBe("frei");
    expect(app.document.activeElement).toBe(choice(app, "claude"));
  });
  test("Fehler beim Laden: feste Namen, keine Markierung und agy bleibt gesperrt", async () => {
    const app = await menuApp();
    app.server.enginesFails = true;
    activity().emit("engine"); await settle();
    const rows = app.elements["engine-menu"].children.filter(n => n.attributes.role === "menuitemradio");
    expect(rows.map(n => n.attributes["data-engine-choice"])).toEqual(["standard", "claude", "codex", "opencode", "api", "agy"]);
    expect(rows.every(n => n.attributes["aria-checked"] === "false" && n.attributes["aria-disabled"] === String(n.attributes["data-engine-choice"] === "agy"))).toBe(true);
    expect(choice(app, "claude").children[1].textContent).toBe("");
  });
  test("verspätete Ausnahmen überschreiben keinen neueren Abruf; beim Öffnen immer neu laden", async () => {
    const app = await menuApp();
    app.server.holdEngineMethods.add("GET");
    activity().emit("engine"); await settle();
    app.server.settings.engine = { topics: { "dm:7": "codex" } };
    activity().emit("engine"); await settle();
    expect(app.server.engineReleases).toHaveLength(2);
    app.server.engineReleases[1].release(); await settle();
    expect(choice(app, "codex").attributes["aria-checked"]).toBe("true");
    app.server.engineReleases[0].release(); await settle();
    expect(choice(app, "codex").attributes["aria-checked"]).toBe("true");
    app.server.holdEngineMethods.clear();
    app.elements["engine-name"].dispatch("click");
    const before = app.requests("GET", "/api/engines").length;
    app.server.settings.engine = {};
    app.elements["engine-name"].dispatch("click"); await settle();
    expect(app.requests("GET", "/api/engines")).toHaveLength(before + 1);
    expect(choice(app, "standard").attributes["aria-checked"]).toBe("true");
  });
});


describe("Motor im Agentenformular (M14-28)", () => {
  async function open(settings: SettingsData = {}, availability = AVAILABILITY) {
    const { botSettings } = await import("../src/web/bot-settings");
    const app = setup({ hash: "#/einstellungen/agenten", settings, availability,
      engineOptions: botSettings.engineOptions as typeof ENGINE_OPTIONS });
    await settle();
    await openAgent(app, "research");
    return app;
  }

  test("Auswahl mit Standard; agy folgt der Freigabe der Anmeldeart, übrige nicht bereite Motoren bleiben wählbar", async () => {
    const { SELECTABLE_ENGINES, settingsSchema } = await import("../src/lib/settings");
    const { botSettings } = await import("../src/web/bot-settings");
    // Seit 1.12.2026 sind beide Anmeldearten freigegeben; gesperrt bleibt agy nur ohne gültige Anmeldeart.
    const agyOption = botSettings.engineOptions?.agy;
    const agyLocked = !(agyOption?.auth && agyOption.released);
    const app = await open({}, [...AVAILABILITY.filter(a => a.engine !== "opencode"),
      { engine: "opencode", label: "OpenCode", installed: false, loggedIn: false }]);
    const options = app.select("settings-engine-research").children;
    expect(options.map(o => o.value)).toEqual([helpers.MODEL_DEFAULT, ...SELECTABLE_ENGINES, "agy"]);
    for (const option of options.slice(1)) {
      expect(settingsSchema.safeParse({ agents: { research: { engine: option.value } } }).success).toBe(true);
      expect(option.disabled).toBe(option.value === "agy" && agyLocked);
    }
    expect(options[0].textContent).toBe("Standard (Claude Code)");
    expect(options.find(o => o.value === "codex")!.textContent).toBe("Codex (nicht angemeldet)");
    expect(options.find(o => o.value === "opencode")!.textContent).toBe("OpenCode (nicht installiert)");
    expect(app.requests("GET", "/api/engines").length).toBeGreaterThan(0);
    const unknown = await open({}, []);
    expect(unknown.select("settings-engine-research").children.find(o => o.value === "codex")!.textContent).toBe("Codex");
  });

  for (const engine of ["claude", "codex", "opencode", "api"] as const) for (const inherited of [false, true]) {
    test(`${engine}, Standard=${inherited}: Felder, Hinweise und gespeicherte Werte`, async () => {
      const own = { model: "claude-sonnet-5", effort: "low" };
      const app = await open({ agents: { research: own }, engine: { default: inherited ? engine : "claude" } });
      if (!inherited) app.choose("settings-engine-research", engine);
      const disabled = engine === "codex" || engine === "opencode";
      expect(app.select("settings-model-research").disabled).toBe(disabled);
      expect(app.select("settings-effort-research").disabled).toBe(disabled);
      if (disabled) {
        const hint = app.byClass("settings-agent-engine-note")[0];
        expect(hint.children[0].textContent).toContain("Modell und Effort kommen aus den Einstellungen des Motors");
        expect(hint.children[1].attributes.href).toBe("#/einstellungen/modelle");
      }
      if (engine === "api") expect(app.texts("settings-agent-engine-note")).toEqual(["Die Anthropic API nimmt nur volle Modellnamen (claude-…) und zahlt je Verbrauch."]);
      if (!inherited) {
        app.click("save:research");
        await settle();
        expect(app.requests("PATCH", "/api/settings").map(r => r.body)).toEqual([{ agents: { research: { engine } } }]);
        expect(app.server.settings.agents.research).toEqual({ ...own, engine });
        expect(app.agentHead("research").children[1].textContent.includes(engine === "codex" ? "Codex" : engine === "opencode" ? "OpenCode" : "Anthropic API")).toBe(engine !== "claude");
        app.choose("settings-engine-research", helpers.MODEL_DEFAULT);
        app.click("save:research");
        await settle();
        expect(app.requests("PATCH", "/api/settings").at(-1)!.body).toEqual({ agents: { research: { engine: null } } });
        expect(app.server.settings.agents.research).toEqual(own);
      }
    });
  }

  test("eigenes Modell bleibt beim Ausgrauen gespeichert; ungespeicherter Motor übersteht neuen Serverstand", async () => {
    const app = await open({ agents: { research: { model: "claude-eigenes-modell", effort: "high" } } });
    app.choose("settings-engine-research", "codex");
    expect(app.select("settings-custom-research").disabled).toBe(true);
    expect(app.select("settings-custom-research").value).toBe("claude-eigenes-modell");
    await closeSettings(app);
    app.server.settings.agents.research.effort = "low";
    await reopenSettings(app);
    expect(app.select("settings-engine-research").value).toBe("codex");
    expect(app.select("settings-effort-research").value).toBe("low");
    app.click("save:research");
    await settle();
    expect(app.server.settings.agents.research).toEqual({ engine: "codex", model: "claude-eigenes-modell", effort: "low" });
    expect(app.byKey("save:research")!.disabled).toBe(true);
    app.choose("settings-engine-research", "api");
    expect(app.select("settings-custom-research").disabled).toBe(false);
  });
});

// Issue #597: Formular und Warnungen mit echter PATCH-Verarbeitung der Demo.
describe("Briefing und Check-in im Reiter Routinen", () => {
  const open = (options: Options = {}) => openRoutines({ proactive: true, settings: {}, ...options });
  const field = (key: string) => "settings-proactive-" + key;
  function times(app: ReturnType<typeof setup>, key: string, from: string, to: string) {
    app.choose(field(key), "own");
    app.choose(field(key) + "-from", from);
    app.choose(field(key) + "-to", to);
  }

  test("zeigt Standards, Zeitzone, feste Startzeiten und Vorrang der alten Datei", async () => {
    const app = await open();
    expect(app.select("settings-g-title-proactive").textContent).toBe("Briefing und Check-in");
    expect(app.byKey("save:section-proactive")!.disabled).toBe(true);
    const hints = app.texts("actions-hint").join(" ");
    expect(hints).toContain("Zeitzone für Ruhezeit und Zeitfenster: UTC");
    expect(hints).toContain("10:30, 11:30, 12:30");
    expect(hints).toContain("Mindestabstand: 90 Minuten");
    expect(hints).toContain("config/schedule.json");
    expect(hints).toContain("verschiebt sie aber nicht");
  });

  test("07:30 bis 09:00 warnt bei Standard-Ruhezeit und speichert nach Anpassung", async () => {
    const app = await open();
    times(app, "briefingWindow", "07:30", "09:00");
    expect(app.texts("proactive-warning").join(" ")).toContain("Kein Morgenbriefing");
    times(app, "quietHours", "21:00", "07:30");
    expect(app.texts("proactive-warning")).toEqual([]);
    expect(app.select(field("briefingWindow") + "-from").attributes.type).toBe("time");
    expect(app.select(field("briefingWindow") + "-from").attributes.step).toBe("60");
    app.click("save:section-proactive"); await settle();
    expect(app.requests("PATCH", "/api/settings").at(-1)!.body).toEqual({ proactive: { briefing: { window: { from: "07:30", to: "09:00" } }, quietHours: { from: "21:00", to: "07:30" } } });
    expect(app.server.settings.proactive.briefing.window).toEqual({ from: "07:30", to: "09:00" });
    const notice = app.select("settings-proactive-saved").textContent;
    expect(notice).toContain("tybo dienste morning-briefing");
    expect(notice).not.toContain("smart-checkin");
    expect(notice).toContain("config/schedule.json");
    expect(app.requests("POST", "/api/restart")).toEqual([]);
    app.choose(field("briefingWindow") + "-to", "10:00");
    app.click("save:section-proactive"); await settle();
    expect(app.select("settings-proactive-saved").textContent).toBe("Zeiten gespeichert. Die Änderungen gelten ab dem nächsten Lauf.");
  });

  test("7.30 und gleiche Grenzen: zugeordneter Fehler ohne PATCH", async () => {
    const app = await open();
    times(app, "briefingWindow", "7.30", "09:00");
    app.click("save:section-proactive"); await settle();
    const id = field("briefingWindow");
    expect(app.select(id + "-error").textContent).toContain("Briefing-Zeitfenster: Uhrzeit als HH:MM");
    expect(app.select(id + "-from").attributes["aria-invalid"]).toBe("true");
    expect(app.select(id + "-to").attributes["aria-invalid"]).toBe("false");
    app.choose(id + "-from", "09:00");
    app.click("save:section-proactive"); await settle();
    expect(app.select(id + "-error").textContent).toContain("Beginn und Ende müssen verschieden sein");
    for (const edge of ["from", "to"]) expect(app.select(id + "-" + edge).attributes["aria-invalid"]).toBe("true");
    expect(app.requests("PATCH", "/api/settings")).toEqual([]);
  });

  test("Serverfehler am Zeitraum und am Beginn werden dem Eingabefeld zugeordnet", async () => {
    const app = await open();
    times(app, "briefingWindow", "07:30", "09:00");
    for (const [path, message] of [["proactive.briefing.window.from", "Uhrzeit als HH:MM"], ["proactive.briefing.window", "Beginn und Ende müssen verschieden sein"]]) {
      app.server.settingsPatch = { status: 400, body: { error: "Ungültige Einstellungen", issues: [{ path, message }] } };
      app.click("save:section-proactive"); await settle();
      expect(app.select(field("briefingWindow") + "-error").textContent).toContain(message);
      expect(app.select(field("briefingWindow") + "-from").attributes["aria-invalid"]).toBe("true");
      expect(app.select(field("briefingWindow") + "-from").value).toBe("07:30");
    }
  });

  test("Fenster ohne wirksame Check-in-Zeit warnt; Mitternacht und Aus werden berücksichtigt", async () => {
    const app = await open({ settings: { proactive: { checkin: { times: ["23:30"], minGapMinutes: 60 } } } });
    expect(app.texts("proactive-warning").join(" ")).toContain("Keine wirksame Check-in-Startzeit");
    times(app, "checkinWindow", "23:00", "02:00");
    times(app, "quietHours", "03:00", "06:00");
    expect(app.texts("proactive-warning")).toEqual([]);
    app.click("save:section-proactive"); await settle();
    expect(app.server.settings.proactive.checkin.times).toEqual(["23:30"]);
    expect(app.server.settings.proactive.checkin.minGapMinutes).toBe(60);
    times(app, "quietHours", "21:00", "08:00");
    app.choose(field("checkinEnabled"), "false");
    expect(app.texts("proactive-warning")).toEqual([]);
  });

  test("Standard setzt Fenster zurück; Datei ungültig sperrt das Formular", async () => {
    const app = await open({ settings: { proactive: { briefing: { enabled: false, window: { from: "07:30", to: "09:00" } } } } });
    app.choose(field("briefingWindow"), " standard");
    app.click("save:section-proactive"); await settle();
    expect(app.server.settings.proactive.briefing).toEqual({ enabled: false });
    expect(app.select("settings-proactive-saved").textContent).toContain("tybo dienste morning-briefing");
    const blocked = await open({ fileInvalid: true });
    expect(blocked.select(field("briefingEnabled")).disabled).toBe(true);
    expect(blocked.byKey("save:section-proactive")!.disabled).toBe(true);
    expect(blocked.elements["settings-notice"].hidden).toBe(false);
  });
});
