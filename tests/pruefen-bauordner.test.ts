/**
 * Issue #1061: der Bauordner im Prüfbericht (src/setup/checks/bauordner.ts):
 * seine Zeilen im Abschnitt „Rechte“, der Satz zu Claude Code aus der
 * Rechte-Prüfung und der Exit-Code.
 *
 * Wie in tests/setup-bauordner.test.ts liegt das Home jedes Falls in einem
 * zweiten Temp-Ordner außerhalb des Projektordners. Die Betriebsart hängt nie
 * vom Rechner ab: platform "linux" (nur Dateien), TYBO_BAUORDNER_BEFEHLE=aus,
 * eigene Freigaben im Temp-Home oder ausdrücklich verlangte Sandbox mit einer
 * Attrappe für bwrap und socat.
 *
 * Auch der Projektordner ist ein Wegwerf-Ordner, ohne .git: In einem
 * verlinkten Git-Arbeitsbaum liest die Suche nach eigenen Freigaben die
 * lokale Einstellungsdatei des Hauptklons mit. Mit dem echten Repo als
 * Projektordner hinge der Bericht daran, wo dieser Checkout liegt. Den
 * verlinkten Arbeitsbaum baut ein Fall deshalb im Temp-Ordner nach.
 *
 * Nach /usr/bin/sandbox-exec fragt nur ein Fall (eigene Freigaben unter
 * macOS): Der Bericht nennt dort, ob die Sandbox verfügbar wäre, und der Fall
 * erwartet, was auf dem Rechner zutrifft. Die Betriebsart ändert das nicht.
 *
 * Nicht abschirmen lässt sich die verwaltete Einstellungsdatei von Claude Code
 * (unter platform "linux" /etc/claude-code/managed-settings.json): Die Prüfung
 * liest sie vom echten Rechner. Gibt es sie dort mit Freigaben für Befehle,
 * sieht jeder Fall, der die Befehle weder ausschaltet noch die Sandbox
 * verlangt, „eigene Freigaben“.
 */

import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describeBuildFolder, resolveBuildFolder, type BuildFolderContext, type BuildFolderState } from "../src/lib/bauordner";
import { buildFolderCheck, claudeRightsText, reportBuildFolder } from "../src/setup/checks/bauordner";
import { collectReport, formatReport, reportExitCode, type SpecialCheck } from "../src/setup/checks/report";
import { rightsCheck } from "../src/setup/checks/rights";
import { defaultSpecials } from "../src/setup/checks/specials";
import { readSetupEnv, type SetupContext } from "../src/setup/context";
import { backupsOf, cleanup, FULL_ENV, leakedSecrets, makeCtx } from "./setup-fixture";

const FOLDER = "bau";
const OFF_TEXT = "Aus. Einschalten: `tybo setup bauordner`.";
const NOT_SET_UP = "Eingeschaltet, gilt aber nicht: Der Ordner ist nicht eingerichtet (es fehlt der Unterordner .tybo). Bitte `tybo setup bauordner` ausführen.";
const FILES_TEXT = "Claude Code darf dort in Antworten im Gespräch Dateien lesen, anlegen und ändern, ohne Rückfrage. Ausgenommen: Agenten mit eigener Werkzeugliste, befragte Agenten, /board und Hintergrund-Jobs.";
const LINUX_NOTE = "Unter Linux ist die Sandbox in dieser Version nicht geprüft. Wer sie trotzdem will, setzt TYBO_BAUORDNER_BEFEHLE=sandbox.";
const NO_COMMANDS = "Für Befehle gibt tybo im Bauordner nichts frei, nur für Dateien.";
/** Unter Linux prüft tybo die Sandbox in dieser Version nicht: dort wäre sie nie verfügbar */
const OWN_TEXT = "Nach den eigenen Claude-Freigaben, ohne Sandbox. Gefunden: eigene Freigaben für Befehle (Nutzer). Die Sandbox gälte für alle Befehle und nähme diese Freigaben weg; tybo lässt sie deshalb aus (sie wäre hier nicht verfügbar).";
const OWN_NETWORK = "Nach den eigenen Claude-Freigaben; der Schalter „Pakete nachladen“ wirkt hier nicht.";
const SANDBOX_TEXT = "In der Sandbox von Claude Code (verfügbar). Schreiben nur im Bauordner, kein Lesen im Home-Ordner und im Ordner von tybo, kein zweiter Versuch ohne Sandbox; startet die Sandbox nicht, läuft kein Befehl.";
const ENGINE_NOTE = "Der Bauordner gilt in dieser Version nur mit Claude Code. Eingestellt ist Codex: dort bleibt alles wie bisher.";
/** Satz der Rechte-Prüfung ohne Bauordner, unverändert seit Issue #608 */
const CLAUDE_PLAIN = "tybo setzt im Chat keinen Rechte-Schalter. Es gelten ~/.claude/settings.json und .claude/settings*.json.";
const CLAUDE_WITH_FOLDER = "tybo gibt im Chat nur die Rechte für den Bauordner mit (je Aufruf, ohne eine Datei zu ändern). Sonst gelten ~/.claude/settings.json und .claude/settings*.json; Verbote daraus gelten auch im Bauordner.";
const ALL_FINE = "Alles in Ordnung, tybo kann starten.";
const LOOK_AT_WARNINGS = "Alles Nötige ist in Ordnung, die Zeilen mit ~ bitte ansehen.";
/** Eigene Freigabe für Befehle in den Claude-Einstellungen des Nutzers */
const OWN_RIGHTS = JSON.stringify({ permissions: { allow: ["Bash(*)"] } });
/** Codex als Standard, ohne dass die Rechte-Prüfung selbst warnt */
const CODEX_DEFAULT = '{"engine":{"default":"codex","codex":{"sandbox":"workspace-write"}}}';
/** Ab dieser Länge kürzt der Bericht eine Zeile (src/setup/checks/report.ts) */
const REPORT_LIMIT = 300;
/** Eine Zeile, wie sie im Bericht ankommt */
const shortened = (text: string) => (text.length > REPORT_LIMIT ? `${text.slice(0, REPORT_LIMIT)}…` : text);

