/** Office-Typprüfung ohne Entpacken (Issue #596). ZIP-Aufbau nach PKWARE
 * APPNOTE 6.3.10, Abschnitte 4.3.7 bis 4.3.16:
 * https://pkware.cachefly.net/webdocs/casestudies/APPNOTE.TXT
 * Keine Inhaltsverarbeitung: nur Verzeichnis, lokale Köpfe und Grenzen.
 */

export const OFFICE_DOCUMENTS = {
  docx: { entry: "word/document.xml", mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" },
  xlsx: { entry: "xl/workbook.xml", mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" },
  pptx: { entry: "ppt/presentation.xml", mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation" },
} as const;

export type OfficeExtension = keyof typeof OFFICE_DOCUMENTS;

/**
 * Einteiliges ZIP mit STORE oder DEFLATE. ZIP64, Verschlüsselung, doppelte
 * Namen und widersprüchliche Köpfe gelten als unbekannt. Alle Einträge
 * müssen im Verzeichnis stehen, auch Makros dürfen sich nicht davor verstecken.
 */
function zipEntries(bytes: Uint8Array): Map<string, number> | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = (at: number) => view.getUint16(at, true);
  const u32 = (at: number) => view.getUint32(at, true);
  if (bytes.length < 22 || u32(0) !== 0x04034b50) return null;
  let end = bytes.length - 22;
  const first = Math.max(0, end - 0xffff);
  while (end >= first) {
    if (u32(end) === 0x06054b50 && end + 22 + u16(end + 20) === bytes.length) break;
    end--;
  }
  if (end < first || u16(end + 4) !== 0 || u16(end + 6) !== 0) return null;
  const count = u16(end + 10);
  const directory = u32(end + 16);
  if (!count || count === 0xffff || count !== u16(end + 8) || directory + u32(end + 12) !== end) return null;

  const entries = new Map<string, number>();
  const ranges: { start: number; end: number }[] = [];
  const decoder = new TextDecoder();
  let pos = directory;
  for (let i = 0; i < count; i++) {
    if (pos + 46 > end || u32(pos) !== 0x02014b50) return null;
    const flags = u16(pos + 8);
    const method = u16(pos + 10);
    const crc = u32(pos + 16);
    const size = u32(pos + 20);
    const unpacked = u32(pos + 24);
    const nameLength = u16(pos + 28);
    const next = pos + 46 + nameLength + u16(pos + 30) + u16(pos + 32);
    const local = u32(pos + 42);
    // Nur Kompressionsoptionen, Daten-Deskriptor und UTF-8-Flag zulassen.
    if (flags & ~0x080e || (method !== 0 && method !== 8) || u16(pos + 34) !== 0 ||
        size === 0xffffffff || unpacked === 0xffffffff || !nameLength || next > end) return null;
    if (method === 0 && size !== unpacked) return null;
    const nameBytes = bytes.subarray(pos + 46, pos + 46 + nameLength);
    const name = decoder.decode(nameBytes);
    if (entries.has(name) || /[\x00-\x1f\\]/.test(name) || name.startsWith("/") || name.split("/").includes("..")) return null;
    if (local + 30 > directory || u32(local) !== 0x04034b50 ||
        u16(local + 6) !== flags || u16(local + 8) !== method || u16(local + 26) !== nameLength) return null;
    const data = local + 30 + nameLength + u16(local + 28);
    let dataEnd = data + size;
    if (dataEnd > directory || !nameBytes.every((b, j) => bytes[local + 30 + j] === b)) return null;
    if (flags & 8) {
      // Gestreamte ZIPs tragen Größen und CRC hinter dem Inhalt.
      if (dataEnd + 4 <= directory && u32(dataEnd) === 0x08074b50) dataEnd += 4;
      if (dataEnd + 12 > directory || u32(dataEnd) !== crc ||
          u32(dataEnd + 4) !== size || u32(dataEnd + 8) !== unpacked) return null;
      dataEnd += 12;
    } else if (u32(local + 14) !== crc || u32(local + 18) !== size || u32(local + 22) !== unpacked) {
      return null;
    }
    entries.set(name, unpacked);
    ranges.push({ start: local, end: dataEnd });
    pos = next;
  }
  if (pos !== end) return null;
  ranges.sort((a, b) => a.start - b.start);
  let previousEnd = 0;
  for (const range of ranges) {
    if (range.start !== previousEnd) return null;
    previousEnd = range.end;
  }
  return previousEnd === directory ? entries : null;
}

/** Endung und eindeutiger Office-Hauptteil müssen passen, Makros bleiben gesperrt. */
export function isOfficeDocument(bytes: Uint8Array, ext: OfficeExtension): boolean {
  const entries = zipEntries(bytes);
  if (!entries || !entries.get("[Content_Types].xml")) return false;
  for (const name of entries.keys()) {
    if (/(^|\/)vbaproject\.bin$/i.test(name)) return false;
  }
  const kinds = Object.values(OFFICE_DOCUMENTS).filter(doc => entries.has(doc.entry));
  return kinds.length === 1 && !!entries.get(OFFICE_DOCUMENTS[ext].entry);
}
