/** Ein master-Push darf nur mit einem belegten vollen PR-Lauf entfallen. */
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";

export interface PushContext { event: string; ref: string; sha: string; repository: string }
export interface ProofRun {
  id: number; run_attempt: number; event: string; path: string;
  head_sha: string; status: string; conclusion: string | null;
}
export interface ProofJob {
  name: string; run_id: number; run_attempt: number; head_sha: string; status: string; conclusion: string | null;
  steps: { name: string; conclusion: string | null }[];
}
export interface PushProof {
  headSha: string; fetchedHeadSha: string; pushTree: string; headTree: string;
  run: ProofRun; jobs: ProofJob[];
}
export interface ProofDeps {
  api(path: string): Promise<unknown>;
  git(args: string[]): string;
}
interface PullRequest {
  number: number; merged_at: string | null; merge_commit_sha: string;
  head: { sha: string }; base: { ref: string; repo: { full_name: string } };
}
const SHA = /^[a-f0-9]{40}$/;
const positive = (value: number) => Number.isSafeInteger(value) && value > 0;

/** Rein: weder schneller Job noch neutral/skipped noch ein anderer Kopf genügt. */
export function canSkipPush(context: PushContext, proof: PushProof): boolean {
  if (context.event !== "push" || context.ref !== "refs/heads/master" || !SHA.test(context.sha)) return false;
  if (!SHA.test(proof.pushTree) || proof.pushTree !== proof.headTree || !SHA.test(proof.headSha)) return false;
  if (proof.fetchedHeadSha !== proof.headSha) return false;
  const run = proof.run;
  if (!positive(run.id) || !positive(run.run_attempt) || run.event !== "pull_request" || run.path !== ".github/workflows/check.yml") return false;
  if (run.head_sha !== proof.headSha || run.status !== "completed" || run.conclusion !== "success") return false;
  const tests = proof.jobs.filter(job => job.name === "test");
  if (tests.length !== 1) return false;
  const job = tests[0];
  return job.run_id === run.id && job.run_attempt === run.run_attempt && job.head_sha === proof.headSha
    && job.status === "completed" && job.conclusion === "success"
    && job.steps.some(step => step.name === "Run bun run check" && step.conclusion === "success");
}

async function collectProof(context: PushContext, deps: ProofDeps): Promise<PushProof | undefined> {
  const repo = `repos/${context.repository}`;
  const pulls = await deps.api(`${repo}/commits/${context.sha}/pulls?per_page=100`) as PullRequest[];
  if (!Array.isArray(pulls) || pulls.length >= 100) return;
  const merged = pulls.filter(pr => positive(pr.number) && pr.merged_at && Number.isFinite(Date.parse(pr.merged_at))
    && pr.merge_commit_sha === context.sha && pr.base?.ref === "master" && pr.base.repo?.full_name === context.repository);
  if (merged.length !== 1 || !SHA.test(merged[0].head?.sha)) return;
  const pr = merged[0];
  // Der Branch kann nach einem Squash gelöscht sein; der PR-Ref bleibt abrufbar.
  deps.git(["fetch", "--no-tags", "--depth=1", "origin", `refs/pull/${pr.number}/head`]);
  const fetchedHeadSha = deps.git(["rev-parse", "FETCH_HEAD"]);
  const headTree = deps.git(["rev-parse", "FETCH_HEAD^{tree}"]);
  const pushTree = deps.git(["rev-parse", `${context.sha}^{tree}`]);
  const listed = await deps.api(`${repo}/actions/workflows/check.yml/runs?event=pull_request&head_sha=${pr.head.sha}&per_page=100`) as {
    total_count: number; workflow_runs: ProofRun[];
  };
  // Ein neuer roter oder laufender Versuch darf nicht durch älteres Grün verschwinden.
  if (!Array.isArray(listed.workflow_runs) || listed.total_count !== listed.workflow_runs.length || !listed.total_count) return;
  if (!listed.workflow_runs.every(run => positive(run.id))) return;
  const run = [...listed.workflow_runs].sort((a, b) => b.id - a.id)[0];
  // Die Actions-API bindet die Jobs an diesen Workflow-Lauf, nicht an fremde Commit-Statusmeldungen.
  const listedJobs = await deps.api(`${repo}/actions/runs/${run.id}/jobs?filter=latest&per_page=100`) as {
    total_count: number; jobs: ProofJob[];
  };
  if (!Array.isArray(listedJobs.jobs) || listedJobs.total_count !== listedJobs.jobs.length) return;
  return { headSha: pr.head.sha, fetchedHeadSha, headTree, pushTree, run, jobs: listedJobs.jobs };
}

/** Jede Störung oder unvollständige Antwort lässt den vollen Job laufen. */
export async function pushProof(context: PushContext, deps: ProofDeps): Promise<PushProof | undefined> {
  if (context.event !== "push" || context.ref !== "refs/heads/master" || !SHA.test(context.sha)
    || !/^[\w.-]+\/[\w.-]+$/.test(context.repository)) return;
  try {
    const proof = await collectProof(context, deps);
    return proof && canSkipPush(context, proof) ? proof : undefined;
  } catch {
    // Keine API- oder Git-Ausgabe übernehmen: Sie kann Anmeldedaten enthalten.
    return undefined;
  }
}

export function proofDeps(root: string, token: string, request: (url: string, options: RequestInit) => Promise<Response> = fetch): ProofDeps {
  return {
    async api(path) {
      const response = await request(`https://api.github.com/${path}`, {
        headers: { Accept: "application/vnd.github+json", Authorization: `Bearer ${token}`, "X-GitHub-Api-Version": "2022-11-28" },
        signal: AbortSignal.timeout(10_000), redirect: "error",
      });
      if (!response.ok) throw new Error("CI-Nachweis nicht abrufbar");
      return response.json();
    },
    git: args => execFileSync("git", args, { cwd: root, encoding: "utf8", timeout: 20_000, stdio: ["ignore", "pipe", "ignore"] }).trim(),
  };
}

if (import.meta.main) {
  const context = {
    event: process.env.GITHUB_EVENT_NAME ?? "", ref: process.env.GITHUB_REF ?? "",
    sha: process.env.GITHUB_SHA ?? "", repository: process.env.GITHUB_REPOSITORY ?? "",
  };
  const proof = await pushProof(context, proofDeps(process.cwd(), process.env.GITHUB_TOKEN ?? ""));
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `skip=${Boolean(proof)}\n`);
  console.log(proof
    ? `Voller Push-Job entfällt: Tree ${proof.pushTree}, PR-Kopf ${proof.headSha}, https://github.com/${context.repository}/actions/runs/${proof.run.id}/attempts/${proof.run.run_attempt}`
    : "Kein eindeutiger grüner PR-Nachweis für denselben Tree: voller Job läuft.");
}
