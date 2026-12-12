/**
 * Issue #1061 (Bauordner): Zustellung und Freigabe im Lauf eines Turns.
 *
 * Erster Teil: die Stellen, an denen eine fertige Antwort durch takeBuildFiles
 * läuft (src/lib/bauordner-delivery.ts). Der Tag [DATEI: <pfad>] ist aus der
 * Antwort, bevor sie gespeichert, geprüft oder gezeigt wird; die Datei folgt
 * dem Text in das Gespräch des Turns.
 *
 *  1. gemeinsamer Abschluss eines Turns (createTurnStages und createTurnFinish
 *     in src/lib/turn-finish.ts): Stand und Versand über deps.buildFiles
 *  2. Ziel-Turn (src/lib/goal-engine.ts): GoalEngineDeps.takeBuildFiles
 *  3. Antwort nach einer Rückfrage (src/lib/ask-choices.ts): dort ohne
 *     Attrappe, es gilt der Stand des Prozesses
 *
 * Ohne eingeschalteten Bauordner bleibt die Antwort samt Tag an allen drei
 * Stellen unverändert. Die Gegenproben mit dem Stand des Prozesses schalten
 * den Bauordner über die Umgebung ein (Home und Bauordner im Temp-Ordner,
 * Betrieb „nur Dateien“: so liest der Test keine Claude-Einstellungen des
 * Rechners und schreibt nichts in den Arbeitsordner) und nennen nur eine
 * Datei, die es nicht gibt: so entsteht kein Versand, denn der liefe dort über
 * die echte Outbox.
 *
 * Zweiter Teil: die ausdrückliche Freigabe je Turn. Abschnitt im Prompt und
 * Rechte für Claude Code gibt es nur, wenn der Aufrufer den Turn freigibt
 * (TurnOptions.buildFolder), und freigeben darf nur, wer die Antwort danach
 * durch takeBuildFiles schickt.
 *
 *  4. Chat-Kern (src/lib/chat-turn.ts): Die Freigabe geht an die Prompt-Bauer
 *     und an den Motor, frisch, fortgesetzt, beim neuen Versuch und beim
 *     Wechsel auf Claude Code; ohne Angabe fehlt das Feld überall
 *  5. Freigabe-Stellen: Modellaufrufe des Bots und Ziel-Turn
 *     (src/app/bot-turns.ts), Antwort auf eine Rückfrage
 *     (src/lib/task-resume.ts), Chat-Wege der WebUI (src/web/bot-turn.ts)
 *  6. Wächter: buildFolder: true steht im Quelltext genau an den bekannten
 *     Stellen
 *
 * Was der Motor aus der Freigabe macht (Schalter und Umgebung am Aufruf von
 * Claude Code), prüft tests/bauordner-aufruf.test.ts, den Abschnitt im Prompt
 * tests/bauordner-prompt.test.ts.
 *
 * Bauordner, der Ordner daneben, die Ablage der Kopien und der Zustand (Ziele,
 * Sperren, Sessions, Einstellungen) liegen in Temp-Ordnern. Versand, Motor und
 * Speicher sind Attrappen: es läuft kein Modell, nichts geht an Telegram oder
 * ins Netz, src/bot.ts wird nie geladen.
 */
