import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { filesBelow, testFiles, TEST_FILE } from "../scripts/check-graph";
import { testAreas } from "../scripts/test-areas";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
function tree(files: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), "tybo-bereiche-")); dirs.push(root);
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true }); writeFileSync(join(root, file), content);
  }
  return root;
}

test("jede echte Testdatei gehört genau einem Bereich, einschließlich Voice-Bridge", () => {
  const root = join(import.meta.dir, "..");
  const expected = [...new Bun.Glob("tests/**/*").scanSync({ cwd: root }), ...new Bun.Glob("src/lib/voice-bridge/**/*").scanSync({ cwd: root })].filter(file => TEST_FILE.test(file)).sort();
  const actual = testAreas(root).flatMap(area => area.files).sort();
  expect(actual).toEqual(expected);
  expect(new Set(actual).size).toBe(actual.length);
  expect(actual).toContain("src/lib/voice-bridge/bridge.test.ts");
});

test("Bereiche fehlen dürfen; neue Test-Endungen und Unterordner gehen nicht verloren", () => {
  const root = tree({ "tests/web-a.test.ts": "", "tests/setup-a.test.js": "", "tests/core.spec.tsx": "", "tests/helper.ts": "", "src/lib/voice-bridge/bridge.test.ts": "" });
  expect(testAreas(root).map(area => area.name).sort()).toEqual(["kern", "setup", "web"]);
  mkdirSync(join(root, "tests/extra")); writeFileSync(join(root, "tests/extra/new_test.mts"), "");
  expect(testAreas(root).find(area => area.name === "ordner:extra")?.files).toEqual(["tests/extra/new_test.mts"]);
  rmSync(join(root, "tests/extra"), { recursive: true });
  expect(testFiles(root)).toHaveLength(4);
});

test("PostgreSQL-Nutzer bleiben über Importketten und Unterordner hinweg in einem Prozess", () => {
  const root = tree({
    "tests/pg-harness.ts": "export const pg = 1",
    "tests/help.ts": "#!/usr/bin/env -S bun --no-env-file\nexport { pg } from './pg-harness'",
    "tests/database.test.ts": "import { pg } from './help'; console.log(pg)",
    "tests/extra/schema.test.ts": "import { pg } from '../pg-harness'; console.log(pg)",
    "tests/plain.test.ts": "",
  });
  expect(testAreas(root).find(area => area.name === "postgres")?.files).toEqual(["tests/database.test.ts", "tests/extra/schema.test.ts"]);
  expect(filesBelow(root, "fehlt")).toEqual([]);
});
