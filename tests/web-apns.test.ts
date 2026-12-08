import { afterAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { connect } from "node:http2";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { APNS_ENV_KEYS, createApnsSender, prepareApns, type ApnsMessage } from "../src/web/apns";
import { apnsFixture, apnsKeys } from "./apns-fixture";

const root = await mkdtemp(join(tmpdir(), "tybo-apns-"));
afterAll(() => rm(root, { recursive: true, force: true }));
export const message: ApnsMessage = { title: "Gespräch", body: "Antwort von tybo", category: "reply", conversationId: "dm", tag: "c-dm", url: "/#/gespraech/dm" };

describe("APNs-Konfiguration", () => {
  test("nur mit allen Variablen und eingeschalteter WebUI; fehlend oder ungültig wirft nie", async () => {
    const { pair } = await apnsKeys();
    const keyFile = join(root, "runtime.p8");
    const exported = Buffer.from(await crypto.subtle.exportKey("pkcs8", pair.privateKey)).toString("base64");
    await writeFile(keyFile, `-----BEGIN PRIVATE KEY-----\n${exported}\n-----END PRIVATE KEY-----\n`, { mode: 0o600 });
    const env: Record<string, string> = { WEB_ENABLED: "true", APNS_KEY_FILE: keyFile, APNS_KEY_ID: "TestKey", APNS_TEAM_ID: "TestTeam", APNS_TOPIC: "ai.tybo.app" };
    const logs: string[] = [];
    expect(await prepareApns({})).toBeNull();
    for (const field of APNS_ENV_KEYS) expect(await prepareApns({ ...env, [field]: "" })).toBeNull();
    expect(await prepareApns({ ...env, WEB_ENABLED: "false" })).toBeNull();
    expect(await prepareApns(env)).toMatchObject({ defaultEnvironment: "production", topic: "ai.tybo.app" });
    expect(await prepareApns({ ...env, APNS_ENV: "sandbox" })).toMatchObject({ defaultEnvironment: "sandbox" });
    for (const override of [{ APNS_ENV: "bad" }, { APNS_KEY_FILE: join(root, "missing.p8") }, { APNS_TOPIC: "bad\nheader" }]) {
      expect(await prepareApns({ ...env, ...override }, { log: line => logs.push(line) })).toBeNull();
    }
    expect(logs).toHaveLength(3);
    expect(logs.join()).not.toContain(root);
    expect(logs.join()).not.toContain(exported);
  });

  test("Versand mit TLS, Pflichtköpfen, gültiger roher ES256-Unterschrift und wiederverwendeter Verbindung", async () => {
    const { config, pair } = await apnsKeys();
    const received: { headers: import("node:http2").IncomingHttpHeaders; body: string }[] = [];
    const fixture = await apnsFixture((stream, headers, body) => {
      received.push({ headers, body });
      stream.respond({ ":status": 200 }); stream.end();
    });
    const sender = createApnsSender(config, { connect: () => connect(fixture.origin, { ca: fixture.ca }), now: () => 1_800_000_000_000 });
    try {
      const target = { token: Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex"), environment: "production" as const };
      expect(await sender.send(target, message)).toEqual({ status: "ok", code: 200 });
      expect(await sender.send(target, { ...message, category: "choice" })).toEqual({ status: "ok", code: 200 });
      expect(fixture.sessions.size).toBe(1);
      const headers = received[0].headers;
      expect(headers).toMatchObject({ ":method": "POST", ":path": `/3/device/${target.token}`, "apns-push-type": "alert", "apns-topic": "ai.tybo.app", "apns-priority": "10", "apns-expiration": "1800003600", "apns-collapse-id": "c-dm" });
      const [head, claims, signature] = String(headers.authorization).slice(7).split(".");
      expect(JSON.parse(Buffer.from(head, "base64url").toString())).toEqual({ alg: "ES256", kid: "TestKey" });
      expect(JSON.parse(Buffer.from(claims, "base64url").toString())).toEqual({ iss: "TestTeam", iat: 1_800_000_000 });
      expect(Buffer.from(signature, "base64url").length).toBe(64);
      expect(await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, pair.publicKey, Buffer.from(signature, "base64url"), new TextEncoder().encode(`${head}.${claims}`))).toBe(true);
      expect(JSON.parse(received[0].body).aps.alert.body).toBe(message.body);
    } finally { sender.close(); await fixture.close(); }
    expect(await sender.send({ token: "aa", environment: "sandbox" }, message)).toMatchObject({ status: "error", reason: "Closed" });
  });
});

describe("Umgebungen und Verbindungsleben", () => {
  test("zwei Hosts gleichzeitig, ein JWT bis Minute 50, auch bei gleichzeitigem Erneuern", async () => {
    const { config } = await apnsKeys();
    const tokens: string[] = [];
    const hosts: string[] = [];
    const fixture = await apnsFixture((stream, headers) => {
      tokens.push(String(headers.authorization));
      stream.respond({ ":status": 200 }); stream.end();
    });
    let clock = 1_800_000_000_000;
    const sender = createApnsSender(config, { now: () => clock, connect: host => {
      hosts.push(host); return connect(fixture.origin, { ca: fixture.ca });
    } });
    const sendBoth = () => Promise.all(["sandbox", "production"].map(environment => sender.send({ token: "ab".repeat(35), environment: environment as "sandbox" | "production" }, message)));
    try {
      expect((await sendBoth()).every(result => result.status === "ok")).toBe(true);
      expect(hosts.sort()).toEqual(["https://api.push.apple.com", "https://api.sandbox.push.apple.com"]);
      expect(fixture.sessions.size).toBe(2);
      expect(tokens[0]).toBe(tokens[1]);
      clock += 49 * 60_000;
      await sendBoth();
      expect(new Set(tokens).size).toBe(1);
      clock += 60_000;
      await sendBoth();
      expect(tokens[4]).toBe(tokens[5]);
      expect(tokens[4]).not.toBe(tokens[0]);
      expect(hosts).toHaveLength(2);
    } finally { sender.close(); await fixture.close(); }
  });

  test("GOAWAY und geschlossene Verbindung werden beim nächsten Versand ersetzt", async () => {
    const { config } = await apnsKeys();
    const clients: import("node:http2").ClientHttp2Session[] = [];
    const fixture = await apnsFixture(stream => { stream.respond({ ":status": 200 }); stream.end(); });
    const sender = createApnsSender(config, { connect: () => {
      const client = connect(fixture.origin, { ca: fixture.ca }); clients.push(client); return client;
    } });
    const target = { token: "ab".repeat(32), environment: "sandbox" as const };
    try {
      expect((await sender.send(target, message)).status).toBe("ok");
      const goaway = new Promise<void>(resolve => clients[0].once("goaway", () => resolve()));
      [...fixture.sessions][0].goaway();
      await goaway;
      expect((await sender.send(target, message)).status).toBe("ok");
      expect(clients).toHaveLength(2);
      // Netzabbruch nach dem Versand; die nächste Zustellung baut neu auf.
      const closed = new Promise<void>(resolve => clients[1].once("close", resolve));
      clients[1].destroy();
      await closed;
      expect((await sender.send(target, message)).status).toBe("ok");
      expect(clients).toHaveLength(3);
    } finally { sender.close(); await fixture.close(); }
  });

  test("Stream-Zeitlimit, TLS-Fehler und spätes Ergebnis blockieren keinen weiteren Versand", async () => {
    const { config } = await apnsKeys();
    let hang = true;
    const fixture = await apnsFixture(stream => { if (!hang) { stream.respond({ ":status": 200 }); stream.end(); } });
    const sender = createApnsSender(config, { timeoutMs: 100, connect: () => connect(fixture.origin, { ca: fixture.ca }) });
    const untrusted = createApnsSender(config, { timeoutMs: 100, connect: () => connect(fixture.origin) });
    const target = { token: "ab".repeat(32), environment: "sandbox" as const };
    try {
      expect(await sender.send(target, message)).toEqual({ status: "error", reason: "Timeout" });
      hang = false;
      expect((await sender.send(target, message)).status).toBe("ok");
      expect((await untrusted.send(target, message)).status).toBe("error");
    } finally { sender.close(); untrusted.close(); await fixture.close(); }
  });

  test("Verbindungsaufbau hat ein Zeitlimit; Widerruf beim Aufbau verhindert den Stream", async () => {
    const { createServer } = await import("node:net");
    const sockets = new Set<import("node:net").Socket>();
    const blackhole = createServer(socket => { sockets.add(socket); socket.on("close", () => sockets.delete(socket)); });
    await new Promise<void>(resolve => blackhole.listen(0, "127.0.0.1", resolve));
    const port = (blackhole.address() as import("node:net").AddressInfo).port;
    const { config } = await apnsKeys();
    const sender = createApnsSender(config, { timeoutMs: 50, connect: () => connect(`https://127.0.0.1:${port}`) });
    try {
      expect(await sender.send({ token: "ab".repeat(32), environment: "sandbox" }, message)).toEqual({ status: "error", reason: "Timeout" });
    } finally {
      sender.close(); for (const socket of sockets) socket.destroy();
      await new Promise<void>(resolve => blackhole.close(() => resolve()));
    }
    let requests = 0;
    const fixture = await apnsFixture(stream => { requests++; stream.respond({ ":status": 200 }); stream.end(); });
    const guarded = createApnsSender(config, { connect: () => connect(fixture.origin, { ca: fixture.ca }) });
    try {
      expect(await guarded.send({ token: "aa", environment: "sandbox" }, message, () => false)).toMatchObject({ status: "error", reason: "Closed" });
      expect(requests).toBe(0);
    } finally { guarded.close(); await fixture.close(); }
  });
});

describe("APNs-Fehler", () => {
  test.each([
    [410, "Unregistered", "gone"], [400, "BadDeviceToken", "gone"],
    [400, "DeviceTokenNotForTopic", "rejected"], [403, "ExpiredProviderToken", "rejected"],
    [429, "TooManyRequests", "retry"], [503, "ServiceUnavailable", "retry"],
  ] as const)("HTTP %i %s wird als %s behandelt", async (code, reason, status) => {
    const { config } = await apnsKeys();
    const fixture = await apnsFixture(stream => { stream.respond({ ":status": code }); stream.end(JSON.stringify({ reason })); });
    const sender = createApnsSender(config, { connect: () => connect(fixture.origin, { ca: fixture.ca }) });
    try { expect(await sender.send({ token: "cd".repeat(32), environment: "sandbox" }, message)).toEqual({ status, code, reason }); }
    finally { sender.close(); await fixture.close(); }
  });

  test("falsche Umgebung ergibt BadDeviceToken, derselbe Token in production gelingt; kein stiller Hostwechsel", async () => {
    const { config } = await apnsKeys();
    const sandbox = await apnsFixture(stream => { stream.respond({ ":status": 400 }); stream.end(JSON.stringify({ reason: "BadDeviceToken" })); });
    const production = await apnsFixture(stream => { stream.respond({ ":status": 200 }); stream.end(); });
    const hosts: string[] = [];
    const sender = createApnsSender(config, { connect: host => {
      hosts.push(host);
      const fixture = host.includes("sandbox") ? sandbox : production;
      return connect(fixture.origin, { ca: fixture.ca });
    } });
    try {
      expect(await sender.send({ token: "cd".repeat(32), environment: "sandbox" }, message)).toEqual({ status: "gone", code: 400, reason: "BadDeviceToken" });
      expect(hosts).toHaveLength(1);
      expect((await sender.send({ token: "cd".repeat(32), environment: "production" }, message)).status).toBe("ok");
    } finally { sender.close(); await sandbox.close(); await production.close(); }
  });
});

test("Nutzlastvertrag: höchstens vier Knöpfe, UTF-8-Grenzen, keine Abzeichen und Meldungen ohne Knöpfe", async () => {
  const { apnsPayload, APNS_MAX_BYTES } = await import("../src/web/apns");
  const buttons = Array.from({ length: 4 }, (_, i) => ({ key: `k${i}`, label: "😀".repeat(200) }));
  const choice = { ...message, category: "choice" as const, choiceId: "one", buttons, requiresUnlock: true, title: "😀".repeat(500), body: "😀".repeat(500) };
  const payload = apnsPayload(choice);
  expect(payload.aps).toMatchObject({ category: "choice", "mutable-content": 1 });
  expect(payload).toMatchObject({ category: "choice", conversationId: "dm", choiceId: "one", url: "/#/gespraech/dm", requiresUnlock: true });
  expect(Buffer.byteLength(JSON.stringify(payload))).toBeLessThanOrEqual(APNS_MAX_BYTES);
  expect(payload.buttons).toHaveLength(4);
  expect(payload.buttons!.every(button => Buffer.byteLength(button.label) <= 120)).toBe(true);
  expect(JSON.stringify(payload)).not.toContain("�");
  expect(payload.aps).not.toHaveProperty("badge");
  expect(apnsPayload({ ...choice, buttons: [...buttons, buttons[0]] }).buttons).toBeUndefined();
  expect(apnsPayload({ ...choice, category: "notice" }).choiceId).toBeUndefined();
  expect(apnsPayload({ ...choice, category: "notice" }).buttons).toBeUndefined();
  expect(apnsPayload({ ...choice, buttons: undefined }).aps["mutable-content"]).toBeUndefined();

  const { config } = await apnsKeys();
  let sent = 0;
  const fixture = await apnsFixture((stream, headers) => {
    sent++;
    expect(Buffer.byteLength(String(headers["apns-collapse-id"]))).toBeLessThanOrEqual(64);
    stream.respond({ ":status": 200 }); stream.end();
  });
  const sender = createApnsSender(config, { connect: () => connect(fixture.origin, { ca: fixture.ca }) });
  try {
    expect((await sender.send({ token: "ab", environment: "sandbox" }, { ...message, tag: "c-" + "é".repeat(100) })).status).toBe("ok");
    expect(await sender.send({ token: "ab", environment: "sandbox" }, { ...message, url: "/" + "x".repeat(5000) })).toEqual({ status: "rejected", code: 413, reason: "PayloadTooLarge" });
    expect(sent).toBe(1);
  } finally { sender.close(); await fixture.close(); }
});

test("freie APNs-Fehlertexte werden weder zurückgegeben noch protokollierbar", async () => {
  const secret = crypto.randomUUID();
  const { config } = await apnsKeys();
  const fixture = await apnsFixture(stream => { stream.respond({ ":status": 400 }); stream.end(JSON.stringify({ reason: secret })); });
  const sender = createApnsSender(config, { connect: () => connect(fixture.origin, { ca: fixture.ca }) });
  try {
    const result = await sender.send({ token: "ab", environment: "sandbox" }, message);
    expect(result).toEqual({ status: "rejected", code: 400, reason: "UnknownReason" });
    expect(JSON.stringify(result)).not.toContain(secret);
  } finally { sender.close(); await fixture.close(); }
});
