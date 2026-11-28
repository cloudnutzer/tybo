/**
 * Lokale Ablagen nach Supabase übernehmen (#575), ausschließlich vom Bot nach seiner Startsperre.
 * Bestätigte IDs bleiben lokal festgehalten, auch wenn der Nutzer die Zielzeile später löscht.
 * Die Nutzdaten bleiben als Kopie liegen. Kein Aufruf aus der Adapterwahl.
 */
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { updateJsonState } from "../json-state";
import { withSupabaseRecovery } from "../supabase-request";
import type { ScheduleStore } from "../schedule/contract";
import { importMemoryEntry, readMemoryForImport } from "./supabase/local-memory-import";
import { attachEmbedding } from "./supabase/memory";
import {
  importableReminder, localMemoryEntries, localMemorySchema, localRemindersSchema,
  memoryEntryKey, readLocalMemory, readLocalReminders, reminderEntryKey,
  type ImportOutcome, type ImportProgress, type LocalMemory, type LocalReminders,
} from "./local-import-state";

export interface ImportCounts { added: number; existing: number; rejected: number; failed: number }
export interface LocalImportReport {
  facts: ImportCounts;
  goals: ImportCounts;
  reminders: ImportCounts;
  complete: boolean;
  completedNow: boolean;
}
export interface LocalImportDeps {
  paths: { memory: string; reminders: string };
  client(): SupabaseClient | null;
  schedule: Pick<ScheduleStore, "addOnce">;
  now?(): number;
}
const counts = (): ImportCounts => ({ added: 0, existing: 0, rejected: 0, failed: 0 });

/** Nur Zahlen, nie lokale Inhalte, Kennungen, Pfade oder Fehlerantworten. */
export function localImportNotice(report: LocalImportReport): string | null {
  if (report.complete && !report.completedNow) return null;
  const total = (c: ImportCounts) => c.added + c.existing;
  const facts = total(report.facts), goals = total(report.goals), reminders = total(report.reminders);
  const numbers = `${facts} ${facts === 1 ? "Fakt" : "Fakten"}, ${goals} ${goals === 1 ? "Ziel" : "Ziele"}, ${reminders} ${reminders === 1 ? "Erinnerung" : "Erinnerungen"}.`;
  const rejected = report.facts.rejected + report.goals.rejected + report.reminders.rejected;
  const failed = report.facts.failed + report.goals.failed + report.reminders.failed;
  return (report.complete ? `Übernommen aus der lokalen Ablage: ${numbers}` : `Übernahme aus der lokalen Ablage unvollständig: ${numbers} ${failed} fehlgeschlagen. Der nächste Bot-Start versucht es erneut.`)
    + (rejected ? ` ${rejected} nicht übernommen (Geheimnisse).` : "");
}

function prepare<T extends LocalMemory | LocalReminders>(path: string, parse: (raw: unknown) => T, now: number): T {
  return updateJsonState<Record<string, unknown>, T>(path, () => ({}), raw => {
    const state = parse(raw);
    state.supabaseImport ??= { sourceId: randomUUID(), startedAt: new Date(now).toISOString(), entries: {} };
    if ("facts" in state && Array.isArray(state.facts)) {
      const memory = state as LocalMemory;
      memory.facts = memory.facts.map(f => typeof f === "string" ? { id: randomUUID(), text: f } : { ...f, id: f.id || randomUUID() });
      memory.goals = memory.goals.map(g => ({ ...g, id: g.id || randomUUID() }));
    }
    Object.assign(raw, state);
    return state;
  });
}

function record(path: string, key: string, outcome: ImportOutcome, progress: ImportProgress): void {
  updateJsonState<{ supabaseImport: ImportProgress }, void>(path, () => { throw new Error("Lokaler Fortschritt fehlt"); }, state => {
    state.supabaseImport.entries[key] = outcome;
  });
  progress.entries[key] = outcome;
}

/** Wiederholbar nach Teilfehlern. Lesefehler vor der ersten Zieländerung brechen den Lauf ab. */
export function importLocalStores(deps: LocalImportDeps): Promise<LocalImportReport> {
  return withSupabaseRecovery(() => importStores(deps), 120_000);
}