import { afterAll, afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { createBotTurns, goalAgentCall, type BotTurnsDeps, type TurnExtras } from "../src/app/bot-turns";
import { askRef, createAskChoices, type AskOfferOutcome } from "../src/lib/ask-choices";
import {
  BUILD_FOLDER_COMMANDS,
  BUILD_FOLDER_ENABLED,
  BUILD_FOLDER_ENV_NAMES,
  BUILD_FOLDER_PATH,
  BUILD_FOLDER_STATE_DIR,
  currentBuildFolder,
  rulePath,
  type BuildFolderState,
} from "../src/lib/bauordner";
import { takeBuildFiles, type BuildFileDeps, type BuildFileTarget } from "../src/lib/bauordner-delivery";
import {
  resolveStreamingLimits,
  runJsonTurn,
  runStreamingTurn,
  type ChatTurnDeps,
  type TurnOptions,
  type TurnQuestion,
  type TurnSink,
} from "../src/lib/chat-turn";
import { setChoicesFileForTests, type Choice, type ChoiceConversation } from "../src/lib/choices";
import type { ClaudeOptions, ClaudeResult } from "../src/lib/claude";
import { resetEngineChoiceForTests, resolveEngine, type EngineChoiceDeps } from "../src/lib/engine-choice";
import {
  createClaudeEngine,
  type Engine,
  type EngineId,
  type EngineRequest,
  type EngineResult,
  type EngineStatus,
} from "../src/lib/engines";
import { abortExecutions, runExecution } from "../src/lib/execution-context";
import {
  clearGoal,
  configureGoalStore,
  getGoal,
  initGoalEngine,
  isGoalLoopRunning,
  setGoal,
  startGoalWork,
  type GoalEngineDeps,
  type GoalStatusMessage,
} from "../src/lib/goal-engine";
import type { IntentTarget } from "../src/lib/intent-gate";
import { resumeLegacyMacTask } from "../src/lib/legacy-task-buttons";
import type { SendAndRecordInput } from "../src/lib/outbox";
import {
  getResumableSession,
  getSessionsForKey,
  recordSessionTurn,
  resetSession,
  sessionEpoch,
  setSessionsFileForTests,
  takeExpiredSession,
} from "../src/lib/session-manager";
import { getSettings, setSettingsPath } from "../src/lib/settings";
import type { TaskStore } from "../src/lib/store/ports";
import type { AsyncTask, Message, TaskChanges } from "../src/lib/store/types";
import { resumeMacTask, type TaskResumeDeps } from "../src/lib/task-resume";
import { createTurnFinish, createTurnStages, type FinishedTurn, type TurnFinishDeps } from "../src/lib/turn-finish";
import { turnInfoCollector } from "../src/lib/turn-collector";
import { createBotChat, createTelegramChat, type BotChatDeps, type TelegramChatDeps, type WebSavedMessage } from "../src/web/bot-turn";
import { isolateShellEnv } from "./shell-env";

const GROUP = "-100777";
const DM = "4711";
const WEB_UUID = "0c1a2b3c-0000-4000-8000-000000000000";
const WEB = `web:${WEB_UUID}`;
const TEXT = "Die Seite ist fertig.";

// Echte Pfade: unter macOS ist der Temp-Ordner ein Symlink nach /private
const tempDir = (name: string) => realpathSync(mkdtempSync(join(tmpdir(), `tybo-bauordner-turn-${name}-`)));
/** Echter Pfad des Bauordners */
const bau = tempDir("bau");
/** Ordner daneben, gehört nicht zum Bauordner */
const aussen = tempDir("aussen");
/** Ablage für die Kopien vor dem Versand (stagingDir) */
const ablage = tempDir("ablage");
/** Ziele und Sperren der Rückfragen */
const zustand = tempDir("zustand");
/** Home für die Gegenproben mit dem Stand des Prozesses */
const heim = tempDir("heim");
// Der Unterordner ist das Zeichen, dass die Einrichtung den Bauordner angelegt hat
mkdirSync(join(bau, BUILD_FOLDER_STATE_DIR));

afterAll(() => {
  setChoicesFileForTests(null);
  for (const dir of [bau, aussen, ablage, zustand, heim]) rmSync(dir, { recursive: true, force: true });
});

// Ohne diese Variablen ist der Bauordner im Prozess aus. Die Preload-Datei entfernt sie; ohne sie sorgt die Datei selbst dafür.
isolateShellEnv(Object.fromEntries(BUILD_FOLDER_ENV_NAMES.map(name => [name, undefined])));
// Ein laufender tybo vererbt seinen Projektordner (GO_PROJECT_ROOT) an Unterprozesse, und die Preload-Datei lässt ihn stehen.
// Der Stand des Bauordners schützte diesen Ordner sonst mit, und die Kosten-Ablage der Motorläufe läse dort ihre
// Altdatei: kein Test soll am Ordner eines laufenden Bots hängen.
isolateShellEnv({ GO_PROJECT_ROOT: undefined });

/** Setzt Variablen für die Dauer von run und stellt danach den alten Zustand wieder her */
async function withEnv<T>(values: Record<string, string | undefined>, run: () => T | Promise<T>): Promise<T> {
  const saved = Object.keys(values).map(name => [name, process.env[name]] as const);
  const apply = (name: string, value: string | undefined) => {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  };
  try {
    for (const [name, value] of Object.entries(values)) apply(name, value);
    return await run();
  } finally {
    for (const [name, value] of saved) apply(name, value);
  }
}

/** Über die Umgebung eingeschaltet wie im Betrieb; „nur Dateien“ liest keine Claude-Einstellungen */
const enabled = (): Record<string, string | undefined> => ({
  HOME: heim, [BUILD_FOLDER_ENABLED]: "true", [BUILD_FOLDER_PATH]: bau, [BUILD_FOLDER_COMMANDS]: "aus",
});

function state(over: Partial<BuildFolderState> = {}): BuildFolderState {
  return {
    enabled: true,
    active: true,
    problem: null,
    path: bau,
    alias: null,
    commands: "files",
    commandsOff: false,
    commandsReason: "",
    packages: false,
    platform: process.platform,
    ...over,
  };
}

/** Datei anlegen (ohne Angabe im Bauordner), liefert ihren Pfad */
function file(name: string, content = "<h1>Hallo</h1>", base = bau): string {
  const path = join(base, name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
  return path;
}

const tag = (path: string) => `[DATEI: ${path}]`;
/** Eine Datei im Bauordner, die es nicht gibt */
const missing = () => join(bau, "fehlt.html");
/** Derselbe Satz wie für eine Datei außerhalb: die Antwort verrät nicht, was woanders liegt */
const MISSING_NOTE = "Datei „fehlt.html“ nicht gesendet: im Bauordner gibt es diese Datei nicht.";

type SendResult = Awaited<ReturnType<BuildFileDeps["send"]>>;
const OK: SendResult = { sent: true, recorded: true };
const FAILED: SendResult = { sent: false, recorded: false, error: { kind: "send", message: "Telegram 500" } };

/** Ein Aufruf der Versand-Attrappe; content ist der Inhalt der Kopie in diesem Augenblick */
interface Sent {
  input: SendAndRecordInput;
  content?: string;
}

interface BuildOptions {
  /** Abweichungen vom eingeschalteten Stand */
  folder?: Partial<BuildFolderState>;
  /** Ergebnis der Versand-Attrappe; darf auch werfen */
  sendResult?: (input: SendAndRecordInput) => SendResult;
}

/** Stand, Versand, Ablage und Log als Attrappen; jeder Versand steht auch in events */
function buildFakes(events: string[], options: BuildOptions = {}) {
  const sends: Sent[] = [];
  const logs: string[] = [];
  const deps: Partial<BuildFileDeps> = {
    state: () => state(options.folder),
    send: async input => {
      events.push(input.file ? `datei:${input.fileName}` : "hinweis");
      sends.push({ input, ...(input.file ? { content: readFileSync(input.file, "utf8") } : {}) });
      return (options.sendResult ?? (() => OK))(input);
    },
    stagingDir: ablage,
    log: line => {
      logs.push(line);
    },
  };
  return { deps, sends, logs };
}

// ---------------------------------------------------------------------------
// 1. Gemeinsamer Abschluss eines Turns
// ---------------------------------------------------------------------------

function question(events: string[]): TurnQuestion {
  return {
    question: "Soll ich?",
    options: ["Ja", "Nein"],
    offer: async () => {
      events.push("offer");
      return { status: "offered" } as unknown as AskOfferOutcome;
    },
  } as unknown as TurnQuestion;
}

interface StageOptions extends BuildOptions {
  /** false: deps.buildFiles fehlt wie im Betrieb, es gilt der Stand des Prozesses */
  buildFiles?: false;
  deps?: Partial<TurnFinishDeps>;
}

function setup(options: StageOptions = {}) {
  const events: string[] = [];
  const saved: Message[] = [];
  const intents: { text: string; target: IntentTarget }[] = [];
  const goals: [string, string, string][] = [];
  const threads: unknown[][] = [];
  const errors: string[] = [];
  const shown: { text: string; complete: string }[] = [];
  const files = buildFakes(events, options);
  const deps: TurnFinishDeps = {
    ...(options.buildFiles === false ? {} : { buildFiles: files.deps }),
    saveMessage: async message => {
      events.push("save");
      saved.push(message);
    },
    processIntents: async (text, _tools, target) => {
      events.push("intents");
      intents.push({ text, target });
    },
    onGoalTurn: (key, agent, reply) => {
      events.push("goal");
      goals.push([key, agent, reply]);
    },
    // wie consultViaAgentBots: Antwort zustellen, dann delivered
    invoke: async (_from, invocation, _chatId, _topicId, delivered) => {
      events.push(`invoke:${invocation.targetAgent}`);
      await delivered(invocation.targetAgent, `Antwort von ${invocation.targetAgent}`);
    },
    invokeBudget: 3,
    noteThreads: (...args) => {
      events.push("threads");
      threads.push(args);
    },
    logError: message => {
      errors.push(message);
    },
    ...options.deps,
  };
  const send = async (text: string, complete: string) => {
    events.push(`send:${text}`);
    shown.push({ text, complete });
  };
  return { events, saved, intents, goals, threads, errors, shown, sends: files.sends, logs: files.logs, deps, send };
}

function turn(s: ReturnType<typeof setup>, extra: Partial<FinishedTurn> = {}): FinishedTurn {
  return { chatId: GROUP, topicId: 7, agentName: "general", reply: "Antwort", metadata: { agent: "general", topicId: 7 }, send: s.send, ...extra };
}

describe("gemeinsamer Abschluss eines Turns mit Bauordner", () => {
  test("Text und Tag: gespeichert, geprüft und gezeigt wird die Antwort ohne Tag", async () => {
    const s = setup();
    const stages = await createTurnStages(s.deps)(turn(s, { reply: `${TEXT}\n\n${tag(file("seite.html"))}` }));
    expect(s.saved).toEqual([{ chat_id: GROUP, role: "assistant", content: TEXT, metadata: { agent: "general", topicId: 7 } }]);
    expect(s.shown).toEqual([{ text: TEXT, complete: TEXT }]);
    // Merk-Tor, /goal und der Verlauf im Browser sehen dieselbe Fassung
    expect(s.intents.map(i => i.text)).toEqual([TEXT]);
    expect(s.goals).toEqual([[`topic:${GROUP}:7`, "general", TEXT]]);
    expect(stages.reply).toBe(TEXT);
  });

  test("die Datei geht erst im Abschluss (settle) raus: nach dem Text, an Chat und Topic des Turns", async () => {
    const s = setup();
    const stages = await createTurnStages(s.deps)(turn(s, { reply: `${TEXT}\n\n${tag(file("seite.html", "<h1>Hallo Welt</h1>"))}` }));
    // Stufe 1 ist durch, der Text ist draußen: noch kein Versand
    expect(s.events).toEqual(["save", "intents", "goal", `send:${TEXT}`]);
    expect(s.sends).toEqual([]);
    // Ohne Rückfrage und Fäden: allein die Datei gibt settle etwas zu tun
    expect(stages.settles).toBe(true);

    await stages.settle();
    expect(s.events).toEqual(["save", "intents", "goal", `send:${TEXT}`, "datei:seite.html"]);
    expect(s.sends).toHaveLength(1);
    expect(s.sends[0].input).toEqual({ chatId: GROUP, topicId: 7, source: "bauordner", file: expect.any(String), fileName: "seite.html" });
    // Gesendet wird eine Kopie aus der Ablage, die danach wieder weg ist
    expect((s.sends[0].input.file ?? "").startsWith(ablage + sep)).toBe(true);
    expect(s.sends[0].content).toBe("<h1>Hallo Welt</h1>");
    expect(readdirSync(ablage)).toEqual([]);
    expect(s.logs).toEqual([]);
  });

  test("in einem Zug wie Telegram (createTurnFinish): Text, Datei, Rückfrage, Fäden", async () => {
    const s = setup();
    await createTurnFinish(s.deps)(turn(s, {
      reply: `${TEXT}\n\n${tag(file("seite.html"))}`,
      question: question(s.events),
      threads: { userText: "Bau mir eine Seite", startedAt: 5 },
    }));
    expect(s.events).toEqual(["save", "intents", "goal", `send:${TEXT}`, "datei:seite.html", "offer", "threads"]);
    // Auch die Fäden-Erkennung sieht die Antwort ohne Tag
    expect(s.threads).toEqual([[GROUP, 7, "Bau mir eine Seite", TEXT, 5]]);
  });

  test("Reihenfolge der WebUI (showBeforeIntents): zeigen vor den Merk-Tags, die Datei erst in settle", async () => {
    const s = setup({ deps: { showBeforeIntents: true } });
    const stages = await createTurnStages(s.deps)(turn(s, { reply: `${TEXT}\n\n${tag(file("seite.html"))}` }));
    expect(s.events).toEqual(["save", `send:${TEXT}`, "intents", "goal"]);
    await stages.settle();
    expect(s.events).toEqual(["save", `send:${TEXT}`, "intents", "goal", "datei:seite.html"]);
  });

  test("mit [INVOKE:]: eigener Text ohne beide Tags, die Datei nach den befragten Agenten", async () => {
    const s = setup();
    await createTurnFinish(s.deps)(turn(s, { reply: `Ich frage nach.\n[INVOKE:finance|Was kostet das?]\n${tag(file("seite.html"))}` }));
    expect(s.events).toEqual(["save", "intents", "goal", "send:Ich frage nach.", "invoke:finance", "save", "datei:seite.html"]);
    // Gespeichert bleibt der Auftrag an den Agenten, der Datei-Tag nicht
    expect(s.saved[0].content).toBe("Ich frage nach.\n[INVOKE:finance|Was kostet das?]");
    expect(s.shown).toEqual([{ text: "Ich frage nach.", complete: "Ich frage nach.\n[INVOKE:finance|Was kostet das?]" }]);
  });

  test("Direktchat ohne Topic: Zustellung ohne topicId", async () => {
    const s = setup();
    const stages = await createTurnStages(s.deps)(turn(s, {
      chatId: DM, topicId: undefined, metadata: { agent: "general" }, reply: `${TEXT}\n\n${tag(file("seite.html"))}`,
    }));
    await stages.settle();
    expect(s.sends).toHaveLength(1);
    expect(s.sends[0].input.chatId).toBe(DM);
    expect("topicId" in s.sends[0].input).toBe(false);
  });

  test("Turn ohne Telegram in einem Telegram-Gespräch: Tag weg, nichts dorthin gesendet, eine Log-Zeile", async () => {
    const s = setup();
    const stages = await createTurnStages(s.deps)(turn(s, {
      reply: `${TEXT}\n\n${tag(file("seite.html"))}`, noTelegram: { conversationId: "abc" },
    }));
    expect(s.saved[0].content).toBe(TEXT);
    await stages.settle();
    expect(s.sends).toEqual([]);
    expect(s.logs).toHaveLength(1);
    expect(readdirSync(ablage)).toEqual([]);
  });

  test("Turn ohne Telegram in einem Web-Gespräch: die Datei geht in dieses Gespräch", async () => {
    const s = setup();
    const stages = await createTurnStages(s.deps)(turn(s, {
      chatId: WEB, topicId: undefined, metadata: { agent: "general" }, origin: "Web-Gespräch",
      noTelegram: { conversationId: WEB_UUID }, reply: `${TEXT}\n\n${tag(file("seite.html"))}`,
    }));
    await stages.settle();
    expect(s.sends.map(sent => sent.input)).toEqual([{ chatId: WEB, source: "bauordner", file: expect.any(String), fileName: "seite.html" }]);
    expect(s.logs).toEqual([]);
  });

  test("abgelehnte Datei: der Satz dazu steht in der gespeicherten und gezeigten Antwort, settle hat nichts zu tun", async () => {
    const outside = file("fremd.txt", "nicht für den Chat", aussen);
    const s = setup();
    const stages = await createTurnStages(s.deps)(turn(s, { reply: `${TEXT}\n\n${tag(outside)}` }));
    const expected = `${TEXT}\n\nDatei „fremd.txt“ nicht gesendet: im Bauordner gibt es diese Datei nicht.`;
    expect(s.saved[0].content).toBe(expected);
    expect(s.shown).toEqual([{ text: expected, complete: expected }]);
    expect(s.intents.map(i => i.text)).toEqual([expected]);
    expect(stages.reply).toBe(expected);
    expect(stages.settles).toBe(false);
    await stages.settle();
    expect(s.sends).toEqual([]);
  });

  test("Antwort nur aus dem Tag: gespeichert und gezeigt wird „Hier ist die Datei.“, nie ein leerer Text", async () => {
    const s = setup();
    const stages = await createTurnStages(s.deps)(turn(s, { reply: tag(file("seite.html")) }));
    expect(s.saved[0].content).toBe("Hier ist die Datei.");
    expect(s.shown).toEqual([{ text: "Hier ist die Datei.", complete: "Hier ist die Datei." }]);
    await stages.settle();
    expect(s.sends.map(sent => sent.input.fileName)).toEqual(["seite.html"]);
  });

  const failures: [string, (input: SendAndRecordInput) => SendResult][] = [
    ["der Versand meldet einen Fehler", input => (input.file ? FAILED : OK)],
    ["der Versand wirft", input => {
      if (input.file) throw new Error("Netz weg");
      return OK;
    }],
  ];
  for (const [label, sendResult] of failures) {
    test(`${label}: Hinweis im selben Gespräch, Rückfrage und Fäden laufen trotzdem`, async () => {
      const s = setup({ sendResult });
      await createTurnFinish(s.deps)(turn(s, {
        reply: `${TEXT}\n\n${tag(file("seite.html"))}`,
        question: question(s.events),
        threads: { userText: "Bau mir eine Seite", startedAt: 5 },
      }));
      expect(s.events).toEqual(["save", "intents", "goal", `send:${TEXT}`, "datei:seite.html", "hinweis", "offer", "threads"]);
      expect(s.sends[1].input).toEqual({
        chatId: GROUP, topicId: 7, source: "bauordner", text: expect.stringContaining("„seite.html“"), format: "plain",
      });
      expect(s.sends[1].input.text).toContain("liegt weiter im Bauordner");
      expect(s.errors).toEqual([]);
      expect(readdirSync(ablage)).toEqual([]);
    });
  }
});

describe("gemeinsamer Abschluss eines Turns: Bauordner aus", () => {
  /** Nichts verändert, nichts zu tun, nichts gesendet */
  async function expectUntouched(s: ReturnType<typeof setup>, reply: string): Promise<void> {
    const stages = await createTurnStages(s.deps)(turn(s, { reply }));
    expect(s.saved).toEqual([{ chat_id: GROUP, role: "assistant", content: reply, metadata: { agent: "general", topicId: 7 } }]);
    expect(s.shown).toEqual([{ text: reply, complete: reply }]);
    expect(s.intents.map(i => i.text)).toEqual([reply]);
    expect(s.goals).toEqual([[`topic:${GROUP}:7`, "general", reply]]);
    expect(stages.reply).toBe(reply);
    expect(stages.settles).toBe(false);
    await stages.settle();
    expect(s.events).toEqual(["save", "intents", "goal", `send:${reply}`]);
    expect(s.sends).toEqual([]);
    expect(readdirSync(ablage)).toEqual([]);
  }

  test("Standard ohne deps.buildFiles (Stand des Prozesses): Antwort samt Tag unverändert, kein Versand", async () => {
    expect(process.env[BUILD_FOLDER_ENABLED]).toBeUndefined();
    await expectUntouched(setup({ buildFiles: false }), `${TEXT}\n\n[DATEI: /x/y.html]`);
    // auch wenn der Tag auf eine vorhandene Datei im Ordner zeigt und Leerraum am Zeilenende steht
    await expectUntouched(setup({ buildFiles: false }), `${TEXT}  \n\n\n\n${tag(file("seite.html"))}\n`);
  });

  const off: [string, Partial<BuildFolderState>][] = [
    ["ausgeschaltet", { enabled: false, active: false, path: null }],
    ["eingeschaltet, aber nicht aktiv", { active: false, problem: "Der Ordner ist nicht eingerichtet.", path: null }],
  ];
  for (const [label, folder] of off) {
    test(`mit deps.buildFiles, Stand ${label}: Antwort samt Tag unverändert, kein Versand`, async () => {
      await expectUntouched(setup({ folder }), `${TEXT}\n\n${tag(file("seite.html"))}`);
    });
  }

  test("Gegenprobe: derselbe Standard nimmt den Tag heraus, sobald der Bauordner im Prozess eingeschaltet ist", async () => {
    await withEnv(enabled(), async () => {
      expect(currentBuildFolder()).toMatchObject({ active: true, path: bau });
      const s = setup({ buildFiles: false });
      const stages = await createTurnStages(s.deps)(turn(s, { reply: `${TEXT}\n\n${tag(missing())}` }));
      const expected = `${TEXT}\n\n${MISSING_NOTE}`;
      expect(s.saved[0].content).toBe(expected);
      expect(s.shown).toEqual([{ text: expected, complete: expected }]);
      expect(stages.reply).toBe(expected);
      // Keine geprüfte Datei: settle hat nichts zu tun, die echte Outbox wird nie gefragt
      expect(stages.settles).toBe(false);
    });
  });
});

// ---------------------------------------------------------------------------
// 2. Ziel-Turn
// ---------------------------------------------------------------------------

describe("Ziel-Turn (/goal)", () => {
  const TOPIC_GOAL = { sessionKey: "topic:-100:1061", chatId: "-100", topicId: 1061 };
  const DM_GOAL = { sessionKey: `dm:${DM}`, chatId: DM };
  let storeNo = 0;

  afterEach(async () => {
    for (const goal of [TOPIC_GOAL, DM_GOAL]) await clearGoal(goal.sessionKey);
  });
  // bun führt alle Testdateien in einem Prozess aus: Die Attrappen dieser Datei bleiben nicht verdrahtet.
  // Ein abgebrochener Turn pausiert ein Ziel sofort, es folgt nie ein Richter.
  afterAll(() => {
    initGoalEngine({
      callAgent: async () => ({ text: "", aborted: true }),
      sendAsAgent: async () => undefined,
      sendStatus: async () => undefined,
      saveMessage: async () => true,
    });
  });

  /**
   * Genau ein Arbeits-Turn des Ziels mit dieser Antwort des Agenten. Das Ziel
   * endet beim Speichern der Antwort: so prüft danach kein Richter, es läuft
   * also kein Modell. Die Zustellung der Dateien folgt trotzdem.
   */
  async function goalTurn(
    reply: string,
    options: { target?: { sessionKey: string; chatId: string; topicId?: number }; take?: (events: string[]) => GoalEngineDeps["takeBuildFiles"] } = {},
  ) {
    const target = options.target ?? TOPIC_GOAL;
    const events: string[] = [];
    const shown: { chatId: string; topicId?: number; text: string }[] = [];
    const saved: Message[] = [];
    const statuses: GoalStatusMessage[] = [];
    let turns = 0;
    const take = options.take?.(events);
    configureGoalStore({ file: join(zustand, `goals-${++storeNo}.json`) });
    initGoalEngine({
      callAgent: async () => {
        turns++;
        return { text: reply, aborted: false };
      },
      sendAsAgent: async (goal, text) => {
        events.push("text");
        shown.push({ chatId: goal.chatId, ...(goal.topicId !== undefined ? { topicId: goal.topicId } : {}), text });
      },
      sendStatus: async (_goal, message) => {
        statuses.push(message);
      },
      saveMessage: async message => {
        events.push("save");
        saved.push(message);
        await clearGoal(target.sessionKey);
        return true;
      },
      ...(take ? { takeBuildFiles: take } : {}),
    });
    await setGoal({ ...target, agentName: "general", goal: "Eine Seite bauen" });
    await startGoalWork(target.sessionKey);
    // Der Turn lief genau einmal, ohne Richter und ohne Pause
    expect(turns).toBe(1);
    expect(statuses.map(message => message.kind)).toEqual(["turn"]);
    expect(await getGoal(target.sessionKey)).toBeUndefined();
    expect(isGoalLoopRunning(target.sessionKey)).toBe(false);
    return { events, shown, saved };
  }

  /** Das echte takeBuildFiles mit eingeschaltetem Stand und Versand-Attrappe; hält fest, wohin deliver geht */
  function injected() {
    const delivered: BuildFileTarget[] = [];
    let files: ReturnType<typeof buildFakes> | undefined;
    const take = (events: string[]): GoalEngineDeps["takeBuildFiles"] => {
      const fakes = buildFakes(events);
      files = fakes;
      return reply => {
        const built = takeBuildFiles(reply, fakes.deps);
        return {
          ...built,
          deliver: async target => {
            delivered.push(target);
            await built.deliver(target);
          },
        };
      };
    };
    return { take, delivered, sends: () => files?.sends ?? [] };
  }

  test("hereingereichtes takeBuildFiles: Tag aus gesendeter und gespeicherter Antwort, deliver mit Chat und Topic des Ziels", async () => {
    const build = injected();
    const g = await goalTurn(`${TEXT}\n\n${tag(file("seite.html", "<h1>Ziel</h1>"))}`, { take: build.take });
    expect(g.shown).toEqual([{ chatId: "-100", topicId: 1061, text: TEXT }]);
    expect(g.saved).toEqual([{ chat_id: "-100", role: "assistant", content: TEXT, metadata: { agent: "general", topicId: 1061, type: "goal_turn" } }]);
    expect(build.delivered).toEqual([{ chatId: "-100", topicId: 1061 }]);
    // Die Datei folgt dem Text und dem Speichern, in dasselbe Gespräch
    expect(g.events).toEqual(["text", "save", "datei:seite.html"]);
    expect(build.sends().map(sent => sent.input)).toEqual([
      { chatId: "-100", topicId: 1061, source: "bauordner", file: expect.any(String), fileName: "seite.html" },
    ]);
    expect(build.sends()[0].content).toBe("<h1>Ziel</h1>");
    expect(readdirSync(ablage)).toEqual([]);
  });

  test("Ziel im Direktchat: deliver ohne topicId", async () => {
    const build = injected();
    const g = await goalTurn(`${TEXT}\n\n${tag(file("seite.html"))}`, { target: DM_GOAL, take: build.take });
    expect(g.shown).toEqual([{ chatId: DM, text: TEXT }]);
    expect(build.delivered).toStrictEqual([{ chatId: DM }]);
    expect(build.sends().map(sent => sent.input)).toEqual([{ chatId: DM, source: "bauordner", file: expect.any(String), fileName: "seite.html" }]);
  });

  test("Standard ohne hereingereichtes takeBuildFiles, Bauordner aus: Antwort samt Tag unverändert", async () => {
    expect(process.env[BUILD_FOLDER_ENABLED]).toBeUndefined();
    const reply = `${TEXT}\n\n[DATEI: /x/y.html]`;
    const g = await goalTurn(reply);
    expect(g.shown).toEqual([{ chatId: "-100", topicId: 1061, text: reply }]);
    expect(g.saved.map(message => message.content)).toEqual([reply]);
    expect(g.events).toEqual(["text", "save"]);
  });

  test("Gegenprobe: derselbe Standard nimmt den Tag heraus, sobald der Bauordner im Prozess eingeschaltet ist", async () => {
    await withEnv(enabled(), async () => {
      expect(currentBuildFolder()).toMatchObject({ active: true, path: bau });
      const g = await goalTurn(`${TEXT}\n\n${tag(missing())}`);
      const expected = `${TEXT}\n\n${MISSING_NOTE}`;
      expect(g.shown).toEqual([{ chatId: "-100", topicId: 1061, text: expected }]);
      expect(g.saved.map(message => message.content)).toEqual([expected]);
    });
  });
});

// ---------------------------------------------------------------------------
// 3. Antwort nach einer Rückfrage
// ---------------------------------------------------------------------------

describe("Antwort nach einer Rückfrage (ask-choices)", () => {
  const TASK = "auftrag-1061";
  const ASK = "0123456789ab";
  const conversation: ChoiceConversation = { type: "telegram", chatId: GROUP, topicId: 7 };

  /** Ein Klick auf „Ja, bauen“ setzt den Auftrag fort; der Motor antwortet mit reply */
  async function answered(reply: string) {
    // Die Sperre des Auftrags liegt neben dem Register: nie im Arbeitsordner
    setChoicesFileForTests(join(zustand, "choices.json"));
    const at = new Date().toISOString();
    const rows = new Map<string, AsyncTask>([[TASK, {
      id: TASK,
      created_at: at,
      updated_at: at,
      chat_id: GROUP,
      thread_id: 7,
      original_prompt: "Bau mir eine Seite",
      status: "needs_input",
      pending_question: "Soll ich die Seite bauen?",
      pending_options: [{ label: "Ja, bauen", value: "o0" }],
      metadata: { ask_id: ASK, agent_name: "general", engine: "claude", model: "modell-der-frage" },
    }]]);
    const store = {
      async update(taskId: string, changes: TaskChanges) {
        const row = rows.get(taskId);
        if (!row) return false;
        // Wie Supabase: undefined löscht kein Feld
        rows.set(taskId, { ...row, ...Object.fromEntries(Object.entries(changes).filter(([, value]) => value !== undefined)) });
        return true;
      },
      async byId(taskId: string) {
        const row = rows.get(taskId);
        return row ? structuredClone(row) : null;
      },
    } as unknown as TaskStore;

    const saved: { chat_id: string; content: string; metadata: Record<string, unknown> }[] = [];
    const shown: { conversation: ChoiceConversation; text: string }[] = [];
    const intents: string[] = [];
    const notices: string[] = [];
    const followUps: string[] = [];
    const logs: string[] = [];
    const ask = createAskChoices({
      notify: async (_conversation, text) => {
        notices.push(text);
      },
      deliver: async (place, text) => {
        shown.push({ conversation: place, text });
        return true;
      },
      saveMessage: async message => {
        saved.push(message);
        return true;
      },
      processIntents: async text => {
        intents.push(text);
      },
      tasks: () => store,
      // Motor-Attrappe: die Session der Frage antwortet
      resume: async () => ({
        status: "done",
        result: { engine: "claude", text: reply, isError: false },
        resumeId: "sitzung-der-frage",
        agent: "general",
        engine: "claude",
        model: "modell-der-frage",
      }),
      offer: async next => {
        followUps.push(next.question);
        return { status: "invalid" };
      },
      log: line => {
        logs.push(line);
      },
    });
    const choice: Choice = {
      id: "frage1061",
      kind: "ask",
      conversation,
      text: "Soll ich die Seite bauen?",
      options: [{ key: "o0", label: "Ja, bauen" }],
      state: "done",
      result: { key: "o0", label: "Ja, bauen", via: "telegram", at: Date.now() },
      createdAt: Date.now(),
      ref: askRef(TASK, ASK),
    };
    await ask.handler(choice);
    return { saved, shown, intents, notices, followUps, logs, task: rows.get(TASK) };
  }

  /** Der Auftrag ist ohne Fehlermeldung und ohne Folgefrage fortgesetzt und abgeschlossen */
  function expectCompleted(a: Awaited<ReturnType<typeof answered>>, result: string): void {
    expect(a.task).toMatchObject({ status: "completed", result });
    expect(a.notices).toEqual([]);
    expect(a.followUps).toEqual([]);
    expect(a.logs).toEqual([expect.stringContaining("fortgesetzt über claude")]);
  }

  test("Bauordner aus: eine Antwort mit [DATEI: /x/y.html] geht unverändert durch", async () => {
    expect(process.env[BUILD_FOLDER_ENABLED]).toBeUndefined();
    const reply = `${TEXT}\n\n[DATEI: /x/y.html]`;
    const a = await answered(reply);
    expect(a.saved.map(message => message.content)).toEqual([reply]);
    expect(a.shown).toEqual([{ conversation, text: reply }]);
    expect(a.intents).toEqual([reply]);
    expectCompleted(a, reply);
  });

  test("Gegenprobe: mit eingeschaltetem Bauordner im Prozess ist der Tag aus der gespeicherten und gezeigten Antwort", async () => {
    await withEnv(enabled(), async () => {
      expect(currentBuildFolder()).toMatchObject({ active: true, path: bau });
      const a = await answered(`${TEXT}\n\n${tag(missing())}`);
      const expected = `${TEXT}\n\n${MISSING_NOTE}`;
      expect(a.saved.map(message => message.content)).toEqual([expected]);
      expect(a.shown).toEqual([{ conversation, text: expected }]);
      expect(a.intents).toEqual([expected]);
      expectCompleted(a, expected);
    });
  });
});

// ---------------------------------------------------------------------------
// 4. Freigabe je Turn: Chat-Kern
// ---------------------------------------------------------------------------

const REQUEST = "Bau mir eine Seite";
const QUIET: TurnSink = { progress: () => {}, notice: () => {} };
const READY: EngineStatus = { engine: "claude", checked: true, installed: true, loggedIn: true };

/** Eine Anfrage an einen Motor, mit dem Motor, der sie bekam */
interface EngineCall extends EngineRequest {
  engine: EngineId;
}
type FreshPromptOptions = Parameters<ChatTurnDeps["buildPromptContext"]>[0];
type ResumePromptOptions = Parameters<ChatTurnDeps["buildResumePrompt"]>[0];

let stateNo = 0;
/**
 * Einstellungen und Sessions je Test in eigenen Dateien im Temp-Ordner: kein
 * Test sieht die Session eines anderen, keiner liest die Einstellungen des
 * Arbeitsordners. console.error und console.warn sind stumm, denn
 * gescheiterte Läufe melden sich dort mit Absicht.
 */
function isolateTurnState(): void {
  let spies: ReturnType<typeof spyOn>[] = [];
  beforeEach(() => {
    stateNo++;
    setSettingsPath(join(zustand, `settings-${stateNo}.json`));
    setSessionsFileForTests(join(zustand, `sessions-${stateNo}.json`));
    resetEngineChoiceForTests();
    spies = [spyOn(console, "error").mockImplementation(() => {}), spyOn(console, "warn").mockImplementation(() => {})];
  });
  afterEach(() => {
    for (const spy of spies) spy.mockRestore();
    setSettingsPath();
    setSessionsFileForTests(null);
  });
}

/**
 * Chat-Kern mit Attrappen für Motoren, Prompt-Bau und Fallback; Session-Ablage
 * und Einstellungen sind echt (isolateTurnState). calls hält jede Anfrage an
 * einen Motor fest, fresh und resumed die Optionen der beiden Prompt-Bauer.
 * claude ersetzt die Attrappe für Claude Code.
 */
function core(claude?: Engine) {
  const calls: EngineCall[] = [];
  const fresh: FreshPromptOptions[] = [];
  const resumed: ResumePromptOptions[] = [];
  /** Abweichungen der nächsten Antworten je Motor, in der Reihenfolge der Aufrufe */
  const replies: Partial<Record<EngineId, Partial<EngineResult>[]>> = {};
  const fakeEngine = (id: EngineId): Engine => {
    let n = 0;
    return {
      id,
      describe: () => `Attrappe ${id}`,
      async run(request) {
        calls.push({ ...request, engine: id });
        n++;
        return { engine: id, text: `antwort-${id}`, sessionId: `${id}-s${n}`, isError: false, ...replies[id]?.shift() };
      },
    };
  };
  const engines: Record<EngineId, Engine> = {
    claude: claude ?? fakeEngine("claude"),
    codex: fakeEngine("codex"),
    opencode: fakeEngine("opencode"),
    api: fakeEngine("api"),
    agy: fakeEngine("agy"),
  };
  const deps: Partial<ChatTurnDeps> = {
    getEngine: id => engines[id],
    // Die Motorwahl ist echt, nur die Prüfung der Motoren nicht: kein Programm wird gestartet
    resolveEngine: (key, d: Partial<EngineChoiceDeps> | undefined, turn) =>
      resolveEngine(key, { ...d, env: () => ({}), checkEngine: async id => ({ ...READY, engine: id }), log: () => {} }, turn),
    forgetEngineCheck: () => {},
    runFallbackChain: async () => ({ text: "Ersatzantwort", source: "none" }),
    buildPromptContext: async options => {
      fresh.push(options);
      return { fullPrompt: `voll: ${options.userMessage}`, fallbackContext: "kontext" };
    },
    buildResumePrompt: async options => {
      resumed.push(options);
      return `fortgesetzt: ${options.userMessage}`;
    },
    isSessionModeEnabled: () => true,
    getResumableSession,
    takeExpiredSession,
    recordSessionTurn,
    getSessionsForKey,
    sessionEpoch,
    resetSession,
    shouldDistill: () => false,
    distillSession: async () => {},
    log: async () => {},
    // ohne eigene Werkzeugliste: nur für solche Agenten gilt der Bauordner
    getAgentConfig: () => ({ model: "claude-agent-modell", effort: "high" }) as ReturnType<ChatTurnDeps["getAgentConfig"]>,
    getSettings,
    resolveStreamingLimits: () => resolveStreamingLimits({}),
    reportSecrets: () => [],
    setTimer: () => 0,
    clearTimer: () => {},
    now: () => 0,
  };
  /** Ein Turn im Direktchat; extra überschreibt Gespräch, Motor und Freigabe */
  const turn = (run: typeof runJsonTurn, extra: Partial<TurnOptions> = {}) =>
    run({ userMessage: REQUEST, chatId: DM, agentName: "general", sink: QUIET, deps, ...extra });
  return { calls, fresh, resumed, replies, turn };
}

describe("Freigabe je Turn im Chat-Kern (TurnOptions.buildFolder)", () => {
  isolateTurnState();

  const runners: [string, typeof runJsonTurn, boolean][] = [
    ["runJsonTurn", runJsonTurn, false],
    ["runStreamingTurn", runStreamingTurn, true],
  ];
  for (const [name, run, streaming] of runners) {
    test(`${name} mit buildFolder: true: Prompt-Bauer und Motor bekommen die Freigabe`, async () => {
      const c = core();
      expect(await c.turn(run, { buildFolder: true })).toBe("antwort-claude");
      expect(c.fresh).toHaveLength(1);
      expect(c.fresh[0].buildFolder).toBe(true);
      expect(c.fresh[0]).toMatchObject({ userMessage: REQUEST, chatId: DM, agentName: "general", engine: "claude" });
      expect(c.resumed).toEqual([]);
      expect(c.calls).toHaveLength(1);
      expect(c.calls[0].buildFolder).toBe(true);
      expect(c.calls[0]).toMatchObject({ engine: "claude", streaming, prompt: `voll: ${REQUEST}` });
    });

    test(`${name} ohne die Angabe (fehlt, false, undefined): das Feld fehlt bei Prompt-Bauer und Motor`, async () => {
      const c = core();
      const plain: Partial<TurnOptions>[] = [{}, { buildFolder: false }, { buildFolder: undefined }];
      // je Fall ein eigenes Gespräch: jeder Turn beginnt frisch
      for (const [i, extra] of plain.entries()) expect(await c.turn(run, { chatId: GROUP, topicId: 20 + i, ...extra })).toBe("antwort-claude");
      expect(c.fresh).toHaveLength(3);
      for (const options of c.fresh) expect("buildFolder" in options).toBe(false);
      expect(c.resumed).toEqual([]);
      expect(c.calls).toHaveLength(3);
      for (const call of c.calls) expect("buildFolder" in call).toBe(false);
    });
  }

  test("fortgesetzte Session: die Freigabe geht an den Fortsetzungs-Prompt und an den Motor, ohne Angabe an keinen von beiden", async () => {
    const c = core();
    await c.turn(runStreamingTurn, { buildFolder: true });
    // Der zweite Turn desselben Gesprächs setzt die Session des ersten fort
    await c.turn(runStreamingTurn, { buildFolder: true });
    expect(c.fresh).toHaveLength(1);
    expect(c.resumed).toHaveLength(1);
    expect(c.resumed[0].buildFolder).toBe(true);
    expect(c.resumed[0]).toMatchObject({ userMessage: REQUEST, chatId: DM, agentName: "general", engine: "claude" });
    expect(c.calls[1]).toMatchObject({ engine: "claude", resumeSessionId: "claude-s1", prompt: `fortgesetzt: ${REQUEST}`, buildFolder: true });

    // Der dritte Turn gibt nicht frei: dieselbe Session, aber kein Feld
    await c.turn(runStreamingTurn);
    expect(c.fresh).toHaveLength(1);
    expect(c.resumed).toHaveLength(2);
    expect("buildFolder" in c.resumed[1]).toBe(false);
    expect(c.calls).toHaveLength(3);
    expect(c.calls[2].resumeSessionId).toBe("claude-s2");
    expect("buildFolder" in c.calls[2]).toBe(false);
  });

  for (const released of [true, false]) {
    const outcome = released ? "die Freigabe steht auch am neuen Prompt und am neuen Lauf" : "ohne Freigabe fehlt das Feld weiter überall";
    test(`gescheitertes Fortsetzen, neuer Versuch mit vollem Prompt: ${outcome}`, async () => {
      const c = core();
      // Der erste Turn legt die Session an, das Fortsetzen im zweiten scheitert, der neue Versuch antwortet
      c.replies.claude = [{}, { text: "", isError: true }, {}];
      const extra: Partial<TurnOptions> = released ? { buildFolder: true } : {};
      await c.turn(runStreamingTurn, extra);
      expect(await c.turn(runStreamingTurn, extra)).toBe("antwort-claude");
      expect(c.resumed).toHaveLength(1);
      expect(c.fresh).toHaveLength(2);
      expect(c.calls.map(call => call.resumeSessionId)).toEqual([undefined, "claude-s1", undefined]);
      if (released) {
        expect(c.resumed[0].buildFolder).toBe(true);
        expect(c.fresh[1].buildFolder).toBe(true);
        expect(c.calls.map(call => call.buildFolder)).toEqual([true, true, true]);
      } else {
        expect("buildFolder" in c.resumed[0]).toBe(false);
        expect("buildFolder" in c.fresh[1]).toBe(false);
        for (const call of c.calls) expect("buildFolder" in call).toBe(false);
      }
    });
  }

  describe("Wechsel auf Claude Code mitten im Turn (OpenCode ist nicht angemeldet)", () => {
    /** Ein Turn mit OpenCode, das sich als nicht angemeldet meldet: Claude Code springt ein */
    async function switched(extra: Partial<TurnOptions>) {
      const c = core();
      c.replies.opencode = [{ text: "", isError: true, errorKind: "auth" }];
      expect(await c.turn(runStreamingTurn, { engine: "opencode", ...extra })).toBe("antwort-claude");
      expect(c.calls.map(call => call.engine)).toEqual(["opencode", "claude"]);
      expect(c.resumed).toEqual([]);
      return c;
    }

    test("freigegeben, Bauordner eingeschaltet: der Prompt wird für Claude Code neu gebaut, mit Freigabe", async () => {
      await withEnv(enabled(), async () => {
        expect(currentBuildFolder()).toMatchObject({ active: true, path: bau });
        const c = await switched({ buildFolder: true });
        // Der Abschnitt zum Bauordner steht nur im Prompt für Claude Code: der für OpenCode gebaute taugt nicht mehr
        expect(c.fresh.map(options => [options.engine, options.buildFolder])).toEqual([["opencode", true], ["claude", true]]);
        expect(c.calls.map(call => call.buildFolder)).toEqual([true, true]);
      });
    });

    test("nicht freigegeben: Claude Code bekommt den schon gebauten Prompt, auch bei eingeschaltetem Bauordner", async () => {
      await withEnv(enabled(), async () => {
        const c = await switched({});
        expect(c.fresh.map(options => options.engine)).toEqual(["opencode"]);
        expect("buildFolder" in c.fresh[0]).toBe(false);
        for (const call of c.calls) expect("buildFolder" in call).toBe(false);
        expect(c.calls[1].prompt).toBe(c.calls[0].prompt);
      });
    });

    test("freigegeben, aber Bauordner aus: kein neuer Prompt, denn keiner der beiden enthielte den Abschnitt", async () => {
      expect(process.env[BUILD_FOLDER_ENABLED]).toBeUndefined();
      const c = await switched({ buildFolder: true });
      expect(c.fresh.map(options => [options.engine, options.buildFolder])).toEqual([["opencode", true]]);
      // Die Freigabe selbst steht trotzdem an beiden Anfragen; ob sie etwas bewirkt, entscheidet der Motor
      expect(c.calls.map(call => call.buildFolder)).toEqual([true, true]);
    });
  });

  test("Gegenprobe bis zum Aufruf von Claude Code: nur der freigegebene Turn bekommt die Rechte für den Bauordner", async () => {
    const started: ClaudeOptions[] = [];
    const start = async (options: ClaudeOptions): Promise<ClaudeResult> => {
      started.push(options);
      return { text: "antwort", sessionId: `sitzung-${started.length}`, isError: false };
    };
    // Der echte Motor Claude Code; nur der Start des Programms ist eine Attrappe
    const c = core(createClaudeEngine({ callClaude: start, callClaudeStreaming: start }));
    await withEnv(enabled(), async () => {
      await c.turn(runJsonTurn, { chatId: GROUP, topicId: 31, buildFolder: true });
      await c.turn(runJsonTurn, { chatId: GROUP, topicId: 32 });
    });
    // Bauordner aus: auch die Freigabe gibt nichts mit
    await c.turn(runJsonTurn, { chatId: GROUP, topicId: 33, buildFolder: true });

    expect(started).toHaveLength(3);
    // Die Rechte gelten nur im Projektordner, und dort läuft der Chat-Kern
    expect(started[0].cwd).toBe(process.cwd());
    // Betrieb „nur Dateien“: Lesen und Ändern im Bauordner, keine Sandbox, keine Umgebungsdatei für Befehle
    const rule = rulePath(bau, process.platform);
    expect(JSON.parse(started[0].settings ?? "null")).toEqual({ permissions: { allow: [`Read(${rule}/**)`, `Edit(${rule}/**)`] } });
    for (const options of started) expect("shellEnvFile" in options).toBe(false);
    expect("settings" in started[1]).toBe(false);
    expect("settings" in started[2]).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// 5. Freigabe-Stellen
// ---------------------------------------------------------------------------

describe("Modellaufrufe des Bots (createBotTurns): Freigabe nur, wo der Aufrufer sie verlangt", () => {
  function botTurns() {
    const calls: { kind: "json" | "stream"; options: TurnOptions }[] = [];
    const deps: BotTurnsDeps<string> = {
      runJson: async options => {
        calls.push({ kind: "json", options });
        return "json-antwort";
      },
      runStreaming: async options => {
        calls.push({ kind: "stream", options });
        return "stream-antwort";
      },
      runExecution: async (_key, _agent, run) => run(),
      isAbort: () => false,
      allowedTools: () => undefined,
      rememberSession: async () => {},
      sendAsAgent: async () => {},
      progressSink: () => QUIET,
    };
    return { turns: createBotTurns(deps), calls };
  }

  test("ask und askWithProgress reichen extras.buildFolder als buildFolder: true an den Chat-Kern", async () => {
    const b = botTurns();
    expect(await b.turns.ask(REQUEST, GROUP, "general", 7, { buildFolder: true })).toBe("json-antwort");
    expect(await b.turns.askWithProgress("ctx", REQUEST, GROUP, "general", 7, { buildFolder: true })).toBe("stream-antwort");
    expect(b.calls.map(call => [call.kind, call.options.buildFolder])).toEqual([["json", true], ["stream", true]]);
    for (const call of b.calls) expect(call.options).toMatchObject({ userMessage: REQUEST, chatId: GROUP, agentName: "general", topicId: 7 });
  });

  test("ohne die Angabe (keine extras, fehlt, false, undefined) fehlt das Feld auf beiden Wegen", async () => {
    const b = botTurns();
    const plain: (TurnExtras | undefined)[] = [undefined, {}, { buildFolder: false }, { buildFolder: undefined }];
    for (const extras of plain) {
      await b.turns.ask(REQUEST, GROUP, "general", 7, extras);
      await b.turns.askWithProgress("ctx", REQUEST, GROUP, "general", 7, extras);
    }
    expect(b.calls).toHaveLength(8);
    for (const call of b.calls) expect("buildFolder" in call.options).toBe(false);
  });

  test("die übrigen Angaben eines Turns geben nichts frei: Rückfrage, Hinweis, fremde Eingabe, Nachricht", async () => {
    const b = botTurns();
    const extras: TurnExtras = { onQuestion: () => {}, turnHint: "Offener Faden", foreignInput: "Upload", currentMessageId: "nachricht-1" };
    await b.turns.ask(REQUEST, GROUP, "general", 7, extras);
    await b.turns.askWithProgress("ctx", REQUEST, GROUP, "general", 7, extras);
    for (const call of b.calls) {
      expect(call.options).toMatchObject({ turnHint: "Offener Faden", foreignInput: "Upload", currentMessageId: "nachricht-1" });
      expect(call.options.onQuestion).toBeFunction();
      expect("buildFolder" in call.options).toBe(false);
    }
  });

  test("Ziel-Turn (goalAgentCall): ein JSON-Turn mit Freigabe im Gespräch des Ziels", async () => {
    const b = botTurns();
    const call = goalAgentCall(b.turns, turnInfoCollector);
    expect(await call("Arbeite weiter am Ziel", { chatId: GROUP, agentName: "general", topicId: 1061 })).toMatchObject({ text: "json-antwort", aborted: false });
    expect(b.calls).toHaveLength(1);
    expect(b.calls[0].kind).toBe("json");
    expect(b.calls[0].options.buildFolder).toBe(true);
    expect(b.calls[0].options).toMatchObject({ userMessage: "Arbeite weiter am Ziel", chatId: GROUP, agentName: "general", topicId: 1061 });
  });
});

describe("Antwort auf eine Rückfrage (resumeMacTask): Freigabe am Motor und an der Übergabe", () => {
  const ASKED: AsyncTask = {
    id: "auftrag-1061",
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
    chat_id: GROUP,
    thread_id: 7,
    original_prompt: REQUEST,
    status: "running",
    session_id: "sitzung-der-frage",
    metadata: { agent_name: "general", engine: "claude", model: "modell-der-frage" },
  };

  /** Echtes resumeMacTask mit echter Sperre des Gesprächs; Motor, Sessions und Einstellungen sind Attrappen */
  function resumeFakes(reply = "Die Seite steht.", over: Partial<TaskResumeDeps> = {}) {
    const runs: EngineCall[] = [];
    const deps: Partial<TaskResumeDeps> = {
      runExecution,
      getEngine: (id): Engine => ({
        id,
        describe: () => `Attrappe ${id}`,
        async run(request) {
          runs.push({ ...request, engine: id });
          return { engine: id, text: reply, sessionId: request.resumeSessionId, isError: false };
        },
      }),
      isSessionModeEnabled: () => false,
      getResumableSession: async () => undefined,
      sessionEpoch: () => 0,
      finalizeClaudeSession: async () => true,
      getSettings: () => ({}),
      readSwitchState: () => ({ version: 1, blocks: [], counters: [] }),
      scheduleClaudeUsageAfterChat: () => {},
      resolveModel: () => "modell-von-heute",
      resolveEffort: () => undefined,
      allowedTools: () => undefined,
      cwd: zustand,
      ...over,
    };
    return { deps, runs };
  }

  test("die Session der Frage wird mit Freigabe fortgesetzt, wenn der Aufrufer sie gibt (letzte Angabe)", async () => {
    const s = resumeFakes();
    const outcome = await resumeMacTask(ASKED, GROUP, "Ja, bauen", s.deps, undefined, undefined, true);
    expect(outcome).toMatchObject({ status: "done", via: "resume", resumeId: "sitzung-der-frage", result: { text: "Die Seite steht." } });
    expect(s.runs).toHaveLength(1);
    expect(s.runs[0].buildFolder).toBe(true);
    expect(s.runs[0]).toMatchObject({ engine: "claude", resumeSessionId: "sitzung-der-frage", answersQuestion: true, cwd: zustand, model: "modell-der-frage" });
  });

  test("ohne die Angabe (und mit false) bleibt der Lauf ohne Freigabe, am Motor wie an der Übergabe", async () => {
    for (const release of [undefined, false]) {
      const s = resumeFakes();
      await resumeMacTask(ASKED, GROUP, "Ja, bauen", s.deps, undefined, undefined, release);
      expect(s.runs).toHaveLength(1);
      expect("buildFolder" in s.runs[0]).toBe(false);
      const transfers: TurnOptions[] = [];
      const h = resumeFakes("nie gefragt", {
        getSettings: () => ({ engine: { backups: [{ engine: "codex" }] } }),
        checkEngine: async engine => ({ engine, checked: true, installed: false, loggedIn: false }),
        handoverTurn: async options => {
          transfers.push(options);
          options.onInfo?.({ agent: "general", engine: "codex", durationMs: 1 });
          return "Antwort der Ersatzstufe";
        },
      });
      await resumeMacTask(ASKED, GROUP, "Ja, bauen", h.deps, "telegram", { question: "Soll ich die Seite bauen?", options: ["Ja, bauen"], originalPrompt: REQUEST }, release);
      expect(transfers).toHaveLength(1);
      expect("buildFolder" in transfers[0]).toBe(false);
    }
  });

  test("Übergabe an den Chat-Kern (Motor der Frage nicht bereit, Ersatzstufe eingerichtet): der Turn ist freigegeben", async () => {
    const transfers: TurnOptions[] = [];
    const s = resumeFakes("nie gefragt", {
      getSettings: () => ({ engine: { backups: [{ engine: "codex" }] } }),
      checkEngine: async engine => ({ engine, checked: true, installed: false, loggedIn: false }),
      handoverTurn: async options => {
        transfers.push(options);
        options.onInfo?.({ agent: "general", engine: "codex", durationMs: 1 });
        return "Antwort der Ersatzstufe";
      },
    });
    const outcome = await resumeMacTask(ASKED, GROUP, "Ja, bauen", s.deps, "telegram", {
      question: "Soll ich die Seite bauen?", options: ["Ja, bauen"], originalPrompt: REQUEST,
    }, true);
    expect(outcome).toMatchObject({ status: "done", via: "handover", engine: "codex", result: { text: "Antwort der Ersatzstufe" } });
    // Der Motor der Frage lief nicht; es gab genau eine Übergabe
    expect(s.runs).toEqual([]);
    expect(transfers).toHaveLength(1);
    expect(transfers[0].buildFolder).toBe(true);
    expect(transfers[0]).toMatchObject({ chatId: GROUP, topicId: 7, agentName: "general", channel: "telegram" });
  });

  // Alte Auftragsknöpfe (atask:) setzen ihre Session ebenfalls über resumeMacTask fort. Ihre Antwort geht aber an
  // takeBuildFiles vorbei (resumeLegacyMacTask in src/lib/legacy-task-buttons.ts): Mit Freigabe bliebe der Tag
  // sichtbar, und die Datei käme nie an. Deshalb gibt dieser Weg den Bauordner nicht frei.
  test("alter Auftragsknopf (resumeLegacyMacTask): keine Freigabe ohne takeBuildFiles", async () => {
    await withEnv(enabled(), async () => {
      expect(currentBuildFolder()).toMatchObject({ active: true, path: bau });
      const s = resumeFakes(`${TEXT}\n\n${tag(missing())}`);
      const shown: string[] = [];
      const saved: string[] = [];
      const outcome = await resumeLegacyMacTask(ASKED, "Ja, bauen", { chatId: GROUP, threadId: 7 }, {
        conversation: { type: "telegram", chatId: GROUP, topicId: 7 },
        reply: async text => {
          shown.push(text);
          return true;
        },
        notice: async () => {},
        saveMessage: async message => {
          saved.push(message.content);
        },
        abortedText: () => "Abgebrochen.",
        tasks: () => ({ update: async () => true }),
        // wie der Standard (resumeMacTask ohne weitere Angaben), nur mit der Motor-Attrappe
        resume: (task, chatId, answer) => resumeMacTask(task, chatId, answer, s.deps),
        processIntents: async () => {},
        offer: async () => ({ status: "invalid" }),
        log: () => {},
      });
      expect(outcome.status).toBe("replied");
      expect(s.runs).toHaveLength(1);
      const released = s.runs[0].buildFolder === true;
      const tagLeft = [...shown, ...saved].some(text => text.includes("[DATEI:"));
      // Entweder gibt dieser Weg den Bauordner nicht frei, oder die Antwort läuft durch takeBuildFiles
      expect(released && tagLeft).toBe(false);
      // Stand heute: keine Freigabe
      expect("buildFolder" in s.runs[0]).toBe(false);
    });
  });
});

describe("Chat-Wege der WebUI: Freigabe nur, wo die Datei auch ankommen kann", () => {
  isolateTurnState();
  // Jeder Web-Turn schreibt eine Zeile [timing] nach console.log
  let timingLog: ReturnType<typeof spyOn> | undefined;
  beforeEach(() => {
    timingLog = spyOn(console, "log").mockImplementation(() => {});
  });
  afterEach(() => timingLog?.mockRestore());

  interface WebOptions {
    /** Antwort der Kern-Attrappe */
    reply?: string;
    /** Kopie der Nutzernachricht nach Telegram; darf werfen */
    sendPlain?: TelegramChatDeps["sendPlain"];
    /** Chat-ID des Direktchats; "web" ist der Direktchat der WebUI ohne Telegram */
    userId?: string;
    groupId?: string | null;
  }

  /** Beide Chat-Wege mit einer Attrappe für den Chat-Kern: turns hält fest, womit er aufgerufen würde */
  function webChats(options: WebOptions = {}) {
    const turns: TurnOptions[] = [];
    const saved: WebSavedMessage[] = [];
    const sent: string[] = [];
    // satisfies statt Typangabe: Der Telegram-Weg verlangt von einzelnen Feldern mehr als der Web-Weg, base passt für beide
    const base = {
      runStreamingTurn: async turn => {
        turns.push(turn);
        return options.reply ?? "Antwort";
      },
      saveMessage: async message => {
        saved.push(message);
        return true;
      },
      processIntents: async () => {},
      abortEngineCalls: key => abortExecutions(key),
      isShuttingDown: () => false,
      scheduleRestartCheck: () => {},
      log: () => {},
    } satisfies BotChatDeps;
    const web = createBotChat(base);
    const telegram = createTelegramChat({
      ...base,
      userId: options.userId ?? DM,
      groupId: () => (options.groupId === undefined ? GROUP : options.groupId),
      agentForTopic: () => "general",
      sendPlain: options.sendPlain ?? (async () => {}),
      sendAsAgent: async (_agent, _chatId, text) => {
        sent.push(text);
      },
    });
    const ask = (conversationId: string, noTelegram = false) => ({
      conversationId, agent: "general", text: REQUEST, sink: QUIET, ...(noTelegram ? { noTelegram: true } : {}),
    });
    return { web, telegram, turns, saved, sent, ask };
  }

  test("reines Web-Gespräch: freigegeben; ein Denkauftrag ohne Telegram ist es nicht", async () => {
    const c = webChats();
    expect((await c.web.runTurn(c.ask(WEB_UUID))).text).toBe("Antwort");
    expect((await c.web.runTurn(c.ask(WEB_UUID, true))).text).toBe("Antwort");
    expect(c.turns.map(turn => [turn.chatId, turn.buildFolder])).toEqual([[WEB, true], [WEB, undefined]]);
    expect("noTelegram" in c.turns[0]).toBe(false);
    expect("buildFolder" in c.turns[1]).toBe(false);
    expect(c.turns[1].noTelegram).toEqual({ conversationId: WEB_UUID });
  });

  test("Job-Bericht (fremder Inhalt): keine Freigabe, im reinen Web-Gespräch wie im gespiegelten", async () => {
    const c = webChats();
    const report = () => ({ id: "20260101-000000-abcdef", run: 1, chain: 0, text: "Bericht des Jobs", claim: async () => true });
    expect((await c.web.runTurn({ ...c.ask(WEB_UUID), jobReport: report() })).text).toBe("Antwort");
    expect((await c.telegram.runTurn({ ...c.ask("topic-7"), jobReport: report() })).text).toBe("Antwort");
    expect(c.turns.map(turn => turn.chatId)).toEqual([WEB, GROUP]);
    for (const turn of c.turns) expect("buildFolder" in turn).toBe(false);
    // Gegenprobe: derselbe Weg ohne Bericht ist freigegeben
    expect((await c.web.runTurn(c.ask(WEB_UUID))).text).toBe("Antwort");
    expect(c.turns[2].buildFolder).toBe(true);
  });

  test("gespiegeltes Telegram-Gespräch (Topic, Direktchat): freigegeben, solange die Antwort nach Telegram geht", async () => {
    const c = webChats();
    expect((await c.telegram.runTurn(c.ask("topic-7"))).text).toBe("Antwort");
    expect((await c.telegram.runTurn(c.ask("dm"))).text).toBe("Antwort");
    expect(c.turns.map(turn => [turn.chatId, turn.topicId, turn.buildFolder])).toEqual([[GROUP, 7, true], [DM, undefined, true]]);
    for (const turn of c.turns) {
      expect("noTelegram" in turn).toBe(false);
      // Freigabe und Rückfragen hängen an derselben Bedingung
      expect(turn.onQuestion).toBeFunction();
    }
    expect(c.sent).toEqual(["Antwort", "Antwort"]);
  });

  test("Denkauftrag ohne Telegram im Telegram-Gespräch: keine Freigabe, die Datei ginge sonst über Telegram", async () => {
    const c = webChats();
    expect((await c.telegram.runTurn(c.ask("topic-7", true))).text).toBe("Antwort");
    expect(c.turns).toHaveLength(1);
    expect("buildFolder" in c.turns[0]).toBe(false);
    expect("onQuestion" in c.turns[0]).toBe(false);
    expect(c.turns[0].noTelegram).toEqual({ conversationId: "topic-7" });
    expect(c.sent).toEqual([]);
  });

  test("Telegram lehnt den Token ab (401): der Turn läuft ohne Telegram weiter und ohne Freigabe", async () => {
    const c = webChats({
      sendPlain: async () => {
        throw Object.assign(new Error("Unauthorized"), { error_code: 401 });
      },
    });
    expect((await c.telegram.runTurn(c.ask("topic-7"))).text).toBe("Antwort");
    expect(c.turns).toHaveLength(1);
    expect("buildFolder" in c.turns[0]).toBe(false);
    expect(c.turns[0].noTelegram).toEqual({ conversationId: "topic-7" });
    expect(c.sent).toEqual([]);
  });

  test("Direktchat der WebUI ohne Telegram (Chat-ID web): freigegeben, die Datei ginge in die WebUI", async () => {
    const c = webChats({ userId: "web", groupId: null });
    expect((await c.telegram.runTurn(c.ask("dm"))).text).toBe("Antwort");
    expect(c.turns.map(turn => [turn.chatId, turn.buildFolder])).toEqual([["web", true]]);
    expect("noTelegram" in c.turns[0]).toBe(false);
    // nichts geht nach Telegram
    expect(c.sent).toEqual([]);
  });

  test("Gegenprobe: die Antwort beider Wege läuft durch takeBuildFiles (Stand des Prozesses)", async () => {
    await withEnv(enabled(), async () => {
      expect(currentBuildFolder()).toMatchObject({ active: true, path: bau });
      const c = webChats({ reply: `${TEXT}\n\n${tag(missing())}` });
      const expected = `${TEXT}\n\n${MISSING_NOTE}`;
      // Keine geprüfte Datei: die echte Outbox wird nie gefragt
      expect((await c.web.runTurn(c.ask(WEB_UUID))).text).toBe(expected);
      expect((await c.telegram.runTurn(c.ask("topic-7"))).text).toBe(expected);
      expect(c.saved.filter(message => message.role === "assistant").map(message => message.content)).toEqual([expected, expected]);
      expect(c.sent).toEqual([expected]);
    });
  });
});

// ---------------------------------------------------------------------------
// 6. Wächter über die Freigabe-Stellen im Quelltext
// ---------------------------------------------------------------------------

describe("Wächter: Stellen im Quelltext, die den Bauordner freigeben", () => {
  const ROOT = join(import.meta.dir, "..");

  /** Dateien mit buildFolder: true und die Zahl ihrer Stellen */
  const RELEASES: Record<string, number> = {
    // Antwort-Turn und Medien-Eingang; nicht Befehle, /board, /voice und Konsultation
    "src/app/bot-telegram-channel.ts": 2,
    // options() reicht extras.buildFolder durch, goalAgentCall setzt es
    "src/app/bot-turns.ts": 2,
    // Prompt frisch, fortgesetzt und neu gebaut, dazu die Anfrage an den Motor
    "src/lib/chat-turn.ts": 4,
    // Übergabe an den Chat-Kern und direkter Aufruf des Motors
    "src/lib/task-resume.ts": 2,
    // reines Web-Gespräch und gespiegeltes Telegram-Gespräch
    "src/web/bot-turn.ts": 2,
  };

  /** Zahl der Stellen mit buildFolder: true; Kommentarzeilen zählen nicht */
  function countReleases(source: string): number {
    const code = source.split("\n").filter(line => !/^\s*(?:\/\/|\/\*|\*)/.test(line)).join("\n");
    return code.match(/\bbuildFolder["']?\s*:\s*true\b/g)?.length ?? 0;
  }

  function sourceFiles(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) return sourceFiles(path);
      return /\.(?:ts|tsx|js|mjs|cjs)$/.test(entry.name) ? [path] : [];
    });
  }

  test("gezählt wird jede Schreibweise der Freigabe, nicht aber Typ, Abfrage oder Kommentar", () => {
    expect(countReleases("run({ buildFolder: true })")).toBe(1);
    expect(countReleases('run({ buildFolder:true });\nrun({\n  buildFolder : true,\n});\nrun({ "buildFolder": true })')).toBe(3);
    expect(countReleases("  buildFolder?: boolean;\n  if (req.buildFolder === true) go();\n  const buildFolder = true;")).toBe(0);
    expect(countReleases("  // buildFolder: true\n  /** buildFolder: true */\n   * buildFolder: true")).toBe(0);
    expect(countReleases("run({ buildFolder: truthy })")).toBe(0);
  });

  test("buildFolder: true steht genau in den bekannten Dateien und dort an der bekannten Zahl von Stellen", () => {
    const found: Record<string, number> = {};
    for (const path of sourceFiles(join(ROOT, "src"))) {
      const count = countReleases(readFileSync(path, "utf8"));
      if (count) found[relative(ROOT, path).split(sep).join("/")] = count;
    }
    const changes = [...new Set([...Object.keys(RELEASES), ...Object.keys(found)])].sort().flatMap(name => {
      const expected: number | undefined = RELEASES[name];
      const actual: number | undefined = found[name];
      if (expected === actual) return [];
      if (expected === undefined) return [`  neu: ${name} (${actual}-mal)`];
      if (actual === undefined) return [`  weggefallen: ${name}`];
      return [`  geändert: ${name} (${actual}-mal statt ${expected}-mal)`];
    });
    if (changes.length) {
      throw new Error([
        "Die Stellen, die den Bauordner freigeben (buildFolder: true), haben sich geändert:",
        ...changes,
        "Jede Freigabe gibt dem Turn den Abschnitt zum Bauordner im Prompt und Claude Code die Rechte dafür.",
        "Deshalb muss jede Freigabe-Stelle die Antwort durch takeBuildFiles schicken (src/lib/bauordner-delivery.ts):",
        "über den gemeinsamen Abschluss (src/lib/turn-finish.ts), die Ziel-Schleife (src/lib/goal-engine.ts) oder",
        "die Antwort auf eine Rückfrage (src/lib/ask-choices.ts). Sonst bleibt der Tag [DATEI: …] in der Antwort",
        "stehen und die Datei kommt nie im Chat an. Bitte den Weg der Antwort prüfen, einen Test dafür ergänzen",
        "und erst dann die Liste RELEASES in diesem Test anpassen.",
      ].join("\n"));
    }
    expect(found).toEqual(RELEASES);
  });
});
