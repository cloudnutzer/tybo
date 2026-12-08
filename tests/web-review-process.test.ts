import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { REVIEW_REPLY, REVIEW_REPLY_EN } from "../src/web/review-chat";
import { REVIEW_WELCOME, REVIEW_WELCOME_EN } from "../src/web/review-data";
import { REVIEW_PASSWORD, reviewProject, startReviewProcess, tunnelHeaders, waitForReview } from "./web-review-fixture";

async function login(url: string) {
  const response = await fetch(url + "/api/login", {
    method: "POST", headers: tunnelHeaders(), body: JSON.stringify({ password: REVIEW_PASSWORD }),
  });
  expect(response.status).toBe(200);
  const cookie = response.headers.get("set-cookie")!.split(";")[0];
  return { cookie, headers: tunnelHeaders({ cookie }) };
}

const request = (url: string, path: string, headers: Record<string, string>, body?: unknown) =>
  fetch(url + path, { method: body === undefined ? "GET" : "POST", headers, body: body === undefined ? undefined : JSON.stringify(body) });

test("eigener Einstieg startet ohne Bot-Datei, verlangt Login und räumt bei SIGTERM seine Temp-Ablage auf", async () => {
  const p = await reviewProject();
  let process: Awaited<ReturnType<typeof startReviewProcess>> | undefined;
  try {
    process = await startReviewProcess(p);
    expect(existsSync(join(p.project, "src/bot.ts"))).toBe(false);
    expect((await fetch(process.url + "/api/me")).status).toBe(401);
    expect((await readdir(p.temp)).filter(name => name.startsWith("tybo-web-demo-"))).toHaveLength(1);
    const stopped = await process.stop();
    expect(stopped.code).toBe(0);
    expect(stopped.log).toContain("Prüf-Server bereit");
    expect(await readdir(p.temp)).toEqual([]);
    expect(existsSync(join(p.project, "data"))).toBe(false);
    expect(existsSync(join(p.cwd, "data"))).toBe(false);
  } finally { await process?.stop(); await rm(p.root, { recursive: true, force: true }); }
});

test("Auslieferungs-Einstieg liefert mit echter 20-Sekunden-Frist läuft und legt danach die englische Antwort ab", async () => {
  const p = await reviewProject();
  let child: Awaited<ReturnType<typeof startReviewProcess>> | undefined;
  try {
    child = await startReviewProcess(p);
    const browser = await login(child.url);
    const paired = await request(child.url, "/api/devices", browser.headers, { name: "Prüfgerät" });
    const device = await paired.json() as { token: string };
    const bearer = tunnelHeaders({ authorization: `Bearer ${device.token}` });
    delete (bearer as Record<string, string>).origin;
    const response = await request(child.url, "/api/ask", bearer, { text: "[slow] [en] Show the delayed demo reply" });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "läuft", conversationId: "dm" });
    await waitForReview(async () => {
      const history = await (await request(child!.url, "/api/conversations/dm/messages", bearer)).json();
      return history.messages.some((m: { text: string }) => m.text === REVIEW_REPLY_EN);
    });
  } finally { await child?.stop(); await rm(p.root, { recursive: true, force: true }); }
});

