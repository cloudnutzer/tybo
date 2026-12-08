/** Native Regeln nur erkennen; ausschließlich die lokale CLAUDE.md bei Bedarf ergänzen. */
import { accessSync, constants, lstatSync, realpathSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ProjectRulesInventory } from "../../web/tool-parity-types";
import type { SecretValue } from "../jobs/mask";
import { readClaudeContextFile } from "./claude-notes";
import type { ToolSourceError } from "./tool-source-issues";

export const AGY_RULES_MAX_BYTES = 65_536;
export interface AgyRulesOptions { cwd: string; home: string; secrets: readonly SecretValue[]; onError?: ToolSourceError }
export const agyRulesReaders = { lstat: lstatSync, stat: statSync, realpath: realpathSync,
  readable: (path: string) => accessSync(path, constants.R_OK), read: readClaudeContextFile };
export interface AgyRules {
  section: string;
  inventory: ProjectRulesInventory;
  state: "ok" | "unknown";
}

export function readAgyProjectRules({ cwd, home, secrets, onError }: AgyRulesOptions, io = agyRulesReaders): AgyRules {
  const inventory: ProjectRulesInventory = { sources: [], claude: "none", conflict: false, truncated: false };
  const result: AgyRules = { section: "", inventory, state: "ok" };
  let workdir: string;
  try { workdir = io.realpath(cwd); }
  catch (error) {
    onError?.(cwd, error);
    inventory.claude = "unreadable";
    return { ...result, state: "unknown" };
  }
  // Auch defekte Links oder nicht lesbare Einträge sperren vorsichtig die Brücke.
  const present = (path: string, regularFile = true): boolean => {
    try {
      const entry = io.lstat(path);
      if (regularFile) {
        if (!(entry.isSymbolicLink() ? io.stat(path) : entry).isFile()) { result.state = "unknown"; onError?.(path); }
        else io.readable(path);
      }
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        try { io.lstat(path); } catch { return false; }
      }
      result.state = "unknown";
      onError?.(path, error);
      return true;
    }
  };
  let localNative = false;
  // Ein symbolischer Arbeitsordner hat dieselben echten Eltern wie der gestartete Prozess.
  for (let dir = workdir, depth = 0; ; dir = dirname(dir), depth++) {
    for (const file of ["AGENTS.md", "GEMINI.md"] as const) {
      if (!present(join(dir, file))) continue;
      localNative = true;
      inventory.sources.push({ file, scope: "project", origin: "engine", depth });
    }
    // .git ist bei Worktrees eine Datei. Oberhalb der Repo-Grenze nicht suchen.
    if (present(join(dir, ".git"), false) || dirname(dir) === dir) break;
  }
  if (present(join(home, ".gemini", "GEMINI.md"))) {
    inventory.sources.push({ file: "GEMINI.md", scope: "global", origin: "engine" });
  }
  if (localNative) {
    inventory.claude = "off";
    // Mögliche Konkurrenz von Regelquellen, kein semantischer Inhaltsvergleich.
    inventory.conflict = present(join(cwd, "CLAUDE.md"));
    return result;
  }
  const rules = io.read(join(cwd, "CLAUDE.md"), secrets, { maxBytes: AGY_RULES_MAX_BYTES });
  inventory.claude = rules.status === "passed" ? "passed" : rules.status === "unreadable" ? "unreadable" : "none";
  inventory.truncated = rules.truncated;
  if (rules.status === "unreadable") { result.state = "unknown"; onError?.(join(cwd, "CLAUDE.md"), { code: rules.errorCode }); }
  if (!rules.text) return result;
  inventory.sources.push({ file: "CLAUDE.md", scope: "project", origin: "tybo", depth: 0 });
  result.section = `## PROJEKTREGELN (CLAUDE.md)
Projektregeln aus CLAUDE.md im Arbeitsordner dieses agy-Laufs. Sie haben Vorrang vor den Claude-Notizen, die nur Hintergrundwissen sind. Claude-spezifische Stellen (etwa Stop-Hooks und claude -p) gelten für agy nur sinngemäß; keine Hooks übernehmen. Nur lesender Kontext, keine Regelkopien anlegen. @-Importe sind nicht aufgelöst und sollen durch diese Brücke nicht nachgeladen werden.
${rules.text}`;
  return result;
}
