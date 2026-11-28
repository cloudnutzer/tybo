/** Ziel und Aufrufe vor dem Löschen eines Web-Gesprächs beenden (Issue #609). */
import { abortEngineCalls } from "../lib/engines";
import { blockExecutions, waitForExecutions } from "../lib/execution-context";
import { clearGoal } from "../lib/goal-engine";

export function createConversationDeleteGuard(deps = {
  block: blockExecutions,
  clearGoal: (key: string) => clearGoal(key),
  abort: abortEngineCalls,
  waitIdle: (key: string) => waitForExecutions(key, 5000),
}) {
  return async (key: string): Promise<() => void> => {
    const release = deps.block(key);
    try {
      await deps.clearGoal(key);
      deps.abort(key);
      // Kein später Session-Eintrag eines noch auslaufenden Aufrufs.
      if (!(await deps.waitIdle(key))) throw new Error("Aufruf noch nicht beendet");
      return release;
    } catch (error) {
      release();
      throw error;
    }
  };
}
