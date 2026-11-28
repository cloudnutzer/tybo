/**
 * Issues #289 und #602: docs/routinen.md hält, was sie verspricht. Die Regel „keine
 * alten Daten" steht wörtlich darin, das Plist-Muster ruft den Wrapper wie
 * die Vorlage, beide Werktagspläne sind lesbar. Das TypeScript-Beispiel
 * meldet nur bei frischen Daten, Versandfehler ergeben Exit 1.
 * notify ist eine Attrappe im Temp-Ordner; kein Versand und kein launchctl.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseWrapperArgs } from "../src/routine-run";
import { describeSchedule, scheduleFromPlist, scheduleFromTimer } from "../src/lib/routines/schedule";
import { unitValues } from "../src/lib/routines/sources/systemd";
import { serviceDefinition } from "../src/lib/services/catalog";
import { servicePlist } from "../src/lib/services/plist";

const ROOT = join(import.meta.dir, "..");
const DOC = readFileSync(join(ROOT, "docs", "routinen.md"), "utf8");
const NEW_ROUTINE = DOC.split("## Neue Routine anlegen\n")[1]?.split("\n## ")[0] ?? "";

const RULE =
  "Fehlen die Quelldaten oder sind sie veraltet, schreibt die Routine eine Zeile, was fehlt, und endet mit Exit-Code 1; nie mit alten Daten weitermachen.";

/** Inhalt des ersten Code-Blocks der Sprache lang, der needle enthält */
function codeBlock(lang: string, needle: string, markdown = DOC): string {
  for (const match of markdown.matchAll(new RegExp("```" + lang + "\\n([\\s\\S]*?)```", "g"))) {
    if (match[1]!.includes(needle)) return match[1]!;
  }
  throw new Error(`Kein ${lang}-Block mit ${needle} in docs/routinen.md`);
}

/** Werte der <string>-Einträge im Array nach <key>name</key> */
function plistArray(xml: string, key: string): string[] {
  const block = xml.match(new RegExp(`<key>${key}</key>\\s*<array>([\\s\\S]*?)</array>`))?.[1] ?? "";
  return [...block.matchAll(/<string>([^<]*)<\/string>/g)].map(m => m[1]!);
}

/** Liest nur den Kalender-Ausschnitt der Doku, ohne macOS-Werkzeuge. */
function plistCalendar(xml: string): Record<string, number>[] {
  const array = xml.match(/^<key>StartCalendarInterval<\/key>\s*<array>([\s\S]*?)<\/array>\s*$/)?.[1];
  if (!array) throw new Error("Kein Kalender-Array im Plist-Ausschnitt");
  const dicts = /<dict>([\s\S]*?)<\/dict>/g;
  expect(array.replace(dicts, "").trim()).toBe("");
  return [...array.matchAll(dicts)].map(match => {
    const pairs = /<key>([^<]+)<\/key>\s*<integer>(\d+)<\/integer>/g;
    expect(match[1]!.replace(pairs, "").trim()).toBe("");
    return Object.fromEntries([...match[1]!.matchAll(pairs)].map(pair => [pair[1]!, Number(pair[2])]));
  });
}

describe("docs/routinen.md", () => {
  test("enthält die Regel „keine alten Daten\" wörtlich", () => {
    const quoted = DOC.split("\n")
      .filter(l => l.startsWith("> "))
      .map(l => l.slice(2))
      .join(" ");
    expect(quoted).toContain(RULE);
    expect(DOC).toContain("## Neue Routine anlegen");
  });

  test("Plist-Muster ruft den Wrapper wie die Vorlage, --id gleich Label", () => {
    const xml = codeBlock("xml", "src/routine-run.ts");
    const label = xml.match(/<key>Label<\/key>\s*<string>([^<]+)<\/string>/)?.[1];
    expect(label).toBe("ai.tybo.preise-holen");
    const args = plistArray(xml, "ProgramArguments");
    expect(args[1]).toBe("--no-env-file");
    expect(args[2]).toBe("src/routine-run.ts");
    const parsed = parseWrapperArgs(args.slice(3));
    expect(parsed).toEqual({ id: label!, command: [args[0]!, "run", "src/preise-holen.ts"] });

    // Vergleich mit der Plist, die der Generator für den Nachtcheck erzeugt (Issue #368)
    const machine = { bun: "/b/bun", claudeDir: "/c", home: "/h", projectRoot: "/p", exitTimeoutS: 1 };
    const schedule = { morning_briefing: { hour: 9, minute: 0, enabled: true }, check_in_intervals: [] };
    const generated = servicePlist(serviceDefinition("health-check"), machine, schedule);
    const templateArgs = plistArray(generated, "ProgramArguments");
    expect(templateArgs.slice(1, 4)).toEqual(args.slice(1, 4));
    expect(templateArgs[5]).toBe(args[5]!);

    expect(xml).toContain("<key>WorkingDirectory</key>");
    const path = xml.match(/<key>PATH<\/key>\s*<string>([^<]+)<\/string>/)?.[1] ?? "";
    // PATH-Regel aus CLAUDE.md: ~/.local/bin als absoluter Pfad
    expect(path.split(":")).toContain("/Users/NAME/.local/bin");
    expect(path).not.toContain("~");
  });

  test("Werktags-Plist aus der Anleitung ergibt in der Übersicht „werktags 07:30“", () => {
    const xml = codeBlock("xml", "<key>Weekday</key>", NEW_ROUTINE);
    const calendar = plistCalendar(xml);
    expect(calendar).toEqual([1, 2, 3, 4, 5].map(Weekday => ({ Weekday, Hour: 7, Minute: 30 })));
    expect(describeSchedule(scheduleFromPlist({ StartCalendarInterval: calendar }))).toBe("werktags 07:30");
  });

  test("Linux-Timer aus der Anleitung ergibt in der Übersicht „werktags 07:30“", () => {
    const timer = codeBlock("ini", "[Timer]", NEW_ROUTINE);
    const lines = unitValues(timer, "OnCalendar");
    expect(lines).toEqual(["Mon", "Tue", "Wed", "Thu", "Fri"].map(day => `${day} *-*-* 07:30:00`));
    expect(unitValues(timer, "Persistent")).toEqual(["true"]);
    expect(describeSchedule(scheduleFromTimer(lines))).toBe("werktags 07:30");
  });

  test("keine Gedankenstriche und keine Zeilennummern", () => {
    expect(DOC).not.toContain("—");
    expect(DOC).not.toMatch(/\.(ts|md|json|plist|template):\d+/);
  });
});

