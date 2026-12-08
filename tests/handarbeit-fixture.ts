import { readFileSync } from "node:fs";
import { defaultCheckDeps, type ManualIssue } from "../src/lib/handarbeit/check";
import { defaultPageDeps, type PageDeps } from "../src/lib/handarbeit/page";
import type { RunDeps } from "../src/lib/handarbeit/run";

export const STORE_URL = "https://store.example/de/app/mondgarten/id1234567890";
export const STORE_SENTENCE = "hat sich nicht als Händler für diese App ausgewiesen";
export const proof = (fields: string) => `\n\`\`\`pruefung\n${fields}\n\`\`\`\n`;
export const traderProof = proof(`- url: ${STORE_URL}\n  enthaelt: "${STORE_SENTENCE}"`);
export const fixtureHtml = (name: "private" | "trader") => readFileSync(new URL(`./fixtures/handarbeit/store-${name}.html`, import.meta.url), "utf8");
export const htmlResponse = (html: string, status = 200) => new Response(html, { status, headers: { "Content-Type": "text/html; charset=utf-8" } });
export function manualIssue(body = traderProof): ManualIssue {
  return { repo: "owner/repo", number: 1, title: "Händlerstatus prüfen", body, url: "https://github.com/owner/repo/issues/1", state: "open", labels: ["handarbeit"], author: "owner" };
}

export function harness(body = traderProof, page: Partial<PageDeps> = {}) {
  let issue = manualIssue(body);
  const writes: { body?: string; state?: "closed" }[] = [];
  const comments: string[] = [];
  const notices: string[] = [];
  const output: string[] = [];
  const calls: string[] = [];
  const deps: RunDeps = {
    ...defaultCheckDeps,
    now: () => new Date("2026-11-21T12:32:00Z"), timeZone: "Europe/Berlin",
    page: { ...defaultPageDeps, resolve: async () => ["93.184.216.34"], fetcher: async url => {
      calls.push(url);
      return htmlResponse(fixtureHtml("private"));
    }, ...page },
    github: {
      read: async () => ({ ...issue }),
      update: async (_issue, fields) => { writes.push(fields); issue = { ...issue, ...fields }; },
      comment: async (_issue, text) => { comments.push(text); },
    },
    notify: async text => { notices.push(text); }, out: text => { output.push(text); },
  };
  return { deps, writes, comments, notices, output, calls, issue: () => ({ ...issue }), setIssue: (next: ManualIssue) => { issue = next; } };
}
