/** APNs (Issue #636): HTTP/2, getrennte Sitzungen je Umgebung, gemeinsames ES256-JWT. */
import { readFile } from "node:fs/promises";
import { connect, type ClientHttp2Session } from "node:http2";
import { resolve } from "node:path";

export type ApnsEnvironment = "sandbox" | "production";
export const APNS_HOSTS: Record<ApnsEnvironment, string> = {
  sandbox: "https://api.sandbox.push.apple.com",
  production: "https://api.push.apple.com",
};
export const APNS_JWT_REFRESH_MS = 50 * 60_000;
export const APNS_TIMEOUT_MS = 10_000;
export const APNS_MAX_BYTES = 4096;
export const APNS_ENV_KEYS = ["APNS_KEY_FILE", "APNS_KEY_ID", "APNS_TEAM_ID", "APNS_TOPIC"] as const;

export interface ApnsMessage {
  title: string;
  body: string;
  tag: string;
  url: string;
  category: "reply" | "choice" | "notice";
  conversationId: string;
  choiceId?: string;
  buttons?: { key: string; label: string }[];
  requiresUnlock?: boolean;
}
export interface ApnsPayload {
  aps: { alert: { title: string; body: string }; category: string; "mutable-content"?: 1 };
  url: string;
  category: ApnsMessage["category"];
  conversationId: string;
  choiceId?: string;
  buttons?: { key: string; label: string }[];
  requiresUnlock?: boolean;
}
export interface ApnsTarget { token: string; environment: ApnsEnvironment }
export type ApnsResult = { status: "ok"; code: number }
  | { status: "gone"; code: number; reason: string }
  | { status: "retry" | "rejected"; code: number; reason: string }
  | { status: "error"; reason: string };
export interface ApnsSender {
  defaultEnvironment: ApnsEnvironment;
  send(target: ApnsTarget, message: ApnsMessage, isCurrent?: () => boolean): Promise<ApnsResult>;
  close(): void;
}
export interface ApnsConfig {
  key: CryptoKey;
  keyId: string;
  teamId: string;
  topic: string;
  defaultEnvironment: ApnsEnvironment;
}

export function isApnsEnvironment(value: unknown): value is ApnsEnvironment {
  return value === "sandbox" || value === "production";
}
/** Apple garantiert keine feste Länge. Keine URL und keine Steuerzeichen zulassen. */
export function isApnsToken(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{2,200}$/i.test(value) && value.length % 2 === 0;
}

