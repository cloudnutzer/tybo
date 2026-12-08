/** Begrenztes Multipart: Buns Parser plus strikt geprüfte Teilkopfzeilen für filename*. */
import { MAX_ATTACHMENTS, sanitizeAttachmentName } from "./attachments";
import { validateMessageText } from "./chat";
import { InboxError } from "./inbox-types";

export const INBOX_BODY_BYTES = 99_614_720;
export const INBOX_URL_CHARS = 2048;
const fields = new Set(["text", "url", "conversationId", "fileOnly"]);
const invalid = (message = "Beschädigte Multipart-Anfrage"): never => {
  throw new InboxError(400, message);
};

function parameters(header: string): Map<string, string> {
  const result = new Map<string, string>();
  const start = /^\s*form-data\s*/i.exec(header);
  if (!start) return invalid();
  let pos = start[0].length;
  while (pos < header.length) {
    const match = /^;\s*([\w*-]+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^;\s]+))\s*/.exec(header.slice(pos));
    if (!match) return invalid();
    const key = match[1].toLowerCase();
    if (result.has(key)) return invalid();
    result.set(key, match[2] !== undefined ? match[2].replace(/\\(["\\])/g, "$1") : match[3]);
    pos += match[0].length;
  }
  return result;
}

function extendedName(value: string): string {
  const match = /^([^']*)'[^']*'(.*)$/.exec(value);
  if (!match || !/^utf-8$/i.test(match[1])) return invalid("Dateiname ist nicht gültig UTF-8-kodiert.");
  try {
    return decodeURIComponent(match[2]);
  } catch {
    return invalid("Dateiname ist nicht gültig kodiert.");
  }
}

interface Part {
  field: string;
  file: boolean;
  name?: string;
}

/** Liest nur Kopfzeilen, keine Dateiinhalte als Text. Verändert ausschließlich filename*-Kopfzeilen. */
function inspectParts(bytes: Buffer, boundary: string): Part[] {
  const marker = Buffer.from(`--${boundary}`);
  const separator = Buffer.from(`\r\n--${boundary}`);
  const parts: Part[] = [];
  const seen = new Set<string>();
  let files = 0;
  let pos = 0;
  const decoder = new TextDecoder("utf-8", { fatal: true });
  if (!bytes.subarray(0, marker.length).equals(marker)) return invalid();
  for (;;) {
    pos += marker.length;
    if (bytes.subarray(pos, pos + 2).toString() === "--") {
      const tail = bytes.subarray(pos + 2).toString();
      if (tail !== "" && tail !== "\r\n") return invalid();
      return parts;
    }
    if (bytes.subarray(pos, pos + 2).toString() !== "\r\n") return invalid();
    pos += 2;
    const end = bytes.indexOf("\r\n\r\n", pos);
    if (end < 0 || end - pos > 16_384) return invalid();
    let header: string;
    try {
      header = decoder.decode(bytes.subarray(pos, end));
    } catch {
      return invalid("Teilkopfzeile ist nicht gültig UTF-8-kodiert.");
    }
    const lines = header.split("\r\n");
    if (lines.some((line) => !/^[\w-]+:[^\r\n]*$/.test(line))) return invalid();
    const dispositions = lines.filter((line) => /^content-disposition:/i.test(line));
    if (dispositions.length !== 1) return invalid();
    const params = parameters(dispositions[0].slice(dispositions[0].indexOf(":") + 1));
    const field = params.get("name");
    if (!field || (!fields.has(field) && field !== "files")) return invalid("Unbekanntes Inbox-Feld.");
    const file = params.has("filename") || params.has("filename*");
    if ((field === "files") !== file)
      return invalid("files muss Dateien enthalten; die übrigen Felder müssen Text sein.");
    if (field === "files") {
      if (++files > MAX_ATTACHMENTS) return invalid(`Höchstens ${MAX_ATTACHMENTS} Dateien je Nachricht.`);
    } else {
      if (seen.has(field)) return invalid(`Feld ${field} darf nur einmal vorkommen.`);
      seen.add(field);
    }
    const name = params.has("filename*") ? extendedName(params.get("filename*")!) : params.get("filename");
    parts.push({ field, file, ...(name !== undefined ? { name: sanitizeAttachmentName(name) } : {}) });
    // Bun ignoriert filename*. Ohne filename würde es Binärinhalt als Text lesen.
    // Gleich lange Ersetzung im begrenzten Puffer vermeidet eine weitere Body-Kopie.
    if (params.has("filename*") && !params.has("filename")) {
      const raw = bytes.subarray(pos, end).toString("latin1");
      const match = /(?:;\s*)(filename\*\s*=\s*(?:"(?:[^"\\]|\\.)*"|[^;\s]+))/i.exec(raw);
      if (!match) return invalid();
      const at = pos + match.index + match[0].indexOf(match[1]);
      bytes.write('filename=""'.padEnd(match[1].length), at, match[1].length, "latin1");
    }
    let next = bytes.indexOf(separator, end + 4);
    while (
      next >= 0 &&
      !["\r\n", "--"].includes(bytes.subarray(next + separator.length, next + separator.length + 2).toString())
    ) {
      next = bytes.indexOf(separator, next + separator.length);
    }
    if (next < 0) return invalid();
    pos = next + 2;
  }
}

export async function parseInboxMultipart(bytes: Buffer, contentType: string) {
  if (!/^multipart\/form-data(?:\s*;|\s*$)/i.test(contentType))
    throw new InboxError(415, "Bitte multipart/form-data verwenden.");
  const match = /;\s*boundary=(?:"([^"\r\n]+)"|([^;\s]+))/i.exec(contentType);
  const boundary = match?.[1] ?? match?.[2];
  if (!boundary || boundary.length > 70 || !/^[\x20-\x7e]+$/.test(boundary) || boundary.endsWith(" "))
    return invalid("Multipart-Boundary fehlt oder ist ungültig.");
  const parts = inspectParts(bytes, boundary);
  let form: FormData;
  try {
    form = await new Response(bytes as Uint8Array<ArrayBuffer>, {
      headers: { "content-type": contentType },
    }).formData();
  } catch {
    return invalid();
  }
  const entries = [...form];
  if (entries.length !== parts.length) return invalid();
  const values = new Map<string, string>();
  const files: { blob: Blob; name?: string }[] = [];
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    const [field, value] = entries[i];
    if (field !== part.field || part.file !== (typeof value !== "string")) return invalid();
    if (typeof value === "string") values.set(field, value);
    else files.push({ blob: value, name: part.name });
  }
  const url = (values.get("url") ?? "").trim();
  if (url) {
    if ([...url].length > INBOX_URL_CHARS) return invalid("Link ist länger als 2.048 Zeichen.");
    try {
      if (!/^https?:$/.test(new URL(url).protocol) || !/^https?:\/\//i.test(url))
        return invalid("Link muss eine absolute HTTP- oder HTTPS-Adresse sein.");
    } catch {
      return invalid("Link muss eine absolute HTTP- oder HTTPS-Adresse sein.");
    }
  }
  const fileOnly = values.get("fileOnly");
  if (fileOnly !== undefined && !["0", "false", "1", "true"].includes(fileOnly))
    return invalid("fileOnly muss 0, false, 1 oder true sein.");
  const text = [(values.get("text") ?? "").trim(), url].filter(Boolean).join("\n\n");
  const error = validateMessageText(text, { allowEmpty: files.length > 0 });
  if (error) return invalid(error);
  return {
    text,
    conversationId: values.get("conversationId") ?? "dm",
    fileOnly: fileOnly === "1" || fileOnly === "true",
    files,
  };
}
