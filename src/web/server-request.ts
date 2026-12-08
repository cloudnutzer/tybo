/** Zentraler Anfrageweg: Host, Access, Origin, Anmeldung und geordnete Rohdaten- und API-Einstiege. */
import { ACCESS_JWT_HEADER, type AccessResult } from "./access";
import {
  hashToken,
  isAllowedHost,
  isPublicHost,
  isPublicOrigin,
  isRemoteRequest,
  isSameOrigin,
  requestOrigin,
} from "./auth";
import { BRAND_SCRIPT_PATH, brandScriptResponse } from "./brand-asset";
import { CALL_PATH, CALL_TEXT, type CallManager, type CallSocketData } from "./call";
import { ChatHub } from "./chat";
import { parseBearer } from "./cli-token";
import { loginRoute } from "./login-route";
import { sessionRoutes } from "./session-routes";
import { deviceSession } from "./devices";
import { DEMO_HOST } from "./server-http";
import { authenticateDeviceBearer, closeDeviceConnections, deviceRoutes } from "./device-routes";
import type { WebConfig } from "./config";
import { createFileRoutes } from "./file-routes";
import { INBOX_PATH, type createInboxRoute } from "./inbox";
import { ASK_PATH } from "./ask";
import { MANIFEST_PATH, manifestResponse, SHARE_TARGET_PATH } from "./manifest";
import { PresenceTracker } from "./presence";
import {
  BodyTooLarge,
  decodeSegment,
  discardBody,
  json,
  methodNotAllowed,
  readLimitedText,
  tooLarge,
  type RequestAuth,
} from "./route-http";
import { SPEECH_PATH } from "./speech";
import { createSpeechRoutes } from "./speech-routes";
import { UI_VERSION_PATH } from "./ui-version";
import { VOICE_AGENT_ADMIN_PATH, VOICE_AGENTS_PAGE } from "./voice-agent-admin";
import {
  VOICE_AGENT_API_PATH,
  VOICE_AGENT_PAGE_PATH,
  VOICE_AGENT_SDK_PATH,
  VOICE_AGENT_SESSION_TEXT,
} from "./voice-agent-page";
import { createVoiceAgentRoutes } from "./voice-agent-routes";
import { matchWizardPath } from "./voice-agent-wizard";
import { VOICES_PATH } from "./voice-clone";
import { createVoiceRoutes } from "./voice-routes";
import { createVoiceWizardRoutes } from "./voice-wizard-routes";

import type { ServerAccess } from "./server-access";
import { conversationRoutes, type ApiRoutesContext } from "./server-api-routes";
import {
  ACCESS_DENIED_TEXT,
  ATTACHMENT_PATH,
  COOKIE_NAME,
  LOGIN_REQUIRED_HTML,
  MAX_BODY_BYTES,
  MAX_MESSAGE_BODY_BYTES,
  PUBLIC_ASSETS,
  readCookie,
  redirect,
  serveFile,
  sessionCookie,
  text,
  UPGRADED,
  WRITE_METHODS,
} from "./server-http";
import type { WebServerDeps } from "./server-types";

export interface ServerRequestContext {
  config: WebConfig;
  deps: Pick<WebServerDeps, "voiceAgentSessions" | "voiceAgentSdkScript" | "demo" | "review" | "demoApns" | "notifyLoginLock">;
  accessState: ServerAccess;
  callManager: Pick<CallManager, "endSession"> | null;
  hubs: Pick<ChatHub, "closeSession">[];
  presence: Pick<PresenceTracker, "clearSession">;
  publicDir: string;
  uiVersion: string;
  fileRoutes: Pick<ReturnType<typeof createFileRoutes>, "uploadAttachment">;
  inboxRoute: ReturnType<typeof createInboxRoute>;
  speechRoutes: Pick<ReturnType<typeof createSpeechRoutes>, "status" | "upload">;
  voiceRoutes: Pick<ReturnType<typeof createVoiceRoutes>, "create">;
  voiceWizardRoutes: ReturnType<typeof createVoiceWizardRoutes>;
  voiceAgentRoutes: ReturnType<typeof createVoiceAgentRoutes>;
  apiRoutes: ApiRoutesContext;
  log: (message: string) => void;
}

