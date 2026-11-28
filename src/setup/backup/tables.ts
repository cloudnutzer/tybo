/** Vollständiger Bestand des public-Schemas. Der SQL-Abgleich im Test schützt vor Lücken. */
export interface BackupTable {
  name: string;
  key: string[];
  /** Explizite Spalten nur bei Vektortabellen: embedding wird nicht übertragen. */
  columns?: string;
}

export const BACKUP_TABLES: readonly BackupTable[] = [
  { name: "messages", key: ["id"], columns: "id,created_at,chat_id,role,content,metadata,topic_id,session_key,embedding_model" },
  { name: "message_chunks", key: ["id"], columns: "id,message_id,chat_id,chunk_index,content,embedding_model,created_at" },
  { name: "memory", key: ["id"], columns: "id,created_at,updated_at,type,content,deadline,completed_at,priority,metadata,embedding_model,archived_at,revised_at" },
  { name: "logs", key: ["id"] },
  { name: "call_transcripts", key: ["id"] },
  { name: "async_tasks", key: ["id"] },
  { name: "node_heartbeat", key: ["node_id"] },
  { name: "assets", key: ["id"], columns: "id,created_at,storage_path,public_url,original_filename,file_type,mime_type,file_size_bytes,description,user_caption,conversation_context,related_project,tags,channel,metadata,embedding_model" },
  { name: "knowledge", key: ["id"], columns: "id,created_at,updated_at,category,title,content,source,related_project,related_entities,tags,confidence,expires_at,superseded_by,status,metadata,embedding_model" },
  { name: "embedding_settings", key: ["id"] },
  { name: "embedding_reindex", key: ["id"] },
  { name: "embedding_reindex_progress", key: ["run_id", "tab"] },
  { name: "embedding_reindex_queue", key: ["tab", "row_id"] },
  { name: "scheduled_tasks", key: ["id"] },
];
