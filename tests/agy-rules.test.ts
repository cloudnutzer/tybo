/** M15-11: ausschließlich synthetische Dateien, keine Modell- oder Bot-Prozesse. */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AGY_RULES_MAX_BYTES, readAgyProjectRules } from "../src/lib/engines/agy-rules";
import { readClaudeContextFile } from "../src/lib/engines/claude-notes";
import { agyContextFixture } from "./agy-context-fixture";

let base: string;
let fixture: ReturnType<typeof agyContextFixture>;
let path: string;
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "tybo-agy-rules-"));
  fixture = agyContextFixture(base);
  path = join(fixture.root, "CLAUDE.md");
});
afterEach(() => rmSync(base, { recursive: true, force: true }));
const read = () => readClaudeContextFile(path, fixture.secrets(), { maxBytes: AGY_RULES_MAX_BYTES });

test("247 Regelzeilen bleiben vollständig, ohne die Notizgrenze von 200 Zeilen", () => {
  const content = Array.from({ length: 247 }, (_, i) => `Regel ${i + 1}: synthetisch`).join("\n");
  writeFileSync(path, content);
  expect(read()).toEqual({ text: content, status: "passed", truncated: false });
  expect(fixture.rules().section).toContain("Regel 247: synthetisch");
});

test("Regeln: 64 KiB nach Maskierung, vollständige Zeilen und gültiges UTF-8", () => {
  writeFileSync(path, "a".repeat(AGY_RULES_MAX_BYTES));
  expect(read().truncated).toBe(false);
  writeFileSync(path, "a".repeat(AGY_RULES_MAX_BYTES - 6) + "\nWeitere Regel");
  expect(read().text).toBe("a".repeat(AGY_RULES_MAX_BYTES - 6) + "\n(truncated)");
  writeFileSync(path, "界".repeat(AGY_RULES_MAX_BYTES));
  expect(read().text).toBe("界".repeat(Math.floor(AGY_RULES_MAX_BYTES / 3)) + "\n(truncated)");
  expect(read().text).not.toContain("�");
  expect(fixture.rules().inventory).toMatchObject({ claude: "passed", truncated: true });
});

test("Geheimnis aus Projekt-.env über Lesestück und Kürzungsgrenze hinterlässt keinen angeschnittenen Rest", () => {
  const sentinel = "synthetischer-sentinel-855-geheim";
  writeFileSync(join(fixture.root, ".env"), `PRIVATE_TOKEN=${sentinel}\nSHORT_TOKEN=kurz123\n`);
  for (const offset of [5, 12]) {
    const prefix = "a".repeat(AGY_RULES_MAX_BYTES - offset);
    writeFileSync(path, prefix + sentinel + "weitere-Regel");
    expect(read().text).toBe((prefix + "[verborgen]weitere-Regel").slice(0, AGY_RULES_MAX_BYTES) + "\n(truncated)");
    expect(fixture.rules().section).not.toContain("synth");
  }
  writeFileSync(path, "a".repeat(4090) + "synthetischer-\u200bsentinel-855-geheim kurz123");
  expect(read().text).toBe("a".repeat(4090) + "[verborgen] kurz123");
});

test("1-MiB-Leseschutz hält auch bei unsichtbaren Zeichen ein Geheimnis an der Rohdatengrenze zurück", () => {
  const sentinel = "sentinel-rohgrenze-855";
  writeFileSync(join(fixture.root, ".env"), `PRIVATE_TOKEN=${sentinel}\n`);
  writeFileSync(path, "\u200b".repeat(349_524) + sentinel);
  const result = read();
  expect(result.truncated).toBe(true);
  expect(result.text).not.toContain("sent");
});

test("fehlend, leer, Verzeichnis und defekter Link: kein Regeltext, unlesbar bleibt erkennbar", () => {
  rmSync(path);
  expect(read().status).toBe("missing");
  expect(fixture.rules().inventory.claude).toBe("none");
  writeFileSync(path, " \n\t");
  expect(read().status).toBe("empty");
  rmSync(path);
  mkdirSync(path);
  expect(fixture.rules()).toMatchObject({ section: "", state: "unknown", inventory: { claude: "unreadable" } });
  rmSync(path, { recursive: true });
  symlinkSync("fehlt.md", path);
  expect(fixture.rules().section).toBe("");
});

test.skipIf(process.getuid?.() === 0)("fehlende Leserechte werden ohne Dateiinhalte als unlesbar gemeldet", () => {
  chmodSync(path, 0);
  try {
    expect(fixture.rules()).toMatchObject({ section: "", state: "unknown", inventory: { claude: "unreadable" } });
  } finally { chmodSync(path, 0o600); }
});

test.skipIf(process.platform === "win32")("FIFO blockiert den Leser nicht und ist keine reguläre Kontextdatei", () => {
  rmSync(path);
  execFileSync("mkfifo", [path]);
  const module = new URL("../src/lib/engines/claude-notes.ts", import.meta.url).pathname;
  // Ein eigener Testprozess hat ein hartes Zeitlimit, falls O_NONBLOCK später entfiele.
  const script = `import { readClaudeContextFile } from ${JSON.stringify(module)};
    console.log(JSON.stringify(readClaudeContextFile(process.env.CONTEXT_FILE_TEST, [], { maxBytes: 65536 })));`;
  const output = execFileSync(process.execPath, ["--no-env-file", "-e", script], {
    encoding: "utf8", timeout: 3000, env: { HOME: fixture.home, CONTEXT_FILE_TEST: path },
  });
  expect(JSON.parse(output)).toMatchObject({ text: "", status: "unreadable", truncated: false });
});

for (const file of ["AGENTS.md", "GEMINI.md"] as const) test(`${file} als defekter Link unterdrückt vorsichtig die Brücke`, () => {
  symlinkSync("fehlt.md", join(fixture.root, file));
  expect(fixture.rules()).toMatchObject({ section: "", state: "unknown", inventory: { claude: "off", conflict: true } });
});

test("native Regeln am Repo-Rand zählen; die Grenze gilt auch für ein .git-Verzeichnis", () => {
  rmSync(join(fixture.root, ".git")); mkdirSync(join(fixture.root, ".git"));
  const child = join(fixture.root, "child"); mkdirSync(child);
  writeFileSync(join(child, "CLAUDE.md"), fixture.marker);
  writeFileSync(join(fixture.root, "AGENTS.md"), "ELTERN-REGEL-855");
  expect(readAgyProjectRules({ cwd: child, home: fixture.home, secrets: [] }))
    .toMatchObject({ section: "", inventory: { claude: "off", conflict: true,
      sources: [{ file: "AGENTS.md", scope: "project", origin: "engine", depth: 1 }] } });
});

test("symbolischer Arbeitsordner erkennt die Elternregeln des tatsächlichen Prozessordners", () => {
  const child = join(fixture.root, "child"); mkdirSync(child);
  writeFileSync(join(child, "CLAUDE.md"), fixture.marker);
  writeFileSync(join(fixture.root, "GEMINI.md"), "ELTERN-REGEL-855");
  const link = join(base, "arbeitsordner"); symlinkSync(child, link);
  expect(fixture.rules(link)).toMatchObject({ section: "", state: "ok", inventory: { claude: "off", conflict: true,
    sources: [{ file: "GEMINI.md", scope: "project", origin: "engine", depth: 1 }] } });
});
