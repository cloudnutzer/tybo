import { afterAll, expect, test } from "bun:test";
import { mkdir, readdir, readFile, stat, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { BACKUP_META, markBackup, pruneBackups, readBackupConfig, type BackupConfig } from "../src/setup/backup/retention";
import { backupHarness } from "./database-backup-fixture";
import { cleanup } from "./setup-fixture";

afterAll(cleanup);
const NOW = new Date("2026-11-20T12:00:00Z");
const options = (h: Awaited<ReturnType<typeof backupHarness>>) => ({ ctx: h.ctx, env: h.env, out: (s: string) => h.out.push(s), err: (s: string) => h.err.push(s) });
async function fixtureDir(config: BackupConfig, name: string, ageDays: number, complete: boolean) {
  const dir = join(config.parent, name);
  await mkdir(dir, { recursive: true });
  await markBackup(dir, config, new Date(NOW.getTime() - ageDays * 86_400_000), "rest");
  if (complete) await writeFile(join(dir, "sicherung.txt"), "vollständig");
  return dir;
}

test("Defaults, relativer Konfigurationspfad ab Installation, --ziel ab cwd, ~ ab Home", async () => {
  const h = await backupHarness();
  const o = options(h);
  expect(await readBackupConfig(o)).toMatchObject({ parent: join(h.ctx.root, "data/backups"), keepDays: 14, incompleteDays: 7 });
  await writeFile(join(h.ctx.root, "config/sicherung.json"), JSON.stringify({ ziel: "sicherungen", behaltenTage: 21, unvollstaendigTage: 3 }));
  expect(await readBackupConfig(o)).toMatchObject({ parent: join(h.ctx.root, "sicherungen"), keepDays: 21, incompleteDays: 3 });
  expect((await readBackupConfig({ ...o, cwd: join(h.ctx.root, "unterordner") }, "ziel")).parent).toBe(join(h.ctx.root, "unterordner/ziel"));
  expect((await readBackupConfig(o, "~/Sicherungen")).parent).toBe(join(h.ctx.home, "Sicherungen"));
  expect(await h.run()).toBe(0);
  expect(await stat(join(h.ctx.root, "sicherungen/supabase-20261120-0800/sicherung.txt"))).toBeDefined();
});

test("ungültige Einstellungen brechen vor Netz und Löschen ab", async () => {
  for (const value of ["{kaputt", "null", '{"behaltenTage":0}', '{"unvollstaendigTage":-1}', '{"behaltenTage":1.5}', '{"frist":7}', '{"ziel":""}']) {
    const h = await backupHarness();
    await writeFile(join(h.ctx.root, "config/sicherung.json"), value);
    expect(await h.run()).toBe(1);
    expect(h.calls).toEqual([]);
    expect(h.err).toHaveLength(1);
  }
});

test("ein Ziel innerhalb von config wird auch über einen Link vor jeder Kopie abgelehnt", async () => {
  const h = await backupHarness();
  await symlink(join(h.ctx.root, "config"), join(h.ctx.root, "config-link"));
  expect(await h.run(["sichern", "--ziel", "config/backups"])).toBe(1);
  expect(await h.run(["sichern", "--ziel", "config-link/backups"])).toBe(1);
  expect(h.calls).toEqual([]);
  expect(await readdir(join(h.ctx.root, "config"))).toEqual([]);
});

test("nur eigene alte Ordner: fremde Dateien, env-/agents-Kopien, alte Dumps ohne Herkunft und Verknüpfungen bleiben", async () => {
  const h = await backupHarness();
  const config = await readBackupConfig(options(h));
  const old = await fixtureDir(config, "supabase-20261001-0800", 50, true);
  const latest = await fixtureDir(config, "supabase-20261101-0800", 19, true);
  await fixtureDir(config, "supabase-20261119-0800", 1, false);
  await fixtureDir(config, "supabase-20261101-0900", 19, false);
  await fixtureDir({ ...config, owner: "a".repeat(64) }, "supabase-20261002-0800", 49, true);
  for (const name of ["env-alt", "agents-alt", "notiz.txt"]) await writeFile(join(config.parent, name), "fremd");
  const legacy = join(config.parent, "supabase-20260901-0800");
  await mkdir(legacy); await writeFile(join(legacy, "sicherung.txt"), "alte Sicherung ohne Herkunft");
  const outside = join(h.ctx.root, "fremd"); await mkdir(outside); await writeFile(join(outside, "behalten"), "x");
  await symlink(outside, join(config.parent, "supabase-20260801-0800"));
  const withLink = await fixtureDir(config, "supabase-20260802-0800", 100, true);
  await symlink(outside, join(withLink, "link"));
  expect(await pruneBackups(config, NOW, "")).toBe(2);
  expect(await stat(old).then(() => true, () => false)).toBe(false);
  expect(await stat(latest)).toBeDefined(); // älter als Frist, trotzdem der letzte vollständige Stand
  const remaining = await readdir(config.parent);
  for (const name of ["env-alt", "agents-alt", "notiz.txt", "supabase-20260901-0800", "supabase-20261002-0800", "supabase-20260801-0800", "supabase-20260802-0800", "supabase-20261119-0800"]) expect(remaining).toContain(name);
  expect(await readFile(join(outside, "behalten"), "utf8")).toBe("x");
});

test("kein vollständiger Stand: unvollständige bleiben; exakt an der Frist noch nicht löschen", async () => {
  const h = await backupHarness();
  const config = await readBackupConfig(options(h));
  await fixtureDir(config, "supabase-20261001-0800", 50, false);
  expect(await pruneBackups(config, NOW, "")).toBe(0);
  const current = await fixtureDir(config, "supabase-20261120-0800", 0, true);
  await fixtureDir(config, "supabase-20261106-0800", 14, true);
  await fixtureDir(config, "supabase-20261113-0800", 7, false);
  expect(await pruneBackups(config, NOW, current)).toBe(1);
  expect(await readdir(config.parent)).toHaveLength(3);
});

test("nach erfolgreichem Lauf aufräumen, bei Netzfehler bleibt der alte Bestand", async () => {
  const h = await backupHarness();
  const config = await readBackupConfig(options(h));
  const old = await fixtureDir(config, "supabase-20261001-0800", 50, true);
  const fetch = h.ctx.fetch;
  h.ctx.fetch = async () => { throw new Error("offline"); };
  expect(await h.run()).toBe(1);
  expect(await stat(old)).toBeDefined();
  h.ctx.fetch = fetch;
  expect(await h.run()).toBe(0);
  expect(await stat(old).then(() => true, () => false)).toBe(false);
  expect(await stat(join(h.dir, BACKUP_META))).toBeDefined();
});

test("gleichzeitiger manueller Lauf wird von der Sicherungssperre abgewehrt", async () => {
  const h = await backupHarness();
  let enter!: () => void, release!: () => void;
  const entered = new Promise<void>(r => { enter = r; });
  const released = new Promise<void>(r => { release = r; });
  h.before(async () => { enter(); await released; });
  const first = h.run();
  await entered;
  try { expect(await h.run()).toBe(1); expect(h.err.at(-1)).toContain("läuft bereits"); }
  finally { release(); }
  expect(await first).toBe(0);
  expect(await stat(join(h.ctx.root, "data/datenbank-sicherung.lock")).then(() => true, () => false)).toBe(false);
});
