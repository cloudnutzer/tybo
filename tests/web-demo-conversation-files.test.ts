import { expect, test } from "bun:test";
import { startDemoServer } from "../src/web/demo";
import { DEMO_FILE_COUNT, DEMO_FILES_TOPIC, DEMO_OLD_FILE_MESSAGE } from "../src/web/demo-conversation-files";
import type { ConversationFile } from "../src/web/conversation-files";

test("Demo hat über 200 Dateien, Ablauf, zwei Uploads und ein Ziel jenseits der ersten Verlaufsseite", async () => {
  const demo = await startDemoServer({ host: "127.0.0.1", port: 0, password: "demo-passwort-lang", allowedHosts: [] }, { log() {} });
  try {
    const base = `${demo.server.url}/api/conversations/${DEMO_FILES_TOPIC}`;
    const first = await (await fetch(`${base}/files`)).json();
    expect(first.total).toBe(DEMO_FILE_COUNT);
    expect(first.files.some((entry: ConversationFile) => entry.file.expired)).toBe(true);
    expect(first.files.filter((entry: ConversationFile) => entry.uploaded)).toHaveLength(2);
    for (const entry of first.files.filter((entry: ConversationFile) => entry.uploaded)) expect((await fetch(demo.server.url + entry.file.url)).status).toBe(200);
    const history = await (await fetch(`${base}/messages`)).json();
    expect(history.hasMore).toBe(true);
    expect(history.messages.some((message: { id: string }) => message.id === DEMO_OLD_FILE_MESSAGE)).toBe(false);
    let cursor = first.nextCursor;
    let old: ConversationFile | undefined;
    while (cursor) {
      const page = await (await fetch(`${base}/files?before=${encodeURIComponent(cursor)}`)).json();
      old ??= page.files.find((entry: ConversationFile) => entry.messageId === DEMO_OLD_FILE_MESSAGE);
      cursor = page.nextCursor;
    }
    expect(old?.file.name).toBe("Startnotiz.md");
  } finally { await demo.stop(); }
});
