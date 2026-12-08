/**
 * Datentypen des Speichers (Issue #308). Die Feldnamen sind die Spalten der
 * Supabase-Tabellen (messages, memory, async_tasks, logs, assets, knowledge)
 * und bleiben deshalb in snake_case; sie sind Schnittstelle, kein Stil.
 */

import type { MessageSearchOptions as SharedSearchOptions } from "../../../supabase/functions/_shared/message-search";
import type { ConfiguredEmbedding } from "../embedding";

export interface MessageSearchOptions extends SharedSearchOptions {
  /** Vektor dieses Turns; ohne ihn bettet die bisherige Edge Function selbst ein. */
  embedding?: ConfiguredEmbedding | null;
}

/** Eine Zeile aus messages: was der Nutzer oder tybo gesagt hat */
export interface Message {
  id?: string;
  chat_id: string;
  /** Such-RPCs liefern die Herkunft auch ohne Metadaten. bigint kann als Text ankommen. */
  topic_id?: number | string | null;
  role: "user" | "assistant";
  content: string;
  /** topicId, msgId, messageId, display_only, agent und andere Zusätze */
  metadata?: Record<string, unknown>;
  /** ISO-Zeitpunkt; fehlt er, vergibt die Datenbank ihn */
  created_at?: string;
}

/**
 * Rohzeile für /board: nur die Spalten, die die Abfrage holt (ohne chat_id
 * und id), deshalb ein eigener Typ statt Message
 */
export interface BoardRow {
  role: Message["role"];
  content: string;
  metadata: Record<string, unknown> | null;
  created_at: string;
}

/** Schlanke Verlaufszeile für die WebUI, nie mit Embedding */
export interface HistoryRow {
  id: string;
  created_at: string;
  role: string;
  content: string;
  metadata: Record<string, unknown> | null;
}

export interface HistoryOptions {
  limit: number;
  /** Nur Nachrichten vor diesem ISO-Zeitpunkt (ältere nachladen) */
  before?: string;
  /** Gleicher Zeitpunkt: API-Kennung als zweiter Cursor; stabile Seiten für die Inbox. */
  beforeId?: string;
  stable?: boolean;
}

/** Dateizeilen ohne Nachrichtentext oder Vektoren; Cursor zählt Nachrichten, nicht Anhänge. */
export type FileRow = Omit<HistoryRow, "content">;
export interface FilePageOptions {
  limit: number;
  before?: { createdAt: string; id: string };
}

/** Letzte Aktivität je Session-Schlüssel (Topic oder Direktchat) */
export interface TopicActivity {
  sessionKey: string;
  lastActivity: string;
}

/**
 * Aktivität ab einem Zeitpunkt (Issue #684). truncated: das Zeilenlimit hat
 * gegriffen, für ältere Zeilen des Zeitraums fehlen womöglich Sitzungen.
 */
export interface TopicActivityChanges {
  activity: TopicActivity[];
  truncated: boolean;
}

/** Meldung (metadata.display_only) mit dem Chat, zu dem sie gehört */
export interface DisplayOnlyRow extends HistoryRow {
  chat_id: string;
}

/** Kopf einer Meldung: genug für Reihenfolge, Cursor und „schon gesehen“, ohne Text und Metadaten (Issue #684) */
export type DisplayOnlyHead = Pick<DisplayOnlyRow, "id" | "created_at">;

export interface DisplayOnlyPageOptions {
  /** Ab diesem Zeitpunkt, einschließlich */
  since?: string;
  /** Nach genau diesem Eintrag weiterblättern (erst created_at, dann id) */
  after?: { createdAt: string; id: string };
  limit: number;
}

/** Eine Zeile aus memory: Fakt oder Ziel */
export interface MemoryItem {
  id?: string;
  type: "fact" | "goal";
  content: string;
  /** Frist eines Ziels, ISO */
  deadline?: string;
  completed?: boolean;
  completed_at?: string;
  created_at?: string;
  /** Letztes Umschreiben oder Zurückholen eines Fakts, ISO */
  revised_at?: string;
  /** Nur in archivedFacts (Issue #520), ISO */
  archived_at?: string;
}

/** Fakten, die eine Suche in den Nachrichten aus demselben Vektor mitbringen soll (Issue #523) */
export interface FactWish {
  limit: number;
  /** Fakten, die die Session schon kennt */
  excludeIds: string[];
}

/** Treffer einer Suche samt Fakten */
export interface HitsWithFacts {
  messages: Message[];
  /** null: nach Bedeutung war keine Suche möglich (kein Vektor, Funktion oder Migration fehlt) */
  facts: MemoryItem[] | null;
}

/** Wie searchFacts sucht */
export interface FactSearchOptions {
  /** Auch nach Bedeutung; fragt dafür den Anbieter nach einem Vektor */
  meaning?: boolean;
  excludeIds?: string[];
  /** So viele Wörter des Suchtextes muss ein Treffer der Textsuche enthalten (Standard 1) */
  minTerms?: number;
}

