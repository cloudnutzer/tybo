import { ImportGraph, testFiles } from "./check-graph";

export interface TestArea { name: string; files: string[] }

export function testAreas(root: string): TestArea[] {
  const files = testFiles(root);
  const graph = new ImportGraph(root);
  for (const file of files) graph.add(file);
  // Rollen gehören zum Cluster. Auch indirekte Nutzer des Harness bleiben zusammen.
  const postgres = graph.dependents(["tests/pg-harness.ts"]);
  const areas = new Map<string, string[]>();
  for (const file of files) {
    const nested = /^tests\/([^/]+)\//.exec(file)?.[1];
    const name = postgres.has(file) ? "postgres" : nested ? `ordner:${nested}`
      : file.startsWith("tests/web-") ? "web" : file.startsWith("tests/setup-") ? "setup" : "kern";
    if (!areas.has(name)) areas.set(name, []);
    areas.get(name)!.push(file);
  }
  // Die langen zusätzlichen Bereiche zuerst starten; maximal zwei Prozesse.
  return [...areas].map(([name, files]) => ({ name, files })).sort((a, b) =>
    Number(b.name.startsWith("ordner:")) - Number(a.name.startsWith("ordner:")) || b.files.length - a.files.length || a.name.localeCompare(b.name));
}
