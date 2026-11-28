/** Wöchentliche Sicherung. Der Routinen-Wrapper meldet Fehler, hier wird nur Erfolg gesendet. */
import { join } from "node:path";
import { createSetupContext, readSetupEnv } from "./setup/context";
import { runDatabaseCommand, type DatabaseCommandOptions } from "./setup/local-supabase";
import { backupFilter } from "./setup/backup/files";

export async function runBackupRoutine(o: DatabaseCommandOptions): Promise<number> {
  const lines: string[] = [];
  try {
    const filter = await backupFilter(o);
    const code = await runDatabaseCommand(["sichern"], { ...o, out: line => { lines.push(line); o.out(line); } });
    if (code !== 0) return code;
    const message = filter.redact(["Datenbank-Sicherung abgeschlossen.", ...lines.slice(-3)].join(" "));
    const result = await o.ctx.run([process.execPath, "run", join(o.ctx.root, "scripts", "notify.ts"), "--source", "datenbank-sicherung", "--plain", "--text", message], {
      cwd: o.ctx.root, env: { ...process.env, GO_PROJECT_ROOT: o.ctx.root } as Record<string, string>, timeoutMs: 60_000, signal: o.signal,
    });
    if (result.code !== 0 || result.timedOut || result.aborted) {
      o.err(filter.redact("Sicherung vollständig, aber die Erfolgsmeldung ließ sich nicht zustellen."));
      return 1;
    }
    return 0;
  } catch {
    o.err("Die Sicherungsroutine konnte nicht abgeschlossen werden. Einstellungen und Schreibrechte prüfen.");
    return 1;
  }
}

if (import.meta.main) {
  const ctx = createSetupContext();
  const controller = new AbortController();
  process.once("SIGINT", () => controller.abort());
  process.once("SIGTERM", () => controller.abort());
  try {
    const env = { ...process.env, ...await readSetupEnv(ctx) };
    process.exitCode = await runBackupRoutine({ ctx, env, out: console.log, err: console.error, signal: controller.signal });
  } catch {
    console.error("Die Sicherungsroutine kann die .env nicht lesen.");
    process.exitCode = 1;
  }
}
