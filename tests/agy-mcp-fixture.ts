/** Ausschließlich synthetische Quellen unter einem privaten Temp-Ordner. */
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { currentAgyMcpPlan, setAgyMcpInputsForTests, setAgyMcpReaderForTests } from "../src/lib/engines/agy-mcp";
import type { AgyMcpSettings } from "../src/lib/settings";

export const MODEL_MARK = "synthetischer-modellschluessel-854";
export function mcpFileHashes(directory: string): Record<string, string> {
  // Globale Konfigurationsorte inklusive neu angelegter Dateien; Bun-Laufzeitcaches gehören nicht dazu.
  const roots = new Set([".gemini", ".agents", ".agent", "_agents", "_agent", ".claude", ".claude.json", ".codex"]);
  return Object.fromEntries(readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile() && roots.has(relative(directory, join(entry.parentPath, entry.name)).split(sep)[0]))
    .map(entry => [join(entry.parentPath, entry.name), createHash("sha256").update(readFileSync(join(entry.parentPath, entry.name))).digest("hex")])
    .sort(([a], [b]) => a.localeCompare(b)));
}
export function agyMcpScene() {
  const dir = resolve(mkdtempSync(join(tmpdir(), "agy-mcp-test-")));
  const cwd = join(dir, "project"), home = join(dir, "home");
  mkdirSync(cwd); mkdirSync(home);
  const env: Record<string, string> = { HOME: home, PATH: "/usr/bin:/bin", LANG: "C", TMPDIR: dir,
    AGY_AUTH: "apiKey", GEMINI_API_KEY: MODEL_MARK };
  let settings: AgyMcpSettings = {};
  const file = (path: string, value: unknown) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, typeof value === "string" ? value : JSON.stringify(value));
  };
  const read = (path: string) => {
    if (!resolve(path).startsWith(dir + sep)) throw Object.assign(new Error("Testdatei fehlt"), { code: "ENOENT" });
    return readFileSync(path, "utf8");
  };
  file(join(cwd, "config", "mcp-servers.json"), { servers: {} });
  setAgyMcpInputsForTests({ parentEnv: () => env, projectRoot: () => cwd, settings: () => settings,
    lookup: name => env[name], secrets: () => [MODEL_MARK] });
  setAgyMcpReaderForTests(read);
  return { dir, cwd, home, env, file, read,
    settings: (value: AgyMcpSettings) => { settings = value; },
    sources: (servers: Record<string, unknown>) => file(join(cwd, "config", "mcp-servers.json"), { servers }),
    plan: () => currentAgyMcpPlan({ cwd, sandbox: "full", baseEnv: { HOME: home, PATH: env.PATH } }),
    restore: () => { setAgyMcpInputsForTests(null); setAgyMcpReaderForTests(null); rmSync(dir, { recursive: true, force: true }); },
  };
}
