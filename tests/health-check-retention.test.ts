/** Nachtcheck nur mit temporären Ordnern und Dienst-Attrappe, kein Dienstbefehl. */
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checkMaintenance, checkStoredData, STORED_DATA_WARN_BYTES } from "../src/health-check";
import { diskUsage } from "../src/lib/maintenance/items";
import { makeFixture, NOW, type Fixture } from "./maintenance-fixture";
import type { ScheduledServiceState } from "../src/setup/services/detect";
const fixtures: Fixture[] = [];
afterEach(() => { for (const f of fixtures.splice(0)) f.cleanup(); });
function fixture() { const f = makeFixture("linux"); fixtures.push(f); return f; }

test.each(["fehlt", "aus", "unbekannt", "nicht-verfuegbar"] as ScheduledServiceState[])("Frist ohne aktive Wartung (%s) warnt, unbegrenzt behält den bisherigen Status", async schedule => {
  const f = fixture();
  const deps = { root: f.root, schedule: async () => schedule };
  const before = await checkMaintenance(NOW, deps);
  writeFileSync(join(f.root, "config/settings.json"), JSON.stringify({ retention: { history: "90d" } }));
  const finite = await checkMaintenance(NOW, deps);
  expect(finite.status).toBe("warn");
  expect(finite.detail).toContain("Frist wird nicht automatisch angewendet");
  expect(finite.hint).toContain("tybo dienste wartung");
  writeFileSync(join(f.root, "config/settings.json"), JSON.stringify({ retention: { history: "unlimited" } }));
  expect(await checkMaintenance(NOW, deps)).toEqual(before);
});

test("aktive Wartung mit Frist und aktuellem Lauf bleibt grün; ungültige Einstellung warnt", async () => {
  const f = fixture(); mkdirSync(join(f.root, "data"));
  writeFileSync(join(f.root, "config/settings.json"), JSON.stringify({ retention: { history: "90d" } }));
  writeFileSync(join(f.root, "data/wartung.json"), JSON.stringify({ version: 1, lastRun: { finishedAt: new Date(NOW).toISOString(), status: "ok", items: [{ title: "Nachrichten", count: 312, bytes: 0, errors: [] }] } }));
  const deps = { root: f.root, schedule: async () => "eingerichtet" as const };
  expect((await checkMaintenance(NOW, deps)).status).toBe("ok");
  expect((await checkMaintenance(NOW, deps)).detail).toContain("312 Einträge gelöscht");
  writeFileSync(join(f.root, "config/settings.json"), "kaputt");
  expect((await checkMaintenance(NOW, deps)).status).toBe("warn");
});

test.each([-1, 0, 1])("Speicherzeile: feste 2-GB-Grenze, Abweichung %s Byte", async delta => {
  const f = fixture();
  for (const dir of ["data", "logs", "uploads"]) mkdirSync(join(f.root, dir));
  const measured: string[] = [];
  const r = await checkStoredData(f.root, async path => {
    measured.push(path);
    return { bytes: path.endsWith("data") ? STORED_DATA_WARN_BYTES - 2048 + delta : 1024, newestMs: NOW };
  });
  expect(r.status).toBe(delta < 0 ? "ok" : "warn");
  expect(r.detail).toContain("Warnung ab 2 GB");
  expect(measured).toEqual(["data", "logs", "uploads"].map(p => join(f.root, p)));
});

test("Messung folgt weder ganzen Ablage-Verknüpfungen noch enthaltenen Links", async () => {
  const f = fixture(); const outside = fixture();
  mkdirSync(join(f.root, "data"));
  writeFileSync(join(outside.root, "groß"), Buffer.alloc(4 * 1024 * 1024, 1));
  symlinkSync(outside.root, join(f.root, "data/link"));
  symlinkSync(outside.root, join(f.root, "uploads"));
  const r = await checkStoredData(f.root);
  expect(r.status).toBe("warn");
  expect(r.detail).toContain("uploads/ nicht gemessen");
  expect((await diskUsage(join(f.root, "data"))).bytes).toBeLessThan(1024 * 1024);
});
