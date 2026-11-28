/**
 * Issue #333: Gedächtnis-Befehle (/remember, /forget, /memory, /track,
 * /done, /cancel, /recall samt /search und /find) über die gemeinsame
 * Befehls-Schicht in Browser und Terminal, mit dem echten Befehls-Port
 * (createBotCommands), dem echten Register und dem echten Gedächtnis-Dienst
 * auf der Datei (die Preload-Datei setzt MEMORY_FILE_PATH auf eine
 * Temp-Datei). Attrappen: Telegram-Versand, Nachrichtenspeicher, Suche.
 *
 * Gesprächsarten: Telegram-Direktchat und -Topic (gespiegelt), Direktchat
 * ohne Telegram ("web") und ein älteres reines Web-Gespräch.
 * Telegram-Schreibweisen ohne Schrägstrich prüft memory-commands-telegram.test.ts.
 */
import { afterEach, beforeEach, describe, expect, setSystemTime, spyOn, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import { commandRegistry, HELP_TEXT } from "../src/lib/commands/builtin";
import { MEMORY_COMMAND_TEXT as T, RECALL_LIMIT } from "../src/lib/commands/memory";
import type { CommandServices, MemoryCommandServices } from "../src/lib/commands/types";
import { addFact, addGoal, listGoals, resolveSearch, setMemoryAsker } from "../src/lib/memory";
import { listChoices } from "../src/lib/choices";
import { memoryCommandChoices } from "./memory-command-choices-fixture";
import { MEMORY_QUOTE_CHARS } from "../src/lib/memory/format";
import { getStore, resetStore } from "../src/lib/store";
import type { Message } from "../src/lib/store/types";
import type { SendAndRecordInput } from "../src/lib/outbox";
import { createBotCommands } from "../src/web/bot-commands";
import { createChoicePort } from "../src/web/choices";
import { register } from "./choices-fixture";
import { webChatId } from "../src/web/bot-turn";
import type { CommandOutcome } from "../src/web/commands";

const FILE = process.env.MEMORY_FILE_PATH!;
const USER = "4711";
const GROUP = "-1001234567890";
const WEB_ID = "0c1a2b3c-0000-4000-8000-000000000333";
const CHANNELS = ["web", "terminal"] as const;
type Channel = (typeof CHANNELS)[number];

const restores: (() => void)[] = [];
let savedZone: string | undefined;
beforeEach(() => {
  rmSync(`${FILE}.sqlite`, { force: true });
  rmSync(FILE, { force: true });
  resetStore();
  savedZone = process.env.USER_TIMEZONE;
  process.env.USER_TIMEZONE = "Europe/Berlin";
  setSystemTime(new Date("2026-10-19T10:00:00.000Z"));
  const log = spyOn(console, "log").mockImplementation(() => {});
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  restores.push(() => log.mockRestore(), () => warn.mockRestore());
});
afterEach(() => {
  setSystemTime();
  while (restores.length) restores.pop()!();
  if (savedZone === undefined) delete process.env.USER_TIMEZONE;
  else process.env.USER_TIMEZONE = savedZone;
  resetStore();
});

interface SearchCall {
  chatId: string;
  query: string;
  limit: number;
}

/** Wie in src/app/command-services.ts: Gedächtnis-Dienst und eine Such-Attrappe */
function realMemory(hits: Message[] = [], calls: SearchCall[] = []): MemoryCommandServices {
  return {
    addFact,
    resolveSearch,
    addGoal,
    facts: () => getStore().memory.facts(),
    searchMessages: async (chatId, query, limit) => (calls.push({ chatId, query, limit }), hits),
  };
}

const facts = async () => (await getStore().memory.facts()).map(f => f.content);
const goals = async () => (await getStore().memory.activeGoals()).map(g => ({ content: g.content, deadline: g.deadline ?? null }));

interface RunResult {
  /** Antworten: im älteren Web-Gespräch live, sonst über sendAndRecord */
  replies: string[];
  outcome: CommandOutcome;
  records: SendAndRecordInput[];
  mirrored: string[];
  saved: Message[];
}

interface RunOptions {
  conversationId?: string;
  /** Ohne Telegram: Direktchat "web" (Issue #227) */
  telegram?: boolean;
  services?: Partial<CommandServices>;
  memory?: MemoryCommandServices;
  /** Dienste unverändert an createBotCommands, ohne sie beim Aufbau zu lesen (Getter wirken erst im Befehl) */
  servicesAsIs?: CommandServices;
  /** Bekommt den Stopp-Controller des Befehls, z. B. um mitten im Ablauf zu stoppen */
  controller?: AbortController;
}

async function run(source: Channel, text: string, o: RunOptions = {}): Promise<RunResult> {
  const telegram = o.telegram ?? true;
  const records: SendAndRecordInput[] = [];
  const mirrored: string[] = [];
  const saved: Message[] = [];
  const replies: string[] = [];
  const unused = () => {
    throw new Error("nicht erwartet");
  };
  const services = o.servicesAsIs ?? ({ memory: o.memory ?? realMemory(), ...o.services } as CommandServices);
  const commands = createBotCommands({
    registry: commandRegistry,
    services,
    userId: telegram ? USER : "web",
    groupId: () => (telegram ? GROUP : null),
    agentForTopic: () => "research",
    sendPlain: async (_chatId, t) => void mirrored.push(t),
    sendAndRecord: async input => {
      records.push(input);
      replies.push(input.text);
      return { sent: telegram, recorded: true };
    },
    saveMessage: async m => (saved.push(m as Message), true),
    resetConversation: unused,
    runStreamingTurn: unused,
    processIntents: unused,
    sendAsAgent: unused,
    log: () => {},
  });
  const controller = o.controller ?? new AbortController();
  const outcome = await commands.run({
    conversationId: o.conversationId ?? "dm",
    agent: "general",
    text,
    source,
    messageId: "m1",
    receivedAt: new Date().toISOString(),
    signal: controller.signal,
    sink: {} as any,
    notice: async t => void replies.push(t),
    answer: async () => {},
    ask: async () => {},
    endAsk: () => {},
    commit: () => {},
  });
  return { replies, outcome, records, mirrored, saved };
}

describe("Register: Gedächtnis-Befehle in allen Kanälen", () => {
  test("Namen, Aliasse, Argumente", () => {
    for (const channel of ["telegram", "web", "terminal"] as const) {
      const name = (text: string) => commandRegistry.match(text, channel)?.command.name ?? null;
      expect(name("/remember Alex mag Tee")).toBe("remember");
      expect(name("/remember")).toBe("remember");
      expect(name("/forget Tee")).toBe("forget");
      expect(name("/memory")).toBe("memory");
      expect(name("/facts")).toBe("memory");
      expect(name("/memory x")).toBeNull();
      expect(name("/track Buch | deadline: morgen")).toBe("track");
      expect(name("/done Buch")).toBe("done");
      expect(name("/cancel Buch")).toBe("cancel");
      expect(name("/recall Urlaub")).toBe("recall");
      expect(name("/search Urlaub")).toBe("recall");
      expect(name("/find Urlaub")).toBe("recall");
      // Befehlsgrenzen: der Name endet an Leerraum oder am Ende
      expect(name("/remembering x")).toBeNull();
      expect(name("/donex")).toBeNull();
      expect(name("/recalled x")).toBeNull();
    }
  });

  test("frühere Schreibweisen ohne Schrägstrich gelten nur in Telegram", () => {
    for (const channel of ["web", "terminal"] as const) {
      for (const text of ["remember: x", "forget: x", "track: x", "done: x", "cancel: x", "memory", "facts", "recall x", "search x", "find x"]) {
        expect({ text, match: commandRegistry.match(text, channel) }).toEqual({ text, match: null });
      }
    }
  });

  test("Liste je Kanal und Spickzettel nennen die Befehle", () => {
    for (const channel of ["telegram", "web", "terminal"] as const) {
      const names = commandRegistry.list(channel).map(c => c.name);
      for (const n of ["remember", "forget", "memory", "track", "done", "cancel", "recall"]) expect(names).toContain(n);
    }
    const recall = commandRegistry.list("web").find(c => c.name === "recall")!;
    expect(recall).toEqual({ name: "recall", aliases: ["search", "find"], description: expect.any(String), args: "optional", argsHint: "<frage>" });
    for (const hint of ["/remember <fakt>", "/forget <text>", "/track <ziel>", "/done <text>", "/cancel <text>", "/recall <frage>"]) {
      expect(HELP_TEXT).toContain(hint);
    }
  });
});

describe.each(CHANNELS)("%s: Schreiben", source => {
  test("/remember speichert den Fakt, deutsche Antwort, gespiegelt und festgehalten", async () => {
    const r = await run(source, "/remember   Alex trinkt morgens Tee  ");
    expect(r.outcome).toEqual({});
    expect(r.replies).toEqual([T.remembered]);
    expect(await facts()).toEqual(["Alex trinkt morgens Tee"]);
    expect(r.mirrored).toEqual([`Du (${source === "web" ? "Web" : "Terminal"}): /remember   Alex trinkt morgens Tee  `]);
    expect(r.saved.map(m => [m.role, m.content])).toEqual([["user", "/remember   Alex trinkt morgens Tee  "]]);
    expect(r.records.map(x => [x.source, x.format])).toEqual([["befehl", "plain"]]);
  });

  test("/forget löscht per Teiltext, sonst deutscher Hinweis ohne Änderung", async () => {
    await addFact("Alex trinkt morgens Tee");
    await addFact("Mia spielt Cello");
    expect((await run(source, "/forget kein Treffer")).replies).toEqual([T.noFact("kein Treffer")]);
    expect(await facts()).toEqual(["Alex trinkt morgens Tee", "Mia spielt Cello"]);
    expect((await run(source, "/forget cello")).replies).toEqual([T.forgotten("Mia spielt Cello")]);
    expect(await facts()).toEqual(["Alex trinkt morgens Tee"]);
  });

  test("/track legt ein Ziel an, mit Frist aus „| deadline:“", async () => {
    expect((await run(source, "/track Buch fertig schreiben")).replies).toEqual([T.tracked("Buch fertig schreiben")]);
    expect((await run(source, "/track Steuer abgeben | deadline: 2026-12-01")).replies).toEqual([T.tracked("Steuer abgeben", "2026-12-01")]);
    expect((await run(source, "/track Garten | Deadline: morgen")).replies).toEqual([T.tracked("Garten", "morgen")]);
    const list = await goals();
    expect(list.map(g => g.content)).toEqual(["Buch fertig schreiben", "Steuer abgeben", "Garten"]);
    expect(list[0].deadline).toBeNull();
    expect(new Date(list[1].deadline!).toISOString().slice(0, 10)).toBe("2026-12-01");
    // „morgen“ in USER_TIMEZONE: 20.10.2026
    expect(new Date(list[2].deadline!).toLocaleDateString("de-DE", { timeZone: "Europe/Berlin" })).toBe("20.10.2026");
    expect(T.tracked("Garten", "morgen")).toBe("Ziel notiert: „Garten\" (Frist: morgen).");
  });

  test("/track mit übergroßer Frist: nichts gespeichert, Fehlertext statt Erfolg", async () => {
    const r = await run(source, "/track Riesig | deadline: in 99999999999 days");
    expect(r.replies).toEqual([T.failed]);
    expect(await goals()).toEqual([]);
  });

  test("/done und /cancel ändern gespeicherte Ziele per Teiltext", async () => {
    await addGoal("Buch fertig schreiben");
    await addGoal("Steuer abgeben");
    expect((await run(source, "/done Urlaub")).replies).toEqual([T.noGoal("Urlaub")]);
    expect((await run(source, "/done buch")).replies).toEqual([T.completed("Buch fertig schreiben")]);
    expect((await run(source, "/cancel buch")).replies).toEqual([T.noGoal("buch")]);
    expect((await run(source, "/cancel steuer")).replies).toEqual([T.cancelled("Steuer abgeben")]);
    expect(await goals()).toEqual([]);
  });

  test("fehlende Argumente: Nutzungshinweis, keine Änderung", async () => {
    await addFact("bleibt");
    for (const [text, usage] of [
      ["/remember", T.usage.remember],
      ["/forget", T.usage.forget],
      ["/track", T.usage.track],
      ["/track   | deadline: morgen", T.usage.track],
      ["/done", T.usage.done],
      ["/cancel", T.usage.cancel],
      ["/recall", T.usage.recall],
      ["/search", T.usage.recall],
    ] as const) {
      expect({ text, replies: (await run(source, text)).replies }).toEqual({ text, replies: [usage] });
    }
    expect(await facts()).toEqual(["bleibt"]);
    expect(await goals()).toEqual([]);
  });

  test("Speichern scheitert: Fehlertext, nie ein falscher Erfolg", async () => {
    const memory = { ...realMemory(), addFact: async () => false, resolveSearch: async () => Promise.reject(new Error("weg")) };
    expect((await run(source, "/remember x", { memory })).replies).toEqual([T.failed]);
    expect((await run(source, "/done Buch", { memory })).replies).toEqual([T.failed]);
  });

  test("ohne Gedächtnis-Dienst: deutscher Hinweis", async () => {
    const r = await run(source, "/remember x", { services: { memory: undefined } });
    expect(r.replies).toEqual([T.unavailable]);
  });
});

describe.each(CHANNELS)("%s: sichere Suchbefehle (#578)", source => {
  let choices: ReturnType<typeof memoryCommandChoices>;
  beforeEach(() => {
    choices = memoryCommandChoices();
    restores.push(() => choices.restore());
  });

  for (const action of ["forget", "done", "cancel"] as const) {
    const add = action === "forget" ? addFact : addGoal;
    const contents = async () => action === "forget" ? facts() : (await goals()).map(g => g.content);
    const title = { forget: "Vergessen", done: "Ziel erledigt", cancel: "Ziel gestrichen" }[action];

    test(`/${action}: Bestätigung nennt den gespeicherten Text wörtlich`, async () => {
      const content = "Auto im Winter prüfen, dann  Reifen wechseln.\nAnschließend den Termin notieren.";
      await add(content);
      expect((await run(source, `/${action} Winter`)).replies).toEqual([`${title}: „${content}".`]);
    });

    test(`/${action}: Auswahl bestätigt den ganzen Text statt des gekürzten Knopftexts`, async () => {
      const content = "Auto im Winter prüfen, dann  Reifen wechseln.\nAnschließend den Termin notieren.";
      await add("Auto bleibt");
      await add(content);
      await run(source, `/${action} Auto`);
      const [choice] = await listChoices();
      expect(choice.options[1].label).toEndWith("…");
      const port = createChoicePort({ register, userId: USER, groupId: () => GROUP, every: () => () => {}, log: () => {} });
      await port.decide("dm", choice.id, "e1", source);
      expect(choices.notes.map(n => n.text)).toEqual([`${title}: „${content}".`]);
      expect(await contents()).toEqual(["Auto bleibt"]);
    });

    test.each([false, true])(`/${action}: Altbestand mit Geheimnis wird maskiert bestätigt (Auswahl: %s)`, async selection => {
      const key = `ghp_${"Ab3dE6gH9k".repeat(4)}`;
      const content = `Auto Zugang ${key}`;
      const entries = [...(selection ? ["Auto bleibt"] : []), content];
      // Alter JSON-Bestand, weil /remember solche Werte seit #524 ablehnt.
      writeFileSync(FILE, JSON.stringify({ facts: action === "forget" ? entries : [], goals: action === "forget" ? [] : entries.map(text => ({ text })), completedGoals: [] }));
      const answer = await run(source, `/${action} Auto`);
      if (selection) {
        const [choice] = await listChoices();
        expect(JSON.stringify(choice)).not.toContain(key);
        const port = createChoicePort({ register, userId: USER, groupId: () => GROUP, every: () => () => {}, log: () => {} });
        await port.decide("dm", choice.id, "e1", source);
      }
      expect(selection ? choices.notes.map(n => n.text) : answer.replies).toEqual([`${title}: „Auto Zugang [maskiert]".`]);
      expect(await contents()).toEqual(selection ? ["Auto bleibt"] : []);
    });

    test.each([false, true])(`/${action}: lange Bestätigung bleibt unter Telegrams Grenze (Auswahl: %s)`, async selection => {
      const prefix = "Auto " + "a".repeat(MEMORY_QUOTE_CHARS - 7);
      const content = `${prefix}🚗${" rest".repeat(200)}`;
      if (selection) await add("Auto bleibt");
      await add(content);
      const answer = await run(source, `/${action} Auto`);
      if (selection) {
        const [choice] = await listChoices();
        const port = createChoicePort({ register, userId: USER, groupId: () => GROUP, every: () => () => {}, log: () => {} });
        await port.decide("dm", choice.id, "e1", source);
      }
      const reply = selection ? choices.notes[0].text : answer.replies[0];
      expect(reply).toBe(`${title}: „${prefix}…".`);
      expect(reply.length).toBeLessThan(4096);
    });

    test(`/${action}: kein Treffer nennt den Suchtext maskiert und gekürzt`, async () => {
      const key = `ghp_${"Ab3dE6gH9k".repeat(4)}`;
      const query = "a".repeat(MEMORY_QUOTE_CHARS - 12) + ` ${key} danach`;
      const [reply] = (await run(source, `/${action} ${query}`)).replies;
      expect(reply).toContain("[maskiert]");
      expect(reply).not.toContain("Ab3d");
      expect(reply).toEndWith('…".');
      expect(reply.length).toBeLessThan(4096);
    });

    test(`/${action}: Auswahl liest den Eintrag nicht, kein Ändern und keine Erfolgsmeldung`, async () => {
      await add("Auto A");
      await add("Auto B");
      await run(source, `/${action} Auto`);
      const [choice] = await listChoices();
      const spy = spyOn(getStore().memory, "entryById").mockRejectedValue(new Error("Lesen gescheitert"));
      restores.push(() => spy.mockRestore());
      const port = createChoicePort({ register, userId: USER, groupId: () => GROUP, every: () => () => {}, log: () => {} });
      await port.decide("dm", choice.id, "e1", source);
      expect(await contents()).toEqual(["Auto A", "Auto B"]);
      expect(choices.notes.map(n => n.text)).toEqual(["Das hat nicht geklappt, nichts geändert."]);
    });

    test(`/${action}: zu kurzer Suchtext fragt genauer nach, ohne Änderung oder Knöpfe`, async () => {
      await add("Auto behalten");
      for (const query of ["A", "  Au  "]) {
        expect((await run(source, `/${action} ${query}`)).replies).toEqual([T.tooShort]);
      }
      expect(await contents()).toEqual(["Auto behalten"]);
      expect(await listChoices()).toEqual([]);
    });

    test(`/${action}: drei Zeichen reichen bei genau einem Treffer`, async () => {
      await add("Tee besorgen");
      await run(source, `/${action} Tee`);
      expect(await contents()).toEqual([]);
      expect(await listChoices()).toEqual([]);
    });

    test(`/${action}: mehrere Treffer, Auswahl ändert genau den gewählten Eintrag`, async () => {
      const first = "Rechnungen automatisch an Steuerberater";
      const second = "Ich fahre ein altes Auto";
      await add(first);
      await add(second);
      expect((await run(source, `/${action} Auto`)).replies).toEqual([T.asked]);
      expect(await contents()).toEqual([first, second]);
      const [choice] = await listChoices();
      expect(choice.options.map(o => o.label)).toEqual([`1. ${first}`, `2. ${second}`, "Keins davon"]);
      expect(choice.action).toBe(action);
      const port = createChoicePort({ register, userId: USER, groupId: () => GROUP, every: () => () => {}, log: () => {} });
      expect((await port.decide("dm", choice.id, "e1", source)).status).toBe("decided");
      expect(await contents()).toEqual([first]);
      expect(choices.notes).toHaveLength(1);
      expect(choices.notes[0].text).toContain(second);
      expect((await port.decide("dm", choice.id, "e0", source)).status).toBe("already");
      expect(await contents()).toEqual([first]);
    });

    test(`/${action}: kein Treffer bleibt von mehreren ohne Zustellweg unterscheidbar`, async () => {
      await add("Auto A");
      await add("Auto B");
      const noMatch = action === "forget" ? T.noFact("Fahrrad") : T.noGoal("Fahrrad");
      expect((await run(source, `/${action} Fahrrad`)).replies).toEqual([noMatch]);
      setMemoryAsker(null);
      expect((await run(source, `/${action} Auto`)).replies).toEqual([T.choiceUnavailable]);
      setMemoryAsker(async () => { throw new Error("Zustellung gescheitert"); });
      expect((await run(source, `/${action} Auto`)).replies).toEqual([T.choiceUnavailable]);
      expect(await contents()).toEqual(["Auto A", "Auto B"]);
      expect(await listChoices()).toEqual([]);
    });

    test(`/${action}: nicht zugestellte Auswahl läuft ab und ändert nichts`, async () => {
      await add("Auto A");
      await add("Auto B");
      choices.world.delivered = false;
      expect((await run(source, `/${action} Auto`)).replies).toEqual([T.choiceUnavailable]);
      expect((await listChoices()).map(c => c.state)).toEqual(["expired"]);
      expect(await contents()).toEqual(["Auto A", "Auto B"]);
    });

    test(`/${action}: verschwunden zwischen Suche und Änderung, keine Erfolgsmeldung`, async () => {
      await add("Auto behalten");
      const memory = getStore().memory;
      const method = action === "forget" ? "deleteFactById" : action === "done" ? "completeGoalById" : "cancelGoalById";
      const apply = memory[method].bind(memory);
      const spy = spyOn(memory, method).mockImplementation(async id => {
        await apply(id);
        return apply(id);
      });
      restores.push(() => spy.mockRestore());
      expect((await run(source, `/${action} Auto`)).replies).toEqual([T.gone]);
      expect(choices.notes).toEqual([]);
    });

    test.each(["Suche", "Änderung"])(`/${action}: %s scheitert, Fehlertext ohne Erfolg`, async stage => {
      await add("Auto behalten");
      const memory = getStore().memory;
      const search = action === "forget" ? "matchingFacts" : "matchingGoals";
      const apply = action === "forget" ? "deleteFactById" : action === "done" ? "completeGoalById" : "cancelGoalById";
      const fail = async () => { throw new Error("Ablage nicht erreichbar"); };
      const spy = stage === "Suche" ? spyOn(memory, search).mockImplementation(fail) : spyOn(memory, apply).mockImplementation(fail);
      const log = spyOn(console, "error").mockImplementation(() => {});
      restores.push(() => spy.mockRestore(), () => log.mockRestore());
      expect((await run(source, `/${action} Auto`)).replies).toEqual([T.failed]);
      expect(await contents()).toEqual(["Auto behalten"]);
    });
  }

  test("mehr als zehn Treffer: älteste zehn und Hinweis, nichts gelöscht", async () => {
    for (let i = 1; i <= 12; i++) await addFact(`Auto ${i}`);
    expect((await run(source, "/forget Auto")).replies).toEqual([T.asked]);
    const [choice] = await listChoices();
    expect(choice.options).toHaveLength(11);
    expect(choice.options[9].label).toBe("10. Auto 10");
    expect(choice.text).toContain("Es gibt weitere Treffer, hier die ältesten.");
    expect(await facts()).toHaveLength(12);
  });

  test("Rückfrage und Ergebnis im Direktchat, Topic, ohne Telegram und älteren Web-Gespräch", async () => {
    const cases = [
      { conversationId: "dm", telegram: true, expected: { type: "telegram", chatId: USER } },
      { conversationId: "topic-443", telegram: true, expected: { type: "telegram", chatId: GROUP, topicId: 443 } },
      { conversationId: "dm", telegram: false, expected: { type: "telegram", chatId: "web" } },
      { conversationId: WEB_ID, telegram: false, expected: { type: "web", conversationId: WEB_ID } },
    ];
    for (const [i, c] of cases.entries()) {
      const query = `Testfall${i}`;
      await addFact(`${query} A`);
      await addFact(`${query} B`);
      expect((await run(source, `/forget ${query}`, c)).replies).toEqual([T.asked]);
      const choice = (await listChoices()).find(c => c.state === "open")!;
      expect(choice.conversation).toEqual(c.expected);
      const port = createChoicePort({ register, userId: c.telegram ? USER : "web", groupId: () => c.telegram ? GROUP : null, every: () => () => {}, log: () => {} });
      expect((await port.decide(c.conversationId, choice.id, "e1", source)).status).toBe("decided");
      expect(await facts()).toContain(`${query} A`);
      expect(await facts()).not.toContain(`${query} B`);
      if (c.expected.type === "web") {
        expect(choices.posts.at(-1)?.conversationId).toBe(WEB_ID);
        expect(choices.posts.at(-1)?.post.text).toContain(`${query} B`);
      } else {
        expect(choices.notes.at(-1)?.chatId).toBe(c.expected.chatId);
        expect(choices.notes.at(-1)?.topicId).toBe(c.expected.topicId);
      }
    }
  });
});

describe.each(CHANNELS)("%s: Stopp", source => {
  test.each(["/remember nie gespeichert", "/forget Tee", "/track Buch | deadline: morgen", "/done Buch", "/cancel Buch"])(
    "Stopp im laufenden Befehl direkt vor beginWrite (%s): kein Schreibaufruf, keine Änderung, Abbruch",
    async text => {
      await addFact("Alex trinkt Tee");
      await addGoal("Buch fertig");
      const before = { facts: await facts(), goals: await goals() };
      const controller = new AbortController();
      const writes: string[] = [];
      const spy = (name: string, fn: (...a: any[]) => Promise<boolean>) => async (...a: any[]) => (writes.push(name), fn(...a));
      const memory: MemoryCommandServices = {
        ...realMemory(),
        addFact: spy("addFact", addFact),
        resolveSearch: (...args) => (writes.push("resolveSearch"), resolveSearch(...args)),
        addGoal: spy("addGoal", addGoal),
      };
      // Der Befehls-Handler holt den Dienst unmittelbar vor beginWrite; erst dort kommt der Stopp
      let stoppedBeforeHandler: boolean | undefined;
      const services = {
        get memory() {
          if (stoppedBeforeHandler === undefined) {
            stoppedBeforeHandler = controller.signal.aborted;
            controller.abort();
          }
          return memory;
        },
      } as CommandServices;
      const r = await run(source, text, { servicesAsIs: services, controller });
      // Handler erreicht, und zwar ohne vorherigen Stopp
      expect(stoppedBeforeHandler).toBe(false);
      expect(writes).toEqual([]);
      expect({ facts: await facts(), goals: await goals() }).toEqual(before);
      expect(r.outcome).toEqual({ aborted: true });
      expect(r.replies).toEqual([]);
    }
  );

  test("Stopp nach dem Schreibbeginn: gespeichert, Antwort sichtbar, kein Abbruch gemeldet", async () => {
    const controller = new AbortController();
    const memory = { ...realMemory(), addFact: async (t: string) => (controller.abort(), addFact(t)) };
    const r = await run(source, "/remember trotzdem gespeichert", { memory, controller });
    expect(r.outcome).toEqual({});
    expect(r.replies).toEqual([T.remembered]);
    expect(await facts()).toEqual(["trotzdem gespeichert"]);
  });
});

describe.each(CHANNELS)("%s: Lesen", source => {
  test("/goals zeigt deutsche Überschrift und Leertext, danach das gespeicherte Ziel", async () => {
    const services = { listGoals };
    expect((await run(source, "/goals", { services })).replies).toEqual(["**Offene Ziele:**\nKeine offenen Ziele."]);
    await addGoal("Buch fertig schreiben");
    expect((await run(source, "/goals", { services })).replies).toEqual(["**Offene Ziele:**\n1. Buch fertig schreiben"]);
  });

  test("/memory und /facts listen die Fakten, leer ein deutscher Satz", async () => {
    expect((await run(source, "/memory")).replies).toEqual([T.noFacts]);
    expect(T.noFacts).toBe("Noch keine Fakten gespeichert. Merken: /remember <fakt>");
    expect(T.factsTitle).toBe("Gespeicherte Fakten:");
    await addFact("Alex trinkt morgens Tee");
    await addFact("Mia spielt Cello");
    const r = await run(source, "/facts");
    expect(r.replies).toEqual([`**${T.factsTitle}**\n- Alex trinkt morgens Tee\n- Mia spielt Cello`]);
    expect(r.records[0].format).toBe("markdown");
    expect(T.noFacts).not.toMatch(/stored|No /);
  });

  test("/recall: Suche im Chat des Gesprächs, fünf Treffer, bereinigt vor dem Kürzen", async () => {
    const calls: SearchCall[] = [];
    const long = `​${"a".repeat(250)}`;
    const hits: Message[] = [
      { chat_id: USER, role: "user", content: "Wann war der Urlaub?", created_at: "2026-08-03T22:30:00.000Z" },
      { chat_id: USER, role: "assistant", content: long, created_at: "2026-08-05T09:00:00.000Z" },
      { chat_id: USER, role: "assistant", content: "Bild ![Strand](https://x.invalid/a.png) dazu" },
    ];
    const r = await run(source, "/recall   Urlaub\n im  Sommer", { memory: realMemory(hits, calls) });
    expect(calls).toEqual([{ chatId: USER, query: "Urlaub im Sommer", limit: RECALL_LIMIT }]);
    expect(RECALL_LIMIT).toBe(5);
    expect(r.replies).toEqual([
      `**${T.hitsTitle("Urlaub im Sommer")}**\n\n` +
        "1. [4.8.2026] Du: Wann war der Urlaub?\n\n" +
        `2. [5.8.2026] tybo: ${"a".repeat(200)}...\n\n` +
        `3. [${T.unknownDate}] tybo: Bild Strand dazu`,
    ]);
  });

  test("/search und /find wie /recall, ohne Treffer ein deutscher Satz", async () => {
    expect((await run(source, "/search Urlaub")).replies).toEqual([T.noHits("Urlaub")]);
    expect((await run(source, "/find Urlaub")).replies).toEqual([T.noHits("Urlaub")]);
  });

  test("/recall: Suche scheitert, deutscher Hinweis", async () => {
    const memory = { ...realMemory(), searchMessages: async () => Promise.reject(new Error("db")) };
    expect((await run(source, "/recall Urlaub", { memory })).replies).toEqual([T.searchFailed]);
  });

  test("/recall sucht im richtigen Chat: Topic, Direktchat ohne Telegram, älteres Web-Gespräch", async () => {
    const calls: SearchCall[] = [];
    const memory = realMemory([], calls);
    await run(source, "/recall a", { memory, conversationId: "topic-443" });
    await run(source, "/recall b", { memory, telegram: false });
    const web = await run(source, "/recall c", { memory, conversationId: WEB_ID, telegram: false });
    expect(calls.map(c => c.chatId)).toEqual([GROUP, "web", webChatId(WEB_ID)]);
    // Älteres Web-Gespräch: nichts nach Telegram, Antwort im eigenen Verlauf
    expect(web.mirrored).toEqual([]);
    expect(web.records).toEqual([]);
    expect(web.replies).toEqual([T.noHits("c")]);
  });
});

describe.each(CHANNELS)("%s: reine Web-Gespräche ohne Telegram", source => {
  test("Direktchat ohne Telegram: Speichern wirkt, Antwort nur in der WebUI", async () => {
    const r = await run(source, "/remember ohne Telegram", { telegram: false });
    expect(r.replies).toEqual([T.remembered]);
    expect(r.mirrored).toEqual([]);
    expect(r.records.map(x => x.chatId)).toEqual(["web"]);
    expect(await facts()).toEqual(["ohne Telegram"]);
  });

  test("älteres Web-Gespräch: alle Befehle wirken", async () => {
    const opts = { conversationId: WEB_ID, telegram: false };
    expect((await run(source, "/track Web-Ziel", opts)).replies).toEqual([T.tracked("Web-Ziel")]);
    expect((await run(source, "/done web-ziel", opts)).replies).toEqual([T.completed("Web-Ziel")]);
    expect((await run(source, "/remember Web-Fakt", opts)).replies).toEqual([T.remembered]);
    expect((await run(source, "/memory", opts)).replies).toEqual([`**${T.factsTitle}**\n- Web-Fakt`]);
    expect((await run(source, "/forget Web", opts)).replies).toEqual([T.forgotten("Web-Fakt")]);
    expect(await facts()).toEqual([]);
  });
});
