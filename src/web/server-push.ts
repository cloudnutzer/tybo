/** Push-Aufbau, späte Antwortbenachrichtigung und Routen für Push und Anwesenheit. */
import type { MessageSource } from "./chat";
import { parsePresenceReport, PresenceTracker } from "./presence";
import { createPushApi, PUSH_TEXT } from "./push-api";
import { PushSubscriptionStore } from "./push-store";
import { createPushNotifier, type PushNotifier } from "./push-triggers";
import { errorName, json, methodNotAllowed, type RequestAuth } from "./route-http";
import { DEFAULT_DATA_DIR } from "./store";

import { PUSH_DEVICE_PATH } from "./server-http";
import type { WebServerDeps } from "./server-types";

export interface ServerPushState { notifier: PushNotifier | null }

export function createReplyNotifier({ state, log }: { state: ServerPushState; log: (message: string) => void }) {
  return (event: { conversationId: string; text: string; agent?: string; source: MessageSource }) => {
    if (state.notifier) void state.notifier.reply({ conversationId: event.conversationId, text: event.text, agent: event.agent, origin: event.source })
      .catch(e => log(`Antwort-Push fehlgeschlagen (${errorName(e)})`));
  };
}

export async function createServerPush({ deps, state, presence, conversationTitleFor, now, log }: {
  deps: Pick<WebServerDeps, "push" | "dataDir" | "now">;
  state: ServerPushState;
  presence: Pick<PresenceTracker, "isVisible">;
  conversationTitleFor: (id: string) => Promise<string>;
  now: () => number;
  log: (message: string) => void;
}) {
  // Web Push (Issue #225): Abos pro Gerät neben den Gesprächen
  let pushApi: ReturnType<typeof createPushApi> | null = null;
  if (deps.push) {
    const pushStore = new PushSubscriptionStore({
      file: deps.push.file ?? PushSubscriptionStore.fileIn(deps.dataDir ?? DEFAULT_DATA_DIR),
      now: deps.now,
      telegram: deps.push.telegram,
    });
    await pushStore.load();
    const api = createPushApi(pushStore, deps.push, log);
    pushApi = api;
    state.notifier = createPushNotifier({
      devices: () => pushStore.list(),
      send: (device, message, options) => api.send(device, message, options),
      isVisible: id => presence.isVisible(id),
      title: id => conversationTitleFor(id),
      now,
      log,
    });
  }
  return pushApi;
}

export function createPushRoutes({ pushApi, presence }: {
  pushApi: ReturnType<typeof createPushApi> | null;
  presence: Pick<PresenceTracker, "report">;
}) {
  /**
   * Web Push (Issue #225): nur für den Browser, nicht für den Terminal-Zugang
   * (der hat weder Service Worker noch Origin-Prüfung). Schreiben braucht wie
   * überall Sitzung und passenden Origin, über den Tunnel den Access-Nachweis.
   */
  async function pushRoutes(req: Request, path: string, method: string, body: string, auth: RequestAuth): Promise<Response> {
    if (auth.source !== "web") return json({ error: "Nur im Browser" }, 403);
    if (path === "/api/push") {
      if (method !== "GET") return methodNotAllowed("GET");
      if (!pushApi) return json({ available: false, reason: PUSH_TEXT.notConfigured, devices: [] });
      const result = pushApi.get();
      return json(result.body, result.status);
    }
    if (path === "/api/push/subscriptions") {
      if (method !== "POST") return methodNotAllowed("POST");
      if (!pushApi) return json({ error: PUSH_TEXT.notConfigured }, 503);
      const result = await pushApi.subscribe(body, req.headers.get("user-agent"));
      return json(result.body, result.status);
    }
    if (path === "/api/push/test") {
      if (method !== "POST") return methodNotAllowed("POST");
      if (!pushApi) return json({ error: PUSH_TEXT.notConfigured }, 503);
      const result = await pushApi.test(body);
      return json(result.body, result.status);
    }
    const device = PUSH_DEVICE_PATH.exec(path);
    if (device) {
      if (method !== "PATCH" && method !== "DELETE") return methodNotAllowed("PATCH, DELETE");
      if (!pushApi) return json({ error: PUSH_TEXT.notConfigured }, 503);
      const result = method === "PATCH" ? await pushApi.rename(device[1], body) : await pushApi.remove(device[1]);
      return json(result.body, result.status);
    }
    return json({ error: "Nicht gefunden" }, 404);
  }

  /**
   * POST /api/presence (Issue #226): Anwesenheit eines Tabs, nur aus dem
   * Browser. Anmeldung und Origin prüft route() wie bei jedem Schreiben.
   * Auch eine verspätete Meldung ergibt 204, sie ändert nur nichts.
   */
  function presenceRoute(method: string, body: string, auth: RequestAuth): Response {
    if (auth.source !== "web") return json({ error: "Nur im Browser" }, 403);
    if (method !== "POST") return methodNotAllowed("POST");
    const report = parsePresenceReport(body);
    if (!report) return json({ error: "Ungültige Anfrage" }, 400);
    presence.report(report, { session: auth.session, isAuthorized: () => auth.isAuthorized() });
    return new Response(null, { status: 204 });
  }

  return { pushRoutes, presenceRoute };
}
