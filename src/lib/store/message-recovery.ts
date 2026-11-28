/** Nachtragen beim Bot-Start und danach regelmäßig, auch ohne neue Nachricht. */
import { getSupabase } from "../supabase";
import { positiveSetting, setSupabaseOutageSource } from "../supabase-request";
import { getMessageQueue, type MessageQueue, type MessageWriteResult } from "./message-queue";
import { writeMessage } from "./supabase/messages";
import type { Message } from "./types";
import { telegramConfigured } from "../channels";
import { topicOf } from "./message-rules";

export interface MessageRecoveryOptions {
  queue?: MessageQueue;
  write?: (message: Message) => Promise<MessageWriteResult>;
  every?: (ms: number, tick: () => void) => () => void;
  notify?: (message: Message) => Promise<void>;
}

/** Bereits lokal festgehalten und live gemeldet, daher kein zweites Outbox-Exemplar. */
async function notifyTelegram(message: Message): Promise<void> {
  if (!telegramConfigured() || message.chat_id.startsWith("web")) return;
  const { sendAndRecord } = await import("../outbox");
  const topicId = topicOf(message.metadata);
  const result = await sendAndRecord({ chatId: message.chat_id, ...(topicId === null ? {} : { topicId }),
    text: message.content, source: "datenbank", format: "plain", record: false });
  if (!result.sent) throw new Error("Zustellung nicht bestätigt");
}

export function startMessageRecovery(options: MessageRecoveryOptions = {}): () => void {
  const queue = options.queue ?? getMessageQueue();
  setSupabaseOutageSource(() => !!queue.outage());
  const write = options.write ?? (async message => {
    const client = getSupabase();
    return client ? writeMessage(message, client, true) : false;
  });
  let stopped = false;
  let busy = false;
  let notifying = false;
  const publish = async () => {
    if (stopped || notifying) return;
    notifying = true;
    try {
      queue.announceNotices();
      for (let notice = queue.takeNotice(); notice; notice = queue.takeNotice()) {
        await (options.notify ?? notifyTelegram)(notice).catch(() => {
          console.warn("[Nachrichten] Störungsmeldung lokal sichtbar; Telegram-Zustellung unklar, kein doppelter Versand.");
        });
      }
    } finally { notifying = false; }
  };
  const wake = () => void publish().catch(() => console.warn("[Nachrichten] Störungsmeldung derzeit nicht lesbar."));
  queue.onNotices = wake;
  const tick = async () => {
    if (stopped || busy) return;
    busy = true;
    try { await publish(); if (queue.entries().length) await queue.drain(write); }
    catch { console.warn("[Nachrichten] Nachtragen fehlgeschlagen; nächster Versuch folgt."); }
    finally { busy = false; }
  };
  const every = options.every ?? ((ms, run) => { const timer = setInterval(run, ms); timer.unref(); return () => clearInterval(timer); });
  const stop = every(positiveSetting(process.env.TYBO_MESSAGE_RETRY_MS, 30_000), () => void tick());
  void tick();
  return () => { stopped = true; stop(); if (queue.onNotices === wake) queue.onNotices = undefined; };
}
