/** Platzhalter aus .env.example zählen nicht als gesetzt. Ohne Setup-Abhängigkeiten. */
export function isPlaceholder(value: string): boolean {
  const v = value.trim().toLowerCase();
  return v.startsWith("your_") || v.includes("_here") || v === "your name";
}

/** Gesetzter Wert oder undefined (leer und Platzhalter zählen nicht). */
export function presentValue(env: Readonly<Record<string, string | undefined>>, name: string): string | undefined {
  const v = env[name]?.trim();
  return v && !isPlaceholder(v) ? v : undefined;
}
