/** Issue #579: ausschließlich temporäre Projektordner, keine Dienste oder Datenbank. */
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tryAcquireFileLock, releaseFileLock } from "../src/lib/file-lock";
import { defaultMaintenanceConfig } from "../src/lib/maintenance/config";
import { MAINTENANCE_ITEMS, safeDir } from "../src/lib/maintenance/items";
import { runMaintenance, runMaintenanceCommand } from "../src/lib/maintenance/run";
import { readRetentionPolicy, RETENTION_DAY_MS as DAY } from "../src/lib/retention";
import { settingsSchema } from "../src/lib/settings";
import { makeFixture, NOW, udid, type Fixture } from "./maintenance-fixture";

const fixtures: Fixture[] = [];
afterEach(() => { for (const f of fixtures.splice(0)) f.cleanup(); });
const config = { ...defaultMaintenanceConfig(), caches: [] };
const items = MAINTENANCE_ITEMS.filter(i => ["outbox", "jobs", "uploads", "web-uploads"].includes(i.id));
function fixture(history?: string) {
  const f = makeFixture("linux"); fixtures.push(f);
  writeFileSync(join(f.root, "config/wartung.json"), JSON.stringify({ caches: [] }));
  if (history) settings(f, { retention: { history } });
  return f;
}
function settings(f: Fixture, raw: unknown) { writeFileSync(join(f.root, "config/settings.json"), JSON.stringify(raw)); }
function file(f: Fixture, rel: string, content = "bleibt", days = 100) {
  const path = join(f.root, rel);
  mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, content);
  const at = new Date(NOW - days * DAY); utimesSync(path, at, at);
  return path;
}
function outbox(f: Fixture, n: number, days = 100) {
  const dir = dirname(file(f, `data/outbox/${udid(n)}/bericht.txt`));
  const at = new Date(NOW - days * DAY); utimesSync(dir, at, at); return dir;
}
function job(f: Fixture, n: number, extra: Record<string, unknown> = {}) {
  const id = `20260101-120000-${n.toString(16).padStart(6, "0")}`;
  const s = { version: 1, id, title: "Testauftrag", phase: "ended", endedAt: new Date(NOW - 100 * DAY).toISOString(), notice: { state: "sent" }, ...extra };
  const path = file(f, `data/jobs/${id}/status.json`, JSON.stringify(s));
  file(f, `data/jobs/${id}/bericht.md`);
  return { dir: dirname(path), path, s };
}
function attachment(f: Fixture, n: number, state = "sent", days = 100) {
  const rel = `data/uploads/dm/${udid(n)}`;
  file(f, `${rel}/file.png`);
  file(f, `${rel}/meta.json`, JSON.stringify({ id: udid(n), conversationId: "dm", state, createdAt: new Date(NOW - days * DAY).toISOString() }));
  return join(f.root, rel);
}

describe("Aufbewahrung lesen", () => {
  test("Schema akzeptiert nur die drei Fristen", () => {
    for (const history of ["unlimited", "365d", "90d"]) expect(settingsSchema.safeParse({ retention: { history } }).success).toBe(true);
    for (const history of ["", "30d", 90, null]) expect(settingsSchema.safeParse({ retention: { history } }).success).toBe(false);
    expect(settingsSchema.safeParse({ retention: { days: 1 } }).success).toBe(false);
  });
  test("fehlend oder ungültig: keine Löschfreigabe; expliziter Projektordner, kein cwd und kein Cache", async () => {
    const f = fixture();
    expect(await readRetentionPolicy(f.root, NOW)).toEqual({ history: "unlimited", cutoff: null, valid: true });
    settings(f, { retention: { history: "90d" } });
    expect((await readRetentionPolicy(f.root, NOW)).cutoff).toBe(NOW - 90 * DAY);
    settings(f, { retention: { history: "365d" } });
    expect((await readRetentionPolicy(f.root, NOW)).cutoff).toBe(NOW - 365 * DAY);
    for (const text of ['{"retention":{"history":"30d"}}', '{"retention":{"history":"90d"},"threads":false}', "{ kaputt"]) {
      writeFileSync(join(f.root, "config/settings.json"), text);
      expect(await readRetentionPolicy(f.root, NOW)).toEqual({ history: "unlimited", cutoff: null, valid: false });
    }
    chmodSync(join(f.root, "config/settings.json"), 0);
    try { expect((await readRetentionPolicy(f.root, NOW)).cutoff).toBeNull(); }
    finally { chmodSync(join(f.root, "config/settings.json"), 0o600); }
  });
});

