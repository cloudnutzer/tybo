import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { runHandarbeitCli, type CliDeps } from "../src/lib/handarbeit/cli";
import { parseHandarbeitConfig } from "../src/lib/handarbeit/config";
import { githubIssues } from "../src/lib/handarbeit/github";
import { fixtureHtml, harness, htmlResponse, traderProof } from "./handarbeit-fixture";

export const apiIssue = (number: number, body: string | null = null) => ({
  number, body, title: `Aufgabe ${number}`, state: "open", user: { login: "owner" }, labels: [{ name: "handarbeit" }],
});

export function cliHarness() {
  const h = harness();
  const output: string[] = [];
  const errors: string[] = [];
  const commands: { args: string[]; input?: string }[] = [];
  let pages = [[apiIssue(1)]];
  const deps: CliDeps = {
    ...h.deps, root: "/test-projekt", read: async () => '{"repos":["owner/repo"],"label":"handarbeit"}',
    out: text => { output.push(text); }, err: text => { errors.push(text); },
    lock: async () => { throw new Error("Lesender Aufruf darf keine Sperre schreiben"); },
    run: async (args, input) => {
      commands.push({ args, input });
      if (args[0] !== "gh") throw new Error("Kein notify beim Lesen");
      if (args.includes("PATCH") || args.includes("POST")) throw new Error("Keine Schreibaufrufe beim Lesen");
      if (args[2] === "repos/owner/repo") return { code: 0, stdout: '{"private":true}' };
      if (args.includes("--paginate") && args.includes("--slurp")) return { code: 0, stdout: JSON.stringify(pages) };
      throw new Error("Ungeplanter gh-Aufruf");
    },
  };
  return { ...h, deps, output, errors, commands, setPages: (next: typeof pages) => { pages = next; } };
}

describe("bun run offen", () => {
  test("vier Kategorien, Belege, alle Seiten jenseits von 30 Issues, ausschließlich lesend", async () => {
    const h = cliHarness();
    const second = traderProof.replaceAll("store.example", "trader.example");
    const failed = traderProof.replaceAll("store.example", "failed.example");
    h.setPages([[...Array.from({ length: 31 }, (_, index) => apiIssue(index + 1))], [apiIssue(32, traderProof), apiIssue(33, second), apiIssue(34, failed)]]);
    h.deps.page.fetcher = async url => {
      if (url.includes("failed.example")) throw new Error("offline");
      return htmlResponse(fixtureHtml(url.includes("trader.example") ? "trader" : "private"));
    };
    expect(await runHandarbeitCli([], "read", h.deps)).toBe(0);
    expect(h.errors).toEqual([]);
    expect(h.output).toHaveLength(34);
    expect(h.output[0]).toContain("nicht maschinell prüfbar");
    expect(h.output[31]).toContain("erledigt (Alle Bedingungen belegt.)");
    expect(h.output[31]).toContain("HTTP 200");
    expect(h.output[32]).toContain("offen (");
    expect(h.output[33]).toContain("Prüfung gescheitert (");
    expect(h.commands).toHaveLength(2);
    expect(h.commands[1].args[2]).toContain("labels=handarbeit&per_page=100");
  });

  test("öffentliche Repos: ohne Schreibrecht kein Seitenabruf", async () => {
    const h = cliHarness();
    h.deps.run = async args => {
      h.commands.push({ args });
      if (args[2] === "repos/owner/repo") return { code: 0, stdout: '{"private":false}' };
      if (args[2].endsWith("/permission")) return { code: 0, stdout: '{"permission":"read"}' };
      return { code: 0, stdout: JSON.stringify([[apiIssue(1, traderProof)]]) };
    };
    expect(await runHandarbeitCli([], "read", h.deps)).toBe(0);
    expect(h.calls).toEqual([]);
    expect(h.output[0]).toContain("Autor hat kein Schreibrecht");
  });

  test("öffentlicher Autor mit Schreibrecht wird geprüft; Pull Requests werden ausgelassen", async () => {
    const h = cliHarness();
    h.deps.run = async args => {
      if (args[2] === "repos/owner/repo") return { code: 0, stdout: '{"private":false}' };
      if (args[2].endsWith("/permission")) return { code: 0, stdout: '{"permission":"write"}' };
      return { code: 0, stdout: JSON.stringify([[apiIssue(1, traderProof), { ...apiIssue(2, traderProof), pull_request: {} }]]) };
    };
    expect(await runHandarbeitCli([], "read", h.deps)).toBe(0);
    expect(h.calls).toHaveLength(1);
    expect(h.output).toHaveLength(1);
  });

  test.each(["fehlt", "kaputt", "github", "json", "schema", "timezone"])("Abbruch mit 1 und einer stderr-Zeile: %s", async failure => {
    const h = cliHarness();
    if (failure === "fehlt") h.deps.read = async () => { throw new Error("secret=file"); };
    if (failure === "kaputt") h.deps.read = async () => "{}";
    if (failure === "github") h.deps.run = async () => ({ code: 1, stdout: "secret=remote" });
    if (failure === "json") h.deps.run = async () => ({ code: 0, stdout: "secret=remote" });
    if (failure === "schema") h.deps.run = async () => ({ code: 0, stdout: "{}" });
    if (failure === "timezone") h.deps.timeZone = "kein/zeitort";
    expect(await runHandarbeitCli([], "read", h.deps)).toBe(1);
    expect(h.errors).toHaveLength(1);
    expect(h.errors[0]).not.toContain("secret");
    expect(h.output).toEqual([]);
  });

  test("Konfiguration wird je Aufruf neu gelesen; andere Datei wählbar", async () => {
    const h = cliHarness();
    const paths: string[] = [];
    let reads = 0;
    h.deps.read = async path => {
      paths.push(path);
      if (++reads === 2) throw new Error("fehlt jetzt");
      return '{"repos":["owner/repo"],"label":"handarbeit"}';
    };
    expect(await runHandarbeitCli(["--config", "config/beispiel.json"], "read", h.deps)).toBe(0);
    expect(await runHandarbeitCli(["--config", "config/beispiel.json"], "read", h.deps)).toBe(1);
    expect(paths).toEqual([join(h.deps.root, "config/beispiel.json"), join(h.deps.root, "config/beispiel.json")]);
  });

  test("offen nimmt keinen schreibenden Schalter an; Hilfe liest keine Konfiguration", async () => {
    for (const args of [["--apply"], ["--probelauf"], ["--config"], ["--config", "a", "--config", "b"]]) {
      const h = cliHarness();
      expect(await runHandarbeitCli(args, "read", h.deps)).toBe(1);
      expect(h.commands).toEqual([]);
    }
    const h = cliHarness();
    h.deps.read = async () => { throw new Error("nicht lesen"); };
    expect(await runHandarbeitCli(["--help"], "read", h.deps)).toBe(0);
    expect(h.output[0]).toContain("nur lesend");
  });
});

