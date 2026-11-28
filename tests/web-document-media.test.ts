import { describe, expect, test } from "bun:test";
import { checkMediaUpload, detectMedia, MEDIA_LIMITS } from "../src/web/media-check";
import { pickApiAttachments } from "../src/web/attachments";
import { DOCUMENTS, OFFICE_ENTRIES, officeDocument, zipDocument } from "./document-fixture";
import { bytes, GIF89, JPEG, MP3_ID3, PDF, PNG } from "./media-fixture";

describe("Dokumente: Endung und Inhalt (Issue #596)", () => {
  for (const doc of DOCUMENTS) {
    test(`${doc.ext}: passend angenommen, ohne Namen und mit fremder Endung abgelehnt`, () => {
      const detected = { kind: "document", mime: doc.mime, ext: doc.ext };
      expect(detectMedia(doc.bytes, doc.name)).toEqual(detected);
      expect(checkMediaUpload(doc.bytes, doc.name.toUpperCase())).toEqual({ ok: true, ...detected });
      for (const name of [undefined, "datei", "datei.zip", "datei.exe", "datei.html", "datei.htm", "datei.svg", "datei.pdf"]) {
        expect(detectMedia(doc.bytes, name)).toBeNull();
        expect(checkMediaUpload(doc.bytes, name).ok).toBe(false);
      }
      // Gespeicherte Metadaten dürfen beim Lesen des Verlaufs nicht verloren gehen.
      const attachment = { id: crypto.randomUUID(), name: doc.name, kind: "document", mime: doc.mime, size: doc.bytes.length };
      expect(pickApiAttachments([attachment], "dm")).toEqual([
        { ...attachment, url: `/api/conversations/dm/attachments/${attachment.id}` },
      ]);
    });
  }

  test("Office: gewöhnliches ZIP, fremder Hauptteil, fehlende Teile und Makros abgelehnt", () => {
    for (const ext of ["docx", "xlsx", "pptx"] as const) {
      const other = ext === "docx" ? "xlsx" : "docx";
      const rejected = [
        zipDocument([["notiz.txt", "Hallo"]]),
        zipDocument([["[Content_Types].xml", "<Types/>"]]),
        zipDocument([[OFFICE_ENTRIES[ext], "<document/>"]]),
        zipDocument([["[Content_Types].xml", "<Types/>"], [OFFICE_ENTRIES[ext], ""]]),
        officeDocument(other),
        officeDocument(ext, [[OFFICE_ENTRIES[other], "<document/>"]]),
        officeDocument(ext, [["word/vbaProject.bin", "Makro"]]),
        officeDocument(ext, [["xl/VBAPROJECT.BIN", "Makro"]]),
        officeDocument(ext, [[OFFICE_ENTRIES[ext], "doppelt"]]),
        officeDocument(ext, [["../word/vbaProject.bin", "Makro"]]),
        bytes("MZ", officeDocument(ext)),
        bytes("MZ ausführbar"),
        PDF, PNG, MP3_ID3,
      ];
      for (const data of rejected) expect(detectMedia(data, `datei.${ext}`)).toBeNull();
    }
  });

  test("Office: STORE, DEFLATE, Daten-Deskriptor und ZIP-Kommentar", () => {
    for (const deflate of [false, true]) {
      for (const descriptor of [false, true]) {
        const data = zipDocument([["word/document.xml", "<document/>"], ["[Content_Types].xml", "<Types/>"]], { deflate, descriptor, comment: "Test" });
        expect(checkMediaUpload(data, "Angebot.docx").ok).toBe(true);
      }
    }
  });

  test("Office: jede abgeschnittene Fassung, ungültige Offsets und verschlüsselte Einträge abgelehnt", () => {
    const original = officeDocument("docx");
    for (let length = 0; length < original.length; length++) expect(detectMedia(original.subarray(0, length), "a.docx")).toBeNull();
    const end = original.length - 22;
    const dir = new DataView(original.buffer).getUint32(end + 16, true);
    for (const [at, value, width] of [
      [end + 4, 1, 2], [end + 8, 9, 2], [end + 16, 0xffffffff, 4],
      [dir + 42, 0xffffffff, 4], [dir + 20, 0xffffffff, 4], [dir + 28, 0xffff, 2],
      [dir + 8, 1, 2], [6, 1, 2], [dir + 10, 99, 2], [18, 999, 4],
      [dir + 46, 0, 2], [30, 0, 2],
    ]) {
      const altered = original.slice();
      const view = new DataView(altered.buffer);
      if (width === 2) view.setUint16(at, value, true); else view.setUint32(at, value, true);
      expect(detectMedia(altered, "a.docx")).toBeNull();
    }
    expect(detectMedia(bytes(original, "Rest"), "a.docx")).toBeNull();
  });

  test("CSV und Text: UTF-8 mit BOM und Windows-1252 einschließlich Eurozeichen", () => {
    for (const ext of ["csv", "txt"]) {
      for (const data of [bytes("Hallo\tWelt\r\nÄÖÜ €"), bytes([0xef, 0xbb, 0xbf], "Hallo"), bytes([0xc4, 0x3b, 0x80, 0x0d, 0x0a])]) {
        expect(checkMediaUpload(data, `notiz.${ext}`).ok).toBe(true);
      }
    }
  });

  test("Text bleibt Text: UTF-16, Binärsteuerzeichen, ausführbare und erkannte Medien abgelehnt", () => {
    for (const ext of ["csv", "txt"]) {
      for (const data of [
        bytes([0xff, 0xfe, 65, 0]), bytes([0xfe, 0xff, 0, 65]), bytes([0xff, 0xfe, 65, 66]),
        bytes("MZ Text"), bytes([0x7f], "ELF"), bytes([0xcf, 0xfa, 0xed, 0xfe, 0]),
        PDF, GIF89, MP3_ID3, JPEG, PNG, officeDocument("docx"),
      ]) expect(detectMedia(data, `a.${ext}`)).toBeNull();
      for (const control of [...Array(32).keys(), 127].filter(b => ![9, 10, 13].includes(b))) {
        expect(detectMedia(bytes("Anfang", [control], "Ende"), `a.${ext}`)).toBeNull();
      }
    }
    expect(detectMedia(bytes([0xff, 0xfe, 65, 0]))).toBeNull();
  });

  test("HTML als .html/.htm/.svg gesperrt; als Text nur als Dokument angenommen", () => {
    const html = bytes("<!doctype html><script>alert(1)</script>");
    for (const ext of ["html", "htm", "svg"]) expect(detectMedia(html, `a.${ext}`)).toBeNull();
    expect(detectMedia(html, "Quelltext.txt")).toEqual({ kind: "document", mime: "text/plain", ext: "txt" });
  });

  test("Dokumente bis genau 20 MB, darüber deutsche Meldung mit Dokument statt PDF", () => {
    for (const ext of ["csv", "txt", "docx", "xlsx", "pptx"] as const) {
      for (const over of [0, 1]) {
        const limit = MEDIA_LIMITS.document + over;
        const data = ext === "csv" || ext === "txt" ? new Uint8Array(limit).fill(65) : (() => {
          const base = officeDocument(ext, [["padding", ""]]);
          return officeDocument(ext, [["padding", new Uint8Array(limit - base.length)]]);
        })();
        expect(data.length).toBe(limit);
        const result = checkMediaUpload(data, `datei.${ext}`);
        if (over) expect(result).toEqual({ ok: false, reason: "Datei zu groß: Dokument höchstens 20 MB." });
        else expect(result.ok).toBe(true);
      }
    }
  });

  test("Ablehnung nennt neue Typen, Namen/Endung, UTF-16-Ausweg und PDF", () => {
    const result = checkMediaUpload(bytes("MZ"), "getarnt.docx");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toContain("DOCX, XLSX, PPTX, CSV, TXT");
      expect(result.reason).toContain("Dateiname");
      expect(result.reason).toContain("UTF-16");
      expect(result.reason).toContain("Als PDF speichern.");
      expect(result.reason).not.toContain("Telegram");
    }
  });
});
