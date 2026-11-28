/** Token-Namen aus der mitgelieferten Namensliste, ohne weitere Abhängigkeiten. */
import { AGENT_NAMES } from "./names";

/** Agent, der ohne eigenes Token über den Haupt-Bot spricht; nicht in AGENT_TOKEN_MAP */
export const MAIN_BOT_AGENT = "general";

/** Name der Variable mit dem Bot-Token eines Agenten, auch für eigene und General */
export function agentTokenEnvName(agentId: string): string {
  return "TELEGRAM_BOT_TOKEN_" + agentId.toUpperCase().replaceAll("-", "_");
}

/**
 * Token-Variablen der mitgelieferten Agenten ohne General, in AGENT_NAMES-Reihenfolge.
 * Telegram-Identitäten, Statusseite und Schlüssel-Katalog nutzen dieselbe Quelle.
 * TELEGRAM_BOT_TOKEN_GENERAL und Tokens eigener Agenten liefert agentTokenEnvName.
 */
export const AGENT_TOKEN_MAP: Readonly<Record<string, string>> = Object.freeze(
  Object.fromEntries(AGENT_NAMES.filter(name => name !== MAIN_BOT_AGENT).map(name => [name, agentTokenEnvName(name)])),
);
