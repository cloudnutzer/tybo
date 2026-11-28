/** Dauerhafte Nachrichten-Warteschlange, gemeinsam für Bot, CLI und Sprach-Brücke. */
import { Database } from "bun:sqlite";
import { chmodSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { databaseTimeoutMs, markSupabaseAvailable, positiveSetting, withSupabaseDeadline, withSupabaseRecovery } from "../supabase-request";
import { sessionKeyFor, topicOf } from "./message-rules";
import type { Message } from "./types";
import { emitMessageSaved } from "./events";

export const DATABASE_OUTAGE_TEXT = "Die Datenbank ist gerade nicht erreichbar. Ich antworte weiter und merke Nachrichten lokal zum Nachtragen vor. Neue Fakten, Ziele und Erinnerungen kann ich vorerst nicht speichern.";
export const DATABASE_RECOVERED_TEXT = "Die Datenbank ist wieder erreichbar. Die noch vorgemerkten Nachrichten sind nachgetragen. Neue Fakten, Ziele und Erinnerungen kann ich wieder speichern.";

export interface DatabaseOutage { id: string; chatId: string; topicId: number | null; startedAt: string }
/** false bleibt nachtragbar; eine dauerhafte Ablehnung betrifft nur diese Zeile. */
export type MessageWriteResult = boolean | "rejected";
interface QueueRow { seq: number; payload: string }
interface QueueState { outage: string | null; owner: string | null; lease_until: number }
export interface MessageQueueOptions {
  maxEntries?: number;
  maxBytes?: number;
  now?: () => number;
  log?: (line: string) => void;
}

export function messageQueuePath(): string {
  return process.env.TYBO_MESSAGE_QUEUE_PATH || join(process.env.GO_PROJECT_ROOT || process.cwd(), "data", "message-retry.sqlite");
}

/** Einzelne Zeilen statt eines großen JSON-Werts; kurze Transaktionen ohne Netzaufruf. */
export class MessageQueue {
  readonly now: () => number;
  onNotices?: () => void;
  private announced = new Set<string>();
  private log: (line: string) => void;
  constructor(readonly path: string, private options: MessageQueueOptions = {}) {
    this.now = options.now ?? Date.now;
    this.log = options.log ?? (line => console.warn(line));
  }

  private use<T>(run: (db: Database) => T): T {
    mkdirSync(dirname(this.path), { recursive: true });
    const db = new Database(this.path, { create: true });
    chmodSync(this.path, 0o600);
    try {
      db.exec(`PRAGMA busy_timeout=1000; PRAGMA secure_delete=ON;
        CREATE TABLE IF NOT EXISTS messages (
          seq INTEGER PRIMARY KEY AUTOINCREMENT, chat_id TEXT NOT NULL, msg_id TEXT NOT NULL,
          session_key TEXT NOT NULL, payload TEXT NOT NULL, bytes INTEGER NOT NULL,
          UNIQUE(chat_id, msg_id)
        );
        CREATE TABLE IF NOT EXISTS recovery (
          id INTEGER PRIMARY KEY CHECK(id=1), outage TEXT, owner TEXT, lease_until INTEGER NOT NULL DEFAULT 0
        );
        INSERT OR IGNORE INTO recovery(id) VALUES(1);`);
      db.exec("CREATE TABLE IF NOT EXISTS notices (id TEXT PRIMARY KEY, payload TEXT NOT NULL, claimed INTEGER NOT NULL DEFAULT 0)");
      return db.transaction(() => run(db)).immediate();
    } finally { db.close(); }
  }

  outage(): DatabaseOutage | null {
    if (!existsSync(this.path)) return null;
    const db = new Database(this.path, { readonly: true });
    try {
      if (!db.query("SELECT name FROM sqlite_master WHERE name='recovery'").get()) return null;
      const state = db.query("SELECT outage FROM recovery WHERE id=1").get() as QueueState | null;
      return state?.outage ? JSON.parse(state.outage) : null;
    } finally { db.close(); }
  }

  beginOutage(message: Message): DatabaseOutage {
    const result = this.use(db => {
      const state = db.query("SELECT outage FROM recovery WHERE id=1").get() as QueueState;
      if (state.outage) return { outage: JSON.parse(state.outage) as DatabaseOutage };
      const outage: DatabaseOutage = { id: crypto.randomUUID(), chatId: message.chat_id,
        topicId: topicOf(message.metadata), startedAt: new Date(this.now()).toISOString() };
      db.query("UPDATE recovery SET outage=? WHERE id=1").run(JSON.stringify(outage));
      return { outage, notice: this.addNotice(db, outage, "begin") };
    });
    if (result.notice) this.announce(result.notice);
    this.onNotices?.();
    return result.outage;
  }

  enqueue(message: Message): boolean {
    return this.use(db => this.put(db, message));
  }

  private put(db: Database, message: Message): boolean {
    const id = message.metadata?.msgId;
    if (id === undefined || id === null || id === "" || !message.created_at) throw new Error("Nachricht nicht vollständig vorbereitet");
    const payload = JSON.stringify(message);
    const bytes = Buffer.byteLength(payload);
    const maxEntries = this.options.maxEntries ?? positiveSetting(process.env.TYBO_MESSAGE_QUEUE_MAX, 500);
    const maxBytes = this.options.maxBytes ?? positiveSetting(process.env.TYBO_MESSAGE_QUEUE_BYTES, 20 * 1024 * 1024);
    if (bytes > maxBytes) { this.log("[Nachrichten] Eintrag über der Bytegrenze, nicht vorgemerkt."); return false; }
    db.query("INSERT OR IGNORE INTO messages(chat_id,msg_id,session_key,payload,bytes) VALUES(?,?,?,?,?)")
      .run(message.chat_id, String(message.metadata!.msgId), sessionKeyFor(message.chat_id, topicOf(message.metadata)), payload, bytes);
    let dropped = 0;
    for (;;) {
      const size = db.query("SELECT count(*) AS count, coalesce(sum(bytes),0) AS bytes FROM messages").get() as { count: number; bytes: number };
      if (size.count <= maxEntries && size.bytes <= maxBytes) break;
      db.query("DELETE FROM messages WHERE seq=(SELECT min(seq) FROM messages)").run();
      dropped++;
    }
    if (dropped) this.log(`[Nachrichten] Warteschlange voll: ${dropped} älteste Einträge verworfen.`);
    return true;
  }

  private addNotice(db: Database, outage: DatabaseOutage, phase: "begin" | "end"): Message {
    const id = `database-${outage.id}-${phase}`;
    const message: Message = { chat_id: outage.chatId, role: "assistant",
      content: phase === "begin" ? DATABASE_OUTAGE_TEXT : DATABASE_RECOVERED_TEXT,
      created_at: new Date(this.now()).toISOString(),
      metadata: { msgId: id, topicId: outage.topicId, display_only: true, source: "datenbank", database_notice: phase } };
    db.query("INSERT OR IGNORE INTO notices(id,payload) VALUES(?,?)").run(id, JSON.stringify(message));
    this.put(db, message);
    // Auch bei lange fehlendem Bot bleibt die kleine Meldeablage begrenzt.
    db.exec("DELETE FROM notices WHERE rowid NOT IN (SELECT rowid FROM notices ORDER BY rowid DESC LIMIT 100)");
    return message;
  }

  private announce(message: Message): void {
    const id = String(message.metadata!.msgId);
    if (this.announced.has(id)) return;
    this.announced.add(id);
    emitMessageSaved({ chatId: message.chat_id, role: message.role, content: message.content, metadata: message.metadata!, createdAt: message.created_at! });
  }

  /** Live im erzeugenden Prozess und beim Abholen durch den Bot, immer mit derselben msgId. */
  announceNotices(): void {
    if (!existsSync(this.path)) return;
    const rows = this.use(db => db.query("SELECT id,payload FROM notices WHERE claimed=0 ORDER BY rowid").all() as { id: string; payload: string }[]);
    for (const row of rows) {
      if (this.announced.has(row.id)) continue;
      this.announce(JSON.parse(row.payload));
    }
    const present = new Set(rows.map(row => row.id));
    for (const id of this.announced) if (!present.has(id)) this.announced.delete(id);
  }

  /** Vor dem Telegram-Versuch markieren: eine unklare Zustellung wird nie doppelt gesendet. */
  takeNotice(): Message | null {
    if (!existsSync(this.path)) return null;
    return this.use(db => {
      const row = db.query("SELECT id,payload FROM notices WHERE claimed=0 ORDER BY rowid LIMIT 1").get() as { id: string; payload: string } | null;
      if (!row) return null;
      db.query("UPDATE notices SET claimed=1 WHERE id=?").run(row.id);
      return JSON.parse(row.payload);
    });
  }

  private finishOutage(): boolean {
    const ended = this.use(db => {
      if (db.query("SELECT seq FROM messages LIMIT 1").get()) return null;
      const state = db.query("SELECT outage FROM recovery WHERE id=1").get() as QueueState;
      if (!state.outage) return null;
      const notice = this.addNotice(db, JSON.parse(state.outage), "end");
      db.query("UPDATE recovery SET outage=NULL WHERE id=1").run();
      return notice;
    });
    markSupabaseAvailable();
    if (ended) { this.announce(ended); this.onNotices?.(); }
    return !!ended;
  }

  entries(): Message[] {
    if (!existsSync(this.path)) return [];
    return this.use(db => (db.query("SELECT payload FROM messages ORDER BY seq").all() as QueueRow[]).map(row => JSON.parse(row.payload)));
  }

  private acquire(owner: string): boolean {
    return this.use(db => db.query("UPDATE recovery SET owner=?,lease_until=? WHERE id=1 AND (owner IS NULL OR lease_until<=?)")
      .run(owner, this.now() + databaseTimeoutMs() + 60_000, this.now()).changes === 1);
  }
  private release(owner: string): void {
    this.use(db => db.query("UPDATE recovery SET owner=NULL,lease_until=0 WHERE id=1 AND owner=?").run(owner));
  }

  /** Nur ein Prozess trägt nach. Abgelehnte Zeilen verwerfen, bei Verbindungsfehlern warten. */
  async drain(write: (message: Message) => Promise<MessageWriteResult>, limit = 50): Promise<void> {
    const owner = crypto.randomUUID();
    if (!this.acquire(owner)) return;
    try {
      await withSupabaseRecovery(() => withSupabaseDeadline(async () => {
        for (let count = 0; count < limit; count++) {
          const row = this.use(db => db.query("SELECT seq,payload FROM messages ORDER BY seq LIMIT 1").get() as QueueRow | null);
          if (!row) {
            if (this.finishOutage()) continue;
            return;
          }
          const message = JSON.parse(row.payload) as Message;
          const result = await write(message).catch(() => false);
          if (result === false) { if (!message.metadata?.database_notice) this.beginOutage(message); return; }
          if (result === "rejected") this.log("[Nachrichten] Datenbank hat einen Eintrag dauerhaft abgelehnt; verworfen.");
          this.use(db => db.query("DELETE FROM messages WHERE seq=? AND EXISTS(SELECT 1 FROM recovery WHERE owner=?)").run(row.seq, owner));
        }
        if (!this.entries().length) {
          this.finishOutage();
        }
      }));
    } finally { this.release(owner); }
  }

  /** Löschen wartet begrenzt auf gestartete Schreiber und hält weitere Nachträge fern. */
  async removeWhile<T>(run: () => Promise<T>, target?: { chatId: string; sessionKey: string }): Promise<T> {
    const owner = crypto.randomUUID();
    const deadline = performance.now() + databaseTimeoutMs() + 1_500;
    while (!this.acquire(owner)) {
      if (performance.now() >= deadline) throw new Error("Nachrichten werden noch gespeichert; Löschen bitte wiederholen");
      await Bun.sleep(20);
    }
    const purge = () => this.use(db => {
      if (target) {
        db.query("DELETE FROM messages WHERE chat_id=? AND session_key=?").run(target.chatId, target.sessionKey);
        for (const row of db.query("SELECT id,payload FROM notices").all() as { id: string; payload: string }[]) {
          const message = JSON.parse(row.payload) as Message;
          if (message.chat_id === target.chatId && sessionKeyFor(message.chat_id, topicOf(message.metadata)) === target.sessionKey) {
            db.query("DELETE FROM notices WHERE id=?").run(row.id);
          }
        }
        const state = db.query("SELECT outage FROM recovery WHERE id=1").get() as QueueState;
        if (state.outage) {
          const outage = JSON.parse(state.outage) as DatabaseOutage;
          if (outage.chatId === target.chatId && sessionKeyFor(outage.chatId, outage.topicId) === target.sessionKey) {
            db.query("UPDATE recovery SET outage=NULL WHERE id=1").run();
          }
        }
      } else { db.exec("DELETE FROM messages; DELETE FROM notices; UPDATE recovery SET outage=NULL WHERE id=1"); }
    });
    // Lange Löschläufe dürfen ihre Sperre nicht verlieren.
    const renew = setInterval(() => this.use(db => db.query("UPDATE recovery SET lease_until=? WHERE owner=?")
      .run(this.now() + 60_000, owner)), 10_000);
    try { purge(); return await withSupabaseRecovery(run, 60_000); }
    finally { clearInterval(renew); try { purge(); } finally { this.release(owner); } }
  }
}

let shared: MessageQueue | undefined;
export function getMessageQueue(): MessageQueue {
  const path = messageQueuePath();
  if (!shared || shared.path !== path) shared = new MessageQueue(path);
  return shared;
}
