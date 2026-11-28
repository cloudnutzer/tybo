import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { compareCounts, countDirectives, readExceptions, type Category, type ExceptionFile } from "../scripts/check-exceptions";

const ROOT = join(import.meta.dir, "..");

test("Ausnahme-Kommentare stimmen exakt mit der Liste überein", () => {
  expect(compareCounts(countDirectives(ROOT), readExceptions(ROOT), "directives")).toEqual([]);
});

test("Zahlen je Kategorie sind höchstens der Erstbestand, zusammen strikt kleiner", () => {
  const paths = ["quality-exceptions.json", ...new Bun.Glob("scripts/*/quality-exceptions.json").scanSync({ cwd: ROOT })];
  let initial = 0, current = 0;
  for (const path of paths) {
    const data: ExceptionFile = JSON.parse(readFileSync(join(ROOT, path), "utf8"));
    for (const category of ["types", "lint", "directives", "browser"] satisfies Category[]) {
      const count = Object.values(data.files).reduce((sum, entry) => sum + Object.values(entry[category] ?? {}).reduce((a, b) => a + b, 0), 0);
      expect({ path, category, withinBaseline: count <= data.initial[category] }).toEqual({ path, category, withinBaseline: true });
      initial += data.initial[category]; current += count;
    }
  }
  expect(current).toBeLessThan(initial);
});
