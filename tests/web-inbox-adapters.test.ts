/** Die echten Turn-/Speicheradapter mit kontrollierten Medien, Telegram und Modell. */
import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createBotChat, createTelegramChat, type WebSavedMessage } from "../src/web/bot-turn";
import { createBotInbox } from "../src/web/bot-inbox";
import { InboxStore } from "../src/web/inbox-store";
import { UploadStore } from "../src/web/uploads";
import { abortAllExecutions, abortExecutions, runCancelable } from "../src/lib/execution-context";
import type { TurnOptions } from "../src/lib/chat-turn";
import { PNG } from "./media-fixture";
const dirs: string[] = [];
const journals: InboxStore[] = [];
afterEach(async () => {
  abortAllExecutions();
  for (const j of journals.splice(0)) j.close();
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});

async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), "tybo-inbox-adapter-"));
  dirs.push(dir);
  const uploads = new UploadStore({ dir: join(dir, "uploads") });
  const db = new InboxStore(join(dir, "inbox.sqlite"));
  journals.push(db);
  const saved: WebSavedMessage[] = [],
    core: TurnOptions[] = [],
    mirrors: string[] = [],
    media: string[] = [],
    threads: unknown[] = [];
  const deps = {
    userId: "1234",
    groupId: () => "-1009",
    agentForTopic: () => "general",
    uploads,
    runStreamingTurn: async (o: TurnOptions) => {
      core.push(o);
      return "Antwort";
    },
    saveMessage: async (m: WebSavedMessage) => {
      saved.push(m);
      return true;
    },
    processIntents: async () => {},
    abortEngineCalls: abortExecutions,
    isShuttingDown: () => false,
    scheduleRestartCheck: () => {},
    sendPlain: async (_id: string, text: string) => {
      mirrors.push(text);
    },
    sendAsAgent: async () => {
      mirrors.push("Antwort");
    },
    sendFile: async () => {
      mirrors.push("Datei");
    },
    threadHint: async () => "Offener Faden",
    noteThreads: async (o: unknown) => {
      threads.push(o);
    },
    media: {
      uploadsDir: join(dir, "media"),
      uploadAssetQuick: async (path: string) => {
        media.push(path);
        return { id: "asset-inbox" } as never;
      },
      logError: () => {},
    },
    log: () => {},
  };
  const entry = async (id: string, fileOnly = false) => {
    const r = db.reserve("session", crypto.randomUUID());
    if (r.kind !== "new") throw Error();
    const file = await uploads.save(id, PNG, "Bild.png");
    if (!file.ok) throw Error();
    await uploads.claim(id, [file.attachment.id]);
    return db.accept(
      {
        requestId: r.id,
        conversation: { id, agent: "general" },
        text: "Notiz",
        source: "web",
        fileOnly,
        attachments: [file.attachment],
      },
      false,
    )!.entry;
  };
  return { deps, entry, db, uploads, saved, core, mirrors, media, threads };
}

test("Gespeicherte Telegram-Inbox verarbeitet Medien einmal, behält ID und geclaimte Dateien auch bei Fehler", async () => {
  const f = await fixture();
  const entry = await f.entry("topic-42");
  const updates: { content: string; metadata: Record<string, unknown> }[] = [];
  const chat = createTelegramChat(f.deps);
  const result = await chat.runTurn({
    conversationId: "topic-42",
    agent: "general",
    text: entry.text,
    messageId: entry.id,
    attachments: entry.attachments,
    sink: { progress() {}, notice() {} },
    accepted: {
      update: async (content, metadata) => {
        updates.push({ content, metadata });
      },
    },
  });
  result.afterReply?.();
  await Bun.sleep(10);
  expect(f.core).toHaveLength(1);
  expect(f.core[0].currentMessageId).toBe(entry.id);
  expect(f.core[0].userMessage).toContain("[Image attached:");
  expect(f.core[0].userMessage).toContain("asset-inbox");
  expect(f.core[0].foreignInput).toContain("Foto");
  expect(f.core[0].turnHint).toContain("Offener Faden");
  expect(f.media).toHaveLength(1);
  expect(f.mirrors).toEqual(["Datei", "Antwort"]);
  expect(f.threads).toHaveLength(1);
  expect(f.saved.filter((m) => m.role === "user")).toHaveLength(0);
  expect(updates).toHaveLength(1);
  expect(updates[0].metadata.attachments).toMatchObject([{ id: entry.attachments[0].id, assetId: "asset-inbox" }]);
  const failed = createTelegramChat({
    ...f.deps,
    sendFile: async () => {
      throw Error("Spiegel fehlgeschlagen");
    },
  });
  // Issue #1049: gescheiterte Kopie nach Telegram, der Turn läuft trotzdem mit Vermerk
  let failedUpdates = 0;
  const afterMirrorFailure = await failed.runTurn({
    conversationId: "topic-42",
    agent: "general",
    text: "Wieder neu beauftragt",
    messageId: entry.id,
    attachments: entry.attachments,
    sink: { progress() {}, notice() {} },
    accepted: { update: async () => void failedUpdates++ },
  });
  expect(afterMirrorFailure.failed).toBeUndefined();
  expect(afterMirrorFailure.info?.mirror).toBe("failed");
  expect(failedUpdates).toBe(1);
  expect((await f.uploads.find("topic-42", entry.attachments[0].id))?.state).toBe("sent");
});

test("Gespeicherte Web-UUID-Inbox ergänzt denselben Eintrag statt einer zweiten Nutzerzeile", async () => {
  const f = await fixture();
  const entry = await f.entry(crypto.randomUUID());
  let updated = 0;
  const result = await createBotChat(f.deps).runTurn({
    conversationId: entry.conversation.id,
    agent: "general",
    text: "Analyse",
    messageId: entry.id,
    attachments: entry.attachments,
    sink: { progress() {}, notice() {} },
    accepted: {
      update: async () => {
        updated++;
      },
    },
  });
  expect(result.text).toBe("Antwort");
  expect(updated).toBe(1);
  expect(f.core[0].currentMessageId).toBe(entry.id);
  expect(f.saved.filter((m) => m.role === "user")).toHaveLength(0);
  expect(f.mirrors).toHaveLength(0);
});

test("Nur Ablage spiegelt mit echtem Port ohne Medien, Modell, Fäden oder Nutzer-Speicherduplikat", async () => {
  const f = await fixture();
  const entry = await f.entry("topic-42", true);
  const port = createBotInbox({ ...f.deps, client: () => null });
  await port.mirror(entry);
  expect(f.mirrors).toEqual(["Datei"]);
  expect(f.core).toEqual([]);
  expect(f.media).toEqual([]);
  expect(f.saved).toEqual([]);
  expect(f.threads).toEqual([]);
});

test("Gemeinsame Sperre umfasst fremden Telegram-Update-Bereich einschließlich Nacharbeit", async () => {
  const f = await fixture();
  const port = createBotInbox({ ...f.deps, client: () => null });
  let release!: () => void;
  const telegram = runCancelable("topic:-1009:42", () => new Promise<void>((r) => (release = r)));
  expect(port.busy("topic-42")).toBe(true);
  expect(port.reserve("topic-42", "general")).toBeNull();
  release();
  await telegram;
  const reserved = port.reserve("topic-42", "general");
  expect(reserved).not.toBeNull();
  reserved!.release();
});
