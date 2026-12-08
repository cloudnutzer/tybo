import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AGY_ACCOUNT_NOTICE, AGY_NOTICE_STORE_ERROR, agyAccountNoticeState, claimFirstAccountNotice } from "../src/lib/engines/agy-access";
import { resolveAgyAuth } from "../src/lib/engines/agy-auth";

let dir: string, store: string;
const binding = resolveAgyAuth({ AGY_AUTH: "account", AGY_ACCOUNT_EMAIL: "pilot@example.test", HOME: "/fake/home" }, 501).bindingId;
const version = AGY_ACCOUNT_NOTICE.version;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "agy-notice-")); store = join(dir, "notices"); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });
const marker = () => join(store, readdirSync(store).find(name => name.endsWith(".json"))!);

test("Fassung 2 nach den Bedingungen vom Dezember 2026: erlaubt, nur eigener tybo, Sperre nur des Antigravity-Zugangs", () => {
  expect(AGY_ACCOUNT_NOTICE.version).toBe("2026-12-01-v2");
  expect(AGY_ACCOUNT_NOTICE.faq).toBe("https://antigravity.google/docs/faq/");
  expect(AGY_ACCOUNT_NOTICE.terms).toBe("https://antigravity.google/terms");
  for (const word of ["erlaubt", "unveränderte agy -p", "nur für deinen eigenen tybo", "nicht mit anderen Personen", "Antigravity-Zugang sperren",
    AGY_ACCOUNT_NOTICE.faq, AGY_ACCOUNT_NOTICE.terms]) {
    expect(AGY_ACCOUNT_NOTICE.text).toContain(word);
  }
  // Die überholte Begründung von November 2026 kommt nicht mehr vor.
  for (const word of ["Vertragsbruch", "nicht unterstützt", "Gemini-CLI-Konten"]) expect(AGY_ACCOUNT_NOTICE.text).not.toContain(word);
  expect(Object.isFrozen(AGY_ACCOUNT_NOTICE)).toBe(true);
});

test("parallele erste Aufrufe beanspruchen nur eine Anzeige, mit privaten Rechten und ohne Adresse", async () => {
  expect(agyAccountNoticeState(binding, version, store)).toBe("missing");
  const claims = await Promise.all(Array.from({ length: 30 }, () => claimFirstAccountNotice(binding, version, store)));
  expect(claims.filter(Boolean)).toHaveLength(1);
  expect(await claimFirstAccountNotice(binding, version, store)).toBe(false);
  expect(agyAccountNoticeState(binding, version, store)).toBe("claimed");
  expect(readdirSync(store)).toHaveLength(1);
  expect(statSync(store).mode & 0o777).toBe(0o700);
  expect(statSync(marker()).mode & 0o777).toBe(0o600);
  expect(readFileSync(marker(), "utf8").includes("pilot@example.test")).toBe(false);
  expect(readFileSync(marker(), "utf8").includes("/fake/home")).toBe(false);
});

async function childClaim(): Promise<string> {
  const proc = Bun.spawn([process.execPath, "--no-env-file", join(import.meta.dir, "fixtures/agy-notice-claim.ts"), store, binding, version], {
    cwd: dir, env: { PATH: process.env.PATH ?? "", HOME: dir, GO_PROJECT_ROOT: dir }, stdin: "ignore", stdout: "pipe", stderr: "pipe",
  });
  const [code, output, error] = await Promise.all([proc.exited, new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  expect(code).toBe(0); expect(error).toBe("");
  return output.trim();
}

test("parallele unabhängige Prozesse und anschließender Neustart wiederholen den Hinweis nicht", async () => {
  const results = await Promise.all(Array.from({ length: 6 }, () => childClaim()));
  expect(results.filter(result => result === "first")).toHaveLength(1);
  expect(results.filter(result => result === "seen")).toHaveLength(5);
  expect(await childClaim()).toBe("seen");
  expect(readdirSync(store)).toHaveLength(1);
});

test("neue Hinweisfassung und neue Bindung werden jeweils separat behandelt", async () => {
  expect(await claimFirstAccountNotice(binding, version, store)).toBe(true);
  expect(await claimFirstAccountNotice(binding, "test-v2", store)).toBe(true);
  const other = resolveAgyAuth({ AGY_AUTH: "account", AGY_ACCOUNT_EMAIL: "other@example.test", HOME: "/fake/home" }, 501).bindingId;
  expect(await claimFirstAccountNotice(other, version, store)).toBe(true);
  expect(await claimFirstAccountNotice(binding, "test-v2", store)).toBe(false);
  expect(await claimFirstAccountNotice(other, version, store)).toBe(false);
  expect(readdirSync(store)).toHaveLength(3);
});

for (const content of ["", "kaputt", "{}", "null", '{"format":1,"bindingId":"fremd"}']) test("kaputter Merker: Statusfehler, keine Wiederholung und keine Reparatur", async () => {
  await claimFirstAccountNotice(binding, version, store);
  const path = marker(); writeFileSync(path, content);
  expect(() => agyAccountNoticeState(binding, version, store)).toThrow(AGY_NOTICE_STORE_ERROR);
  for (let i = 0; i < 2; i++) await expect(claimFirstAccountNotice(binding, version, store)).rejects.toThrow(AGY_NOTICE_STORE_ERROR);
  expect(readFileSync(path, "utf8")).toBe(content);
});

test("unlesbarer oder verlinkter Merker bleibt gesperrt", async () => {
  await claimFirstAccountNotice(binding, version, store);
  const path = marker(); chmodSync(path, 0);
  await expect(claimFirstAccountNotice(binding, version, store)).rejects.toThrow(AGY_NOTICE_STORE_ERROR);
  chmodSync(path, 0o600); rmSync(path); symlinkSync(join(dir, "fehlt"), path);
  await expect(claimFirstAccountNotice(binding, version, store)).rejects.toThrow(AGY_NOTICE_STORE_ERROR);
});

test("fehlender beschreibbarer Speicher gibt nicht still frei", async () => {
  writeFileSync(store, "kein-ordner");
  await expect(claimFirstAccountNotice(binding, version, store)).rejects.toThrow(AGY_NOTICE_STORE_ERROR);
  expect(readFileSync(store, "utf8")).toBe("kein-ordner"); rmSync(store);
  await claimFirstAccountNotice(binding, version, store); chmodSync(store, 0o500);
  try { await expect(claimFirstAccountNotice(binding, "test-v2", store)).rejects.toThrow(AGY_NOTICE_STORE_ERROR); }
  finally { chmodSync(store, 0o700); }
});

test("Ordnerlink und unzulässige Kennungen werden ohne Schreiben abgelehnt", async () => {
  symlinkSync(dir, store);
  await expect(claimFirstAccountNotice(binding, version, store)).rejects.toThrow(AGY_NOTICE_STORE_ERROR);
  await expect(claimFirstAccountNotice("../fremd", version, store)).rejects.toThrow(AGY_NOTICE_STORE_ERROR);
  await expect(claimFirstAccountNotice(binding, "", store)).rejects.toThrow(AGY_NOTICE_STORE_ERROR);
  expect(readdirSync(dir)).toEqual(["notices"]);
});
