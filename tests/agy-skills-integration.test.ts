import { expect, test } from "bun:test";
import { join } from "node:path";

test("Live-Probe ohne ausdrücklichen Schalter startet auch ohne Schlüssel nicht", () => {
  const result = Bun.spawnSync([process.execPath, "--no-env-file", join(import.meta.dir, "..", "scripts", "agy-skills-integration.ts")],
    { env: { HOME: "/nicht-vorhanden", PATH: "/nicht-vorhanden" }, stdout: "pipe", stderr: "pipe" });
  expect(result.exitCode).toBe(0);
  expect(result.stdout.toString()).toContain("Nicht gestartet. --live");
  expect(result.stderr.toString()).toBe("");
});

test("Live-Schalter ohne Schlüssel fällt niemals auf Kontoanmeldung zurück", () => {
  const result = Bun.spawnSync([process.execPath, "--no-env-file", join(import.meta.dir, "..", "scripts", "agy-skills-integration.ts"), "--live"],
    { env: { HOME: "/nicht-vorhanden", PATH: "/nicht-vorhanden", AGY_AUTH: "account" }, stdout: "pipe", stderr: "pipe" });
  expect(result.exitCode).toBe(2);
  expect(result.stderr.toString()).toContain("GEMINI_API_KEY in der Prozessumgebung");
});