describe("Konfiguration und GitHub-Schreibschnittstelle", () => {
  test.each([
    '{}', 'null', '{"repos":[],"label":"handarbeit"}', '{"repos":["owner/repo","OWNER/REPO"],"label":"handarbeit"}',
    '{"repos":["https://github.com/owner/repo"],"label":"handarbeit"}', '{"repos":["owner/repo"],"label":"a,b"}',
    '{"repos":["owner/repo"],"label":"handarbeit","unknown":true}',
  ])("ungültige Einstellungen werden nicht still ergänzt (%#)", raw => { expect(() => parseHandarbeitConfig(raw)).toThrow(); });

  test("Text und Schließen in einem PATCH; mehrzeiliger Kommentar über stdin, nie Shell", async () => {
    const h = harness();
    const calls: { args: string[]; input?: string }[] = [];
    const github = githubIssues(async (args, input) => { calls.push({ args, input }); return { code: 0, stdout: '{}' }; });
    await github.update(h.issue(), { body: "- [x] Fertig\n", state: "closed" });
    await github.comment(h.issue(), "Beleg\n\n    Mehrzeilig `wörtlich` $(unverändert)");
    expect(calls[0].args).toEqual(["gh", "api", "repos/owner/repo/issues/1", "--method", "PATCH", "--input", "-"]);
    expect(JSON.parse(calls[0].input!)).toEqual({ body: "- [x] Fertig\n", state: "closed" });
    expect(JSON.parse(calls[1].input!).body).toContain("\n\n    Mehrzeilig `wörtlich` $(unverändert)");
  });
});

describe("Routine und Probelauf", () => {
  test("--probelauf hat dieselben Belege, ohne Sperre, PATCH, Kommentar oder notify", async () => {
    const h = cliHarness();
    h.setPages([[apiIssue(1, traderProof)]]);
    expect(await runHandarbeitCli(["--probelauf"], "routine", h.deps)).toBe(0);
    expect(h.output[0]).toContain("keine Änderungen");
    expect(h.output[1]).toContain("erledigt");
    expect(h.commands).toHaveLength(2);
  });

  test.each(["ok", "notify", "comment"])("echter Lauf hält Sperre bis nach dem Versand; Ergebnis %s", async outcome => {
    const h = cliHarness();
    let locked = false;
    h.deps.lock = async () => { locked = true; return async () => { locked = false; }; };
    const issue = apiIssue(1, traderProof);
    h.deps.run = async (args, input) => {
      expect(locked).toBe(true);
      h.commands.push({ args, input });
      if (args[0] !== "gh") {
        expect(args.slice(1, 6)).toEqual(["run", "notify", "--source", "handarbeit", "--plain"]);
        return { code: outcome === "notify" ? 1 : 0, stdout: "" };
      }
      if (args[2] === "repos/owner/repo") return { code: 0, stdout: '{"private":true}' };
      if (args.includes("--paginate")) return { code: 0, stdout: JSON.stringify([[issue]]) };
      if (args.includes("PATCH")) {
        expect(JSON.parse(input!)).toEqual({ state: "closed" });
        return { code: 0, stdout: '{}' };
      }
      if (args.includes("POST")) return { code: outcome === "comment" ? 1 : 0, stdout: '{}' };
      return { code: 0, stdout: JSON.stringify(issue) };
    };
    expect(await runHandarbeitCli([], "routine", h.deps)).toBe(outcome === "ok" ? 0 : 1);
    expect(locked).toBe(false);
    expect(h.commands.filter(call => call.args.includes("PATCH"))).toHaveLength(1);
    expect(h.commands.filter(call => call.args[0] !== "gh")).toHaveLength(1);
    expect(h.errors).toHaveLength(outcome === "ok" ? 0 : 1);
  });

  test("ohne Änderung kein Kommentar und kein notify", async () => {
    const h = cliHarness();
    h.deps.lock = async () => async () => {};
    expect(await runHandarbeitCli([], "routine", h.deps)).toBe(0);
    expect(h.commands).toHaveLength(2);
    expect(h.errors).toEqual([]);
  });
});
