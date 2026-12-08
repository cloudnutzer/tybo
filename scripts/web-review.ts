/** Eigener Einstieg für die App-Prüfung, nie über web:dev oder den Bot starten. */
import { resolve } from "node:path";
import { loadReviewConfig, reviewEnvironmentError } from "../src/web/review-config";

// Vor jedem Import mit Seiteneffekten: Bun könnte im Arbeitsordner schon .env geladen haben.
const unsafe = reviewEnvironmentError(process.env, process.cwd(), resolve(import.meta.dir, ".."));
if (unsafe) {
  console.error(unsafe);
  process.exit(1);
}
let config;
try {
  config = loadReviewConfig(process.env);
} catch (error) {
  // Nur die festen Fehlertexte der Konfigurationsprüfung, niemals Umgebungswerte.
  console.error(error instanceof Error ? error.message : "Prüf-Server: ungültige Konfiguration");
  process.exit(1);
}

try {
  const { startDemoServer } = await import("../src/web/demo");
  const demo = await startDemoServer(config, { review: true });
  console.log(`Prüf-Server bereit auf ${demo.server.url}; Anmeldung erforderlich`);
  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    try { await demo.stop(); process.exit(0); }
    catch { console.error("Prüf-Server: Beenden fehlgeschlagen"); process.exit(1); }
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
} catch {
  console.error("Prüf-Server: Start fehlgeschlagen");
  process.exit(1);
}
