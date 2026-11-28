/** Herkunft je Gespräch, unabhängig von Agent, Motor und Resume-Modus (#580). */
import { mkdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { atomicWriteFile } from "./atomic-file";
import { acquireFileLock, releaseFileLock } from "./file-lock";
import { sessionEpoch, SESSION_IDLE_MS } from "./session-manager";

type Origin = { foreignSeen: boolean; lastActivity: number };
type Origins = Record<string, Origin>;
const uncertain = new Set<string>();
let testFile: string | undefined;
const filePath = () => testFile ?? process.env.TYBO_CONVERSATION_ORIGIN_PATH ?? join(process.cwd(), "data", "conversation-origin.json");

export function setConversationOriginFileForTests(path?: string): void { testFile = path; }

async function readOrigins(file: string): Promise<Origins> {
  let raw: unknown;
  try { raw = JSON.parse(await readFile(file, "utf8")); }
  catch (error: any) { if (error.code === "ENOENT") return {}; throw error; }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Ungültige Gesprächsherkunft");
  for (const value of Object.values(raw)) {
    if (!value || typeof value.foreignSeen !== "boolean" || !Number.isFinite(value.lastActivity)) {
      throw new Error("Ungültige Gesprächsherkunft");
    }
  }
  return raw as Origins;
}

/** Ein Lesefehler gibt niemals direktes Schreiben frei; hier keine Leerlauf-Löschung. */
export async function conversationHasForeign(key: string): Promise<boolean> {
  try { return uncertain.has(`${filePath()}:${key}`) || ((await readOrigins(filePath()))[key]?.foreignSeen ?? false); }
  catch { return true; }
}

/**
 * Vor dem ersten Modellaufruf begin setzen. Nachfolgende Beobachtungen desselben
 * Turns verlängern die Aktivität, auch nach einem Zeitlimit. Ein alter Turn nach
 * /new darf weder das neue Gespräch markieren noch direkt schreiben.
 */
export async function observeConversation(
  key: string, foreign: boolean, epoch = sessionEpoch(key), begin = false, now = Date.now(),
): Promise<boolean> {
  const file = filePath();
  let lock: Awaited<ReturnType<typeof acquireFileLock>> | undefined;
  try {
    await mkdir(dirname(file), { recursive: true });
    lock = await acquireFileLock(`${file}.lock`);
    const origins = await readOrigins(file);
    if (sessionEpoch(key) !== epoch) return true;
    const previous = origins[key];
    const expired = begin && previous && now - previous.lastActivity > SESSION_IDLE_MS;
    const foreignSeen = foreign || uncertain.has(`${file}:${key}`) || (!expired && !!previous?.foreignSeen);
    origins[key] = { foreignSeen, lastActivity: now };
    await atomicWriteFile(file, JSON.stringify(origins, null, 2));
    return foreignSeen;
  } catch {
    if (sessionEpoch(key) === epoch) uncertain.add(`${file}:${key}`);
    console.warn("[Herkunft] Gesprächsherkunft nicht verfügbar, Merk-Tags bleiben Vorschläge.");
    return true;
  } finally { if (lock) await releaseFileLock(`${file}.lock`, lock); }
}

/** Nur /new bzw. Löschen des Gesprächs; Motorwechsel behalten die Herkunft. */
export async function resetConversationOrigin(key: string): Promise<void> {
  const file = filePath();
  await mkdir(dirname(file), { recursive: true });
  const lock = await acquireFileLock(`${file}.lock`);
  try {
    const origins = await readOrigins(file);
    delete origins[key];
    await atomicWriteFile(file, JSON.stringify(origins, null, 2));
    uncertain.delete(`${file}:${key}`);
  } finally { await releaseFileLock(`${file}.lock`, lock); }
}
