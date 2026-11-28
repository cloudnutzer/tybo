// Ablaufkennzeichen entstehen beim Lesen, ohne den gespeicherten Verlauf zu ändern.
import { afterAll, afterEach, expect, test } from "bun:test";
import { mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createWebServer, type WebServer } from "../src/web/server";
import { ConversationStore } from "../src/web/store";
import { toApiAttachment } from "../src/web/attachments";
import { UploadStore } from "../src/web/uploads";
import { makeRoot, startAttachmentServer, TOPIC, GROUP } from "./attachments-fixture";
import { PNG } from "./media-fixture";

const root = await makeRoot("tybo-retention-files-");
const servers: WebServer[] = [];
afterEach(async () => { for (const server of servers.splice(0)) await server.stop(); });
afterAll(() => root.cleanup());

test("Outbox: Verlauf bleibt, fehlende Datei bekommt expired, Download 404; Wiederherstellen entfernt das Kennzeichen", async () => {
  const dir = root.next();
  const store = new ConversationStore({ dir: join(dir, "web") });
  const conversation = await store.createConversation("general");
  const file = { id: crypto.randomUUID(), name: "bericht.txt", size: 7, mime: "text/plain" };
  const outbox = join(dir, "outbox");
  const folder = join(outbox, file.id);
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, file.name), "Bericht");
  await store.appendMessage(conversation.id, { role: "assistant", kind: "notice", text: "Der Bericht ist fertig.", file });
  const before = await readFile(join(dir, "web", `${conversation.id}.jsonl`), "utf8");
  const server = await createWebServer({ host: "127.0.0.1", port: 0, password: "retention-test-passwort", allowedHosts: [] }, {
    sessionFile: join(dir, "sessions.json"), conversationStore: store,
    files: { dir: outbox, source: { find: async id => id === file.id ? file : null } }, log: () => {},
  });
  servers.push(server);
  const login = await fetch(`${server.url}/api/login`, { method: "POST", headers: { origin: server.url }, body: JSON.stringify({ password: "retention-test-passwort" }) });
  const cookie = login.headers.get("set-cookie")!.split(";")[0]!;
  const get = (path: string) => fetch(server.url + path, { headers: { cookie } });
  const history = async () => (await (await get(`/api/conversations/${conversation.id}/messages`)).json()).messages;
  expect((await history())[0].file.expired).toBeUndefined();
  await rm(folder, { recursive: true });
  expect(await history()).toMatchObject([{ text: "Der Bericht ist fertig.", file: { ...file, expired: true } }]);
  expect((await get(`/api/files/${file.id}`)).status).toBe(404);
  expect(await readFile(join(dir, "web", `${conversation.id}.jsonl`), "utf8")).toBe(before);
  // Auch eine Verknüpfung ergibt keinen scheinbar verfügbaren Download.
  const outside = join(dir, "outside");
  await mkdir(outside);
  await writeFile(join(outside, file.name), "Bericht");
  await symlink(outside, folder);
  expect((await history())[0].file.expired).toBe(true);
  await rm(folder);
  await mkdir(folder);
  await writeFile(join(folder, file.name), "Bericht");
  expect((await history())[0].file.expired).toBeUndefined();
});

for (const telegram of [false, true]) {
  test(`Upload im ${telegram ? "Telegram-Topic" : "Web-Gespräch"}: Datei, Metadaten und ganzer Ordner können ablaufen`, async () => {
    const ctx = await startAttachmentServer({ dir: root.next(), servers });
    const conversationId = telegram ? TOPIC : ctx.webConversationId;
    const saved = await ctx.uploads.save(conversationId, PNG, "Bild.png");
    if (!saved.ok) throw new Error(saved.error);
    const a = saved.attachment;
    expect((await ctx.uploads.claim(conversationId, [a.id])).ok).toBe(true);
    if (telegram) {
      ctx.rows.push({ id: crypto.randomUUID(), role: "user", content: "Bild zur Nachricht", created_at: new Date().toISOString(),
        chat_id: GROUP, metadata: { topicId: 443, attachments: [a] } } as any);
    } else {
      await ctx.store.appendMessage(conversationId, { role: "user", text: "Bild zur Nachricht", attachments: [toApiAttachment(conversationId, a)] });
    }
    const history = async () => (await (await ctx.api(`/api/conversations/${conversationId}/messages`)).json()).messages;
    expect((await history())[0].attachments[0].expired).toBeUndefined();
    const folder = join(ctx.uploadsDir, conversationId, a.id);
    const meta = (await ctx.uploads.find(conversationId, a.id))!;
    await rm(join(folder, UploadStore.storedName(meta)));
    expect((await history())[0].attachments[0]).toMatchObject({ id: a.id, expired: true });
    await writeFile(join(folder, UploadStore.storedName(meta)), PNG);
    await rm(join(folder, "meta.json"));
    expect((await history())[0].attachments[0].expired).toBe(true);
    await rm(folder, { recursive: true });
    expect((await history())[0]).toMatchObject({ text: "Bild zur Nachricht", attachments: [{ id: a.id, expired: true }] });
    expect((await ctx.api(`/api/conversations/${conversationId}/attachments/${a.id}`)).status).toBe(404);
    expect(JSON.stringify(await history())).not.toContain(ctx.uploadsDir);
  });
}
