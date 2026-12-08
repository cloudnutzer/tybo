/** HTTP-Vertrag der Inbox, ohne Bot, Modell oder Netzabhängigkeiten. */
import { afterEach, expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInboxRoute, INBOX_BODY_BYTES } from "../src/web/inbox";
import { cacheInboxResult, type InboxInput, type InboxResult, type InboxPort } from "../src/web/inbox-types";
import { parseInboxMultipart } from "../src/web/inbox-multipart";
import { UploadStore } from "../src/web/uploads";
import { MEDIA_LIMITS } from "../src/web/media-check";
import { PDF, PNG, padTo } from "./media-fixture";

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});
const auth = { session: "browser-test", source: "web" as const, tunneled: false, isAuthorized: () => true };

async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), "tybo-inbox-http-"));
  dirs.push(dir);
  const uploads = new UploadStore({ dir, log: () => {} });
  const inputs: InboxInput[] = [];
  const results = new Map<string, { result: Promise<InboxResult>; finish(r: InboxResult): void }>();
  const port: InboxPort = {
    closing: () => false,
    available: () => true,
    journal: {
      reserve(session, key) {
        const id = `${session}:${key}`;
        const old = results.get(id);
        if (old) return { kind: "existing", result: old.result };
        let finish!: (r: InboxResult) => void;
        results.set(id, {
          result: new Promise((resolve) => {
            finish = resolve;
          }),
          finish: (r) => finish(r),
        });
        return { kind: "new", id };
      },
      finish(id, r) {
        results.get(id)?.finish(r);
        if (!cacheInboxResult(r.status)) results.delete(id);
      },
      stageUpload() {},
      clearUploads() {},
    },
    async accept(input) {
      inputs.push(input);
      return {
        status: 202,
        body: { conversationId: input.conversation.id, messageId: `web-${crypto.randomUUID()}`, queued: false },
      };
    },
  };
  const route = createInboxRoute({
    port,
    uploads,
    target: async (id) =>
      ["dm", "topic-2", "topic-3"].includes(id) ? { id, agent: "general", closed: id === "topic-3" } : null,
  });
  const send = (
    body: BodyInit = form({ text: "Notiz" }),
    key = crypto.randomUUID() as string,
    headers: Record<string, string> = {},
  ) =>
    route(
      new Request("http://localhost/api/inbox", {
        method: "POST",
        body,
        headers: { "idempotency-key": key, ...headers },
      }),
      auth,
    );
  return { dir, uploads, inputs, port, route, send };
}
function form(values: Record<string, string | undefined> = {}, count = 0) {
  const data = new FormData();
  for (const [k, v] of Object.entries(values)) {
    if (v !== undefined) data.append(k, v);
  }
  for (let i = 0; i < count; i++)
    data.append("files", new Blob([new Uint8Array(PNG)], { type: "text/html" }), `bild-${i}.png`);
  return data;
}
function raw(disposition: string, content = "Inhalt", field = "files") {
  return Buffer.from(
    `--probe\r\nContent-Disposition: form-data; name="${field}"${disposition}\r\n\r\n${content}\r\n--probe--\r\n`,
  );
}
const multipart = { "content-type": "multipart/form-data; boundary=probe" };

test("Notiz und Link: getrimmt, ein Leerabsatz, Ziel dm, 202 mit endgültiger ID", async () => {
  const f = await fixture();
  const res = await f.send(form({ text: "  Schau bitte \n", url: " https://example.com/x " }));
  expect(res.status).toBe(202);
  expect(await res.json()).toMatchObject({ conversationId: "dm", queued: false });
  expect(f.inputs[0]).toMatchObject({ text: "Schau bitte\n\nhttps://example.com/x", source: "web", fileOnly: false });
});

for (const values of [
  { text: "" },
  { text: "x", url: "ftp://example.com" },
  { text: "x", url: "//example.com" },
  { text: "x", url: "https://example.com/" + "x".repeat(2048) },
  { text: "x", fileOnly: "" },
  { text: "x", fileOnly: "TRUE" },
  { text: "x", approvalId: "abc" },
  { text: "😀".repeat(200_000), url: "https://example.com" },
])
  test(`Ungültige Felder: ${Object.keys(values).join(",")}, ${String(values.fileOnly)}`, async () => {
    const f = await fixture();
    expect((await f.send(form(values))).status).toBe(400);
    expect(f.inputs).toHaveLength(0);
  });

