/** M15-13: dieselben Fakten in allen Wegen, nur Testabhängigkeiten, kein Bot. */
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { commandRegistry } from "../src/lib/commands/builtin";
import type { CommandContext } from "../src/lib/commands/types";
import { createEngineCommandServices, isSelectableEngine } from "../src/lib/engine-choice";
import { getAgyAccessStatus, blockAgyBinding, AGY_ACCOUNT_NOTICE } from "../src/lib/engines/agy-access";
import { AGY_START_BLOCKED } from "../src/lib/engines/agy";
import { motorToolsText, toolDetails } from "../src/lib/engines/tool-display";
import { createToolParityInput, createToolParitySnapshot, setToolParityReadersForTests } from "../src/lib/engines/tool-parity";
import { agySkillReaders, inspectAgySkills } from "../src/lib/engines/agy-skills";
import { engineItem } from "../src/setup/engine";
import { readAgyProjectRules } from "../src/lib/engines/agy-rules";
import { checkEngine } from "../src/lib/engines/check";
import { resolveAgyAuth, AGY_AUTH_INVALID } from "../src/lib/engines/agy-auth";
import { AGY_ERROR_TEXT } from "../src/lib/engines/agy-errors";
import { getSettings, setSettingsPath } from "../src/lib/settings";
import { installAgyFake } from "./agy-fixture";
import type { EngineStatus } from "../src/lib/engines/check";
import { createSetupContext } from "../src/setup/context";
import { engineToolChecks, engineToolFindings } from "../src/setup/checks/engine-tools";
import { collectReport } from "../src/setup/checks/report";
import { createBotStatus } from "../src/web/bot-status";
import { statusEngine } from "../src/web/status";
import { agyInventoryLines, toolGapText, type EngineTools } from "../src/web/tool-parity-types";

let root: string, home: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "tybo-agy-status-")); home = join(root, "heim"); mkdirSync(home); });
afterEach(() => rmSync(root, { recursive: true, force: true }));
function file(path: string, value: unknown) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, typeof value === "string" ? value : JSON.stringify(value));
}
const none = (): EngineTools["gaps"] => ({ mcp: [], hints: [], skills: [], notes: false, plugins: null, fixed: [] });
function example(kind: "voll" | "teilweise" | "unlesbar"): EngineTools {
  return { inventory: { mcp: [{ name: "nativ", origin: "native" }, { name: "lokal", origin: "tybo" }],
    skills: [{ name: "probe", origin: "native", status: "bound", reason: "version_unproven" }],
    state: kind === "unlesbar" ? "unknown" : "ok", notes: "passed", skillVersion: "unproven",
    ...(kind === "unlesbar" ? { sourceIssues: [{ source: "agy_mcp_global" as const, reason: "unreadable" as const }] } : {}),
    rules: { sources: [{ file: "AGENTS.md", scope: "project", origin: "engine", depth: 0 }], claude: "off", conflict: true, truncated: false },
    claudeNotes: { status: "passed", truncated: true }, skillLimits: [{ id: "connectors", reason: "separate_approval" },
      { id: "plugins", reason: "separate_approval" }, { id: "hooks", reason: "not_transferred" }] },
  gaps: { ...none(), mcp: kind === "voll" ? [] : [{ name: "fehlend", reason: kind === "teilweise" ? "command_missing" : "agy_config_unreadable" }],
    skills: [{ name: "probe", reason: "version_unproven" }], fixed: ["builtin"] } };
}
function status(engine: EngineStatus["engine"]): Promise<EngineStatus> {
  return Promise.resolve({ engine, checked: true, installed: engine !== "agy", loggedIn: engine !== "agy",
    ...(engine === "agy" ? { message: AGY_START_BLOCKED,
      agy: getAgyAccessStatus({ HOME: home, AGY_AUTH: "apiKey", GEMINI_API_KEY: "synthetischer-status-schluessel" }, root) } : {}) });
}
async function command(engines: ReturnType<typeof createEngineCommandServices>, text = "/motor werkzeuge") {
  const match = commandRegistry.match(text, "web")!;
  let result = "";
  await match.command.run({ args: match.args, agent: "general", sessionKey: "web:test", services: { engines },
    reply: async text => { result = text; } } as CommandContext);
  return result;
}
const browser = new Function("document", "window", `${readFileSync(join(import.meta.dir, "../src/web/public/settings.js"), "utf8")}\nreturn { engineToolsDetails, engineAvailabilityText };`)({ getElementById: () => null }, {});

