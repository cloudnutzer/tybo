/** Gemeinsame Gruppenauflösung für Bot, Einrichtung und Hintergrund-Jobs. */

import { readFileSync } from "node:fs";
import { join } from "node:path";

const GROUP_ID_PATTERN = /^-\d{1,20}$/;

/**
 * Forum-Gruppe: TELEGRAM_GROUP_ID, sonst die erste Chat-ID aus
 * config/topics.json, die mit "-" beginnt; sonst null (nur Direktchat).
 */
export function resolveGroupId(env: Record<string, string | undefined>, configuredChatIds: string[]): string | null {
  const fromEnv = env.TELEGRAM_GROUP_ID?.trim();
  if (fromEnv && GROUP_ID_PATTERN.test(fromEnv)) return fromEnv;
  return configuredChatIds.find(id => GROUP_ID_PATTERN.test(id)) ?? null;
}

/** Chat-IDs aus <root>/config/topics.json (ohne "*"), mit festem Projektordner. */
export function topicChatIds(root: string): string[] {
  try {
    const config = JSON.parse(readFileSync(join(root, "config", "topics.json"), "utf8"));
    return config && typeof config === "object" ? Object.keys(config).filter(id => id !== "*") : [];
  } catch {
    return [];
  }
}
