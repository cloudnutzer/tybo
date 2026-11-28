/** Explizites Leeren der Datenbank und des privaten Bilderordners, ohne Bot-Start. */
import type { SupabaseClient } from "@supabase/supabase-js";
import { BRAND } from "../../brand";
import { getMessageQueue } from "./message-queue";
import { supabaseAssets } from "./supabase/assets";
import { checked, clearReindexRows, DELETE_BATCH, deleteIds, deleteKnowledgeEntry, deletionRows, StoreDeleteError } from "./supabase/deletion";

export const DATA_TABLES = ["messages", "message_chunks", "memory", "knowledge", "assets", "embedding_reindex_queue"] as const;
export const DATA_CONFIRMATION = "DATEN LOESCHEN";
export const DATA_REMAINS = ".env, config/, lokale Web-Gespräche samt Anhängen und Sessions, Telegram-Nachrichten, Erinnerungen, offene Fäden, Rückfragen, Dateien von Meldungen, Job-Logs, Sicherungen und andere Tabellen bleiben erhalten.";
export interface DataDeleteDeps {
  client(): SupabaseClient | null;
  bucket: string;
  isTTY: boolean;
  ask(question: string): Promise<string>;
  out(line: string): void;
}

async function counts(client: SupabaseClient): Promise<Record<string, number>> {
  const result: Record<string, number> = {};
  for (const table of DATA_TABLES) {
    const answer = await checked(() => client.from(table).select("*", { count: "exact", head: true }));
    if (typeof answer.count !== "number") throw new StoreDeleteError();
    result[table] = answer.count;
  }
  return result;
}

/** Auch verwaiste Dateien im zugehörigen Bucket erfassen, ohne andere Buckets anzufassen. */
async function storagePaths(client: SupabaseClient, bucket: string): Promise<string[]> {
  const paths: string[] = [];
  const folders = [""];
  const seen = new Set(folders);
  for (let i = 0; i < folders.length; i++) {
    for (let offset = 0; ; offset += DELETE_BATCH) {
      const objects = await deletionRows(() => client.storage.from(bucket).list(folders[i], { limit: DELETE_BATCH, offset, sortBy: { column: "name", order: "asc" } }));
      for (const object of objects) {
        if (typeof object.name !== "string" || !object.name || object.name === "." || object.name === ".." || object.name.includes("/")) throw new StoreDeleteError();
        const path = folders[i] ? `${folders[i]}/${object.name}` : object.name;
        if (object.id === null) {
          if (seen.has(path)) throw new StoreDeleteError();
          seen.add(path);
          folders.push(path);
        } else paths.push(path);
      }
      if (objects.length < DELETE_BATCH) break;
    }
  }
  return paths;
}

async function clearDatabase(client: SupabaseClient, bucket: string): Promise<void> {
  const assets = supabaseAssets(() => client, { bucket: () => bucket });
  // Dateien vor ihren Zeilen; bei einem Fehler bleibt der Pfad zur Wiederholung erhalten.
  for (const table of ["assets", "knowledge", "messages", "memory"] as const) {
    for (;;) {
      const rows = await deletionRows(() => client.from(table).select("id").order("id").limit(DELETE_BATCH));
      if (!rows.length) break;
      if (table === "assets") for (const row of rows) await assets.deleteById(String(row.id));
      else if (table === "knowledge") for (const row of rows) await deleteKnowledgeEntry(client, String(row.id));
      else await deleteIds(client, table, rows.map(row => String(row.id)));
    }
  }
  for (;;) {
    const rows = await deletionRows(() => client.from("embedding_reindex_queue").select("tab,row_id").order("tab").order("row_id").limit(DELETE_BATCH));
    if (!rows.length) break;
    for (const table of new Set(rows.map(row => String(row.tab)))) {
      await clearReindexRows(client, table, rows.filter(row => row.tab === table).map(row => String(row.row_id)));
    }
  }
  const paths = await storagePaths(client, bucket);
  for (let start = 0; start < paths.length; start += DELETE_BATCH) {
    await checked(() => client.storage.from(bucket).remove(paths.slice(start, start + DELETE_BATCH)));
  }
  if ((await storagePaths(client, bucket)).length) throw new StoreDeleteError();
  if (Object.values(await counts(client)).some(count => count !== 0)) throw new StoreDeleteError();
}

export async function runDataDelete(args: string[], deps: DataDeleteDeps): Promise<number> {
  const usage = `Nutzung: ${BRAND.cli} daten loeschen. Löscht messages samt message_chunks und lokal vorgemerkten Nachrichten, memory, knowledge, assets samt Dateien im privaten Speicherordner und embedding_reindex_queue nach Zeilenzählung und Bestätigung.\n${DATA_REMAINS}`;
  if (args.length === 0 || (args.length === 1 && ["help", "--help", "-h"].includes(args[0]))) { deps.out(usage); return 0; }
  if (args.length !== 1 || !["loeschen", "löschen"].includes(args[0])) { deps.out(usage); return 2; }
  if (!deps.isTTY) { deps.out("Ohne interaktives Terminal wird nichts gelöscht. Keine Bestätigung über Pipe oder Datei."); return 2; }
  let deleting = false;
  try {
    const client = deps.client();
    if (!client) { deps.out("Keine Supabase-Datenbank eingerichtet. Nichts gelöscht; das lokale Gedächtnis bleibt."); return 2; }
    const before = await counts(client);
    deps.out("Diese Daten werden endgültig gelöscht:");
    for (const table of DATA_TABLES) deps.out(`${table}: ${before[table]} Zeilen`);
    deps.out(`Lokal vorgemerkte Nachrichten: ${getMessageQueue().entries().length}`);
    deps.out(`Dateien im privaten Speicherordner: ${(await storagePaths(client, deps.bucket)).length}`);
    deps.out(DATA_REMAINS);
    deps.out("Bei laufendem Bot können neue Daten entstehen. Währenddessen keine Gespräche oder Jobs starten. Die Seitenleiste kann bis zum nächsten regulären Neustart alte Aktivitätszeiten zeigen; laufende Sessions behalten ihren Kontext.");
    const answer = await deps.ask(`Zum unwiderruflichen Löschen genau ${DATA_CONFIRMATION} eintippen: `);
    if (answer !== DATA_CONFIRMATION) { deps.out("Abgebrochen. Nichts gelöscht."); return 0; }
    deleting = true;
    await getMessageQueue().removeWhile(() => clearDatabase(client, deps.bucket));
    deps.out("Löschen bestätigt: alle genannten Tabellen und der private Speicherordner sind leer.");
    return 0;
  } catch {
    deps.out(deleting
      ? "Löschen nicht vollständig bestätigt. Bereits entfernte Daten bleiben gelöscht. Verbindung und Rechte prüfen, dann erneut aufrufen."
      : "Abgebrochen oder Daten nicht vollständig lesbar. Nichts gelöscht.");
    return 1;
  }
}
