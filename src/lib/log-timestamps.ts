/**
 * ISO-Zeitstempel an jeder Logzeile des Bots (Issue #933). launchd, systemd
 * und PM2 schreiben stdout und stderr unverändert in logs/telegram-relay.log
 * bzw. logs/telegram-relay.error.log; ohne Zeitstempel ließ sich dort nicht
 * sagen, wann etwas geschah.
 *
 * Eine Stelle für alle Zeilen: installLogTimestamps() ersetzt die
 * Ausgabe-Methoden der Konsole, formatiert die Argumente wie bisher und setzt
 * vor jede Zeile, auch jede Zeile eines Stacktraces, den Zeitpunkt in UTC.
 * Der Bot ruft das als allererstes auf (src/app/log-timestamps-install.ts)
 * und noch einmal nach installLogMask: Die Token-Maske ersetzt die
 * Konsole durch eine eigene und verwirft dabei die erste Hülle. Danach
 * gehen die Zeilen mit Zeitstempel durch die Maske.
 * Die Leser der Logs (Nachtcheck mit src/lib/log-lines.ts, Token-Prüfung)
 * suchen ohne Zeilenanfang, der Zeitstempel ändert an ihren Treffern nichts.
 */
import { formatWithOptions } from "node:util";

const LEVELS = ["log", "info", "warn", "error", "debug"] as const;
type Level = (typeof LEVELS)[number];
type ConsoleLike = Record<Level, (...args: unknown[]) => void>;

/** Unsere Hüllen: eine schon umhüllte Methode wird nicht noch einmal umhüllt */
const STAMPED = new WeakSet<object>();

/** Zeitstempel am Anfang einer Zeile, etwa „2026-12-01T09:47:20.123Z “ */
export const LOG_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z /;

/** Jede Zeile von text mit dem Zeitpunkt at versehen */
export function stampLines(text: string, at: Date): string {
  const iso = at.toISOString();
  return text.split("\n").map(line => `${iso} ${line}`).join("\n");
}

/**
 * Ausgabe-Methoden von target ersetzen. Ein zweiter Aufruf umhüllt nur, was
 * inzwischen jemand anderes ersetzt hat (die Token-Maske), nie zweimal.
 * Scheitert das Formatieren, geht die Zeile unverändert hinaus: lieber ohne
 * Zeitstempel als gar nicht.
 */
export function installLogTimestamps(target: ConsoleLike = console as unknown as ConsoleLike, now: () => Date = () => new Date()): void {
  for (const level of LEVELS) {
    if (STAMPED.has(target[level])) continue;
    const original = target[level].bind(target);
    const stamped = (...args: unknown[]) => {
      let text: string;
      try {
        text = stampLines(formatWithOptions({ colors: false }, ...args), now());
      } catch {
        original(...args);
        return;
      }
      // %s: ein Prozentzeichen im fertigen Text wird nicht noch einmal ersetzt
      original("%s", text);
    };
    STAMPED.add(stamped);
    target[level] = stamped;
  }
}