test.each(["voll", "teilweise", "unlesbar"] as const)("%s: Chat, Prüfbericht und echte Statusprojektion behalten Fakten und Gründe", async kind => {
  const tools = example(kind);
  const snapshot = () => ({ inventory: () => tools.inventory, gaps: () => tools.gaps });
  const engines = createEngineCommandServices({ checkEngine: status, getSettings: () => ({}), env: () => ({}), toolSnapshot: snapshot });
  // Die übrigen Motoren bleiben bereit; der Kurztext darf sie nicht verdrängen.
  const text = await command(engines);
  const port = createBotStatus({}, { projectRoot: root, readPackageJson: () => "{}", gitHead: async () => "abcdef0", inspectEngine: status, toolParity: snapshot });
  const web = (await port.engines!()).map(statusEngine).find(e => e.engine === "agy")!;
  expect(web.tools!.inventory).toEqual(tools.inventory);
  const found = await engineToolFindings(createSetupContext({ root, home, run: async () => { throw new Error("Kein Programm"); } }), "agy", {
    snapshot, ready: async () => { throw new Error("Bestand auch ohne Bereitschaft"); },
  });
  const report = found.map(f => f.detail).join("\n");
  const ui = browser.engineToolsDetails("agy", web.tools).flatMap((g: any) => g.items.map((i: any) => i.text)).join("\n");
  for (const fact of agyInventoryLines(tools.inventory)) for (const rendered of [text, report, ui]) expect(rendered).toContain(fact);
  for (const group of ["mcp", "skills", "hints"] as const) {
    expect(web.tools!.gaps[group].map(({ name, reason }) => ({ name, reason }))).toEqual(tools.gaps[group]);
    for (const gap of tools.gaps[group]) for (const rendered of [text, report, ui]) expect(rendered).toContain(toolGapText(gap.reason, "agy"));
  }
  expect(text).toContain("Nicht bereit"); expect(browser.engineAvailabilityText(web)).toContain("nicht bereit");
  expect(report).not.toContain(AGY_ACCOUNT_NOTICE.text);
});

test("agy steht in der Bestandsliste, nicht unter den allgemein wählbaren Motoren; /motor agy nennt bei ungültiger Anmeldeart den Grund", async () => {
  const engines = createEngineCommandServices({ checkEngine: status, getSettings: () => ({}), env: () => ({ AGY_AUTH: "ungueltig" }) });
  expect((await engines.available()).some(e => e.engine === "agy")).toBe(false);
  expect((await engines.toolAvailability!()).some(e => e.engine === "agy")).toBe(true);
  expect(isSelectableEngine("agy")).toBe(false);
  expect(await command(engines, "/motor agy")).toBe(AGY_AUTH_INVALID);
});

test("viele Skills lassen alle fünf Motoren unter 4000 Zeichen sichtbar", () => {
  const tools = example("teilweise");
  tools.inventory.skills = Array.from({ length: 200 }, (_, n) => ({ name: `skill-${n}`, origin: "native", status: "bound", reason: "version_unproven" }));
  const entries = (["claude", "codex", "opencode", "api", "agy"] as const).map(engine => ({ engine, label: engine, tools }));
  const text = motorToolsText(entries);
  expect(text.length).toBeLessThanOrEqual(4000);
  for (const { engine } of entries) expect(text.split("\n")).toContain(engine);
});

