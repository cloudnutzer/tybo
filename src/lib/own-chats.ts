/** Eigene Chats für die Verlaufssuche (Issue #821), ausschließlich aus lokalen Positivlisten. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { dmChatId, isTelegramUserId, isWebConversationId, webConversationChatId } from "./channels";
import { optionalCredential } from "./credentials";

export interface OwnChatSources {
  root?: string;
  ownerId?: string;
  directChatId?: string;
}

function readList(file: string): unknown {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    // Fehlende oder kaputte Listen erweitern den Suchbereich niemals.
    return null;
  }
}

/** Bisherige Menge des Nachschlagens, ohne zusätzliche Aufrufe je Web-Gespräch. */
export function knownChatIds(sources: OwnChatSources = {}): string[] {
  const root = sources.root ?? process.env.GO_PROJECT_ROOT ?? process.cwd();
  const owner = sources.ownerId ?? optionalCredential("TELEGRAM_USER_ID");
  const ids = new Set<string>();
  if (isTelegramUserId(owner)) ids.add(owner.trim());
  ids.add(sources.directChatId ?? dmChatId());
  const topics = readList(join(root, "config", "topics.json"));
  if (topics && typeof topics === "object" && !Array.isArray(topics)) {
    for (const id of Object.keys(topics)) {
      if (/^-\d{1,20}$/.test(id)) ids.add(id);
    }
  }
  return [...ids];
}

/**
 * Für den Prompt zusätzlich die gespeicherten Web-Gespräche. Keine Suche nach
 * Chat-IDs in messages, Gästeablage oder Sprachagenten-Ablage. voice_call-Zeilen
 * innerhalb eigener Chats behandelt die Nachrichtensuche weiterhin wie bisher.
 */
export function ownChatIds(sources: OwnChatSources = {}): string[] {
  const root = sources.root ?? process.env.GO_PROJECT_ROOT ?? process.cwd();
  const ids = new Set(knownChatIds(sources));
  const conversations = readList(join(root, "data", "web", "conversations.json"));
  if (Array.isArray(conversations)) {
    for (const conversation of conversations) {
      if (conversation && isWebConversationId(conversation.id)) ids.add(webConversationChatId(conversation.id));
    }
  }
  return [...ids];
}

/** Unbekannte Gruppen und WhatsApp bleiben beim eigenen Chat, auch beim Besitzer. */
export function searchChatIds(chatId: string, ownIds: readonly string[]): string[] {
  return ownIds.includes(chatId) ? [...new Set(ownIds)] : [chatId];
}