// Alle Homes dieser Datei, außerhalb der Projektordner aus makeCtx
const homes = realpathSync(mkdtempSync(join(tmpdir(), "tybo-bo-pruef-")));
afterAll(async () => {
  await cleanup();
  rmSync(homes, { recursive: true, force: true });
});

let counter = 0;

interface Case {
  /** Zeilen hinter FULL_ENV; bekommt das Temp-Home */
  env?: (home: string) => string;
  settings?: string;
  platform?: NodeJS.Platform;
  which?: (cmd: string) => string | null;
  /** Legt vor dem Bericht an, was der Fall im Temp-Ordner braucht */
  prepare?: (ctx: SetupContext) => void;
  specials?: SpecialCheck[];
}

/** Eingeschaltet mit dem Ordner <home>/bau */
const enabled = (extra = "") => (home: string) => `TYBO_BAUORDNER=true\nTYBO_BAUORDNER_PFAD=${join(home, FOLDER)}\n${extra}`;
/** Der Ordner so, wie ihn die Einrichtung anlegt */
const setUp = (ctx: SetupContext) => mkdirSync(join(ctx.home, FOLDER, ".tybo"), { recursive: true });

function grantOwnRights(ctx: SetupContext) {
  mkdirSync(join(ctx.home, ".claude"), { recursive: true });
  writeFileSync(join(ctx.home, ".claude", "settings.json"), OWN_RIGHTS);
}

/**
 * Macht aus dem Projektordner einen verlinkten Git-Arbeitsbaum, wie `git worktree add` ihn anlegt,
 * und liefert den Hauptklon. Der liegt im Temp-Ordner, außerhalb von Projektordner und Home.
 */
function linkToMainClone(ctx: SetupContext): string {
  const clone = join(homes, `klon-${++counter}`);
  const own = join(clone, ".git", "worktrees", "baum");
  mkdirSync(own, { recursive: true });
  writeFileSync(join(own, "commondir"), "../..\n");
  writeFileSync(join(ctx.root, ".git"), `gitdir: ${own}\n`);
  return clone;
}

/** Alles unter dir: Ordner, Dateien mit Inhalt, Symlinks mit Ziel (nicht verfolgt) */
function snapshot(dir: string): string[] {
  const out: string[] = [];
  const walk = (at: string, rel: string) => {
    for (const entry of readdirSync(at, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const path = join(at, entry.name);
      const name = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink()) out.push(`${name} -> ${readlinkSync(path)}`);
      else if (entry.isDirectory()) {
        out.push(`${name}/`);
        walk(path, name);
      } else out.push(`${name}: ${readFileSync(path, "utf8")}`);
    }
  };
  if (existsSync(dir)) walk(dir, "");
  return out;
}

/** Kontext mit Projektordner und Home in zwei getrennten Temp-Ordnern; Standard Linux */
async function context(options: Case = {}) {
  const home = join(homes, `h${++counter}`);
  mkdirSync(home);
  const ctx = await makeCtx({
    env: FULL_ENV + (options.env?.(home) ?? ""),
    settings: options.settings,
    overrides: { home, platform: options.platform ?? "linux", ...(options.which ? { which: options.which } : {}) },
  });
  options.prepare?.(ctx);
  return ctx;
}

