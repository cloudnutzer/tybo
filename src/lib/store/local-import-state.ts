/** Lokaler Stand der einmaligen Übernahme (#575). Die Prüfwege lesen ausschließlich. */
import { resolve } from "node:path";
import { z } from "zod";
import { readJsonState } from "../json-state";
import { SCHEDULE_KINDS, SCHEDULE_STATUSES } from "../schedule/contract";

export const importProgressSchema = z.object({
  sourceId: z.string().min(1),
  startedAt: z.string(),
  completedAt: z.string().optional(),
  completedEntries: z.number().int().nonnegative().optional(),
  entries: z.record(z.enum(["added", "existing", "rejected"])),
});
export type ImportProgress = z.infer<typeof importProgressSchema>;
export type ImportOutcome = ImportProgress["entries"][string];

const factSchema = z.object({
  id: z.string().optional(), text: z.string(), createdAt: z.string().optional(),
  revisedAt: z.string().optional(), archivedAt: z.string().optional(),
}).passthrough();
const goalSchema = z.object({
  id: z.string().optional(), text: z.string(), deadline: z.string().optional(), createdAt: z.string().optional(), revisedAt: z.string().optional(),
}).passthrough();
export const localMemorySchema = z.object({
  facts: z.array(z.union([z.string(), factSchema])).default([]),
  goals: z.array(goalSchema).default([]),
  supabaseImport: importProgressSchema.optional(),
}).passthrough();
export type LocalMemory = z.infer<typeof localMemorySchema>;

export const localRemindersSchema = z.object({
  tasks: z.array(z.object({
    id: z.string(), chatId: z.string(), topicId: z.number().nullable().optional(),
    kind: z.enum(SCHEDULE_KINDS), text: z.string(), dueAt: z.string(),
    recurrence: z.string().nullable().optional(), status: z.enum(SCHEDULE_STATUSES),
    lastError: z.string().nullable().optional(), sendStartedAt: z.string().nullable().optional(),
  }).passthrough()).default([]),
  supabaseImport: importProgressSchema.optional(),
}).passthrough();
export type LocalReminders = z.infer<typeof localRemindersSchema>;

export interface LocalMemoryEntry {
  id: string;
  type: "fact" | "goal";
  content: string;
  createdAt?: string;
  revisedAt?: string;
  archivedAt?: string;
  deadline?: string;
}

/** Fehlende IDs bleiben beim Prüfen leer; nur die Übernahme ergänzt sie dauerhaft. */
export function localMemoryEntries(memory: LocalMemory): LocalMemoryEntry[] {
  return [
    ...memory.facts.map(fact => {
      const f = typeof fact === "string" ? { text: fact } : fact;
      return { id: f.id || "", type: "fact" as const, content: f.text, createdAt: f.createdAt, revisedAt: f.revisedAt, archivedAt: f.archivedAt };
    }),
    ...memory.goals.map(g => ({ id: g.id || "", type: "goal" as const, content: g.text, createdAt: g.createdAt, revisedAt: g.revisedAt, deadline: g.deadline })),
  ];
}

export const importableReminder = (task: LocalReminders["tasks"][number]) =>
  task.status === "pending" || (task.status === "running" && !task.sendStartedAt);

/** Keine Inhalte aus Parserfehlern in Meldungen oder Logs weitergeben. */
function readLocal<T>(path: string, schema: z.ZodType<T, z.ZodTypeDef, unknown>): T | null {
  try {
    const raw = readJsonState<unknown>(path);
    return raw === undefined ? null : schema.parse(raw);
  } catch { throw new Error("Lokale Ablage nicht lesbar; Übernahme ausgesetzt."); }
}

export const readLocalMemory = (path: string) => readLocal(path, localMemorySchema);
export const readLocalReminders = (path: string) => readLocal(path, localRemindersSchema);

/** root ist der Projektordner, auch wenn der Aufrufer aus einem anderen Ordner kommt. */
export function localImportPaths(env: Record<string, string | undefined>, root: string) {
  return { memory: resolve(root, env.MEMORY_FILE_PATH || "memory.json"), reminders: resolve(root, "data/reminders.json") };
}

export const memoryEntryKey = (entry: LocalMemoryEntry) => `${entry.type}:${entry.id}`;
export const reminderEntryKey = (id: string) => `reminder:${id}`;

/** Zahl der noch nicht bestätigten Einträge, ohne IDs zu vergeben oder etwas anzulegen. */
export function inspectLocalImport(env: Record<string, string | undefined>, root: string) {
  const paths = localImportPaths(env, root);
  const memory = readLocalMemory(paths.memory);
  const reminders = readLocalReminders(paths.reminders);
  const entries = memory ? localMemoryEntries(memory).filter(e => !e.id || !memory.supabaseImport?.entries[memoryEntryKey(e)]) : [];
  const facts = entries.filter(e => e.type === "fact").length;
  const goals = entries.filter(e => e.type === "goal").length;
  const pending = reminders?.tasks.filter(t => importableReminder(t) && !reminders.supabaseImport?.entries[reminderEntryKey(t.id)]).length ?? 0;
  return { facts, goals, reminders: pending, total: facts + goals + pending };
}
