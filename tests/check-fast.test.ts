import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { changedFiles, defaultBase, parseFastArgs, quickCheck, selectTests } from "../scripts/check-fast";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
function put(root: string, file: string, content = "") { mkdirSync(dirname(join(root, file)), { recursive: true }); writeFileSync(join(root, file), content); }
function git(root: string, ...args: string[]) {
  const result = Bun.spawnSync(["git", ...args], { cwd: root });
  if (result.exitCode) throw new Error(result.stderr.toString());
  return result.stdout.toString().trim();
}
function repo(files: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), "tybo-schnell-")); dirs.push(root);
  git(root, "init", "-q", "-b", "master"); git(root, "config", "user.name", "Test"); git(root, "config", "user.email", "test@example.invalid");
  for (const [file, content] of Object.entries(files)) put(root, file, content);
  git(root, "add", "."); git(root, "commit", "-qm", "Ausgang"); return root;
}

test("Merge-Base, Commit, Index, Arbeitsstand, neue, gelöschte und umbenannte Dateien", () => {
  const root = repo({ "a.ts": "a", "b.ts": "b", "c.ts": "c", "alt.ts": "alt" });
  expect(defaultBase(root)).toBe("master");
  git(root, "checkout", "-qb", "arbeit"); put(root, "a.ts", "geändert"); git(root, "commit", "-qam", "Änderung");
  put(root, "b.ts", "Index"); git(root, "add", "b.ts"); put(root, "c.ts", "lokal"); put(root, "neu.ts");
  renameSync(join(root, "alt.ts"), join(root, "anders.ts"));
  expect(changedFiles(root).files).toEqual(["a.ts", "alt.ts", "anders.ts", "b.ts", "c.ts", "neu.ts"]);
  expect(changedFiles(root, "HEAD").files).not.toContain("a.ts");
  git(root, "branch", "webui"); expect(defaultBase(root)).toBe("webui");
  expect(() => changedFiles(root, "unbekannt")).toThrow("merge-base");
});

test("Importketten mit Reexport, Zyklus, dynamischem Import und gelöschtem Modul", () => {
  const root = repo({
    "src/a.ts": "export { b } from './b'; export const a=1", "src/b.ts": "import { a } from './a'; export const b=a",
    "tests/one.test.ts": "import { a } from '../src/a'; console.log(a)",
    "tests/two.test.ts": "await import('../src/b')", "tests/unrelated.test.ts": "",
  });
  expect(selectTests(root, ["src/b.ts"])).toEqual(["tests/one.test.ts", "tests/two.test.ts"]);
  rmSync(join(root, "src/b.ts"));
  expect(selectTests(root, ["src/b.ts"])).toEqual(["tests/one.test.ts", "tests/two.test.ts"]);
});

test("Pfadleser für Browser, Markdown, Deploy, SQL und Skripte samt deren Importketten", () => {
  const root = repo({
    "src/web/public/theme.js": "", "src/web/public/style.css": "", "src/web/public/login.html": "",
    "docs/guide.md": "", "deploy.sh": "", "supabase/migrations/new.sql": "", "src/lib/tool.ts": "export const x=1",
    "scripts/tool.ts": "import { x } from '../src/lib/tool'; console.log(x)",
    "tests/reader.ts": "export const paths = ['theme.js', 'style.css', 'login.html', 'guide.md', 'deploy.sh', 'tool.ts']",
    "tests/read.test.ts": "import { paths } from './reader'; console.log(paths)",
    "tests/pg-harness.ts": "export const pg=1", "tests/db.test.ts": "import { pg } from './pg-harness'; console.log(pg)",
  });
  for (const file of ["src/web/public/theme.js", "src/web/public/style.css", "src/web/public/login.html", "docs/guide.md", "deploy.sh", "scripts/tool.ts", "src/lib/tool.ts"]) {
    expect(selectTests(root, [file])).toEqual(["tests/read.test.ts"]);
  }
  expect(selectTests(root, ["supabase/migrations/new.sql"])).toEqual(["tests/db.test.ts"]);
});