describe("Beispiel „Alter einer Datei prüfen\"", () => {
  const source = codeBlock("ts", "Quelldaten veraltet", NEW_ROUTINE);
  let dir: string;
  let data: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "routinen-doku-"));
    data = join(dir, "preise mit Abstand & Umlaut ä.json");
    // Eigener Arbeitsordner: notify darf nie das Skript samt .env des Repos laden.
    writeFileSync(join(dir, "package.json"), JSON.stringify({ scripts: { notify: "bun --no-env-file notify-stub.ts" } }));
    writeFileSync(join(dir, "notify-stub.ts"), `
      import { appendFileSync } from "node:fs";
      appendFileSync("notify-calls.jsonl", JSON.stringify(process.argv.slice(2)) + "\\n");
      process.exit(Number(process.env.NOTIFY_EXIT_CODE ?? "0"));
    `);
    writeFileSync(join(dir, "beispiel.ts"), source);
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  async function run(notifyExitCode = 0) {
    const proc = Bun.spawn([process.execPath, "--no-env-file", "run", join(dir, "beispiel.ts"), data], {
      cwd: dir, stdout: "pipe", stderr: "pipe", stdin: "ignore",
      env: { PATH: process.env.PATH ?? "", NOTIFY_EXIT_CODE: String(notifyExitCode) },
    });
    const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    const callsFile = join(dir, "notify-calls.jsonl");
    const calls: string[][] = existsSync(callsFile) ? readFileSync(callsFile, "utf8").trim().split("\n").map(line => JSON.parse(line)) : [];
    return { code, stderr, stdout, calls };
  }

  test("fehlende Datei: Exit 1, kein notify-Aufruf", async () => {
    const result = await run();
    expect(result.code).toBe(1);
    expect(result.stderr).toBe(`Quelldaten fehlen: ${data} gibt es nicht.\n`);
    expect(result.stdout).toBe("");
    expect(result.calls).toEqual([]);
  });

  test("veraltete Datei: Exit 1, kein notify-Aufruf", async () => {
    writeFileSync(data, "{}");
    const old = (Date.now() - 30 * 3_600_000) / 1000;
    utimesSync(data, old, old);
    const result = await run();
    expect(result.code).toBe(1);
    expect(result.stderr).toBe(`Quelldaten veraltet: ${data} ist 30 Stunden alt, erlaubt sind 26.\n`);
    expect(result.stdout).toBe("");
    expect(result.calls).toEqual([]);
  });

  test("frische Datei: ts-Block unter „Neue Routine anlegen“ ruft notify einmal mit --source preise und --text auf", async () => {
    writeFileSync(data, "{}");
    const result = await run();
    const text = `Fertig mit ${data} (0 Stunden alt).`;
    expect(source).toContain('"notify"');
    expect(result.code).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toBe(`${text}\n`);
    expect(result.calls).toEqual([["--source", "preise", `--text=${text}`]]);
  });

  test("notify scheitert: Exit 1, genau eine Fehlerzeile und kein Erfolgslog", async () => {
    writeFileSync(data, "{}");
    const result = await run(17);
    expect(result.code).toBe(1);
    expect(result.stderr).toBe("Erfolgsmeldung konnte nicht gesendet werden.\n");
    expect(result.stdout).toBe("");
    expect(result.calls).toEqual([["--source", "preise", `--text=Fertig mit ${data} (0 Stunden alt).`]]);
  });
});