async function importStores(deps: LocalImportDeps): Promise<LocalImportReport> {
  const report: LocalImportReport = { facts: counts(), goals: counts(), reminders: counts(), complete: false, completedNow: false };
  // Beide Quellen zuerst streng lesen: eine beschädigte Quelle darf nicht als leer verschwinden.
  let memory = readLocalMemory(deps.paths.memory);
  let reminders = readLocalReminders(deps.paths.reminders);
  const now = deps.now?.() ?? Date.now();
  if (memory && localMemoryEntries(memory).length && (!memory.supabaseImport || localMemoryEntries(memory).some(e => !e.id))) {
    memory = prepare(deps.paths.memory, raw => localMemorySchema.parse(raw), now);
  }
  if (reminders && reminders.tasks.some(importableReminder) && !reminders.supabaseImport) {
    reminders = prepare(deps.paths.reminders, raw => localRemindersSchema.parse(raw), now);
  }

  const entries = memory ? localMemoryEntries(memory) : [];
  const progress = memory?.supabaseImport;
  const outstanding = entries.filter(e => !progress?.entries[memoryEntryKey(e)]);
  let known: Awaited<ReturnType<typeof readMemoryForImport>> = [];
  const client = outstanding.length ? deps.client() : null;
  if (outstanding.length) {
    if (!client) throw new Error("Supabase: kein Client für die Übernahme");
    known = await readMemoryForImport(client);
  }
  for (const entry of entries) {
    const bucket = entry.type === "fact" ? report.facts : report.goals;
    const key = memoryEntryKey(entry);
    let outcome = progress!.entries[key];
    if (!outcome) {
      let imported: Awaited<ReturnType<typeof importMemoryEntry>>;
      try { imported = await importMemoryEntry(client!, known, progress!.sourceId, entry); }
      catch { bucket.failed++; continue; }
      outcome = imported.outcome;
      // Vor dem nächsten Eintrag dauerhaft sichern, niemals nur am Ende des Laufs.
      record(deps.paths.memory, key, outcome, progress!);
      // Auch vor der Vektorberechnung sichern: ein langsamer Anbieter darf kein großes Abbruchfenster öffnen.
      if (imported.id && entry.type === "fact") await attachEmbedding(client!, imported.id, entry.content);
    }
    bucket[outcome]++;
  }
  const reminderProgress = reminders?.supabaseImport;
  for (const task of reminders?.tasks.filter(importableReminder) ?? []) {
    const key = reminderEntryKey(task.id);
    let outcome = reminderProgress!.entries[key];
    if (!outcome) {
      try {
        const result = await deps.schedule.addOnce(task.id, {
          chatId: task.chatId, topicId: task.topicId, kind: task.kind, text: task.text,
          dueAt: new Date(task.dueAt), recurrence: task.recurrence,
          ...(task.lastError ? { lastError: task.lastError } : {}),
        });
        if (result === "failed") { report.reminders.failed++; continue; }
        outcome = result === "exists" ? "existing" : "added";
      } catch { report.reminders.failed++; continue; }
      record(deps.paths.reminders, key, outcome, reminderProgress!);
    }
    report.reminders[outcome]++;
  }
  report.complete = report.facts.failed + report.goals.failed + report.reminders.failed === 0;
  // Erst nach dem Erfolg aller Einträge. Ein älteres Datum belegt nur die schon bestätigten IDs.
  if (report.complete) {
    for (const [path, state] of [[deps.paths.memory, memory], [deps.paths.reminders, reminders]] as const) {
      const progress = state?.supabaseImport;
      if (!progress) continue;
      const size = Object.keys(progress.entries).length;
      if (progress.completedAt && progress.completedEntries === size) continue;
      updateJsonState<{ supabaseImport: ImportProgress }, void>(path, () => { throw new Error("Lokaler Fortschritt fehlt"); }, s => {
        s.supabaseImport.completedAt = new Date(now).toISOString();
        s.supabaseImport.completedEntries = size;
      });
      report.completedNow = true;
    }
  }
  return report;
}
