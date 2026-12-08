import { maskSecrets } from "../jobs/mask";
import { parseChecks, tickChecklist, type CheckDocument } from "./format";
import { checkPage, defaultPageDeps, type PageDeps, type PageResult } from "./page";

export interface ManualIssue {
  repo: string;
  number: number;
  title: string;
  body: string;
  url: string;
  state: "open" | "closed";
  labels: string[];
  author: string;
  trusted?: boolean;
}
export type IssueCategory = "erledigt" | "offen" | "nicht maschinell prüfbar" | "Prüfung gescheitert";
export interface IssueCheck {
  issue: ManualIssue;
  category: IssueCategory;
  reason: string;
  document?: CheckDocument;
  results: PageResult[];
  evidence: string[];
  points: number[];
}
export interface CheckDeps {
  page: PageDeps;
  now(): Date;
  timeZone: string;
  secrets: readonly string[];
}
export const defaultCheckDeps: CheckDeps = { page: defaultPageDeps, now: () => new Date(), timeZone: "UTC", secrets: [] };

/** Alle Querywerte maskieren, nicht nur bekannte Tokennamen. */
export function safeUrl(raw: string): string {
  try {
    const url = new URL(raw);
    url.username = "";
    url.password = "";
    url.hash = "";
    return url.origin + url.pathname + (url.search ? "?[verborgen]" : "");
  } catch { return "[ungültige Adresse]"; }
}
export function safeText(text: string, secrets: readonly string[]): string {
  return maskSecrets(text.replace(/https?:\/\/[^\s<>"„“]+/gi, safeUrl), secrets)
    .replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
}
const short = (text: string, max = 200) => text.length > max ? text.slice(0, max - 1) + "…" : text;

function evidence(result: PageResult, deps: CheckDeps, urls: string[]): string {
  // Auch ein im Seitentext wiederholter URL-Parameter darf nicht im Beleg stehen.
  const secrets = [...deps.secrets, ...urls.flatMap(url => [...new URL(url).searchParams.values()].filter(Boolean))];
  const when = new Intl.DateTimeFormat("de-DE", {
    timeZone: deps.timeZone, dateStyle: "medium", timeStyle: "long",
  }).format(deps.now());
  const clean = (text: string) => safeText(text, secrets);
  const address = urls[0] === result.url ? result.url : `${safeUrl(urls[0])} → ${safeUrl(result.url)}`;
  return `${clean(address)} | HTTP ${result.status ?? "unbekannt"} | ${when} (${deps.timeZone}) | ${result.outcome === "passed" ? "bestanden" : result.outcome === "open" ? "offen" : "gescheitert"}: ${short(clean(result.detail), 400)}${result.excerpt ? ` | Text: „${short(clean(result.excerpt))}“` : ""}`;
}

export async function inspectIssue(issue: ManualIssue, deps: CheckDeps = defaultCheckDeps): Promise<IssueCheck> {
  const base: IssueCheck = { issue, category: "Prüfung gescheitert", reason: "", results: [], evidence: [], points: [] };
  if (issue.trusted === false) return { ...base, reason: "Öffentliches Repo: Autor hat kein Schreibrecht; Prüfzeilen nicht ausgeführt." };
  let document: CheckDocument;
  try { document = parseChecks(issue.body); }
  catch (error) { return { ...base, reason: error instanceof Error ? error.message : "Prüfzeilen ungültig." }; }
  if (!document.checks.length) return { ...base, document, category: "nicht maschinell prüfbar", reason: "Keine Prüfzeilen im Issue." };
  const results: PageResult[] = [];
  const proofs: string[] = [];
  for (const check of document.checks) {
    const result = await checkPage(check, deps.page);
    results.push(result);
    proofs.push(evidence(result, deps, [check.url, result.url]));
  }
  if (results.some(result => result.outcome === "failed")) {
    return { ...base, document, results, evidence: proofs, reason: "Mindestens eine Prüfung gescheitert; keine Änderung an diesem Issue." };
  }
  const proven = document.checklist.flatMap((_point, index) => {
    const checks = document.checks.flatMap((check, i) => check.point === index ? [results[i]] : []);
    return checks.length && checks.every(result => result.outcome === "passed") ? [index] : [];
  });
  const points = proven.filter(index => !document.checklist[index].checked);
  const remaining = document.checklist.some((point, index) => !point.checked && !proven.includes(index));
  const completed = results.every(result => result.outcome === "passed") && !remaining;
  return { ...base, document, results, evidence: proofs, points, category: completed ? "erledigt" : "offen",
    reason: remaining ? "Weitere Checklistenpunkte sind nicht bewiesen." : completed ? "Alle Bedingungen belegt." : "Nicht alle Bedingungen erfüllt." };
}

export function changedBody(result: IssueCheck): string {
  return result.document ? tickChecklist(result.issue.body, result.document.checklist, result.points) : result.issue.body;
}

export function issueReport(result: IssueCheck, secrets: readonly string[] = []): string {
  const { issue } = result;
  return [
    `${issue.repo}#${issue.number}: ${safeText(issue.title, secrets)}: ${result.category} (${result.reason})`,
    `  ${safeText(safeUrl(issue.url), secrets)}`,
    ...result.evidence.map(line => `  ${line}`),
  ].join("\n");
}
