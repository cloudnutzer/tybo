/** Gemeinsame HTTP-Helfer für den Server und seine Routen. */
import type { MessageSource } from "./chat";

export class BodyTooLarge extends Error {}

/**
 * Liest den Body und behält höchstens `limit` Bytes. Was darüber hinausgeht,
 * wird verworfen, aber zu Ende gelesen: Bricht der Server mitten im Body ab,
 * liest Bun die Reste als neue Anfrage und antwortet darauf selbst (400/431,
 * ohne Sicherheits-Kopfzeilen). Das Verwerfen kostet keinen Speicher.
 */
export async function readLimitedBytes(req: Request, limit: number): Promise<Buffer> {
  if (!req.body) return Buffer.alloc(0);
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size <= limit) chunks.push(value);
  }
  if (size > limit) throw new BodyTooLarge();
  return Buffer.concat(chunks);
}

export async function readLimitedText(req: Request, limit: number): Promise<string> {
  return (await readLimitedBytes(req, limit)).toString("utf8");
}

/** Body ungelesen verwerfen (siehe readLimitedText: zu Ende lesen, nichts behalten) */
export async function discardBody(req: Request): Promise<void> {
  try {
    await readLimitedBytes(req, 0);
  } catch {
    // zu groß oder abgebrochen: egal, er wird nicht gebraucht
  }
}

export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...headers },
  });
}

export function tooLarge(): Response {
  return json({ error: "Anfrage zu groß" }, 413);
}

export function errorName(e: unknown): string {
  return e instanceof Error ? e.name : typeof e;
}

/**
 * Wer die Anfrage stellt: Browser-Cookie, Gerätetoken oder lokaler Terminal-Schlüssel.
 * Live-Verbindungen hängen an `session` und
 * enden, sobald isAuthorized() false ergibt (Abmelden, Ablauf, Stopp).
 */
export interface RequestAuth {
  session: string;
  isAuthorized(): boolean;
  source: MessageSource | "device";
  /**
   * Von unterwegs (Issue #99): über den Tunnel, über Tailscale oder sonst
   * weitergeleitet (isRemoteRequest, Issue #231); etwa Schlüssel nur lesen.
   * Für Gerätetokens gilt diese Einschränkung unabhängig vom Netzwerkweg.
   */
  tunneled: boolean;
}

/** Geräte nutzen den bestehenden Web-Kanal; ihre Zugangsrechte bleiben davon getrennt. */
export function messageSource(auth: RequestAuth): MessageSource {
  return auth.source === "terminal" ? "terminal" : "web";
}

/** Anfrage nach Zugangskontrolle und zentralem Lesen des begrenzten Bodys. */
export interface RouteRequest {
  req: Request;
  method: string;
  body: string;
  auth: RequestAuth;
  keepOpen(): void;
}

export function methodNotAllowed(allow: string): Response {
  return json({ error: "Methode nicht erlaubt" }, 405, { Allow: allow });
}

/** JSON-Objekt aus dem Body oder null */
export function parseObject(body: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(body);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** Ein Pfadabschnitt dekodiert; null, wenn er sich nicht dekodieren lässt */
export function decodeSegment(raw: string): string | null {
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}
