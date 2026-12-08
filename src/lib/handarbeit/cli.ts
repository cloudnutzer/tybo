import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { PROJECT_ROOT } from "../env";
import { parseEnvContent } from "../env-file";
import { acquireFileLock, releaseFileLock } from "../file-lock";
import { secretValues } from "../jobs/mask";
import { defaultCheckDeps, type CheckDeps } from "./check";
import { HandarbeitError, parseHandarbeitConfig } from "./config";
import { githubIssues, runCommand, type CommandRunner } from "./github";
import { runIssues } from "./run";

export interface CliDeps extends CheckDeps {
  root: string;
  read(path: string): Promise<string>;
  run: CommandRunner;
  out(text: string): void;
  err(text: string): void;
  lock(): Promise<() => Promise<void>>;
}

export async function defaultCliDeps(root = PROJECT_ROOT): Promise<CliDeps> {
  let dotenv = "";
  try { dotenv = await readFile(join(root, ".env"), "utf8"); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new HandarbeitError("Handarbeitsprüfung kann die .env nicht sicher lesen.");
  }
  const env = { ...process.env, ...parseEnvContent(dotenv) };
  return {
    ...defaultCheckDeps, root, read: path => readFile(path, "utf8"), run: runCommand,
    timeZone: env.USER_TIMEZONE || "UTC", secrets: secretValues({}, env), out: console.log, err: console.error,
    async lock() {
      await mkdir(join(root, "data"), { recursive: true });
      const path = join(root, "data", "handarbeit.lock");
      const owner = await acquireFileLock(path);
      return async () => { await releaseFileLock(path, owner); };
    },
  };
}

/** offen bleibt immer lesend; nur der gesonderte Routine-Einstieg darf schreiben. */
export async function runHandarbeitCli(args: string[], mode: "read" | "routine", supplied?: CliDeps): Promise<number> {
  const err = supplied?.err ?? console.error;
  try {
    let configPath = "config/handarbeit.json";
    let dryRun = mode === "read";
    let configSeen = false;
    let probeSeen = false;
    for (let index = 0; index < args.length; index++) {
      const arg = args[index];
      if (arg === "--help" && args.length === 1) {
        (supplied?.out ?? console.log)(mode === "read"
          ? "bun run offen [--config <datei>]: offene Handarbeits-Issues frisch prüfen, nur lesend."
          : "bun run src/handarbeit.ts [--probelauf] [--config <datei>]: tägliche Handarbeitsprüfung. --probelauf schreibt und sendet nichts.");
        return 0;
      }
      if (arg === "--config" && !configSeen && args[index + 1] && !args[index + 1].startsWith("--")) {
        configPath = args[++index]; configSeen = true;
      } else if (arg === "--probelauf" && mode === "routine" && !probeSeen) {
        dryRun = true; probeSeen = true;
      } else throw new HandarbeitError("Ungültige Argumente; --help zeigt die erlaubten Optionen.");
    }
    const deps = supplied ?? await defaultCliDeps();
    try { new Intl.DateTimeFormat("de-DE", { timeZone: deps.timeZone }).format(); }
    catch { throw new HandarbeitError("USER_TIMEZONE ist ungültig."); }
    let raw: string;
    try { raw = await deps.read(configPath.startsWith("/") ? configPath : join(deps.root, configPath)); }
    catch { throw new HandarbeitError("Handarbeits-Konfiguration fehlt oder ist nicht lesbar; config/handarbeit.example.json ist die Vorlage."); }
    const config = parseHandarbeitConfig(raw);
    const release = dryRun ? undefined : await deps.lock();
    try {
      const github = githubIssues(deps.run);
      const issues = await github.list(config);
      if (mode === "routine" && dryRun) deps.out("Probelauf: keine Änderungen, Kommentare oder Meldungen.");
      if (!issues.length) deps.out("Keine offenen Handarbeits-Issues in den eingestellten Repos.");
      await runIssues(issues, {
        ...deps, github,
        async notify(text) {
          const result = await deps.run([process.execPath, "run", "notify", "--source", "handarbeit", "--plain", "--text", text]);
          if (result.code !== 0) throw new HandarbeitError("Handarbeitsprüfung geändert, aber notify ist gescheitert.");
        },
      }, dryRun);
    } finally { await release?.(); }
    return 0;
  } catch (error) {
    err(error instanceof HandarbeitError ? error.message : "Handarbeitsprüfung fehlgeschlagen; GitHub, Sperre und Meldungsweg prüfen.");
    return 1;
  }
}
