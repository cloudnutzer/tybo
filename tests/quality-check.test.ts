import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "typescript";
import { compareCounts, countDirectives, directiveCounts, readExceptions } from "../scripts/check-exceptions";
import { checkBrowserTypes, checkLint, checkTypes, createCheckProgram, qualityCheck } from "../scripts/check-quality";

const ROOT = join(import.meta.dir, "..");
const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "tybo-quality-")); dirs.push(root);
  mkdirSync(join(root, "tests"));
  writeFileSync(join(root, "tsconfig.tests.json"), JSON.stringify({ compilerOptions: {
    strict: true, noEmit: true, types: [], lib: ["ES2022"], target: "ES2022", module: "ES2022", moduleResolution: "bundler", skipLibCheck: true,
  }, include: ["src/**/*.ts", "tests/**/*.ts"] }));
  writeFileSync(join(root, "quality-exceptions.json"), JSON.stringify({ version: 1, initial: { types: 0, lint: 0, directives: 0 }, files: {} }));
  writeFileSync(join(root, "tests/contract.ts"), "export const double = (value: number): number => value * 2;");
  return root;
}

test("falsche Signatur in einem neuen Test macht die echte Prüf-Funktion rot", async () => {
  const root = fixture();
  writeFileSync(join(root, "tests/call.test.ts"), "import { double } from './contract'; double(2);");
  expect(await qualityCheck(root, ["--tests"])).toBe(0);
  writeFileSync(join(root, "tests/call.test.ts"), readFileSync(join(ROOT, "tests/fixtures/quality/wrong-signature.ts.txt")));
  expect(await qualityCheck(root, ["--tests"])).toBe(1);
  expect(checkTypes(root, createCheckProgram(root, "tsconfig.tests.json"), {}).join("\n")).toContain("TS2345");
});

test("Tests bleiben strikt, einschließlich Fixtures und Preload, ohne Änderungen an Deploy-typecheck", () => {
  const path = join(ROOT, "tsconfig.tests.json");
  const config = ts.getParsedCommandLineOfConfigFile(path, {}, { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => { throw new Error("Konfiguration ungültig"); } })!;
  expect(config.options.strict).toBe(true);
  expect(config.options.allowImportingTsExtensions).toBe(true);
  for (const file of ["tests/preload-env.ts", "tests/quality-check.test.ts", "src/bot.ts"]) expect(config.fileNames).toContain(join(ROOT, file));
  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  expect(pkg.scripts.typecheck).toBe("tsc --noEmit --pretty false");
  expect(pkg.scripts["typecheck:tests"]).toContain("scripts/check-quality.ts --tests");
});

test("neue Fehler, neue Fehlercodes und behobene Ausnahmen verlangen eine Änderung", () => {
  const known = { "tests/old.ts": { types: { TS2345: 1 } } };
  expect(compareCounts({ "tests/old.ts": { TS2345: 1 } }, known, "types")).toEqual([]);
  expect(compareCounts({ "tests/old.ts": { TS2345: 2 } }, known, "types")).toHaveLength(1);
  expect(compareCounts({ "tests/new.ts": { TS2345: 1 } }, known, "types")).toHaveLength(2);
  expect(compareCounts({ "tests/old.ts": { TS2322: 1 } }, known, "types")).toHaveLength(2);
  expect(compareCounts({}, known, "types")).toHaveLength(1);
});

test("Konfigurationsfehler werden nicht zu einem grünen leeren Programm", () => {
  const root = fixture();
  writeFileSync(join(root, "tsconfig.tests.json"), '{ "compilerOptions": { "strict": "falsch" } }');
  expect(() => createCheckProgram(root, "tsconfig.tests.json")).toThrow();
});

test("ohne optionale Ergänzungen bleibt der öffentliche Export prüfbar", () => {
  const root = fixture();
  expect(readExceptions(root)).toEqual({});
  writeFileSync(join(root, "quality-exceptions.json"), JSON.stringify({ version: 1, files: { "src/product.ts": { types: { TS2322: 1 } } } }));
  mkdirSync(join(root, "src")); writeFileSync(join(root, "src/product.ts"), "");
  expect(() => readExceptions(root)).toThrow("Produkt-Typfehler");
});

test("Ausnahme-Kommentare zählen, Beispieltexte in Strings nicht", () => {
  const text = [
    '// @ts-expect-error: bewusst ungültige Eingabe', 'const a: number = "x";',
    '// @ts-ignore: Altbestand', 'const b: number = "x";',
    '/* eslint-disable-next-line no-empty */', 'try {} catch {}',
    'const example = `// @ts-nocheck`;',
  ].join("\n");
  expect(directiveCounts("example.ts", text)).toEqual({ "@ts-expect-error": 1, "@ts-ignore": 1, "eslint-disable-next-line": 1 });
  expect(directiveCounts("example.ts", '/// @ts-ignore\nconst x = 1;\n/*\n * @ts-expect-error */\nconst y = 2;')).toEqual({ "@ts-ignore": 1, "@ts-expect-error": 1 });
  expect(directiveCounts("example.ts", '/* eslint-disable\n no-empty */\nconst z = 1;')).toEqual({ "eslint-disable": 1 });
  const root = fixture(); mkdirSync(join(root, "types"));
  writeFileSync(join(root, "types/browser.d.ts"), "// @ts-ignore\ndeclare const value: MissingType;");
  expect(countDirectives(root)).toEqual({ "types/browser.d.ts": { "@ts-ignore": 1 } });
});

