/** Eigener Schreibweg für lokale Fakten und Ziele: Datum, Archiv und Herkunft bleiben erhalten. */
import type { SupabaseClient } from "@supabase/supabase-js";
import { containsSecret } from "../../memory/secrets";
import type { LocalMemoryEntry, ImportOutcome } from "../local-import-state";

interface ExistingMemory {
  id: string | number;
  type: string;
  content: string;
  metadata?: { local_import?: { source: string; id: string } } | null;
}

/** Streng und über alle Seiten, auch Archiv und completed_goal; kein Fehler gilt als leere Liste. */
export async function readMemoryForImport(client: SupabaseClient): Promise<ExistingMemory[]> {
  const rows: ExistingMemory[] = [];
  let after: string | number | undefined;
  for (;;) {
    let query = client.from("memory").select("id,type,content,metadata").order("id", { ascending: true }).limit(500);
    if (after !== undefined) query = query.gt("id", after);
    const result = await query.retry(false);
    if (result.error || !Array.isArray(result.data)) throw new Error("Supabase: Dublettenprüfung gescheitert");
    if (!result.data.length) return rows;
    const page = result.data as ExistingMemory[];
    const last = page.at(-1)!.id;
    if (last === undefined || last === after) throw new Error("Supabase: unvollständige Dublettenprüfung");
    rows.push(...page);
    after = last;
  }
}

export async function importMemoryEntry(client: SupabaseClient, existing: ExistingMemory[], sourceId: string, entry: LocalMemoryEntry): Promise<{ outcome: ImportOutcome; id?: string }> {
  if (entry.type === "fact" && containsSecret(entry.content)) return { outcome: "rejected" };
  const sameKind = (row: ExistingMemory) => entry.type === "fact" ? row.type === "fact" : ["goal", "completed_goal"].includes(row.type);
  if (existing.some(row => sameKind(row) && (row.content === entry.content ||
    (row.metadata?.local_import?.source === sourceId && row.metadata.local_import.id === entry.id)))) return { outcome: "existing" };
  const result = await client.from("memory").insert({
    type: entry.type, content: entry.content,
    // Ein unbekanntes Datum aus alten Textlisten bleibt unbekannt, statt heute als neu zu gelten.
    created_at: entry.createdAt ?? null,
    revised_at: entry.revisedAt ?? null,
    archived_at: entry.archivedAt ?? null,
    deadline: entry.deadline ?? null,
    metadata: { local_import: { source: sourceId, id: entry.id } },
  }).select("id,type,content,metadata").single().retry(false);
  if (result.error || !result.data?.id) throw new Error("Supabase: lokaler Eintrag nicht übernommen");
  existing.push(result.data as ExistingMemory);
  return { outcome: "added", id: String(result.data.id) };
}
