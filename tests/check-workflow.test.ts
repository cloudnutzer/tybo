import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

interface Step { id?: string; if?: string; uses?: string; run?: string; with?: Record<string, unknown>; env?: Record<string, string> }
interface Job {
  "runs-on": string; "timeout-minutes": number; steps: Step[];
  needs?: string; if?: string; services?: unknown; permissions?: Record<string, string>;
  outputs?: Record<string, string>;
}
const root = join(import.meta.dir, "..");
const workflow = Bun.YAML.parse(readFileSync(join(root, ".github/workflows/check.yml"), "utf8")) as {
  name: string; on: Record<string, unknown>; permissions: Record<string, string>; jobs: Record<string, Job>;
};

test("Check bleibt für jeden PR und master-Push aktiv, mit ausschließlich Leserechten", () => {
  expect(workflow.name).toBe("Check");
  expect(workflow.on).toEqual({ push: { branches: ["master"] }, pull_request: null });
  expect(workflow.permissions).toEqual({ contents: "read" });
});

test("quick prüft Qualität und öffentliche Wächter unabhängig vom vollen Job, ohne PostgreSQL", () => {
  const quick = workflow.jobs.quick;
  expect(quick.needs).toBeUndefined();
  expect(quick.if).toBeUndefined();
  expect(quick.permissions).toBeUndefined();
  expect(quick.services).toBeUndefined();
  expect(quick["runs-on"]).toBe(workflow.jobs.test["runs-on"]);
  expect(quick["timeout-minutes"]).toBe(5);
  expect(quick.steps.filter(step => step.run).map(step => step.run)).toEqual([
    "bun install --frozen-lockfile", "bun run check:quality",
    "bun --no-env-file test --timeout 30000 --preload ./tests/preload-env.ts tests/web-function-length.test.ts tests/package-scripts.test.ts tests/check-workflow.test.ts",
  ]);
  expect(quick.steps.find(step => step.uses?.split("@")[0] === "actions/checkout")?.with?.["fetch-depth"]).toBe(0);
  expect(quick.steps.find(step => step.uses?.split("@")[0] === "oven-sh/setup-bun")?.with?.["bun-version"]).toBe("1.3.10");
  const guard = quick.steps.find(step => step.run?.startsWith("bun --no-env-file test"));
  expect(guard?.env?.PR_HEAD_SHA).toBe("${{ github.event.pull_request.head.sha }}");
  for (const file of guard!.run!.split(" ").filter(word => word.startsWith("tests/"))) {
    expect(existsSync(join(root, file))).toBe(true);
  }
});

/** Struktur lesen statt Zeilen zählen: auch wiederverwendbare Jobs und mehrzeiliges YAML. */
function unpinnedReferences(value: unknown, path: string[] = []): string[] {
  if (Array.isArray(value)) return value.flatMap((item, index) => unpinnedReferences(item, [...path, String(index)]));
  if (!value || typeof value !== "object") return [];
  const errors: string[] = [];
  for (const [key, child] of Object.entries(value)) {
    const here = [...path, key];
    if (key === "uses" && (typeof child !== "string" || (!child.startsWith("./") && !/^[^@\s]+@[0-9a-f]{40}$/.test(child)))) {
      errors.push(`${here.join(".")}: Action braucht einen Commit-SHA`);
    }
    if (key === "services") {
      if (!child || typeof child !== "object" || Array.isArray(child)) errors.push(`${here.join(".")}: Dienste nicht prüfbar`);
      else for (const [name, service] of Object.entries(child)) {
        const image = service && typeof service === "object" ? (service as Record<string, unknown>).image : undefined;
        if (typeof image !== "string" || !/^[^@\s]+@sha256:[0-9a-f]{64}$/.test(image)) {
          errors.push(`${here.join(".")}.${name}.image: Dienst braucht einen Image-Digest`);
        }
      }
    }
    errors.push(...unpinnedReferences(child, here));
  }
  return errors;
}

