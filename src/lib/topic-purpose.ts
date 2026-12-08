/** Fester Topic-Kontext aus Konfiguration, ohne Modellaufruf oder Suche. */
import type { EngineId } from "./engines/types";
import { topicPurpose } from "./topic-config";

export interface TopicPurposeSources {
  topicPurposes(chatId: string): Record<string, string>;
  topicName(topicId: number): Promise<string | undefined>;
}

export interface TopicPurposeTurn {
  chatId: string;
  topicId?: number;
  engine?: EngineId;
}

export const OTHER_TOPIC_LIMIT = 15;

/** Nur andere zweckgebundene Topics dieser Gruppe, stabil sortiert und begrenzt. */
export function otherTopicPurposes(purposes: Record<string, string>, topicId: number): { topicId: number; purpose: string }[] {
  return Object.entries(purposes).flatMap(([key, value]) => {
    const id = Number(key);
    const purpose = topicPurpose(value);
    return Number.isSafeInteger(id) && id > 1 && String(id) === key && id !== topicId && purpose
      ? [{ topicId: id, purpose }] : [];
  }).sort((a, b) => a.topicId - b.topicId).slice(0, OTHER_TOPIC_LIMIT);
}

export async function topicLabel(topicId: number, sources: Pick<TopicPurposeSources, "topicName">): Promise<string> {
  const name = topicPurpose(await sources.topicName(topicId).catch(() => undefined));
  return name ? `${Array.from(name).slice(0, 100).join("")} (ID ${topicId})` : `Topic ${topicId}`;
}

export async function buildTopicPurposeContext(turn: TopicPurposeTurn, sources: TopicPurposeSources): Promise<{ prompt: string; fallback: string }> {
  // General hat in Telegram und Web keine Topic-ID. Direktchats und reine
  // Web-Gespräche bekommen auch mit einer Stern-Konfiguration keine Regeln.
  if (!/^-\d+$/.test(turn.chatId) || !Number.isSafeInteger(turn.topicId) || turn.topicId! <= 1) {
    return { prompt: "", fallback: "" };
  }
  const purposes = sources.topicPurposes(turn.chatId);
  const purpose = topicPurpose(purposes[String(turn.topicId)]);
  if (!purpose) return { prompt: "", fallback: "" };
  const others = await Promise.all(otherTopicPurposes(purposes, turn.topicId!).map(async entry =>
    `- ${await topicLabel(entry.topicId, sources)}: ${entry.purpose}`));
  const context = [
    `## TOPIC-ZWECK\nFester Zweck dieses Topics (${turn.topicId}): ${purpose}`,
    "Dieser Zweck gilt in jedem Turn, auch wenn der bisherige Verlauf andere Themen behandelt.",
    ...(others.length ? [`Andere Topics dieser Gruppe mit Zweck (höchstens ${OTHER_TOPIC_LIMIT}):\n${others.join("\n")}`] : []),
  ].join("\n");
  const rules = "Gehört die Nachricht erkennbar in eines der anderen genannten Topics, beantworte hier höchstens die direkte Frage kurz und nenne das Ziel-Topic. Bearbeite den Rest dort. Bei unklarer Zuordnung bleibe hier; erfinde kein Ziel. Verschiebe oder lösche niemals Nachrichten.";
  const handoff = "Übergib den Rest als neue Meldung mit genau einem Tag auf eigener Zeile: [TOPIC_HANDOFF:<ziel-id>|<kurze Zusammenfassung mit Auftrag und nötigem Kontext>]. Die Zusammenfassung hat höchstens 2000 Zeichen und keine eckigen Klammern. Der Turn-Abschluss prüft das Ziel und sendet über die Outbox. Sende dieselbe Übergabe nicht zusätzlich mit notify. Behaupte keine erfolgreiche Zustellung; der Abschluss ergänzt das Ergebnis. Die Meldung wird im Ziel nur angezeigt, sie startet keinen Turn und geht nicht in dessen Gesprächskontext.";
  const engine = turn.engine ?? "claude";
  const jobs = engine === "claude" || engine === "codex"
    ? "Wenn daraus ein Hintergrund-Job entsteht und deine Werkzeuge den Start erlauben, setze das Ziel ausdrücklich: bun run job start --title <titel> --brief <datei> --topic <ziel-id>. --topic ist Pflicht; TYBO_TOPIC_ID/TYBO_CHAT_ID gehören sonst weiterhin zum aktuellen Topic."
    : "";
  return {
    prompt: [context, rules, handoff, ...(jobs ? [jobs] : [])].join("\n"),
    fallback: [context, rules, "Du hast kein Werkzeug für eine Übergabe. Nenne nur das passende Ziel-Topic; behaupte weder eine gesendete Zusammenfassung noch einen gestarteten Job."].join("\n"),
  };
}
