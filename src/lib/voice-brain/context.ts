/**
 * Schlanker Kontext fuer Sprachgespraeche: Agent-Prompt, Profil, Memory und
 * die letzten Nachrichten. Profil und Nachrichten einmal pro Gespraech geladen
 * (Cache mit TTL), nicht pro Turn. Aus src/voice-bridge.ts herausgelöst (Issue #255).
 *
 * Der Cache gilt je Chat-ID und Topic: die Brücke ruft mit TELEGRAM_USER_ID
 * ohne Topic, der Telefonhörer später mit Chat und Topic des Gesprächs.
 * Alle Daten kommen über deps, damit Tests ohne Datenbank auskommen.
 *
 * Das Memory kommt bei jedem load frisch aus dem Speicher (Issue #520), nie aus
 * dem Kontext- oder Prompt-Cache. Die Aufrufer lesen mit getFreshMemoryContext:
 * Datei vollständig, Supabase mit Standardbudget. Archiviert wird in anderen
 * Prozessen; dank frischer Lesezugriffe fehlt Archiviertes schon in der nächsten
 * Anfrage, ohne ein Signal zu brauchen. Scheitern die Zugriffe, fehlt der
 * Abschnitt; ein alter Stand kommt auch dann nicht in den Prompt.
 *
 * Aufträge (Issue #914): Mit getRecentJobs kommen die Jobs der letzten 24
 * Stunden aus allen Gesprächen dazu, geladen mit dem Rest des Rahmens und
 * höchstens JOBS_TIMEOUT_MS lang. So kennt der Hörer auch, was in einem
 * anderen Topic beauftragt oder geliefert wurde.
 */

export interface VoiceContextMessage {
  role: string;
  content: string;
  created_at?: string;
}

export interface VoiceContextDeps {
  getUserProfile: () => Promise<string>;
  /** Frisch aus dem Store, ohne den Fünf-Minuten-Speicher des Prompt-Builders */
  getMemoryContext: () => Promise<string>;
  getRecentMessages: (chatId: string, limit: number, topicId?: number | null) => Promise<VoiceContextMessage[]>;
  /**
   * Aufträge der letzten 24 Stunden aus allen Gesprächen (Issue #914), schon
   * als Text (./jobs.ts). Fehlt die Funktion, wirft sie oder dauert sie länger
   * als JOBS_TIMEOUT_MS, fehlt der Abschnitt; das Gespräch läuft weiter.
   */
  getRecentJobs?: () => Promise<string>;
  /** Zeitzone fuer "CURRENT TIME", Standard Europe/Berlin */
  timeZone?: string;
  now?: () => number;
  log?: (line: string) => void;
}

export interface VoiceContextOptions {
  agent: { systemPrompt: string };
  /** Lebensdauer eines geladenen Kontexts, Standard 10 Minuten */
  ttlMs?: number;
  /** Jobliste höchstens so lange laden, Standard JOBS_TIMEOUT_MS */
  jobsTimeoutMs?: number;
  deps: VoiceContextDeps;
}

export interface VoiceContext {
  load(chatId: string, topicId?: number | null): Promise<string>;
  /** Mit Topic nur dieses, ohne Topic alle Einträge der Chat-ID (z. B. nach neuen Merk-Einträgen) */
  invalidate(chatId: string, topicId?: number | null): void;
}

export const VOICE_CONTEXT_TTL_MS = 10 * 60_000;
const RECENT_LIMIT = 20;
/** Jobliste höchstens so lange laden, sonst ohne sie weiter */
export const JOBS_TIMEOUT_MS = 2_000;

function relTime(iso: string | undefined, now: number): string {
  if (!iso) return "";
  const mins = Math.max(0, Math.round((now - new Date(iso).getTime()) / 60_000));
  if (mins < 60) return `${mins}m`;
  if (mins < 60 * 24) return `${Math.round(mins / 60)}h`;
  return `${Math.round(mins / 60 / 24)}d`;
}

const cacheKey = (chatId: string, topicId?: number | null) => `${chatId}\u0000${topicId ?? ""}`;

export function createVoiceContext({ agent, ttlMs = VOICE_CONTEXT_TTL_MS, jobsTimeoutMs = JOBS_TIMEOUT_MS, deps }: VoiceContextOptions): VoiceContext {
  const now = deps.now ?? Date.now;
  const cache = new Map<string, { compose: (memory: string) => string; at: number }>();
  const freshMemory = () => deps.getMemoryContext().catch(() => "");
  /** Jobliste mit Zeitlimit; Fehler und Zeitablauf lassen nur den Abschnitt weg */
  const recentJobs = async (): Promise<string> => {
    if (!deps.getRecentJobs) return "";
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<string>((resolve) => {
      timer = setTimeout(() => {
        deps.log?.(`Aufträge nicht geladen: länger als ${jobsTimeoutMs} ms`);
        resolve("");
      }, jobsTimeoutMs);
    });
    const loading = deps.getRecentJobs().catch((e) => {
      deps.log?.(`Aufträge nicht geladen (${e instanceof Error ? e.name : typeof e})`);
      return "";
    });
    try {
      return await Promise.race([loading, timeout]);
    } finally {
      clearTimeout(timer);
    }
  };

  /** Alles außer dem Memory; das Ergebnis setzt den Kontext mit dem jeweils frischen Memory zusammen */
  async function buildFrame(chatId: string, topicId?: number | null): Promise<(memory: string) => string> {
    const [profile, recent, jobs] = await Promise.all([
      deps.getUserProfile().catch(() => ""),
      chatId
        ? (topicId == null ? deps.getRecentMessages(chatId, RECENT_LIMIT) : deps.getRecentMessages(chatId, RECENT_LIMIT, topicId)).catch(() => [])
        : Promise.resolve([]),
      recentJobs(),
    ]);
    const at = now();
    const recentText = recent
      .map((m) => `[${relTime(m.created_at, at)}] ${m.role === "user" ? "User" : "Bot"}: ${m.content.replace(/\s+/g, " ").slice(0, 300)}`)
      .join("\n");
    const time = new Date(at).toLocaleString("de-DE", { timeZone: deps.timeZone || "Europe/Berlin", dateStyle: "full", timeStyle: "short" });
    return memory =>
      [
        agent.systemPrompt,
        profile ? `## USER PROFILE\n${profile}` : "",
        `## CURRENT TIME\n${time}`,
        memory ? `## MEMORY\n${memory}` : "",
        recentText ? `## RECENT TELEGRAM CONVERSATION\n${recentText}` : "",
        jobs ? `## AUFTRÄGE DER LETZTEN 24 STUNDEN (alle Gespräche)\n${jobs}` : "",
      ]
        .filter(Boolean)
        .join("\n\n---\n\n");
  }

  return {
    async load(chatId, topicId) {
      const key = cacheKey(chatId, topicId);
      const hit = cache.get(key);
      if (hit && now() - hit.at < ttlMs) return hit.compose(await freshMemory());
      const started = now();
      const [compose, memory] = await Promise.all([buildFrame(chatId, topicId), freshMemory()]);
      const text = compose(memory);
      cache.set(key, { compose, at: now() });
      deps.log?.(`Kontext geladen: ${text.length} Zeichen in ${now() - started} ms`);
      return text;
    },
    invalidate(chatId, topicId) {
      if (topicId != null) {
        cache.delete(cacheKey(chatId, topicId));
        return;
      }
      const prefix = `${chatId}\u0000`;
      for (const key of [...cache.keys()]) if (key.startsWith(prefix)) cache.delete(key);
    },
  };
}
