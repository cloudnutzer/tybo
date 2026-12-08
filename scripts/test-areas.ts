import { ImportGraph, testFiles } from "./check-graph";

export interface TestArea { name: string; files: string[] }

// Der große Kern startet sofort; wartezeitlastige Ablauftests vor den übrigen
// Sammelbereichen. Sonst würden Ein-Datei-Bereiche bis ans Laufende warten.
function priority(area: TestArea): number {
  return area.name === "kern" ? 2 : area.name.startsWith("ablauf:") ? 1 : 0;
}

export function testAreas(root: string): TestArea[] {
  const files = testFiles(root);
  const graph = new ImportGraph(root);
  for (const file of files) graph.add(file);
  // Rollen gehören zum Cluster. Auch indirekte Nutzer des Harness bleiben zusammen.
  const postgres = graph.dependents(["tests/pg-harness.ts"]);
  const areas = new Map<string, string[]>();
  for (const file of files) {
    const nested = /^tests\/([^/]+)\//.exec(file)?.[1];
    const flow = /-flow\.test\.[cm]?[jt]sx?$/.test(file);
    const name = postgres.has(file) ? "postgres" : flow ? `ablauf:${file}` : nested ? `ordner:${nested}`
      : file.startsWith("tests/web-") ? "web" : file.startsWith("tests/setup-") ? "setup" : "kern";
    if (!areas.has(name)) areas.set(name, []);
    areas.get(name)!.push(file);
  }
  // Vollständiger Umfang, unabhängig von geänderten Pfaden oder fehlenden Ordnern.
  return [...areas].map(([name, files]) => ({ name, files })).sort((a, b) =>
    priority(b) - priority(a) || b.files.length - a.files.length || a.name.localeCompare(b.name));
}
