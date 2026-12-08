/** Browser-Sitzungen verwalten, ohne interne Token-Prüfwerte auszuliefern. */
import type { SessionStore } from "./auth";
import type { CallManager } from "./call";
import type { ChatHub } from "./chat";
import type { PresenceTracker } from "./presence";
import { decodeSegment, json, methodNotAllowed, type RequestAuth } from "./route-http";
import { sessionCookie } from "./server-http";

export async function sessionRoutes({ path, method, auth, sessions, hubs, presence, callManager, secure }: {
  path: string;
  method: string;
  auth: RequestAuth;
  sessions: Pick<SessionStore, "list" | "revokeId">;
  hubs: Pick<ChatHub, "closeSession">[];
  presence: Pick<PresenceTracker, "clearSession">;
  callManager: Pick<CallManager, "endSession"> | null;
  secure: boolean;
}): Promise<Response | null> {
  const match = /^\/api\/sessions\/([^/]+)$/.exec(path);
  if (path !== "/api/sessions" && !match) return null;
  if (auth.source !== "web") return json({ error: "Nur mit Browser-Sitzung" }, 403);
  if (!auth.isAuthorized()) return json({ error: "Nicht angemeldet" }, 401);
  if (!match) return method === "GET" ? json({ sessions: sessions.list(auth.session) }) : methodNotAllowed("GET");
  if (method !== "DELETE") return methodNotAllowed("DELETE");
  const id = decodeSegment(match[1]);
  const hash = id ? await sessions.revokeId(id) : null;
  if (!hash) return json({ error: "Sitzung nicht gefunden oder geschützte Demo-Sitzung" }, 404);
  for (const hub of hubs) hub.closeSession(hash);
  callManager?.endSession(hash);
  presence.clearSession(hash);
  const loggedOut = hash === auth.session;
  return json({ ok: true, loggedOut }, 200, loggedOut ? { "Set-Cookie": sessionCookie("", 0, secure) } : {});
}
