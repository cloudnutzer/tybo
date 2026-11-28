/** Issue #569: keine Ports, keine echten Schnittstellen, nur temporäre Dateien. */
import { afterAll, describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { readSetupEnv } from "../src/setup/context";
import { PUBLIC_NETWORK_CONFIRM, webuiStep } from "../src/setup/steps/webui";
import { backupsOf, cleanup, FAKE, makeCtx } from "./setup-fixture";
import { CTRL_C, runWith, scripted } from "./setup-terminal-fixture";

afterAll(cleanup);
const publicAddresses = () => ["192.168.1.2", "8.8.8.8"];
const values = { WEB_ENABLED: "true", WEB_PASSWORD: FAKE.webPassword, WEB_HOST: "0.0.0.0" };
const consent = { [PUBLIC_NETWORK_CONFIRM]: "true" };
const saved = `WEB_ENABLED=true\nWEB_PASSWORD=${FAKE.webPassword}\nWEB_HOST=0.0.0.0\n`;

describe("Speicherschutz vor jedem Schreibvorgang", () => {
  test.each([undefined, "", "false", "ja", "1"])("ohne ausdrückliches Ja (%s) bleibt alles unverändert", async confirmation => {
    const ctx = await makeCtx({ env: "# unverändert\n", overrides: { networkAddresses: publicAddresses } });
    const result = await webuiStep.apply!({ ...values, ...(confirmation === undefined ? {} : { [PUBLIC_NETWORK_CONFIRM]: confirmation }) }, ctx);
    expect(result.ok).toBe(false);
    expect(result.changed).toEqual([]);
    expect(await readFile(ctx.envPath, "utf8")).toBe("# unverändert\n");
    expect(await backupsOf(ctx)).toEqual([]);
  });

  test("Ja speichert samt Push-Schlüsseln; Zustimmung bleibt transient und muss erneuert werden", async () => {
    const ctx = await makeCtx({ overrides: { networkAddresses: publicAddresses } });
    expect((await webuiStep.apply!({ ...values, ...consent }, ctx)).ok).toBe(true);
    const env = await readSetupEnv(ctx);
    expect(env.WEB_HOST).toBe("0.0.0.0");
    expect(env.WEB_PUSH_PUBLIC_KEY).toBeTruthy();
    expect(env[PUBLIC_NETWORK_CONFIRM]).toBeUndefined();
    const before = await readFile(ctx.envPath, "utf8");
    const backups = await backupsOf(ctx);
    expect((await webuiStep.apply!({ WEB_PORT: "3201" }, ctx)).ok).toBe(false);
    expect(await readFile(ctx.envPath, "utf8")).toBe(before);
    expect(await backupsOf(ctx)).toEqual(backups);
  });

  test.each(["true", "false"])("gespeicherter Host bei WEB_ENABLED=%s schützt auch leere Eingaben und Wiederaktivierung", async enabled => {
    const before = saved.replace("WEB_ENABLED=true", `WEB_ENABLED=${enabled}`) + `${PUBLIC_NETWORK_CONFIRM}=true\n`;
    const ctx = await makeCtx({ env: before, overrides: { networkAddresses: publicAddresses } });
    for (const input of [{ WEB_ENABLED: "true" }, { WEB_ENABLED: "true", WEB_HOST: "", WEB_PASSWORD: "", WEB_PORT: "3201" }]) {
      expect((await webuiStep.apply!(input, ctx)).ok).toBe(false);
      expect(await readFile(ctx.envPath, "utf8")).toBe(before);
      expect(await backupsOf(ctx)).toEqual([]);
    }
    expect((await webuiStep.status(ctx)).fields.find(f => f.name === PUBLIC_NETWORK_CONFIRM)?.set).toBe(false);
    expect((await webuiStep.apply!({ WEB_ENABLED: "true", ...consent }, ctx)).ok).toBe(true);
  });

  test("unveränderte aktive Konfiguration legt ohne Bestätigung auch keine Push-Schlüssel an", async () => {
    const ctx = await makeCtx({ env: saved, overrides: { networkAddresses: publicAddresses } });
    expect((await webuiStep.apply!({}, ctx)).ok).toBe(false);
    expect(await readFile(ctx.envPath, "utf8")).toBe(saved);
    expect(await backupsOf(ctx)).toEqual([]);
  });

  test("gespeichertes TRUE gilt wie in der WebUI-Konfiguration als eingeschaltet", async () => {
    const before = saved.replace("WEB_ENABLED=true", "WEB_ENABLED=TRUE");
    const ctx = await makeCtx({ env: before, overrides: { networkAddresses: publicAddresses } });
    expect((await webuiStep.apply!({ WEB_PORT: "3201" }, ctx)).ok).toBe(false);
    expect(await readFile(ctx.envPath, "utf8")).toBe(before);
    expect(await backupsOf(ctx)).toEqual([]);
  });

  test.each([{ addresses: [] }, { addresses: ["127.0.0.1", "192.168.1.2", "100.64.0.1", "fd7a:115c:a1e0::1"] }])("ohne öffentliche Adressen bleibt Heimnetz ohne Bestätigung möglich: %j", async ({ addresses }) => {
    const ctx = await makeCtx({ overrides: { networkAddresses: () => addresses } });
    expect((await webuiStep.apply!(values, ctx)).ok).toBe(true);
    expect((await readSetupEnv(ctx)).WEB_HOST).toBe("0.0.0.0");
  });

  test("nur öffentliches IPv6 warnt vorsichtig, ohne Erreichbarkeit zu behaupten", async () => {
    const ctx = await makeCtx({ overrides: { networkAddresses: () => ["2606:4700::1111"] } });
    const result = await webuiStep.apply!(values, ctx);
    expect(result.ok).toBe(false);
    expect(result.message).toContain("kann die WebUI aus dem Internet erreichbar sein");
  });

  test("Lesefehler sperrt Heimnetz auch mit Ja; Loopback und Ausschalten bleiben möglich", async () => {
    const ctx = await makeCtx({ env: saved, overrides: { networkAddresses: () => { throw new Error("interne Details"); } } });
    const result = await webuiStep.apply!({ WEB_PORT: "3201", ...consent }, ctx);
    expect(result.ok).toBe(false);
    expect(result.message).toContain("Netzadressen ließen sich nicht prüfen");
    expect(result.message).not.toContain("interne Details");
    expect(await readFile(ctx.envPath, "utf8")).toBe(saved);
    expect(await backupsOf(ctx)).toEqual([]);
    expect((await webuiStep.apply!({ WEB_ENABLED: "false" }, ctx)).ok).toBe(true);
    expect((await webuiStep.apply!({ WEB_ENABLED: "true", WEB_HOST: "127.0.0.1" }, ctx)).ok).toBe(true);
  });

  test("öffentliche Adresse: Loopback, Standardhost und Abschalten brauchen keine Bestätigung", async () => {
    for (const input of [{ ...values, WEB_HOST: "127.0.0.1" }, { WEB_ENABLED: "true", WEB_PASSWORD: FAKE.webPassword }, { WEB_ENABLED: "false" }]) {
      const ctx = await makeCtx({ overrides: { networkAddresses: publicAddresses } });
      expect((await webuiStep.apply!(input, ctx)).ok).toBe(true);
    }
  });
});

describe("Terminal mit simulierten Eingaben", () => {
  test.each(["", "n", CTRL_C])("Enter, Nein und Abbruch (%s) schreiben nichts", async answer => {
    const ctx = await makeCtx({ env: "# bleibt\n", overrides: { networkAddresses: publicAddresses } });
    const prompter = scripted(["j", FAKE.webPassword, "2", "", answer]);
    const result = await runWith({ mode: "step", step: "webui" }, ctx, prompter);
    expect(result.code).toBe(answer === CTRL_C ? 130 : 0);
    expect(prompter.asked.at(-1)?.question).toContain("Trotzdem? [j/N]");
    expect(result.out).toContain("nur durch das Passwort geschützt");
    expect(await readFile(ctx.envPath, "utf8")).toBe("# bleibt\n");
    expect(await backupsOf(ctx)).toEqual([]);
  });

  test.each(["true", "false"])("Host behalten und WEB_ENABLED=%s: erst Ja erlaubt Speichern", async enabled => {
    const ctx = await makeCtx({ env: saved.replace("WEB_ENABLED=true", `WEB_ENABLED=${enabled}`), overrides: { networkAddresses: publicAddresses } });
    const prompter = scripted(["j", "", "", "", "j", "j"]);
    const result = await runWith({ mode: "step", step: "webui" }, ctx, prompter);
    expect(result.code).toBe(0);
    expect(prompter.left()).toBe(0);
    expect(prompter.asked.some(a => a.question.includes("Trotzdem? [j/N]"))).toBe(true);
    expect(result.lines.filter(line => /^  (Neu gesetzt|Bleibt, wie es ist):/.test(line))).toEqual([
      "  Neu gesetzt: WebUI einschalten",
      "  Bleibt, wie es ist: Passwort der WebUI, Port (optional)",
    ]);
    const env = await readSetupEnv(ctx);
    expect(env.WEB_ENABLED).toBe("true");
    expect(env.WEB_HOST).toBe("0.0.0.0");
    expect(env.WEB_PUSH_PUBLIC_KEY).toBeTruthy();
    expect(env[PUBLIC_NETWORK_CONFIRM]).toBeUndefined();
  });

  test("Abbruch nach der Risikobestätigung und vor Speichern schreibt nichts", async () => {
    const ctx = await makeCtx({ env: "# bleibt\n", overrides: { networkAddresses: publicAddresses } });
    const prompter = scripted(["j", FAKE.webPassword, "2", "", "j", CTRL_C]);
    expect((await runWith({ mode: "step", step: "webui" }, ctx, prompter)).code).toBe(130);
    expect(prompter.asked.at(-1)?.question).toContain("Speichern?");
    expect(await readFile(ctx.envPath, "utf8")).toBe("# bleibt\n");
    expect(await backupsOf(ctx)).toEqual([]);
  });

  test("privates Netz folgt dem bisherigen Ablauf", async () => {
    const ctx = await makeCtx({ overrides: { networkAddresses: () => ["192.168.1.2"] } });
    const prompter = scripted(["j", FAKE.webPassword, "2", "", "j"]);
    const result = await runWith({ mode: "step", step: "webui" }, ctx, prompter);
    expect(result.code).toBe(0);
    expect(prompter.left()).toBe(0);
    expect(prompter.asked.some(a => a.question.includes("Trotzdem?"))).toBe(false);
    expect(result.out).toContain("Zusammenfassung (ohne Werte):");
    expect(result.out).not.toContain("öffentliche Adresse");
    expect(result.out).not.toContain("Trotzdem?");
    expect((await readSetupEnv(ctx)).WEB_HOST).toBe("0.0.0.0");
  });

  test("Nur dieser Rechner bei öffentlicher Adresse: Zusammenfassung ohne Warnsatz", async () => {
    const ctx = await makeCtx({ overrides: { networkAddresses: publicAddresses } });
    const prompter = scripted(["j", FAKE.webPassword, "1", "", "j"]);
    const result = await runWith({ mode: "step", step: "webui" }, ctx, prompter);
    expect(result.code).toBe(0);
    expect(prompter.left()).toBe(0);
    expect(prompter.asked.some(a => a.question.includes("Trotzdem?"))).toBe(false);
    expect(result.out).not.toContain("Trotzdem?");
    // Der Hilfetext vor der Host-Auswahl erklärt weiterhin das Heimnetz-Risiko.
    const summary = result.lines.filter(line => /^  (Neu gesetzt|Bleibt, wie es ist):/.test(line));
    expect(summary).toEqual([
      "  Neu gesetzt: WebUI einschalten, Passwort der WebUI, Erreichbar von",
      "  Bleibt, wie es ist: Port (optional)",
    ]);
    expect(summary.join("\n")).not.toContain("öffentliche Adresse");
    expect(summary.join("\n")).not.toContain("Trotzdem?");
    expect((await readSetupEnv(ctx)).WEB_HOST).toBe("127.0.0.1");
  });

  test("WebUI bei öffentlicher Adresse ausschalten: Ausgabe ohne Warnsatz", async () => {
    const ctx = await makeCtx({ env: saved, overrides: { networkAddresses: publicAddresses } });
    const prompter = scripted(["n", "j"]);
    const result = await runWith({ mode: "step", step: "webui" }, ctx, prompter);
    expect(result.code).toBe(0);
    expect(prompter.left()).toBe(0);
    expect(prompter.asked.some(a => a.question.includes("Trotzdem?"))).toBe(false);
    expect(result.out).toContain("Zusammenfassung (ohne Werte):");
    expect(result.out).not.toContain("öffentliche Adresse");
    expect(result.out).not.toContain("Trotzdem?");
    expect((await readSetupEnv(ctx)).WEB_ENABLED).toBe("false");
  });
});