/** Ohne vollständige Konfiguration bleibt APNs aus; Fehlertexte enthalten niemals Werte oder Pfade. */
export async function prepareApns(env: Record<string, string | undefined>, options: {
  root?: string; log?: (message: string) => void;
} = {}): Promise<ApnsConfig | null> {
  if (env.WEB_ENABLED?.trim().toLowerCase() !== "true") return null;
  if (!APNS_ENV_KEYS.every(name => env[name]?.trim())) return null;
  try {
    const keyId = env.APNS_KEY_ID!.trim();
    const teamId = env.APNS_TEAM_ID!.trim();
    const topic = env.APNS_TOPIC!.trim();
    const environment = env.APNS_ENV?.trim() || "production";
    if (!/^[A-Za-z0-9]{1,64}$/.test(keyId) || !/^[A-Za-z0-9]{1,64}$/.test(teamId)
      || !/^[A-Za-z0-9.-]{1,200}$/.test(topic) || !isApnsEnvironment(environment)) throw new Error();
    const pem = await readFile(resolve(options.root ?? process.cwd(), env.APNS_KEY_FILE!.trim()), "utf8");
    const der = Buffer.from(pem.replace(/-----[^-]+-----/g, "").replace(/\s/g, ""), "base64");
    const key = await crypto.subtle.importKey("pkcs8", der, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
    return { key, keyId, teamId, topic, defaultEnvironment: environment };
  } catch {
    options.log?.("APNs aus: Konfiguration oder Schlüsseldatei ungültig oder nicht lesbar");
    return null;
  }
}

/** Kürzt nach UTF-8-Bytes, ohne ein Zeichen zu zerlegen. */
function truncate(value: string, bytes: number): string {
  let result = "";
  let size = 0;
  for (const char of value) {
    size += Buffer.byteLength(char);
    if (size > bytes) break;
    result += char;
  }
  return result;
}

export function apnsPayload(message: ApnsMessage): ApnsPayload {
  const payload: ApnsPayload = {
    aps: { alert: { title: truncate(message.title, 240), body: truncate(message.body, 600) }, category: message.category },
    url: message.url, category: message.category, conversationId: message.conversationId,
  };
  if (message.category === "choice" && message.choiceId) {
    payload.choiceId = message.choiceId;
    payload.requiresUnlock = message.requiresUnlock ?? true;
    if (message.buttons?.length && message.buttons.length <= 4) {
      payload.buttons = message.buttons.map(b => ({ key: b.key, label: truncate(b.label, 120) }));
      payload.aps["mutable-content"] = 1;
    }
  }
  return payload;
}

// Ausschließlich bekannte Gründe übernehmen. Freie Antworttexte können Adressen enthalten.
const REASONS = new Set(["BadDeviceToken", "Unregistered", "DeviceTokenNotForTopic", "BadTopic", "TopicDisallowed",
  "ExpiredProviderToken", "InvalidProviderToken", "MissingProviderToken", "TooManyProviderTokenUpdates",
  "TooManyRequests", "PayloadTooLarge", "BadCollapseId", "Forbidden", "InternalServerError", "ServiceUnavailable", "Shutdown"]);

export function createApnsSender(config: ApnsConfig, deps: {
  connect?: (origin: string) => ClientHttp2Session; now?: () => number; timeoutMs?: number;
} = {}): ApnsSender {
  const now = deps.now ?? Date.now;
  const timeoutMs = deps.timeoutMs ?? APNS_TIMEOUT_MS;
  const sessions = new Map<ApnsEnvironment, ClientHttp2Session>();
  const allSessions = new Set<ClientHttp2Session>();
  let stopped = false;
  let jwt: { at: number; value: Promise<string> } | undefined;

  function providerToken(): Promise<string> {
    const at = now();
    if (jwt && at - jwt.at < APNS_JWT_REFRESH_MS) return jwt.value;
    const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const input = `${encode({ alg: "ES256", kid: config.keyId })}.${encode({ iss: config.teamId, iat: Math.floor(at / 1000) })}`;
    const value = crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, config.key, new TextEncoder().encode(input))
      .then(signature => `${input}.${Buffer.from(signature).toString("base64url")}`);
    jwt = { at, value };
    return value;
  }

  async function sessionFor(environment: ApnsEnvironment): Promise<ClientHttp2Session> {
    if (stopped) throw new Error();
    let session = sessions.get(environment);
    if (!session || session.closed || session.destroyed) {
      session = (deps.connect ?? connect)(APNS_HOSTS[environment]);
      sessions.set(environment, session);
      allSessions.add(session);
      const current = session;
      const discard = () => { if (sessions.get(environment) === current) sessions.delete(environment); };
      session.on("goaway", () => { discard(); current.close(); });
      session.on("error", () => { discard(); current.destroy(); });
      session.on("close", () => { discard(); allSessions.delete(current); });
    }
    if (!session.connecting) return session;
    const pending = session;
    await new Promise<void>((resolveReady, reject) => {
      const done = (error?: Error) => {
        clearTimeout(timer);
        pending.off("connect", ready);
        pending.off("error", fail);
        pending.off("close", fail);
        error ? reject(error) : resolveReady();
      };
      const ready = () => done();
      const fail = () => done(new Error("Connection"));
      const timer = setTimeout(() => { done(new Error("Timeout")); pending.destroy(); }, timeoutMs);
      pending.once("connect", ready);
      pending.once("error", fail);
      pending.once("close", fail);
    });
    return pending;
  }

  return {
    defaultEnvironment: config.defaultEnvironment,
    async send(target, message, isCurrent = () => true) {
      if (stopped) return { status: "error", reason: "Closed" };
      if (!isApnsToken(target.token) || !isApnsEnvironment(target.environment)) return { status: "error", reason: "InvalidTarget" };
      const body = JSON.stringify(apnsPayload(message));
      if (Buffer.byteLength(body) > APNS_MAX_BYTES) return { status: "rejected", code: 413, reason: "PayloadTooLarge" };
      try {
        const token = await providerToken();
        const session = await sessionFor(target.environment);
        if (stopped || !isCurrent()) return { status: "error", reason: "Closed" };
        return await new Promise<ApnsResult>(resolveResult => {
          const stream = session.request({
            ":method": "POST", ":path": `/3/device/${target.token}`,
            authorization: `bearer ${token}`, "content-type": "application/json",
            "apns-push-type": "alert", "apns-topic": config.topic, "apns-priority": "10",
            "apns-expiration": String(Math.floor(now() / 1000) + 3600),
            "apns-collapse-id": truncate(message.tag, 64),
          });
          let code = 0;
          let response = "";
          let settled = false;
          const finish = (result: ApnsResult) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolveResult(result);
          };
          const timer = setTimeout(() => { finish({ status: "error", reason: "Timeout" }); stream.close(); }, timeoutMs);
          stream.on("response", headers => { code = Number(headers[":status"]); });
          stream.setEncoding("utf8");
          stream.on("data", chunk => {
            if (response.length < APNS_MAX_BYTES) response += String(chunk).slice(0, APNS_MAX_BYTES - response.length);
          });
          stream.on("error", () => finish({ status: "error", reason: "Connection" }));
          stream.on("close", () => finish({ status: "error", reason: "Connection" }));
          stream.on("end", () => {
            if (code === 200) return finish({ status: "ok", code });
            let reason = "UnknownReason";
            try { const parsed = JSON.parse(response); if (REASONS.has(parsed.reason)) reason = parsed.reason; } catch { /* Fester Grund bleibt. */ }
            if ((code === 410 && reason === "Unregistered") || (code === 400 && reason === "BadDeviceToken")) {
              finish({ status: "gone", code, reason });
            } else finish({ status: code === 429 || code >= 500 ? "retry" : "rejected", code, reason });
          });
          stream.end(body);
        });
      } catch (error) {
        return { status: "error", reason: error instanceof Error && error.message === "Timeout" ? "Timeout" : "Connection" };
      }
    },
    close() {
      stopped = true;
      for (const session of allSessions) { session.close(); session.destroy(); }
      sessions.clear();
      allSessions.clear();
    },
  };
}
