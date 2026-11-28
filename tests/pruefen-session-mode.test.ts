import { afterAll, afterEach, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { collectReport, formatReport, reportExitCode } from "../src/setup/checks/report";
import { defaultSpecials, sessionModeCheck } from "../src/setup/checks/specials";
import { modelsStep } from "../src/setup/steps/models";
import { backupsOf, cleanup, FULL_ENV, makeCtx } from "./setup-fixture";

const original = process.env.SESSION_MODE;
afterEach(() => {
  if (original === undefined) delete process.env.SESSION_MODE;
  else process.env.SESSION_MODE = original;
});
afterAll(cleanup);

test("Session-Modus gehört zu den Standardprüfungen", () => {
  expect(defaultSpecials()).toContain(sessionModeCheck);
});

test.each([
  [undefined, "skip", "aus"], ["", "skip", "aus"], ["off", "skip", "aus"],
  ["resume", "pass", "an"], ["RESUME", "pass", "an"], ["versehentlich-geheim", "warn", "aus"],
] as const)("Session-Modus %s: %s aus der Projekt-.env, ohne Schreiben und ohne Fehler", async (value, status, state) => {
  // Absichtlich das Gegenteil: die Shell darf nicht den Projektstand bestimmen.
  process.env.SESSION_MODE = state === "an" ? "off" : "resume";
  const before = FULL_ENV + (value === undefined ? "" : `SESSION_MODE=${value}\n`);
  const ctx = await makeCtx({ env: before });
  const report = await collectReport({ ctx, steps: [modelsStep], specials: [sessionModeCheck] });
  const line = report.lines.find(l => l.label === "Session-Modus")!;
  expect(line.status).toBe(status);
  expect(line.detail).toStartWith(`${state}${status === "warn" ? " (" : "."}`);
  expect(line.detail).toContain("Stand aus der .env");
  expect(line.detail).toContain("nach einem Neustart des Bots");
  expect(line.detail).not.toContain("versehentlich-geheim");
  expect(line.detail.length).toBeLessThanOrEqual(300);
  expect(reportExitCode(report)).toBe(0);
  expect(report.lines.some(l => l.status === "fail")).toBe(false);
  expect(report.lines.some(l => l.status === "warn")).toBe(status === "warn");
  expect(formatReport(report).join("\n")).toContain(`Session-Modus: ${state}`);
  expect(formatReport(report).at(-1)).toBe(status === "warn"
    ? "Alles Nötige ist in Ordnung, die Zeilen mit ~ bitte ansehen."
    : "Alles in Ordnung, tybo kann starten.");
  if (state === "aus") expect(line.detail).toContain("tybo setup modelle");
  expect(await readFile(ctx.envPath, "utf8")).toBe(before);
  expect(await backupsOf(ctx)).toEqual([]);
  expect(await Bun.file(ctx.settingsPath).exists()).toBe(false);
  expect(ctx.providers.calls).toEqual([]);
  expect(ctx.run.calls).toEqual([]);
});
