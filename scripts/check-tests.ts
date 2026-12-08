import { repositoryRoot } from "./check-graph";
import { MAX_PROCESSES, processSignals, runProcesses, TEST_FLAGS } from "./check-processes";
import { testAreas } from "./test-areas";

if (import.meta.main) {
  const signals = processSignals();
  try {
    const root = repositoryRoot();
    const areas = testAreas(root);
    console.log(`Voller Testlauf: ${areas.reduce((n, area) => n + area.files.length, 0)} Dateien in ${areas.length} Bereichen, höchstens ${MAX_PROCESSES} Prozesse.`);
    process.exitCode = await runProcesses(areas.map(area => ({
      name: area.name, command: [process.execPath, ...TEST_FLAGS, ...area.files.map(file => `./${file}`)],
    })), { cwd: root, signal: signals.signal });
  } catch (error) {
    console.error(`Testlauf gescheitert: ${error instanceof Error ? error.message : error}`);
    process.exitCode = 1;
  } finally { signals.close(); }
}
