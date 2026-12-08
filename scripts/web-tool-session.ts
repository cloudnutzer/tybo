#!/usr/bin/env bun
/** Browser-Werkzeug: lokaler Terminal-Schlüssel wird ein kurzlebiger storageState, nie stdout. */
import { randomUUID } from "node:crypto";
import { chmod, mkdir, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import { isLoopbackAddress, readCliToken } from "../src/web/cli-token";
import { TOOL_SESSION_TTL_MS } from "../src/web/session-data";

export async function saveToolSession(options: { url: string; tokenFile: string; output: string }): Promise<void> {
  const url = new URL(options.url);
  if (url.protocol !== "http:" || !isLoopbackAddress(url.hostname.replace(/^\[|\]$/g, ""))
    || url.username || url.password || url.search || url.hash || url.pathname !== "/") {
    throw new Error("Werkzeug-Anmeldung braucht eine HTTP-Adresse auf 127.0.0.1 oder ::1.");
  }
  const token = await readCliToken(options.tokenFile);
  if (!token) throw new Error("Terminal-Schlüssel nicht lesbar.");
  const response = await fetch(url.origin + "/api/login", {
    method: "POST", redirect: "error", headers: { authorization: `Bearer ${token}` },
  });
  await response.body?.cancel();
  if (!response.ok) throw new Error(`Werkzeug-Anmeldung abgelehnt (HTTP ${response.status}).`);
  const cookie = /^tybo_web=([A-Za-z0-9_-]{43});/.exec(response.headers.get("set-cookie") ?? "");
  if (!cookie) throw new Error("Werkzeug-Anmeldung hat kein gültiges Sitzungs-Cookie geliefert.");
  const state = { cookies: [{ name: "tybo_web", value: cookie[1], domain: url.hostname, path: "/",
    expires: Math.floor((Date.now() + TOOL_SESSION_TTL_MS) / 1000), httpOnly: true, secure: false, sameSite: "Strict" }], origins: [] };
  const file = resolve(options.output);
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(tmp, JSON.stringify(state), { mode: 0o600, flag: "wx" });
    await chmod(tmp, 0o600);
    await rename(tmp, file);
  } finally { await unlink(tmp).catch(() => {}); }
}

if (import.meta.main) {
  try {
    const { values } = parseArgs({ options: { url: { type: "string" }, "token-file": { type: "string" }, out: { type: "string", default: "tmp/webui-storage-state.json" } } });
    if (!values.url || !values["token-file"]) throw new Error("Aufruf: bun --no-env-file scripts/web-tool-session.ts --url http://127.0.0.1:3199 --token-file <Prüfserver-Schlüssel> [--out tmp/webui-storage-state.json]");
    await saveToolSession({ url: values.url, tokenFile: values["token-file"], output: values.out! });
    console.log("Werkzeug-Sitzung mit Dateirechten 0600 gespeichert. Nach der Browserprobe die Zustandsdatei löschen.");
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Werkzeug-Anmeldung fehlgeschlagen.");
    process.exitCode = 1;
  }
}
