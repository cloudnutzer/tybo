// Kleine Office-Container aus Bytes, keine eingecheckten Dokumente (Issue #596).
import { deflateRawSync } from "node:zlib";

export function zipDocument(
  entries: [string, string | Uint8Array][],
  options: { deflate?: boolean; descriptor?: boolean; comment?: string } = {},
): Uint8Array {
  const files: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of entries) {
    const nameBytes = Buffer.from(name);
    const data = Buffer.from(content);
    const packed = options.deflate ? deflateRawSync(data) : data;
    const crc = Bun.hash.crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(options.descriptor ? 8 : 0, 6);
    local.writeUInt16LE(options.deflate ? 8 : 0, 8);
    if (!options.descriptor) {
      local.writeUInt32LE(crc, 14);
      local.writeUInt32LE(packed.length, 18);
      local.writeUInt32LE(data.length, 22);
    }
    local.writeUInt16LE(nameBytes.length, 26);
    const descriptor = Buffer.alloc(options.descriptor ? 16 : 0);
    if (options.descriptor) {
      descriptor.writeUInt32LE(0x08074b50, 0);
      descriptor.writeUInt32LE(crc, 4);
      descriptor.writeUInt32LE(packed.length, 8);
      descriptor.writeUInt32LE(data.length, 12);
    }
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    local.copy(central, 6, 4, 26);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    files.push(local, nameBytes, packed, descriptor);
    directory.push(central, nameBytes);
    offset += local.length + nameBytes.length + packed.length + descriptor.length;
  }
  const end = Buffer.alloc(22);
  const comment = Buffer.from(options.comment ?? "");
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.reduce((n, b) => n + b.length, 0), 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(comment.length, 20);
  return new Uint8Array(Buffer.concat([...files, ...directory, end, comment]));
}

export const OFFICE_ENTRIES = {
  docx: "word/document.xml", xlsx: "xl/workbook.xml", pptx: "ppt/presentation.xml",
} as const;

export function officeDocument(ext: keyof typeof OFFICE_ENTRIES, extra: [string, string | Uint8Array][] = []): Uint8Array {
  return zipDocument([["[Content_Types].xml", "<Types/>"], [OFFICE_ENTRIES[ext], "<document/>"], ...extra]);
}

export const DOCUMENTS = [
  { name: "Angebot.docx", ext: "docx", mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", bytes: officeDocument("docx") },
  { name: "Preise.xlsx", ext: "xlsx", mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", bytes: officeDocument("xlsx") },
  { name: "Vortrag.pptx", ext: "pptx", mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation", bytes: officeDocument("pptx") },
  { name: "Preise.csv", ext: "csv", mime: "text/csv", bytes: new Uint8Array(Buffer.from("Artikel;Preis\r\nGröße;12 €\r\n")) },
  { name: "Notizen.txt", ext: "txt", mime: "text/plain", bytes: new Uint8Array(Buffer.from("Notiz mit Umlauten: ÄÖÜ\n")) },
];
