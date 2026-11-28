import { expect, test } from "bun:test";
import { BodyTooLarge, discardBody, readLimitedBytes, readLimitedText } from "../src/web/route-http";

function request(parts: Uint8Array[], finished: () => void = () => {}): Request {
  let index = 0;
  return new Request("http://localhost/body", {
    method: "POST",
    body: new ReadableStream<Uint8Array>({
      pull(controller) {
        if (index < parts.length) controller.enqueue(parts[index++]);
        else { finished(); controller.close(); }
      },
      cancel() { throw new Error("Der Body muss vollständig gelesen werden"); },
    }, { highWaterMark: 0 }),
  });
}

test("begrenzter Leser zählt Bytes über Stückgrenzen und liest Übergröße vor dem Fehler zu Ende", async () => {
  const bytes = new TextEncoder().encode("Grüße");
  const parts = [bytes.slice(0, 3), bytes.slice(3, 5), bytes.slice(5)];
  expect(await readLimitedText(request(parts), bytes.length)).toBe("Grüße");
  let finished = false;
  await expect(readLimitedBytes(request(parts, () => { finished = true; }), bytes.length - 1)).rejects.toBeInstanceOf(BodyTooLarge);
  expect(finished).toBe(true);
});

test("Verwerfen liest auch nichtleere Bodies bis zum Ende", async () => {
  let finished = false;
  await discardBody(request([new Uint8Array([1]), new Uint8Array([2])], () => { finished = true; }));
  expect(finished).toBe(true);
  expect(await readLimitedBytes(new Request("http://localhost/empty"), 0)).toEqual(Buffer.alloc(0));
});

test("Lesefehler bleiben erhalten, beim ausdrücklichen Verwerfen bleiben sie folgenlos", async () => {
  const failure = new Error("Verbindung abgebrochen");
  function broken(): Request {
    return new Request("http://localhost/body", {
      method: "POST",
      body: new ReadableStream<Uint8Array>({ pull(controller) { controller.error(failure); } }),
    });
  }
  await expect(readLimitedBytes(broken(), 100)).rejects.toBe(failure);
  await expect(readLimitedText(broken(), 100)).rejects.toBe(failure);
  await expect(discardBody(broken())).resolves.toBeUndefined();
});