test("alle Workflows binden fremde Actions an Commit-SHA und Dienste an Image-Digest", () => {
  const directory = join(root, ".github/workflows");
  const files = [...new Bun.Glob("**/*.{yml,yaml}").scanSync({ cwd: directory, onlyFiles: true })];
  expect(files).toContain("check.yml");
  for (const file of files) {
    const parsed: unknown = Bun.YAML.parse(readFileSync(join(directory, file), "utf8"));
    expect(unpinnedReferences(parsed, [file])).toEqual([]);
  }
});

test.each(["actions/checkout@v4", "owner/repo/workflow.yml@main", `owner/repo@${"a".repeat(39)}`, `owner/repo@${"a".repeat(41)}`])
  ("Wächter lehnt bewegliche oder unvollständige Referenzen in Schritten und Jobs ab: %s", reference => {
    const errors = unpinnedReferences({ jobs: { reuse: { uses: reference }, normal: { steps: [{ uses: reference }] } } });
    expect(errors).toHaveLength(2);
    expect(errors[0]).toContain("jobs.reuse.uses");
    expect(errors[1]).toContain("jobs.normal.steps.0.uses");
  });

test("lokale Actions sind ausgenommen, feste Referenzen und Kommentare funktionieren", () => {
  const parsed = Bun.YAML.parse(`jobs:
  test:
    steps:
      - uses: ./actions/local
      - uses: owner/repo/path@${"a".repeat(40)} # v2.0.0
    services:
      postgres:
        image: pgvector/pgvector@sha256:${"b".repeat(64)} # pg17
`);
  expect(unpinnedReferences(parsed)).toEqual([]);
});

test.each(["pgvector/pgvector:pg17", `image@sha256:${"a".repeat(63)}`, `image@sha256:${"a".repeat(65)}`, undefined])
  ("Wächter lehnt Dienste ohne vollständigen Digest ab: %s", image => {
    expect(unpinnedReferences({ jobs: { test: { services: { postgres: { image } } } } })).toEqual([
      "jobs.test.services.postgres.image: Dienst braucht einen Image-Digest",
    ]);
  });

test("test führt weiterhin den vollständigen Check aus", () => {
  expect(workflow.jobs.test.steps.find(step => step.run === "bun run check")).toBeDefined();
  expect(workflow.jobs.test.steps.some(step => step.run?.includes("check:schnell"))).toBe(false);
  expect(workflow.jobs.test.permissions).toBeUndefined();
  expect(workflow.jobs.test.steps.find(step => step.run === "bun run check")?.if).toBeUndefined();
});

test("nur der Vorab-Job bekommt Actions- und PR-Leserechte und entscheidet nur auf master-Push", () => {
  const preflight = workflow.jobs.preflight;
  expect(preflight.if).toBe("${{ github.event_name == 'push' && github.ref == 'refs/heads/master' }}");
  expect(preflight.permissions).toEqual({ contents: "read", actions: "read", "pull-requests": "read" });
  expect(preflight["timeout-minutes"]).toBe(2);
  expect(preflight.services).toBeUndefined();
  expect(preflight.outputs).toEqual({ skip: "${{ steps.proof.outputs.skip }}" });
  expect(preflight.steps.find(step => step.id === "proof")).toEqual({
    id: "proof", run: "bun --no-env-file scripts/check-push-proof.ts", env: { GITHUB_TOKEN: "${{ github.token }}" },
  });
});

test("Job-Bedingung überspringt nur belegte Pushes; PRs und jeder fehlende oder gescheiterte Nachweis laufen voll", () => {
  const job = workflow.jobs.test;
  expect(job.needs).toBe("preflight");
  expect(job.if).toContain("!cancelled()");
  const evaluate = new Function("github", "needs", "cancelled", `return (${job.if!.slice(3, -2)});`) as
    (github: { event_name: string }, needs: { preflight: { result: string; outputs: { skip?: string } } }, cancelled: () => boolean) => boolean;
  for (const event_name of ["pull_request", "push"]) {
    for (const result of ["success", "failure", "cancelled", "skipped", ""]) {
      for (const skip of ["true", "false", "", undefined]) {
        expect(evaluate({ event_name }, { preflight: { result, outputs: { skip } } }, () => false))
          .toBe(!(event_name === "push" && result === "success" && skip === "true"));
        expect(evaluate({ event_name }, { preflight: { result, outputs: { skip } } }, () => true)).toBe(false);
      }
    }
  }
});
