import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ReviewUploadStore, REVIEW_UPLOAD_LIMIT_TEXT } from "../src/web/review-uploads";

const dirs: string[] = [];
afterEach(async () => { for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true }); });
async function fixture(limits: { bytes: number; count: number }) {
  const dir = await mkdtemp(join(tmpdir(), "tybo-review-uploads-"));
  dirs.push(dir);
  return { dir, store: new ReviewUploadStore({ dir, log: () => {} }, limits) };
}
const text = new TextEncoder().encode("Demo-Datei");

test("gemeinsames Bytebudget hält bei parallelen Uploads in verschiedene Gespräche, auch nach Senden und Löschen", async () => {
  const { store, dir } = await fixture({ bytes: text.length * 2, count: 10 });
  const conversations = ["dm", "topic-1", "topic-2"];
  const results = await Promise.all(conversations.map(id => store.save(id, text, "probe.txt")));
  expect(results.filter(r => r.ok)).toHaveLength(2);
  expect(results[2]).toEqual({ ok: false, status: 413, error: REVIEW_UPLOAD_LIMIT_TEXT });
  for (let n = 0; n < 2; n++) {
    const r = results[n];
    if (!r.ok) throw new Error("Upload fehlt");
    expect((await store.claim(conversations[n], [r.attachment.id])).ok).toBe(true);
    await store.removeIds(conversations[n], [r.attachment.id]);
  }
  expect((await store.save("topic-3", text, "probe.txt")).ok).toBe(false);
  expect(await readdir(dir)).not.toContain("topic-3");
});

test("Dateizahl begrenzt auch kleine Dateien; abgelehnte Formate verbrauchen kein Budget", async () => {
  const { store } = await fixture({ bytes: 100, count: 2 });
  expect((await store.save("dm", new Uint8Array([0, 0, 0]), "kein-text.txt")).ok).toBe(false);
  expect((await store.save("dm", text, "probe.txt")).ok).toBe(true);
  expect((await store.save("topic-1", text, "probe.txt")).ok).toBe(true);
  expect((await store.save("dm", new TextEncoder().encode("x"), "probe.txt")).ok).toBe(false);
});

test("unklare Schreibfehler geben kein Budget frei; nur die neue Temp-Ablage startet leer", async () => {
  const { store, dir } = await fixture({ bytes: text.length, count: 1 });
  const id = crypto.randomUUID();
  await mkdir(join(dir, "dm", id), { recursive: true });
  await expect(store.save("dm", text, "probe.txt", id)).rejects.toThrow();
  expect((await store.save("dm", text, "probe.txt")).ok).toBe(false);
  const fresh = await fixture({ bytes: text.length, count: 1 });
  expect((await fresh.store.save("dm", text, "probe.txt")).ok).toBe(true);
});
