/** Wizard-API nach dem Body-Leser und getrennter Einstieg für Rohdaten-Anhänge. */
import { FILE_NAME_HEADER, parseAttachmentName } from "./attachments";
import { BodyTooLarge, decodeSegment, discardBody, json, methodNotAllowed, readLimitedBytes, type RouteRequest } from "./route-http";
import { VOICE_WIZARD_TEXT, WIZARD_ATTACHMENT_MAX_BYTES, type matchWizardPath, type VoiceWizardPort, type VoiceWizardResult } from "./voice-agent-wizard";

type WizardMatch = NonNullable<ReturnType<typeof matchWizardPath>>;

export function createVoiceWizardRoutes({ deps }: { deps: { voiceAgentWizard?: VoiceWizardPort } }) {
  async function voiceWizardRoute({ match, method, body, auth, keepOpen }: Pick<RouteRequest, "method" | "body" | "auth" | "keepOpen"> & {
    match: WizardMatch;
  }): Promise<Response> {
    const port = deps.voiceAgentWizard;
    const { segment, action, datei } = match;
    const reply = (r: VoiceWizardResult) =>
      r.audio
        ? new Response(new Uint8Array(r.audio.bytes), { status: r.status, headers: { ...(r.headers ?? {}), "Content-Type": r.audio.type, "Cache-Control": "no-store" } })
        : json(r.body, r.status, r.headers ?? {});
    const fixedSegments = ["vorschlag", "entwuerfe", "stimmen", "hoerprobe"];
    if (fixedSegments.includes(segment) && action !== "") return json({ error: "Nicht gefunden" }, 404);
    let allow: string;
    if (segment === "vorschlag" || segment === "hoerprobe") allow = "POST";
    else if (segment === "entwuerfe" || segment === "stimmen") allow = "GET";
    else if (action === "") allow = "GET, PUT, DELETE";
    else if (action === "bauen" || action === "umbenennen") allow = "POST";
    else if (action === "fortschritt") allow = "GET";
    else allow = datei === undefined ? "POST" : "DELETE";
    if ((action === "bauen" || action === "umbenennen" || action === "fortschritt") && datei !== undefined) return json({ error: "Nicht gefunden" }, 404);
    if (!allow.split(", ").includes(method)) return methodNotAllowed(allow);
    if (!port) return json({ error: VOICE_WIZARD_TEXT.notConfigured }, 503);
    if (method !== "GET" && auth.source !== "web") return json({ error: VOICE_WIZARD_TEXT.browserOnly }, 403);
    const parse = (): { ok: true; value: unknown } | { ok: false } => {
      try {
        return { ok: true, value: body.trim() ? JSON.parse(body) : {} };
      } catch {
        return { ok: false };
      }
    };
    if (fixedSegments.includes(segment)) {
      if (segment === "entwuerfe") return reply(await port.list());
      if (segment === "stimmen") return reply(await port.voices());
      if (segment === "hoerprobe") {
        const parsed = parse();
        if (!parsed.ok) return json({ error: VOICE_WIZARD_TEXT.invalid }, 400);
        // Der Anbieter braucht einige Sekunden
        keepOpen();
        return reply(await port.probe(parsed.value));
      }
      const parsed = parse();
      if (!parsed.ok) return json({ error: VOICE_WIZARD_TEXT.invalid }, 400);
      // Das Nebenmodell braucht einige Sekunden, länger als Buns Ruhezeit
      keepOpen();
      return reply(await port.propose(parsed.value));
    }
    const kennung = decodeSegment(segment);
    if (kennung === null) return json({ error: VOICE_WIZARD_TEXT.unknown, reason: "unbekannt" }, 404);
    if (action === "fortschritt") return reply(await port.progress(kennung));
    if (action === "anhaenge") return reply(await port.removeAttachment(kennung, decodeSegment(datei ?? "") ?? ""));
    if (method === "GET") return reply(await port.get(kennung));
    if (method === "DELETE") return reply(await port.remove(kennung));
    const parsed = parse();
    if (!parsed.ok) return json({ error: VOICE_WIZARD_TEXT.invalid }, 400);
    if (action === "bauen") return reply(await port.build(kennung, parsed.value));
    if (action === "umbenennen") return reply(await port.rename(kennung, parsed.value));
    return reply(await port.put(kennung, parsed.value));
  }

  /** Nur im Browser, eigene Grenze vor dem Lesen, frühe Ablehnung verwirft den Body. */
  async function wizardUploadRoute({ req, segment, auth }: Pick<RouteRequest, "req" | "auth"> & { segment: string }): Promise<Response> {
    const reject = async (res: Response) => {
      await discardBody(req);
      return res;
    };
    const port = deps.voiceAgentWizard;
    if (!port) return reject(json({ error: VOICE_WIZARD_TEXT.notConfigured }, 503));
    if (auth.source !== "web") return reject(json({ error: VOICE_WIZARD_TEXT.browserOnly }, 403));
    const kennung = decodeSegment(segment);
    if (kennung === null) return reject(json({ error: VOICE_WIZARD_TEXT.unknown, reason: "unbekannt" }, 404));
    const name = parseAttachmentName(req.headers.get(FILE_NAME_HEADER));
    if (name === null) return reject(json({ error: VOICE_WIZARD_TEXT.badName }, 400));
    const declared = Number(req.headers.get("content-length"));
    if (Number.isFinite(declared) && declared > WIZARD_ATTACHMENT_MAX_BYTES) return reject(json({ error: VOICE_WIZARD_TEXT.attachmentLarge, reason: "zu_gross" }, 413));
    let bytes: Buffer;
    try {
      bytes = await readLimitedBytes(req, WIZARD_ATTACHMENT_MAX_BYTES);
    } catch (e) {
      if (e instanceof BodyTooLarge) return json({ error: VOICE_WIZARD_TEXT.attachmentLarge, reason: "zu_gross" }, 413);
      throw e;
    }
    const r = await port.addAttachment(kennung, name, new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength));
    return json(r.body, r.status, r.headers ?? {});
  }

  return { handle: voiceWizardRoute, upload: wizardUploadRoute };
}
