/** Zusätzliche Prüfungen für selbst eingetragene Zugangsdaten (Issue #573). */
import type { SchemaProbeResult } from "../lib/schema-probe";
import { sessionKeyFor } from "../lib/store/message-rules";
import { supabaseHeaders } from "../lib/supabase-keys";
import type { HttpFetch } from "./context";
import type { ProbeResult } from "./providers";

export const SCHEMA_SQL_GUIDE = "docs/einrichtung.md#sql-dateien-in-reihenfolge";
export const FULL_SCHEMA_SQL_HINT = `Im SQL-Editor alle SQL-Dateien aus ${SCHEMA_SQL_GUIDE} in der angegebenen Reihenfolge ausführen.`;
export const MESSAGE_PROBE_PREFIX = "tybo-einrichtung: Nachrichten-Schreibprobe";

/** Erste fehlende Datei und Reparatur bleiben auch unter der 300-Zeichen-Grenze lesbar. */
export function manualSchemaNotice(result: SchemaProbeResult): string | null {
  if (result.state === "ok") return null;
  if (result.state === "unknown") return `Hinweis: Schema nicht vollständig prüfbar (${result.reason}). Den Verbindungstest später wiederholen.`;
  const count = result.missing.length;
  return `Der Datenbank fehlen ${count === 1 ? "1 Datei" : `${count} Dateien`}, zuerst ${result.missing[0]}. Im SQL-Editor ab dieser Datei alle späteren aus ${SCHEMA_SQL_GUIDE} in Reihenfolge ausführen.`;
}

/** Nur eine eindeutig zurückgegebene BIGSERIAL-id darf das Löschziel bestimmen. */
async function returnedId(res: Response): Promise<number | null> {
  const rows: unknown = await res.json().catch(() => null);
  const id = Array.isArray(rows) && rows.length === 1 ? rows[0]?.id : undefined;
  const n = typeof id === "string" && /^\d+$/.test(id) ? Number(id) : id;
  return typeof n === "number" && Number.isSafeInteger(n) && n > 0 ? n : null;
}

/**
 * Eigener Chat, kein echter Verlauf und kein Suchinhalt. Nach dem bestätigten
 * Löschen der Nachricht auch deren möglichen Eintrag aus dem Reindex-Trigger
 * entfernen. message_chunks wird durch ON DELETE CASCADE mit gelöscht.
 * Cloud und lokaler Ablauf rufen diese Probe nicht auf.
 */
export async function messageWriteProbe(fetch: HttpFetch, url: string, key: string): Promise<ProbeResult> {
  const base = `${url.replace(/\/+$/, "")}/rest/v1`;
  const headers = { ...supabaseHeaders(key), "Content-Type": "application/json", Prefer: "return=representation" };
  const chatId = `tybo-setup-probe:${crypto.randomUUID()}`;
  const leftover = `Möglicherweise blieb eine Testzeile in messages mit chat_id „${chatId}“ liegen. Im Tabelleneditor prüfen und von Hand löschen.`;
  let id: number | null;
  try {
    const res = await fetch(`${base}/messages`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        chat_id: chatId,
        role: "user",
        content: MESSAGE_PROBE_PREFIX,
        topic_id: null,
        session_key: sessionKeyFor(chatId),
        metadata: { display_only: true },
      }),
    });
    if (!res.ok) {
      const hint = res.status === 401 || res.status === 403 ? " Server-Schlüssel (sb_secret_… oder service_role) und Schreibrechte prüfen." : "";
      return { ok: false, message: `Nachrichten-Schreibprobe fehlgeschlagen (HTTP ${res.status}).${hint}` };
    }
    id = await returnedId(res);
  } catch {
    // Die Anfrage könnte angekommen sein. Ohne bestätigte id nie breit löschen.
    return { ok: false, message: `Supabase ist bei der Nachrichten-Schreibprobe nicht erreichbar. ${leftover}` };
  }
  if (id === null) return { ok: false, message: `Supabase nannte keine id der Testnachricht; sie wurde nicht gelöscht. ${leftover}` };

  try {
    const res = await fetch(`${base}/messages?id=eq.${id}`, { method: "DELETE", headers });
    if (!res.ok || (await returnedId(res)) !== id) {
      return { ok: false, message: `Löschen der Testnachricht (id ${id}) nicht bestätigt${res.ok ? "" : ` (HTTP ${res.status})`}. ${leftover}` };
    }
  } catch {
    return { ok: false, message: `Supabase ist beim Löschen der Testnachricht (id ${id}) nicht erreichbar. ${leftover}` };
  }

  // Auch display_only erzeugt während einer Umstellung einen Queue-Eintrag.
  // Erst nach bestätigtem Löschen der Nachricht darf dieser entfernt werden.
  const queue = `${base}/embedding_reindex_queue?tab=eq.messages&row_id=eq.${id}`;
  const queueLeftover = `In embedding_reindex_queue den Eintrag mit tab=messages und row_id=${id} prüfen und von Hand löschen.`;
  try {
    const deleted = await fetch(queue, { method: "DELETE", headers });
    await deleted.body?.cancel().catch(() => {});
    if (!deleted.ok) return { ok: false, message: `Testnachricht gelöscht, Bereinigung der Suchwarteschlange fehlgeschlagen (HTTP ${deleted.status}). ${queueLeftover}` };
    // Ein DELETE ohne Rechte kann eine leere Erfolgsliste liefern. Nur eine
    // anschließende leere Leseantwort bestätigt, dass kein Eintrag übrig ist.
    const checked = await fetch(`${queue}&select=row_id&limit=1`, { headers });
    const rows: unknown = await checked.json().catch(() => null);
    if (!checked.ok || !Array.isArray(rows) || rows.length !== 0) {
      return { ok: false, message: `Testnachricht gelöscht, Bereinigung der Suchwarteschlange nicht bestätigt. ${queueLeftover}` };
    }
  } catch {
    return { ok: false, message: `Testnachricht gelöscht, Suchwarteschlange nicht erreichbar. ${queueLeftover}` };
  }
  return { ok: true, message: "Nachrichten-Schreibprobe bestanden: Nachricht mit session_key angelegt und samt Sucheinträgen gelöscht." };
}