test("echter typbewusster Linter lehnt void wirft() ab, catch behandelt den Fehler", async () => {
  const root = fixture();
  mkdirSync(join(root, "src/web/public"), { recursive: true });
  writeFileSync(join(root, "src/web/public/probe.js"), "// @ts-check\nMath.abs(1);");
  const config = JSON.parse(readFileSync(join(root, "tsconfig.tests.json"), "utf8"));
  config.include = ["src/**/*.ts"];
  writeFileSync(join(root, "tsconfig.json"), JSON.stringify(config));
  writeFileSync(join(root, "tsconfig.browser.json"), JSON.stringify({
    compilerOptions: { ...config.compilerOptions, allowJs: true, checkJs: true }, include: ["src/web/public/*.js"],
  }));
  const file = join(root, "src/promise.ts");
  const source = readFileSync(join(ROOT, "tests/fixtures/quality/floating-promise.ts.txt"), "utf8");
  writeFileSync(file, source);
  const errors = await checkLint(root, createCheckProgram(root, "tsconfig.tests.json"), [file], {});
  expect(errors.join("\n")).toContain("@typescript-eslint/no-floating-promises");
  expect(await qualityCheck(root)).toBe(1);
  writeFileSync(file, source.replace("void wirft();", 'void wirft().catch(() => { /* Im Test erwarteter Fehler. */ });'));
  expect(await checkLint(root, createCheckProgram(root, "tsconfig.tests.json"), [file], {})).toEqual([]);
  expect(await qualityCheck(root)).toBe(0);
});

test("ungenutzte Variablen und leerer catch scheitern, Kommentar im catch genügt", async () => {
  const root = fixture(); mkdirSync(join(root, "src"));
  const file = join(root, "src/empty.ts");
  writeFileSync(file, 'export function example() { const forgotten = 1; try { JSON.parse("x"); } catch {} }');
  const errors = await checkLint(root, createCheckProgram(root, "tsconfig.tests.json"), [file], {});
  expect(errors.join("\n")).toContain("@typescript-eslint/no-unused-vars");
  expect(errors.join("\n")).toContain("no-empty");
  writeFileSync(file, 'export function example() { try { JSON.parse("x"); } catch { /* Ungültiges JSON ist hier erwartet. */ } }');
  expect(await checkLint(root, createCheckProgram(root, "tsconfig.tests.json"), [file], {})).toEqual([]);
});

test("vollständiger Check prüft Typen und Linter vor den Laufzeit-Tests", () => {
  const { scripts } = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  expect(scripts.check).toBe("bun run check:quality && bun run test");
  expect(scripts["check:quality"]).toBe("bun --no-env-file scripts/check-quality.ts");
  expect(scripts["check:lint"]).toContain("--lint");
});

function browserFixture() {
  const root = fixture();
  mkdirSync(join(root, "src/web/public"), { recursive: true });
  writeFileSync(join(root, "tsconfig.browser.json"), JSON.stringify({
    extends: join(ROOT, "tsconfig.browser.json"),
    include: ["src/web/public/**/*.js", join(ROOT, "types/browser.d.ts")], exclude: [],
  }));
  const file = join(root, "src/web/public/theme.js");
  const source = readFileSync(join(ROOT, "src/web/public/theme.js"), "utf8");
  writeFileSync(file, source);
  return { root, file, source };
}

test("Typfehler in einer Kopie des echten theme.js macht den Browser-Prüfpfad rot", async () => {
  const { root, file, source } = browserFixture();
  expect(await qualityCheck(root, ["--browser"])).toBe(0);
  writeFileSync(file, source + "\n" + readFileSync(join(ROOT, "tests/fixtures/quality/browser-error.js.txt"), "utf8"));
  const errors = checkBrowserTypes(root, createCheckProgram(root, "tsconfig.browser.json"), {});
  expect(errors.join("\n")).toContain("TS2322");
  expect(await qualityCheck(root, ["--browser"])).toBe(1);
});

test("Browser kennt DOM und Brand, aber weder Bun noch process", () => {
  const { root, file, source } = browserFixture();
  writeFileSync(file, source + '\nconsole.log(document.title, window.TYBO_BRAND.name);\nBun.file("x"); process.exit(0);');
  const errors = checkBrowserTypes(root, createCheckProgram(root, "tsconfig.browser.json"), {}).join("\n");
  expect(errors).toContain("Cannot find name 'Bun'");
  expect(errors).toContain("Cannot find name 'process'");
  expect(errors).not.toContain("Cannot find name 'document'");
  expect(errors).not.toContain("TYBO_BRAND");
});

test("neue Browser-Dateien und neue Ausschlüsse können die Prüfung nicht still umgehen", () => {
  const { root, file, source } = browserFixture();
  writeFileSync(file, source.replace("// @ts-check\n", ""));
  expect(checkBrowserTypes(root, createCheckProgram(root, "tsconfig.browser.json"), {}).join("\n")).toContain("ersten Zeile");
  writeFileSync(file, source);
  const config = JSON.parse(readFileSync(join(root, "tsconfig.browser.json"), "utf8"));
  config.exclude = ["src/web/public/theme.js"];
  writeFileSync(join(root, "tsconfig.browser.json"), JSON.stringify(config));
  expect(checkBrowserTypes(root, createCheckProgram(root, "tsconfig.browser.json"), {}).join("\n")).toContain("browser/excluded: 1 statt 0");
});

test("JavaScript-Linter prüft lokale Variablen, globale Funktionen klassischer Skripte bleiben erlaubt", async () => {
  const { root, file } = browserFixture();
  writeFileSync(file, '// @ts-check\nfunction otherScriptUsesThis() { const forgotten = 1; }');
  const errors = await checkLint(root, createCheckProgram(root, "tsconfig.browser.json"), [file], {});
  expect(errors.join("\n")).toContain("forgotten");
  expect(errors.join("\n")).not.toContain("otherScriptUsesThis' is defined");
});