test.each([undefined, "unlimited", "ungueltig"])("%s: Uploads und lokale Gesprächsdaten bleiben, feste Fristen gelten", async history => {
  const f = fixture(history);
  const work = file(f, "uploads/web/dm/alt.png", "Bild", 1000);
  const uploaded = attachment(f, 1, "sent", 1000);
  const conversation = file(f, "data/web/alt.jsonl", "Verlauf", 1000);
  const push = file(f, "data/web/push-subscriptions.json");
  const queue = file(f, "data/message-queue.sqlite");
  const oldOutbox = outbox(f, 2);
  const oldJob = job(f, 1);
  const r = await runMaintenance(f.deps, config, false, items);
  expect(r.status).toBe("ok");
  for (const p of [work, uploaded, conversation, push, queue]) expect(existsSync(p)).toBe(true);
  expect(existsSync(oldOutbox)).toBe(false);
  expect(existsSync(oldJob.dir)).toBe(false);
});

test.each(["90d", "365d"])("%s: nur ältere Arbeitskopien und sent-Anhänge, createdAt statt mtime", async history => {
  const f = fixture(history);
  const days = history === "90d" ? 90 : 365;
  const oldWork = file(f, "uploads/web/dm/alt.png", "alt", days + 1);
  const exact = file(f, "uploads/genau.pdf", "genau", days);
  const young = file(f, "uploads/jung.pdf", "jung", days - 1);
  const oldSent = attachment(f, 1, "sent", days + 1);
  const exactSent = attachment(f, 2, "sent", days);
  const youngSent = attachment(f, 3, "sent", days - 1);
  const pending = attachment(f, 4, "pending", days + 1);
  const invalid = attachment(f, 5, "sent", days + 1);
  writeFileSync(join(invalid, "meta.json"), "kaputt");
  const r = await runMaintenance(f.deps, config, false, items);
  expect(r.status).toBe("ok");
  for (const p of [oldWork, oldSent]) expect(existsSync(p)).toBe(false);
  for (const p of [exact, young, exactSent, youngSent, pending, invalid]) expect(existsSync(p)).toBe(true);
});

test("Feste 90 Tage: junge Outbox, laufende, wartende und nicht vollständig abgeschlossene Jobs bleiben", async () => {
  const f = fixture();
  const young = outbox(f, 1, 89); const exact = outbox(f, 2, 90); const old = outbox(f, 3, 91);
  const variants = [
    { phase: "running" }, { phase: "waiting" }, { phase: "starting" }, { notice: { state: "pending" } }, { notice: { state: "sending" } },
    { termination: { state: "pending" } }, { returnDelivery: { state: "pending" } }, { returnDelivery: { state: "claimed" } },
    { endedAt: "kaputt" }, { endedAt: new Date(NOW - 90 * DAY).toISOString() }, { workDir: f.home },
  ];
  const keep = variants.map((s, n) => job(f, n + 1, s));
  const bad = job(f, 20); writeFileSync(bad.path, "kaputt"); keep.push(bad);
  const good = job(f, 21, { notice: { state: "failed" }, termination: { state: "done" }, returnDelivery: { state: "discarded" } });
  const projectJob = job(f, 22, { workDir: f.root });
  const nestedJob = job(f, 23, { workDir: join(f.root, "config") });
  const startLock = file(f, "data/jobs/start.lock", "nicht anfassen");
  const r = await runMaintenance(f.deps, config, false, items);
  expect(r.status).toBe("ok");
  for (const p of [young, exact, startLock, ...keep.map(j => j.dir)]) expect(existsSync(p)).toBe(true);
  for (const p of [old, good.dir, projectJob.dir, nestedJob.dir]) expect(existsSync(p)).toBe(false);
});

test("Probelauf schreibt und sendet nichts; echter Lauf meldet genau einmal", async () => {
  const f = fixture("90d"); const old = outbox(f, 1); const j = job(f, 1); const a = attachment(f, 2);
  const work = file(f, "uploads/alt.pdf");
  const state = file(f, "data/wartung.json", "vorher");
  const out: string[] = [];
  const options = { deps: f.deps, out: (s: string) => out.push(s), err: (s: string) => out.push(s) };
  expect(await runMaintenanceCommand(["--dry-run"], options)).toBe(0);
  for (const p of [old, j.dir, a, work]) expect(existsSync(p)).toBe(true);
  expect(readFileSync(state, "utf8")).toBe("vorher");
  expect(existsSync(join(j.dir, "status.lock"))).toBe(false);
  expect(existsSync(join(f.root, "data/wartung.lock"))).toBe(false);
  expect(f.notified).toEqual([]);
  expect(await runMaintenanceCommand([], options)).toBe(0);
  expect(f.notified).toHaveLength(1);
  expect(f.notified[0]).toContain("auch beim ersten Lauf ohne Rückfrage");
  expect(f.notified[0]).toContain("tybo wartung --dry-run");
});

