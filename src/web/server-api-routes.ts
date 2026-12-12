/** Geordnete Verteilung an vorhandene APIs nach der zentralen Anmeldung und Body-Prüfung. */
import { APPEARANCE_PATH, appearanceRoute, type AppearanceStore } from "./appearance";
import { AGENT_ADMIN_PATH, agentAdminMethods, AGENTS_TEXT } from "./agent-catalog";
import { DEFAULT_AGENT } from "./agents";
import { CALL_PROBE_PATH, CALL_VOICE_PROBE_PATH } from "./call-probe";
import { createCallProbeRoutes } from "./call-probe-routes";
import { createConversationMessageRoutes } from "./conversation-message-routes";
import { createConversationRoutes } from "./conversation-routes";
import { ENGINE_TEXT } from "./engines";
import { createFileRoutes } from "./file-routes";
import { FILES_PATH } from "./files";
import { INSTRUCTIONS_PATH, INSTRUCTIONS_TEXT } from "./instructions";
import { JOBS_API_TEXT } from "./jobs";
import { KEYS_TEXT } from "./keys";
import { OPENROUTER_KEY_TEXT } from "./openrouter-key";
import { REMINDERS_API_TEXT } from "./reminders";
import { json, messageSource, methodNotAllowed } from "./route-http";
import { ROUTINES_API_TEXT } from "./routines";
import { SETTINGS_TEXT } from "./settings";
import { SPEECH_TTS_PATH } from "./speech";
import { STATUS_TEXT } from "./status";
import { THREADS_API_TEXT } from "./threads";
import { createTopicRoutes, TELEGRAM_ACTIVITY_PATH, TELEGRAM_RIGHTS_PATH } from "./topic-routes";
import { createTtsRoutes } from "./tts-routes";
import { VOICES_PATH } from "./voice-clone";
import { createVoiceRoutes } from "./voice-routes";

import type { RouteRequest } from "./route-http";
import { ASK_PATH, type createAskRoute } from "./ask";
import type { ServerApis } from "./server-apis";
import { ATTACHMENT_PATH, KEY_PATH, PRESENCE_PATH } from "./server-http";
import type { createPushRoutes } from "./server-push";
import type { WebServerDeps } from "./server-types";

export interface ApiRoutesContext {
  askRoute: ReturnType<typeof createAskRoute>["handle"];
  apis: ServerApis;
  deps: Pick<WebServerDeps, "openrouterKey">;
  topicRoutes: Pick<ReturnType<typeof createTopicRoutes>, "activity">;
  voiceRoutes: Pick<ReturnType<typeof createVoiceRoutes>, "status" | "handle">;
  callProbeRoutes: ReturnType<typeof createCallProbeRoutes>;
  ttsRoutes: ReturnType<typeof createTtsRoutes>;
  pushRoutes: ReturnType<typeof createPushRoutes>["pushRoutes"];
  presenceRoute: ReturnType<typeof createPushRoutes>["presenceRoute"];
  messageRoutes: Pick<ReturnType<typeof createConversationMessageRoutes>, "commands">;
  fileRoutes: Pick<ReturnType<typeof createFileRoutes>, "downloadAttachment" | "downloadFile">;
  chatRoutes: Pick<ReturnType<typeof createConversationRoutes>, "handle">;
  /** Farbpalette des Nutzers (Issue #1055) */
  appearance: AppearanceStore;
}

