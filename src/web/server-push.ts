/** Push-Aufbau, späte Antwortbenachrichtigung und Routen für Push und Anwesenheit. */
import type { MessageSource } from "./chat";
import { createApnsApi } from "./apns-api";
import { ApnsStore } from "./apns-store";
import type { DeviceStore } from "./devices";
import { parsePresenceReport, PresenceTracker } from "./presence";
import { createPushApi, PUSH_TEXT } from "./push-api";
import { PushSubscriptionStore } from "./push-store";
import { createPushNotifier, type PushNotifier } from "./push-triggers";
import { errorName, json, methodNotAllowed, type RequestAuth } from "./route-http";
import { DEFAULT_DATA_DIR } from "./store";

import { PUSH_DEVICE_PATH } from "./server-http";
import type { WebServerDeps } from "./server-types";

export interface ServerPushState { notifier: PushNotifier | null; close?: () => void }

export function createReplyNotifier({ state, log }: { state: ServerPushState; log: (message: string) => void }) {
  return (event: { conversationId: string; text: string; agent?: string; source: MessageSource }) => {
    if (state.notifier) void state.notifier.reply({ conversationId: event.conversationId, text: event.text, agent: event.agent, origin: event.source })
      .catch(e => log(`Antwort-Push fehlgeschlagen (${errorName(e)})`));
  };
}

export async function createServerPush({ deps, devices, state, presence, conversationTitleFor, now, log }: {
  deps: Pick<WebServerDeps, "push" | "apns" | "dataDir" | "now" | "telegramConfigured">;
  devices: Pick<DeviceStore, "has" | "onRevoke">;
  state: ServerPushState;
  presence: Pick<PresenceTracker, "isVisible">;
  conversationTitleFor: (id: string) => Promise<string>;
  now: () => number;
  log: (message: string) => void;
}) {
  // Web Push (Issue #225): Abos pro Gerät neben den Gesprächen
  let pushApi: ReturnType<typeof createPushApi> | null = null;
  let pushStore: PushSubscriptionStore | null = null;
  const apnsStore = new ApnsStore({ file: ApnsStore.fileIn(deps.dataDir ?? DEFAULT_DATA_DIR),
    hasDevice: id => devices.has(id), now, telegram: deps.telegramConfigured ?? deps.push?.telegram });
  await apnsStore.load();
  const apnsApi = createApnsApi(apnsStore, deps.apns, log);
  const unsubscribe = devices.onRevoke(id => apnsStore.remove(id));
  state.close = () => { unsubscribe(); deps.apns?.close(); };
  if (deps.push) {
    pushStore = new PushSubscriptionStore({
      file: deps.push.file ?? PushSubscriptionStore.fileIn(deps.dataDir ?? DEFAULT_DATA_DIR),
      now: deps.now,
      telegram: deps.push.telegram,
    });
    await pushStore.load();
    const api = createPushApi(pushStore, deps.push, log);
    pushApi = api;
  }
  if (pushApi || deps.apns) {
    state.notifier = createPushNotifier({
      devices: () => [...(pushStore?.list() ?? []), ...(deps.apns ? apnsStore.list() : [])],
      send: (device, message, options) => device.kind === "apns" ? apnsApi.send(device, message) : pushApi!.send(device, message, options),
      isVisible: id => presence.isVisible(id),
      title: id => conversationTitleFor(id),
      now,
      log,
    });
  }
  return { pushApi, apnsApi };
}

export function createPushRoutes({ pushApi, apnsApi, presence }: {
  pushApi: ReturnType<typeof createPushApi> | null;
  apnsApi: ReturnType<typeof createApnsApi>;
  presence: Pick<PresenceTracker, "report">;
}) {
  /**
   * Web Push (Issue #225): nur für den Browser, nicht für den Terminal-Zugang
   * (der hat weder Service Worker noch Origin-Prüfung). Schreiben braucht wie
   * überall Sitzung und passenden Origin, über den Tunnel den Access-Nachweis.
   */
  async function pushRoutes(req: Request, path: string, method: string, body: string, auth: RequestAuth): Promise<Response> {
    if (path === "/api/push/apns") {
      if (auth.source !== "device") return json({ error: "Nur mit Gerätetoken" }, 403);
      if (!auth.isAuthorized()) return json({ error: "Nicht angemeldet" }, 401);
      const id = auth.session.slice("device:".length);
      if (method !== "POST" && method !== "DELETE") return methodNotAllowed("POST, DELETE");
      const result = method === "POST" ? await apnsApi.subscribe(id, body) : await apnsApi.remove(id);
      return json(result.body, result.status);
    }
    if (auth.source !== "web") return json({ error: "Nur im Browser" }, 403);
    if (path === "/api/push") {
      if (method !== "GET") return methodNotAllowed("GET");
      if (!pushApi) return json({ available: false, reason: PUSH_TEXT.notConfigured, devices: apnsApi.list() });
      const result = pushApi.get();
      const data = result.body as { devices: unknown[] };
      return json({ ...data, devices: [...data.devices, ...apnsApi.list()] }, result.status);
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
      if (apnsApi.has(device[1])) {
        const result = method === "PATCH" ? await apnsApi.update(device[1], body) : await apnsApi.remove(device[1]);
        return json(result.body, result.status);
      }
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