test("große Skill-Listen bleiben in Web und Prüfbericht vollständig; Plugin-Namensraum bleibt gleich", async () => {
  const tools = example("voll");
  tools.inventory.skills = Array.from({ length: 200 }, (_, n) => ({ name: `paket:skill-${n}`, origin: "engine", status: "not_transferable", reason: "plugin" }));
  tools.gaps.skills = tools.inventory.skills.map(({ name }) => ({ name, reason: "plugin" }));
  const snapshot = () => ({ inventory: () => tools.inventory, gaps: () => tools.gaps });
  const port = createBotStatus({}, { projectRoot: root, readPackageJson: () => "{}", gitHead: async () => "abcdef0", inspectEngine: status, toolParity: snapshot });
  const web = (await port.engines!()).find(e => e.engine === "agy")!;
  expect(web.tools!.inventory.skills).toEqual(tools.inventory.skills);
  expect(web.tools!.gaps.skills).toHaveLength(200);
  const ui = JSON.stringify(browser.engineToolsDetails("agy", web.tools));
  const report = JSON.stringify(await engineToolFindings(createSetupContext({ root, home }), "agy", { snapshot }));
  const chatDetails = toolDetails({ engine: "agy", label: "agy", tools });
  for (const { name } of tools.inventory.skills) for (const output of [ui, report, chatDetails]) expect(output).toContain(name);
  expect(toolDetails({ engine: "agy", label: "agy", ready: false, message: AGY_START_BLOCKED })).toContain(AGY_START_BLOCKED);
});

test("Konto-Hinweis genau einmal je Bericht, beide Links vollständig und keinerlei CLI-/Modellstart", async () => {
  writeFileSync(join(root, ".env"), "AGY_AUTH=account\nAGY_ACCOUNT_EMAIL=alex@example.invalid\n");
  const ctx = createSetupContext({ root, home, run: async () => { throw new Error("Kein Programm im Kontopfad"); } });
  const tools = example("voll");
  const report = await collectReport({ ctx, steps: [], specials: engineToolChecks({
    snapshot: () => ({ inventory: () => tools.inventory, gaps: () => tools.gaps }), ready: async () => false,
  }).filter(c => c.id.endsWith("agy")) });
  const text = report.lines.map(l => l.detail).join("\n");
  expect(text.split(AGY_ACCOUNT_NOTICE.text)).toHaveLength(2);
  expect(text).toContain(AGY_ACCOUNT_NOTICE.faq); expect(text).toContain(AGY_ACCOUNT_NOTICE.terms);
  expect(text).not.toContain("alex@example.invalid");
});

test("echter agy-Plan: Konflikte, Abschaltung, HTTP, fehlende Programme und Skills mit Gründen", async () => {
  setToolParityReadersForTests({ agySkills: input => inspectAgySkills(input, agySkillReaders) });
  file(join(root, ".git"), "gitdir: /synthetisch");
  file(join(root, "config/mcp-servers.json"), { servers: {} });
  const local = { command: process.execPath };
  file(join(home, ".claude.json"), { mcpServers: { konflikt: local, aus: { ...local, enabled: false },
    fern: { type: "http", url: "https://beispiel.invalid/mcp" }, fehlt: { command: "fehlt-im-test-857" }, bereit: local } });
  file(join(home, ".gemini/config/mcp_config.json"), { mcpServers: { konflikt: local } });
  file(join(root, ".agents/skills/native-probe/SKILL.md"), "---\nname: native-probe\ndescription: Synthetische Probe.\n---\n");
  const env = { HOME: home, PATH: dirname(process.execPath) };
  const snapshot = createToolParitySnapshot(createToolParityInput(root, env, {}));
  expect(snapshot.inventory("agy").mcp).toEqual([{ name: "bereit", origin: "tybo" }, { name: "konflikt", origin: "native" }]);
  expect(snapshot.gaps("agy").mcp).toEqual([{ name: "aus", reason: "server_disabled" }, { name: "fehlt", reason: "command_missing" },
    { name: "fern", reason: "http_unproven" }, { name: "konflikt", reason: "own" }]);
  expect(snapshot.gaps("agy").skills).toContainEqual({ name: "native-probe", reason: "version_unproven" });
  const ctx = createSetupContext({ root, home, run: async () => { throw new Error("Bestand startet kein Programm"); } });
  ctx.enginePath = env.PATH;
  let setupInput: ReturnType<typeof createToolParityInput> | undefined;
  await engineToolFindings(ctx, "agy", { snapshot: input => { setupInput = input; return createToolParitySnapshot(input); } });
  expect(createToolParitySnapshot(setupInput!).inventory("agy")).toEqual(snapshot.inventory("agy"));
  expect(createToolParitySnapshot(setupInput!).gaps("agy")).toEqual(snapshot.gaps("agy"));
});

