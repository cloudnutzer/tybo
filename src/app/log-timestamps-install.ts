/**
 * Erster Import von src/bot.ts (Issue #933): ab hier trägt jede Logzeile des
 * Bots einen ISO-Zeitstempel, auch die Zeilen, die andere Module schon beim
 * Laden schreiben. Nur der Bot lädt diese Datei; Routinen, Skripte und Tests
 * bleiben unverändert.
 */
import { installLogTimestamps } from "../lib/log-timestamps";

installLogTimestamps();
