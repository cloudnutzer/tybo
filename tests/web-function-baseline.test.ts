import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { checkFunctionBaselineAgainstBase, FUNCTION_BASELINE_FILE } from "./web-function-baseline";
import { compareFunctionBaselines, type FunctionLength } from "./web-function-length-helper";

const dirs: string[] = [];
const env: Record<string, string | undefined> = { ...process.env, GITHUB_BASE_REF: "master", PR_HEAD_SHA: "" };
const call: FunctionLength = { file: "src/web/bot-call.ts", kind: "FunctionDeclaration", name: "createBotCall", lines: 473 };
const server: FunctionLength = { file: "src/web/server.ts", kind: "FunctionDeclaration", name: "createWebServer", lines: 2475 };

afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function directory(): string {
  const root = mkdtempSync(join(tmpdir(), "tybo-funktionsbasis-"));
  dirs.push(root);
  return root;
}

function put(root: string, file: string, content: string): void {
  mkdirSync(dirname(join(root, file)), { recursive: true });
  writeFileSync(join(root, file), content);
}

function git(root: string, ...args: string[]): string {
  const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));
  const result = Bun.spawnSync(["git", "-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", ...args], {
    cwd: root, env: cleanEnv, stdout: "pipe", stderr: "pipe",
  });
  if (result.exitCode !== 0) throw new Error(result.stderr.toString());
  return result.stdout.toString().trim();
}

function commit(root: string): string {
  git(root, "add", ".");
  git(root, "commit", "-qm", "Teststand");
  return git(root, "rev-parse", "HEAD");
}

function repo(previous: FunctionLength[] | null = [call], branch = "master"): string {
  const root = directory();
  git(root, "init", "-q", "-b", branch);
  git(root, "config", "user.name", "Test");
  git(root, "config", "user.email", "test@example.invalid");
  put(root, "README.md", "Testrepository\n");
  if (previous !== null) put(root, FUNCTION_BASELINE_FILE, JSON.stringify(previous));
  const sha = commit(root);
  git(root, "update-ref", `refs/remotes/origin/${branch}`, sha);
  return root;
}

function check(root: string, variables = env) {
  const current: FunctionLength[] = JSON.parse(readFileSync(join(root, FUNCTION_BASELINE_FILE), "utf8"));
  return checkFunctionBaselineAgainstBase(root, current, variables);
}

test("nicht committierte Erhöhung unter dem Erstbestandswert wird gegen die Basis abgelehnt", () => {
  const root = repo();
  const current = [{ ...call, lines: 474 }];
  expect(compareFunctionBaselines([{ ...call, lines: 488 }], current)).toEqual([]);
  put(root, FUNCTION_BASELINE_FILE, JSON.stringify(current));
  expect(check(root)).toMatchObject({ status: "checked", errors: [expect.stringContaining("Bestand von 473 auf 474 erhöht")] });
  expect(JSON.parse(git(root, "show", `HEAD:${FUNCTION_BASELINE_FILE}`))).toEqual([call]);
});

test("aus der Basis entfernte server.ts-Ausnahme darf trotz ORIGINAL nicht wiederkehren", () => {
  const root = repo([call, server]);
  put(root, FUNCTION_BASELINE_FILE, JSON.stringify([call]));
  git(root, "update-ref", "refs/remotes/origin/master", commit(root));
  expect(compareFunctionBaselines([call, server], [call, server])).toEqual([]);
  put(root, FUNCTION_BASELINE_FILE, JSON.stringify([call, server]));
  expect(check(root)).toMatchObject({ status: "checked", errors: [expect.stringMatching(/createWebServer.*neue Ausnahme/)] });
});

test("ein neuer Schlüssel wird auch gegen die Git-Basis abgelehnt", () => {
  const root = repo();
  put(root, FUNCTION_BASELINE_FILE, JSON.stringify([call, { ...call, name: "newFunction" }]));
  expect(check(root)).toMatchObject({ status: "checked", errors: [expect.stringMatching(/newFunction.*neue Ausnahme/)] });
});

const allowed: [string, FunctionLength[]][] = [
  ["gleich", [call]], ["gesenkt", [{ ...call, lines: 472 }]], ["entfallen", []],
];
test.each(allowed)("Ausnahmen dürfen gegenüber der Git-Basis %s sein", (_name, current) => {
  const root = repo();
  put(root, FUNCTION_BASELINE_FILE, JSON.stringify(current));
  expect(check(root)).toMatchObject({ status: "checked", errors: [] });
});

test("ZIP ohne Git und PR-Basis wird übersprungen, selbst ohne Git im Suchpfad", () => {
  const root = directory();
  expect(checkFunctionBaselineAgainstBase(root, [], { ...env, GITHUB_BASE_REF: "", PATH: root }))
    .toMatchObject({ status: "skipped", reason: expect.stringContaining("kein PR-Basis-Branch") });
});

test("master-Push und Prüfklon ohne Basisref bestehen ohne PR-Kontext", () => {
  const root = repo();
  const pushEnv = { ...env, GITHUB_BASE_REF: "", CI: "true", GITHUB_EVENT_NAME: "push" };
  expect(check(root, pushEnv).status).toBe("skipped");
  git(root, "checkout", "--detach", "-q");
  git(root, "branch", "-D", "master");
  git(root, "update-ref", "-d", "refs/remotes/origin/master");
  expect(check(root, pushEnv).status).toBe("skipped");
});