/**
 * Ergebnis einer Änderung an genau einem Fakt (Issue #520): conflict heißt, die
 * Zeile steht nicht mehr im erwarteten Stand, nichts ist geändert; failed, die
 * Datenbank hat die Änderung nicht ausgeführt; secret, der neue Text enthält ein
 * Geheimnis (Issue #524), nichts ist geändert und nichts ging an den Anbieter.
 */
export type FactChange = "changed" | "changed_without_vector" | "conflict" | "failed" | "secret";

export type TaskStatus = "pending" | "running" | "needs_input" | "completed" | "failed";

/** Eine Zeile aus async_tasks: Auftrag mit möglicher Rückfrage an den Nutzer */
export interface AsyncTask {
  id: string;
  created_at: string;
  updated_at: string;
  chat_id: string;
  original_prompt: string;
  status: TaskStatus;
  result?: string;
  session_id?: string;
  current_step?: string;
  pending_question?: string;
  pending_options?: { label: string; value: string }[];
  user_response?: string;
  thread_id?: number;
  processed_by?: string;
  reminder_sent?: boolean;
  metadata?: Record<string, unknown>;
}

/** Felder, die ein Aufrufer an einem Auftrag ändern darf */
export type TaskChanges = Partial<Omit<AsyncTask, "id" | "created_at">>;

/** Ob ein Rechner (node_heartbeat) sich zuletzt rechtzeitig gemeldet hat */
export interface NodeStatus {
  online: boolean;
  lastHeartbeat: string | null;
}

export type LogLevel = "info" | "warn" | "error" | "debug";

/** Eine Zeile aus logs */
export interface LogEntry {
  id?: string;
  level: LogLevel;
  service: string;
  message: string;
  metadata?: Record<string, unknown>;
  created_at?: string;
}

/** Ergebnis von LogStore.ping(): erreichbar ja/nein und ein Satz dazu */
export interface PingResult {
  ok: boolean;
  message: string;
}

/** Eine Zeile aus assets: hochgeladenes Bild oder Datei mit Beschreibung */
export interface Asset {
  id: string;
  created_at: string;
  storage_path: string;
  public_url: string | null;
  original_filename: string | null;
  file_type: string;
  mime_type: string | null;
  file_size_bytes: number | null;
  description: string;
  user_caption: string | null;
  conversation_context: string | null;
  related_project: string | null;
  tags: string[];
  channel: string;
  metadata: Record<string, unknown>;
}

/** Was zum Hochladen eines Assets gebraucht wird */
export interface AssetUpload {
  data: Uint8Array;
  filename: string;
  description: string;
  fileType?: string;
  mimeType?: string;
  tags?: string[];
  userCaption?: string;
  conversationContext?: string;
  relatedProject?: string | null;
  channel?: string;
  metadata?: Record<string, unknown>;
}

export type KnowledgeCategory =
  | "project"
  | "person"
  | "preference"
  | "learning"
  | "process"
  | "decision"
  | "reference"
  | "tool";

/** Eine Zeile aus knowledge: strukturierter Wissenseintrag */
export interface KnowledgeEntry {
  id?: string;
  created_at?: string;
  updated_at?: string;
  category: KnowledgeCategory;
  title: string;
  content: string;
  source?: string;
  related_project?: string;
  related_entities?: string[];
  tags?: string[];
  confidence?: number;
  expires_at?: string;
  superseded_by?: string;
  status?: "active" | "archived";
  metadata?: Record<string, unknown>;
}

/** Treffer der Wissenssuche, mit Ähnlichkeit bei semantischer Suche */
export interface KnowledgeHit extends KnowledgeEntry {
  similarity?: number;
  /** Warum der Eintrag im Kontext steht: Vorrang-Kategorie, Bedeutung oder Text (#317) */
  match?: "priority" | "semantic" | "text";
}

/** Anfrage für den Wissens-Kontext eines Prompts (#317) */
export interface KnowledgeContextQuery {
  /** Suchwörter für den Textrückfall, schon zerlegt (store/knowledge-terms.ts) */
  terms: string[];
  /** Suchvektor samt Anbieter und Modell; null: nur Vorrang und Text */
  embedding: { vector: number[]; config: { provider: string; model: string } } | null;
  /** Neueste Einträge je Vorrang-Kategorie (project, decision, preference) */
  perCategory: number;
  /** Texttreffer je Suchwort */
  perTerm: number;
  /** Treffer nach Bedeutung */
  matches: number;
  /** Eigene Schwelle für Folgenachrichten; ohne Angabe bleibt der Standard 0,7. */
  matchThreshold?: number;
  /** Wirft, wenn Einträge nicht lesbar waren, statt sie still wegzulassen (Nachschlagen, #523) */
  strict?: boolean;
}

/** Ergebnis beim Anlegen eines Wissenseintrags, mit Satz für den Nutzer */
export type KnowledgeWriteResult = { ok: true; message: string } | { ok: false; message: string };
