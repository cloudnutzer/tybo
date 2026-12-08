/** Übergaben sind neue Outbox-Meldungen, nie Eingaben oder verschobene Nachrichten. */
import { getTopicPurposesForChat } from "../agents/base";
import { checkOutboxTarget, defaultOutboxDeps, sendAndRecord, type OutboxDeps } from "./outbox";
import { findActiveTags } from "./tag-protocol";
import { topicPurpose } from "./topic-config";
import { getTopicName } from "./topic-names";
import { otherTopicPurposes, topicLabel, type TopicPurposeSources, type TopicPurposeTurn } from "./topic-purpose";

export const TOPIC_HANDOFF_TAG = /\[TOPIC_HANDOFF:([^|\]\r\n]*)\|([^\]]*)\]/g;
export const TOPIC_HANDOFF_MAX_CHARS = 2000;

export interface TopicHandoffDeps extends TopicPurposeSources {
  outbox(): OutboxDeps;
}
const defaults: TopicHandoffDeps = {
  topicPurposes: getTopicPurposesForChat,
  topicName: getTopicName,
  outbox: defaultOutboxDeps,
};

export async function finishTopicHandoff(
  turn: TopicPurposeTurn & { reply: string; noTelegram?: unknown },
  overrides: Partial<TopicHandoffDeps> = {},
): Promise<string> {
  const matches = findActiveTags(turn.reply, [TOPIC_HANDOFF_TAG]);
  if (!matches.length) return turn.reply;
  const deps = { ...defaults, ...overrides };
  const purposes = deps.topicPurposes(turn.chatId);
  // Ohne eigenen Zweck bleibt das bisherige Verhalten einschließlich Text erhalten.
  if (!/^-\d+$/.test(turn.chatId) || !Number.isSafeInteger(turn.topicId) || turn.topicId! <= 1
    || !topicPurpose(purposes[String(turn.topicId)])) return turn.reply;

  let reply = turn.reply;
  for (const match of [...matches].reverse()) reply = reply.slice(0, match.index) + reply.slice(match.index + match[0].length);
  const withNotice = (notice: string) => [reply.trim(), notice].filter(Boolean).join("\n\n");
  if (matches.length !== 1) return withNotice("Übergabe nicht gesendet: Bitte genau ein Ziel-Topic angeben.");
  const match = matches[0]!;
  const id = match[1]!.trim();
  const topicId = Number(id);
  const summary = match[2]!.trim();
  const target = otherTopicPurposes(purposes, turn.topicId!).find(entry => String(entry.topicId) === id);
  if (!target || !summary || summary.length > TOPIC_HANDOFF_MAX_CHARS || summary.includes("[")) {
    return withNotice("Übergabe nicht gesendet: Ziel oder Zusammenfassung ist ungültig. Das Ziel muss ein anderes genanntes Topic mit Zweck in derselben Gruppe sein.");
  }
  const label = await topicLabel(topicId, deps);
  const failed = () => withNotice(`Das Thema gehört in ${label}. Die Zustellung der Übergabe ist nicht bestätigt; bitte dort weiterschreiben.`);
  if (turn.noTelegram) return failed();
  try {
    const outbox = deps.outbox();
    const destination = { chatId: turn.chatId, topicId };
    if (checkOutboxTarget(destination, outbox)) return failed();
    const source = await topicLabel(turn.topicId!, deps);
    const result = await sendAndRecord({ ...destination, source: "topic-handoff", format: "plain", text: `Übergabe aus ${source}:\n\n${summary}` }, outbox);
    if (!result.sent) return failed();
    return withNotice(`Übergabe an ${label} gesendet.${result.recorded ? "" : " Die Meldung konnte im Web-Verlauf nicht gespeichert werden."}`);
  } catch {
    // Versand nicht wiederholen: Bei einem Netzfehler könnte die Meldung schon angekommen sein.
    return failed();
  }
}