test("kein Treffer, unbekannte Datei neben bekannten und zu große Auswahl sind niemals still grün", () => {
  const root = repo({ "tests/a.test.ts": "", "tests/b.test.ts": "", "package.json": "{}" });
  expect(() => selectTests(root, [])).toThrow("Keine geänderten");
  expect(() => selectTests(root, ["tests/a.test.ts", "README.md"])).toThrow("Keine sichere Testzuordnung");
  expect(() => selectTests(root, ["package.json"], 1)).toThrow("Auswahl zu groß: 2");
  expect(() => selectTests(root, ["tests/preload-env.ts"], 1)).toThrow("Auswahl zu groß");
  for (const file of ["tsconfig.tests.json", "tsconfig.browser.json", "types/browser.d.ts", "quality-exceptions.json", "eslint.config.mjs", "scripts/check-quality.ts", "scripts/check-exceptions.ts"]) {
    expect(() => selectTests(root, [file], 1)).toThrow("Auswahl zu groß");
  }
  expect(() => selectTests(root, ["scripts/internal/quality-exceptions.json"], 1)).toThrow("Auswahl zu groß");
  expect(parseFastArgs(["--base", "master", "--list"])).toEqual({ base: "master", list: true });
  expect(() => parseFastArgs(["--base"])).toThrow("Aufruf:");
});

test("neue, rückdatierte und gelöschte Migrationen wählen den Rückweg-Wächter", () => {
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([name]) => name.startsWith("GIT_")));
  for (const name of Object.keys(inherited)) delete process.env[name];
  try {
    const root = repo({
      "tests/schema-rollback-guard.test.ts": "", "tests/unrelated.test.ts": "",
      "db/migrations/alt.sql": "SELECT 1;",
    });
    put(root, "db/migrations/20000101_neu.sql", "SELECT 1;");
    rmSync(join(root, "db/migrations/alt.sql"));
    for (const file of ["db/migrations/20000101_neu.sql", "db/migrations/alt.sql"]) {
      expect(selectTests(root, [file])).toEqual(["tests/schema-rollback-guard.test.ts"]);
    }
  } finally { Object.assign(process.env, inherited); }
});

test("Importe des immer geladenen Preloads betreffen jeden Test", () => {
  const root = repo({
    "src/reset.ts": "export const reset=()=>{}",
    "tests/preload-env.ts": "import { reset } from '../src/reset'; reset()",
    "tests/a.test.ts": "", "tests/b.test.ts": "",
  });
  expect(() => selectTests(root, ["src/reset.ts"], 1)).toThrow("Auswahl zu groß: 2");
});

test("Schnellprüfung führt Typprüfung und betroffenen Test wirklich aus und gibt Fehler weiter", async () => {
  const root = repo({
    "package.json": JSON.stringify({ scripts: { typecheck: "bun --no-env-file -e 'console.log(\"Typprüfung-Attrappe\")'" } }),
    "src/a.ts": "export const a=1", "tests/preload-env.ts": "",
    "tests/a.test.ts": "import { test, expect } from 'bun:test'; import { a } from '../src/a'; test('Wert', () => expect(a).toBe(1));",
  });
  put(root, "src/a.ts", "export const a=2");
  let output = "";
  const write = (chunk: string) => { output += chunk; };
  expect(await quickCheck(root, { write })).toBe(1);
  expect(output).toContain("(fail) Wert");
  put(root, "src/a.ts", "export const a=1; // geändert");
  expect(await quickCheck(root, { write })).toBe(0);
  expect(output).toContain("Schnellprüfung gesamt:");
});

test("Zeitgrenze zählt die Typprüfung mit und verhindert den anschließenden Testlauf", async () => {
  const root = repo({
    "package.json": JSON.stringify({ scripts: { typecheck: "bun --no-env-file -e 'await Bun.sleep(30000)'" } }),
    "src/a.ts": "export const a=1", "tests/preload-env.ts": "",
    "tests/a.test.ts": "import { a } from '../src/a'; console.log(a)",
  });
  put(root, "src/a.ts", "export const a=2");
  let output = "";
  expect(await quickCheck(root, { timeoutMs: 300, write: chunk => { output += chunk; } })).toBe(130);
  expect(output).toContain("Drei-Minuten-Grenze");
  expect(output).not.toContain("Bereich Betroffene Tests");
});
