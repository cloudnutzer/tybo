import { expect, test } from "bun:test";
import { distillSession } from "../src/lib/session-distill";
import { createRoutineFromSession } from "../src/lib/session-routine";
import { resumeMacTask } from "../src/lib/task-resume";
import { abortEngineCalls } from "../src/lib/engines/calls";
import { agySidepath } from "./agy-sidepath-fixture";
import { ag } from "./agy-fixture";
import { until } from "./codex-fixture";

for (const path of ["Destillat", "Routine", "Rückfrage"] as const) {
  for (const reason of ["interrupted", "print_timeout", "budget", "quota"] as const) {
    test(`${path}: ${reason} nach Start bleibt bei genau einem Motor, kein Aux-Ersatz`, async () => {
      const s = agySidepath("apiKey", true);
      try {
        const id = s.session.engineSessionId;
        s.fake.next(reason === "budget" ? { events: [ag.init(id),
          ag.step("[REMEMBER: Nicht übernehmen]", id, 1, "DONE", { output_tokens: 40_000 })], hang: true }
          : reason === "quota" ? { events: [ag.init(id)], exitCode: 1, stderr: 'AGY_ERROR:{"reason":"QUOTA_EXHAUSTED"}' }
          : { events: [ag.init(id), { event: "result", result: { conversation_id: id, status: "ERROR",
            response: "[REMEMBER: Nicht übernehmen]", finished_reason: reason } }], exitCode: 1 });
        if (path === "Destillat") await distillSession(s.session, s.distill);
        else if (path === "Routine") {
          const result = await createRoutineFromSession(s.session, "", { getEngine: s.getEngine, log: async () => {} });
          expect(result.isError).toBe(true);
        } else {
          const result = await resumeMacTask(s.task, "-100861", "Ja", { ...s.resume,
            // Bei Stop/Timeout/Kosten ist sogar die konfigurierte Übergabe verboten.
            getSettings: () => ({ engine: { backups: reason === "quota" ? [] : [{ engine: "codex" }] } }),
            readSwitchState: () => ({ version: 1, blocks: [], counters: [] }), noteStageRun: async () => {},
          }, "web", { originalPrompt: "Auftrag", question: "Weiter?", options: ["Ja"] });
          expect(result.status).toBe(reason === "interrupted" || reason === "budget" ? "aborted" : "done");
          if (result.status === "done") expect(result.result.isError).toBe(true);
        }
        expect(s.calls).toHaveLength(1);
        expect(s.fake.modelSpawns).toHaveLength(1);
        expect(s.calls[0].abortKey).toBe(path === "Rückfrage" ? "topic:-100861:17" : undefined);
        expect(s.rows("engine_runs")).toHaveLength(1);
        expect(s.sideEffects).toEqual({ aux: 0, intents: 0 });
      } finally { s.restore(); }
    });
  }
}

test("/stop beendet die laufende agy-Rückfrage ohne Übergabe", async () => {
  const s = agySidepath("apiKey", true);
  try {
    s.fake.next({ events: [ag.init(s.session.engineSessionId)], hang: true });
    const running = resumeMacTask(s.task, "-100861", "Ja", { ...s.resume,
      getSettings: () => ({ engine: { backups: [{ engine: "codex" }] } }),
      readSwitchState: () => ({ version: 1, blocks: [], counters: [] }), noteStageRun: async () => {},
    }, "web", { originalPrompt: "Auftrag", question: "Weiter?", options: ["Ja"] });
    await until(() => s.fake.modelSpawns.length === 1);
    abortEngineCalls("topic:-100861:17");
    expect(await running).toEqual({ status: "aborted" });
    expect(s.fake.modelSpawns).toHaveLength(1);
    expect(s.fake.signals).toContain("SIGINT");
  } finally { s.restore(); }
});

test("agy-Limit erlaubt genau eine M14-Übergabe mit Frage und Antwort", async () => {
  const s = agySidepath("apiKey", true);
  try {
    let transfers = 0;
    s.fake.next({ events: [ag.init(s.session.engineSessionId)], exitCode: 1, stderr: 'AGY_ERROR:{"reason":"QUOTA_EXHAUSTED"}' });
    const result = await resumeMacTask(s.task, "-100861", "Ja", { ...s.resume,
      getSettings: () => ({ engine: { backups: [{ engine: "codex" }] } }),
      readSwitchState: () => ({ version: 1, blocks: [], counters: [] }), noteStageRun: async () => {},
      handoverTurn: async opts => {
        transfers++;
        expect(opts.userMessage).toContain("Rückfrage: Weiter?");
        expect(opts.userMessage).toContain("Antwort des Nutzers: Ja");
        expect(opts.priorAttempts).toHaveLength(1);
        opts.onInfo?.({ engine: "codex", agent: "general", durationMs: 1 });
        return "Ersatzantwort";
      },
    }, "web", { originalPrompt: "Auftrag", question: "Weiter?", options: ["Ja"] });
    expect(result).toMatchObject({ status: "done", via: "handover", engine: "codex" });
    expect(s.fake.modelSpawns).toHaveLength(1);
    expect(transfers).toBe(1);
  } finally { s.restore(); }
});
