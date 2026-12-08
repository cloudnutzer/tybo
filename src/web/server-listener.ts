/** Bun-Listener mit zentraler Fehlerantwort, WebSocket-Upgrade und Telefonhörer-Handlern. */
import { CALL_LIMITS, type CallManager, type CallSocketData } from "./call";
import type { WebConfig } from "./config";

import { finalize, SECURITY_HEADERS, text, UPGRADED } from "./server-http";
import { route, type ServerRequestContext } from "./server-request";
import { discardBody, json } from "./route-http";
import { INBOX_PATH } from "./inbox";

export function startServerListener({ config, context, callManager, log }: {
  config: Pick<WebConfig, "host" | "port">;
  context: ServerRequestContext;
  callManager: Pick<CallManager, "open" | "message" | "close" | "drain"> | null;
  log: (message: string) => void;
}) {
  const server = Bun.serve<CallSocketData, never>({
    hostname: config.host,
    port: config.port,
    // Bun soll nie selbst mit 413 antworten (dann ohne Sicherheits-Kopfzeilen);
    // die Grenze von 64 KiB prüft route() beim Lesen des Bodys.
    maxRequestBodySize: Number.MAX_SAFE_INTEGER,
    async fetch(req, srv) {
      let path = "/";
      try {
        path = new URL(req.url).pathname;
        const peerIp = srv.requestIP(req)?.address ?? "unbekannt";
        // SSE-Verbindungen dürfen länger ruhen als Buns Standard von 10 Sekunden
        const keepOpen = () => srv.timeout(req, 0);
        const upgrade = (data: CallSocketData) => srv.upgrade(req, { data, headers: SECURITY_HEADERS });
        const res = await route({ req, peerIp, keepOpen, upgrade, context });
        if (res === UPGRADED) return undefined;
        return finalize(res, path);
      } catch (e) {
        // Nur der Fehlername: Meldungen können Inhalte aus Anfragen oder Dateien tragen (Issue #50, Prompts)
        log(`Fehler bei ${req.method} ${path} (${e instanceof Error ? e.name : typeof e})`);
        if (path === INBOX_PATH) {
          await discardBody(req);
          return finalize(json({ error: "Inbox ist gerade nicht verfügbar. Bitte später erneut versuchen." }, 500), path);
        }
        return finalize(text("Interner Fehler", 500), path);
      }
    },
    error() {
      return finalize(text("Interner Fehler", 500), "/");
    },
    // Telefonhörer (Issue #257): größere Rahmen schließt Bun selbst (1009), die
    // feineren Grenzen (JSON 4 KB, Äußerung 60 s) prüft ./call-session
    websocket: {
      maxPayloadLength: CALL_LIMITS.maxBinaryBytes,
      idleTimeout: 120,
      sendPings: false,
      perMessageDeflate: false,
      open(ws) {
        if (callManager) callManager.open(ws);
        else ws.close(1011, "nicht eingerichtet");
      },
      message(ws, message) {
        callManager?.message(ws, message);
      },
      close(ws) {
        callManager?.close(ws);
      },
      drain(ws) {
        callManager?.drain(ws);
      },
    },
  });
  return server;
}
