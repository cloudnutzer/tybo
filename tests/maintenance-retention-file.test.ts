import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readJsonState, updateJsonState } from "../src/lib/json-state";
import { defaultMaintenanceConfig } from "../src/lib/maintenance/config";
import { MAINTENANCE_ITEMS } from "../src/lib/maintenance/items";
import { reportText, runMaintenance } from "../src/lib/maintenance/run";
import { makeFixture, NOW, type Fixture } from "./maintenance-fixture";

const fixtures: Fixture[] = [];
afterEach(() => { for (const f of fixtures.splice(0)) f.cleanup(); });
const items = MAINTENANCE_ITEMS.filter(i => ["messages", "scheduled-tasks", "file-scheduled-tasks"].includes(i.id));
const cutoff = NOW - 90 * 86_400_000;
function fixture(choice = "90d") {
  const f = makeFixture("linux"); fixtures.push(f);
  writeFileSync(join(f.root, "config/settings.json"), JSON.stringify({ retention: { history: choice } }));
  mkdirSync(join(f.root, "data"));
  return f;
}
const rows = () => ["done", "failed", "cancelled", "pending", "running"].map((status, n) => ({
  id: String(n), status, recurrence: null, updatedAt: new Date(cutoff - 1).toISOString(),
})).concat([
  { id: "5", status: "done", recurrence: "daily 08:00" as any, updatedAt: new Date(cutoff - 1).toISOString() },
  { id: "6", status: "done", recurrence: null, updatedAt: new Date(cutoff).toISOString() },
]);
type State = { tasks: ReturnType<typeof rows> };

test.each([false, true])("Datei-Adapter, SQLite schon vorhanden: %s; Probelauf ohne Schreibzugriff", async sqlite => {
  const f = fixture(); const path = join(f.root, "data/reminders.json");
  writeFileSync(path, JSON.stringify({ tasks: rows() }));
  if (sqlite) updateJsonState<State, void>(path, () => ({ tasks: [] }), () => {});
  const names = readdirSync(join(f.root, "data"));
  const bytes = names.map(n => readFileSync(join(f.root, "data", n)));
  const dry = await runMaintenance(f.deps, defaultMaintenanceConfig(), true, items);
  expect(dry.items.at(-1)?.count).toBe(3);
  expect(readdirSync(join(f.root, "data"))).toEqual(names);
  expect(names.map(n => readFileSync(join(f.root, "data", n)))).toEqual(bytes);
  const r = await runMaintenance(f.deps, defaultMaintenanceConfig(), false, items);
  expect(r.status).toBe("ok");
  expect(r.items[0].notes).toContain("keine Datenbank");
  expect(r.items.at(-1)?.count).toBe(3);
  expect(readJsonState<State>(path)?.tasks.map(t => t.id)).toEqual(["3", "4", "5", "6"]);
  expect(JSON.parse(readFileSync(path, "utf8")).tasks.map((t: any) => t.id)).toEqual(["3", "4", "5", "6"]);
  expect(reportText(r)).toMatch(/Erledigte Erinnerungen \(Datei\): 3 gelöscht(?:\n|$)/);
});

test.each(["unlimited", "kaputt"])("%s: Erinnerungen bleiben ohne SQLite-Erstimport", async choice => {
  const f = fixture(choice); const path = join(f.root, "data/reminders.json");
  const text = JSON.stringify({ tasks: rows() }); writeFileSync(path, text);
  expect((await runMaintenance(f.deps, defaultMaintenanceConfig(), false, items)).status).toBe("ok");
  expect(readFileSync(path, "utf8")).toBe(text);
  expect(existsSync(`${path}.sqlite`)).toBe(false);
});

test("erneute Prüfung in der Transaktion bewahrt geänderte Aufgaben und neue Einträge", async () => {
  const f = fixture(); const path = join(f.root, "data/reminders.json");
  updateJsonState<State, void>(path, () => ({ tasks: rows() }), () => {});
  const item = items.at(-1)!; const plan = await item.plan({ deps: f.deps, config: defaultMaintenanceConfig() });
  updateJsonState<State, void>(path, () => ({ tasks: [] }), s => { s.tasks[0].status = "pending"; s.tasks.push({ ...rows()[0], id: "neu" }); });
  expect(await plan.targets[0].remove()).toEqual({ removed: true, count: 2 });
  expect(readJsonState<State>(path)?.tasks.map(t => t.id)).toEqual(["0", "3", "4", "5", "6", "neu"]);
});

test.each(["reminders.json", "reminders.json.sqlite"])("%s als Symlink wird nie verändert", async name => {
  const f = fixture(); const other = fixture(); const path = join(other.root, "data/reminders.json");
  const text = JSON.stringify({ tasks: rows() }); writeFileSync(path, text);
  symlinkSync(path, join(f.root, "data", name));
  expect((await runMaintenance(f.deps, defaultMaintenanceConfig(), false, items)).status).toBe("fehler");
  expect(readFileSync(path, "utf8")).toBe(text);
  expect(existsSync(`${path}.sqlite`)).toBe(false);
});
