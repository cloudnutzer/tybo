/** Eigene gh-Aufrufe ohne -R brauchen einen belegten Arbeitsordner (#877). */
import { execFileSync } from "node:child_process";

export function implicitGithubRepo(cwd: string | undefined, env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (env.GH_HOST && env.GH_HOST.toLowerCase() !== "github.com") return undefined;
  if (env.GH_REPO) return /^[\w-]+\/[\w.-]+$/.test(env.GH_REPO) ? env.GH_REPO : undefined;
  if (!cwd) return undefined;
  try {
    const git = (...args: string[]) => execFileSync("git", ["-C", cwd, ...args], {
      env, encoding: "utf8", timeout: 2000, maxBuffer: 64 * 1024, stdio: ["ignore", "pipe", "pipe"],
    }).trim();
    // gh kann einen eigenen Standard-Remote wählen. Alle möglichen Ziele
    // müssen deshalb dasselbe Konto haben; unklare Konfiguration bleibt fremd.
    const config = git("config", "--get-regexp", "^remote\\..*\\.(url|gh-resolved)$");
    if (config.split("\n").some(line => /\.gh-resolved\s/.test(line) && !/\sbase$/.test(line))) return undefined;
    const remotes = git("remote").split("\n").filter(Boolean);
    const repos = remotes.flatMap(remote => git("remote", "get-url", "--all", remote).split("\n").map(url => {
      const match = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(url);
      return match?.[1];
    }));
    if (!repos.length || repos.some(repo => !repo)) return undefined;
    const owners = new Set(repos.map(repo => repo!.split("/")[0]!.toLowerCase()));
    return owners.size === 1 ? repos[0] : undefined;
  } catch {
    return undefined;
  }
}
