/** Herkunft der optionalen Suche über eigene Chats, ohne weitere Datenbankabfrage. */
import type { Message } from "./store/types";

/** Alte Bedeutungstreffer kennen kein Topic. Fehlend ist nicht gleich General. */
function hitTopic(hit: Message): number | null | undefined {
  const raw = hit.topic_id !== undefined ? hit.topic_id : hit.metadata ? hit.metadata.topicId ?? null : undefined;
  if (raw == null) return raw;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

export interface SearchOriginSources {
  topicName(topicId: number): Promise<string | undefined>;
}

/** Nur mit eigener Liste kennzeichnen; Gespräch ist Chat plus Topic des Turns. */
export async function searchHitOrigin(hit: Message, turn: { chatId: string; topicId?: number }, chatIds: string[] | undefined, sources: SearchOriginSources): Promise<string> {
  if (!chatIds) return "";
  const topic = hitTopic(hit);
  if (hit.chat_id === turn.chatId && (topic === undefined || topic === (turn.topicId ?? null))) return "";
  if (hit.chat_id.startsWith("web:")) return "aus einem Web-Gespräch";
  if (!hit.chat_id.startsWith("-")) return "aus dem Direktchat";
  if (topic === null) return "aus der Gruppe, General";
  if (topic === undefined) return "aus der Gruppe, Topic unbekannt";
  // Der Namensspeicher ist nur nach Topic-Nummer geschlüsselt. Bei mehreren
  // Gruppen wäre ein Name womöglich falsch, deshalb dann nur die Nummer.
  const singleGroup = chatIds.filter(id => id.startsWith("-")).length === 1;
  const name = singleGroup ? await sources.topicName(topic).catch(() => undefined) : undefined;
  const label = typeof name === "string" ? name.replace(/[\r\n\[\]]/g, " ").trim().slice(0, 100) : "";
  return `aus der Gruppe, Topic ${label || topic}`;
}
