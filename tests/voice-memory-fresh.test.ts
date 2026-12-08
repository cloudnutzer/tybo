/** #935/#520: Sprachkontext sieht fremde Store-Schreiber sofort, der Prompt-Speicher bleibt gültig. */
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { forgetUserProfile } from "../src/agents/profile";
import * as jobMask from "../src/lib/jobs/mask";
import { getFreshMemoryContext, getMemorySelection } from "../src/lib/memory";
import { createSpeech } from "../src/lib/speech/chain";
import { getStore, resetStore } from "../src/lib/store";
import { fileMemory } from "../src/lib/store/file/memory";
import type { MemoryStore } from "../src/lib/store/ports";
import { withPromptMemoryCache } from "../src/lib/store/prompt-memory-cache";
import { probeCallModel, type CallModelResolution } from "../src/lib/voice-brain/call-model";
import { createVoiceContext } from "../src/lib/voice-brain/context";
import type { BrainBackend } from "../src/lib/voice-brain/types";
import { createBotCall } from "../src/web/bot-call";

const OLD_FACT = "Das Nordbeet bekommt morgens Sonne";
const NEW_FACT = "Das Südbeet bekommt abends Sonne";
const EXTRA_FACTS = Array.from({ length: 12 }, (_, i) => `Beet ${i + 1} wird mit Laub gemulcht`);
const GOAL = "Das Gartenbeet planen";
const NOW = Date.UTC(2026, 11, 1, 10);
const READY: CallModelResolution = {
  spec: "openrouter:test", kind: "openrouter", model: "test", via: "openrouter", effort: "low",
  ready: true, expectation: "Attrappe", billing: "openrouter", costsMoney: true, setting: "auto", source: "code",
};

let root: string, previousCwd: string, previousMemoryPath: string | undefined;
let previousMemoryBudget: string | undefined;
let writer: MemoryStore;
let clock: ReturnType<typeof spyOn<DateConstructor, "now">>;
let secrets: ReturnType<typeof spyOn<typeof jobMask, "projectSecretsOrThrow">>;

beforeEach(async () => {
  previousCwd = process.cwd();
  previousMemoryPath = process.env.MEMORY_FILE_PATH;
  previousMemoryBudget = process.env.MEMORY_CONTEXT_CHARS;
  process.env.MEMORY_CONTEXT_CHARS = "100";
  root = mkdtempSync(join(tmpdir(), "tybo-voice-memory-"));
  process.chdir(root);
  const file = join(root, "memory.json");
  process.env.MEMORY_FILE_PATH = file;
  resetStore();
  forgetUserProfile();
  clock = spyOn(Date, "now").mockReturnValue(NOW);
  // realRecentJobs hat seinen Projektordner schon beim Import gewählt: keine .env oder Jobs lesen.
  secrets = spyOn(jobMask, "projectSecretsOrThrow").mockImplementation(() => { throw new Error("Keine Jobliste im Test"); });
  writer = withPromptMemoryCache(fileMemory(() => file));
  expect(getStore().backend).toBe("file");
  expect(getStore().memory).not.toBe(writer);
  await writer.addFact(OLD_FACT);
  for (const fact of EXTRA_FACTS) await writer.addFact(fact);
  await writer.addGoal(GOAL);
});

afterEach(() => {
  clock.mockRestore();
  secrets.mockRestore();
  process.chdir(previousCwd);
  if (previousMemoryPath === undefined) delete process.env.MEMORY_FILE_PATH;
  else process.env.MEMORY_FILE_PATH = previousMemoryPath;
  if (previousMemoryBudget === undefined) delete process.env.MEMORY_CONTEXT_CHARS;
  else process.env.MEMORY_CONTEXT_CHARS = previousMemoryBudget;
  resetStore();
  forgetUserProfile();
  rmSync(root, { recursive: true, force: true });
});

function contextReader(): () => Promise<string> {
  const profile = spyOn({ load: async () => "Testprofil" }, "load");
  const context = createVoiceContext({
    agent: { systemPrompt: "Sprachkontext" },
    deps: {
      getUserProfile: profile,
      getMemoryContext: getFreshMemoryContext,
      getRecentMessages: async () => [],
    },
  });
  return async () => {
    const text = await context.load("test-chat");
    expect(profile).toHaveBeenCalledTimes(1);
    return text;
  };
}

function probeReader(): () => Promise<string> {
  return async () => {
    const prompts: string[] = [];
    const backend: BrainBackend = {
      id: "test", label: "Attrappe",
      async *stream(call) { prompts.push(call.system); yield { text: "Das ist eine Testantwort." }; },
    };
    const result = await probeCallModel({ resolution: READY, backendOptions: { factories: { openrouter: () => backend } } });
    expect(result.samples).toHaveLength(3);
    expect(prompts).toHaveLength(3);
    return prompts[0];
  };
}

function phoneReader(): () => Promise<string> {
  let prompt = "";
  const speech = createSpeech({
    stt: [{ id: "parakeet", label: "Attrappe", local: true, available: () => ({ ok: true }), transcribe: async () => "" }],
    tts: [], getSettings: () => ({}), env: () => ({}), log: () => {}, readFile: async () => Buffer.alloc(0),
  });
  const port = createBotCall({
    userId: "123456789", groupId: () => null, agentForTopic: () => "general",
    speech: () => speech, resolve: async () => READY, settings: () => ({}),
    createBackend: () => ({ id: "test", label: "Attrappe", prepare: async text => { prompt = text; }, async *stream() {} }),
    readRestart: async () => null, isIntakeClosed: () => false, searchAvailable: () => false,
    reserveRequest: () => () => {}, greeting: false, env: {}, log: () => {},
  });
  return async () => {
    const line = await port.open({ conversationId: "dm", agent: "general", tts: "browser", signal: new AbortController().signal });
    line.close();
    return prompt;
  };
}

function expectCompleteMemory(text: string, facts: string[]): void {
  const section = text.split("## MEMORY\n")[1]?.split("\n\n---\n\n")[0];
  expect(section).toBeDefined();
  for (const fact of facts) expect(section).toContain(fact);
  expect(section).not.toContain("facts shown");
}

for (const [name, reader] of [["Sprachkontext", contextReader], ["Modellprobe", probeReader], ["Telefonhörer", phoneReader]] as const) {
  for (const change of ["archivieren", "löschen"] as const) {
    test(`${name}: Datei über Budget vollständig, extern ${change} sofort sichtbar, Prompt-Auswahl bleibt gespeichert`, async () => {
      const read = reader();
      const prompt = await getMemorySelection();
      expect(prompt.context).toContain(OLD_FACT);
      expect(prompt.context).toContain(GOAL);
      expectCompleteMemory(await read(), [OLD_FACT, ...EXTRA_FACTS]);
      const fact = (await writer.facts()).find(item => item.content === OLD_FACT)!;
      if (change === "archivieren") expect(await writer.archiveFact(String(fact.id), fact.content)).toBe("changed");
      else expect(await writer.deleteFactById(String(fact.id))).toBe(true);
      await writer.addFact(NEW_FACT);
      await writer.completeGoal(GOAL);
      const fresh = await read();
      expectCompleteMemory(fresh, [NEW_FACT, ...EXTRA_FACTS]);
      expect(fresh).not.toContain(OLD_FACT);
      expect(fresh).not.toContain(GOAL);
      expect(Date.now()).toBe(NOW);
      expect(await getMemorySelection()).toEqual(prompt);
    });
  }
}