export async function route({ req, peerIp, keepOpen, upgrade, context }: {
  req: Request;
  peerIp: string;
  keepOpen: () => void;
  upgrade: (data: CallSocketData) => boolean;
  context: ServerRequestContext;
}): Promise<Response | typeof UPGRADED> {
  const { config, deps, accessState, callManager, hubs, presence, publicDir, uiVersion,
    fileRoutes, speechRoutes, voiceRoutes, voiceWizardRoutes, voiceAgentRoutes, apiRoutes, log } = context;
  const { remote, hostCheck, accessVerifier, logAccess, sessions, devices, demoToken, limiter } = accessState;
  const url = new URL(req.url);
  const path = url.pathname;
  const method = req.method.toUpperCase();
  const rejectInbox = async (res: Response) => {
    if (path === INBOX_PATH) await discardBody(req);
    return res;
  };

  // Getunnelt (Issue #98, Tailscale seit #231): nur der öffentliche Host, nur
  // der öffentliche Origin; sonst alles wie im Heimnetz
  const origin = requestOrigin(req, peerIp, config.publicOrigin, remote ?? "cloudflare");
  const publicOrigin = origin.tunneled ? config.publicOrigin! : null;
  const hostOk = publicOrigin
    ? isPublicHost(req.headers.get("host"), publicOrigin)
    : isAllowedHost(req.headers.get("host"), hostCheck);
  if (!hostOk) return rejectInbox(text("Misdirected Request", 421));
  // Für Log und Login-Bremse; getunnelte Besucher zählen getrennt von lokalen Adressen
  const who = origin.via === "tailscale" ? `${origin.clientIp} (Tailscale)` : origin.tunneled ? `${origin.clientIp} (Tunnel)` : origin.clientIp;
  const limiterKey = origin.tunneled ? `tunnel:${origin.clientIp}` : origin.clientIp;

  // Access-Nachweis (Issue #99) vor Anmeldung, Body und Routing: gilt für
  // Login, statische Dateien, Downloads, Uploads und Live-Verbindungen.
  // Über Tailscale gibt es kein Access; dort schützen Tailnet und Passwort
  if (origin.tunneled && origin.via === "cloudflare" && !deps.review) {
    const access: AccessResult = accessVerifier
      ? await accessVerifier.verify(req.headers.get(ACCESS_JWT_HEADER))
      : { ok: false, reason: "nicht-eingerichtet" };
    logAccess(who, access);
    if (!access.ok) {
      // Der feste AccessReason enthält keine Zugangsdaten oder Teile des Nachweises.
      return rejectInbox(path === "/api" || path.startsWith("/api/")
        ? json({ error: ACCESS_DENIED_TEXT, reason: access.reason }, 403)
        : text(ACCESS_DENIED_TEXT, 403));
    }
  }

  // Teilen-Ziel (Issue #229): den POST fängt sonst der Service Worker ab.
  // Kommt er doch an (Worker noch nicht aktiv), wird nichts gelesen, nichts
  // gespeichert und ohne Origin- und Login-Prüfung auf die Startseite
  // umgeleitet; hinter dem Tunnel gilt der Access-Nachweis oben trotzdem.
  if (path === SHARE_TARGET_PATH && method === "POST") {
    await discardBody(req);
    return new Response(null, { status: 303, headers: { Location: "/" } });
  }

  const cookieToken = readCookie(req, COOKIE_NAME);
  // Terminal (Issue #59): Schlüssel nur über eine echt lokale Verbindung
  // (Loopback, nicht getunnelt, Entscheidung 0014); die Adresse kommt
  // aus der Verbindung (peerIp), nie aus Kopfzeilen
  const bearer = parseBearer(req.headers.get("authorization"));
  const terminal = accessState.cliToken;
  const viaTerminal = bearer?.token != null && origin.local && !!terminal?.matches(bearer.token);
  // Die Werkzeug-Anmeldung darf mit falschem Schlüssel nie auf Cookie oder Passwort zurückfallen.
  if (path === "/api/login" && bearer !== null && !viaTerminal) {
    limiter.recordFailure(limiterKey);
    log(`Werkzeug-Anmeldung abgelehnt von ${who}`);
    return rejectInbox(json({ error: "Nicht angemeldet" }, 401));
  }
  const deviceId = await authenticateDeviceBearer({ authorization: req.headers.get("authorization"), bearer, devices, limiter, limiterKey, who, log });
  if (deviceId instanceof Response) return rejectInbox(deviceId);
  // Auch fehlerhafte Bearer-Kopfzeilen („Bearer", „Bearer a b") enden hier mit 401, nicht erst an der Origin-Prüfung
  if (bearer !== null && !deviceId && !viaTerminal && !sessions.isValid(cookieToken)) {
    log(`Terminal-Anmeldung abgelehnt von ${who}`);
    return rejectInbox(json({ error: "Nicht angemeldet" }, 401));
  }
  // Native Kurzbefehle ohne Anmeldung erhalten auch ohne Browser-Origin eindeutig 401.
  if (path === ASK_PATH && !deviceId && !viaTerminal && !sessions.isValid(cookieToken) && !(demoToken && origin.local)) {
    await discardBody(req);
    return json({ error: "Nicht angemeldet" }, 401);
  }
  // Keine Browser-Anfrage: Origin nur mit gültigem Schlüssel entbehrlich
  const originOk = publicOrigin ? isPublicOrigin(req, publicOrigin) : isSameOrigin(req);
  if (WRITE_METHODS.has(method) && !viaTerminal && !deviceId && !originOk) return rejectInbox(json({ error: "Fremder Origin" }, 403));

  // Die Demo-Session ist ein lokales Sonderrecht und gilt nie über den Tunnel
  // oder eine andere Weiterleitung (Tailscale, Issue #231)
  const token = demoToken && origin.local && !sessions.isValid(cookieToken) ? demoToken : cookieToken;
  const loggedIn = !!deviceId || viaTerminal || sessions.isValid(token);
  const auth: RequestAuth = deviceId
    ? { session: deviceSession(deviceId), isAuthorized: () => devices.has(deviceId), source: "device", tunneled: true }
    : viaTerminal
    ? { session: terminal!.sessionId, isAuthorized: () => terminal!.isActive(), source: "terminal", tunneled: false }
    : {
        session: token ? hashToken(token) : "",
        isAuthorized: () => sessions.isValid(token),
        source: "web",
        // Auch weitergeleitet ohne passende öffentliche Adresse (Issue #231)
        tunneled: isRemoteRequest(req, peerIp, origin),
      };

  if (path === INBOX_PATH) {
    // Eine angemeldete Wiederholung wartet auf die erste Annahme, gegebenenfalls noch während deren Upload.
    if (loggedIn) keepOpen();
    return context.inboxRoute(req, auth);
  }

  // Telefonhörer (Issue #257): WebSocket-Upgrade nur angemeldet, nur im Browser
  // und mit passendem Origin. Der Handshake ist ein GET, die Origin-Prüfung
  // für schreibende Methoden oben träfe ihn nicht, deshalb hier ausdrücklich.
  if (path === CALL_PATH) {
    await discardBody(req);
    if (method !== "GET") return methodNotAllowed("GET");
    if (!loggedIn) return json({ error: "Nicht angemeldet" }, 401);
    if (auth.source !== "web") return json({ error: CALL_TEXT.browserOnly }, 403);
    if (!originOk) return json({ error: "Fremder Origin" }, 403);
    if (!callManager) return json({ error: CALL_TEXT.notConfigured }, 503);
    if ((req.headers.get("upgrade") ?? "").toLowerCase() !== "websocket") return json({ error: CALL_TEXT.upgradeRequired }, 426);
    if (upgrade({ session: auth.session, isAuthorized: () => auth.isAuthorized() })) return UPGRADED;
    return json({ error: CALL_TEXT.upgradeRequired }, 400);
  }

  // Upload (Issue #72): Rohdaten mit eigener Grenze, erst nach Anmeldung und
  // Prüfung des Gesprächs gelesen; alle anderen Grenzen bleiben
  const upload = method === "POST" ? ATTACHMENT_PATH.exec(path) : null;
  if (upload && upload[2] === undefined) {
    if (!loggedIn) {
      await discardBody(req);
      return json({ error: "Nicht angemeldet" }, 401);
    }
    return fileRoutes.uploadAttachment(req, upload[1]);
  }

  // Sprechmodus (Issue #249, #250): Rohdaten mit eigener Grenze, vor dem allgemeinen Text-Body-Leser
  const speech = SPEECH_PATH.exec(path);
  if (speech) {
    if (!loggedIn) {
      await discardBody(req);
      return json({ error: "Nicht angemeldet" }, 401);
    }
    // Beschäftigt-Abfrage des Sprechmodus (Issue #250): nur lesend
    if (method === "GET") {
      await discardBody(req);
      return speechRoutes.status({ id: speech[1] });
    }
    if (method !== "POST") {
      await discardBody(req);
      return methodNotAllowed("GET, POST");
    }
    return speechRoutes.upload({ req, id: speech[1], auth, keepOpen });
  }

  // Eigene Stimme (Issue #253): Aufnahme als Rohdaten mit eigener Grenze, vor dem allgemeinen Text-Body-Leser
  if (path === VOICES_PATH && method === "POST") {
    if (!loggedIn) {
      await discardBody(req);
      return json({ error: "Nicht angemeldet" }, 401);
    }
    return voiceRoutes.create({ req, params: url.searchParams, auth });
  }

  // Anhänge des Wizards (Issue #514): Rohdaten mit eigener Grenze, vor dem allgemeinen Text-Body-Leser
  const wizardUpload = method === "POST" ? matchWizardPath(path) : null;
  if (wizardUpload?.action === "anhaenge" && wizardUpload.datei === undefined) {
    if (!loggedIn) {
      await discardBody(req);
      return json({ error: "Nicht angemeldet" }, 401);
    }
    return voiceWizardRoutes.upload({ req, segment: wizardUpload.segment, auth });
  }

  // Jeden Body vor dem Routing lesen, damit das Limit überall gilt, mit und ohne Content-Length
  const isNewMessage = method === "POST" && /^\/api\/conversations\/[^/]+\/messages$/.test(path);
  let body: string;
  try {
    body = await readLimitedText(req, isNewMessage ? MAX_MESSAGE_BODY_BYTES : MAX_BODY_BYTES);
  } catch (e) {
    if (e instanceof BodyTooLarge) return tooLarge();
    throw e;
  }

  if (path === "/api/login") return loginRoute({ method, body, limiter, limiterKey, who, origin, password: config.password, sessions, log, viaTerminal, notifyLoginLock: deps.notifyLoginLock });

  if (path === BRAND_SCRIPT_PATH && (method === "GET" || method === "HEAD")) return brandScriptResponse();
  if (path === MANIFEST_PATH && (method === "GET" || method === "HEAD")) return manifestResponse();
  const publicAsset = PUBLIC_ASSETS[path];
  if (publicAsset && (method === "GET" || method === "HEAD")) {
    if (path === "/login" && loggedIn) return redirect("/");
    return (await serveFile(publicDir, `/${publicAsset}`, uiVersion)) ?? text("Nicht gefunden", 404);
  }

  if (path === "/api" || path.startsWith("/api/")) {
    if (!loggedIn) return json({ error: "Nicht angemeldet" }, 401);
    if (path === "/api/demo/apns" && deps.demo && !deps.review && config.host === DEMO_HOST && deps.demoApns) {
      if (method !== "GET") return methodNotAllowed("GET");
      return json({ messages: deps.demoApns() });
    }
    if (path === "/api/me") {
      if (method !== "GET") return json({ error: "Methode nicht erlaubt" }, 405, { Allow: "GET" });
      return json({ authenticated: true });
    }
    const deviceResponse = await deviceRoutes({ path, method, body, auth, deviceId, devices, hubs, presence, callManager });
    if (deviceResponse) return deviceResponse;
    const sessionResponse = await sessionRoutes({ path, method, auth, sessions, hubs, presence, callManager, secure: origin.tunneled });
    if (sessionResponse) return sessionResponse;
    // Oberflächen-Version (Issue #111): nur die Prüfsumme, nach Access-Nachweis und Anmeldung
    if (path === UI_VERSION_PATH) {
      if (method !== "GET") return methodNotAllowed("GET");
      return json({ version: uiVersion || null });
    }
    if (path === "/api/logout") {
      if (method !== "POST") return json({ error: "Methode nicht erlaubt" }, 405, { Allow: "POST" });
      if (auth.source === "device") return json({ error: "Gerätetoken mit DELETE /api/devices/<eigene id> widerrufen" }, 403);
      // Die Demo-Session bleibt, sonst wäre die Demo nach einem Klick weg
      if (token !== demoToken) {
        await sessions.revoke(token);
        if (token) for (const h of hubs) h.closeSession(hashToken(token));
        // Abmelden beendet laufende Telefonhörer-Gespräche dieser Sitzung (Issue #257)
        if (token) callManager?.endSession(hashToken(token));
        if (token) presence.clearSession(hashToken(token));
      }
      return json({ ok: true }, 200, { "Set-Cookie": sessionCookie("", 0, origin.tunneled) });
    }
    if (path === "/api/logout-all") {
      if (method !== "POST") return methodNotAllowed("POST");
      if (auth.source === "device") return json({ error: "Nur mit Browser-Sitzung oder lokalem Terminal-Schlüssel" }, 403);
      if (!auth.isAuthorized()) return json({ error: "Nicht angemeldet" }, 401);
      let options: unknown;
      try { options = body ? JSON.parse(body) : {}; }
      catch { return json({ error: "Ungültige Anfrage" }, 400); }
      if (!options || typeof options !== "object" || Array.isArray(options)
        || Object.keys(options).some(key => key !== "keepCurrent")
        || ("keepCurrent" in options && typeof options.keepCurrent !== "boolean")) {
        return json({ error: "Ungültige Anfrage" }, 400);
      }
      const keepCurrent = !("keepCurrent" in options) || options.keepCurrent !== false;
      const keep = demoToken ? [demoToken] : [];
      if (keepCurrent && !viaTerminal && token) keep.push(token);
      const revoked = await sessions.revokeAll(keep);
      for (const hash of revoked) {
        for (const h of hubs) h.closeSession(hash);
        callManager?.endSession(hash);
        presence.clearSession(hash);
      }
      const revokedDevices = await devices.revokeAll();
      for (const id of revokedDevices) {
        closeDeviceConnections({ id, hubs, presence, callManager });
      }
      const loggedOut = !viaTerminal && !sessions.isValid(token);
      return json({ ok: true, revoked: revoked.length, revokedDevices: revokedDevices.length, loggedOut }, 200,
        loggedOut ? { "Set-Cookie": sessionCookie("", 0, origin.tunneled) } : {});
    }
    const wizard = matchWizardPath(path);
    if (wizard) return voiceWizardRoutes.handle({ match: wizard, method, body, auth, keepOpen });
    const voiceAgentAdmin = VOICE_AGENT_ADMIN_PATH.exec(path);
    if (voiceAgentAdmin) return voiceAgentRoutes.admin({ rawKennung: voiceAgentAdmin[1], action: voiceAgentAdmin[2] ?? "", method, body, auth, params: url.searchParams, keepOpen });
    const voiceAgentApi = VOICE_AGENT_API_PATH.exec(path);
    if (voiceAgentApi) return voiceAgentRoutes.session({ rawKennung: voiceAgentApi[1], sub: voiceAgentApi[2] ?? "", method, body, auth, keepOpen });
    const chatResponse = await conversationRoutes({ req, path, method, body, auth, keepOpen, context: apiRoutes });
    if (chatResponse) return chatResponse;
    return json({ error: "Nicht gefunden" }, 404);
  }

  // Gesprächsseite (Issue #494): nur angemeldet, ohne Login 401 statt Umleitung
  const voiceAgentPage = VOICE_AGENT_PAGE_PATH.exec(path);
  if (voiceAgentPage) {
    if (method !== "GET" && method !== "HEAD") return text("Methode nicht erlaubt", 405);
    if (!loggedIn) return new Response(LOGIN_REQUIRED_HTML, { status: 401, headers: { "Content-Type": "text/html; charset=utf-8" } });
    if (!deps.voiceAgentSessions) return text(VOICE_AGENT_SESSION_TEXT.notConfigured, 503);
    const kennung = decodeSegment(voiceAgentPage[1]);
    if (kennung === null || (await deps.voiceAgentSessions.page(kennung)) !== "ok") return text("Nicht gefunden", 404);
    return (await serveFile(publicDir, "/sprachagent.html", uiVersion)) ?? text("Nicht gefunden", 404);
  }

  if (method !== "GET" && method !== "HEAD") return text("Methode nicht erlaubt", 405);
  if (!loggedIn) return redirect("/login");
  // Bereich „Sprachagenten“ (Issue #495): Liste und Detail, Gespräche weiter unter /sa/<kennung>
  if (path === VOICE_AGENTS_PAGE) return (await serveFile(publicDir, "/sprachagenten.html", uiVersion)) ?? text("Nicht gefunden", 404);
  // SDK-Attrappe nur in web:dev (Issue #495), wie das echte SDK erst nach dem Login
  if (path === VOICE_AGENT_SDK_PATH && deps.voiceAgentSdkScript !== undefined) {
    return new Response(deps.voiceAgentSdkScript, { headers: { "Content-Type": "text/javascript; charset=utf-8" } });
  }
  return (await serveFile(publicDir, path === "/" ? "/index.html" : path, uiVersion)) ?? text("Nicht gefunden", 404);
}
