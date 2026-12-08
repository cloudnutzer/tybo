import { afterAll, expect, test } from "bun:test";
import { appendFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { runBackupRoutine } from "../src/database-backup";
import { serviceDefinition } from "../src/lib/services/catalog";
import { servicePlistValue } from "../src/lib/services/plist";
import { cronLines, serviceUnit, timerUnit } from "../src/lib/services/systemd";
import { selectServices } from "../src/setup/services/launchd";
import { servicesUsage } from "../src/setup/services/command";
import { BACKUP_SETTINGS_ENV, backupHarness } from "./database-backup-fixture";
import { cleanup, fakeRun } from "./setup-fixture";

afterAll(cleanup);

test("Routine über Katalog, nur ausdrücklich, Samstag 04:15, macOS-Wrapper und Linux-Timer/cron", async () => {
  const def = serviceDefinition("datenbank-sicherung");
  const machine = { bun: "/opt/bin/bun", claudeDir: "/opt/bin", home: "/home/test", projectRoot: "/home/test/tybo", exitTimeoutS: 330 };
  const schedule = { morning_briefing: { hour: 9, minute: 0, enabled: true }, check_in_intervals: [] };
  expect(await selectServices("all", "/nicht/vorhanden/.env")).not.toContain(def.name);
  expect(await selectServices(def.name, "/nicht/vorhanden/.env")).toEqual([def.name]);
  const plist = servicePlistValue(def, machine, schedule);
  expect(plist.StartCalendarInterval).toEqual({ Weekday: 6, Hour: 4, Minute: 15 });
  expect(plist.ProgramArguments).toEqual([machine.bun, "--no-env-file", "src/routine-run.ts", "--id", "ai.tybo.datenbank-sicherung", "--", machine.bun, "run", "src/database-backup.ts"]);
  expect(plist.RunAtLoad).toBeUndefined();
  expect(def.linux).toBe("timer");
  expect(timerUnit(def, schedule, "Europe/Berlin")).toContain("OnCalendar=Sat *-*-* 04:15:00 Europe/Berlin");
  expect(serviceUnit(def, machine)).toContain("src/routine-run.ts --id ai.tybo.datenbank-sicherung");
  expect(cronLines(def, machine, schedule)[0]).toStartWith("15 4 * * 6 ");
  expect(servicesUsage()).toContain("software-update, wartung, datenbank-sicherung und handarbeit weg");
});

test("Erfolg geht einmal über notify mit unverändertem Pfad, ohne Geheimnis, Datenbankfehler nur an stderr", async () => {
  const h = await backupHarness();
  const marker = "test-routine-marker-611";
  await appendFile(h.ctx.envPath, "\n" + Object.entries(BACKUP_SETTINGS_ENV).map(([k, v]) => `${k}=${v}`).join("\n"));
  await appendFile(h.ctx.envPath, `\nTEST_SECRET=${marker}\n`);
  await writeFile(join(h.ctx.root, "config/mcp-servers.json"), JSON.stringify({ token: marker }));
  const run = fakeRun({ [process.execPath]: {} });
  h.ctx.run = run;
  const o = { ctx: h.ctx, env: h.env, out: (s: string) => h.out.push(s), err: (s: string) => h.err.push(s) };
  expect(await runBackupRoutine(o)).toBe(0);
  expect(run.calls).toHaveLength(1);
  expect(run.calls[0].slice(1, 7)).toEqual(["run", join(h.ctx.root, "scripts/notify.ts"), "--source", "datenbank-sicherung", "--plain", "--text"]);
  expect(run.calls[0].at(-1)).toContain(".env");
  expect(run.calls[0].at(-1)).toContain(`Sicherung fertig: ${h.dir}`);
  expect(run.calls[0].at(-1)).toContain("Datenbank-Sicherung abgeschlossen.");
  expect(JSON.stringify(run.calls) + h.out.join("\n") + h.err.join("\n")).not.toContain(marker);
  h.ctx.fetch = async () => { throw new Error(`offline ${marker}`); };
  expect(await runBackupRoutine(o)).toBe(1);
  expect(run.calls).toHaveLength(1); // Fehler meldet ausschließlich der Wrapper.
  expect(h.err).toHaveLength(1);
  expect(h.err[0]).not.toContain("\n");
  expect(h.err[0]).not.toContain(marker);
});

test("fehlgeschlagener Versand: Exit 1, vollständige Sicherung bleibt erhalten, keine Rohausgabe", async () => {
  const h = await backupHarness();
  h.ctx.run = fakeRun({ [process.execPath]: { code: 1, stderr: "geheime Rohdaten des Versands" } });
  expect(await runBackupRoutine({ ctx: h.ctx, env: h.env, out: () => {}, err: s => h.err.push(s) })).toBe(1);
  expect(await stat(join(h.dir, "sicherung.txt"))).toBeDefined();
  expect(h.err).toHaveLength(1);
  expect(h.err[0]).toContain("Erfolgsmeldung");
  expect(h.err[0]).not.toContain("geheime Rohdaten");
});
