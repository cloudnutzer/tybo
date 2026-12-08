/**
 * Issue #948: eigener Prozess wie der Bot. Lädt die Maske über denselben
 * ersten Import wie src/bot.ts, schreibt einen Bericht voller Zahlen und
 * lässt dann einen nachgestellten Netzfehler von grammY unbehandelt (wie
 * getUpdates ohne Netz), mit erfundenen Geheimnissen aus der Umgebung des
 * Tests und in bekannten Formaten. Im Modus "ende" schreibt der Prozess
 * stattdessen beim Beenden direkt auf stderr. Der Test liest die
 * tatsächliche Ausgabe.
 */
import "../../src/app/log-mask-install";
import { HttpError } from "grammy";

const env = process.env;
const report = env.TEST_REPORT!;
console.log(report);
process.stdout.write(`${report}\n`);

const inner = Object.assign(new TypeError("getaddrinfo ENOTFOUND api.telegram.org"), {
  path: `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/getUpdates`,
  syscall: "getaddrinfo",
  hostname: "api.telegram.org",
  errno: 4,
  code: "ENOTFOUND",
});
inner.cause = Object.assign(new Error(`Werkzeug fehlgeschlagen: {"token":"${env.APIFY_API_KEY}","pw":"${env.WEB_PASSWORD}"}`), {
  authorization: `Bearer ${env.TEST_SK_FORMAT}`,
  supabase: env.TEST_SBP_FORMAT,
  apify: env.TEST_APIFY_FORMAT,
});
const error = new HttpError("Network request for 'getUpdates' failed!", inner);

if (process.argv[2] === "ende") {
  process.on("exit", () => {
    process.stderr.write(`beim Beenden: ${inner.path} ${env.APIFY_API_KEY}`);
  });
  process.exit(0);
}

void Promise.reject(error);
