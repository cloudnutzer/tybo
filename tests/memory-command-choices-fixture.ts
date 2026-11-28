/** Echtes Rückfragen-Register für Befehls-Tests; nur die Zustellung ist eine Attrappe. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { onChoiceDecided, setChoicesFileForTests, type Choice } from "../src/lib/choices";
import { setMemoryAsker } from "../src/lib/memory";
import { createMemoryAsker, createMemoryChoices } from "../src/lib/memory/choices";
import type { SendAndRecordInput } from "../src/lib/outbox";
import type { WebPost } from "../src/lib/review-choices";

export function memoryCommandChoices() {
  const dir = mkdtempSync(join(tmpdir(), "tybo-befehl-auswahl-"));
  setChoicesFileForTests(join(dir, "choices.json"));
  const sent: Choice[] = [];
  const posts: { conversationId: string; post: WebPost }[] = [];
  const notes: SendAndRecordInput[] = [];
  const world = { delivered: true };
  const postWeb = async (conversationId: string, post: WebPost) => (posts.push({ conversationId, post }), world.delivered);
  setMemoryAsker(createMemoryAsker({
    sendChoice: async choice => (sent.push(choice), { sent: world.delivered }),
    postWeb,
    log: () => {},
  }));
  const { handler } = createMemoryChoices({
    sendAndRecord: async input => (notes.push(input), { sent: true, recorded: true }),
    postWeb,
    dmChatId: () => "4711",
    log: () => {},
  });
  const off = onChoiceDecided("memory", handler);
  return {
    world, sent, posts, notes,
    restore() {
      off();
      setMemoryAsker(null);
      setChoicesFileForTests(null);
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
