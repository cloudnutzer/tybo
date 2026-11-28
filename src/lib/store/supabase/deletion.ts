/** Strenge Löschoperationen: Fehler und still verweigerte DELETEs sind nie Erfolg. */
import type { SupabaseClient } from "@supabase/supabase-js";

export const DELETE_BATCH = 100;
export class StoreDeleteError extends Error {
  constructor(readonly code = "delete_failed") {
    super(code === "missing_session_key"
      ? "Nachrichtenverlauf nicht gelöscht: Die Datenbankspalte session_key fehlt. Migration 2026-07-02-fable-topics-memory.sql einspielen."
      : "Löschen in der Datenbank nicht bestätigt. Verbindung und Löschrechte prüfen; bereits entfernte Daten bleiben gelöscht.");
    this.name = "StoreDeleteError";
  }
}

/** Keine fremden Fehlertexte weiterreichen: Sie können Inhalte oder Zugangsdaten enthalten. */
export async function checked<T extends { error: unknown }>(run: () => PromiseLike<T>): Promise<T> {
  let result: T;
  try { result = await run(); } catch { throw new StoreDeleteError(); }
  if (result.error) {
    const error = result.error as { code?: string; message?: string };
    const missing = ["42703", "PGRST204"].includes(error.code ?? "") && error.message?.includes("session_key");
    throw new StoreDeleteError(missing ? "missing_session_key" : undefined);
  }
  return result;
}

export async function deletionRows(run: () => PromiseLike<{ data: unknown; error: unknown }>): Promise<Record<string, any>[]> {
  const result = await checked(run);
  if (!Array.isArray(result.data)) throw new StoreDeleteError();
  return result.data;
}

export function requireClient(client: SupabaseClient | null): SupabaseClient {
  if (!client) throw new StoreDeleteError();
  return client;
}

export async function clearReindexRows(client: SupabaseClient, table: string, ids: string[]): Promise<void> {
  if (!ids.length) return;
  await checked(() => client.from("embedding_reindex_queue").delete().eq("tab", table).in("row_id", ids));
  const left = await deletionRows(() => client.from("embedding_reindex_queue").select("row_id").eq("tab", table).in("row_id", ids).limit(1));
  if (left.length) throw new StoreDeleteError();
}

/** Erst die Warteschlange, dann die Zeilen. Bei einem Fehler bleiben die Zeilen auffindbar. */
type DeleteQuery = ReturnType<ReturnType<SupabaseClient["from"]>["delete"]>;

export async function deleteIds(client: SupabaseClient, table: string, ids: string[], constrain?: (query: DeleteQuery) => DeleteQuery): Promise<void> {
  if (!ids.length) return;
  await clearReindexRows(client, table, ids);
  await checked(() => {
    const query = client.from(table).delete().in("id", ids);
    return constrain ? constrain(query) : query;
  });
  const left = await deletionRows(() => client.from(table).select("id").in("id", ids).limit(1));
  if (left.length) throw new StoreDeleteError();
}

export async function deleteMessageSession(client: SupabaseClient, chatId: string, sessionKey: string): Promise<number> {
  if (!chatId || !sessionKey) throw new StoreDeleteError();
  let total = 0;
  for (;;) {
    const rows = await deletionRows(() => client.from("messages").select("id").eq("chat_id", chatId)
      .eq("session_key", sessionKey).order("id").limit(DELETE_BATCH));
    if (!rows.length) break;
    const ids = rows.map(row => String(row.id));
    await clearReindexRows(client, "messages", ids);
    // Beide Grenzen auch beim Schreiben, nie allein die vom Browser kommende Kennung.
    await checked(() => client.from("messages").delete().eq("chat_id", chatId).eq("session_key", sessionKey).in("id", ids));
    const left = await deletionRows(() => client.from("messages").select("id").in("id", ids).limit(1));
    if (left.length) throw new StoreDeleteError();
    total += ids.length;
  }
  // Ein zusätzlicher Abgleich fängt Zeilen auf, die während des Löschens eingetroffen sind.
  const final = await checked(() => client.from("messages").select("id", { count: "exact", head: true })
    .eq("chat_id", chatId).eq("session_key", sessionKey));
  if (final.count !== 0) throw new StoreDeleteError();
  return total;
}

/** Vorgänger rekursiv entfernen, bevor ihr Nachfolger verschwindet (Fremdschlüssel ohne Cascade). */
export async function deleteKnowledgeEntry(client: SupabaseClient, id: string): Promise<number> {
  if (!id) throw new StoreDeleteError();
  const root = await deletionRows(() => client.from("knowledge").select("id").eq("id", id));
  if (!root.length) return 0;
  const levels: string[][] = [[id]];
  const seen = new Set([id]);
  for (let depth = 0; depth < levels.length; depth++) {
    const children: string[] = [];
    for (let start = 0; start < levels[depth].length; start += DELETE_BATCH) {
      const parents = levels[depth].slice(start, start + DELETE_BATCH);
      for (let offset = 0; ; offset += DELETE_BATCH) {
        const rows = await deletionRows(() => client.from("knowledge").select("id").in("superseded_by", parents)
          .order("id").range(offset, offset + DELETE_BATCH - 1));
        for (const row of rows) {
          const child = String(row.id);
          if (seen.has(child)) throw new StoreDeleteError();
          seen.add(child);
          children.push(child);
        }
        if (rows.length < DELETE_BATCH) break;
      }
    }
    if (children.length) levels.push(children);
  }
  for (const level of levels.reverse()) {
    for (let start = 0; start < level.length; start += DELETE_BATCH) {
      await deleteIds(client, "knowledge", level.slice(start, start + DELETE_BATCH));
    }
  }
  return seen.size;
}
