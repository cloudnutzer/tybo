// Eigener Prozess für den Nachweis der gemeinsamen SQLite-Sperre, ohne Bot und Netz.
import { MessageQueue } from "../src/lib/store/message-queue";
const [path, prefix] = process.argv.slice(2);
const queue = new MessageQueue(path);
for (let i = 0; i < 5; i++) queue.enqueue({ chat_id: "42", role: "user", content: `${prefix}-${i}`,
  metadata: { msgId: `${prefix}-${i}` }, created_at: "2026-01-01T00:00:00.000Z" });