/** Die Zeilen der Bauordner-Prüfung allein, ungekürzt */
async function findings(ctx: SetupContext) {
  return buildFolderCheck.run({ ctx, env: await readSetupEnv(ctx), statuses: new Map(), signal: new AbortController().signal });
}

/**
 * Bericht aus Rechte-Prüfung und Bauordner. Für jeden Fall gilt: Exit-Code 0,
 * keine fehlgeschlagene Zeile, kein Befehl, keine Anfrage an einen Anbieter,
 * nichts geschrieben (Projektordner samt .env und Home unverändert).
 */
async function inspect(options: Case = {}) {
  const ctx = await context(options);
  const before = { home: snapshot(ctx.home), root: snapshot(ctx.root) };
  const report = await collectReport({ ctx, steps: [], specials: options.specials ?? [rightsCheck, buildFolderCheck] });
  expect(reportExitCode(report)).toBe(0);
  expect(report.lines.some(line => line.status === "fail")).toBe(false);
  expect(leakedSecrets(report)).toEqual([]);
  expect(ctx.run.calls).toEqual([]);
  expect(ctx.providers.calls).toEqual([]);
  expect(snapshot(ctx.home)).toEqual(before.home);
  expect(snapshot(ctx.root)).toEqual(before.root);
  expect(await backupsOf(ctx)).toEqual([]);
  const rights = report.lines.filter(line => line.section === "Rechte");
  const folder = rights.filter(line => line.label.startsWith("Bauordner"));
  const line = (label: string) => {
    const found = rights.find(item => item.label === label);
    expect(found).toBeDefined();
    return found!;
  };
  return { ctx, report, rights, folder, line, printed: formatReport(report), warned: report.lines.filter(item => item.status === "warn").map(item => item.label) };
}