test("Bereitschaft aus setup-env: --version mit bereinigter Umgebung, im Kontomodus zusätzlich nur agy models", async () => {
  const calls: string[][] = [];
  file(join(root, ".env"), "AGY_AUTH=apiKey\nGEMINI_API_KEY=synthetischer-schluessel\nTYBO_AGY_PATH=/attrappe/agy\n");
  const ctx = createSetupContext({ root, home, platform: "darwin", run: async (cmd, options) => {
    calls.push([...cmd]);
    expect(options!.env).toEqual({ HOME: home, PATH: "/attrappe/bin", AGY_CLI_DISABLE_AUTO_UPDATE: "true" });
    if (cmd[1] === "--log-file") {
      expect(options!.cwd).not.toBe(root); expect(options!.timeoutMs).toBe(15_000);
      return { code: 1, stdout: "", stderr: "Error: Please sign in to view available models. Launch the CLI without arguments to sign in.\n" };
    }
    expect(options!.cwd).toBe(root); expect(options!.timeoutMs).toBe(5000);
    return { code: 0, stdout: "agy 1.5.18", stderr: "" };
  } });
  ctx.enginePath = "/attrappe/bin";
  expect(await engineItem(ctx, "agy")).toMatchObject({ ok: true, detail: "agy: lokal startbereit; kein kostenpflichtiger Prüflauf." });
  expect(calls).toEqual([["/attrappe/agy", "--version"]]);
  file(join(root, ".env"), "AGY_AUTH=account\nAGY_ACCOUNT_EMAIL=alex@example.invalid\nTYBO_AGY_PATH=/attrappe/agy\n");
  expect(await engineItem(ctx, "agy")).toMatchObject({ ok: false, detail: AGY_ERROR_TEXT.not_signed_in });
  expect(calls.slice(1).map(cmd => [cmd[0], cmd[1], cmd.at(-1)])).toEqual([["/attrappe/agy", "--version", "--version"], ["/attrappe/agy", "--log-file", "models"]]);
});

