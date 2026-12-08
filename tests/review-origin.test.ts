import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bashNetworkReason, GH_REASON, SCRIPT_REASON, trustedGithubOwners } from "../src/lib/bash-network";
import { implicitGithubRepo } from "../src/lib/github-origin";
import { processTurnIntents } from "../src/lib/intent-gate";
import { settingsSchema, setSettingsPath, writeSettings } from "../src/lib/settings";
import { bashToolUse, classifyTurnTools } from "../src/lib/turn-tools";

let dir: string;
const owners = ["sample-owner"];
const git = (...args: string[]) => execFileSync("git", ["-C", dir, ...args], { stdio: "pipe" });
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "review-origin-"));
  setSettingsPath(join(dir, "settings.json"));
  git("init");
  git("remote", "add", "origin", "https://github.com/sample-owner/project.git");
});
afterEach(() => { setSettingsPath(); rmSync(dir, { recursive: true, force: true }); });

describe("Herkunft eigener Aufrufe (#877)", () => {
  test("Konten aus Einstellungen überschreiben die Umgebung, auch mit leerer Liste", async () => {
    const env = { TYBO_TRUSTED_GITHUB_OWNERS: "environment-owner" };
    expect(trustedGithubOwners(env)).toEqual(["environment-owner"]);
    await writeSettings({ memoryReview: { trustedGithubOwners: ["Sample-Owner"] } });
    expect(trustedGithubOwners(env)).toEqual(owners);
    await writeSettings({ memoryReview: { trustedGithubOwners: [] } });
    expect(trustedGithubOwners(env)).toEqual([]);
    expect(trustedGithubOwners({}, {})).toEqual([]);
    for (const value of ["sample-owner/*", "*", "-bad", "a/b"]) {
      expect(settingsSchema.safeParse({ memoryReview: { trustedGithubOwners: [value] } }).success).toBe(false);
    }
    for (const dailyAt of ["24:00", "7:00", "19:60"]) {
      expect(settingsSchema.safeParse({ memoryReview: { dailyAt } }).success).toBe(false);
    }
    await writeSettings({ memoryReview: { dailyAt: "19:00" } });
  });

  test.each([
    "gh issue view 1 --json body -q .body", "gh issue edit 1 --body-file /tmp/body.md",
    "gh issue close 1 -c fertig", "gh issue reopen 1", "gh pr create --base main --head fix --title Test --body-file /tmp/body.md",
    "gh pr checks 2 --required", "gh pr merge 2 --squash --delete-branch", "gh run list --limit 2",
    "gh run view 3 --log-failed", "gh run watch 3 --exit-status",
  ])("Remote belegt eigenes Konto: %s", command => {
    expect(bashNetworkReason(command, owners, { cwd: dir, env: {} })).toBeNull();
    expect(bashNetworkReason(command, [], { cwd: dir, env: {} })).toBe(GH_REASON);
    expect(bashNetworkReason(command, owners, { cwd: join(dir, "fehlt"), env: {} })).toBe(GH_REASON);
  });

  test("fremde, mehrdeutige oder umgelenkte Repos bleiben fremd", () => {
    const reason = (command: string) => bashNetworkReason(command, owners, { cwd: dir, env: {} });
    expect(reason("gh issue view 1 -R other/project")).toBe(GH_REASON);
    expect(reason("cd /tmp; gh issue view 1")).toBe(GH_REASON);
    expect(reason("gh pr checks 1 --unknown")).toBe(GH_REASON);
    git("remote", "add", "upstream", "git@github.com:other/project.git");
    expect(reason("gh issue view 1")).toBe(GH_REASON);
    git("remote", "remove", "upstream");
    git("config", "remote.origin.gh-resolved", "other/project");
    expect(reason("gh issue view 1")).toBe(GH_REASON);
    expect(implicitGithubRepo(dir, { GH_HOST: "example.test" })).toBeUndefined();
    expect(implicitGithubRepo(dir, { GH_REPO: "other/project" })).toBe("other/project");
    expect(bashNetworkReason("gh issue view 1", owners, { cwd: dir, env: { GH_REPO: "other/project" } })).toBe(GH_REASON);
  });

  test("eigene Skripte nur im Projekt, Job-Ausgaben und beliebige Skripte bleiben fremd", () => {
    for (const command of ["bun run typecheck", "bun run check:schnell", "bun run job list"]) {
      expect(classifyTurnTools({ uses: [{ name: "Bash", command }], cwd: dir }, dir).status).toBe("own");
      expect(classifyTurnTools({ uses: [{ name: "Bash", command }], cwd: "/tmp/fremd" }, dir).status).toBe("foreign");
    }
    expect(bashNetworkReason("bun run job log abc")).toBe(SCRIPT_REASON);
    expect(bashNetworkReason("bun run scripts/unbekannt.ts")).toBe(SCRIPT_REASON);
    const use = bashToolUse(`echo ${"x".repeat(2200)}; bun run typecheck`);
    expect(use.command).not.toContain("typecheck");
    expect(classifyTurnTools({ uses: [use], cwd: dir }, dir).status).toBe("own");
    expect(classifyTurnTools({ uses: [use], cwd: "/tmp/fremd" }, dir).status).toBe("foreign");
  });

  test("frisches Gespräch mit eigenem gh und Projektbefehlen speichert direkt", async () => {
    await writeSettings({ memoryReview: { trustedGithubOwners: owners } });
    const applied: string[] = [];
    const staged: unknown[] = [];
    expect(await processTurnIntents("[REMEMBER: Der Nutzer mag kurze Antworten]", { cwd: dir, uses: [
      { name: "Bash", command: "gh issue view 1 --json body" }, { name: "Bash", command: "bun run typecheck" },
    ] }, { chatId: "123", origin: "WebUI" }, {
      projectRoot: dir, processIntents: async text => { applied.push(text); },
      stageMemoryReview: async input => { staged.push(input); return "review"; }, log: () => {}, readSecrets: () => [],
    })).toBe("applied");
    expect(applied).toHaveLength(1);
    expect(staged).toEqual([]);
  });
});
