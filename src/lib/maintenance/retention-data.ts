/** Verlauf und erledigte Erinnerungen: nur mit ausdrücklicher Frist (#579).
 * Supabase nur aus deps.env, Stapel enthalten ausschließlich IDs. Fakten,
 * Ziele und alle anderen Tabellen bleiben unberührt. */
import { createClient } from "@supabase/supabase-js";
import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { atomicWriteFile } from "../atomic-file";
import { readJsonState, updateJsonState } from "../json-state";
import { readRetentionPolicy, retentionNote } from "../retention";
import { selectBackend } from "../store";
import { DELETE_BATCH, deleteIds, deletionRows } from "../store/supabase/deletion";
import { supabaseFetch } from "../supabase-request";
import { inDir, safeDir, type ItemContext, type ItemPlan, type MaintenanceItem } from "./items";

const TERMINAL = ["done", "failed", "cancelled"];
const policyFor = (ctx: ItemContext) => ctx.retention ?? readRetentionPolicy(ctx.deps.root, ctx.deps.now());
const configured = (ctx: ItemContext) => selectBackend(ctx.deps.env ?? {}) === "supabase";

function databaseItem(table: "messages" | "scheduled_tasks", id: string, title: string): MaintenanceItem {
  return { id, title, macOnly: false, async plan(ctx) {
    if (!configured(ctx)) return { targets: [], notes: ["keine Datenbank"] };
    const policy = await policyFor(ctx);
    if (policy.cutoff === null) return { targets: [], notes: [retentionNote(policy)] };
    const env = ctx.deps.env!;
    const client = createClient(env.SUPABASE_URL!.trim(), env.SUPABASE_SERVICE_ROLE_KEY!.trim(), {
      db: { retry: false }, auth: { persistSession: false, autoRefreshToken: false }, global: { fetch: supabaseFetch as typeof fetch },
    });
    const cutoff = new Date(policy.cutoff).toISOString();
    const query = () => table === "messages"
      ? client.from(table).select("id").lt("created_at", cutoff)
      : client.from(table).select("id").lt("updated_at", cutoff).in("status", TERMINAL).is("recurrence", null);
    const plan: ItemPlan = { targets: [], notes: [] };
    let cursor: string | undefined;
    for (;;) {
      let page = query().order("id").limit(DELETE_BATCH);
      if (cursor !== undefined) page = page.gt("id", cursor);
      const rows = await deletionRows(() => page);
      if (!rows.length) break;
      const ids = rows.map(r => String(r.id));
      cursor = ids.at(-1)!;
      plan.targets.push({ label: `${ids.length} ${title}`, count: ids.length, bytes: null, async remove() {
        // Veränderte Aufgaben vor dem Löschen auslassen. Die Bedingungen gelten
        // zusätzlich im DELETE, falls der Planer zwischen diesen Abfragen schreibt.
        const still = (await deletionRows(() => query().in("id", ids))).map(r => String(r.id));
        if (!still.length) return { skipped: "inzwischen geändert oder bereits gelöscht" };
        await deleteIds(client, table, still, q => table === "messages"
          ? q.lt("created_at", cutoff)
          : q.lt("updated_at", cutoff).in("status", TERMINAL).is("recurrence", null));
        return { removed: true, count: still.length };
      } });
    }
    return plan;
  } };
}

interface TaskRecord { id: string; status: string; recurrence: unknown; updatedAt: string }
interface TaskFile { tasks: TaskRecord[] }
function tasks(value: unknown): TaskRecord[] {
  if (!value || typeof value !== "object" || !Array.isArray((value as TaskFile).tasks)) throw new Error("Erinnerungen unlesbar, nichts gelöscht");
  return (value as TaskFile).tasks;
}
const eligible = (task: TaskRecord, cutoff: number) => task && typeof task.id === "string" && TERMINAL.includes(task.status)
  && task.recurrence === null && typeof task.updatedAt === "string" && Date.parse(task.updatedAt) < cutoff;

/** Auch SQLite-Begleitdateien dürfen keine Verknüpfung oder Hardlink sein. */
async function checkFiles(base: string): Promise<void> {
  for (const suffix of ["", ".sqlite", ".sqlite-wal", ".sqlite-shm", ".sqlite-journal"]) {
    const st = await lstat(join(base, `reminders.json${suffix}`)).catch((e: NodeJS.ErrnoException) => { if (e.code !== "ENOENT") throw e; return null; });
    if (st && (!st.isFile() || st.nlink !== 1)) throw new Error("Erinnerungsdatei ist eine Verknüpfung oder keine gewöhnliche Datei, bleibt");
  }
}
async function legacy(base: string): Promise<TaskFile | undefined> {
  try { return JSON.parse(await readFile(join(base, "reminders.json"), "utf8")); }
  catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw e; }
}

const fileTasks: MaintenanceItem = { id: "file-scheduled-tasks", title: "Erledigte Erinnerungen (Datei)", macOnly: false, async plan(ctx) {
  if (configured(ctx)) return { targets: [], notes: ["Erinnerungen liegen in der Datenbank"] };
  const policy = await policyFor(ctx);
  if (policy.cutoff === null) return { targets: [], notes: [retentionNote(policy)] };
  const cutoff = policy.cutoff;
  const dir = await safeDir(ctx.deps.root, "data");
  if (dir === "missing") return { targets: [], notes: [] };
  if ("refused" in dir) return { targets: [], notes: [dir.refused] };
  if ("error" in dir) throw new Error(dir.error);
  await checkFiles(dir.path);
  const current = readJsonState<TaskFile>(join(dir.path, "reminders.json"));
  const initial = await legacy(dir.path);
  const ids = new Set([...(current ? tasks(current) : []), ...(initial ? tasks(initial) : [])].filter(t => eligible(t, cutoff)).map(t => t.id));
  if (!ids.size) return { targets: [], notes: [] };
  return { notes: [], targets: [{ label: `${ids.size} erledigte Erinnerungen`, count: ids.size, bytes: null,
    remove: () => inDir(ctx.deps.root, "data", dir, async () => {
      await checkFiles(".");
      const deleted = new Set<string>();
      const prune = (stored: TaskFile) => {
        stored.tasks = tasks(stored).filter(t => {
          if (!ids.has(t.id) || !eligible(t, cutoff)) return true;
          deleted.add(t.id); return false;
        });
      };
      // Derselbe transaktionale Speicher wie beim Planer, keine verlorenen Änderungen.
      updateJsonState<TaskFile, void>("reminders.json", () => ({ tasks: [] }), prune);
      // Der einmalige JSON-Erstimport ist sonst noch eine Kopie alter Inhalte.
      const imported = await legacy(".");
      if (imported) { prune(imported); await atomicWriteFile("reminders.json", JSON.stringify(imported)); }
      return deleted.size ? { removed: true, count: deleted.size } : { skipped: "inzwischen geändert oder bereits gelöscht" };
    }),
  }] };
} };

export const retentionDataItems: readonly MaintenanceItem[] = [
  databaseItem("messages", "messages", "Nachrichten"),
  databaseItem("scheduled_tasks", "scheduled-tasks", "Erledigte geplante Aufgaben"),
  fileTasks,
];
