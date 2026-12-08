import { expect, test } from "bun:test";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { checkFunctionBaselineAgainstBase, FUNCTION_BASELINE_FILE } from "./web-function-baseline";
import {
  checkFunctionLengths, compareFunctionBaselines, functionKey, measureFunctions, scanWebFunctions,
  type FunctionLength,
} from "./web-function-length-helper";

const ROOT = resolve(import.meta.dir, "..");
const BASELINE = join(ROOT, FUNCTION_BASELINE_FILE);

// Fester, am Commit db2f09f87ca433bf827590766a1d2174b5e1404e nachgemessener
// Erstbestand aus #607. Nicht aus der veränderlichen JSON-Liste ableiten.
const ORIGINAL: FunctionLength[] = [
  ["bot-call.ts", "createBotCall", 488],
  ["bot-commands.ts", "createBotCommands", 445],
  ["bot-commands.ts", "createBotCommands/run", 420],
  ["bot-telegram.ts", "createTelegramLiveFeed", 326],
  ["bot-turn.ts", "createTelegramChat", 408],
  ["bot-turn.ts", "createTelegramChat/runTurn", 337],
  ["bot-voice-agent-session.ts", "createVoiceAgentSessions", 429],
  ["demo-voice-agent-wizard.ts", "createDemoVoiceAgentWizard", 405],
  ["public/app.js", "init", 6185],
  ["public/call.js", "createCallMode", 1374],
  ["public/push.js", "createPushSettings", 535],
  ["public/settings.js", "createSettingsView", 5403],
  ["public/speech-worklet.js", "createCallVad", 498],
  ["public/speech.js", "createSpeechMode", 1179],
  ["public/sprachagent-wizard.js", "startVoiceAgentWizard", 1692],
  ["public/sprachagent.js", "createVoiceAgentCall", 528],
  ["public/sprachagenten.js", "startVoiceAgentsPage", 406],
  ["public/voice-clone.js", "createVoiceCloneSettings", 525],
  ["server.ts", "createWebServer", 2475],
  ["server.ts", "createWebServer/conversationRoutes", 350],
  ["topics.ts", "createTopicManager", 351],
].map(([file, name, lines]) => ({ file: `src/web/${file}`, kind: "FunctionDeclaration", name: String(name), lines: Number(lines) }));

function declaration(lines: number, name = "example"): string {
  return [`function ${name}() {`, ...Array<string>(lines - 2).fill("  // Eine gezählte Zeile."), "}"].join("\n");
}

function measure(text: string): FunctionLength[] {
  return measureFunctions("src/web/example.ts", text);
}

test("Web-Funktionen halten 300 Zeilen oder den exakten, nur sinkenden Altbestand ein", async () => {
  const baseline: FunctionLength[] = JSON.parse(await readFile(BASELINE, "utf8"));
  expect(Array.isArray(baseline)).toBe(true);
  for (const entry of baseline) {
    expect(Object.keys(entry).sort()).toEqual(["file", "kind", "lines", "name"]);
    expect(typeof entry.file).toBe("string");
    expect(typeof entry.kind).toBe("string");
    expect(typeof entry.name).toBe("string");
  }
  expect(compareFunctionBaselines(ORIGINAL, baseline)).toEqual([]);
  expect(checkFunctionLengths(await scanWebFunctions(ROOT), baseline)).toEqual([]);
});

test("Ausnahmen wachsen auch gegenüber dem Merge-Base des PR-Basis-Branches nicht", async () => {
  const baseline: FunctionLength[] = JSON.parse(await readFile(BASELINE, "utf8"));
  const result = checkFunctionBaselineAgainstBase(ROOT, baseline);
  if (result.status === "skipped") {
    console.log(`Funktionslängen: Basisprüfung übersprungen: ${result.reason}`);
    return;
  }
  console.log(`Funktionslängen: Basis ${result.baseRef}, Merge-Base ${result.mergeBase}, ${result.errors.length} Fehler`);
  expect(result.errors).toEqual([]);
});

test("300 Zeilen sind erlaubt, 301 ohne Ausnahme abgelehnt", () => {
  expect(measure(declaration(300))[0]?.lines).toBe(300);
  expect(checkFunctionLengths(measure(declaration(300)), [])).toEqual([]);
  expect(checkFunctionLengths(measure(declaration(301)), [])).toHaveLength(1);
});

test("Kopf, Leerzeilen, Kommentare und eingebettete Funktionen zählen, vorangestelltes JSDoc nicht", () => {
  const functions = measure("/** Außerhalb.\n * Dokumentation.\n */\nexport async function outer(\n  value: number,\n) {\n\n  // Innen.\n  const inner = () => {\n    return value;\n  };\n}\n\n");
  expect(functions).toEqual([
    { file: "src/web/example.ts", kind: "FunctionDeclaration", name: "outer", lines: 9 },
    { file: "src/web/example.ts", kind: "ArrowFunction", name: "outer/inner", lines: 3 },
  ]);
});

