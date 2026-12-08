import { z } from "zod";
import type { ManualIssue } from "./check";
import { HandarbeitError, type HandarbeitConfig } from "./config";
import type { IssuePort } from "./run";

export type CommandRunner = (args: string[], input?: string) => Promise<{ code: number; stdout: string }>;

/** Ohne Shell; Antwort und Fehler bleiben beim Aufrufer, kein ungefiltertes gh-Log. */
export const runCommand: CommandRunner = async (args, input) => {
  const proc = Bun.spawn(args, { stdin: input === undefined ? "ignore" : new Blob([input]), stdout: "pipe", stderr: "ignore" });
  let timedOut = false;
  const timeout = setTimeout(() => { timedOut = true; proc.kill("SIGKILL"); }, 60_000);
  try {
    const [code, stdout] = await Promise.all([proc.exited, new Response(proc.stdout).text()]);
    return { code: timedOut ? 1 : code, stdout };
  } finally { clearTimeout(timeout); }
};

const issueSchema = z.object({
  number: z.number().int().positive(), title: z.string(), body: z.string().nullable(),
  state: z.enum(["open", "closed"]),
  labels: z.array(z.object({ name: z.string() })),
  user: z.object({ login: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9\[\]-]*$/) }),
});

export interface GithubIssues extends IssuePort { list(config: HandarbeitConfig): Promise<ManualIssue[]> }

export function githubIssues(run: CommandRunner = runCommand): GithubIssues {
  const privateRepos = new Map<string, boolean>();
  async function api(path: string, flags: string[] = [], payload?: object): Promise<unknown> {
    let response: Awaited<ReturnType<CommandRunner>>;
    try {
      response = await run(["gh", "api", path, ...flags, ...(payload ? ["--input", "-"] : [])], payload ? JSON.stringify(payload) : undefined);
    } catch { throw new HandarbeitError("GitHub-Aufruf gescheitert; Anmeldung und Verbindung prüfen."); }
    if (response.code !== 0) throw new HandarbeitError("GitHub-Aufruf gescheitert; Anmeldung, Rechte und Verbindung prüfen.");
    try { return JSON.parse(response.stdout); }
    catch { throw new HandarbeitError("GitHub lieferte keine lesbaren aktuellen Daten."); }
  }
  async function trusted(repo: string, author: string): Promise<boolean> {
    if (privateRepos.get(repo) === true) return true;
    const permission = await api(`repos/${repo}/collaborators/${encodeURIComponent(author)}/permission`);
    const parsed = z.object({ permission: z.string() }).safeParse(permission);
    if (!parsed.success) throw new HandarbeitError("GitHub-Schreibrecht ließ sich nicht feststellen.");
    return ["admin", "write", "maintain"].includes(parsed.data.permission);
  }
  async function parse(repo: string, value: unknown): Promise<ManualIssue> {
    const parsed = issueSchema.safeParse(value);
    if (!parsed.success) throw new HandarbeitError("GitHub lieferte unvollständige Issue-Daten.");
    const data = parsed.data;
    return {
      repo, number: data.number, title: data.title, body: data.body ?? "", state: data.state,
      labels: data.labels.map(label => label.name), author: data.user.login,
      url: `https://github.com/${repo}/issues/${data.number}`, trusted: await trusted(repo, data.user.login),
    };
  }
  const pathOf = (issue: ManualIssue) => `repos/${issue.repo}/issues/${issue.number}`;
  return {
    async list(config) {
      const issues: ManualIssue[] = [];
      for (const repo of config.repos) {
        const metadata = z.object({ private: z.boolean() }).safeParse(await api(`repos/${repo}`));
        if (!metadata.success) throw new HandarbeitError("GitHub lieferte keinen eindeutigen Repository-Zustand.");
        privateRepos.set(repo, metadata.data.private);
        // --slurp hält die Seiten als getrennte Arrays; Pull Requests gehören nicht zum Bestand.
        const pages = await api(`repos/${repo}/issues?state=open&labels=${encodeURIComponent(config.label)}&per_page=100`, ["--paginate", "--slurp"]);
        if (!Array.isArray(pages) || pages.some(page => !Array.isArray(page))) throw new HandarbeitError("GitHub-Issueliste ist unvollständig oder ungültig.");
        const seen = new Set<number>();
        for (const raw of pages.flat()) {
          if (raw && typeof raw === "object" && "pull_request" in raw) continue;
          const issue = await parse(repo, raw);
          if (issue.state !== "open" || !issue.labels.includes(config.label) || seen.has(issue.number)) continue;
          seen.add(issue.number);
          issues.push(issue);
        }
      }
      return issues;
    },
    read: async issue => parse(issue.repo, await api(pathOf(issue))),
    async update(issue, fields) { await api(pathOf(issue), ["--method", "PATCH"], fields); },
    async comment(issue, text) { await api(`${pathOf(issue)}/comments`, ["--method", "POST"], { body: text }); },
  };
}
