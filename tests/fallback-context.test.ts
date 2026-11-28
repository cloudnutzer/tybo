/**
 * Kontext für die Fallback-Kette (Issue #331): der Helfer baut ihn je
 * Unterhaltung (chatId, Topic, Agent, Nachricht), die Fortsetzungs-Funktion
 * nimmt die Unterhaltung des Tasks. Prompt-Bau und Kette sind ersetzt.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { abortError, isAbortError } from "../src/lib/execution-context";
import { buildPromptContext, type PromptContextOptions, type PromptSources } from "../src/lib/prompt-builder";
import { CONTEXT_MAX_CHARS } from "../src/lib/conversation-context";
import type { Message } from "../src/lib/store/types";
import { NO_BACKEND_REPLY, type FallbackRequest, type FallbackResult } from "../src/lib/fallback/chain";
import {
  fallbackContextFor,
  fallbackReplyFor,
  fallbackReplyForTask,
  setFallbackHelperForTests,
  type FallbackConversation,
} from "../src/lib/fallback/context";

afterEach(() => setFallbackHelperForTests());

const NOW = new Date("2026-11-20T10:00:00Z");
const message = (role: Message["role"], content: string, msgId?: string): Message => ({
  chat_id: "42", role, content, created_at: NOW.toISOString(), metadata: { msgId },
});
const sourcesFor = (messages: Message[]): Partial<PromptSources> => ({
  agent: () => undefined, overrides: () => "", consultation: () => "",
  profile: async () => "Profil", core: async () => "Kern", memory: async () => "",
  knowledge: async () => "", similar: async () => [],
  recent: async (_chat, limit) => messages.slice(-limit),
  now: () => NOW, timeZone: () => "UTC",
});

describe("Ersatz-Kontext mit echtem Prompt-Bau (#582)", () => {
  test.each([5_000, 100_000])("letzte Antwort mit %s Zeichen: dieselbe Kürzung und harte Grenze wie im Motor-Prompt", async size => {
    const sentence = "Punkt 4 erklärt die blaue Tür.";
    const answer = "a".repeat(3_000) + sentence + "b".repeat(size - 3_000 - sentence.length);
    const sources = sourcesFor([
      message("user", "alt".repeat(7_000)), message("assistant", "o".repeat(7_000)),
      message("assistant", answer), message("user", "Frage", "aktuell"),
    ]);
    const opts = { userMessage: "Frage", currentMessageId: "aktuell", chatId: "42", agentName: "general" };
    const normal = await buildPromptContext(opts, sources);
    const moved = await buildPromptContext({ ...opts, handover: { fromLabel: "Claude Code", reason: "limit", since: NOW.getTime() } }, sources);
    expect(moved.fallbackContext).toBe(normal.fallbackContext);
    const heading = "## RECENT CONVERSATION\n";
    const history = normal.fullPrompt.split("\n\n---\n\n").find(s => s.startsWith(heading))!;
    expect(normal.fallbackContext).toContain(history);
    expect(history.length - heading.length).toBeLessThanOrEqual(CONTEXT_MAX_CHARS);
    expect(normal.fallbackContext).not.toContain("Frage");
    expect(normal.fallbackContext).not.toContain("alt".repeat(100));
    expect(normal.fallbackContext).toContain("## USER PROFILE\nProfil");
    expect(normal.fallbackContext).toContain("## USER CORE (confirmed by the user)\nKern");
    if (size === 5_000) {
      expect(normal.fallbackContext).toContain(answer);
      expect(normal.fallbackContext).toMatch(/o+ \[truncated, \d+ chars omitted\]/);
    } else {
      expect(history.length - heading.length).toBe(CONTEXT_MAX_CHARS);
      expect(history).toMatch(/\[truncated, \d+ chars omitted\]$/);
    }
  });

  test("Fallback-Helfer und Task: ohne gespeicherte aktuelle Eingabe bleibt die wortgleiche ältere Frage", async () => {
    const sources = sourcesFor([message("assistant", "Antwort"), message("user", "Noch einmal", "alt")]);
    const build = (opts: PromptContextOptions) => buildPromptContext(opts, sources);
    const context = await fallbackContextFor({ chatId: "42", message: "Noch einmal" }, build);
    expect(context).toContain("User: Noch einmal");
    const calls: FallbackRequest[] = [];
    setFallbackHelperForTests({
      loadContext: c => fallbackContextFor(c, build),
      runChain: async request => { calls.push(request); return { text: "Ersatz", source: "ollama" }; },
    });
    await fallbackReplyForTask({ chat_id: "42", original_prompt: "Noch einmal" }, "99");
    expect(calls).toEqual([{ question: "Noch einmal", context, agentName: "general", channel: undefined }]);
  });
});

/** Prompt-Bau-Attrappe: Kontext aus chatId, Topic und Agent */
function fakeBuild() {
  const calls: PromptContextOptions[] = [];
  const build = async (o: PromptContextOptions) => {
    calls.push(o);
    return { fullPrompt: "voll", fallbackContext: `## RECENT CONVERSATION\nchat=${o.chatId} topic=${o.topicId ?? "-"} agent=${o.agentName}` };
  };
  return { build, calls };
}