describe("Prüfbericht: Bauordner", () => {
  test("eigene Prüfung im Abschnitt „Rechte“, direkt nach der Rechte-Prüfung", () => {
    const specials = defaultSpecials();
    expect(buildFolderCheck.id).toBe("bauordner");
    expect(buildFolderCheck.section).toBe("Rechte");
    expect(specials.indexOf(rightsCheck)).toBeGreaterThanOrEqual(0);
    expect(specials.indexOf(buildFolderCheck)).toBe(specials.indexOf(rightsCheck) + 1);
  });

  test("aus: genau eine Zeile, übersprungen; die Zeile „Claude Code“ lautet wie bisher", async () => {
    const { folder, line, printed, rights, warned } = await inspect();
    expect(folder).toEqual([{ section: "Rechte", label: "Bauordner", status: "skip", detail: OFF_TEXT }]);
    expect(line("Claude Code")).toEqual({ section: "Rechte", label: "Claude Code", status: "pass", detail: CLAUDE_PLAIN });
    // Die Zeile steht hinter denen der Rechte-Prüfung
    expect(rights.map(item => item.label).slice(-2)).toEqual(["Claude Code", "Bauordner"]);
    expect(printed).toContain(`  - Bauordner: ${OFF_TEXT}`);
    expect(printed.filter(row => row.includes("Bauordner"))).toHaveLength(1);
    expect(warned).toEqual([]);
    expect(printed.at(-1)).toBe(ALL_FINE);
  });

  test("ausgeschaltet mit übrig gebliebenem Ordner: weiter nur die eine Zeile, ohne den Pfad", async () => {
    const { folder, line, report, ctx } = await inspect({
      env: home => `TYBO_BAUORDNER=false\nTYBO_BAUORDNER_PFAD=${join(home, FOLDER)}\nTYBO_BAUORDNER_PAKETE=true\n`,
      prepare: setUp,
    });
    expect(folder).toEqual([{ section: "Rechte", label: "Bauordner", status: "skip", detail: OFF_TEXT }]);
    expect(line("Claude Code").detail).toBe(CLAUDE_PLAIN);
    expect(JSON.stringify(report)).not.toContain(ctx.home);
  });

  test("eingeschaltet ohne .tybo: eine Warnzeile mit dem Grund, ohne den Pfad; Claude Code wie bisher", async () => {
    for (const prepare of [undefined, (ctx: SetupContext) => mkdirSync(join(ctx.home, FOLDER))]) {
      const { folder, line, printed, warned, report, ctx } = await inspect({ env: enabled(), prepare });
      expect(folder).toEqual([{ section: "Rechte", label: "Bauordner", status: "warn", detail: NOT_SET_UP }]);
      // Ohne gültigen Ordner gibt tybo keine Rechte mit
      expect(line("Claude Code").detail).toBe(CLAUDE_PLAIN);
      expect(printed).toContain(`  ~ Bauordner: ${NOT_SET_UP}`);
      expect(JSON.stringify(report)).not.toContain(ctx.home);
      // Die Warnung des Bauordners allein: Exit-Code 0 (in inspect geprüft), Hinweis auf die Zeilen mit ~
      expect(warned).toEqual(["Bauordner"]);
      expect(printed.at(-1)).toBe(LOOK_AT_WARNINGS);
      // Die Prüfung richtet nichts ein
      expect(existsSync(join(ctx.home, FOLDER, ".tybo"))).toBe(false);
    }
  });

  test("eingeschaltet mit einem Pfad im Projektordner: Warnzeile, auch wenn dort ein .tybo liegt", async () => {
    const ctx = await context();
    mkdirSync(join(ctx.root, FOLDER, ".tybo"), { recursive: true });
    writeFileSync(ctx.envPath, `${FULL_ENV}TYBO_BAUORDNER=true\nTYBO_BAUORDNER_PFAD=${join(ctx.root, FOLDER)}\n`);
    expect(await findings(ctx)).toEqual([{
      label: "Bauordner",
      status: "warn",
      detail: "Eingeschaltet, gilt aber nicht: Der Bauordner darf nicht der Ordner von tybo sein, nicht darin und nicht darüber liegen.",
    }]);
    const report = await collectReport({ ctx, steps: [], specials: [rightsCheck, buildFolderCheck] });
    expect(report.lines.find(line => line.label === "Claude Code")!.detail).toBe(CLAUDE_PLAIN);
    expect(reportExitCode(report)).toBe(0);
  });

  test("aktiv unter Linux: Zeile mit Pfad und dem Satz zu den Dateien, Warnzeile zu den Befehlen", async () => {
    const { folder, line, printed, warned, ctx } = await inspect({ env: enabled(), prepare: setUp });
    const path = join(ctx.home, FOLDER);
    expect(await findings(ctx)).toEqual([
      { label: "Bauordner", status: "pass", detail: `${path}. ${FILES_TEXT}` },
      { label: "Bauordner: Befehle", status: "warn", detail: `${NO_COMMANDS} ${LINUX_NOTE}` },
    ]);
    expect(folder.map(item => [item.label, item.status])).toEqual([["Bauordner", "pass"], ["Bauordner: Befehle", "warn"]]);
    expect(folder.every(item => item.section === "Rechte")).toBe(true);
    // Im Bericht derselbe Text samt den Ausnahmen; gekürzt nur, wenn der Temp-Ordner ungewöhnlich tief liegt
    expect(line("Bauordner").detail).toBe(shortened(`${path}. ${FILES_TEXT}`));
    expect(line("Bauordner: Befehle").detail).toBe(`${NO_COMMANDS} ${LINUX_NOTE}`);
    expect(printed).toContain(`  ~ Bauordner: Befehle: ${NO_COMMANDS} ${LINUX_NOTE}`);
    expect(printed.some(row => row.startsWith(`  ✓ Bauordner: ${path}. `))).toBe(true);
    // Nur die fehlende Sandbox warnt: Exit-Code 0 (in inspect geprüft)
    expect(warned).toEqual(["Bauordner: Befehle"]);
    expect(printed.at(-1)).toBe(LOOK_AT_WARNINGS);
  });

  // Neben „aus“ schalten auch die üblichen Wörter für Nein die Befehle ab; der Bericht nennt immer die Schreibweise „aus“
  test.each(["aus", "nein", "0"])("aktiv mit TYBO_BAUORDNER_BEFEHLE=%s: dieselbe Zeile zu den Befehlen, bestanden", async value => {
    // Auch unter macOS: der Grund hängt dann nicht an der Sandbox des Rechners
    for (const platform of ["linux", "darwin"] as const) {
      const { folder, warned, printed } = await inspect({ platform, env: enabled(`TYBO_BAUORDNER_BEFEHLE=${value}\n`), prepare: setUp });
      expect(folder.map(item => [item.label, item.status])).toEqual([["Bauordner", "pass"], ["Bauordner: Befehle", "pass"]]);
      expect(folder[1].detail).toBe(`${NO_COMMANDS} Befehle sind ausgeschaltet (TYBO_BAUORDNER_BEFEHLE).`);
      expect(printed).toContain(`  ✓ Bauordner: Befehle: ${NO_COMMANDS} Befehle sind ausgeschaltet (TYBO_BAUORDNER_BEFEHLE).`);
      expect(warned).toEqual([]);
      expect(printed.at(-1)).toBe(ALL_FINE);
    }
  });

  test("aktiv mit eigenen Claude-Freigaben: Befehle danach und ohne Sandbox, eigene Zeile zum Netz", async () => {
    const { folder, warned, printed, ctx } = await inspect({
      env: enabled("TYBO_BAUORDNER_PAKETE=true\n"),
      prepare: ctx => {
        setUp(ctx);
        grantOwnRights(ctx);
      },
    });
    expect(folder.map(item => [item.label, item.status])).toEqual([["Bauordner", "pass"], ["Bauordner: Befehle", "pass"], ["Bauordner: Netz", "pass"]]);
    expect(folder[0].detail).toBe(shortened(`${join(ctx.home, FOLDER)}. ${FILES_TEXT}`));
    // Wort für Wort: was gilt, was gefunden wurde, warum die Sandbox aus bleibt und ob es sie hier gäbe
    expect(folder[1].detail).toBe(OWN_TEXT);
    expect(folder[2].detail).toBe(OWN_NETWORK);
    // Die Zeile passt ungekürzt in den Bericht
    expect(printed).toContain(`  ✓ Bauordner: Befehle: ${OWN_TEXT}`);
    expect(warned).toEqual([]);
    // Die Einstellungsdatei des Nutzers bleibt, wie sie war
    expect(readFileSync(join(ctx.home, ".claude", "settings.json"), "utf8")).toBe(OWN_RIGHTS);
  });

  test("verlinkter Git-Arbeitsbaum: die lokale Datei des Hauptklons zählt mit, der Bericht nennt sie als „Hauptklon (lokal)“", async () => {
    let clone = "";
    const linked = (ctx: SetupContext) => {
      setUp(ctx);
      clone = linkToMainClone(ctx);
      mkdirSync(join(clone, ".claude"));
      // Die gewöhnliche Einstellungsdatei des Hauptklons liest Claude Code im Arbeitsbaum nicht mit
      writeFileSync(join(clone, ".claude", "settings.json"), OWN_RIGHTS);
    };
    const without = await inspect({ env: enabled(), prepare: linked });
    expect(without.folder.map(item => [item.label, item.status])).toEqual([["Bauordner", "pass"], ["Bauordner: Befehle", "warn"]]);
    expect(without.folder[1].detail).toBe(`${NO_COMMANDS} ${LINUX_NOTE}`);

    const { folder, warned, report } = await inspect({
      env: enabled(),
      prepare: ctx => {
        linked(ctx);
        writeFileSync(join(clone, ".claude", "settings.local.json"), OWN_RIGHTS);
      },
    });
    expect(folder.map(item => [item.label, item.status])).toEqual([["Bauordner", "pass"], ["Bauordner: Befehle", "pass"], ["Bauordner: Netz", "pass"]]);
    expect(folder[1].detail).toBe(OWN_TEXT.replace("(Nutzer)", "(Hauptklon (lokal))"));
    expect(folder[2].detail).toBe(OWN_NETWORK);
    expect(warned).toEqual([]);
    // Wo der Hauptklon liegt, nennt der Bericht nicht
    expect(clone).toStartWith(homes);
    expect(JSON.stringify(report)).not.toContain(clone);
  });

  test("eigene Freigaben unter macOS: die Zeile nennt, ob die Sandbox auf diesem Rechner verfügbar wäre", async () => {
    // Der einzige Fall, der den Rechner fragt: nach derselben Datei wie der Bericht. Die Betriebsart steht schon vorher fest.
    const available = existsSync("/usr/bin/sandbox-exec");
    const { folder, warned } = await inspect({
      platform: "darwin",
      env: enabled(),
      prepare: ctx => {
        setUp(ctx);
        grantOwnRights(ctx);
      },
    });
    expect(folder.map(item => [item.label, item.status])).toEqual([["Bauordner", "pass"], ["Bauordner: Befehle", "pass"], ["Bauordner: Netz", "pass"]]);
    expect(folder[1].detail).toBe(available ? OWN_TEXT.replace("(sie wäre hier nicht verfügbar)", "(sie wäre hier verfügbar)") : OWN_TEXT);
    expect(warned).toEqual([]);
  });

  test.each([
    ["true", "Aus Befehlen nur die Paketquellen npm und PyPI (Pakete nachladen: an)."],
    ["false", "Aus Befehlen kein Netz (Pakete nachladen: aus)."],
  ])("aktiv mit ausdrücklicher Sandbox, Pakete nachladen %s: Zeilen zu Befehlen und Netz", async (packages, network) => {
    const { folder, warned } = await inspect({
      env: enabled(`TYBO_BAUORDNER_PAKETE=${packages}\nTYBO_BAUORDNER_BEFEHLE=sandbox\n`),
      which: cmd => `/usr/bin/${cmd}`,
      prepare: setUp,
    });
    expect(folder.map(item => [item.label, item.status])).toEqual([["Bauordner", "pass"], ["Bauordner: Befehle", "pass"], ["Bauordner: Netz", "pass"]]);
    expect(folder[1].detail).toBe(SANDBOX_TEXT);
    expect(folder[2].detail).toBe(network);
    expect(warned).toEqual([]);
  });

  test("ausdrückliche Sandbox ohne bubblewrap und socat: Warnzeile mit dem, was fehlt", async () => {
    const { folder, warned } = await inspect({ env: enabled("TYBO_BAUORDNER_BEFEHLE=sandbox\n"), which: () => null, prepare: setUp });
    expect(folder.map(item => [item.label, item.status])).toEqual([["Bauordner", "pass"], ["Bauordner: Befehle", "warn"]]);
    expect(folder[1].detail).toBe(`${NO_COMMANDS} Für die Sandbox fehlt: bubblewrap und socat.`);
    expect(warned).toEqual(["Bauordner: Befehle"]);
  });

  test("aktiv: die Zeile „Claude Code“ nennt, dass tybo nur die Rechte für den Bauordner mitgibt", async () => {
    const cases: Case[] = [
      { env: enabled(), prepare: setUp },
      { env: enabled("TYBO_BAUORDNER_BEFEHLE=aus\n"), prepare: setUp },
      { env: enabled(), prepare: ctx => { setUp(ctx); grantOwnRights(ctx); } },
    ];
    for (const options of cases) {
      const { line, printed, report, ctx } = await inspect(options);
      expect(line("Claude Code")).toEqual({ section: "Rechte", label: "Claude Code", status: "pass", detail: CLAUDE_WITH_FOLDER });
      expect(printed).toContain(`  ✓ Claude Code: ${CLAUDE_WITH_FOLDER}`);
      // Den Pfad nennt nur die Zeile des Bauordners
      expect(report.lines.filter(item => item.detail.includes(ctx.home)).map(item => item.label)).toEqual(["Bauordner"]);
    }
  });

  test("anderer Standard-Motor: zusätzliche Warnzeile „Bauordner: Motor“", async () => {
    const codex = await inspect({ env: enabled(), settings: CODEX_DEFAULT, prepare: setUp });
    expect(codex.line("Standard-Motor").detail).toBe("Codex");
    expect(codex.folder.map(item => [item.label, item.status])).toEqual([["Bauordner", "pass"], ["Bauordner: Befehle", "warn"], ["Bauordner: Motor", "warn"]]);
    expect(codex.line("Bauordner: Motor").detail).toBe(ENGINE_NOTE);
    expect(codex.printed).toContain(`  ~ Bauordner: Motor: ${ENGINE_NOTE}`);
    // Warnungen des Bauordners allein: Exit-Code 0 (in inspect geprüft)
    expect(codex.warned).toEqual(["Bauordner: Befehle", "Bauordner: Motor"]);
    expect(codex.printed.at(-1)).toBe(LOOK_AT_WARNINGS);

    // Auch aus TYBO_ENGINE in der .env des Projekts, und zusätzlich zu den Zeilen der Betriebsart
    const opencode = await inspect({ env: enabled("TYBO_BAUORDNER_BEFEHLE=aus\nTYBO_ENGINE=opencode\n"), prepare: setUp });
    expect(opencode.folder.map(item => [item.label, item.status])).toEqual([["Bauordner", "pass"], ["Bauordner: Befehle", "pass"], ["Bauordner: Motor", "warn"]]);
    expect(opencode.line("Bauordner: Motor").detail).toBe(ENGINE_NOTE.replace("Codex", "OpenCode"));

    // Mit Claude Code als Standard und ohne gültigen Ordner gibt es die Zeile nicht
    const claude = await inspect({ env: enabled(), settings: '{"engine":{"default":"claude"}}', prepare: setUp });
    expect(claude.folder.map(item => item.label)).toEqual(["Bauordner", "Bauordner: Befehle"]);
    const invalid = await inspect({ env: enabled(), settings: CODEX_DEFAULT });
    expect(invalid.folder.map(item => item.label)).toEqual(["Bauordner"]);
    const off = await inspect({ settings: CODEX_DEFAULT });
    expect(off.folder.map(item => item.label)).toEqual(["Bauordner"]);
  });

  test("Pfad über einen Symlink: der Bericht nennt den echten Ordner", async () => {
    const { folder, ctx } = await inspect({
      env: home => `TYBO_BAUORDNER=true\nTYBO_BAUORDNER_PFAD=${join(home, "verweis", FOLDER)}\nTYBO_BAUORDNER_BEFEHLE=aus\n`,
      prepare: ctx => {
        mkdirSync(join(ctx.home, "echt", FOLDER, ".tybo"), { recursive: true });
        symlinkSync(join(ctx.home, "echt"), join(ctx.home, "verweis"));
      },
    });
    expect(folder[0].status).toBe("pass");
    expect(folder[0].detail).toStartWith(`${join(ctx.home, "echt", FOLDER)}. `);
    expect(folder[0].detail).not.toContain("verweis");
  });

  test("ganzer Abschnitt „Rechte“: die Zeilen des Bauordners stehen zwischen Rechte-Prüfung und Claude-Dateirechten", async () => {
    const { rights } = await inspect({
      env: enabled(),
      prepare: setUp,
      specials: defaultSpecials().filter(check => check.section === "Rechte"),
    });
    const labels = rights.map(item => item.label);
    expect(labels.slice(labels.indexOf("Claude Code"))).toEqual(["Claude Code", "Bauordner", "Bauordner: Befehle", "Claude-Dateirechte"]);
  });
});

