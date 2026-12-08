/**
 * Fakten und offene Ziele nur für den Prompt (#935). Je MemoryStore ein
 * Speicher für fünf Minuten; Listen und Bereinigung lesen den Store direkt.
 * Alle Schreiber entwerten vor und nach ihrem Aufruf. Laufende Lesezugriffe
 * verwerfen dann ihren alten Stand und warten auch laufende Schreiber ab.
 */
import type { MemoryStore } from "./ports";
import type { MemoryItem } from "./types";

export const PROMPT_MEMORY_TTL_MS = 5 * 60_000;
export type PromptMemoryEntries = [facts: MemoryItem[], goals: MemoryItem[]];
interface MemoryCache {
  read(): Promise<PromptMemoryEntries>;
  write<A extends unknown[], R>(action: (...args: A) => Promise<R>): (...args: A) => Promise<R>;
}
const caches = new WeakMap<MemoryStore, MemoryCache>();

function createCache(store: MemoryStore, now: () => number): MemoryCache {
  let cached: { entries: PromptMemoryEntries; at: number } | undefined;
  let pending: Promise<PromptMemoryEntries> | undefined;
  let revision = 0;
  const writes = new Set<Promise<void>>();
  const invalidate = () => { revision++; cached = undefined; pending = undefined; };
  const load = async (version: number, at: number): Promise<PromptMemoryEntries> => {
    const [facts, goals] = await Promise.allSettled([
      Promise.resolve().then(() => store.facts({ strict: true })),
      Promise.resolve().then(() => store.activeGoals({ strict: true })),
    ]);
    if (version !== revision) return read();
    // Teilresultate bleiben wie zuvor im aktuellen Prompt nutzbar. Fehler
    // werden niemals als leeres Gedächtnis für die nächsten Turns gespeichert.
    const entries: PromptMemoryEntries = [facts.status === "fulfilled" ? facts.value : [], goals.status === "fulfilled" ? goals.value : []];
    if (facts.status === "fulfilled" && goals.status === "fulfilled") cached = { entries, at };
    return entries;
  };
  const read = (): Promise<PromptMemoryEntries> => {
    if (writes.size) return Promise.all(writes).then(read);
    if (cached && now() - cached.at < PROMPT_MEMORY_TTL_MS) return Promise.resolve(cached.entries);
    if (pending) return pending;
    const task = load(revision, now()).finally(() => { if (pending === task) pending = undefined; });
    pending = task;
    return task;
  };
  return { read, write: action => async (...args) => {
    const done = Promise.withResolvers<void>();
    writes.add(done.promise);
    invalidate();
    try { return await action(...args); }
    finally { invalidate(); writes.delete(done.promise); done.resolve(); }
  } };
}

/** Bindet die Invalidierung an alle schreibenden Store-Methoden, auch außerhalb des Dienstes. */
export function withPromptMemoryCache(store: MemoryStore, now: () => number = Date.now): MemoryStore {
  const cache = createCache(store, now);
  const wrapped: MemoryStore = { ...store,
    addFact: cache.write((...args) => store.addFact(...args)),
    archiveFact: cache.write((...args) => store.archiveFact(...args)),
    restoreFact: cache.write((...args) => store.restoreFact(...args)),
    rewriteFact: cache.write((...args) => store.rewriteFact(...args)),
    deleteFact: cache.write((...args) => store.deleteFact(...args)),
    addGoal: cache.write((...args) => store.addGoal(...args)),
    completeGoal: cache.write((...args) => store.completeGoal(...args)),
    cancelGoal: cache.write((...args) => store.cancelGoal(...args)),
    deleteFactById: cache.write((...args) => store.deleteFactById(...args)),
    completeGoalById: cache.write((...args) => store.completeGoalById(...args)),
    cancelGoalById: cache.write((...args) => store.cancelGoalById(...args)),
  };
  caches.set(wrapped, cache);
  return wrapped;
}

/** Auch Port-Attrappen bekommen einen eigenen Zustand; resetStore erzeugt eine neue Instanz. */
export function readPromptMemory(store: MemoryStore): Promise<PromptMemoryEntries> {
  let cache = caches.get(store);
  if (!cache) { cache = createCache(store, Date.now); caches.set(store, cache); }
  return cache.read();
}
