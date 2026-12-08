import { expect, test } from "bun:test";
import { serviceDefinition } from "../src/lib/services/catalog";
import { servicePlistValue } from "../src/lib/services/plist";
import { cronLines, serviceUnit, timerUnit } from "../src/lib/services/systemd";
import { selectServices } from "../src/setup/services/launchd";
import { servicesUsage } from "../src/setup/services/command";

test("Handarbeit: nur ausdrücklich, täglich 08:15, Wrapper, langer PATH, Linux-Timer und cron", async () => {
  const def = serviceDefinition("handarbeit");
  const machine = { bun: "/opt/bin/bun", claudeDir: "/opt/bin", home: "/home/test", projectRoot: "/home/test/tybo", exitTimeoutS: 330 };
  const schedule = { morning_briefing: { hour: 9, minute: 0, enabled: true }, check_in_intervals: [] };
  expect(await selectServices("all", "/nicht/vorhanden/.env")).not.toContain("handarbeit");
  expect(await selectServices("handarbeit", "/nicht/vorhanden/.env")).toEqual(["handarbeit"]);
  const plist = servicePlistValue(def, machine, schedule);
  expect(plist.StartCalendarInterval).toEqual({ Hour: 8, Minute: 15 });
  expect(plist.ProgramArguments).toEqual([machine.bun, "--no-env-file", "src/routine-run.ts", "--id", "ai.tybo.handarbeit", "--", machine.bun, "run", "src/handarbeit.ts"]);
  expect(plist.RunAtLoad).toBeUndefined();
  expect(plist.KeepAlive).toBeUndefined();
  expect(plist.EnvironmentVariables).toMatchObject({ PATH: expect.stringContaining("/opt/homebrew/bin") });
  expect(def.linux).toBe("timer");
  expect(timerUnit(def, schedule, "Europe/Berlin")).toContain("OnCalendar=*-*-* 08:15:00 Europe/Berlin");
  expect(serviceUnit(def, machine)).toContain("src/routine-run.ts --id ai.tybo.handarbeit");
  expect(cronLines(def, machine, schedule)[0]).toStartWith("15 8 * * * ");
  expect(servicesUsage()).toContain("datenbank-sicherung und handarbeit weg");
});
