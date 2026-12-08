/** Schlanke Hilfsaufrufe, geprüft an der installierten CLI (Issue #937). */
export const LEAN_CLI_FLAGS = [
  "--safe-mode", "--strict-mcp-config", "--tools", "--disable-slash-commands",
  "--setting-sources", "--no-session-persistence",
] as const;

export function leanCliArgs(): string[] {
  return [
    "--safe-mode", "--strict-mcp-config", "--tools", "", "--disable-slash-commands",
    "--setting-sources", "", "--no-session-persistence",
  ];
}

/** Wie im Telefonhörer: vollständige Flagnamen prüfen, keine Teiltreffer. */
export function missingLeanCliFlags(help: string): string[] {
  return LEAN_CLI_FLAGS.filter(flag => !new RegExp(`(^|[\\s,])${flag}(?![\\w-])`, "m").test(help));
}

let checked: Promise<boolean> | undefined;

/** Eine Prüfung und höchstens eine Rückfallmeldung je Prozess, auch bei parallelen Aux-Aufrufen. */
export function checkLeanCliFlags(help: () => Promise<string | null>): Promise<boolean> {
  if (checked) return checked;
  const pending = (async () => {
    const text = await help();
    const missing = text === null ? [] : missingLeanCliFlags(text);
    if (text !== null && !missing.length) return true;
    const reason = text === null ? "CLI-Hilfe nicht prüfbar" : `fehlende Schalter: ${missing.join(", ")}`;
    console.warn(`[Claude Aux] Schlanker Modus nicht verfügbar (${reason}); Hilfsaufrufe laufen wie bisher.`);
    return false;
  })();
  checked = pending;
  // Ein abgebrochener Helfer ist kein Beleg für eine alte CLI.
  void pending.catch(() => { if (checked === pending) checked = undefined; });
  return pending;
}

/** Nur für Tests: die nächste Prozessattrappe muss ihre eigene Hilfe liefern. */
export function resetLeanCliFlagsForTests(): void {
  checked = undefined;
}
