/** Gemeinsamer Schalter des Chat-Kerns, auch beim Aufruf über ein Gateway (Issue #829). */
export type MemorySearchScope = "chat" | "own";
let warnedInvalid = false;
let warnedFallback = false;

/** Wie CLAUDE_AUTH: ohne Wert Standard; ungültig einmal melden, nie den Wert loggen. */
export function memorySearchScope(env: Record<string, string | undefined> = process.env): MemorySearchScope {
  const value = (env.MEMORY_SEARCH_SCOPE ?? "").trim().toLowerCase();
  if (value === "own") return "own";
  if (value && value !== "chat" && !warnedInvalid) {
    warnedInvalid = true;
    console.warn("[memory-search] MEMORY_SEARCH_SCOPE ist ungültig (erlaubt: chat, own); es gilt chat");
  }
  return "chat";
}

/** Eine Zeile je Prozess, unabhängig davon, welcher Rückfall zuerst nötig wird. */
export function warnMemorySearchFallback(): void {
  if (warnedFallback) return;
  warnedFallback = true;
  console.warn("[memory-search] Suche über eigene Chats nicht verfügbar; Suche bleibt beim aktuellen Chat (Function, Migration oder Chatliste prüfen)");
}

/** Nur Tests setzen die prozessweiten Einmal-Merker zurück. */
export function resetMemorySearchWarningsForTests(): void {
  warnedInvalid = false;
  warnedFallback = false;
}