test("Doppelte Felder, Text als files und Datei als Text abgelehnt", async () => {
  const f = await fixture();
  const duplicate = form({ text: "eins" });
  duplicate.append("text", "zwei");
  const wrongFile = form({ files: "Text" });
  const wrongText = new FormData();
  wrongText.append("text", new Blob([new Uint8Array(PNG)]), "f.png");
  for (const body of [duplicate, wrongFile, wrongText]) expect((await f.send(body)).status).toBe(400);
});

test("Drei und fünf Dateien gehören zu einer Nachricht, sechste ohne Teilablage", async () => {
  const f = await fixture();
  for (const n of [3, 5]) {
    expect((await f.send(form({}, n))).status).toBe(202);
    expect(f.inputs.at(-1)!.attachments.map((a) => a.name)).toEqual(
      Array.from({ length: n }, (_, i) => `bild-${i}.png`),
    );
    for (const a of f.inputs.at(-1)!.attachments) expect((await f.uploads.find("dm", a.id))?.state).toBe("sent");
  }
  const before = await readdir(join(f.dir, "dm"));
  expect((await f.send(form({}, 6))).status).toBe(400);
  expect(await readdir(join(f.dir, "dm"))).toEqual(before);
});

test("Slash-Text und fileOnly werden nur an Annahme-Port übergeben", async () => {
  const f = await fixture();
  for (const text of ["/stop", "/goal lernen", "/b64 Inhalt", "ja"]) {
    expect((await f.send(form({ text, fileOnly: "true" }, 1))).status).toBe(202);
    expect(f.inputs.at(-1)).toMatchObject({ text, fileOnly: true });
  }
});

test("Ziel und Format: leer/unbekannt 404, geschlossen 409, Format 415, Boundary 400", async () => {
  const f = await fixture();
  for (const conversationId of ["", "web", "topic-99"])
    expect((await f.send(form({ text: "x", conversationId }))).status).toBe(404);
  const closed = await f.send(form({ text: "x", conversationId: "topic-3", fileOnly: "true" }));
  expect(closed.status).toBe(409);
  expect(await closed.json()).toHaveProperty("closed", true);
  expect((await f.send("x")).status).toBe(415);
  expect((await f.send("x", crypto.randomUUID(), { "content-type": "multipart/form-data" })).status).toBe(400);
});

test("filename*: UTF-8, Pfadschutz, NFC, Prozentzeichen, leere Namen und fehlerhafte Kodierung", async () => {
  const f = await fixture();
  for (const [disposition, name] of [
    ['; filename="100%.txt"', "100%.txt"],
    ['; filename="100%25.txt"', "100%25.txt"],
    ["; filename*=UTF-8''%2Ftmp%2FGr%C3%BC%C3%9Fe.txt", "Grüße.txt"],
    ["; filename=\"fallback.txt\"; filename*=UTF-8''a%CC%88%00%0A%202.txt", "ä 2.txt"],
  ]) {
    expect((await f.send(raw(disposition), crypto.randomUUID(), multipart)).status).toBe(202);
    expect(f.inputs.at(-1)!.attachments[0].name).toBe(name);
  }
  expect((await f.send(raw("; filename*=UTF-8''bad%FF.txt"), crypto.randomUUID(), multipart)).status).toBe(400);
  const emptyName = await parseInboxMultipart(raw('; filename=""', "%PDF-1"), multipart["content-type"]);
  expect(emptyName.files).toHaveLength(1);
  expect(emptyName.files[0].name).toBeUndefined();
  expect((await f.send(raw(`; filename="${"a".repeat(121)}.txt"`), crypto.randomUUID(), multipart)).status).toBe(415);
});

