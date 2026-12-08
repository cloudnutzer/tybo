/** Gesprächsgebundene Dateiliste. Der begrenzte Metadatenstand ermöglicht genaue Zählung und Entdoppelung. */
import type { ApiMessage } from "./chat";
import { CONVERSATION_FILE_FILTERS, deriveConversationFiles, fileRowOrder, filterConversationFiles, webFileMessage, type ConversationFile, type ConversationFileFilter, type FileMessage } from "./conversation-files";
import { errorName, json, methodNotAllowed } from "./route-http";
import { isConversationId, type ConversationStore } from "./store";
import { parseBeforeCursor, parseTelegramConversationId, type TelegramSource } from "./telegram";

export const FILE_READ_PAGE_SIZE = 500;
export const FILE_ROW_LIMIT = 10_000;
export const FILE_LIST_PAGE_SIZE = 50;
const CACHE_MS = 30_000;
const CACHE_LIMIT = 16;

interface FileListingDeps {
  store: Pick<ConversationStore, "getConversation" | "getFileMessages">;
  telegram?: Pick<TelegramSource, "getConversation" | "filePage">;
  decorate: (id: string, message: ApiMessage) => Promise<ApiMessage>;
  log: (message: string) => void;
  now?: () => number;
}

/** Die Obergrenze ist ausdrücklich ein Fehler, nie eine unbemerkt gekürzte Gesamtliste. */
async function telegramFileRows(source: NonNullable<FileListingDeps["telegram"]>, id: string): Promise<FileMessage[]> {
  if (!source.filePage) throw new Error("Dateiverzeichnis nicht eingerichtet");
  const rows: FileMessage[] = [];
  let before: { createdAt: string; id: string } | undefined;
  for (;;) {
    const page = await source.filePage(id, { limit: FILE_READ_PAGE_SIZE, before });
    if (!page) throw new Error("Gespräch während des Lesens entfernt");
    rows.push(...page);
    if (rows.length > FILE_ROW_LIMIT) throw new Error("Dateiverzeichnis überschreitet die Lesegrenze");
    if (page.length < FILE_READ_PAGE_SIZE) return rows;
    const last = page.at(-1)!;
    if (before?.id === last.id && before.createdAt === last.createdAt) throw new Error("Dateicursor ohne Fortschritt");
    before = { createdAt: last.createdAt, id: last.id };
  }
}

/** 50 Nachrichten pro Seite: alle Anhänge einer Nachricht behalten dasselbe Sprungziel. */
export function conversationFilePage(entries: ConversationFile[], before?: string): { files: ConversationFile[]; nextCursor: string | null } {
  const [at, id] = before?.split("|") ?? [];
  const candidates = before ? entries.filter(entry => {
    const time = entry.createdAt.replace(/\.(\d{3})Z$/, ".$1000Z");
    const cursorTime = at!.replace(/\.(\d{3})Z$/, ".$1000Z");
    return time < cursorTime || (time === cursorTime && fileRowOrder(entry.rowId) < fileRowOrder(id!));
  }) : entries;
  const rows = new Set<string>();
  const files: ConversationFile[] = [];
  for (const entry of candidates) {
    if (!rows.has(entry.rowId) && rows.size === FILE_LIST_PAGE_SIZE) break;
    rows.add(entry.rowId);
    files.push(entry);
  }
  const last = files.at(-1);
  return { files, nextCursor: last && files.length < candidates.length ? `${last.createdAt}|${last.rowId}` : null };
}

async function decorateFile(deps: FileListingDeps, id: string, entry: ConversationFile): Promise<ConversationFile> {
  const message: ApiMessage = { id: entry.messageId, createdAt: entry.createdAt, role: entry.uploaded ? "user" : "assistant", text: "" };
  if (entry.uploaded) message.attachments = [{ ...entry.file, kind: entry.kind as "image" | "document" | "audio" | "video" }];
  else message.file = entry.file;
  const checked = await deps.decorate(id, message);
  const expired = entry.uploaded ? checked.attachments?.[0]?.expired : checked.file?.expired;
  return { ...entry, file: { ...entry.file, ...(expired ? { expired: true } : {}) } };
}

export function createConversationFileRoutes(deps: FileListingDeps) {
  const cache = new Map<string, { at: number; entries: Promise<ConversationFile[]> }>();
  const now = deps.now ?? Date.now;

  async function read(id: string): Promise<ConversationFile[]> {
    const rows = parseTelegramConversationId(id)
      ? await telegramFileRows(deps.telegram!, id)
      : (await deps.store.getFileMessages(id)).map(webFileMessage);
    // Bei JSONL zählen ebenfalls nur Dateizeilen; reine Texte verbrauchen das Limit nicht.
    const entries = deriveConversationFiles(id, rows);
    if (new Set(entries.map(entry => entry.rowId)).size > FILE_ROW_LIMIT) throw new Error("Dateiverzeichnis überschreitet die Lesegrenze");
    return entries;
  }

  function snapshot(id: string, fresh: boolean): Promise<ConversationFile[]> {
    const previous = cache.get(id);
    if (!fresh && previous && now() - previous.at < CACHE_MS) return previous.entries;
    cache.delete(id);
    while (cache.size >= CACHE_LIMIT) cache.delete(cache.keys().next().value!);
    const entries = read(id);
    cache.set(id, { at: now(), entries });
    void entries.catch(() => { if (cache.get(id)?.entries === entries) cache.delete(id); });
    return entries;
  }

  async function handle(req: Request, id: string, method: string): Promise<Response> {
    if (method !== "GET") return methodNotAllowed("GET");
    const params = new URL(req.url).searchParams;
    const raw = params.get("before");
    const before = raw === null ? undefined : parseBeforeCursor(raw);
    if (raw !== null && (!before || !before.includes("|"))) return json({ error: "Ungültiger Dateicursor" }, 400);
    const filter = params.get("filter") ?? "all";
    const search = (params.get("q") ?? "").trim();
    if (!(CONVERSATION_FILE_FILTERS as readonly string[]).includes(filter) || search.length > 120) return json({ error: "Ungültiger Dateifilter oder zu langer Suchtext" }, 400);
    try {
      const conversation = parseTelegramConversationId(id)
        ? await deps.telegram?.getConversation(id, { activity: false, strict: true })
        : isConversationId(id) ? await deps.store.getConversation(id) : null;
      if (!conversation) { cache.delete(id); return json({ error: "Gespräch nicht gefunden" }, 404); }
      const entries = await snapshot(id, params.get("count") === "1" || params.get("fresh") === "1");
      if (params.get("count") === "1") return json({ total: entries.length, keys: entries.map(entry => entry.key) });
      const matches = filterConversationFiles(entries, filter as ConversationFileFilter, search);
      const page = conversationFilePage(matches, before ?? undefined);
      const files = await Promise.all(page.files.map(entry => decorateFile(deps, id, entry)));
      return json({ total: entries.length, matched: matches.length, files, nextCursor: page.nextCursor });
    } catch (error) {
      deps.log(`Dateiverzeichnis nicht lesbar (${errorName(error)})`);
      return json({ error: "Dateien gerade nicht lesbar. Bitte erneut versuchen." }, 503);
    }
  }
  return { handle };
}

export type ConversationFileRoutes = ReturnType<typeof createConversationFileRoutes>;
