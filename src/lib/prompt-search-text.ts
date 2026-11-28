/**
 * Nutzertext aus den Vorspännen von prepareMedia, buildMediaPrompt und
 * processInBackground. Suche und Session-Merker nutzen ihn; der Modell-Prompt bleibt ganz.
 * Keine Medien-Abhängigkeiten: Der Prompt-Bau lädt weder Assets noch Sprache.
 * fallback/memory-request.ts entfernt ähnliche Etiketten für die Erkennung
 * von Merk-Aufträgen; hier gilt bewusst nur der zusammenhängende Vorspann.
 */

const USER_SAYS = "User says: ";
const VOICE = "[Voice message transcription]: ";
const MULTIPLE_DEFAULT = /^User sent \d+ attachments\. Describe and respond to them\.$/;

type Header = { kind: "image" | "document" | "video" | "audio"; placeholder?: string; numbered?: boolean; transcript?: string };

/** Ganze Vorspann-Zeilen, einschließlich der optionalen Asset-Zeile. */
function attachmentHeader(block: string): Header | undefined {
  const image = /^\[Image( \d+ of \d+)? attached: [^\r\n]+\](?:\n\(asset: [^\r\n]+\))?$/.exec(block);
  if (image) return { kind: "image", numbered: !!image[1], placeholder: "User sent a photo. Describe and respond to it." };
  const document = /^\[User sent a document saved at: [^\r\n]+, filename: ([^\r\n]*)\]$/.exec(block);
  if (document) return { kind: "document", placeholder: `User sent a document: ${document[1]}` };
  if (/^\[User sent a video saved at: [^\r\n]+\. Use the watch skill \(local path\) or ffmpeg frame extraction to analyze it\.\]$/.test(block)) {
    return { kind: "video", placeholder: "User sent a video. Analyze it and respond." };
  }
  if (block.startsWith(VOICE)) return { kind: "audio", transcript: block.slice(VOICE.length) };
  return undefined;
}

function imageHint(count: number): string {
  return `There are ${count} images. Include one [ASSET_DESC: ...] tag per image at the end, in the order of the images (image 1 first).`;
}

/**
 * Nur am Nachrichtenanfang lesen, nach dem Nutzertext keine Etiketten mehr
 * entfernen. Unbekannte Formen und normale Textnachrichten bleiben wortgleich.
 * Die Erzeuger trennen Anhänge und Nutzertext mit einer Leerzeile.
 */
export function searchTextForPrompt(message: string): string {
  const blocks = message.split("\n\n");
  const headers: Header[] = [];
  const transcripts: string[] = [];
  let index = 0;
  while (index < blocks.length) {
    const header = attachmentHeader(blocks[index]);
    if (!header) break;
    // buildMediaPrompt nummeriert jedes Bild. Ein unnummeriertes Bild nach
    // einem anderen Anhang kann deshalb nur wörtlicher Nutzertext sein.
    if (headers.length > 0 && header.kind === "image" && !header.numbered) break;
    headers.push(header);
    index++;
    if (header.kind === "audio") {
      const paragraphs = [header.transcript!];
      // Ein Transkript darf selbst mehrere Absätze haben. Erst der nächste
      // Anhang oder der feste Abschluss von buildMediaPrompt beendet es.
      while (index < blocks.length && !attachmentHeader(blocks[index])
        && !blocks[index].startsWith(USER_SAYS) && !MULTIPLE_DEFAULT.test(blocks[index])
        && !/^There are \d+ images\. Include one \[ASSET_DESC: \.\.\.\] tag per image at the end, in the order of the images \(image 1 first\)\.$/.test(blocks[index])) {
        paragraphs.push(blocks[index++]);
      }
      transcripts.push(paragraphs.join("\n\n"));
    }
    // Ein unnummeriertes Bild stammt immer aus dem Einzelbild-Prompt.
    if (header.kind === "image" && !header.numbered) break;
  }
  if (headers.length === 0) return message;

  const images = headers.filter(header => header.kind === "image").length;
  if (images > 1 && blocks[index] === imageHint(images)) index++;
  let caption = blocks.slice(index).join("\n\n");
  const first = headers[0];
  if (headers.length > 1) {
    if (caption === `User sent ${headers.length} attachments. Describe and respond to them.`) caption = "";
    else if (caption.startsWith(USER_SAYS)) caption = caption.slice(USER_SAYS.length);
    else {
      // Kein vollständiger Mehrfach-Vorspann: vermeintliche weitere Anhänge
      // gehören zum Text des ersten Dokuments, Videos oder Transkripts.
      if (first.kind === "document" || first.kind === "video") return blocks.slice(1).join("\n\n");
      if (first.kind === "audio") return message.slice(VOICE.length);
      return message;
    }
  } else if (first.kind === "image") {
    if (!caption.startsWith(USER_SAYS)) return message;
    caption = caption.slice(USER_SAYS.length);
    if (caption === first.placeholder) caption = "";
  } else if (first.kind === "audio") {
    if (caption.startsWith(USER_SAYS)) caption = caption.slice(USER_SAYS.length);
  } else {
    if (blocks.length === 1) return message;
    if (caption === first.placeholder) caption = "";
  }
  return [...transcripts, caption].filter(text => text.trim()).join("\n\n");
}