describe("Prüfbericht: reportBuildFolder und claudeRightsText", () => {
  test("reportBuildFolder: der Stand aus der .env des Projekts und den Ordnern des Kontexts", async () => {
    const off = await context();
    expect(reportBuildFolder(off, await readSetupEnv(off))).toMatchObject({ enabled: false, active: false, path: null, problem: null });

    const partial = await context({ env: enabled() });
    const partialState = reportBuildFolder(partial, await readSetupEnv(partial));
    expect(partialState).toMatchObject({ enabled: true, active: false, path: null });
    expect(partialState.problem).toContain("es fehlt der Unterordner .tybo");

    const active = await context({ env: enabled("TYBO_BAUORDNER_PAKETE=true\n"), prepare: setUp });
    expect(reportBuildFolder(active, await readSetupEnv(active))).toEqual({
      enabled: true,
      active: true,
      problem: null,
      path: join(active.home, FOLDER),
      alias: null,
      commands: "files",
      commandsOff: false,
      commandsReason: LINUX_NOTE,
      packages: true,
      platform: "linux",
    });

    const own = await context({ env: enabled(), prepare: ctx => { setUp(ctx); grantOwnRights(ctx); } });
    expect(reportBuildFolder(own, await readSetupEnv(own))).toMatchObject({
      active: true,
      commands: "own",
      commandsOff: false,
      // Nur der Fund; was daraus folgt, sagen Bericht und Einrichtung in ihren eigenen Sätzen
      commandsReason: "Gefunden: eigene Freigaben für Befehle (Nutzer).",
      packages: false,
    });

    // Es zählt die übergebene .env, nicht die Umgebung des Prozesses
    expect(reportBuildFolder(active, {})).toMatchObject({ enabled: false, active: false });
  });

  test("claudeRightsText: nur ein gültiger Bauordner ändert den Satz; der Pfad steht nie darin", async () => {
    const off = await context();
    expect(claudeRightsText(reportBuildFolder(off, await readSetupEnv(off)))).toBe(CLAUDE_PLAIN);
    const partial = await context({ env: enabled() });
    expect(claudeRightsText(reportBuildFolder(partial, await readSetupEnv(partial)))).toBe(CLAUDE_PLAIN);
    for (const extra of ["", "TYBO_BAUORDNER_BEFEHLE=aus\n", "TYBO_BAUORDNER_PAKETE=false\n"]) {
      const active = await context({ env: enabled(extra), prepare: setUp });
      const text = claudeRightsText(reportBuildFolder(active, await readSetupEnv(active)));
      expect(text).toBe(CLAUDE_WITH_FOLDER);
      expect(text).not.toContain(active.home);
    }
    expect(CLAUDE_WITH_FOLDER).toContain("gibt im Chat nur die Rechte für den Bauordner mit");
    expect(CLAUDE_WITH_FOLDER).not.toContain("\u2014");
  });
});

