/** Echter Inbox-Port: gemeinsame Ausführungssperre, bestätigte Supabase-Zeile und Telegram-Spiegel. */
import { isExecutionActive, isIntakeClosed, reserveExecution } from "../lib/execution-context";
import { getSupabase } from "../lib/supabase";
import { insertRow, messageExists, type InsertClient } from "../lib/store/supabase/messages";
import type { Message } from "../lib/store/types";
import {
  attachmentMirrorPlan,
  conversationSessionKey,
  mirrorChunks,
  mirrorsToTelegram,
  resolveTelegramTarget,
  webChatId,
  type TelegramChatDeps,
} from "./bot-turn";
import type { InboxEntry } from "./inbox-store";
import type { InboxStoragePort } from "./inbox-storage";
import { parseTelegramConversationId } from "./telegram";
import type { UploadStore } from "./uploads";

export interface BotInboxDeps extends Pick<
  TelegramChatDeps,
  "userId" | "groupId" | "agentForTopic" | "sendPlain" | "sendFile"
> {
  uploads: Pick<UploadStore, "read">;
  client?: () => InsertClient | null;
}
export function inboxMemoryMessage(
  entry: InboxEntry,
  deps: Pick<BotInboxDeps, "userId" | "groupId" | "agentForTopic">,
): Message {
  const target = parseTelegramConversationId(entry.conversation.id)
    ? resolveTelegramTarget(entry.conversation.id, deps)
    : null;
  if (parseTelegramConversationId(entry.conversation.id) && !target) throw new Error("Inbox-Ziel fehlt");
  return {
    chat_id: target?.chatId ?? webChatId(entry.conversation.id),
    role: "user",
    content:
      entry.content ?? [entry.text, ...entry.attachments.map((a) => `[Datei: ${a.name}]`)].filter(Boolean).join("\n"),
    created_at: entry.publishedAt ?? entry.receivedAt,
    metadata: {
      ...entry.metadata,
      msgId: entry.id,
      channel: "web",
      webText: entry.text,
      attachments: entry.metadata?.attachments ?? entry.attachments,
      inbox: true,
      fileOnly: entry.fileOnly,
      ...(target?.topicId ? { topicId: target.topicId } : {}),
      source: entry.source,
      ...(entry.source === "terminal" ? { via: "terminal" } : {}),
    },
  };
}
export function createBotInbox(deps: BotInboxDeps): InboxStoragePort {
  const transferring = new Map<string, Promise<boolean>>();
  return {
    closing: isIntakeClosed,
    busy: (id) => {
      const key = conversationSessionKey(id, deps);
      return !key || isExecutionActive(key);
    },
    reserve(id, agent) {
      const key = conversationSessionKey(id, deps);
      if (!key || isIntakeClosed()) return null;
      const reservation = reserveExecution(key, agent);
      return reservation ? { value: reservation, release: () => reservation.release() } : null;
    },
    transfer(entry) {
      const previous = transferring.get(entry.id);
      if (previous) return previous;
      const work = (async () => {
        const client = (deps.client ?? getSupabase)();
        if (!client) return false;
        const message = inboxMemoryMessage(entry, deps);
        const exists = await messageExists(message, client);
        if (exists === null) return false;
        if (exists) return true;
        // Kein save(): dessen begrenzte Nachtragsschlange beweist keine entfernte Zeile.
        // Kein Edge-Rückfall: eine unklare Zustellung wird erst beim nächsten Versuch geprüft.
        return (await insertRow(message, client)) === true;
      })();
      transferring.set(entry.id, work);
      void work
        .finally(() => {
          if (transferring.get(entry.id) === work) transferring.delete(entry.id);
        })
        .catch(() => {});
      return work;
    },
    async mirror(entry) {
      const target = resolveTelegramTarget(entry.conversation.id, deps);
      if (!target || !mirrorsToTelegram(target.chatId)) return;
      if (!entry.attachments.length) {
        for (const text of mirrorChunks(entry.text, entry.source))
          await deps.sendPlain(target.chatId, text, target.topicId);
        return;
      }
      const plan = attachmentMirrorPlan(entry.text, entry.source, entry.attachments);
      for (let i = 0; i < entry.attachments.length; i++) {
        const item = plan.files[i];
        if (item.as === "note") {
          await deps.sendPlain(target.chatId, item.caption, target.topicId);
          continue;
        }
        if (!deps.sendFile) throw new Error("Telegram-Dateiversand fehlt");
        const file = await deps.uploads.read(entry.conversation.id, entry.attachments[i].id);
        await deps.sendFile(
          target.chatId,
          { bytes: file.bytes, name: file.attachment.name, mime: file.attachment.mime },
          { as: item.as, caption: item.caption, threadId: target.topicId },
        );
      }
      for (const text of plan.textChunks) await deps.sendPlain(target.chatId, text, target.topicId);
    },
  };
}
