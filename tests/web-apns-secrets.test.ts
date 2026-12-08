/** APNs bleibt im Server, auch wenn MCP oder die Freigabeliste es anfordern. */
import { afterAll, afterEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { filterSubprocessEnv, isSecretName, isProtectedSubprocessReference, isProtectedSubprocessSecret, isProtectedSubprocessVar,
  logSubprocessEnvFilter, setMcpReaderForTests, setSubprocessEnvLoggerForTests } from "../src/lib/subprocess-env";

const dir = await mkdtemp(join(tmpdir(), "tybo-apns-secrets-"));
afterAll(() => rm(dir, { recursive: true, force: true }));
afterEach(() => { setMcpReaderForTests(null); setSubprocessEnvLoggerForTests(null); });

test.each(["claude", "codex", "opencode", "agy"] as const)("%s: keine APNs-Werte im Kindprozess oder Filter-Log", engine => {
  const names = ["APNS_KEY_FILE", "APNS_KEY_ID", "APNS_TEAM_ID", "APNS_TOPIC", "APNS_ENV", "apns_future_value"];
  const values = names.map(() => crypto.randomUUID());
  const source = { ...Object.fromEntries(names.map((name, i) => [name, values[i]])), TYBO_SUBPROCESS_ENV_ALLOW: names.join(","), HOME: dir, PATH: "/usr/bin:/bin" };
  setMcpReaderForTests(() => new Set(names));
  const logs: string[] = [];
  setSubprocessEnvLoggerForTests(line => logs.push(line));
  const result = filterSubprocessEnv({ env: source, home: dir, cwd: dir, engine });
  logSubprocessEnvFilter({ env: source, home: dir, cwd: dir, engine });
  for (const name of names) {
    expect(isSecretName(name)).toBe(true);
    expect(isProtectedSubprocessSecret(name, engine)).toBe(true);
    expect(isProtectedSubprocessReference(name, engine)).toBe(true);
    expect(isProtectedSubprocessVar(name, engine)).toBe(true);
    expect(result.env).not.toHaveProperty(name);
    expect(result.removed).toContain(name);
  }
  for (const value of values) {
    expect(JSON.stringify(result.env)).not.toContain(value);
    expect(logs.join()).not.toContain(value);
  }
});
