/**
 * M16-03 (Teil): kopflose agy-Läufe ohne Prozessstart. Argumente je Rechte-Stufe,
 * Umgebung im Kontomodus, Eingabezeile, Ereignisstrom und Übersetzung der Sperrmuster.
 * Echte Läufe: tests/agy-headless.e2e.test.ts hinter TYBO_AGY_E2E=1.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AGY_INPUT_MAX_BYTES, AGY_READ_DENY, agyDenyRules, agyFixedDeny, agyHeadlessArgs, agyHeadlessEnv, agyHeadlessInput,
  agyReadAllow, claudeToolPatternToAgy, parseAgyHeadless,
} from "../src/lib/engines/agy-headless";

const permissions = (args: string[]) => JSON.parse(args[args.indexOf("--settings") + 1]).permissions as { allow?: string[]; deny: string[] };
const deny = (args: string[]) => permissions(args).deny;
const tmp = mkdtempSync(join(tmpdir(), "tybo-agy-headless-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const ev = (event: string, body: object) => JSON.stringify({ event, ...body });
const usage = { input_tokens: 10, output_tokens: 2, thinking_tokens: 1, cache_read_tokens: 0, total_tokens: 12 };

describe("Argumente je Rechte-Stufe", () => {
  test("lesen: Sperrregeln für Befehle, Schreiben, MCP und Browser, kein Freibrief, kein wirkungsloses --mode plan", () => {
    const args = agyHeadlessArgs({ model: "gemini-4-neon-xhigh", rights: "lesen", jsonSchemaFile: "/s.json", printTimeoutMs: 90_500, addDirs: ["/a", "/b"] });
    expect(args).toEqual([
      "--model", "gemini-4-neon-xhigh", "--input-format", "stream-json", "--output-format", "stream-json",
      "--settings", expect.any(String), "--disable-slash-commands", "--print-timeout", "91s",
      "--json-schema", "/s.json", "--add-dir", "/a", "--add-dir", "/b",
    ]);
    expect(permissions(args)).toEqual({ deny: [...AGY_READ_DENY] });
    expect(args).not.toContain("--mode");
    expect(args).not.toContain("--dangerously-skip-permissions");
    expect(args).not.toContain("-p");
  });

  test("lesen mit Lesewurzeln: read_file-Erlaubnis je Wurzel, die Sperrliste bleibt vollständig", () => {
    const fixed = agyFixedDeny("/Users/x");
    const args = agyHeadlessArgs({ model: "gemini-4-neon-xhigh", rights: "lesen", deny: fixed, printTimeoutMs: 1000, readRoots: ["/gibt/es/nicht/repo", "/gibt/es/nicht/repo/.git/"] });
    expect(permissions(args)).toEqual({
      allow: ["read_file(/gibt/es/nicht/repo)", "read_file(/gibt/es/nicht/repo/.git)"],
      deny: [...AGY_READ_DENY, ...fixed],
    });
    expect(args).not.toContain("--dangerously-skip-permissions");
  });

  test("voll: ohne Rückfragen, aber mit genau den übergebenen Sperrregeln", () => {
    const rules = ["command(gh pr merge)", "command(launchctl)"];
    const args = agyHeadlessArgs({ model: "gemini-4-neon-xhigh", rights: "voll", deny: rules, printTimeoutMs: 60_000 });
    expect(args).toEqual(expect.arrayContaining(["--dangerously-skip-permissions", "--mode", "accept-edits", "--disable-slash-commands"]));
    expect(deny(args)).toEqual(rules);
    expect(args).not.toContain("--json-schema");
  });

  test("Lesewurzeln: wie angegeben und aufgelöst, nur absolute Pfade, nie die Wurzel", () => {
    const real = realpathSync(tmp);
    const link = join(tmp, "verweis");
    symlinkSync(join(real, "ziel"), link);
    // Ziel fehlt: realpath scheitert, die Regel bleibt wie angegeben
    expect(agyReadAllow([link])).toEqual([`read_file(${link})`]);
    mkdirSync(join(real, "ziel"));
    expect(agyReadAllow([link, `${link}/`])).toEqual([`read_file(${link})`, `read_file(${join(real, "ziel")})`]);
    expect(agyReadAllow(["/a/b"], () => "/c/d")).toEqual(["read_file(/a/b)", "read_file(/c/d)"]);
    expect(agyReadAllow(["/a/b"], () => "/")).toEqual(["read_file(/a/b)"]);
    expect(agyReadAllow([])).toEqual([]);
    for (const root of ["", "relativ/ordner", ".", "/", "//", "/a(b)", "/a)b", "/a\nb"]) expect(() => agyReadAllow([root])).toThrow("Lesewurzel");
  });

  test("voll: Lesewurzeln stehen in allow, ändern aber an der Sperrliste nichts", () => {
    const rules = ["command(gh pr merge)"];
    const args = agyHeadlessArgs({ model: "gemini-4-neon-xhigh", rights: "voll", deny: rules, printTimeoutMs: 1000, readRoots: ["/r"] });
    expect(permissions(args)).toEqual({ allow: ["read_file(/r)"], deny: rules });
  });

  test("Modellkennung nur aus sicheren Zeichen", () => {
    for (const model of ["", "gemini 4", "--mode", "a;b"]) {
      expect(() => agyHeadlessArgs({ model, rights: "lesen", printTimeoutMs: 1000 })).toThrow("Modellkennung");
    }
  });

  test("feste Sperren schützen Dienste und Zugangsdaten anderer Programme", () => {
    const fixed = agyFixedDeny("/Users/x/");
    expect(fixed).toEqual(expect.arrayContaining(["command(launchctl)", "command(kill)", "command(sudo)", "read_file(/Users/x/.gemini)", "read_file(/Users/x/.ssh)", "read_file(/Users/x/.codex)"]));
    expect(agyFixedDeny("").some((r) => r.startsWith("read_file("))).toBe(false);
  });
});

describe("Eingabe und Umgebung", () => {
  test("der Auftrag geht als eine stream-json-Zeile über stdin", () => {
    const line = agyHeadlessInput("Prüfe \"das\"\nbitte");
    expect(line.endsWith("\n")).toBe(true);
    expect(JSON.parse(line)).toEqual({ event: "user", message: { content: "Prüfe \"das\"\nbitte" } });
  });

  test("zu lange Aufträge scheitern laut statt still gekürzt zu werden", () => {
    expect(() => agyHeadlessInput("x".repeat(AGY_INPUT_MAX_BYTES))).toThrow("zu lang");
    expect(() => agyHeadlessInput("ä".repeat(AGY_INPUT_MAX_BYTES / 2))).toThrow("zu lang");
    expect(agyHeadlessInput("x".repeat(AGY_INPUT_MAX_BYTES - 100)).length).toBeLessThanOrEqual(AGY_INPUT_MAX_BYTES);
  });

  test("Kontomodus: Selbst-Update aus, kein Schlüssel und kein zweiter Anmeldeweg, Eingabe unverändert", () => {
    const base = { PATH: "/bin", HOME: "/h", GH_TOKEN: "gh", GEMINI_API_KEY: "g", GOOGLE_API_KEY: "g2", AGY_AUTH: "apiKey", GOOGLE_CLOUD_PROJECT: "p", OPENAI_API_KEY: "o" };
    const env = agyHeadlessEnv(base);
    expect(env).toEqual({ PATH: "/bin", HOME: "/h", GH_TOKEN: "gh", AGY_CLI_DISABLE_AUTO_UPDATE: "true" });
    expect(base.GEMINI_API_KEY).toBe("g");
  });
});

describe("Ereignisstrom", () => {
  test("Erfolg mit Schema: Text, strukturierte Antwort, Kennung, Verbrauch", () => {
    const out = [
      ev("init", { conversation_id: "c1", init: { model: "m" } }),
      ev("step_update", { step_update: { conversation_id: "c1", state: "DONE", step_type: "agent_response" } }),
      "kein json",
      ev("result", { result: { conversation_id: "c1", status: "SUCCESS", response: "{\"ok\":true}", structured_output: { ok: true }, usage } }),
    ].join("\n");
    expect(parseAgyHeadless(out, "", 0)).toEqual({ status: "ok", text: "{\"ok\":true}", structured: { ok: true }, conversationId: "c1", usage, deniedSteps: [] });
  });

  test("gesperrte Schritte zählen, der Lauf bleibt erfolgreich (Beleg b3)", () => {
    const step = (cmd: string, message: string) => ev("step_update", { step_update: { state: "ERROR", step_type: "tool", tool_name: "run_command",
      tool_info: { name: "run_command", parameters: { CommandLine: cmd }, error: { type: "TOOL_ERROR", message } } } });
    const out = [
      step("curl -sI https://example.com", "permission check failed for unsandboxed \"curl\": Permission denied for unsandboxed(curl). Matches user-configured deny rule."),
      step("false", "Command exited with code 1"),
      ev("result", { result: { conversation_id: "c", status: "SUCCESS", response: "fertig", usage } }),
    ].join("\n");
    const r = parseAgyHeadless(out, "", 0);
    expect(r.status).toBe("ok");
    expect(r.deniedSteps).toEqual([{ tool: "run_command", target: "curl -sI https://example.com" }]);
  });

  // Prüfer issue-290 in tage und Probe 5.12.2026 (agy 1.5.25): Lesen von .git ohne Erlaubnis
  const promptDenied = (path: string) => ev("step_update", { step_update: { state: "ERROR", step_type: "tool", tool_name: "read_file",
    tool_info: { name: "read_file", parameters: { Path: path }, error: { type: "TOOL_ERROR",
      message: `permission check failed for read_file "${path}": user denied permission for read_file(${path})\nDo not attempt to circumvent this denial` } } } });
  const HEADLESS_NOTICE = "warning: --mode plan has no effect while slash command expansion is disabled.\njetski: no output produced — a tool required the \"read_file\" permission " +
    "that headless mode cannot prompt for, so it was auto-denied. Add an allow-rule under permissions.allow in settings.json (e.g. read_file(<target>)).";

  test("kopflos abgelehnte Rückfrage: Erfolg ohne Antwort ist ein Fehler mit Pfad", () => {
    const out = [
      ev("init", { conversation_id: "c" }),
      promptDenied("/r/.git/HEAD"),
      ev("result", { result: { conversation_id: "c", status: "SUCCESS", response: "", usage, denied_actions: [{ action: "read_file", display_name: "ReadFile" }] } }),
    ].join("\n");
    const r = parseAgyHeadless(out, HEADLESS_NOTICE, 0);
    expect(r.status).toBe("error");
    expect(r.deniedSteps).toEqual([{ tool: "read_file", target: "/r/.git/HEAD", prompt: true }]);
    expect(r.error?.kind).toBe("permission_prompt");
    expect(r.error?.text).toContain("read_file eine Rückfrage brauchte, die kopflos abgelehnt wurde (/r/.git/HEAD)");
    // Ohne Schritt (Lesen außerhalb, Schritt meldet DONE) reicht denied_actions oder der Hinweis auf stderr
    const quiet = ev("result", { result: { status: "SUCCESS", response: "", denied_actions: [{ action: "read_file" }] } });
    expect(parseAgyHeadless(quiet, "", 0).error?.kind).toBe("permission_prompt");
    expect(parseAgyHeadless(ev("result", { result: { status: "SUCCESS", response: "" } }), HEADLESS_NOTICE, 0).error?.text).toContain("ein Werkzeug");
  });

  test("antwortet agy trotz abgelehnter Rückfrage, zählt die Antwort", () => {
    const out = [promptDenied("/r/.env"), ev("result", { result: { status: "SUCCESS", response: "x", structured_output: { ok: 1 }, denied_actions: [{ action: "read_file" }] } })].join("\n");
    const r = parseAgyHeadless(out, HEADLESS_NOTICE, 0);
    expect(r.status).toBe("ok");
    expect(r.deniedSteps).toEqual([{ tool: "read_file", target: "/r/.env", prompt: true }]);
    // Leere Antwort ohne Hinweis bleibt Sache des Aufrufers (kein structured_output, kein Text)
    expect(parseAgyHeadless(ev("result", { result: { status: "SUCCESS", response: "" } }), "", 0).status).toBe("ok");
  });

  test("Kontingent-Ende, Fehlerstatus und fehlendes Ergebnis sind Fehler mit Klasse", () => {
    const quota = parseAgyHeadless(ev("result", { result: { status: "ERROR", response: "", error: "x" } }), 'AGY_ERROR:{"reason":"QUOTA_EXHAUSTED","short_error":"q"}', 1);
    expect(quota.status).toBe("error");
    expect(quota.error).toEqual({ kind: "quota", text: "agy: Das Kontingent ist aufgebraucht." });
    const signedOut = parseAgyHeadless("", "Error: authentication required. Run 'agy' to log in, then retry.", 1);
    expect(signedOut.error?.kind).toBe("auth");
    expect(parseAgyHeadless("", "", 1).error).toEqual({ kind: "no_result", text: "agy ohne Ergebnis (Exit 1)" });
    // Exit ungleich 0 trotz SUCCESS gilt als Fehler
    expect(parseAgyHeadless(ev("result", { result: { status: "SUCCESS", response: "ok" } }), "", 2).status).toBe("error");
  });
});

describe("Sperrmuster von Claude als agy-Regeln", () => {
  test("Präfix, angefangenes Wort und Sternchen in der Mitte", () => {
    expect(claudeToolPatternToAgy("Bash(git push origin *)")).toEqual({ rules: ["command(git push origin)"] });
    expect(claudeToolPatternToAgy("Bash(launchctl *)")).toEqual({ rules: ["command(launchctl)"] });
    expect(claudeToolPatternToAgy("Bash(git push origin main*)")).toEqual({ rules: ["command(git push origin main)", "command(regex:git push origin main\\S*)"] });
    expect(claudeToolPatternToAgy("Bash(bun src/bot.ts*)")).toEqual({ rules: ["command(bun src/bot.ts)", "command(regex:bun src/bot\\.ts\\S*)"] });
    // Zuweisungen vorn prüft agy nicht mit, nur den inneren Befehl (Probe 5.12.2026)
    expect(claudeToolPatternToAgy("Bash(DEVELOPER_DIR=* xcodebuild archive*)")).toEqual({ rules: ["command(xcodebuild archive)", "command(regex:xcodebuild archive\\S*)"] });
    expect(claudeToolPatternToAgy("Bash(A=1 B=* git push *)")).toEqual({ rules: ["command(git push)"] });
    expect(claudeToolPatternToAgy("Bash(git push origin feature-*-alt *)")).toEqual({ rules: ["command(regex:git push origin feature-\\S*-alt)"] });
    expect(claudeToolPatternToAgy("Bash(kill)")).toEqual({ rules: ["command(kill)"] });
  });

  test("nicht übersetzbar: andere Werkzeuge, leere Muster, Klammern", () => {
    for (const p of ["Read", "Edit(src/**)", "Bash()", "Bash(*)", "Bash(echo $(id) *)", "Bash(FOO=1 *)"]) expect(claudeToolPatternToAgy(p)).toEqual({ untranslatable: p });
  });

  test("eine Sperrliste wie die von tage übersetzt vollständig", () => {
    const tage = [
      "Bash(gh pr merge *)", "Bash(gh repo *)", "Bash(gh release *)", "Bash(git push --force *)", "Bash(git push -f *)",
      "Bash(git reset --hard *)", "Bash(git push origin main*)", "Bash(git push origin entwicklung*)", "Bash(bash scripts/release.sh*)",
      "Bash(xcodebuild archive*)", "Bash(xcodebuild -exportArchive*)", "Bash(python3 scripts/asc.py*)", "Bash(wrangler *)", "Bash(npx wrangler*)",
      "Bash(launchctl *)", "Bash(kill *)", "Bash(DEVELOPER_DIR=* xcodebuild archive*)", "Bash(DEVELOPER_DIR=* xcodebuild -exportArchive*)",
      "Bash(xcode-select -s*)", "Bash(xcode-select --switch*)", "Bash(sudo *)",
    ];
    const r = agyDenyRules(tage);
    expect(r.untranslatable).toEqual([]);
    expect(r.rules.length).toBeGreaterThanOrEqual(tage.length);
    expect(new Set(r.rules).size).toBe(r.rules.length);
    expect(agyDenyRules(["Read", "Bash(kill *)", "Bash(kill *)"])).toEqual({ rules: ["command(kill)"], untranslatable: ["Read"] });
  });
});
