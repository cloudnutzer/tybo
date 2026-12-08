/** Schlanke Dateiseiten hinter dem vorhandenen Index auf Sitzung und Zeitpunkt. */
import type { SupabaseClient } from "@supabase/supabase-js";
import { sessionKeyFor } from "../message-rules";
import type { FilePageOptions, FileRow } from "../types";

const FIELDS = ["file", "attachments", "display_only", "source", "msgId", "job_report"] as const;
export const FILE_COLUMNS = `id,created_at,role,${FIELDS.map(key => `${key}:metadata->${key}`).join(",")}`;

export async function messageFilePage(client: SupabaseClient, chatId: string, topicId: number | null, options: FilePageOptions): Promise<FileRow[]> {
  const { before, limit } = options;
  if (!Number.isInteger(limit) || limit < 1 || limit > 500) throw new Error("Ungültige Dateiseitengröße");
  if (before && (!/^\d{1,20}$/.test(before.id) || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/.test(before.createdAt))) {
    throw new Error("Ungültiger Dateicursor");
  }
  let query = client.from("messages").select(FILE_COLUMNS).eq("chat_id", chatId).eq("session_key", sessionKeyFor(chatId, topicId))
    .or("and(metadata->>display_only.eq.true,metadata->file.not.is.null),and(role.eq.user,metadata->attachments.not.is.null)");
  if (before) query = query.or(`created_at.lt.${before.createdAt},and(created_at.eq.${before.createdAt},id.lt.${before.id})`);
  const { data, error } = await query.order("created_at", { ascending: false }).order("id", { ascending: false }).limit(limit);
  if (error || !Array.isArray(data)) throw new Error("Dateizeilen nicht lesbar");
  return (data as unknown as (Record<string, unknown> & { id: string; created_at: string; role: string })[]).map(row => ({
    id: String(row.id), created_at: row.created_at, role: row.role,
    metadata: Object.fromEntries(FIELDS.map(key => [key, row[key]])),
  }));
}
