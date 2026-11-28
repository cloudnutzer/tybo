import { expect, test } from "bun:test";
import { MAX_ATTACHMENT_BYTES } from "../src/web/attachments";
import { createFileRoutes, type FileRoutesDeps } from "../src/web/file-routes";
import { TEXT as TOPIC_TEXT } from "../src/web/topics";
import { UPLOAD_TEXT } from "../src/web/uploads";

const TOPIC = { id: "topic-42", title: "Beispiel", agent: "general", lastActivity: null };
const EMPTY_STORE: FileRoutesDeps["store"] = { listConversations: async () => [], getConversation: async () => null };

for (const [condition, status, error] of [
  ["unconfigured", 503, UPLOAD_TEXT.notConfigured],
  ["missing", 404, "Gespräch nicht gefunden"],
  ["closed", 409, TOPIC_TEXT.closed],
  ["name", 400, UPLOAD_TEXT.badName],
  ["length", 413, "Anfrage zu groß"],
] as const) {
  test(`Upload-Ablehnung ${condition}: Reihenfolge erhalten und Body vollständig verwerfen`, async () => {
    let finished = false;
    let cancelled = false;
    let chunks = 0;
    let saved = false;
    const lookups: unknown[] = [];
    const uploads: FileRoutesDeps["uploads"] = {
      save: async () => { saved = true; throw new Error("Darf nicht speichern"); },
      find: async () => null,
      conversationDir: async () => null,
    };
    const routes = createFileRoutes({
      uploads: condition === "unconfigured" ? undefined : uploads,
      store: EMPTY_STORE,
      telegram: {
        getConversation: async (id, options) => {
          lookups.push({ id, options });
          return condition === "missing" ? null : { ...TOPIC, ...(condition === "closed" ? { closed: true as const } : {}) };
        },
      },
      log: () => {},
    });
    // Alle früheren Fehler treffen zugleich auf einen zu großen deklarierten Body.
    // Der falsche Name darf weder fehlende Ablage noch Gespräch/Schließung überholen.
    const req = new Request("http://localhost/upload", {
      method: "POST",
      headers: { "content-length": String(MAX_ATTACHMENT_BYTES + 1), "x-file-name": condition === "length" ? "test.png" : "%" },
      body: new ReadableStream<Uint8Array>({
        pull(controller) {
          if (++chunks <= 3) controller.enqueue(new Uint8Array([chunks]));
          else { finished = true; controller.close(); }
        },
        cancel() { cancelled = true; },
      }, { highWaterMark: 0 }),
    });
    const response = await routes.uploadAttachment(req, TOPIC.id);
    expect(response.status).toBe(status);
    expect(await response.json()).toEqual({ error, ...(condition === "closed" ? { closed: true } : {}) });
    expect(finished).toBe(true);
    expect(cancelled).toBe(false);
    expect(saved).toBe(false);
    expect(lookups).toEqual(condition === "unconfigured" ? [] : [{ id: TOPIC.id, options: { activity: false } }]);
    expect(Object.keys(routes).sort()).toEqual(["downloadAttachment", "downloadFile", "uploadAttachment"]);
  });
}

test("Outbox bekommt ausschließlich die Gesprächskennungen des übergebenen Speichers", async () => {
  const id = crypto.randomUUID();
  const conversation = { id: crypto.randomUUID(), title: "Beispiel", agent: "general", createdAt: "", updatedAt: "" };
  const seen: unknown[] = [];
  const routes = createFileRoutes({
    store: { ...EMPTY_STORE, listConversations: async () => [conversation] },
    files: { dir: "/unused", source: { find: async (fileId, webIds) => { seen.push({ fileId, webIds }); return null; } } },
    log: () => {},
  });
  expect((await routes.downloadFile(id, false, null)).status).toBe(404);
  expect(seen).toEqual([{ fileId: id, webIds: [conversation.id] }]);
});

test("Fehler aus dem übergebenen Speicher nennen nur die Fehlerart", async () => {
  const logs: string[] = [];
  const routes = createFileRoutes({
    store: { ...EMPTY_STORE, listConversations: async () => { throw new TypeError("Privater Inhalt"); } },
    files: { dir: "/unused", source: { find: async () => { throw new Error("Darf nicht aufgerufen werden"); } } },
    log: message => logs.push(message),
  });
  const response = await routes.downloadFile(crypto.randomUUID(), false, null);
  expect(response.status).toBe(503);
  expect(await response.json()).toEqual({ error: "Datei gerade nicht abrufbar" });
  expect(logs).toEqual(["Datei-Eintrag nicht lesbar (TypeError)"]);
});
