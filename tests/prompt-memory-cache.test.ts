/** #935: Store-gebundener Prompt-Speicher, Uhr und laufende Zugriffe steuerbar. */
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileMemory } from "../src/lib/store/file/memory";
import type { MemoryStore } from "../src/lib/store/ports";
import { PROMPT_MEMORY_TTL_MS, readPromptMemory, withPromptMemoryCache } from "../src/lib/store/prompt-memory-cache";
import type { MemoryItem } from "../src/lib/store/types";

let dir: string, file: string, now: number;
let raw: MemoryStore, cached: MemoryStore;
let facts: ReturnType<typeof spyOn<MemoryStore, "facts">>;
let goals: ReturnType<typeof spyOn<MemoryStore, "activeGoals">>;
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "tybo-prompt-cache-")); file = join(dir, "memory.json"); now = 0;
  raw = fileMemory(() => file);
  await raw.addFact("Erfundenes Gartenbeet"); await raw.addGoal("Beet planen");
  facts = spyOn(raw, "facts"); goals = spyOn(raw, "activeGoals");
  cached = withPromptMemoryCache(raw, () => now);
});
afterEach(() => { facts.mockRestore(); goals.mockRestore(); rmSync(dir, { recursive: true, force: true }); });

test("Treffer und Ablauf genau bei fünf Minuten; häufige Treffer verlängern die Frist nicht", async () => {
  const first = await readPromptMemory(cached);
  now = PROMPT_MEMORY_TTL_MS - 1;
  expect(await readPromptMemory(cached)).toBe(first);
  expect(facts).toHaveBeenCalledTimes(1); expect(goals).toHaveBeenCalledTimes(1);
  now++;
  expect(await readPromptMemory(cached)).toEqual(first);
  expect(facts).toHaveBeenCalledTimes(2); expect(goals).toHaveBeenCalledTimes(2);
  expect(facts).toHaveBeenCalledWith({ strict: true }); expect(goals).toHaveBeenCalledWith({ strict: true });
});

test("mehrere Turns teilen ein laufendes Laden", async () => {
  const rows = await raw.facts(); facts.mockClear();
  const pending = Promise.withResolvers<MemoryItem[]>();
  const started = Promise.withResolvers<void>();
  facts.mockImplementationOnce(() => { started.resolve(); return pending.promise; });
  const turns = [readPromptMemory(cached), readPromptMemory(cached), readPromptMemory(cached)];
  await started.promise;
  expect(facts).toHaveBeenCalledTimes(1); expect(goals).toHaveBeenCalledTimes(1);
  pending.resolve(rows);
  const results = await Promise.all(turns);
  expect(results[0]).toBe(results[1]); expect(results[1]).toBe(results[2]);
});

const writes: [string, (store: MemoryStore, fact: MemoryItem, goal: MemoryItem) => Promise<unknown>][] = [
  ["addFact", s => s.addFact("Noch ein Gartenbeet")],
  ["archiveFact", (s, f) => s.archiveFact(String(f.id), f.content)],
  ["restoreFact", (s, f) => s.restoreFact(String(f.id))],
  ["rewriteFact", (s, f) => s.rewriteFact(String(f.id), f.content, "Neuer Beetplan")],
  ["deleteFact", (s, f) => s.deleteFact(f.content)],
  ["deleteFactById", (s, f) => s.deleteFactById(String(f.id))],
  ["addGoal", s => s.addGoal("Weg planen")],
  ["completeGoal", (s, _f, g) => s.completeGoal(g.content)],
  ["cancelGoal", (s, _f, g) => s.cancelGoal(g.content)],
  ["completeGoalById", (s, _f, g) => s.completeGoalById(String(g.id))],
  ["cancelGoalById", (s, _f, g) => s.cancelGoalById(String(g.id))],
];
for (const [name, change] of writes) test(`direkter Store-Schreiber ${name} entwertet Fakten und Ziele`, async () => {
  const [fact] = await raw.facts(), [goal] = await raw.activeGoals();
  if (name === "restoreFact") await raw.archiveFact(String(fact.id), fact.content);
  facts.mockClear(); goals.mockClear();
  const before = await readPromptMemory(cached);
  await change(cached, fact, goal);
  const after = await readPromptMemory(cached);
  expect(after).not.toEqual(before);
  expect(facts).toHaveBeenCalledTimes(2); expect(goals).toHaveBeenCalledTimes(2);
});

