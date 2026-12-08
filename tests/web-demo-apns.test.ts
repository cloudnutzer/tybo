import { expect, test } from "bun:test";
import { startDemoServer } from "../src/web/demo";
import { createDemoApns } from "../src/web/demo-apns";

test("Demo-APNs: Anmeldung und volle Nutzlast ohne Apple, Logs ohne Inhalt oder Adresse", async () => {
  const logs: string[] = [];
  const demo = await startDemoServer({ host: "127.0.0.1", port: 0, password: "test-passwort-lang", allowedHosts: [] }, { log: line => logs.push(line) });
  const origin = demo.server.url;
  const request = (path: string, method = "GET", body?: unknown, bearer?: string) => fetch(origin + path, {
    method, headers: bearer ? { authorization: `Bearer ${bearer}` } : { origin }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  try {
    const device = await (await request("/api/devices", "POST", { name: "Simulator" })).json();
    const address = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex");
    expect((await request("/api/push/apns", "POST", { token: address, name: address.slice(0, 40), appVersion: "1", environment: "sandbox" }, device.token)).status).toBe(201);
    expect((await request(`/api/push/subscriptions/${device.id}`, "PATCH", { settings: { preview: true, notices: true } })).status).toBe(200);
    const { conversation } = await (await request("/api/conversations", "POST", { agent: "general" })).json();
    const content = "Erfundene Demo-Meldung " + crypto.randomUUID();
    expect(demo.receiveNotice(conversation.id, "pipeline", content)).toBe(true);
    let messages: any[] = [];
    for (let i = 0; i < 100; i++) {
      messages = (await (await request("/api/demo/apns", "GET", undefined, device.token)).json()).messages;
      if (messages.length && logs.some(line => line.includes("APNs (notice)"))) break;
      await Bun.sleep(10);
    }
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({ environment: "sandbox", payload: { category: "notice", conversationId: conversation.id, url: `/#/gespraech/${conversation.id}` } });
    expect(JSON.stringify(messages)).toContain(content);
    expect(JSON.stringify(messages)).not.toContain(address);
    expect(logs.some(line => line.includes("APNs (notice)"))).toBe(true);
    for (const hidden of [address, address.slice(0, 40), content, device.token]) expect(logs.join()).not.toContain(hidden);
    expect((await request("/api/demo/apns", "POST", {})).status).toBe(405);
    await request(`/api/devices/${device.id}`, "DELETE");
    expect((await request("/api/demo/apns", "GET", undefined, device.token)).status).toBe(401);
  } finally { await demo.stop(); }
});

test("Demo-Speicher begrenzt auf 100, Knopfvertrag und Stopp", async () => {
  const demo = createDemoApns();
  const target = { token: "ab", environment: "sandbox" as const };
  const message = { title: "Demo", body: "Frage", tag: "c-dm", url: "/#/gespraech/dm", conversationId: "dm", choiceId: "one", category: "choice" as const, buttons: [{ key: "ok", label: "Ja" }], requiresUnlock: true };
  for (let i = 0; i < 101; i++) await demo.sender.send(target, message);
  expect(demo.list()).toHaveLength(100);
  expect(demo.list()[0].payload).toMatchObject({ aps: { "mutable-content": 1, category: "choice" }, buttons: message.buttons, requiresUnlock: true });
  expect((await demo.sender.send(target, message, () => false)).status).toBe("error");
  demo.sender.close();
  expect(demo.list()).toEqual([]);
  expect((await demo.sender.send(target, message)).status).toBe("error");
});
