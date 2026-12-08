import { afterEach, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { saveToolSession } from "../scripts/web-tool-session";
import { createWebServer } from "../src/web/server";

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

test("Browser-Helfer erzeugt benutzbaren storageState mit 0600, ohne Passwort und ohne Terminal-Schlüssel im Artefakt", async () => {
  const dir = await mkdtemp(join(tmpdir(), "web-tool-state-"));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  const tokenFile = join(dir, "cli-token");
  const output = join(dir, "tmp", "state.json");
  const server = await createWebServer({ host: "127.0.0.1", port: 0, password: "nur-fuer-diesen-test", allowedHosts: [] }, {
    sessionFile: join(dir, "sessions.json"), cliTokenFile: tokenFile, dataDir: join(dir, "web"), log: () => {},
  });
  cleanups.push(() => server.stop());
  await saveToolSession({ url: server.url, tokenFile, output });
  expect((await stat(output)).mode & 0o777).toBe(0o600);
  const raw = await readFile(output, "utf8");
  expect(raw).not.toContain(await readFile(tokenFile, "utf8"));
  expect(raw).not.toContain("nur-fuer-diesen-test");
  const state = JSON.parse(raw);
  expect(state.cookies[0]).toMatchObject({ name: "tybo_web", domain: "127.0.0.1", path: "/", sameSite: "Strict", httpOnly: true });
  const response = await fetch(server.url + "/api/sessions", { headers: { cookie: `tybo_web=${state.cookies[0].value}` } });
  expect(response.status).toBe(200);
  expect((await response.json()).sessions[0].origin).toBe("werkzeug");
});

test("Browser-Helfer lehnt entfernte Ziele vor dem Lesen eines Schlüssels ab", async () => {
  for (const url of ["https://app.example.org", "http://192.168.1.2:3100", "http://127.0.0.1:3100/?weiter=1", "http://user@127.0.0.1:3100"]) {
    await expect(saveToolSession({ url, tokenFile: "nicht-vorhanden", output: "nicht-geschrieben" })).rejects.toThrow("HTTP-Adresse");
  }
});
