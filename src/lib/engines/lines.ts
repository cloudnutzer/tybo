/**
 * Zeilenleser für die JSON-Zeilen der Motoren (Claude stream-json, Codex,
 * OpenCode, agy). Eine Zeile, die über mehrere Chunks kommt, ein UTF-8-Zeichen,
 * das zwischen zwei Chunks geteilt ist, und eine letzte Zeile ohne
 * Zeilenumbruch (end) kommen jeweils vollständig an.
 */

export interface LineReader {
  push(chunk: Uint8Array): void;
  end(): void;
}

/** Fester Byte-Ring für das Ende von stderr. Dekodiert erst nach dem letzten Chunk. */
export function createByteTail(maxBytes: number): { push(chunk: Uint8Array): void; text(): string } {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new Error("Ungültige Puffergrenze");
  const buffer = new Uint8Array(maxBytes);
  let next = 0;
  let size = 0;
  return {
    push(chunk) {
      if (chunk.byteLength >= maxBytes) {
        buffer.set(chunk.subarray(chunk.byteLength - maxBytes));
        next = 0; size = maxBytes;
        return;
      }
      const first = Math.min(chunk.byteLength, maxBytes - next);
      buffer.set(chunk.subarray(0, first), next);
      buffer.set(chunk.subarray(first), 0);
      next = (next + chunk.byteLength) % maxBytes;
      size = Math.min(maxBytes, size + chunk.byteLength);
    },
    text() {
      const bytes = new Uint8Array(size);
      const start = (next - size + maxBytes) % maxBytes;
      const first = Math.min(size, maxBytes - start);
      bytes.set(buffer.subarray(start, start + first));
      bytes.set(buffer.subarray(0, size - first), first);
      return new TextDecoder().decode(bytes);
    },
  };
}

export class LineTooLongError extends Error {
  constructor(readonly maxBytes: number) {
    super(`Motor-Ausgabe enthält eine Zeile mit mehr als ${maxBytes} Bytes.`);
    this.name = "LineTooLongError";
  }
}

/** Ohne Grenzwert bleibt das Verhalten der bisherigen Motoren unverändert. */
export function createLineReader(onLine: (line: string) => void, maxLineBytes?: number): LineReader {
  if (maxLineBytes !== undefined) return boundedLineReader(onLine, maxLineBytes);
  const decoder = new TextDecoder();
  let pending = "";
  /** Gibt alle vollständigen Zeilen weiter und liefert den unvollständigen Rest */
  const emitComplete = (text: string): string => {
    let from = 0;
    for (let nl = text.indexOf("\n"); nl !== -1; nl = text.indexOf("\n", from)) {
      onLine(text.slice(from, nl));
      from = nl + 1;
    }
    return text.slice(from);
  };
  return {
    push(chunk) {
      pending = emitComplete(pending + decoder.decode(chunk, { stream: true }));
    },
    end() {
      const last = pending + decoder.decode();
      pending = "";
      if (last) onLine(last);
    },
  };
}

/** Prüft die Bytes vor dem Dekodieren und Anhängen, auch ohne abschließenden Zeilenumbruch. */
function boundedLineReader(onLine: (line: string) => void, maxBytes: number): LineReader {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new Error("Ungültige Zeilengrenze");
  let decoder = new TextDecoder();
  let pending = "";
  let size = 0;
  let failed = false;
  return {
    push(chunk) {
      if (failed) return;
      let from = 0;
      while (from < chunk.byteLength) {
        const newline = chunk.indexOf(10, from);
        const until = newline < 0 ? chunk.byteLength : newline;
        size += until - from;
        if (size > maxBytes) {
          pending = "";
          decoder = new TextDecoder();
          failed = true;
          throw new LineTooLongError(maxBytes);
        }
        pending += decoder.decode(chunk.subarray(from, until), { stream: true });
        if (newline < 0) return;
        const line = pending + decoder.decode();
        pending = ""; size = 0;
        onLine(line);
        from = newline + 1;
      }
    },
    end() {
      if (failed) return;
      const line = pending + decoder.decode();
      pending = ""; size = 0;
      if (line) onLine(line);
    },
  };
}