test("Geheimnisse aus Settings, Server-env, Headern, URL, Umgebung und Regeln verlassen keinen Anzeigeweg", async () => {
  const markers = ["ERFUNDEN_SETTINGS_857", "ERFUNDEN_SERVER_ENV_857", "ERFUNDEN_HEADER_857", "ERFUNDEN_URL_857", "ERFUNDEN_GEMINI_857", "ERFUNDEN_REGEL_857", "alex@example.invalid"];
  const [setting, serverEnv, header, urlToken, key, rule, email] = markers;
  const env = { HOME: home, PATH: dirname(process.execPath), AGY_AUTH: "account", GEMINI_API_KEY: key, AGY_ACCOUNT_EMAIL: email };
  const settings = { defaults: { model: setting }, engine: { agy: { claudeNotes: true } } };
  file(join(root, ".git"), "gitdir: /synthetisch");
  file(join(root, ".env"), `AGY_AUTH=account\nGEMINI_API_KEY=${key}\nAGY_ACCOUNT_EMAIL=${email}\nBEISPIEL_SECRET=${rule}\n`);
  file(join(root, "config/settings.json"), settings);
  file(join(root, "config/mcp-servers.json"), { servers: { lokal: { command: process.execPath, env: { BEISPIEL_TOKEN: serverEnv } },
    fern: { type: "http", url: `https://beispiel.invalid/mcp?token=${urlToken}`, headers: { Authorization: `Bearer ${header}` } } } });
  file(join(home, ".gemini/config/mcp_config.json"), { mcpServers: { nativ: { command: process.execPath, env: { PRIVAT: serverEnv } } } });
  file(join(root, "CLAUDE.md"), `Private Regel: ${rule}`);
  expect(readAgyProjectRules({ cwd: root, home, secrets: [rule] }).section).toContain("[verborgen]");
  const read: string[] = [];
  setToolParityReadersForTests({ text: path => { read.push(path); return readFileSync(path, "utf8"); },
    agySkills: input => inspectAgySkills(input, agySkillReaders) });
  const spawn = spyOn(Bun, "spawn").mockImplementation(() => { throw new Error("Keine CLI für den Bestand"); });
  try {
    const snapshot = () => createToolParitySnapshot(createToolParityInput(root, env, settings));
    const maliciousStatus = async (engine: EngineStatus["engine"]): Promise<EngineStatus> => ({ ...await status(engine),
      ...(engine === "agy" ? { message: markers.join(" "), agy: getAgyAccessStatus(env, root) } : {}) });
    const port = createBotStatus(env, { projectRoot: root, gitHead: async () => "abcdef0", readPackageJson: () => "{}", toolParity: snapshot, inspectEngine: maliciousStatus });
    const json = JSON.stringify(await port.engines!());
    const web = (await port.engines!()).find(e => e.engine === "agy")!;
    const ui = JSON.stringify(browser.engineToolsDetails("agy", web.tools)) + browser.engineAvailabilityText(web);
    const chat = await command(createEngineCommandServices({ checkEngine: maliciousStatus, env: () => env, getSettings: () => settings, toolSnapshot: snapshot }));
    const report = JSON.stringify(await engineToolFindings(createSetupContext({ root, home, run: async () => { throw new Error("Kein Modell"); } }), "agy"));
    for (const output of [json, ui, chat, report]) {
      for (const secret of [...markers, "[verborgen]", root, home]) expect(output).not.toContain(secret);
      for (const field of ["secretValues", "Authorization", "BEISPIEL_TOKEN", "servers"]) expect(output).not.toContain(field);
      expect(output).toContain("lokal"); expect(output).toContain("nativ");
    }
    expect(read.every(path => !/oauth|token|credential|keychain/i.test(path))).toBe(true);
    expect(spawn).not.toHaveBeenCalled();
  } finally { spawn.mockRestore(); }
});

test("Statusgrenze verwirft unbekannte Felder auch an Regeln, Skills und Kontogrenzen", async () => {
  const tools = example("voll");
  const erfunden = "ERFUNDENE_ZUSATZFELDER_857";
  Object.assign(tools.inventory, { servers: { privat: erfunden }, env: { geheim: erfunden }, secretValues: [erfunden] });
  Object.assign(tools.inventory.rules!, { section: erfunden, path: erfunden });
  Object.assign(tools.inventory.rules!.sources[0]!, { content: erfunden });
  Object.assign(tools.inventory.skills[0]!, { target: erfunden });
  Object.assign(tools.inventory.skillLimits![0]!, { account: erfunden });
  const port = createBotStatus({}, { projectRoot: root, gitHead: async () => "abcdef0", readPackageJson: () => "{}", inspectEngine: status,
    toolParity: () => ({ inventory: () => tools.inventory, gaps: () => tools.gaps }) });
  expect(JSON.stringify(await port.engines!())).not.toContain(erfunden);
});