test("eingebettete Pfeilfunktion, Methode und IIFE werden einzeln auf Überlänge geprüft", () => {
  const body = Array<string>(299).fill("// Innen.").join("\n");
  for (const source of [
    `function outer() {\nconst inner = () => {\n${body}\n};\n}`,
    `function outer() {\nconst object = { method() {\n${body}\n} };\n}`,
    `(function () {\n${body}\n})();`,
    `(() => {\n${body}\n})();`,
  ]) {
    const functions = measure(source);
    expect(functions.some(entry => entry.lines === 301)).toBe(true);
    expect(checkFunctionLengths(functions, []).length).toBeGreaterThan(0);
  }
  expect(measure(`function outer() { const object = { method() {} }; }`).map(entry => entry.name))
    .toEqual(["outer", "outer/object/method"]);
});

test("alle implementierten Funktionsarten zählen, Signaturen und Klassen als Ganzes nicht", () => {
  const functions = measure(`
    declare function signature(): void;
    function overloaded(value: string): void;
    function overloaded(value: number): void;
    function overloaded(value: string | number) {}
    async function* generator() {}
    const expression = async function* () {};
    const arrow = async () => 1;
    abstract class Example {
      abstract signature(): void;
      constructor() {}
      async *method() {}
      get value() { return 1; }
      set value(next: number) {}
    }
  `);
  expect(functions.map(entry => entry.kind)).toEqual([
    "FunctionDeclaration", "FunctionDeclaration", "FunctionExpression", "ArrowFunction",
    "Constructor", "MethodDeclaration", "GetAccessor", "SetAccessor",
  ]);
  expect(functions.map(entry => entry.name)).toEqual([
    "overloaded", "generator", "expression", "arrow", "Example/constructor",
    "Example/method", "Example/get%20value", "Example/set%20value",
  ]);
});

test("anonyme und doppelte Namen sind eindeutig und unabhängig von Quellzeilen", () => {
  const source = `
    function outer() {
      [1].map(() => 1);
      [1].map(() => 2);
      (function () {})();
      (() => {})();
      { function same() {} }
      { function same() {} }
      const object = { "a/b"() {}, a() { function b() {} } };
    }
  `;
  const functions = measure(source);
  const keys = functions.map(functionKey);
  expect(new Set(keys).size).toBe(keys.length);
  expect(functions.map(entry => entry.name)).toContain("outer/@ArrowFunction#1");
  expect(functions.map(entry => entry.name)).toContain("outer/@ArrowFunction#3");
  expect(functions.map(entry => entry.name)).toContain("outer/@FunctionExpression#1");
  expect(functions.map(entry => entry.name)).toContain("outer/same#2");
  expect(measure(source.replaceAll("\n", "\n\n// Abstand.\n")).map(functionKey)).toEqual(keys);
});

test("rekursiv nur TS/JS unter src/web, public/vendor bleibt ausgenommen", async () => {
  const root = await mkdtemp(join(tmpdir(), "web-function-length-"));
  try {
    const sources = [
      "src/web/nested/long.ts", "src/web/public/long.js", "src/web/public/vendor/library.js",
      "src/web/public/vendor/nested/library.ts", "src/web/vendor/long.ts", "src/elsewhere/long.ts",
      "src/web/public/vendor-like/long.js", "src/web/ignored.txt",
    ];
    for (const file of sources) {
      await mkdir(join(root, file, ".."), { recursive: true });
      await writeFile(join(root, file), declaration(301));
    }
    const functions = await scanWebFunctions(root);
    expect(functions.map(entry => entry.file).sort()).toEqual([
      "src/web/nested/long.ts", "src/web/public/long.js", "src/web/public/vendor-like/long.js", "src/web/vendor/long.ts",
    ]);
    expect(checkFunctionLengths(functions, [])).toHaveLength(4);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Bestand muss exakt sein, verkürzte und entfernte Funktionen erzwingen Pflege", () => {
  const baseline = measure(declaration(305));
  expect(checkFunctionLengths(baseline, baseline)).toEqual([]);
  expect(checkFunctionLengths(measure(declaration(304)), baseline)).toHaveLength(1);
  expect(checkFunctionLengths(measure(declaration(306)), baseline)).toHaveLength(1);
  expect(checkFunctionLengths(measure(declaration(300)), baseline)).toHaveLength(1);
  expect(checkFunctionLengths([], baseline)).toHaveLength(1);
  expect(checkFunctionLengths(baseline, [...baseline, ...baseline])).toHaveLength(1);
  expect(checkFunctionLengths(measure(declaration(300)), measure(declaration(300))).length).toBeGreaterThan(0);
});

test("Ausnahmen dürfen nur sinken oder entfallen, nicht wachsen oder umziehen", () => {
  const previous = measure(declaration(305));
  expect(compareFunctionBaselines(previous, measure(declaration(304)))).toEqual([]);
  expect(compareFunctionBaselines(previous, [])).toEqual([]);
  expect(compareFunctionBaselines(previous, measure(declaration(306)))).toHaveLength(1);
  expect(compareFunctionBaselines(previous, measure(declaration(305)))).toEqual([]);
  expect(compareFunctionBaselines(previous, measure(declaration(305, "newFunction")))).toHaveLength(1);
  expect(compareFunctionBaselines(previous, previous.map(entry => ({ ...entry, file: "src/web/moved.ts" })))).toHaveLength(1);
  expect(compareFunctionBaselines(previous, previous.map(entry => ({ ...entry, kind: "ArrowFunction" })))).toHaveLength(1);
});
