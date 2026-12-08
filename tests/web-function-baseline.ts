import { compareFunctionBaselines, FUNCTION_LINE_LIMIT, type FunctionLength } from "./web-function-length-helper";

export const FUNCTION_BASELINE_FILE = "tests/fixtures/web-function-lengths.json";

type BaselineCheck =
  | { status: "checked"; baseRef: string; mergeBase: string; errors: string[] }
  | { status: "skipped"; reason: string };

/** Nur lokale Git-Objekte lesen, unabhängig von Repo-/Index-Angaben eines Hooks. */
function git(root: string, env: Record<string, string | undefined>, args: string[]): string {
  const cleanEnv = Object.fromEntries(Object.entries(env).filter(([name]) => !name.startsWith("GIT_")));
  const result = Bun.spawnSync(["git", ...args], {
    cwd: root, env: { ...cleanEnv, GIT_NO_LAZY_FETCH: "1" },
    stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: 5_000,
  });
  if (result.exitCode !== 0) throw new Error(`git ${args[0]} fehlgeschlagen: ${result.stderr.toString().trim()}`);
  return result.stdout.toString().trim();
}

function parseBaseline(text: string): FunctionLength[] {
  const entries: FunctionLength[] = JSON.parse(text);
  if (!Array.isArray(entries) || entries.some(entry => !entry
    || typeof entry.file !== "string" || typeof entry.kind !== "string" || typeof entry.name !== "string"
    || !Number.isInteger(entry.lines) || entry.lines <= FUNCTION_LINE_LIMIT)) {
    throw new Error(`Ungültige Basis-Fixture: ${FUNCTION_BASELINE_FILE}`);
  }
  return entries;
}

/** Ohne PR-Kontext gibt es keine verbindliche Basis, etwa in ZIPs und Export-Prüfklonen. */
export function checkFunctionBaselineAgainstBase(
  root: string, current: FunctionLength[], env: Record<string, string | undefined> = process.env,
): BaselineCheck {
  if (!env.GITHUB_BASE_REF) return { status: "skipped", reason: "kein PR-Basis-Branch (GITHUB_BASE_REF)" };
  const baseRef = `refs/remotes/origin/${env.GITHUB_BASE_REF}`;
  const base = git(root, env, ["rev-parse", "--verify", "--end-of-options", `${baseRef}^{commit}`]);
  // Im CI-Merge-Checkout ist HEAD bereits mit der Basis vereint; maßgeblich ist der PR-Zweig.
  const head = git(root, env, ["rev-parse", "--verify", "--end-of-options", `${env.PR_HEAD_SHA || "HEAD"}^{commit}`]);
  const mergeBase = git(root, env, ["merge-base", base, head]);
  // Erst den Baum lesen: Nur eine wirklich fehlende Datei ist erlaubt, kein Git-Fehler.
  const file = git(root, env, ["ls-tree", "--name-only", mergeBase, "--", FUNCTION_BASELINE_FILE]);
  if (!file) return { status: "skipped", reason: `keine Fixture im Merge-Base ${mergeBase}; ORIGINAL gilt weiter` };
  const previous = parseBaseline(git(root, env, ["show", `${mergeBase}:${FUNCTION_BASELINE_FILE}`]));
  return { status: "checked", baseRef, mergeBase, errors: compareFunctionBaselines(previous, current) };
}
