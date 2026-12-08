import { expect, test } from "bun:test";
import { createByteTail, createLineReader, LineTooLongError } from "../src/lib/engines/lines";
const enc = new TextEncoder();

test("Byte-Ring behält bei allen Chunk-Größen nur das Ende, auch bei UTF-8 und Überlauf", () => {
  const bytes = enc.encode("Älterer Anfang\n".repeat(20) + "AGY_ERROR: Grüße 😀\n");
  for (const limit of [1, 8, 32, bytes.length, bytes.length + 20]) {
    const expected = new TextDecoder().decode(bytes.subarray(Math.max(0, bytes.length - limit)));
    for (const chunkSize of [1, 3, 7, 32, bytes.length]) {
      const tail = createByteTail(limit);
      expect(tail.text()).toBe("");
      for (let from = 0; from < bytes.length; from += chunkSize) tail.push(bytes.subarray(from, from + chunkSize));
      expect(tail.text()).toBe(expected);
    }
  }
});

test("begrenzter Leser: UTF-8 über Chunks, mehrere Zeilen, CRLF und letzte Zeile", () => {
  const lines: string[] = [];
  const reader = createLineReader(line => lines.push(line), 8);
  for (const byte of enc.encode("ä😀\r\n\n12345678\nEnde")) reader.push(new Uint8Array([byte]));
  reader.end();
  expect(lines).toEqual(["ä😀\r", "", "12345678", "Ende"]);
});

test("Grenze gilt in Bytes vor dem Anhängen, auch über Chunks und ohne Newline", () => {
  const lines: string[] = [];
  const reader = createLineReader(line => lines.push(line), 4);
  reader.push(enc.encode("ä")); reader.push(enc.encode("ä"));
  expect(() => reader.push(enc.encode("x"))).toThrow(LineTooLongError);
  reader.end();
  expect(lines).toEqual([]);
});

test("viele kurze Zeilen dürfen zusammen größer als die Zeilengrenze sein", () => {
  const lines: string[] = [];
  const reader = createLineReader(line => lines.push(line), 4);
  reader.push(enc.encode("abcd\n".repeat(100))); reader.end();
  expect(lines).toHaveLength(100);
});

test("ohne Grenzwert bleibt eine große Zeile zulässig", () => {
  const lines: string[] = [];
  const reader = createLineReader(line => lines.push(line));
  const line = "x".repeat(2_000_000);
  reader.push(enc.encode(line)); reader.end();
  expect(lines).toEqual([line]);
});
