/** HTTP/2 mit TLS: Schlüssel und Zertifikat entstehen ausschließlich zur Laufzeit. */
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createSecureServer, type IncomingHttpHeaders, type ServerHttp2Stream } from "node:http2";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ApnsConfig } from "../src/web/apns";

export async function apnsKeys(): Promise<{ config: ApnsConfig; pair: CryptoKeyPair }> {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  return { pair, config: { key: pair.privateKey, keyId: "TestKey", teamId: "TestTeam", topic: "ai.tybo.app", defaultEnvironment: "production" } };
}

export async function apnsFixture(handle: (stream: ServerHttp2Stream, headers: IncomingHttpHeaders, body: string) => void) {
  const dir = await mkdtemp(join(tmpdir(), "tybo-apns-tls-"));
  await writeFile(join(dir, "openssl.cnf"), "[req]\ndistinguished_name=dn\nx509_extensions=ext\n[dn]\n[ext]\nsubjectAltName=DNS:localhost,IP:127.0.0.1\n");
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=localhost",
    "-config", join(dir, "openssl.cnf"), "-keyout", join(dir, "key.pem"), "-out", join(dir, "cert.pem")],
  { stdio: "ignore", env: { PATH: process.env.PATH } });
  const ca = await readFile(join(dir, "cert.pem"));
  const server = createSecureServer({ key: await readFile(join(dir, "key.pem")), cert: ca });
  const sessions = new Set<import("node:http2").ServerHttp2Session>();
  server.on("session", session => {
    sessions.add(session);
    session.on("error", () => {});
    session.on("close", () => sessions.delete(session));
  });
  server.on("stream", (stream, headers) => {
    let body = "";
    stream.on("error", () => {});
    stream.setEncoding("utf8");
    stream.on("data", chunk => { body += chunk; });
    stream.on("end", () => handle(stream, headers, body));
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Testserver ohne Port");
  return {
    ca, origin: `https://localhost:${address.port}`, sessions,
    async close() {
      for (const session of sessions) session.destroy();
      await new Promise<void>(resolve => server.close(() => resolve()));
      await rm(dir, { recursive: true, force: true });
    },
  };
}