test("unlesbare PR-Basis ist ein Fehler, auch wenn ein lokaler Basis-Branch existiert", () => {
  const root = repo();
  git(root, "update-ref", "-d", "refs/remotes/origin/master");
  expect(() => check(root)).toThrow("git rev-parse fehlgeschlagen");
});

test("PR-Kontext ohne Git-Repository oder ohne erreichbares Git ist ein Fehler", () => {
  expect(() => checkFunctionBaselineAgainstBase(directory(), [], env)).toThrow();
  const root = repo();
  expect(() => check(root, { ...env, PATH: directory() })).toThrow();
});

test("nur eine in der lesbaren Basis fehlende Fixture lässt ORIGINAL allein gelten", () => {
  const root = repo(null);
  put(root, FUNCTION_BASELINE_FILE, JSON.stringify([call]));
  expect(check(root)).toEqual({
    status: "skipped", reason: `keine Fixture im Merge-Base ${git(root, "rev-parse", "HEAD")}; ORIGINAL gilt weiter`,
  });
});

test.each(["kein JSON", "null", "{}", '[{"file":"x","kind":"FunctionDeclaration","name":"f","lines":"473"}]'])(
  "beschädigte Basis-Fixture wird nicht als fehlend behandelt: %s", content => {
    const root = repo();
    put(root, FUNCTION_BASELINE_FILE, content);
    git(root, "update-ref", "refs/remotes/origin/master", commit(root));
    put(root, FUNCTION_BASELINE_FILE, JSON.stringify([call]));
    expect(() => check(root)).toThrow();
  },
);

test("Hook-Variablen für Repo, Arbeitsbaum und Index lenken den Vergleich nicht um", () => {
  const root = repo();
  const foreign = repo([{ ...call, lines: 488 }]);
  put(root, FUNCTION_BASELINE_FILE, JSON.stringify([{ ...call, lines: 474 }]));
  expect(check(root, { ...env, GIT_DIR: join(foreign, ".git"), GIT_WORK_TREE: foreign,
    GIT_COMMON_DIR: join(foreign, ".git"), GIT_INDEX_FILE: join(foreign, ".git/index") }))
    .toMatchObject({ status: "checked", errors: [expect.stringContaining("Bestand von 473 auf 474 erhöht")] });
});

test.each(["webui", "master", "release/next"])("CI-Merge-Checkout nimmt den echten gemeinsamen Vorgänger mit %s", branch => {
  const root = repo([call], branch);
  const mergeBase = git(root, "rev-parse", "HEAD");
  git(root, "checkout", "-qb", "arbeit");
  put(root, "README.md", "PR-Änderung\n");
  const head = commit(root);
  git(root, "checkout", "-q", branch);
  put(root, FUNCTION_BASELINE_FILE, JSON.stringify([{ ...call, lines: 472 }]));
  const baseTip = commit(root);
  git(root, "update-ref", `refs/remotes/origin/${branch}`, baseTip);
  git(root, "merge", "--no-ff", "-qm", "PR-Merge", "arbeit");
  git(root, "checkout", "--detach", "-q");
  expect(git(root, "merge-base", "HEAD", `origin/${branch}`)).toBe(baseTip);
  expect(check(root, { ...env, GITHUB_BASE_REF: branch, PR_HEAD_SHA: head }))
    .toEqual({ status: "checked", baseRef: `refs/remotes/origin/${branch}`, mergeBase, errors: [] });
});

test("fehlende Historie trotz lesbarer Basis ist rot, vollständiger lokaler Klon ist grün", () => {
  const source = repo();
  git(source, "checkout", "-qb", "arbeit");
  put(source, "README.md", "PR-Änderung\n");
  commit(source);
  const shallow = directory();
  git(source, "clone", "-q", "--depth=1", "--no-single-branch", pathToFileURL(source).href, shallow);
  expect(git(shallow, "rev-parse", "origin/master")).not.toBe("");
  expect(() => check(shallow)).toThrow("git merge-base fehlgeschlagen");
  const full = directory();
  git(source, "clone", "-q", pathToFileURL(source).href, full);
  expect(check(full)).toMatchObject({ status: "checked", errors: [] });
});

test("Worktree mit eigener .git-Datei liest die Basis aus dem gemeinsamen Repository", () => {
  const root = repo();
  const worktree = directory();
  git(root, "worktree", "add", "--detach", "-q", worktree, "HEAD");
  expect(check(worktree)).toMatchObject({ status: "checked", errors: [] });
});

test("Check-Workflow holt vollständige Historie und übergibt den PR-Kopf an den vollen Check", () => {
  type Step = { uses?: string; run?: string; with?: Record<string, unknown>; env?: Record<string, string> };
  const workflow = Bun.YAML.parse(readFileSync(join(import.meta.dir, "../.github/workflows/check.yml"), "utf8")) as {
    jobs: { test: { steps: Step[] } };
  };
  const steps = workflow.jobs.test.steps;
  expect(steps.find(step => step.uses?.startsWith("actions/checkout@"))?.with?.["fetch-depth"]).toBe(0);
  expect(steps.find(step => step.run === "bun run check")?.env?.PR_HEAD_SHA).toBe("${{ github.event.pull_request.head.sha }}");
});
