/** Issue #569: Prüfbericht mit festen Schnittstellenlisten, ohne Ports und Dienste. */
import { afterAll, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { runTybo } from "../scripts/tybo";
import { collectReport, formatReport, reportExitCode } from "../src/setup/checks/report";
import { defaultSpecials } from "../src/setup/checks/specials";
import { webuiNetworkCheck } from "../src/setup/checks/webui";
import { webuiStep } from "../src/setup/steps/webui";
import { backupsOf, cleanup, FAKE, makeCtx } from "./setup-fixture";

afterAll(cleanup);
const env = `WEB_ENABLED=true\nWEB_PASSWORD=${FAKE.webPassword}\nWEB_HOST=0.0.0.0\n`;

test.each(["8.8.8.8", "2606:4700::1111", "::ffff:8.8.8.8"])("öffentliche Adresse %s: echte Warnzeile, ganzer Zugangshinweis und Exit 0", async address => {
  const ctx = await makeCtx({ env, overrides: { networkAddresses: () => [address] } });
  const report = await collectReport({ ctx, steps: [webuiStep], specials: [webuiNetworkCheck] });
  const warning = report.lines.find(l => l.label === "Direktzugang")!;
  expect(warning.status).toBe("warn");
  expect(warning.section).toBe("WebUI");
  for (const part of ["WEB_HOST=0.0.0.0", "kann aus dem Internet erreichbar sein", "ohne HTTPS", "Passwort", "WEB_HOST=127.0.0.1", "Tailscale Serve", "Cloudflare Tunnel mit Access", "tybo setup zugang"]) {
    expect(warning.detail).toContain(part);
  }
  expect(warning.detail.length).toBeLessThanOrEqual(300);
  expect(formatReport(report).some(l => l.startsWith("  ~ Direktzugang:"))).toBe(true);
  expect(reportExitCode(report)).toBe(0);
  expect(await readFile(ctx.envPath, "utf8")).toBe(env);
  expect(await backupsOf(ctx)).toEqual([]);
});

test.each([
  { host: "127.0.0.1", enabled: "true", addresses: ["8.8.8.8"] },
  { host: "::1", enabled: "true", addresses: ["8.8.8.8"] },
  { host: "0.0.0.0", enabled: "false", addresses: ["8.8.8.8"] },
  { host: "0.0.0.0", enabled: "true", addresses: ["192.168.1.2", "100.64.0.1", "fd7a:115c:a1e0::1"] },
])("keine Warnung bei Loopback, ausgeschalteter WebUI oder privatem Netz: %j", async ({ host, enabled, addresses }) => {
  let calls = 0;
  const ctx = await makeCtx({ env: env.replace("WEB_ENABLED=true", `WEB_ENABLED=${enabled}`).replace("WEB_HOST=0.0.0.0", `WEB_HOST=${host}`), overrides: { networkAddresses: () => { calls++; return addresses; } } });
  const report = await collectReport({ ctx, steps: [], specials: [webuiNetworkCheck] });
  expect(report.lines.find(l => l.label === "Direktzugang")).toBeUndefined();
  expect(calls).toBe(enabled === "true" && host === "0.0.0.0" ? 1 : 0);
});

test("Lesefehler wird eine Warnung, kein falsches Alles-in-Ordnung", async () => {
  const ctx = await makeCtx({ env, overrides: { networkAddresses: () => { throw new Error("interne Details"); } } });
  const report = await collectReport({ ctx, steps: [], specials: [webuiNetworkCheck] });
  const line = report.lines.find(l => l.label === "Direktzugang")!;
  expect(line.status).toBe("warn");
  expect(line.detail).toContain("Netzadressen nicht prüfbar");
  expect(line.detail).toContain("Cloudflare Tunnel mit Access");
  expect(line.detail).not.toContain("interne Details");
  expect(reportExitCode(report)).toBe(0);
});

test("Tailscale oder Cloudflare schließen den Direktzugang nicht; TRUE wird erkannt", async () => {
  for (const extra of ["WEB_PUBLIC_ORIGIN=https://rechner.tailnet.ts.net\n", "WEB_PUBLIC_ORIGIN=https://chat.example.org\nWEB_ACCESS_TEAM=beispiel\nWEB_ACCESS_AUD=test-access-audience\n"]) {
    const ctx = await makeCtx({ env: env.replace("WEB_ENABLED=true", "WEB_ENABLED=TRUE") + extra, overrides: { networkAddresses: () => ["8.8.8.8"] } });
    const report = await collectReport({ ctx, steps: [], specials: [webuiNetworkCheck] });
    expect(report.lines.find(l => l.label === "Direktzugang")?.status).toBe("warn");
  }
});

test("tybo pruefen verwendet die neue Prüfung und gibt die Warnzeile aus", async () => {
  expect(defaultSpecials()).toContain(webuiNetworkCheck);
  const ctx = await makeCtx({ env, overrides: { networkAddresses: () => ["8.8.8.8"] } });
  const out: string[] = [];
  await runTybo({ args: ["pruefen"], env: {}, root: ctx.root, out: l => out.push(l), setup: { ctx }, checks: { specials: [webuiNetworkCheck] } });
  expect(out.some(l => l.startsWith("  ~ Direktzugang:") && l.includes("Cloudflare Tunnel mit Access"))).toBe(true);
  expect(await readFile(ctx.envPath, "utf8")).toBe(env);
  expect(await backupsOf(ctx)).toEqual([]);
});
