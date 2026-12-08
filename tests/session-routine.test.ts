import { expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createRoutineFromSession } from "../src/lib/session-routine";
import { currentAgyUsageBinding } from "../src/lib/engines/agy-auth";
import { AGY_ERROR_TEXT } from "../src/lib/engines/agy-errors";
import { holdAgyDailyBudget } from "../src/lib/daily-budget";
import { agySidepath } from "./agy-sidepath-fixture";
import { ag } from "./agy-fixture";

test("/routine mit agy-account und leerem Dollarbudget: genau ein erfolgreicher Spawn", async () => {
  const s = agySidepath("account");
  try {
    process.env.DAILY_API_BUDGET = "0"; s.reply("Routine erstellt");
    expect(await createRoutineFromSession(s.session, "", { getEngine: s.getEngine, log: async () => {} })).toMatchObject({ isError: false });
    expect(s.fake.modelSpawns).toHaveLength(1);
    expect(s.calls[0]).toMatchObject({ model: s.session.model, resumeSessionId: s.session.engineSessionId, resumeSessionBinding: s.session.sessionBinding });
    expect(s.rows("costs")).toEqual([]);
  } finally { s.restore(); }
});

for (const reason of ["budget_exhausted", "budget_unavailable", "account_blocked", "access_unreadable"] as const) {
  test(`/routine: ${reason} ohne Ersatzstufen verhindert wiederholte Starts, 0 Spawns`, async () => {
    const s = agySidepath(reason.startsWith("budget") ? "apiKey" : "account");
    try {
      if (reason === "budget_exhausted") process.env.DAILY_API_BUDGET = "0";
      if (reason === "budget_unavailable") process.env.BUDGET_DB_PATH = s.dir;
      if (reason === "account_blocked") s.block();
      if (reason === "access_unreadable") {
        mkdirSync(join(s.dir, "data"), { recursive: true });
        writeFileSync(join(s.dir, "data", "agy-access"), "synthetischer-privatmarker");
      }
      writeFileSync(s.sessionsFile, JSON.stringify({ [s.session.key]: s.session }));
      const before = readFileSync(s.sessionsFile, "utf8");
      for (let attempt = 0; attempt < 2; attempt++) {
        const result = await createRoutineFromSession(s.session, "", { getEngine: s.getEngine, getSettings: () => ({}),
          log: async () => { throw new Error("Keinen Erfolg protokollieren"); } });
        expect(result).toEqual({ isError: true, text: AGY_ERROR_TEXT[reason], errorText: AGY_ERROR_TEXT[reason] });
      }
      expect(s.fake.modelSpawns).toHaveLength(0);
      expect(s.calls).toEqual([]);
      expect(readFileSync(s.sessionsFile, "utf8")).toBe(before);
    } finally { s.restore(); }
  });

  test(`/routine: zentrale Ablehnung ${reason} nach Vorprüfung bleibt als konkreter Fehler sichtbar`, async () => {
    const s = agySidepath(reason.startsWith("budget") ? "apiKey" : "account");
    try {
      const prepare = s.fake.runtime.adapter!.prepare;
      s.fake.runtime.adapter!.prepare = async (request, env) => {
        const launch = await prepare(request, env);
        if (reason === "budget_exhausted") holdAgyDailyBudget({ globalUsd: 8, dailyUsd: 8, runUsd: 8 });
        if (reason === "budget_unavailable") writeFileSync(process.env.BUDGET_DB_PATH!, "synthetischer-privatmarker");
        if (reason === "account_blocked") s.block();
        if (reason === "access_unreadable") {
          mkdirSync(join(s.dir, "data"), { recursive: true });
          writeFileSync(join(s.dir, "data", "agy-access"), "synthetischer-privatmarker");
        }
        return launch;
      };
      expect(await createRoutineFromSession(s.session, "", { getEngine: s.getEngine, log: async () => {} }))
        .toEqual({ isError: true, text: AGY_ERROR_TEXT[reason], errorText: AGY_ERROR_TEXT[reason] });
      expect(s.calls).toHaveLength(1);
      expect(s.fake.modelSpawns).toHaveLength(0);
    } finally { s.restore(); }
  });
}

for (const [reason, failure] of [
  ["quota_exhausted", { reason: "QUOTA_EXHAUSTED" }],
  ["key_invalid", { reason: "API_KEY_INVALID" }],
  ["account_blocked", { tybo_synthetic_access: { version: 1, state: "account_blocked" } }],
] as const) {
  test(`/routine: ${reason} nach 1 Spawn zeigt den Fehler statt des unvollständigen Berichts`, async () => {
    const s = agySidepath(reason === "account_blocked" ? "account" : "apiKey");
    try {
      writeFileSync(s.sessionsFile, JSON.stringify({ [s.session.key]: s.session }));
      const before = readFileSync(s.sessionsFile, "utf8");
      const logs: unknown[] = [];
      s.fake.next({ events: [ag.init(s.session.engineSessionId), ag.step("Routine erfolgreich erstellt", s.session.engineSessionId)],
        exitCode: 1, stderr: `AGY_ERROR:${JSON.stringify({ ...failure, short_error: "synthetischer-privatmarker" })}` });
      expect(await createRoutineFromSession(s.session, "", { getEngine: s.getEngine, log: async (...args) => { logs.push(args); } }))
        .toEqual({ isError: true, text: AGY_ERROR_TEXT[reason], errorText: AGY_ERROR_TEXT[reason] });
      expect(s.fake.modelSpawns).toHaveLength(1);
      expect(s.rows("engine_runs")).toHaveLength(1);
      expect(logs).toEqual([]);
      expect(readFileSync(s.sessionsFile, "utf8")).toBe(before);
    } finally { s.restore(); }
  });
}

test.each([true, false])("/routine: gebundene Kontingentsperre wie im Chat, Ersatzstufen=%s", async backups => {
  const s = agySidepath("account");
  try {
    s.reply("Routine erstellt");
    const now = Date.now();
    const result = await createRoutineFromSession(s.session, "", { getEngine: s.getEngine, log: async () => {},
      getSettings: () => ({ engine: { backups: backups ? [{ engine: "codex" }] : [] } }),
      now: () => now, readSwitchState: () => ({ version: 1, counters: [], blocks: [{ engine: "agy", cause: "limit",
        agy: currentAgyUsageBinding(), window: "scoped:neon:300", models: [s.session.model],
        since: new Date(now - 1_000).toISOString(), until: new Date(now + 60_000).toISOString(), resetKnown: true }] }),
    });
    expect(result.isError).toBe(backups);
    expect(s.fake.modelSpawns).toHaveLength(backups ? 0 : 1);
    if (backups) expect(result.text).toContain("gesperrt bis");
  } finally { s.restore(); }
});