test("Leere/unerlaubte Datei rollt auch vorherige Uploads zurück; MIME wird ignoriert", async () => {
  const f = await fixture();
  for (const content of ["", "<html>verboten</html>"]) {
    const data = form({}, 1);
    data.append("files", new Blob([content]), "f.html");
    expect((await f.send(data)).status).toBe(content ? 415 : 400);
    expect(await readdir(join(f.dir, "dm"))).toEqual([]);
  }
});

test("Offene Oberflächen-Uploads zählen mit; Rückabwicklung lässt fremde Dateien bestehen", async () => {
  const f = await fixture();
  for (let n = 0; n < 19; n++) expect((await f.uploads.save("dm", PNG, `alt-${n}.png`)).ok).toBe(true);
  const before = (await readdir(join(f.dir, "dm"))).sort();
  expect((await f.send(form({}, 2))).status).toBe(409);
  expect((await readdir(join(f.dir, "dm"))).sort()).toEqual(before);
  expect(f.inputs).toEqual([]);
});

for (const fault of ["save", "claim", "accept"] as const)
  test(`Fehler bei ${fault}: neue IDs sofort entfernt, Wiederholung nach 503 arbeitet erneut`, async () => {
    const f = await fixture();
    const other = await f.uploads.save("dm", PNG, "vorhanden.png");
    if (!other.ok) throw Error();
    const save = f.uploads.save.bind(f.uploads),
      claim = f.uploads.claim.bind(f.uploads),
      accept = f.port.accept;
    let saved = 0;
    if (fault === "save")
      f.uploads.save = async (...args) => {
        if (++saved === 2) throw Error("Ablage fehlt");
        return save(...args);
      };
    if (fault === "claim")
      f.uploads.claim = async (...args) => {
        await claim(...args);
        throw Error("Claim-Antwort verloren");
      };
    if (fault === "accept")
      f.port.accept = async () => {
        throw Error("Journal nicht schreibbar");
      };
    const key = crypto.randomUUID();
    expect((await f.send(form({}, 3), key)).status).toBe(503);
    expect(await readdir(join(f.dir, "dm"))).toHaveLength(1);
    expect(await f.uploads.find("dm", other.attachment.id)).not.toBeNull();
    expect(f.inputs).toHaveLength(0);
    f.uploads.save = save;
    f.uploads.claim = claim;
    f.port.accept = accept;
    expect((await f.send(form({}, 3), key)).status).toBe(202);
    expect(f.inputs).toHaveLength(1);
  });

test("Fehlender Inbox-Port oder Chat: 503 ohne Nachricht; endgültiger Fehler bleibt gemerkt", async () => {
  const f = await fixture();
  const unavailable = createInboxRoute({ target: async () => null });
  const req = new Request("http://localhost/api/inbox", {
    method: "POST",
    body: "x",
    headers: { "idempotency-key": crypto.randomUUID() },
  });
  expect((await unavailable(req, auth)).status).toBe(503);
  expect(req.bodyUsed).toBe(true);
  f.port.available = () => false;
  expect((await f.send(form({ text: "x" }))).status).toBe(503);
  f.port.available = () => true;
  const key = crypto.randomUUID();
  const invalid = await f.send(form({ fileOnly: "" }), key);
  const repeat = await f.send(form({ text: "korrigiert" }), key);
  expect(invalid.status).toBe(400);
  expect(repeat.status).toBe(400);
  expect(await repeat.json()).toEqual(await invalid.json());
  expect(f.inputs).toEqual([]);
});

test("PDF 20.000.000 und 20 MiB gehen; 20 MiB + 1 ergibt JSON-413", async () => {
  const f = await fixture();
  for (const size of [20_000_000, MEDIA_LIMITS.document, MEDIA_LIMITS.document + 1]) {
    const data = new FormData();
    data.append("files", new Blob([new Uint8Array(padTo(PDF, size))], { type: "image/png" }), "f.pdf");
    const res = await f.send(data);
    expect(res.status).toBe(size > MEDIA_LIMITS.document ? 413 : 202);
    expect(res.headers.get("content-type")).toContain("application/json");
  }
});

