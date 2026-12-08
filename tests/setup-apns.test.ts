import { afterAll, expect, test } from "bun:test";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { apnsFinding } from "../src/setup/checks/apns";
import { defaultSpecials } from "../src/setup/checks/specials";

const dir = await mkdtemp(join(tmpdir(), "tybo-setup-apns-"));
afterAll(() => rm(dir, { recursive: true, force: true }));
test("Prüfbericht: optional, Datei und Rechte 0600, keine Werte oder Schlüsselprüfung", async () => {
  expect(defaultSpecials().filter(check => check.id === "apns")).toHaveLength(1);
  expect(await apnsFinding(dir, {})).toMatchObject({ label: "APNs eingerichtet", status: "skip", detail: "Nein (optional)" });
  const env = { APNS_KEY_FILE: crypto.randomUUID(), APNS_KEY_ID: crypto.randomUUID(), APNS_TEAM_ID: crypto.randomUUID(), APNS_TOPIC: "ai.tybo.app" };
  const findings = [await apnsFinding(dir, env)];
  expect(findings[0].status).toBe("warn");
  // Absichtlich kein Schlüssel: Der Bericht darf nur Existenz und Rechte prüfen.
  await writeFile(join(dir, env.APNS_KEY_FILE), "Kein Schlüssel", { mode: 0o644 });
  findings.push(await apnsFinding(dir, env));
  expect(findings.at(-1)).toMatchObject({ status: "warn", detail: "Nein: Schlüsseldatei braucht Rechte 0600" });
  await chmod(join(dir, env.APNS_KEY_FILE), 0o600);
  findings.push(await apnsFinding(dir, env));
  expect(findings.at(-1)?.status).toBe("pass");
  for (const value of Object.values(env)) expect(JSON.stringify(findings)).not.toContain(value);
});
