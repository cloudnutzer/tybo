/** Gemeinsames Format für config/topics.json: alter Agentenname oder Agent mit Zweck. */
export interface TopicConfig {
  agent: string;
  purpose?: string;
}

export type TopicEntry = string | TopicConfig;
export type TopicMap = Record<string, Record<string, TopicEntry>>;
export const TOPIC_PURPOSE_MAX_CHARS = 200;

/** Konfigurationstext bleibt eine kurze Zeile, auch mit Steuerzeichen oder Unicode-Leerraum. */
export function topicPurpose(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  return Array.from(value.replace(/[\s\x00-\x1f\x7f]+/g, " ").trim())
    .slice(0, TOPIC_PURPOSE_MAX_CHARS).join("").trim() || undefined;
}

export function normalizeTopicEntry(value: unknown): TopicConfig | undefined {
  if (typeof value === "string") return value ? { agent: value } : undefined;
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const { agent, purpose } = value as Record<string, unknown>;
  if (typeof agent !== "string" || !agent) return undefined;
  const clean = topicPurpose(purpose);
  return { agent, ...(clean ? { purpose: clean } : {}) };
}

/** Chat-Eintrag ersetzt den ganzen Eintrag unter „*“, einschließlich seines Zwecks. */
export function topicConfigsForChat(map: TopicMap, chatId: string): Record<string, TopicConfig> {
  const result: Record<string, TopicConfig> = {};
  for (const [key, value] of Object.entries({ ...map["*"], ...map[chatId] })) {
    const entry = normalizeTopicEntry(value);
    if (entry) result[key] = entry;
  }
  return result;
}

/** Agentenwechsel erhalten den vollständigen vorhandenen Objekt-Eintrag. */
export function replaceTopicAgent(value: unknown, agent: string): TopicEntry {
  return value && typeof value === "object" && !Array.isArray(value)
    ? { ...value, agent } : agent;
}
