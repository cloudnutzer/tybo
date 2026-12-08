/** Erfundene Regel- und Notizquellen; kein Zugriff auf Betriebsdateien. */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { claudeNotesSection } from "../src/lib/engines/claude-notes";
import { readAgyProjectRules } from "../src/lib/engines/agy-rules";
import { projectSecrets } from "../src/lib/jobs/mask";
import { notesFixture } from "./claude-notes-fixture";

export function agyContextFixture(base: string) {
  const root = join(base, "projekt");
  const home = join(base, "heim");
  mkdirSync(root, { recursive: true });
  mkdirSync(join(home, ".gemini"), { recursive: true });
  // Auch die Worktree-Form einer Repo-Grenze zählt, ohne ein echtes Git-Repo.
  writeFileSync(join(root, ".git"), "gitdir: /synthetisch");
  const marker = "CLAUDE-Regelmarker-855";
  writeFileSync(join(root, "CLAUDE.md"), marker);
  const notes = notesFixture(home, root);
  const secrets = () => projectSecrets(root, {});
  return { root, home, marker, notes, secrets,
    rules: (cwd = root) => readAgyProjectRules({ cwd, home, secrets: secrets() }),
    notesSection: (cwd = root) => claudeNotesSection({ projectRoot: cwd, home, secrets: secrets() }),
  };
}