test("jeder Abruf liest Konfiguration, Skills, Anmeldeart und Kontobindung neu", async () => {
  const env: Record<string, string> = { HOME: home, PATH: dirname(process.execPath), AGY_AUTH: "apiKey", GEMINI_API_KEY: "synthetischer-schluessel-857" };
  const fake = installAgyFake({ env, projectRoot: root });
  setSettingsPath(join(root, "config/settings.json"));
  setToolParityReadersForTests({ agySkills: input => inspectAgySkills(input, agySkillReaders) });
  file(join(root, ".git"), "gitdir: /synthetisch");
  file(join(root, "config/mcp-servers.json"), { servers: { weitergabe: { command: process.execPath } } });
  const saveEnv = () => file(join(root, ".env"), Object.entries(env).map(([key, value]) => `${key}=${value}`).join("\n"));
  const sources = (name: string) => {
    file(join(home, ".gemini/config/mcp_config.json"), { mcpServers: { [name]: { command: process.execPath } } });
    rmSync(join(root, ".agents/skills"), { recursive: true, force: true });
    file(join(root, `.agents/skills/${name}/SKILL.md`), `---\nname: ${name}\ndescription: Beispiel.\n---\n`);
    saveEnv();
  };
  const inspect = (engine: EngineStatus["engine"]) => engine === "agy" ? checkEngine(engine) : status(engine);
  // Dieselben langlebigen Ports und Prüflisten; nur Daten auf Platte/Umgebung ändern sich.
  const port = createBotStatus(env, { projectRoot: root, readPackageJson: () => "{}", gitHead: async () => "abcdef0", inspectEngine: inspect });
  const engines = createEngineCommandServices({ checkEngine: inspect, env: () => env, getSettings,
    toolSnapshot: () => createToolParitySnapshot(createToolParityInput(root, env, getSettings())) });
  const ctx = createSetupContext({ root, home, platform: "darwin", run: async cmd => {
    // Im Kontomodus fragt der Bericht zusätzlich die Anmeldung ab, ohne Modell-Turn.
    if (cmd[1] === "--log-file") {
      expect(cmd).toEqual(["agy", "--log-file", cmd[2], "models"]);
      return { code: 1, stdout: "", stderr: "Error: Please sign in to view available models. Launch the CLI without arguments to sign in.\n" };
    }
    expect(cmd).toEqual(["agy", "--version"]);
    return { code: 0, stdout: "1.5.18", stderr: "" };
  } });
  const checks = engineToolChecks().filter(c => c.id.endsWith("agy"));
  const read = async () => {
    const web = (await port.engines!()).find(e => e.engine === "agy")!;
    const chat = await command(engines);
    const report = await collectReport({ ctx, steps: [], specials: checks });
    return { web, chat, report: JSON.stringify(report.lines), all: [JSON.stringify(web), chat, JSON.stringify(report.lines)] };
  };
  try {
    sources("vorher");
    const first = await read();
    for (const output of first.all) expect(output).toContain("vorher");
    expect(first.web.message).toBe(AGY_START_BLOCKED);
    expect(first.web.tools!.inventory.skills[0]).toMatchObject({ status: "bound", reason: "version_unproven" });
    expect(fake.spawns).toHaveLength(1);

    Object.assign(env, { AGY_AUTH: "account", AGY_ACCOUNT_EMAIL: "erstes@example.invalid" });
    blockAgyBinding(resolveAgyAuth(env), join(root, "data/agy-access"));
    file(join(root, "config/settings.json"), { engine: { agy: { mcp: { skip: ["weitergabe"] } } } });
    sources("nachher");
    const second = await read();
    for (const output of second.all) { expect(output).toContain("nachher"); expect(output).not.toContain("vorher"); expect(output).toContain(AGY_ERROR_TEXT.account_blocked); }
    expect(second.web.tools!.gaps.hints).toContainEqual({ name: "weitergabe", reason: "user_skip", text: toolGapText("user_skip", "agy") });
    expect(second.report.split(AGY_ACCOUNT_NOTICE.text)).toHaveLength(2);
    // Gesperrte Bindung: höchstens Versionsproben, kein Modell- oder Anmeldeprozess.
    expect(fake.spawns.every(call => call.cmd.at(-1) === "--version")).toBe(true);

    env.AGY_ACCOUNT_EMAIL = "zweites@example.invalid"; saveEnv();
    const third = await read();
    // Neue Kontobindung ohne Sperre: Bot-Ansichten nennen den fehlenden Testadapter, der Bericht die fehlende Anmeldung.
    expect(JSON.stringify(third.web)).toContain(AGY_START_BLOCKED); expect(third.chat).toContain(AGY_START_BLOCKED);
    expect(third.report).toContain(AGY_ERROR_TEXT.not_signed_in);
    for (const output of third.all) { expect(output).not.toContain(AGY_ERROR_TEXT.account_blocked); expect(output).not.toContain("@example.invalid"); }
    env.AGY_AUTH = "ungueltig"; saveEnv();
    const fourth = await read();
    for (const output of fourth.all) expect(output).toContain(AGY_AUTH_INVALID);
    expect(fake.spawns.every(s => s.cmd.at(-1) === "--version")).toBe(true);
  } finally { fake.restore(); }
});
