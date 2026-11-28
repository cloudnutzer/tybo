/** Nachrichtendekoration sowie gemeinsame Listen- und Titelabfragen für Server-Adapter. */
import type { ApiMessage } from "./chat";
import type { EngineConversation } from "./engines";
import { outboxFileAvailable } from "./files";
import { errorName } from "./route-http";
import { ConversationStore } from "./store";
import { parseTelegramConversationId, type TelegramConversationList } from "./telegram";
import { UploadStore } from "./uploads";

import type { ChoicePort } from "./choices";
import type { FilesDeps } from "./files";
import type { TelegramSource } from "./telegram";

export function createServerConversations({ deps, store, log }: {
  deps: {
    files?: Pick<FilesDeps, "dir">;
    uploads?: Pick<UploadStore, "find" | "conversationDir">;
    choices?: Pick<ChoicePort, "view">;
    telegram?: Pick<TelegramSource, "listConversations" | "getConversation">;
  };
  store: Pick<ConversationStore, "getConversation" | "listConversations">;
  log: (message: string) => void;
}) {
  /**
   * Rückfrage einer Nachricht (Issue #115): choiceId wird durch choice mit dem
   * Zustand aus dem Register ersetzt, aus Sicht genau dieses Gesprächs. Ohne
   * Port fällt choiceId weg; wirft, wenn das Register nicht lesbar ist. Dann
   * behalten Verlauf und SSE nur choiceId, und der Browser holt den Stand
   * über die Stand-Abfrage nach.
   */
  async function decorateMessage(conversationId: string, message: ApiMessage): Promise<ApiMessage> {
    const { choiceId, ...rest } = message;
    delete rest.choice;
    // Nur die Antwort ergänzen: Der Verlauf bleibt auch nach Ablauf der Datei erhalten.
    if (rest.file && deps.files && !(await outboxFileAvailable(deps.files.dir, rest.file))) {
      rest.file = { ...rest.file, expired: true };
    }
    const uploads = deps.uploads;
    if (rest.attachments && uploads) {
      rest.attachments = await Promise.all(rest.attachments.map(async attachment => {
        const meta = await uploads.find(conversationId, attachment.id);
        const dir = meta && await uploads.conversationDir(conversationId);
        const available = meta && dir && await outboxFileAvailable(dir, { ...meta, name: UploadStore.storedName(meta) });
        return available ? attachment : { ...attachment, expired: true };
      }));
    }
    if (!choiceId || !deps.choices) return rest;
    return { ...rest, choice: await deps.choices.view(choiceId, conversationId) };
  }
  /**
   * Verlauf: alle Nachrichten ergänzen. Ist eine Rückfrage nicht lesbar, bleibt
   * nur ihre Kennung (choiceId, ohne choice): der Browser behält den bisherigen
   * Stand und fragt ihn nach, bis das Register wieder lesbar ist.
   */
  async function decorateAll<T extends ApiMessage>(conversationId: string, messages: T[]): Promise<ApiMessage[]> {
    let failed = false;
    const out = await Promise.all(
      messages.map(m =>
        decorateMessage(conversationId, m).catch(() => {
          failed = true;
          const rest = { ...m };
          delete rest.choice;
          return rest;
        })
      )
    );
    if (failed) log(`Rückfragen im Verlauf von ${conversationId} nicht lesbar`);
    return out;
  }
  /** Fehler der Quelle ergeben leere Listen und eine Log-Zeile, keinen 500 */
  async function listTelegram(): Promise<TelegramConversationList> {
    if (!deps.telegram) return { dm: null, topics: [] };
    try {
      return await deps.telegram.listConversations();
    } catch (e) {
      log(`Telegram-Gespräche nicht lesbar (${errorName(e)})`);
      return { dm: null, topics: [] };
    }
  }

  /**
   * Titel eines Gesprächs für Benachrichtigungen (Issue #226), Jobs, Pipelines
   * und Fäden; leer, wenn unbekannt. Bei Telegram ohne die letzte Aktivität
   * (Issue #738): Der Titel steht in Dateien, die Aktivität käme aus der
   * Datenbank. Die Jobs-Ansicht fragt je Job einen Titel, und der Browser lädt
   * sie bei jeder neuen Telegram-Nachricht neu; mit der ganzen Liste waren das
   * je Job zwei Datenbankabfragen, bei 21 Jobs 42 je Nachricht und offenem Tab.
   */
  async function conversationTitleFor(id: string): Promise<string> {
    if (parseTelegramConversationId(id)) {
      if (!deps.telegram) return "";
      try {
        return (await deps.telegram.getConversation(id, { activity: false }))?.title ?? "";
      } catch (e) {
        log(`Telegram-Gespräch nicht lesbar (${errorName(e)})`);
        return "";
      }
    }
    return (await store.getConversation(id))?.title ?? "";
  }

  /** Alle Gespräche der WebUI mit Namen, für die Motor-Ausnahmen (Issue #126) */
  async function engineConversations(): Promise<EngineConversation[]> {
    const telegram = await listTelegram();
    const out: EngineConversation[] = [];
    if (telegram.dm) out.push({ id: telegram.dm.id, title: telegram.dm.title });
    for (const t of telegram.topics) out.push({ id: t.id, title: t.title });
    for (const c of await store.listConversations()) out.push({ id: c.id, title: c.title });
    return out;
  }

  return { decorateMessage, decorateAll, listTelegram, conversationTitleFor, engineConversations };
}
