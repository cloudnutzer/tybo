/**
 * Allererster Import von src/bot.ts (Issue #948): Die Log-Maske steht vor
 * jeder Ausgabe, auch vor Zeilen und Fehlern, die andere Module schon beim
 * Laden schreiben, und vor dem Zeitstempel (log-timestamps-install.ts legt
 * sich danach außen um die maskierte Konsole). Der spätere Aufruf von
 * installLogMask() in bot.ts wirkt dann nicht noch einmal.
 */
import { installLogMask } from "../lib/telegram-token-mask";

installLogMask();
