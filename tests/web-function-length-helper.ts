import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import ts from "typescript";

export interface FunctionLength {
  file: string;
  kind: string;
  name: string;
  lines: number;
}

export const FUNCTION_LINE_LIMIT = 300;

type ImplementedFunction = ts.FunctionDeclaration | ts.FunctionExpression | ts.ArrowFunction
  | ts.MethodDeclaration | ts.ConstructorDeclaration | ts.GetAccessorDeclaration | ts.SetAccessorDeclaration;

function isImplementedFunction(node: ts.Node): node is ImplementedFunction {
  return (ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node)
    || ts.isMethodDeclaration(node) || ts.isConstructorDeclaration(node)
    || ts.isGetAccessorDeclaration(node) || ts.isSetAccessorDeclaration(node)) && !!node.body;
}

/** Namen aus Bindungen bleiben auch nach eingefügten Kommentaren und Leerzeilen gleich. */
function boundName(node: ts.Node, source: ts.SourceFile): string | undefined {
  let value = node;
  while (ts.isParenthesizedExpression(value.parent) || ts.isAsExpression(value.parent)
    || ts.isSatisfiesExpression(value.parent) || ts.isNonNullExpression(value.parent)) value = value.parent;
  const parent = value.parent;
  if ((ts.isVariableDeclaration(parent) || ts.isPropertyAssignment(parent)
    || ts.isPropertyDeclaration(parent)) && parent.initializer === value) return parent.name.getText(source);
  if (ts.isBinaryExpression(parent) && parent.right === value
    && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken) return parent.left.getText(source);
  return undefined;
}

function lexicalName(node: ts.Node, source: ts.SourceFile): string | undefined {
  if (ts.isConstructorDeclaration(node)) return "constructor";
  if (ts.isGetAccessorDeclaration(node)) return `get ${node.name.getText(source)}`;
  if (ts.isSetAccessorDeclaration(node)) return `set ${node.name.getText(source)}`;
  if ((ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isMethodDeclaration(node)
    || ts.isClassDeclaration(node) || ts.isClassExpression(node)) && node.name) return node.name.getText(source);
  return boundName(node, source);
}

/**
 * Lexikalische Pfade enthalten Funktionen sowie Klassen-/Objektbesitzer.
 * Anonyme Knoten heißen @<SyntaxKind>#<Nummer>, doppelte Namen <Name>#<Nummer>.
 * Die Nummer zählt je Name im Elternknoten, nie nach Quellzeile. Namen werden
 * pro Segment kodiert, damit etwa eine benannte Eigenschaft mit / nicht kollidiert.
 */
export function measureFunctions(file: string, text: string): FunctionLength[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true,
    file.endsWith(".js") ? ts.ScriptKind.JS : ts.ScriptKind.TS);
  const result: FunctionLength[] = [];

  function visit(node: ts.Node, parentName: string, siblings: Map<string, number>): void {
    const implemented = isImplementedFunction(node);
    const owner = ts.isClassDeclaration(node) || ts.isClassExpression(node) || ts.isObjectLiteralExpression(node);
    let name = parentName;
    let children = siblings;
    if (implemented || owner) {
      const raw = lexicalName(node, source);
      const base = raw === undefined ? `@${ts.SyntaxKind[node.kind]}` : encodeURIComponent(raw);
      const ordinal = (siblings.get(base) ?? 0) + 1;
      siblings.set(base, ordinal);
      const segment = raw === undefined || ordinal > 1 ? `${base}#${ordinal}` : base;
      name = parentName ? `${parentName}/${segment}` : segment;
      children = new Map();
    }
    if (implemented) {
      const first = source.getLineAndCharacterOfPosition(node.getStart(source)).line;
      const last = source.getLineAndCharacterOfPosition(node.end - 1).line;
      result.push({ file, kind: ts.SyntaxKind[node.kind], name, lines: last - first + 1 });
    }
    ts.forEachChild(node, child => visit(child, name, children));
  }

  visit(source, "", new Map());
  return result;
}

/** Liest Quelltext, führt ihn aber nie aus und folgt keinen symbolischen Links. */
export async function scanWebFunctions(root: string): Promise<FunctionLength[]> {
  const result: FunctionLength[] = [];
  async function visit(directory: string): Promise<void> {
    if (directory === "src/web/public/vendor") return;
    const entries = await readdir(join(root, directory), { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name, "en"));
    for (const entry of entries) {
      const file = `${directory}/${entry.name}`;
      if (entry.isDirectory()) await visit(file);
      else if (entry.isFile() && (file.endsWith(".ts") || file.endsWith(".js"))) {
        result.push(...measureFunctions(file, await readFile(join(root, file), "utf8")));
      }
    }
  }
  await visit("src/web");
  return result;
}

export function functionKey(entry: FunctionLength): string {
  return JSON.stringify([entry.file, entry.kind, entry.name]);
}

/** Exakte Werte erzwingen auch das Senken und Entfernen überholter Ausnahmen. */
export function checkFunctionLengths(measured: FunctionLength[], exceptions: FunctionLength[]): string[] {
  const errors: string[] = [];
  const remaining = new Map<string, FunctionLength>();
  for (const entry of exceptions) {
    const key = functionKey(entry);
    if (remaining.has(key)) errors.push(`${key}: doppelte Ausnahme`);
    if (!Number.isInteger(entry.lines) || entry.lines <= FUNCTION_LINE_LIMIT) errors.push(`${key}: Ausnahme entfernen`);
    remaining.set(key, entry);
  }
  const seen = new Set<string>();
  for (const entry of measured) {
    const key = functionKey(entry);
    if (seen.has(key)) errors.push(`${key}: uneindeutiger Funktionsname`);
    seen.add(key);
    const exception = remaining.get(key);
    remaining.delete(key);
    if (exception) {
      if (entry.lines <= FUNCTION_LINE_LIMIT) errors.push(`${key}: Ausnahme entfernen`);
      else if (entry.lines !== exception.lines) errors.push(`${key}: gemessen ${entry.lines}, Bestand ${exception.lines}`);
    } else if (entry.lines > FUNCTION_LINE_LIMIT) errors.push(`${key}: ${entry.lines} > ${FUNCTION_LINE_LIMIT}`);
  }
  for (const key of remaining.keys()) errors.push(`${key}: entfernte Funktion, Ausnahme entfernen`);
  return errors;
}

/** Der feste Erstbestand darf ebenso wenig wachsen wie der Stand des Vorgängers. */
export function compareFunctionBaselines(previous: FunctionLength[], current: FunctionLength[]): string[] {
  const limits = new Map(previous.map(entry => [functionKey(entry), entry.lines]));
  return current.flatMap(entry => {
    const key = functionKey(entry);
    const limit = limits.get(key);
    if (limit === undefined) return [`${key}: neue Ausnahme`];
    return entry.lines > limit ? [`${key}: Bestand von ${limit} auf ${entry.lines} erhöht`] : [];
  });
}
