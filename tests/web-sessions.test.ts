import { afterAll, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hashToken, SessionStore } from "../src/web/auth";
import { MAX_SESSIONS, MAX_TOOL_SESSIONS, SESSION_IDLE_MS, SESSION_TTL_MS, SESSION_USE_WRITE_MS, TOOL_SESSION_TTL_MS } from "../src/web/session-data";

const dir = await mkdtemp(join(tmpdir(), "tybo-sessions-"));
afterAll(() => rm(dir, { recursive: true, force: true }));
const saved = async (file: string) => JSON.parse(await readFile(file, "utf8"));

test("21. Sitzung verdrängt die am längsten unbenutzte, parallel bleibt die Grenze 20", async () => {
  let now = 1_000_000;
  const file = join(dir, "limit.json");
  const store = new SessionStore({ file, now: () => now });
  const first = await store.create("heimnetz");
  now++;
  const second = await store.create("tunnel");
  await Promise.all(Array.from({ length: 18 }, () => store.create("loopback")));
  now++;
  expect(store.isValid(first)).toBe(true);
  await store.create();
  expect(store.size).toBe(MAX_SESSIONS);
  expect(store.isValid(first)).toBe(true);
  expect(store.isValid(second)).toBe(false);
  await Promise.all(Array.from({ length: 40 }, () => store.create()));
  expect(store.size).toBe(MAX_SESSIONS);
  expect((await saved(file)).sessions).toHaveLength(MAX_SESSIONS);
});

test("genau sieben Tage ohne Nutzung laufen ab, Aktivität erneuert nur die Leerlauffrist", async () => {
  let now = SESSION_TTL_MS;
  const store = new SessionStore({ file: join(dir, "idle.json"), now: () => now });
  const idle = await store.create();
  const active = await store.create();
  now += SESSION_IDLE_MS - 1;
  expect(store.isValid(active)).toBe(true);
  await store.flush();
  now++;
  expect(store.isValid(idle)).toBe(false);
  expect(store.isValid(active)).toBe(true);
  now += SESSION_IDLE_MS;
  expect(store.isValid(active)).toBe(false);
});

test("Nutzung ist sofort genau, Platte höchstens stündlich, neue Felder bleiben offline erhalten", async () => {
  let now = SESSION_TTL_MS;
  const file = join(dir, "usage.json");
  const store = new SessionStore({ file, now: () => now, password: "nur-fuer-diesen-test" });
  const token = await store.create("tunnel");
  const initial = await readFile(file, "utf8");
  now += SESSION_USE_WRITE_MS - 1;
  for (let i = 0; i < 100; i++) expect(store.isValid(token)).toBe(true);
  await store.flush();
  expect(await readFile(file, "utf8")).toBe(initial);
  expect(store.list()[0]?.lastUsedAt).toBe(now);
  now++;
  for (let i = 0; i < 100; i++) expect(store.isValid(token)).toBe(true);
  await store.flush();
  const updated = await saved(file);
  expect(updated.sessions[0].lastUsedAt).toBe(now);
  now++;
  expect(store.isValid(token)).toBe(true);
  await store.flush();
  expect(await saved(file)).toEqual(updated);
  const offline = new SessionStore({ file, now: () => now });
  await offline.load();
  await offline.revokeAll([token]);
  expect(await saved(file)).toEqual(updated);
  const entry = offline.list(hashToken(token))[0]!;
  expect(entry.current).toBe(true);
  expect(entry.id).not.toBe(hashToken(token));
  expect(entry).not.toHaveProperty("hash");
});

test("Altbestand übernimmt Zeit aus expires, entfernt unbenutzte und behält die 20 jüngsten", async () => {
  const now = 2 * SESSION_TTL_MS;
  const file = join(dir, "legacy.json");
  const sessions = Array.from({ length: 25 }, (_, i) => ({ hash: hashToken(`alt-${i}`), expires: now + SESSION_TTL_MS - 1000 + i }));
  sessions.push({ hash: hashToken("zu-alt"), expires: now + SESSION_TTL_MS - SESSION_IDLE_MS });
  await writeFile(file, JSON.stringify({ version: 1, sessions }));
  const store = new SessionStore({ file, now: () => now });
  await store.load();
  expect(store.size).toBe(MAX_SESSIONS);
  const data = await saved(file);
  expect(data.sessions.map((s: { hash: string }) => s.hash)).toEqual(sessions.slice(5, 25).map(s => s.hash));
  for (const entry of data.sessions) {
    expect(entry.origin).toBe("unbekannt");
    expect(entry.createdAt).toBe(entry.expires - SESSION_TTL_MS);
    expect(entry.lastUsedAt).toBe(entry.createdAt);
  }
  const reloaded = new SessionStore({ file, now: () => now });
  await reloaded.load();
  expect(await saved(file)).toEqual(data);
});

test("Werkzeuge belegen höchstens fünf freie Plätze, verdrängen keine Browser oder Demo", async () => {
  let now = SESSION_TTL_MS;
  const store = new SessionStore({ file: join(dir, "tools.json"), now: () => now });
  const demo = await store.create("loopback", true);
  const browser = await store.create("heimnetz");
  now++;
  const tools = [];
  for (let i = 0; i < 30; i++) tools.push(await store.create("werkzeug"));
  expect(store.size).toBe(MAX_TOOL_SESSIONS + 2);
  expect(store.isValid(browser)).toBe(true);
  expect(store.isValid(demo)).toBe(true);
  expect(store.isValid(tools[0])).toBe(false);
  for (let i = 0; i < 18; i++) await store.create("heimnetz");
  expect(store.size).toBe(MAX_SESSIONS);
  expect(store.list().some(s => s.origin === "werkzeug")).toBe(false);
  await expect(store.create("werkzeug")).rejects.toThrow("Alle Sitzungsplätze");
  expect(store.isValid(browser)).toBe(true);
  for (let i = 0; i < 30; i++) await store.create("heimnetz");
  expect(store.isValid(demo)).toBe(true);
  expect(store.size).toBe(MAX_SESSIONS);
});

test("Werkzeug-Sitzung endet nach 24 Stunden auch bei Nutzung", async () => {
  let now = SESSION_TTL_MS;
  const store = new SessionStore({ file: join(dir, "tool-expiry.json"), now: () => now });
  const token = await store.create("werkzeug");
  now += TOOL_SESSION_TTL_MS - 1;
  expect(store.isValid(token)).toBe(true);
  await store.flush();
  now++;
  expect(store.isValid(token)).toBe(false);
});

test("unvollständige neue Metadaten werden nicht als alte Sitzung aufgewertet", async () => {
  const file = join(dir, "broken.json");
  const now = SESSION_TTL_MS;
  for (const fields of [{ id: "falsch" }, { origin: "werkzeug" }, { createdAt: "morgen" }]) {
    await writeFile(file, JSON.stringify({ sessions: [{ hash: hashToken("alt"), expires: now + 1000, ...fields }] }));
    const store = new SessionStore({ file, now: () => now });
    await store.load();
    expect(store.size).toBe(0);
  }
});