export async function conversationRoutes({ req, path, method, body, auth, keepOpen, context }: RouteRequest & { path: string; context: ApiRoutesContext }): Promise<Response | null> {
  if (path === ASK_PATH) return context.askRoute({ req, method, body, auth, keepOpen });
  const { apis, deps, topicRoutes, voiceRoutes, callProbeRoutes, ttsRoutes, pushRoutes, presenceRoute,
    messageRoutes, fileRoutes, chatRoutes } = context;
  const { settingsApi, enginesApi, statusApi, pipelinesApi, jobsApi, routinesApi, threadsApi,
    remindersApi, keysApi, models, instructionsApi, agentsApi, currentAgents } = apis;
  if (path === TELEGRAM_ACTIVITY_PATH || path === TELEGRAM_RIGHTS_PATH) {
    return topicRoutes.activity({ req, path, method, auth, keepOpen });
  }
  if (path === APPEARANCE_PATH) return appearanceRoute({ method, body, store: context.appearance, log: () => {} });
  if (path === "/api/settings") {
    if (method !== "GET" && method !== "PATCH") return methodNotAllowed("GET, PATCH");
    if (!settingsApi) return json({ error: SETTINGS_TEXT.notConfigured }, 503);
    const result = method === "GET" ? await settingsApi.get() : await settingsApi.patch(body);
    return json(result.body, result.status);
  }
  if (path === "/api/voice") return voiceRoutes.status({ method });
  if (path === CALL_PROBE_PATH) return callProbeRoutes.probe({ method, keepOpen });
  if (path === CALL_VOICE_PROBE_PATH) return callProbeRoutes.voiceProbe({ method, keepOpen });
  if (path === SPEECH_TTS_PATH) return ttsRoutes.handle({ method, body, keepOpen });
  if (path === VOICES_PATH || path.startsWith(VOICES_PATH + "/")) {
    // Probe mit lokaler Klon-Engine dauert länger als Buns Ruhezeit
    keepOpen();
    const voiceResponse = await voiceRoutes.handle({ path, method });
    if (voiceResponse) return voiceResponse;
  }
  if (path === "/api/engines") {
    if (method !== "GET") return methodNotAllowed("GET");
    if (!enginesApi) return json({ error: ENGINE_TEXT.notConfigured }, 503);
    const result = await enginesApi.get();
    return json(result.body, result.status);
  }
  if (path === "/api/engines/openrouter") {
    if (method !== "GET") return methodNotAllowed("GET");
    if (!deps.openrouterKey) return json({ configured: false });
    try {
      return json(await deps.openrouterKey.read());
    } catch {
      // Auch ein unerwarteter Portfehler verrät weder Schlüssel noch rohe Netzfehler.
      return json({ configured: true, error: OPENROUTER_KEY_TEXT.unavailable });
    }
  }
  if (path === "/api/engines/reset") {
    if (method !== "POST") return methodNotAllowed("POST");
    if (!enginesApi) return json({ error: ENGINE_TEXT.notConfigured }, 503);
    const result = await enginesApi.reset(body);
    return json(result.body, result.status);
  }
  if (path === "/api/engines/check") {
    if (method !== "POST") return methodNotAllowed("POST");
    if (!enginesApi) return json({ error: ENGINE_TEXT.notConfigured }, 503);
    keepOpen();
    const result = await enginesApi.check();
    return json(result.body, result.status);
  }
  if (path === "/api/status") {
    if (method !== "GET") return methodNotAllowed("GET");
    if (!statusApi) return json({ error: STATUS_TEXT.notConfigured }, 503);
    const result = await statusApi.get();
    return json(result.body, result.status);
  }
  if (path === "/api/pipelines") {
    if (method !== "GET") return methodNotAllowed("GET");
    const result = await pipelinesApi.get();
    return json(result.body, result.status);
  }
  if (path === "/api/jobs") {
    if (method !== "GET") return methodNotAllowed("GET");
    if (!jobsApi) return json({ error: JOBS_API_TEXT.notConfigured }, 503);
    const result = await jobsApi.get();
    return json(result.body, result.status);
  }
  const jobRoute = /^\/api\/jobs\/([^/]+)\/([^/]+)$/.exec(path);
  if (jobRoute) {
    const action = jobRoute[2];
    const reading = action === "log" || action === "report";
    if (method !== (reading ? "GET" : "POST")) return methodNotAllowed(reading ? "GET" : "POST");
    if (!jobsApi) return json({ error: JOBS_API_TEXT.notConfigured }, 503);
    let id: string;
    try { id = decodeURIComponent(jobRoute[1]); }
    catch { return json({ error: JOBS_API_TEXT.invalid }, 400); }
    if (!reading) keepOpen();
    const result = reading ? await jobsApi.content(id, action, new URL(req.url).searchParams.get("run")) : await jobsApi.act(id, action, body);
    return json(result.body, result.status);
  }
  if (path === "/api/routines") {
    if (method !== "GET") return methodNotAllowed("GET");
    if (!routinesApi) return json({ error: ROUTINES_API_TEXT.notConfigured }, 503);
    const result = await routinesApi.get();
    return json(result.body, result.status);
  }
  // Verlauf einer Routine (Issue #285): GET /api/routines/<label>/runs
  const routineRuns = /^\/api\/routines\/([^/]+)\/runs$/.exec(path);
  if (routineRuns) {
    if (method !== "GET") return methodNotAllowed("GET");
    if (!routinesApi) return json({ error: ROUTINES_API_TEXT.notConfigured }, 503);
    let id: string;
    try {
      id = decodeURIComponent(routineRuns[1]);
    } catch {
      return json({ error: ROUTINES_API_TEXT.invalidId }, 400);
    }
    const result = await routinesApi.runs(id);
    return json(result.body, result.status);
  }
  // Pausieren, Fortsetzen, Jetzt testen (Issue #288): POST /api/routines/<label>/<aktion>
  const routineAct = /^\/api\/routines\/([^/]+)\/(pause|resume|run)$/.exec(path);
  if (routineAct) {
    if (method !== "POST") return methodNotAllowed("POST");
    if (!routinesApi) return json({ error: ROUTINES_API_TEXT.notConfigured }, 503);
    let id: string;
    try {
      id = decodeURIComponent(routineAct[1]);
    } catch {
      return json({ error: ROUTINES_API_TEXT.invalidId }, 400);
    }
    keepOpen();
    const result = await routinesApi.act(id, routineAct[2], body);
    return json(result.body, result.status);
  }
  // Offene Fäden (Issue #293): GET /api/threads[?alle=1], POST /api/threads/<id>/close
  if (path === "/api/threads") {
    if (method !== "GET") return methodNotAllowed("GET");
    if (!threadsApi) return json({ error: THREADS_API_TEXT.notConfigured }, 503);
    const result = await threadsApi.get(new URL(req.url).searchParams.get("alle") === "1");
    return json(result.body, result.status);
  }
  const threadClose = /^\/api\/threads\/([^/]+)\/close$/.exec(path);
  if (threadClose) {
    if (method !== "POST") return methodNotAllowed("POST");
    if (!threadsApi) return json({ error: THREADS_API_TEXT.notConfigured }, 503);
    const result = await threadsApi.close(threadClose[1], body);
    return json(result.body, result.status);
  }
  // Erinnerungen (Issue #323): GET /api/reminders, POST /api/reminders/<id>/cancel
  if (path === "/api/reminders") {
    if (method !== "GET") return methodNotAllowed("GET");
    if (!remindersApi) return json({ error: REMINDERS_API_TEXT.notConfigured }, 503);
    const result = await remindersApi.get();
    return json(result.body, result.status);
  }
  const reminderCancel = /^\/api\/reminders\/([^/]+)\/cancel$/.exec(path);
  if (reminderCancel) {
    if (method !== "POST") return methodNotAllowed("POST");
    if (!remindersApi) return json({ error: REMINDERS_API_TEXT.notConfigured }, 503);
    const result = await remindersApi.cancel(reminderCancel[1]);
    return json(result.body, result.status);
  }
  if (path === "/api/restart") {
    if (method !== "POST") return methodNotAllowed("POST");
    if (!statusApi) return json({ error: STATUS_TEXT.notConfigured }, 503);
    const result = await statusApi.restart();
    return json(result.body, result.status);
  }
  if (path === "/api/keys") {
    if (method !== "GET") return methodNotAllowed("GET");
    if (!keysApi) return json({ error: KEYS_TEXT.notConfigured }, 503);
    // Über den Tunnel nur lesen (Issue #99); pro Anfrage, nie global
    const result = await keysApi.list({ tunneled: auth.tunneled });
    return json(result.body, result.status);
  }
  const keyMatch = KEY_PATH.exec(path);
  if (keyMatch) {
    if (method !== "PUT" && method !== "DELETE") return methodNotAllowed("PUT, DELETE");
    if (!keysApi) return json({ error: KEYS_TEXT.notConfigured }, 503);
    // Name roh aus dem Pfad, ohne Dekodieren: %-Kodierungen fallen durch die Namensprüfung
    const request = { tunneled: auth.tunneled };
    const result =
      method === "PUT" ? await keysApi.put(keyMatch[1], body, request) : await keysApi.remove(keyMatch[1], request);
    return json(result.body, result.status);
  }
  if (path === "/api/push" || path.startsWith("/api/push/")) return pushRoutes(req, path, method, body, auth);
  if (path === PRESENCE_PATH) return presenceRoute(method, body, auth);
  if (path === "/api/commands") return messageRoutes.commands({ method, source: messageSource(auth) });
  if (path === "/api/models") {
    if (method !== "GET") return methodNotAllowed("GET");
    return json(await models.list());
  }
  const attachmentMatch = ATTACHMENT_PATH.exec(path);
  if (attachmentMatch) {
    const [, conversationId, uploadId] = attachmentMatch;
    // POST ohne ID beantwortet route() vor dem Lesen des Bodys
    if (uploadId === undefined) return methodNotAllowed("POST");
    if (method !== "GET") return methodNotAllowed("GET");
    return fileRoutes.downloadAttachment(conversationId, uploadId, new URL(req.url).searchParams.get("inline") === "1");
  }
  const fileMatch = FILES_PATH.exec(path);
  if (fileMatch) {
    if (method !== "GET") return methodNotAllowed("GET");
    return fileRoutes.downloadFile(fileMatch[1], new URL(req.url).searchParams.get("inline") === "1", req.headers.get("range"));
  }
  const instructionsMatch = INSTRUCTIONS_PATH.exec(path);
  if (instructionsMatch) {
    const last = !!instructionsMatch[2];
    const allow = last ? "DELETE" : "GET, POST, DELETE";
    if (!allow.split(", ").includes(method)) return methodNotAllowed(allow);
    if (!instructionsApi) return json({ error: INSTRUCTIONS_TEXT.notConfigured }, 503);
    const result = await instructionsApi.handle(instructionsMatch[1], last, method, body);
    return json(result.body, result.status);
  }
  const adminMatch = AGENT_ADMIN_PATH.exec(path);
  if (adminMatch) {
    const action = adminMatch[2];
    const allow = agentAdminMethods(action);
    if (!allow.split(", ").includes(method)) return methodNotAllowed(allow);
    if (!agentsApi) return json({ error: AGENTS_TEXT.notConfigured }, 503);
    const result = await agentsApi.handle(adminMatch[1], action, method, body);
    return json(result.body, result.status);
  }
  if (path === "/api/agents") {
    if (method !== "GET" && method !== "POST") return methodNotAllowed("GET, POST");
    if (method === "POST") {
      if (!agentsApi) return json({ error: AGENTS_TEXT.notConfigured }, 503);
      const result = await agentsApi.create(body);
      return json(result.body, result.status);
    }
    // Mit Katalog: erweiterte Liste (Issue #50), agents und defaultAgent wie bisher
    if (agentsApi) {
      const result = await agentsApi.list();
      return json(result.body, result.status);
    }
    const agents = currentAgents();
    return json({ agents, defaultAgent: agents.some(a => a.name === DEFAULT_AGENT) ? DEFAULT_AGENT : agents[0]?.name ?? null });
  }
  return chatRoutes.handle({ req, path, method, body, auth, keepOpen });
}