/** Helfer mit ersetztem Kontext und ersetzter Kette */
function captureHelper(result: FallbackResult = { text: "Ersatz", source: "openrouter", model: "m" }) {
  const loads: FallbackConversation[] = [];
  const chains: FallbackRequest[] = [];
  const { build } = fakeBuild();
  setFallbackHelperForTests({
    loadContext: async (c) => {
      loads.push(c);
      return fallbackContextFor(c, build);
    },
    runChain: async (r): Promise<FallbackResult> => {
      chains.push(r);
      return result;
    },
  });
  return { loads, chains };
}

describe("fallbackContextFor", () => {
  test("gibt chatId, Topic, Agent und Nachricht an den Prompt-Bau und liefert dessen fallbackContext", async () => {
    const { build, calls } = fakeBuild();
    const ctx = await fallbackContextFor({ chatId: "42", topicId: 7, agent: "research", message: "Frage" }, build);
    expect(calls).toEqual([{ chatId: "42", topicId: 7, agentName: "research", userMessage: "Frage" }]);
    expect(ctx).toBe("## RECENT CONVERSATION\nchat=42 topic=7 agent=research");
  });

  test("Topic-Isolation: zwei Topics derselben chatId und der Direktchat bekommen je eigenen Kontext", async () => {
    const { build, calls } = fakeBuild();
    const a = await fallbackContextFor({ chatId: "42", topicId: 7, agent: "general", message: "x" }, build);
    const b = await fallbackContextFor({ chatId: "42", topicId: 8, agent: "general", message: "x" }, build);
    const dm = await fallbackContextFor({ chatId: "42", agent: "general", message: "x" }, build);
    expect(new Set([a, b, dm]).size).toBe(3);
    expect(calls.map((c) => c.topicId)).toEqual([7, 8, undefined]);
  });

  test("ohne Agent: general", async () => {
    const { build, calls } = fakeBuild();
    await fallbackContextFor({ chatId: "42", message: "x" }, build);
    expect(calls[0].agentName).toBe("general");
  });

  test("Prompt-Bau wirft: derselbe Fehler geht an den Aufrufer, kein leerer Kontext", async () => {
    const fehler = new Error("kein Speicher");
    await expect(
      fallbackContextFor({ chatId: "42", message: "x" }, async () => {
        throw fehler;
      })
    ).rejects.toBe(fehler);
  });

  test("Abbruch beim Prompt-Bau: AbortError geht unverändert weiter", async () => {
    const abbruch = abortError();
    let error: unknown;
    try {
      await fallbackContextFor({ chatId: "42", message: "x" }, async () => {
        throw abbruch;
      });
    } catch (e) {
      error = e;
    }
    expect(error).toBe(abbruch);
    expect(isAbortError(error)).toBe(true);
  });
});

describe("fallbackReplyFor", () => {
  test.each([
    { message: "merk dir das", text: "Ersatz", source: "openrouter", notice: true },
    { message: "erinnerst du dich an den Plan?", text: "Ersatz", source: "openrouter", notice: false },
    { message: "merk dir das", text: "Ersatz\n[REMEMBER: prefers | Tee]", source: "openrouter", notice: false },
    { message: "merk dir das", text: "Ersatz", source: "none", notice: false },
  ] as const)("Hinweis im Kontext-Helfer: %j", async ({ message, text, source, notice }) => {
    captureHelper({ text, source });
    const reply = await fallbackReplyFor({ chatId: "42", message });
    const expected = text + (notice ? "\n\nHinweis: Das Ersatzmodell hat nichts gespeichert." : "")
      + (source === "none" ? "" : `\n\n_(Antwort über ${source})_`);
    expect(reply).toBe(expected);
  });

  test("Kontext der Unterhaltung geht in die Kette, Antwort mit deutschem Zusatz", async () => {
    const { chains } = captureHelper();
    const reply = await fallbackReplyFor({ chatId: "42", topicId: 3, agent: "general", message: "Wie spät?" });
    expect(reply).toBe("Ersatz\n\n_(Antwort über openrouter)_");
    expect(chains).toEqual([{ question: "Wie spät?", context: "## RECENT CONVERSATION\nchat=42 topic=3 agent=general", agentName: "general", channel: undefined }]);
  });

  test.each([undefined, "telegram", "web"] as const)("Agent und Kanal %s gehen bis in Prompt-Bau und Kette", async channel => {
    const { build, calls } = fakeBuild();
    const chains: FallbackRequest[] = [];
    setFallbackHelperForTests({
      loadContext: c => fallbackContextFor(c, build),
      runChain: async r => { chains.push(r); return { text: "Ersatz", source: "ollama" }; },
    });
    await fallbackReplyFor({ chatId: "42", agent: "research", message: "Frage", channel });
    expect(calls[0].channel).toBe(channel);
    expect(chains[0]).toMatchObject({ agentName: "research", channel });
  });

  test.each([
    ["Fehler", () => new Error("kein Speicher")],
    ["Abbruch", () => abortError()],
  ])("Kontextaufbau scheitert (%s): Kette startet nicht, Fehler geht an den Aufrufer", async (_name, makeError) => {
    const fehler = makeError();
    const chains: FallbackRequest[] = [];
    setFallbackHelperForTests({
      loadContext: (c) =>
        fallbackContextFor(c, async () => {
          throw fehler;
        }),
      runChain: async (r): Promise<FallbackResult> => {
        chains.push(r);
        return { text: "Ersatz", source: "openrouter", model: "m" };
      },
    });
    await expect(fallbackReplyFor({ chatId: "42", topicId: 3, message: "Wie spät?" })).rejects.toBe(fehler);
    expect(chains).toHaveLength(0);
  });
});

