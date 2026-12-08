/** Zweiter Prozess für #935, nur erfundene lokale Testdaten, kein Bot-Einstieg. */
import { createInterface } from "node:readline";
import { fileMemory } from "../src/lib/store/file/memory";
import { PROMPT_MEMORY_TTL_MS, readPromptMemory, withPromptMemoryCache } from "../src/lib/store/prompt-memory-cache";

let now = 0;
const store = withPromptMemoryCache(fileMemory(() => process.argv[2]!), () => now);
const report = async () => { console.log(JSON.stringify((await readPromptMemory(store))[0].map(f => f.content))); };
await report();
for await (const line of createInterface({ input: process.stdin })) {
  if (line === "exit") break;
  if (line === "expire") now += PROMPT_MEMORY_TTL_MS;
  await report();
}
