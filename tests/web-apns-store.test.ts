import { afterAll, expect, test } from "bun:test";
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ApnsStore, type ApnsDevice } from "../src/web/apns-store";

const root = await mkdtemp(join(tmpdir(), "tybo-apns-store-"));
afterAll(() => rm(root, { recursive: true, force: true }));
const id = crypto.randomUUID();
const token = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex");
const input = { id, token, environment: "sandbox" as const, name: "Test-App", appVersion: "1.0" };
let count = 0;
function setup() {
  const file = join(root, String(++count), "apns.json");
  const authorized = new Set<string>([id]);
  const options = { file, hasDevice: (deviceId: string) => authorized.has(deviceId), telegram: false };
  return { file, authorized, options, store: new ApnsStore(options) };
}

test("0600 im Ordner 0700, Einstellungen und Anmeldung überstehen Neustart und Adresswechsel", async () => {
  const { store, file, options } = setup();
  await store.upsert(input);
  await store.update(id, { settings: { preview: true, notices: false } });
  await store.upsert({ ...input, token: "ab".repeat(40), appVersion: "2.0" });
  const loaded = new ApnsStore(options);
  await loaded.load();
  expect(loaded.list()).toHaveLength(1);
  expect(loaded.get(id)).toMatchObject({ token: "ab".repeat(40), appVersion: "2.0", settings: { preview: true, notices: false } });
  expect((await stat(file)).mode & 0o777).toBe(0o600);
  expect((await stat(join(file, ".."))).mode & 0o777).toBe(0o700);
  expect(await readdir(join(file, ".."))).toEqual(["apns.json"]);
});

test("gleiche Zustelladresse unter neuer Gerätekennung ersetzt den alten Eintrag", async () => {
  const { store, authorized } = setup();
  await store.upsert(input);
  const second = crypto.randomUUID(); authorized.add(second);
  await store.upsert({ ...input, id: second, token: token.toUpperCase() });
  expect(store.list().map(d => d.id)).toEqual([second]);
});

test("verspätete Fehler und Erfolge betreffen nur dieselbe Adresse und Umgebung", async () => {
  const { store } = setup();
  const old = (await store.upsert(input))!;
  await store.upsert({ ...input, token: "cd".repeat(32) });
  expect(await store.remove(id, old)).toBe(false);
  await store.markOk(id, old);
  expect(store.get(id)!.lastOkAt).toBeUndefined();
  const before = store.get(id)!;
  await store.upsert({ ...before, environment: "production" });
  expect(await store.remove(id, before)).toBe(false);
  expect(store.get(id)!.environment).toBe("production");
  expect(await store.remove(id, store.get(id)!)).toBe(true);
});

test("unbekannte, widerrufene und beschädigte Einträge werden beim Laden entfernt", async () => {
  const { store, file, authorized, options } = setup();
  const first = (await store.upsert(input))!;
  authorized.clear();
  expect(store.list()).toEqual([]);
  expect(store.isCurrent(first)).toBe(false);
  expect(await store.upsert(input)).toBeNull();
  await new ApnsStore(options).load();
  expect(JSON.parse(await readFile(file, "utf8"))).toEqual([]);
  authorized.add(id);
  for (const patch of [{ token: "keine-adresse" }, { environment: "other" }, { id: "../anderes" }, { appVersion: "a\nb" }]) {
    await writeFile(file, JSON.stringify([{ ...first, ...patch }]));
    const loaded = new ApnsStore(options); await loaded.load(); expect(loaded.list()).toEqual([]);
  }
});

test("fehlgeschlagenes atomisches Schreiben lässt den bisherigen Stand erhalten", async () => {
  const { file, options } = setup();
  let fail = false;
  const store = new ApnsStore({ ...options, writeFile: ((...args: Parameters<typeof writeFile>) => {
    if (fail) return Promise.reject(new Error("Schreibfehler"));
    return writeFile(...args);
  }) as typeof writeFile });
  await store.upsert(input);
  fail = true;
  await expect(store.remove(id)).rejects.toThrow();
  expect(store.get(id)?.token).toBe(token);
  expect((JSON.parse(await readFile(file, "utf8")) as ApnsDevice[])[0].id).toBe(id);
  expect(await readdir(join(file, ".."))).toEqual(["apns.json"]);
});