describe("fallbackReplyForTask (Fortsetzungszweige in bot.ts)", () => {
  test("ohne Ersatzantwort nennt auch die Knopf-Fortsetzung den Hauptmotor und die Prüfwege", async () => {
    captureHelper({ text: NO_BACKEND_REPLY, source: "none" });
    const reply = await fallbackReplyForTask({ chat_id: "42", original_prompt: "Weiter" }, "99");
    expect(reply).toBe(NO_BACKEND_REPLY);
    for (const part of ["Hauptmotor ist ausgefallen", "Status", "/motor", "tybo pruefen"]) expect(reply).toContain(part);
    expect(reply).not.toContain("Claude");
  });

  test("auch eine fortgesetzte Rückfrage erhält beim ursprünglichen Erinnerungsauftrag den Hinweis", async () => {
    captureHelper();
    const reply = await fallbackReplyForTask({ chat_id: "42", original_prompt: "erinnere mich um 17 Uhr" }, "99");
    expect(reply).toBe("Ersatz\n\nHinweis: Das Ersatzmodell hat nichts gespeichert.\n\n_(Antwort über openrouter)_");
  });

  test("nimmt chat_id, thread_id und metadata.agent_name des Tasks, nicht die aktuelle Unterhaltung", async () => {
    const { loads, chains } = captureHelper();
    await fallbackReplyForTask(
      { chat_id: "100", thread_id: 9, metadata: { agent_name: "finance" }, original_prompt: "Was kostet das?" },
      "999"
    );
    expect(loads).toEqual([{ chatId: "100", topicId: 9, agent: "finance", message: "Was kostet das?" }]);
    expect(chains[0].context).toBe("## RECENT CONVERSATION\nchat=100 topic=9 agent=finance");
    expect(chains[0].context).not.toContain("999");
    expect(chains[0].agentName).toBe("finance");
    expect(chains[0].channel).toBeUndefined();
  });

  test("zwei Tasks aus verschiedenen Topics bekommen je ihren Kontext", async () => {
    const { chains } = captureHelper();
    await fallbackReplyForTask({ chat_id: "100", thread_id: 1, original_prompt: "a" }, "100");
    await fallbackReplyForTask({ chat_id: "100", thread_id: 2, original_prompt: "b" }, "100");
    expect(chains.map((c) => c.context)).toEqual([
      "## RECENT CONVERSATION\nchat=100 topic=1 agent=general",
      "## RECENT CONVERSATION\nchat=100 topic=2 agent=general",
    ]);
  });

  test("ohne chat_id die Unterhaltung des Knopfdrucks, ohne thread_id der Direktchat", async () => {
    const { loads } = captureHelper();
    await fallbackReplyForTask({ original_prompt: "c", thread_id: null }, "555");
    expect(loads).toEqual([{ chatId: "555", topicId: undefined, agent: "general", message: "c" }]);
  });
});

describe("Altauftrag mit messages_snapshot (Knopf atask:, Issue #348)", () => {
  // Scheitert das Fortsetzen eines alten Auftrags aus dem Gateway, antwortet
  // das Ersatzmodell im Gespräch des Auftrags: Chat und Topic vom Auftrag,
  // ohne agent_name der Agent general. Gilt mit und ohne alten Prozessor.
  test("Ersatzantwort mit chatId und Topic des Auftrags, Agent general", async () => {
    const { loads, chains } = captureHelper();
    await fallbackReplyForTask(
      {
        chat_id: "77",
        thread_id: 12,
        original_prompt: "Hilfe",
        metadata: { messages_snapshot: [{ role: "user", content: "Hilfe" }], tool_use_id: "tu-1" },
      },
      "999"
    );
    expect(loads).toEqual([{ chatId: "77", topicId: 12, agent: "general", message: "Hilfe" }]);
    expect(chains[0].context).toContain("chat=77 topic=12 agent=general");
  });
});
