/**
 * Vorlage für einen eingebauten Agenten, nur für Beiträge zum Projekt.
 *
 * Eigene Agenten legt man ohne Code an: WebUI, Einstellungen, Reiter Agenten,
 * „Neuer Agent“, oder Abschnitt custom in config/agents.json. Anleitung:
 * docs/erweiterungen.md, „Eigenen Agenten anlegen“ (#eigenen-agenten-anlegen).
 * Änderungen an versionierten Dateien sperren das Update über den Installer
 * (Update-Sperre). Diese Vorlage ist nicht registriert und wird nirgends geladen.
 *
 * Für einen neuen mitgelieferten Agenten alle Stellen zusammen bearbeiten:
 * 1. Datei kopieren, etwa nach src/agents/travel.ts, und Namen, Denkweise,
 *    Ton und Prompt-Abschnitte anpassen. Modell wie bei General beibehalten.
 * 2. Die Kennung in AGENT_NAMES (src/agents/names.ts) eintragen.
 * 3. In src/agents/catalog.ts eine Kurzbeschreibung in BUILTIN_AGENTS und
 *    einen Lader in BUILTIN_LOADERS ergänzen. CONSULTED_BY ist nach Ziel
 *    geordnet: beim neuen Agenten seine erlaubten Fragesteller eintragen
 *    (General); bei bestehenden Zielen den neuen Agenten als Fragesteller,
 *    soweit gewollt. Ohne diesen Eintrag darf niemand den neuen Agenten fragen.
 *    Die Board-Reihenfolge steht in BUILTIN_BOARD_ORDER, Critic zuletzt.
 * 4. In .env.example TELEGRAM_BOT_TOKEN_<KENNUNG> mit leerem Beispiel ergänzen.
 *    agentTokenEnvName in src/agents/token-names.ts schreibt die Kennung groß und
 *    ersetzt Bindestriche durch Unterstriche.
 * 5. In src/web/public/style.css die Agentenfarbe für hell, dunkel und den
 *    Systemmodus sowie die Zuordnung über [data-agent="<kennung>"] ergänzen.
 *    In src/web/agents.ts ACRONYMS prüfen: nur Abkürzungen brauchen einen Eintrag.
 *    Für die Demo in src/web/demo.ts DEMO_BUILTIN_DESCRIPTIONS ergänzen.
 * 6. Feste Erwartungen ergänzen: tests/agent-prompts.test.ts (Kennungen,
 *    Anzeigename, Denkweise, Board), tests/telegram-identities.test.ts
 *    (Token-Name, Reihenfolge, Beschreibung im Schlüssel-Katalog),
 *    tests/agent-consult.test.ts (Konsultationsmatrix),
 *    tests/prompt-builder.test.ts (Ziele und Löschen aller anderen Agenten),
 *    tests/agent-catalog.test.ts (Bestand nach Änderungen) und
 *    tests/agent-catalog-wiring.test.ts (Board-Reihenfolge).
 *    tests/web-app-agents-manage.test.ts nennt den festen Bestand der Demo;
 *    scripts/web-browser-check.ts prüft Agentenzahlen in den Abschnitten
 *    Einstellungen und Agentenverwaltung. Diese Erwartungen mitführen.
 * 7. Optional einem Telegram-Topic zuordnen (config/topics.json, /topics).
 *    Typprüfung und betroffene Tests ausführen, vor der Übernahme muss die
 *    vollständige Prüfung bun run check grün sein.
 *
 * Automatisch aus AGENT_NAMES abgeleitet, hier keine zweite Liste pflegen:
 * FALLBACK_AGENT_NAMES in src/web/agents.ts, AGENT_TOKEN_MAP in src/agents/token-names.ts
 * (weiter exportiert von src/channels/telegram/identities.ts), die Token-Namen
 * in src/web/status.ts und src/web/key-catalog.ts. AGENTS in src/agents/index.ts
 * folgt BUILTIN_AGENTS. Neue Aliasse bei Bedarf in src/agents/names.ts ergänzen.
 *
 * Prompts sind englisch, geantwortet wird in der Sprache des Nutzers. Der
 * Basis-Teil (BASE_CONTEXT) steht genau einmal vorn. Wen der Agent fragen
 * darf, hängt der Prompt-Builder aus dem Katalog an; eine feste Liste anderer
 * Agenten gehört nicht in den Prompt.
 *
 * Denkweisen der mitgelieferten Agenten (Feld reasoning, nur Anzeige):
 * ReAct (suchen und prüfen in Runden), CoT (Schritt für Schritt rechnen),
 * ToT (mehrere Wege vergleichen), RoT (Entwurf, Kritik, Überarbeitung),
 * devils-advocate (Gegenposition, Pre-Mortem), adaptive (je nach Anfrage).
 */

import type { AgentConfig } from "./types";
import { BASE_CONTEXT } from "./prompt-parts";

const role = `## ROLE: EXAMPLE AGENT
State in two or three sentences what this agent is for and which requests
it takes. List typical requests:
- First kind of request
- Second kind of request`;

const method = `## HOW YOU WORK
Describe the steps this agent follows, for example:
1. Find out what exactly is asked.
2. Gather what is needed.
3. Answer and say how certain you are.`;

const output = `## SHAPE OF THE ANSWER
Describe how a short and a long answer should look.`;

const limits = `## LIMITS
- Add the rules this agent must never break.
- Respond in the language the user uses.`;

const example: AgentConfig = {
  name: "Example Agent",
  model: "claude-opus-5-5",
  reasoning: "CoT",
  // allowedTools: ["Read", "WebSearch"], // nur diese Werkzeuge; ohne Liste darf der Agent alles
  personality: "short description of the tone",
  systemPrompt: [BASE_CONTEXT, role, method, output, limits].join("\n\n") + "\n",
};

export default example;
