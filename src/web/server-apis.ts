/** Aufbau der vorhandenen Einstellungs- und Verwaltungs-APIs mit aktuellen Gesprächsabfragen. */
import { createAgentsApi } from "./agent-catalog";
import { agentList, FALLBACK_AGENT_NAMES, type AgentInfo } from "./agents";
import { ChatHub } from "./chat";
import { createEnginesApi, type EngineConversation } from "./engines";
import { createInstructionsApi } from "./instructions";
import { createJobsApi } from "./jobs";
import { createKeysApi } from "./keys";
import { createModelCatalog } from "./models";
import { createPipelinesApi } from "./pipelines";
import { createRemindersApi } from "./reminders";
import { createRoutinesApi } from "./routines";
import { createSettingsApi } from "./settings";
import { createStatusApi } from "./status";
import { createThreadsApi } from "./threads";

import type { WebServerDeps } from "./server-types";

export function createServerApis({ deps, log, conversationTitleFor, engineConversations, hubFor }: {
  deps: Pick<WebServerDeps, "agentCatalog" | "agents" | "settings" | "onSettingsSaved" | "models" |
    "opencodeModels" | "agyModels" | "instructions" | "status" | "jobs" | "pipelines" | "routines" | "threads" |
    "reminders" | "engines" | "resetConversation" | "keys">;
  log: (message: string) => void;
  conversationTitleFor: (id: string) => Promise<string>;
  engineConversations: () => Promise<EngineConversation[]>;
  hubFor: (id: string) => Pick<ChatHub, "exclusive">;
}) {
  const catalog = deps.agentCatalog;
  const agentSource = deps.agents ?? (catalog ? () => catalog.list().map(a => ({ name: a.name })) : FALLBACK_AGENT_NAMES.map(name => ({ name })));
  const currentAgents = (): AgentInfo[] => agentList(typeof agentSource === "function" ? agentSource() : agentSource);
  // Wie ein Set, aber bei jeder Abfrage aktuell
  const agentNames = { has: (name: string) => currentAgents().some(a => a.name === name) };
  const settingsApi = deps.settings ? createSettingsApi(deps.settings, log, undefined, deps.onSettingsSaved) : null;
  const models = deps.models ?? createModelCatalog({ log, agy: deps.agyModels, ...(deps.opencodeModels ? { opencode: deps.opencodeModels } : {}) });
  const agentsApi = catalog ? createAgentsApi({ port: catalog, settingsApi, settingsPort: deps.settings, log }) : null;
  const instructionsApi = deps.instructions ? createInstructionsApi(deps.instructions, agentNames, log) : null;
  const statusApi = deps.status ? createStatusApi(deps.status, log) : null;
  const jobsApi = deps.jobs ? createJobsApi(deps.jobs, id => conversationTitleFor(id)) : null;
  const pipelinesApi = createPipelinesApi(deps.pipelines, id => conversationTitleFor(id));
  const routinesApi = deps.routines ? createRoutinesApi(deps.routines, log) : null;
  // Fäden (Issue #293): Anzeigename des Gesprächs wie bei Benachrichtigungen
  const threadsApi = deps.threads ? createThreadsApi(deps.threads, log, id => conversationTitleFor(id)) : null;
  const remindersApi = deps.reminders ? createRemindersApi(deps.reminders, log) : null;
  // „Auf Standard" (Issue #126): bei Gesprächen der WebUI wie /motor standard unter der Sperre des Gesprächs
  const enginesApi = deps.engines
    ? createEnginesApi(
        deps.engines,
        {
          conversations: () => engineConversations(),
          resetConversation: deps.resetConversation
            ? async (id, options) => {
                const reset = deps.resetConversation!;
                const result = await hubFor(id).exclusive(id, () => reset(id, options));
                if (result.status !== "done") return result.status;
                if (result.value.status === "busy") return "busy";
                // Kein Session-Schlüssel ermittelbar: beweist nicht, dass keine Antwort läuft, nichts schreiben
                if (result.value.status === "unavailable") return "unavailable";
                return "done";
              }
            : undefined,
        },
        log
      )
    : null;
  // Nie mit unlocked: Sperren aufheben darf nur der Einrichtungsmodus (M8) intern
  const keysApi = deps.keys ? createKeysApi(deps.keys, log) : null;
  return { currentAgents, agentNames, settingsApi, models, agentsApi, instructionsApi, statusApi,
    jobsApi, pipelinesApi, routinesApi, threadsApi, remindersApi, enginesApi, keysApi };
}
export type ServerApis = ReturnType<typeof createServerApis>;
