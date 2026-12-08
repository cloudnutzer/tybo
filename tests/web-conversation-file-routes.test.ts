import { afterEach, expect, spyOn, test } from "bun:test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTelegramSource, toTelegramApiMessage } from "../src/web/bot-telegram";
import { createWebServer, type WebServer } from "../src/web/server";
import { ConversationStore } from "../src/web/store";
import type { FileRow } from "../src/lib/store/types";
import type { ConversationFile } from "../src/web/conversation-files";
import { UploadStore } from "../src/web/uploads";
import { toApiAttachment } from "../src/web/attachments";

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });
const file = (name = "Bericht.pdf") => ({ id: crypto.randomUUID(), name, size: 12, mime: "application/pdf" });
type Listing = { total: number; files: ConversationFile[]; nextCursor: string | null };

async function start() {
  const dir = await mkdtemp(join(tmpdir(), "tybo-file-list-"));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  const store = new ConversationStore({ dir: join(dir, "web") });
  const first = await store.createConversation("general");
  const other = await store.createConversation("general");
  const rows: FileRow[] = [];
  const state = { deleted: false, failed: false };
  const calls: { chat: string; topic: number | null }[] = [];
  const telegram = createTelegramSource({ userId: "42", groupId: () => "-100123", topicNames: async () => ({ "7": "Planung" }),
    topicMapping: () => ({}), activity: async () => [], history: async () => [],
    topicState: async () => { if (state.failed) throw new Error("privat"); return new Map([[7, state.deleted ? { deleted: true as const } : {}]]); },
    filePage: async (chat, topic, options) => { calls.push({ chat, topic }); return rows.filter(row => !options.before || row.created_at < options.before.createdAt).slice(0, options.limit); },
    log() {},
  });
  const uploads = new UploadStore({ dir: join(dir, "uploads") });
  const server: WebServer = await createWebServer({ host: "127.0.0.1", port: 0, password: "test-passwort-lang", allowedHosts: [] }, {
    conversationStore: store, sessionFile: join(dir, "sessions.json"), deviceFile: join(dir, "devices.json"), telegram, uploads,
    files: { dir: join(dir, "outbox"), source: { find: async () => null } }, uiVersion: "test", log() {},
  });
  cleanups.push(() => server.stop());
  const login = await fetch(`${server.url}/api/login`, { method: "POST", headers: { origin: server.url }, body: JSON.stringify({ password: "test-passwort-lang" }) });
  const cookie = login.headers.get("set-cookie")!.split(";")[0]!;
  const get = (id: string, query = "") => fetch(`${server.url}/api/conversations/${id}/files${query}`, { headers: { cookie } });
  const list = async (id: string, query = ""): Promise<Listing> => { const response = await get(id, query); expect(response.status).toBe(200); return response.json(); };
  return { dir, store, first, other, rows, calls, state, telegram, server, get, list, uploads, cookie };
}

test("Anmeldung, Geräte-Bearer, unbekannte/gelöschte IDs und Trennung der Web-Gespräche", async () => {
  const ctx = await start();
  const shared = file();
  await ctx.store.appendMessage(ctx.first.id, { role: "assistant", kind: "notice", text: "Datei", file: shared });
  expect((await fetch(`${ctx.server.url}/api/conversations/${ctx.first.id}/files`)).status).toBe(401);
  expect((await ctx.get("unbekannt")).status).toBe(404);
  expect((await ctx.get("topic-999")).status).toBe(404);
  expect((await ctx.list(ctx.other.id)).files).toEqual([]);
  expect((await ctx.list(ctx.first.id)).files[0]?.file.id).toBe(shared.id);
  const paired = await fetch(`${ctx.server.url}/api/devices`, { method: "POST", headers: { cookie: ctx.cookie, origin: ctx.server.url }, body: JSON.stringify({ name: "Beispielgerät" }) });
  expect(paired.status).toBe(201);
  const device = await paired.json();
  expect((await fetch(`${ctx.server.url}/api/conversations/${ctx.first.id}/files`, { headers: { authorization: `Bearer ${device.token}` } })).status).toBe(200);
  ctx.state.deleted = true;
  expect((await ctx.get("topic-7")).status).toBe(404);
  await ctx.store.deleteConversation(ctx.first.id);
  expect((await ctx.get(ctx.first.id)).status).toBe(404);
});

test("Lesefehler ergeben 503, auch bei Metadaten, JSONL und Topic-Zustand", async () => {
  const ctx = await start();
  const read = spyOn(ctx.telegram, "filePage").mockRejectedValue(new Error("privat"));
  const response = await ctx.get("dm");
  expect(response.status).toBe(503);
  expect(await response.text()).not.toContain("privat");
  read.mockRestore();
  ctx.state.failed = true;
  expect((await ctx.get("topic-7")).status).toBe(503);
  await writeFile(join(ctx.store.dir, `${ctx.first.id}.jsonl`), "kaputt\n");
  expect((await ctx.get(ctx.first.id)).status).toBe(503);
});

