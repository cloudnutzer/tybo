import { expect, test } from "bun:test";
import { distillSession } from "../src/lib/session-distill";
import { createRoutineFromSession } from "../src/lib/session-routine";
import { resumeMacTask } from "../src/lib/task-resume";
import { agyAccessForStatus } from "../src/lib/engines/agy";
import { currentAgyUsageBinding } from "../src/lib/engines/agy-auth";
import { installAgyUsageTriggers } from "../src/lib/engines/agy-usage-hooks";
import { createAgyUsageService } from "../src/lib/engines/agy-usage-service";
import { agySidepath } from "./agy-sidepath-fixture";
import { ag, type AgySpawnOptions } from "./agy-fixture";

const origins = { Destillat: "aux", Routine: "routine", Rückfrage: "task-resume" };
type Path = keyof typeof origins;
async function run(path: Path, s: ReturnType<typeof agySidepath>) {
  if (path === "Destillat") return distillSession(s.session, s.distill);
  if (path === "Routine") return createRoutineFromSession(s.session, "", { getEngine: s.getEngine, log: async () => {} });
  return resumeMacTask(s.task, "-100861", "Ja", s.resume);
}

for (const path of Object.keys(origins) as Path[]) {
  for (const mode of ["apiKey", "account"] as const) test(`${path}: ${mode} bucht einen tatsächlichen Aufruf genau einmal, nur apiKey reserviert`, async () => {
    const s = agySidepath(mode, mode === "apiKey");
    try {
      const spawn = s.fake.runtime.spawn;
      s.fake.runtime.spawn = ((options: AgySpawnOptions) => {
        if (options.cmd.includes("--version")) return spawn(options);
        expect(s.rows("costs")).toMatchObject(mode === "apiKey" ? [{ provider: "agy", reserved: 0.5, spent: 0 }] : []);
        // Eine Änderung während des Laufs darf seine Kosten nicht umetikettieren.
        process.env.AGY_AUTH = mode === "apiKey" ? "account" : "apiKey";
        return spawn(options);
      }) as typeof spawn;
      s.reply(); await run(path, s);
      expect(s.fake.modelSpawns).toHaveLength(1);
      if (mode === "apiKey") expect(s.fake.command()).toContain("--input-format");
      expect(s.rows("engine_runs")).toMatchObject([{ engine: "agy", origin: origins[path], auth_mode: mode,
        billing_kind: mode === "apiKey" ? "usage" : "subscription", input_tokens: 100, output_tokens: 10,
        cost_usd: mode === "apiKey" ? 0.00045 : null }]);
      expect(s.rows("engine_runs")).toHaveLength(1);
      expect(s.rows("costs")).toMatchObject(mode === "apiKey" ? [{ provider: "agy", reserved: 0, spent: 0.00045 }] : []);
      expect(s.rows("costs")).toHaveLength(mode === "apiKey" ? 1 : 0);
    } finally { s.restore(); }
  });

  test(`${path}: Budget wird nach Vorprüfung knapp, zentrale Ablehnung zählt keinen Lauf und startet keine Messung`, async () => {
    const s = agySidepath("apiKey", true);
    let measurements = 0;
    const uninstall = installAgyUsageTriggers({ afterTurn: () => { measurements++; }, activate() {} });
    try {
      const prepare = s.fake.runtime.adapter!.prepare;
      s.fake.runtime.adapter!.prepare = async (request, env) => {
        const launch = await prepare(request, env);
        // Das globale Limit ist schon eingefroren; eine konkurrierende Reserve füllt es.
        const { holdAgyDailyBudget } = await import("../src/lib/daily-budget");
        holdAgyDailyBudget({ globalUsd: 8, dailyUsd: 8, runUsd: 8 });
        return launch;
      };
      await run(path, s);
      expect(s.calls).toHaveLength(1);
      expect(s.fake.modelSpawns).toHaveLength(0);
      expect(s.rows("engine_runs")).toEqual([]);
      expect(s.rows("costs")).toHaveLength(1);
      expect(measurements).toBe(0);
    } finally { uninstall(); s.restore(); }
  });

  test(`${path}: Kontosperre nach Start bucht einmal und löst keine Nachmessung aus`, async () => {
    const s = agySidepath("account");
    let measurements = 0;
    const queued: (() => Promise<void>)[] = [];
    const service = createAgyUsageService({ agyBinding: () => currentAgyUsageBinding(),
      canStart: () => agyAccessForStatus().access.state === "available", shutdown: () => false,
      call: async () => { measurements++; throw new Error("Kein Messprozess während Kontosperre"); },
      defer: fn => { queued.push(fn); return () => {}; } });
    const uninstall = installAgyUsageTriggers(service);
    try {
      s.fake.next({ events: [ag.init(s.session.engineSessionId)], exitCode: 1,
        stderr: 'AGY_ERROR:{"tybo_synthetic_access":{"version":1,"state":"account_blocked"}}' });
      await run(path, s);
      for (const fn of queued) await fn();
      expect(s.fake.modelSpawns).toHaveLength(1);
      expect(s.rows("engine_runs")).toHaveLength(1);
      expect(s.rows("costs")).toEqual([]);
      expect(measurements).toBe(0);
      await run(path, s);
      expect(s.fake.modelSpawns).toHaveLength(1);
      expect(s.rows("engine_runs")).toHaveLength(1);
    } finally { uninstall(); s.restore(); }
  });
}
