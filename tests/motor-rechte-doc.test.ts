/** Issue #608: Die Grenze der Knopf-Freigabe muss in den Einstiegsseiten stehen. */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { CODEX_SANDBOX_LEVELS, DEFAULT_CODEX_SANDBOX, DEFAULT_OPENCODE_PERMISSION, OPENCODE_PERMISSION_LEVELS } from "../src/lib/settings";

const read = (path: string) => readFileSync(resolve(import.meta.dir, "..", path), "utf8");
const normalized = (path: string) => read(path).replace(/\s+/g, " ");
const boundary = "Freigabe per Knopf gilt für Werkzeuge, die tybo selbst ausführt (Ersatzmodelle, Motor API, Sprach-Brücke). Claude Code, Codex und OpenCode arbeiten mit den Rechten, die du ihnen gibst.";

test.each(["docs/architecture.md", "docs/einrichtung.md", "docs/faq.md"])("%s nennt die Grenze wörtlich und auch den Telefonhörer", path => {
  const doc = normalized(path);
  expect(doc).toContain(boundary);
  expect(doc.slice(doc.indexOf(boundary) + boundary.length)).toStartWith(" Dieselbe Grenze gilt im Telefonhörer");
});

test("README erklärt dieselbe Grenze auf Englisch", () => {
  expect(normalized("README.md")).toContain("Button approval applies to tools that tybo runs itself (fallback models, API engine, voice bridge and telephone mode). Claude Code, Codex and OpenCode work with the permissions you give them.");
});

test("Einrichtung nennt die Stufen und trennt Chat-Rechte von Hintergrund-Jobs außerhalb der Schritte", () => {
  const doc = read("docs/einrichtung.md");
  const start = doc.indexOf("## Was tybo auf deinem Rechner darf\n");
  expect(start).toBeGreaterThan(0);
  expect(start).toBeLessThan(doc.indexOf("## Die Schritte\n"));
  const section = doc.slice(start, doc.indexOf("\n## ", start + 1)).replace(/\s+/g, " ");
  for (const level of [...CODEX_SANDBOX_LEVELS, ...OPENCODE_PERMISSION_LEVELS]) expect(section).toContain(`\`${level}\``);
  expect(section).toContain(`| Codex | \`${DEFAULT_CODEX_SANDBOX}\` (Vorgabe`);
  expect(section).toContain(`| OpenCode | \`${DEFAULT_OPENCODE_PERMISSION}\` (Vorgabe`);
  for (const text of ["~/.claude/settings.json", ".claude/settings*.json", "Hintergrund-Jobs haben eigene Werkzeugrechte", "`engine.codex.sandbox` gilt dort nicht", "--full-access", "bypassPermissions", "](hintergrund-jobs.md#werkzeugrechte)"]) {
    expect(section).toContain(text);
  }
});

test("Server verweist bei Codex auf Voller Zugriff und die Erklärung", () => {
  const doc = read("docs/server.md");
  const section = doc.slice(doc.indexOf("## Ohne Claude-Konto:"), doc.indexOf("## Was mit welchem Motor geht")).replace(/\s+/g, " ");
  expect(section).toContain("„Voller Zugriff“ (`full`), ohne Sandbox und ohne Rückfragen");
  expect(section).toContain("](einrichtung.md#was-tybo-auf-deinem-rechner-darf)");
});

test("Prüfbericht erklärt die dauerhafte Warnung, ihre Geltung und Exit 0", () => {
  const doc = normalized("docs/erweiterungen.md").split("## Prüfbericht")[1];
  for (const text of ["Rechte im Chat", "Standard, Ersatzstufe oder je Agent", "abgeschalteter Limit-Automatik", "Einzelne Gesprächseinstellungen liest der Bericht nicht aus", "Nicht lesbare Einstellungen", "sudo", "dauerhaft sichtbar", "Alles Nötige ist in Ordnung, die Zeilen mit ~ bitte ansehen.", "Exit-Code 0"]) {
    expect(doc).toContain(text);
  }
});
