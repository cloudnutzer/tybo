/** Issue #597: Das Doku-Beispiel ist gültig und erlaubt das Briefing am Dienstbeginn. */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { proactiveConfig } from "../src/lib/proactive/config";
import { judgeKind } from "../src/lib/proactive/rules";
import { setupSchedule } from "../src/lib/proactive/setup-schedule";
import { settingsSchema } from "../src/lib/settings";

test("Doku-Beispiel: Schema, Startzeit und Versand um 07:30 passen zusammen", () => {
  const doc = readFileSync(new URL("../docs/erweiterungen.md", import.meta.url), "utf8");
  const section = doc.split("## Check-in und Morgenbriefing\n")[1]?.split("\n## ")[0];
  const json = section?.match(/```json\n([\s\S]*?)\n```/)?.[1];
  expect(json).toBeDefined();
  const settings = settingsSchema.parse(JSON.parse(json!));
  const config = proactiveConfig(settings);
  expect(config.briefing.window).toEqual({ from: "07:30", to: "09:00" });
  expect(config.checkin.times).toHaveLength(9);
  expect(config.checkin.minGapMinutes).toBe(90);
  const schedule = setupSchedule("/example", {
    exists: path => path.endsWith("/settings.json"),
    readFile: () => json!,
    log: () => {},
  }, "wildcard");
  expect(schedule.morning_briefing).toEqual({ hour: 7, minute: 30, enabled: true });
  for (const [zone, at] of [["UTC", "2026-11-21T07:30:00Z"], ["Europe/Berlin", "2026-11-21T06:30:00Z"]]) {
    expect(judgeKind({ now: new Date(at!), zone: zone!, quietHours: config.quietHours, kind: config.briefing, record: {} })).toEqual({ send: true });
  }
});