for (const signal of ["SIGTERM", "SIGKILL"] as const) {
  test(`echter Neustart nach ${signal}: frischer Bestand, alte Zugänge ungültig, keine Inhalte oder Tokens im Log und kein data/`, async () => {
    const p = await reviewProject();
    let child: Awaited<ReturnType<typeof startReviewProcess>> | undefined;
    const logs: string[] = [];
    const markers = Array.from({ length: 5 }, () => crypto.randomUUID());
    const [question, shared, content, deviceName, wrongPassword] = markers;
    try {
      child = await startReviewProcess(p);
      const oldDir = (await readdir(p.temp))[0];
      const denied = await request(child.url, "/api/login", tunnelHeaders(), { password: wrongPassword });
      expect(denied.status).toBe(401);
      const browser = await login(child.url);
      const paired = await request(child.url, "/api/devices", browser.headers, { name: deviceName });
      expect(paired.status).toBe(201);
      const device = await paired.json() as { token: string };
      const bearer = tunnelHeaders({ authorization: `Bearer ${device.token}` });
      delete (bearer as Record<string, string>).origin;
      const messages = async () => (await (await request(child!.url, "/api/conversations/dm/messages", bearer)).json()).messages as { text: string; attachments?: { id: string }[] }[];
      const initial = await (await request(child.url, "/api/conversations", bearer)).json();

      const inbox = new FormData();
      inbox.set("text", shared);
      inbox.set("fileOnly", "true");
      inbox.append("files", new Blob([content]), `${shared}.txt`);
      expect((await fetch(child.url + "/api/inbox", {
        method: "POST", headers: { ...bearer, "idempotency-key": crypto.randomUUID() }, body: inbox,
      })).status).toBe(202);
      await waitForReview(async () => (await messages()).some(m => m.text.includes(shared)));
      const attachment = (await messages()).find(m => m.text.includes(shared))!.attachments![0].id;
      const attachmentPath = `/api/conversations/dm/attachments/${attachment}`;
      expect(await (await request(child.url, attachmentPath, bearer)).text()).toBe(content);
      const answered = await request(child.url, "/api/ask", bearer, { text: question });
      expect(await answered.json()).toMatchObject({ status: "fertig", text: REVIEW_REPLY });
      expect((await messages()).some(m => m.text === question)).toBe(true);
      // Auch den Web-Startbestand verändern, damit der Neustart mehr als den Direktchat prüft.
      const seeded = initial.conversations[0].id;
      expect((await fetch(child.url + `/api/conversations/${seeded}`, { method: "DELETE", headers: bearer })).status).toBe(200);
      expect(existsSync(join(p.project, "data"))).toBe(false);
      expect(existsSync(join(p.cwd, "data"))).toBe(false);

      const stopped = await child.stop(signal);
      logs.push(stopped.log);
      expect(stopped.code === 0).toBe(signal === "SIGTERM");
      expect(await readdir(p.temp)).toEqual(signal === "SIGKILL" ? [oldDir] : []);

      child = await startReviewProcess(p);
      expect((await readdir(p.temp)).filter(dir => dir !== oldDir)).toHaveLength(1);
      for (const headers of [browser.headers, bearer]) {
        expect((await request(child.url, "/api/me", headers)).status).toBe(401);
        expect((await request(child.url, "/api/ask", headers, { text: question })).status).toBe(401);
      }
      const fresh = await login(child.url);
      expect(fresh.cookie).not.toBe(browser.cookie);
      expect(await (await request(child.url, "/api/devices", fresh.headers)).json()).toEqual({ devices: [] });
      const restored = await (await request(child.url, "/api/conversations", fresh.headers)).json();
      expect(restored.conversations.map((c: { title: string }) => c.title).sort()).toEqual(["Demo: Deutsch", "Demo: English"]);
      expect(restored.conversations.some((c: { id: string }) => c.id === seeded)).toBe(false);
      const dm = await (await request(child.url, "/api/conversations/dm/messages", fresh.headers)).json();
      expect(dm.messages.map((m: { text: string }) => m.text)).toEqual([REVIEW_WELCOME, REVIEW_WELCOME_EN]);
      expect((await request(child.url, attachmentPath, fresh.headers)).status).toBe(404);
      expect(existsSync(join(p.project, "data"))).toBe(false);
      expect(existsSync(join(p.cwd, "data"))).toBe(false);
      logs.push((await child.stop()).log);
      for (const value of [...markers, REVIEW_PASSWORD, device.token, browser.cookie.split("=")[1], fresh.cookie.split("=")[1]]) {
        expect(logs.join("\n")).not.toContain(value);
      }
      expect(logs.join("\n")).toContain("Prüf-Server bereit");
    } finally { await child?.stop(); await rm(p.root, { recursive: true, force: true }); }
  });
}
