import { afterAll, expect, test } from "bun:test";
import { mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { inspectClaudePermissions } from "../src/lib/claude-permissions";
import { CLAUDE_PERMISSION_CATALOG_DATE } from "../src/web/claude-permission-catalog";
import { claudePermissionText, OPERATING_COMMANDS, type ClaudeSettingsFile } from "../src/web/claude-permission-types";
import { claudeSettingsPaths, SAMPLE_CLAUDE_PERMISSIONS, writeClaudeSettings } from "./claude-permissions-fixture";
import { backupsOf, cleanup, makeCtx } from "./setup-fixture";

afterAll(cleanup);
const GMAIL = "mcp__claude_ai_Gmail";
const rules = (allow: string[] = [], deny: string[] = []) => ({ permissions: { allow, deny } });

async function inspect(files: Partial<Record<ClaudeSettingsFile, unknown>> = {}) {
  const ctx = await makeCtx();
  await writeClaudeSettings(ctx, files);
  const paths = Object.values(claudeSettingsPaths(ctx));
  const contents = () => Promise.all(paths.map(path => readFile(path, "utf8").catch(() => null)));
  const before = await contents();
  const result = await inspectClaudePermissions(ctx);
  expect(await contents()).toEqual(before);
  expect(await backupsOf(ctx)).toEqual([]);
  expect(ctx.run.calls).toEqual([]);
  expect(ctx.providers.calls).toEqual([]);
  for (const warning of result.warnings) expect(claudePermissionText(warning).length).toBeLessThan(300);
  return result;
}

test("Nachbildung: genau vier wirkungslose Verbote und drei pauschale Erlaubnisse", async () => {
  const result = await inspect({ local: SAMPLE_CLAUDE_PERMISSIONS });
  expect(result.filesRead).toBe(1);
  expect(result.warnings).toHaveLength(7);
  const ineffective = result.warnings.filter(warning => warning.kind === "ineffective_deny");
  expect(ineffective.map(warning => warning.rule).sort()).toEqual(SAMPLE_CLAUDE_PERMISSIONS.permissions.deny.slice(0, 4).sort());
  const broad = result.warnings.filter(warning => warning.kind === "broad_mcp");
  expect(broad.map(warning => warning.server).sort()).toEqual([GMAIL, "mcp__claude_ai_Google_Drive", "mcp__claude_ai_Google_Calendar"].sort());
  expect(ineffective.every(warning => claudePermissionText(warning).startsWith("Verbot ohne Wirkung: "))).toBe(true);
  expect(result.warnings.every(warning => claudePermissionText(warning).includes(CLAUDE_PERMISSION_CATALOG_DATE))).toBe(true);
  expect(JSON.stringify(result)).not.toMatch(/Slides|firecrawl|elevenlabs/);
});

test("fehlende Dateien sind kein Befund und werden nicht angelegt", async () => {
  expect(await inspect()).toEqual({ filesRead: 0, warnings: [] });
});

test("sauber: einzeln lesend erlaubt, heutige Lese- und Schreibwerkzeuge wirksam verboten", async () => {
  const result = await inspect({ project: rules([`${GMAIL}__search_threads`], [
    `${GMAIL}__search_threads`, `${GMAIL}__reply`, "mcp__claude_ai_Google_Drive__read_file", "mcp__claude_ai_Google_Calendar__list_events",
  ]) });
  expect(result).toEqual({ filesRead: 1, warnings: [] });
});

test.each([GMAIL, `${GMAIL}__*`])("pauschale Erlaubnis %s nennt alle offenen Schreibwerkzeuge", async allow => {
  const { warnings } = await inspect({ project: rules([allow]) });
  expect(warnings).toEqual([{ kind: "broad_mcp", server: GMAIL, tools: ["reply", "create_draft", "trash_thread", "trash_message"] }]);
});

test.each([GMAIL, `${GMAIL}__*`])("Verbot %s gewinnt dateiübergreifend, doppelte Erlaubnisse bleiben ohne Warnung", async deny => {
  const result = await inspect({
    project: rules([GMAIL]), local: rules([`${GMAIL}__*`]), user: rules([], [deny]),
  });
  expect(result).toEqual({ filesRead: 3, warnings: [] });
});

test("alle drei Quellen gemeinsam: nur nicht gesperrte Werkzeuge, eine Warnung je Server", async () => {
  const result = await inspect({
    project: rules([GMAIL], [`${GMAIL}__reply`]),
    local: rules([`${GMAIL}__*`], [`${GMAIL}__create_draft`]),
    user: rules([GMAIL], [`${GMAIL}__trash_thread`]),
  });
  expect(result.warnings).toEqual([{ kind: "broad_mcp", server: GMAIL, tools: ["trash_message"] }]);
});

test("einzelne Verbote aller Schreibwerkzeuge reichen, Lesen allein sperrt Schreiben nicht", async () => {
  const writes = ["reply", "create_draft", "trash_thread", "trash_message"].map(name => `${GMAIL}__${name}`);
  expect((await inspect({ local: rules([GMAIL], writes) })).warnings).toEqual([]);
  expect((await inspect({ local: rules([GMAIL], [`${GMAIL}__search_threads`]) })).warnings).toHaveLength(1);
});

test("Platzhalter im Werkzeugteil: passende Verbote gelten, leere Treffer warnen", async () => {
  const { warnings } = await inspect({ local: rules([GMAIL], [`${GMAIL}__trash_*`, `${GMAIL}__send_*`]) });
  expect(warnings).toEqual([
    { kind: "broad_mcp", server: GMAIL, tools: ["reply", "create_draft"] },
    { kind: "ineffective_deny", server: GMAIL, rule: `${GMAIL}__send_*` },
  ]);
});

test("unbekannte Server werden nicht als wirkungslos behauptet, Google Docs wird bewertet", async () => {
  const { warnings } = await inspect({ local: rules(["mcp__claude_ai_Google_Docs"], ["mcp__unbekannt__read_file", "mcp__claude_ai_Gmail_extra__reply"]) });
  expect(warnings).toEqual([{ kind: "broad_mcp", server: "mcp__claude_ai_Google_Docs", tools: ["update_doc"] }]);
});

test.each(["kaputt", "null", "[]", '{"permissions":null}', '{"permissions":[]}', '{"permissions":{"allow":null}}', '{"permissions":{"allow":"Bash"}}', '{"permissions":{"deny":[42]}}'])("kaputte Datei (%s) ergibt genau eine Warnung", async value => {
  const result = await inspect({ local: value });
  expect(result).toEqual({ filesRead: 0, warnings: [{ kind: "settings_unreadable", file: "local" }] });
});

test("unlesbare Datei warnt ohne Fehlerdetails; andere Dateien werden weiter ausgewertet", async () => {
  const ctx = await makeCtx();
  const path = claudeSettingsPaths(ctx).project;
  await mkdir(path, { recursive: true });
  await writeClaudeSettings(ctx, { user: rules([GMAIL]) });
  const result = await inspectClaudePermissions(ctx);
  expect(result.filesRead).toBe(1);
  expect(result.warnings.map(warning => warning.kind)).toEqual(["settings_unreadable", "broad_mcp"]);
  expect(JSON.stringify(result)).not.toContain(dirname(path));
});

test.each([...OPERATING_COMMANDS])("Betriebsregeln: %s wird in beiden pauschalen Bash-Formen erkannt", async command => {
  for (const suffix of [":*", " *", ""]) {
    expect((await inspect({ project: rules([`Bash(${command}${suffix})`]) })).warnings)
      .toEqual([{ kind: "operating_rule", command }]);
  }
});

test("Bestandsaufnahme und vorgeschriebener Neustart bleiben ohne Warnung", async () => {
  const result = await inspect({ local: rules(["Bash(launchctl list:*)", "Bash(launchctl list *)", "Bash(bun run restart:request:*)", "Bash(pkill_example:*)"]) });
  expect(result.warnings).toEqual([]);
});

test.each(["Bash", "Bash(*)", "Bash(launchctl:*)", "Bash(launchctl *)", "Bash(launchctl kickstart:*)"])("Bash-Verbot %s gewinnt auch aus einer anderen Datei", async deny => {
  expect((await inspect({ project: rules(["Bash(launchctl kickstart:*)"]), user: rules([], [deny]) })).warnings).toEqual([]);
});

test("ein enges Bash-Verbot hebt die pauschale Erlaubnis nicht auf; Argumente werden nie ausgegeben", async () => {
  const { warnings } = await inspect({ local: rules(["Bash(launchctl:*)", "Bash(kill -9 12345)"], ["Bash(launchctl list:*)", "Bash(kill 12345)"]) });
  expect(warnings).toEqual([{ kind: "operating_rule", command: "launchctl" }, { kind: "operating_rule", command: "kill" }]);
  expect(JSON.stringify(warnings)).not.toContain("12345");
});

test("fremde Namen sind nach Muster und Länge begrenzt, auch im Prüfbericht", async () => {
  const { warnings } = await inspect({ local: rules([], [`${GMAIL}__<script>`, `${GMAIL}__bad\n`, `${GMAIL}__${"x".repeat(200)}`]) });
  expect(warnings).toHaveLength(3);
  expect(warnings.every(warning => warning.kind === "ineffective_deny" && warning.rule === null)).toBe(true);
  expect(warnings.map(claudePermissionText).join("\n")).not.toMatch(/script|bad|xxx/);
});