for (const part of ["facts", "activeGoals"] as const) test(`${part}: Fehler nie zwischenspeichern, erfolgreiche andere Hälfte bleibt nutzbar`, async () => {
  const spy = part === "facts" ? facts : goals;
  spy.mockRejectedValueOnce(new Error("Lesefehler"));
  const partial = await readPromptMemory(cached);
  expect(partial[part === "facts" ? 0 : 1]).toEqual([]);
  expect(partial[part === "facts" ? 1 : 0]).toHaveLength(1);
  expect((await readPromptMemory(cached)).map(rows => rows.length)).toEqual([1, 1]);
  expect(spy).toHaveBeenCalledTimes(2);
  await readPromptMemory(cached);
  expect(spy).toHaveBeenCalledTimes(2);
});

test("erfolgreich leere Listen werden gespeichert", async () => {
  await cached.deleteFact("Gartenbeet"); await cached.cancelGoal("Beet planen");
  facts.mockClear(); goals.mockClear();
  expect(await readPromptMemory(cached)).toEqual([[], []]);
  expect(await readPromptMemory(cached)).toEqual([[], []]);
  expect(facts).toHaveBeenCalledTimes(1); expect(goals).toHaveBeenCalledTimes(1);
});

test("Schreiben während des Ladens verwirft dessen Ergebnis auch für die wartenden Turns", async () => {
  const old = await raw.facts(); facts.mockClear();
  const pending = Promise.withResolvers<MemoryItem[]>(), started = Promise.withResolvers<void>();
  facts.mockImplementationOnce(() => { started.resolve(); return pending.promise; });
  const first = readPromptMemory(cached);
  await started.promise;
  await cached.addFact("Späteres Beet");
  pending.resolve(old);
  expect((await first)[0].map(f => f.content)).toContain("Späteres Beet");
  expect(await readPromptMemory(cached)).toBe(await first);
  expect(facts).toHaveBeenCalledTimes(2);
});

test("Lesen wartet einen laufenden Schreibzugriff ab; auch fehlgeschlagene Schreiber entwerten", async () => {
  await readPromptMemory(cached);
  const pending = Promise.withResolvers<boolean>();
  const writer = spyOn(raw, "addFact").mockImplementation(() => pending.promise);
  try {
    const write = cached.addFact("unklar");
    const read = readPromptMemory(cached);
    expect(facts).toHaveBeenCalledTimes(1);
    pending.reject(new Error("Schreibbestätigung fehlt"));
    await expect(write).rejects.toThrow("Schreibbestätigung fehlt");
    await read;
    expect(facts).toHaveBeenCalledTimes(2);
  } finally { writer.mockRestore(); }
});

test("zweite Store-Instanz wie ein anderer Prozess: Änderung erst nach Ablauf; Listen lesen sofort frisch", async () => {
  const second = withPromptMemoryCache(fileMemory(() => file), () => now);
  await readPromptMemory(cached); await readPromptMemory(second);
  await cached.addFact("Extern sichtbares Beet");
  expect((await readPromptMemory(cached))[0]).toHaveLength(2);
  expect((await readPromptMemory(second))[0]).toHaveLength(1);
  expect(await second.facts()).toHaveLength(2);
  expect(await second.facts({ strict: true })).toHaveLength(2);
  now += PROMPT_MEMORY_TTL_MS;
  expect((await readPromptMemory(second))[0]).toHaveLength(2);
});

test("echter zweiter Prozess sieht den externen Schreibzugriff nach fünf injizierten Minuten", async () => {
  const child = Bun.spawn([process.execPath, "--no-env-file", join(import.meta.dir, "prompt-memory-cache-child.ts"), file], {
    cwd: dir, env: { PATH: process.env.PATH ?? "", HOME: dir }, stdin: "pipe", stdout: "pipe", stderr: "pipe",
  });
  const reader = child.stdout.getReader();
  let buffer = "";
  const line = async (): Promise<string[]> => {
    while (!buffer.includes("\n")) {
      const chunk = await reader.read();
      if (chunk.done) throw new Error("Testprozess endete zu früh");
      buffer += new TextDecoder().decode(chunk.value);
    }
    const end = buffer.indexOf("\n"), text = buffer.slice(0, end);
    buffer = buffer.slice(end + 1);
    return JSON.parse(text);
  };
  try {
    expect(await line()).toEqual(["Erfundenes Gartenbeet"]);
    await cached.addFact("Beet aus erstem Prozess");
    child.stdin.write("read\n");
    expect(await line()).toEqual(["Erfundenes Gartenbeet"]);
    child.stdin.write("expire\n");
    expect(await line()).toEqual(["Erfundenes Gartenbeet", "Beet aus erstem Prozess"]);
    child.stdin.write("exit\n"); child.stdin.end();
    expect(await child.exited).toBe(0);
    expect(await new Response(child.stderr).text()).toBe("");
  } finally { child.kill(); await child.exited; reader.releaseLock(); }
});