test("Dateiseiten zählen Nachrichten, entdoppeln über Seiten und übernehmen die sichtbare Verlaufs-ID", async () => {
  const ctx = await start();
  for (let i = 0; i < 205; i++) ctx.rows.push({ id: String(i + 1), created_at: new Date(Date.UTC(2026, 10, 30, 0, i)).toISOString(), role: "assistant", metadata: { display_only: true, file: file(), msgId: i + 100 } });
  const upload = { ...file("eigene.pdf"), kind: "document" as const };
  ctx.rows.push({ id: "206", created_at: "2026-12-01T10:00:00Z", role: "user", metadata: { attachments: [upload, { ...upload, id: crypto.randomUUID() }] } });
  ctx.rows.push({ ...ctx.rows[0]!, id: "207", created_at: "2026-12-01T11:00:00Z", metadata: { ...ctx.rows[0]!.metadata, msgId: 999 } });
  ctx.rows.sort((a, b) => b.created_at.localeCompare(a.created_at));
  const entries: ConversationFile[] = [];
  let cursor: string | null = null;
  do {
    const page = await ctx.list("topic-7", cursor ? `?before=${encodeURIComponent(cursor)}` : "");
    expect(page.total).toBe(207);
    if (!cursor) expect(page.files).toHaveLength(51);
    entries.push(...page.files);
    cursor = page.nextCursor;
  } while (cursor);
  expect(entries).toHaveLength(207);
  expect(new Set(entries.map(entry => entry.key)).size).toBe(207);
  expect(ctx.calls).toEqual([{ chat: "-100123", topic: 7 }]);
  expect(entries[0]?.messageId).toBe(toTelegramApiMessage({ ...ctx.rows[0]!, content: "Datei" })!.id);
  expect(entries.find(entry => entry.uploaded)?.messageId).toBe("db-206");
  await ctx.list("topic-1");
  expect(ctx.calls.at(-1)).toEqual({ chat: "-100123", topic: null });
  expect((await ctx.get("dm", "?before=kaputt")).status).toBe(400);
});

test("gelöschte Dateien bleiben expired, echte Web-Uploads haben ihren eigenen Downloadweg", async () => {
  const ctx = await start();
  const shared = { ...file("bericht.txt"), size: 7, mime: "text/plain" };
  const folder = join(ctx.dir, "outbox", shared.id);
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, shared.name), "Bericht");
  await ctx.store.appendMessage(ctx.first.id, { role: "assistant", kind: "notice", text: "Datei", file: shared });
  const saved = await ctx.uploads.save(ctx.first.id, new TextEncoder().encode("Test"), "notiz.txt");
  if (!saved.ok) throw new Error(saved.error);
  await ctx.uploads.claim(ctx.first.id, [saved.attachment.id]);
  await ctx.store.appendMessage(ctx.first.id, { role: "user", text: "Anhang", attachments: [toApiAttachment(ctx.first.id, saved.attachment)] });
  let entries = (await ctx.list(ctx.first.id)).files;
  expect(entries.every(entry => !entry.file.expired)).toBe(true);
  expect(entries.find(entry => entry.uploaded)?.file.url).toContain(`/api/conversations/${ctx.first.id}/attachments/`);
  await rm(folder, { recursive: true });
  await ctx.uploads.removeConversation(ctx.first.id);
  entries = (await ctx.list(ctx.first.id)).files;
  expect(entries).toHaveLength(2);
  expect(entries.every(entry => entry.file.expired)).toBe(true);
});

test("Filter und Namenssuche finden Dateien jenseits der ersten Seite, bevor paginiert wird", async () => {
  const ctx = await start();
  for (let i = 1; i <= 70; i++) ctx.rows.push({ id: String(i), created_at: "2026-12-01T10:00:00Z", role: "assistant",
    metadata: { display_only: true, file: file(`Bericht ${i}.pdf`) } });
  const image = { ...file("Ältestes Bild.png"), kind: "image" as const, mime: "image/png" };
  ctx.rows.unshift({ id: "0", created_at: "2026-11-01T10:00:00Z", role: "user", metadata: { attachments: [image] } });
  const first = await ctx.list("topic-7");
  expect(first.files.some(entry => entry.uploaded)).toBe(false);
  for (const query of ["?filter=image", "?filter=uploaded", "?q=%C3%A4LTESTES", "?filter=image&q=Bild"]) {
    const page = await ctx.list("topic-7", query);
    expect(page.total).toBe(71);
    expect(page.files).toHaveLength(1);
    expect(page.files[0]?.file.id).toBe(image.id);
    expect(page.nextCursor).toBeNull();
  }
  expect((await ctx.list("topic-7", "?filter=media")).files).toEqual([]);
  const second = await ctx.list("topic-7", `?before=${encodeURIComponent(first.nextCursor!)}`);
  expect(new Set([...first.files, ...second.files].map(entry => entry.key)).size).toBe(71);
  expect((await ctx.get("topic-7", "?filter=unbekannt")).status).toBe(400);
  expect((await ctx.get("topic-7", `?q=${"a".repeat(121)}`)).status).toBe(400);
});
