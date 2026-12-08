import { changedBody, inspectIssue, issueReport, type CheckDeps, type IssueCheck, type ManualIssue } from "./check";
import { HandarbeitError } from "./config";

export interface IssuePort {
  read(issue: ManualIssue): Promise<ManualIssue>;
  update(issue: ManualIssue, fields: { body?: string; state?: "closed" }): Promise<void>;
  comment(issue: ManualIssue, text: string): Promise<void>;
}
export interface RunDeps extends CheckDeps {
  github: IssuePort;
  notify(text: string): Promise<void>;
  out(text: string): void;
}

/** Aufrufer hält bei schreibenden Läufen eine Prozesssperre; Probelauf bleibt vollständig lesend. */
export async function runIssues(issues: ManualIssue[], deps: RunDeps, dryRun: boolean): Promise<IssueCheck[]> {
  const results: IssueCheck[] = [];
  const changed: string[] = [];
  let writeFailed = false;
  let failure: unknown;
  try {
    for (const issue of issues) {
      const result = await inspectIssue(issue, deps);
      const closes = result.category === "erledigt";
      if (!dryRun && issue.state === "open" && (closes || result.points.length > 0)) {
        const fresh = await deps.github.read(issue);
        if (fresh.body !== issue.body || fresh.state !== "open" || fresh.trusted === false || fresh.labels.join("\n") !== issue.labels.join("\n")) {
          result.category = "Prüfung gescheitert";
          result.reason = "Issue während der Prüfung geändert; keine Änderung übernommen.";
          result.points = [];
        } else {
          const body = changedBody(result);
          await deps.github.update(fresh, { ...(body !== fresh.body ? { body } : {}), ...(closes ? { state: "closed" as const } : {}) });
          const action = closes ? "geschlossen" : `${result.points.length} Checklistenpunkt(e) abgehakt`;
          const summary = `${issue.repo}#${issue.number}: ${action}`;
          changed.push(summary);
          try {
            await deps.github.comment(fresh, [
              `Automatische Handarbeitsprüfung: ${action}.`,
              ...result.evidence.map(line => `\n    ${line}`),
            ].join("\n"));
          } catch {
            // Die Änderung ist schon geschehen. Kein Wiederholen mit einem zweiten Kommentar.
            writeFailed = true;
          }
        }
      }
      results.push(result);
      deps.out(issueReport(result, deps.secrets));
    }
  } catch (error) { failure = error; }
  // Auch nach einem späteren GitHub-Ausfall bereits bestätigte Änderungen gesammelt melden.
  if (!dryRun && changed.length) await deps.notify(["Handarbeits-Issues aktualisiert:", ...changed].join("\n"));
  if (failure) throw failure;
  if (writeFailed) throw new HandarbeitError("GitHub-Kommentar gescheitert; die bestätigten Änderungen sind bereits übernommen.");
  return results;
}
