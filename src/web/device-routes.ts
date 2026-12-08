/** Geräte-Bearer, Geräteverwaltung und gemeinsamer Abbau ihrer Live-Verbindungen. */
import type { LoginLimiter } from "./auth";
import type { CallManager } from "./call";
import type { ChatHub } from "./chat";
import type { parseBearer } from "./cli-token";
import { DEVICE_TOKEN_PREFIX, deviceSession, isDeviceId, normalizeAppName, type DeviceStore } from "./devices";
import type { PresenceTracker } from "./presence";
import { decodeSegment, json, methodNotAllowed, parseObject, type RequestAuth } from "./route-http";

interface DeviceConnections {
  hubs: Pick<ChatHub, "closeSession">[];
  presence: Pick<PresenceTracker, "clearSession">;
  callManager: Pick<CallManager, "endSession"> | null;
}

/** Auch kaputte Werte mit Gerätepräfix zählen; niemals auf Cookie oder Demo zurückfallen. */
export async function authenticateDeviceBearer({ authorization, bearer, devices, limiter, limiterKey, who, log }: {
  authorization: string | null;
  bearer: ReturnType<typeof parseBearer>;
  devices: Pick<DeviceStore, "authenticate">;
  limiter: Pick<LoginLimiter, "isBlocked" | "recordFailure">;
  limiterKey: string;
  who: string;
  log: (message: string) => void;
}): Promise<string | Response | null> {
  if (bearer === null || !(authorization ?? "").replace(/^Bearer[ \t]+/i, "").startsWith(DEVICE_TOKEN_PREFIX)) return null;
  if (limiter.isBlocked(limiterKey)) {
    log(`Geräte-Anmeldung gesperrt für ${who} (zu viele Fehlversuche)`);
    return json({ error: "Zu viele Fehlversuche, bitte später erneut versuchen" }, 429, { "Retry-After": "900" });
  }
  const deviceId = bearer.token?.startsWith(DEVICE_TOKEN_PREFIX) ? await devices.authenticate(bearer.token) : null;
  if (!deviceId) {
    limiter.recordFailure(limiterKey);
    log(`Geräte-Anmeldung abgelehnt von ${who}`);
    return json({ error: "Nicht angemeldet" }, 401);
  }
  return deviceId;
}

export function closeDeviceConnections({ id, hubs, presence, callManager }: DeviceConnections & { id: string }): void {
  const session = deviceSession(id);
  for (const hub of hubs) hub.closeSession(session);
  callManager?.endSession(session);
  presence.clearSession(session);
}

export async function deviceRoutes({ path, method, body, auth, deviceId, devices, hubs, presence, callManager }: DeviceConnections & {
  path: string;
  method: string;
  body: string;
  auth: RequestAuth;
  deviceId: string | null;
  devices: Pick<DeviceStore, "list" | "create" | "revoke">;
}): Promise<Response | null> {
  if (path === "/api/devices") {
    if (auth.source !== "web") return json({ error: "Nur mit Browser-Sitzung" }, 403);
    if (!auth.isAuthorized()) return json({ error: "Nicht angemeldet" }, 401);
    if (method === "GET") return json({ devices: devices.list() });
    if (method !== "POST") return methodNotAllowed("GET, POST");
    const input = parseObject(body);
    const name = normalizeAppName(input?.name);
    if (!name || !input || Object.keys(input).some(key => key !== "name")) {
      return json({ error: "Name muss 1 bis 40 Zeichen enthalten, ohne Steuer- oder Formatzeichen" }, 400);
    }
    const device = await devices.create(name);
    return device ? json(device, 201) : json({ error: "Höchstens 20 gekoppelte Apps. Bitte zuerst eine App widerrufen." }, 409);
  }
  const devicePath = /^\/api\/devices\/([^/]+)$/.exec(path);
  if (!devicePath) return null;
  const id = decodeSegment(devicePath[1]);
  if (auth.source !== "web" && !(auth.source === "device" && id === deviceId)) {
    return json({ error: "Nur mit Browser-Sitzung oder für das eigene Gerät" }, 403);
  }
  if (!auth.isAuthorized()) return json({ error: "Nicht angemeldet" }, 401);
  if (method !== "DELETE") return methodNotAllowed("DELETE");
  if (!id || !isDeviceId(id) || !await devices.revoke(id)) return json({ error: "Gerät nicht gefunden" }, 404);
  closeDeviceConnections({ id, hubs, presence, callManager });
  return json({ ok: true });
}