test("Parallele Wiederholung liest keinen Multipart-Body und wartet nur auf die Annahme", async () => {
  const f = await fixture();
  const key = crypto.randomUUID();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const accept = f.port.accept;
  f.port.accept = async (input) => {
    await gate;
    return accept(input);
  };
  const first = f.send(form({ text: "eins" }, 1), key);
  while (!(await readdir(join(f.dir, "dm")).catch(() => [])).length) await Bun.sleep(1);
  const repeat = f.send("kein Multipart", key.toUpperCase());
  release();
  const a = await first,
    b = await repeat;
  expect(a.status).toBe(202);
  expect(b.status).toBe(202);
  expect(await a.json()).toEqual(await b.json());
  expect(f.inputs).toHaveLength(1);
  expect((await f.send("anders", key)).status).toBe(202);
});

test("Fehler vor Parser verwerfen den Body: Anmeldung, Methode, Schlüssel, closing, Länge", async () => {
  const f = await fixture();
  for (const kind of ["auth", "method", "key", "closing", "length"] as const) {
    let consumed = 0;
    const body = new ReadableStream({
      pull(c) {
        consumed++;
        c.enqueue(new Uint8Array([1]));
        c.close();
      },
    });
    f.port.closing = () => kind === "closing";
    const req = new Request("http://localhost/api/inbox", {
      method: kind === "method" ? "PUT" : "POST",
      body,
      headers: {
        "idempotency-key": kind === "key" ? "no" : crypto.randomUUID(),
        ...(kind === "length" ? { "content-length": String(INBOX_BODY_BYTES + 1) } : {}),
      },
    });
    const res = await f.route(req, { ...auth, isAuthorized: () => kind !== "auth" });
    expect(res.status).toBe({ auth: 401, method: 405, key: 400, closing: 503, length: 413 }[kind]);
    expect(consumed).toBe(1);
    expect(req.bodyUsed).toBe(true);
  }
});

test("Vollständige Bodies exakt 95 MiB minus/eins/plus: Stream-Grenze vor Parser, auch ohne oder mit zu kleiner Länge", async () => {
  const f = await fixture();
  const buffer = Buffer.alloc(INBOX_BODY_BYTES + 1);
  const heads = Array.from({ length: 5 }, (_, i) =>
    Buffer.from(`--large\r\nContent-Disposition: form-data; name="files"; filename="f${i}.pdf"\r\n\r\n`),
  );
  const tail = Buffer.from("--large--\r\n");
  const overhead = heads.reduce((n, h) => n + h.length + 2, 0) + tail.length;
  for (const size of [INBOX_BODY_BYTES - 1, INBOX_BODY_BYTES, INBOX_BODY_BYTES + 1]) {
    buffer.fill(0);
    let pos = 0;
    for (let i = 0; i < 5; i++) {
      heads[i].copy(buffer, pos);
      pos += heads[i].length;
      const payload = Math.floor((size - overhead) / 5) + (i < (size - overhead) % 5 ? 1 : 0);
      buffer.write("%PDF-1.7", pos);
      pos += payload;
      buffer.write("\r\n", pos);
      pos += 2;
    }
    tail.copy(buffer, pos);
    expect(pos + tail.length).toBe(size);
    const headers: Record<string, string> = {
      "content-type": "multipart/form-data; boundary=large",
      "idempotency-key": crypto.randomUUID(),
    };
    if (size === INBOX_BODY_BYTES) headers["content-length"] = "1";
    const req = new Request("http://localhost/api/inbox", { method: "POST", body: buffer.subarray(0, size), headers });
    req.formData = async () => {
      throw Error("Unbegrenzter Parser darf nie laufen");
    };
    const res = await f.route(req, auth);
    expect(res.status).toBe(size > INBOX_BODY_BYTES ? 413 : 202);
    expect(res.headers.get("content-type")).toContain("application/json");
    for (const input of f.inputs.splice(0))
      await f.uploads.removeIds(
        "dm",
        input.attachments.map((a) => a.id),
      );
  }
  for (const declared of ["1", String(INBOX_BODY_BYTES + 1)]) {
    const res = await f.send(buffer, crypto.randomUUID(), {
      "content-type": "multipart/form-data; boundary=large",
      "content-length": declared,
    });
    expect(res.status).toBe(413);
  }
});