describe("Prüfbericht: Länge der Zeilen", () => {
  const SHORT_PATH = "/Users/demo/tybo-projekte";
  /** Ein Pfad üblicher Länge: 60 Zeichen */
  const USUAL_PATH = "/Users/demo/Dokumente/Werkstatt/Webseiten/tybo-projekte-2026";
  const OPEN_MODE = '{"permissions":{"defaultMode":"bypassPermissions"}}';
  /** Der Projektordner der Attrappe als verlinkter Git-Arbeitsbaum des Hauptklons /Users/demo/haupt */
  const WORKTREE = {
    "/Users/demo/tybo/.git": "gitdir: /Users/demo/haupt/.git/worktrees/tybo\n",
    "/Users/demo/haupt/.git/worktrees/tybo/commondir": "../..\n",
  };
  const MAIN_LOCAL = "/Users/demo/haupt/.claude/settings.local.json";
  const MOTOR = ENGINE_NOTE.replace("Codex", "Anthropic API");

  /** Rechner-Attrappe für das Kernmodul: nichts davon fragt den echten Rechner */
  function machine(files: Record<string, string>, platform: NodeJS.Platform, home = "/Users/demo"): BuildFolderContext {
    return {
      home,
      root: "/Users/demo/tybo",
      platform,
      which: () => null,
      exists: () => true,
      realpath: path => path,
      readText: path => files[path] ?? null,
    };
  }

  /** Jede Betriebsart mit ihren längsten Gründen, für den Bauordner path */
  function states(path: string): BuildFolderState[] {
    const env = { TYBO_BAUORDNER: "true", TYBO_BAUORDNER_PFAD: path, TYBO_BAUORDNER_PAKETE: "true" };
    return [
      // Sandbox von macOS, aus der Attrappe
      resolveBuildFolder(env, machine({}, "darwin")),
      // Eigene Freigaben: die längste Quelle (Hauptklon) mit dem längsten Fund und mit einer unlesbaren Datei
      resolveBuildFolder(env, machine({ ...WORKTREE, [MAIN_LOCAL]: OPEN_MODE }, "darwin")),
      resolveBuildFolder(env, machine({ ...WORKTREE, [MAIN_LOCAL]: "kaputt" }, "darwin")),
      // Nur Dateien: Linux, Linux mit verlangter Sandbox, Windows, ausgeschaltet, Home mit Sonderzeichen im Namen
      resolveBuildFolder(env, machine({}, "linux")),
      resolveBuildFolder({ ...env, TYBO_BAUORDNER_BEFEHLE: "sandbox" }, machine({}, "linux")),
      resolveBuildFolder(env, machine({}, "win32")),
      resolveBuildFolder({ ...env, TYBO_BAUORDNER_BEFEHLE: "aus" }, machine({}, "darwin")),
      resolveBuildFolder(env, machine({}, "darwin", "/Users/d'emo")),
    ];
  }

  /** Alle Zeilen eines Stands, mit verfügbarer und mit fehlender Sandbox und mit dem Hinweis zum Motor */
  const allLines = (state: BuildFolderState) => [true, false].flatMap(sandboxAvailable => describeBuildFolder(state, { sandboxAvailable, engineNote: MOTOR }));

  test("ohne den Pfad bleibt jede Zeile unter der Kürzung des Berichts bei 300 Zeichen", () => {
    const all = states(SHORT_PATH);
    expect(all.map(state => state.commands)).toEqual(["sandbox", "own", "own", "files", "files", "files", "files", "files"]);
    expect(all.map(state => state.commandsReason).slice(1, 3)).toEqual([
      "Gefunden: eigener Rechte-Modus bypassPermissions (Hauptklon (lokal)).",
      "Gefunden: Claude-Einstellungen (Hauptklon (lokal)) nicht lesbar.",
    ]);
    for (const state of all) {
      expect(state.path).toBe(SHORT_PATH);
      const lines = allLines(state);
      expect(lines.length).toBeGreaterThanOrEqual(6);
      for (const line of lines) {
        const text = line.label === "Bauordner" ? line.text.replace(SHORT_PATH, "") : line.text;
        expect(text.length).toBeLessThanOrEqual(REPORT_LIMIT);
      }
    }
  });

  test("mit einem Pfad von 60 Zeichen kürzt der Bericht keine Zeile", () => {
    expect(USUAL_PATH).toHaveLength(60);
    for (const state of states(USUAL_PATH)) {
      expect(state.path).toBe(USUAL_PATH);
      for (const line of allLines(state)) expect(shortened(line.text)).toBe(line.text);
    }
    // Nur die erste Zeile wächst mit dem Pfad, in jeder Betriebsart dieselbe
    const first = `${USUAL_PATH}. ${FILES_TEXT}`;
    expect(states(USUAL_PATH).map(state => describeBuildFolder(state, { sandboxAvailable: true })[0].text)).toEqual(Array.from({ length: 8 }, () => first));
    expect(first.length).toBeLessThanOrEqual(REPORT_LIMIT);
  });

  test("eigene Freigaben mit dem längsten Fund: beide Fassungen der Zeile, Wort für Wort", () => {
    const state = states(USUAL_PATH)[1];
    const text = (sandboxAvailable: boolean) => describeBuildFolder(state, { sandboxAvailable }).find(line => line.label === "Bauordner: Befehle")!.text;
    const missing = OWN_TEXT.replace("eigene Freigaben für Befehle (Nutzer)", "eigener Rechte-Modus bypassPermissions (Hauptklon (lokal))");
    expect(text(false)).toBe(missing);
    // Unter macOS gibt es die Sandbox: tybo lässt sie aus, obwohl sie verfügbar wäre
    expect(text(true)).toBe(
      "Nach den eigenen Claude-Freigaben, ohne Sandbox. Gefunden: eigener Rechte-Modus bypassPermissions (Hauptklon (lokal)). Die Sandbox gälte für alle Befehle und nähme diese Freigaben weg; tybo lässt sie deshalb aus (sie wäre hier verfügbar).",
    );
  });
});