test("erneute Prüfung und status.lock verhindern Löschen beim Fortsetzen eines Jobs", async () => {
  const f = fixture("90d"); const j = job(f, 1);
  const item = items.find(i => i.id === "jobs")!;
  const plan = await item.plan({ deps: f.deps, config });
  const lock = await tryAcquireFileLock(join(j.dir, "status.lock"));
  expect(lock).not.toBeNull();
  try { expect(await plan.targets[0].remove()).toEqual({ skipped: "Job wird gerade bearbeitet (status.lock)" }); }
  finally { await releaseFileLock(join(j.dir, "status.lock"), lock!); }
  writeFileSync(j.path, JSON.stringify({ ...j.s, phase: "running" }));
  expect(await plan.targets[0].remove()).toHaveProperty("skipped");
  expect(existsSync(j.dir)).toBe(true);
});

test("erneute Prüfung schützt neue Outbox, geänderte Uploads und inzwischen pending-Anhänge", async () => {
  const f = fixture("90d"); const o = outbox(f, 1); const a = attachment(f, 2); const work = file(f, "uploads/alt.pdf");
  const plans = [];
  for (const item of items) plans.push(await item.plan({ deps: f.deps, config }));
  utimesSync(o, new Date(NOW), new Date(NOW)); utimesSync(work, new Date(NOW), new Date(NOW));
  const meta = JSON.parse(readFileSync(join(a, "meta.json"), "utf8"));
  writeFileSync(join(a, "meta.json"), JSON.stringify({ ...meta, state: "pending" }));
  for (const p of plans) for (const t of p.targets) expect(await t.remove()).toHaveProperty("skipped");
});

test("Symlinks an Wurzel, Eltern und Ziel bleiben unberührt, auch nach dem Planen", async () => {
  const f = fixture("90d"); const outside = fixture("90d");
  const external = outbox(outside, 1); const externalJob = job(outside, 1);
  const old = outbox(f, 1);
  const plan = await items[0].plan({ deps: f.deps, config });
  renameSync(old, `${old}-verschoben`); symlinkSync(external, old);
  expect(await plan.targets[0].remove()).toHaveProperty("skipped");
  symlinkSync(join(outside.root, "uploads"), join(f.root, "uploads"));
  file(outside, "uploads/extern.pdf");
  symlinkSync(join(outside.root, "data/jobs"), join(f.root, "data/jobs"));
  mkdirSync(join(f.root, "data/uploads"), { recursive: true });
  symlinkSync(outside.root, join(f.root, "data/uploads/dm"));
  const before = readdirSync(externalJob.dir);
  expect((await runMaintenance(f.deps, config, false, items)).status).toBe("ok");
  expect(lstatSync(old).isSymbolicLink()).toBe(true);
  expect(readdirSync(externalJob.dir)).toEqual(before);
  expect(readFileSync(join(external, "bericht.txt"), "utf8")).toBe("bleibt");
  expect(existsSync(join(outside.root, "uploads/extern.pdf"))).toBe(true);
  expect(await safeDir(f.root, "../außerhalb")).toHaveProperty("refused");
});

test("Metadaten und Job-Sperren als Verknüpfung geben keine Löschung frei", async () => {
  const f = fixture("90d"); const outside = fixture();
  const linkedJob = job(f, 1);
  renameSync(linkedJob.path, `${linkedJob.path}.alt`);
  const externalStatus = file(outside, "status.json", JSON.stringify(linkedJob.s));
  symlinkSync(externalStatus, linkedJob.path);
  const upload = attachment(f, 1);
  const meta = join(upload, "meta.json");
  const externalMeta = file(outside, "meta.json", readFileSync(meta, "utf8"));
  renameSync(meta, `${meta}.alt`); symlinkSync(externalMeta, meta);
  const lockedJob = job(f, 2);
  const externalLock = file(outside, "lock", "fremd");
  symlinkSync(externalLock, join(lockedJob.dir, "status.lock"));
  const result = await runMaintenance(f.deps, config, false, items);
  expect(result.items.reduce((n, item) => n + item.count, 0)).toBe(0);
  for (const path of [linkedJob.dir, upload, lockedJob.dir, externalMeta, externalStatus]) expect(existsSync(path)).toBe(true);
  expect(readFileSync(externalLock, "utf8")).toBe("fremd");
});

test("ein Stichtag für alle Posten eines Laufs", async () => {
  const f = fixture("90d"); let n = 0;
  f.deps.now = () => NOW + n++ * DAY;
  const seen: number[] = [];
  const check = { id: "stichtag", title: "Stichtag", macOnly: false, async plan(ctx: Parameters<typeof items[0]["plan"]>[0]) {
    seen.push(ctx.deps.now(), ctx.retention!.cutoff!); return { targets: [], notes: [] };
  } };
  await runMaintenance(f.deps, config, false, [check, check]);
  expect(seen).toEqual([NOW, NOW - 90 * DAY, NOW, NOW - 90 * DAY]);
});
