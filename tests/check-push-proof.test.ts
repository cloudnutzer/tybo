import { afterEach, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { canSkipPush, proofDeps, pushProof, type ProofDeps, type PushContext, type PushProof } from "../scripts/check-push-proof";

const HEAD = "a".repeat(40), PUSH = "b".repeat(40), TREE = "c".repeat(40);
const context: PushContext = { event: "push", ref: "refs/heads/master", sha: PUSH, repository: "owner/repo" };
const green = (): PushProof => ({
  headSha: HEAD, fetchedHeadSha: HEAD, pushTree: TREE, headTree: TREE,
  run: { id: 100, run_attempt: 2, event: "pull_request", path: ".github/workflows/check.yml", head_sha: HEAD, status: "completed", conclusion: "success" },
  jobs: [{ name: "test", run_id: 100, run_attempt: 2, head_sha: HEAD, status: "completed", conclusion: "success",
    steps: [{ name: "Run bun run check", conclusion: "success" }] }],
});

test("nur identischer Tree mit vollem grünen Actions-PR-Job darf den Push ersetzen", () => {
  expect(canSkipPush(context, green())).toBe(true);
  for (const change of [{ event: "pull_request" }, { event: "workflow_dispatch" }, { ref: "refs/heads/webui" }, { sha: "" }]) {
    expect(canSkipPush({ ...context, ...change }, green())).toBe(false);
  }
});

const invalid: [string, (proof: PushProof) => void][] = [
  ["anderer Tree", p => { p.headTree = HEAD; }],
  ["fehlende Trees", p => { p.headTree = p.pushTree = ""; }],
  ["PR-Ref zeigt inzwischen auf anderen Kopf", p => { p.fetchedHeadSha = PUSH; }],
  ["Lauf gehört zu Merge-Commit statt PR-Kopf", p => { p.run.head_sha = PUSH; }],
  ["Job gehört zu anderem Kopf", p => { p.jobs[0].head_sha = PUSH; }],
  ["Push-Lauf statt PR-Lauf", p => { p.run.event = "push"; }],
  ["anderer Workflow", p => { p.run.path = ".github/workflows/other.yml"; }],
  ["fehlende Laufkennung", p => { p.run.id = 0; }],
  ["roter Lauf", p => { p.run.conclusion = "failure"; }],
  ["laufender Versuch", p => { p.run.status = "in_progress"; }],
  ["nur schneller Job", p => { p.jobs[0].name = "quick"; }],
  ["fehlender Pflichtjob", p => { p.jobs = []; }],
  ["mehrdeutiger Pflichtjob", p => { p.jobs.push({ ...p.jobs[0] }); }],
  ["Job eines anderen Laufs", p => { p.jobs[0].run_id++; }],
  ["Job eines alten Versuchs", p => { p.jobs[0].run_attempt--; }],
  ["kein voller Prüfschritt", p => { p.jobs[0].steps = [{ name: "Run bun run check:quality", conclusion: "success" }]; }],
  ["Prüfschritt übersprungen", p => { p.jobs[0].steps[0].conclusion = "skipped"; }],
];
for (const conclusion of ["skipped", "neutral", "failure", "cancelled", null]) {
  invalid.push([`Pflichtjob ${conclusion}`, p => { p.jobs[0].conclusion = conclusion; }]);
}
test.each(invalid)("kein Überspringen: %s", (_name, change) => {
  const proof = green(); change(proof);
  expect(canSkipPush(context, proof)).toBe(false);
});

function fixture(proof = green(), ctx = context) {
  const calls: string[] = [];
  const replies: unknown[] = [
    [{ number: 42, merged_at: "2026-12-01T10:00:00Z", merge_commit_sha: ctx.sha, head: { sha: proof.headSha },
      base: { ref: "master", repo: { full_name: ctx.repository } } }],
    { total_count: 1, workflow_runs: [proof.run] },
    { total_count: proof.jobs.length, jobs: proof.jobs },
  ];
  const deps: ProofDeps = {
    async api(path) { calls.push(path); return replies.shift(); },
    git(args) {
      calls.push(args.join(" "));
      if (args[1] === "FETCH_HEAD") return proof.fetchedHeadSha;
      if (args[1] === "FETCH_HEAD^{tree}") return proof.headTree;
      return proof.pushTree;
    },
  };
  return { calls, replies, deps };
}

test("Abfrage ist an Workflow und Kopf gebunden und verwendet nur den jüngsten Jobversuch", async () => {
  const f = fixture();
  expect(await pushProof(context, f.deps)).toEqual(green());
  expect(f.calls).toContain("fetch --no-tags --depth=1 origin refs/pull/42/head");
  expect(f.calls).toContain(`repos/owner/repo/actions/workflows/check.yml/runs?event=pull_request&head_sha=${HEAD}&per_page=100`);
  expect(f.calls).toContain("repos/owner/repo/actions/runs/100/jobs?filter=latest&per_page=100");
});

test("PRs fragen keinen Nachweis ab; öffentliche Export-Commits ohne PR laufen voll", async () => {
  const f = fixture();
  expect(await pushProof({ ...context, event: "pull_request" }, f.deps)).toBeUndefined();
  expect(f.calls).toEqual([]);
  f.replies[0] = [];
  expect(await pushProof(context, f.deps)).toBeUndefined();
  expect(f.calls).toHaveLength(1);
});

test("neuer roter Lauf verdrängt altes Grün desselben Kopfs", async () => {
  const f = fixture();
  f.replies[1] = { total_count: 2, workflow_runs: [green().run, { ...green().run, id: 101, conclusion: "failure" }] };
  expect(await pushProof(context, f.deps)).toBeUndefined();
  expect(f.calls).toContain("repos/owner/repo/actions/runs/101/jobs?filter=latest&per_page=100");
});

test("unvollständige, mehrdeutige und ungültige API-Antworten lassen den vollen Job laufen", async () => {
  const cases: [number, unknown][] = [
    [0, null], [0, {}], [0, [null]], [0, Array(100).fill({})],
    [0, [{ number: 42, merged_at: null }]],
    [0, [{ number: 42, merged_at: "2026-12-01", merge_commit_sha: HEAD }]],
    [1, null], [1, {}], [1, { total_count: 2, workflow_runs: [green().run] }],
    [1, { total_count: 0, workflow_runs: [] }],
    [2, null], [2, { total_count: 2, jobs: green().jobs }], [2, { total_count: 1, jobs: [null] }],
  ];
  for (const [index, response] of cases) {
    const f = fixture(); f.replies[index] = response;
    expect(await pushProof(context, f.deps)).toBeUndefined();
  }
  const f = fixture(); f.replies[0] = [...f.replies[0] as unknown[], ...f.replies[0] as unknown[]];
  expect(await pushProof(context, f.deps)).toBeUndefined();
});

test("Netzfehler, fehlende Rechte, defektes JSON und fehlender PR-Ref sind kein Grund zum Überspringen", async () => {
  for (const status of [403, 404, 429, 500]) {
    const deps = proofDeps(".", "test-token", async () => new Response("Fehler", { status }));
    expect(await pushProof(context, deps)).toBeUndefined();
  }
  for (const request of [async () => { throw new Error("offline"); }, async () => new Response("kein JSON")]) {
    expect(await pushProof(context, proofDeps(".", "test-token", request))).toBeUndefined();
  }
  const f = fixture(); f.deps.git = () => { throw new Error("Ref fehlt"); };
  expect(await pushProof(context, f.deps)).toBeUndefined();
});

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
function temp() { const dir = mkdtempSync(join(tmpdir(), "tybo-push-proof-")); dirs.push(dir); return dir; }
function git(cwd: string, ...args: string[]) {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

test("echtes Git: Squash mit gelöschtem Branch vergleicht den PR-Kopf aus refs/pull, nicht den Merge-SHA", async () => {
  const source = temp();
  git(source, "init", "-qb", "master");
  git(source, "config", "user.name", "Test"); git(source, "config", "user.email", "test@example.org");
  writeFileSync(join(source, "file"), "Basis"); git(source, "add", "."); git(source, "commit", "-qm", "Basis");
  git(source, "checkout", "-qb", "feature");
  writeFileSync(join(source, "file"), "Änderung"); git(source, "commit", "-qam", "PR");
  const headSha = git(source, "rev-parse", "HEAD");
  git(source, "update-ref", "refs/pull/42/head", headSha);
  git(source, "checkout", "master"); git(source, "merge", "--squash", "feature"); git(source, "commit", "-qm", "Squash");
  git(source, "branch", "-D", "feature");
  const sha = git(source, "rev-parse", "HEAD"), tree = git(source, "rev-parse", "HEAD^{tree}");
  expect(sha).not.toBe(headSha);
  const clone = temp(); git(source, "clone", "--depth=1", pathToFileURL(source).href, clone);
  const proof = green();
  Object.assign(proof, { headSha, fetchedHeadSha: headSha, pushTree: tree, headTree: tree });
  proof.run.head_sha = proof.jobs[0].head_sha = headSha;
  const ctx = { ...context, sha }, f = fixture(proof, ctx);
  f.deps.git = proofDeps(clone, "").git;
  expect(await pushProof(ctx, f.deps)).toEqual(proof);
});

test("CLI schreibt im PR skip=false ohne API-Zugriff und endet erfolgreich", () => {
  const dir = temp(), output = join(dir, "output");
  const result = Bun.spawnSync([process.execPath, "--no-env-file", join(import.meta.dir, "../scripts/check-push-proof.ts")], {
    cwd: dir, env: { PATH: process.env.PATH, GITHUB_EVENT_NAME: "pull_request", GITHUB_OUTPUT: output }, stdout: "pipe", stderr: "pipe",
  });
  expect(result.exitCode).toBe(0);
  expect(readFileSync(output, "utf8")).toBe("skip=false\n");
  expect(result.stdout.toString()).toContain("voller Job läuft");
});
