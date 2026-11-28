// Issue #609: öffentliche Texte neutral; Telegram-Merkmal nur hinter dem Login.
import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GOAL_TEXT, HELP_TEXT } from "../src/lib/commands/builtin";
import { telegramStep } from "../src/setup/steps/telegram";
import { createWebServer } from "../src/web/server";

const forbidden = /erscheint auch (?:als Topic )?in Telegram|wie in Telegram|älteren Web-Gesprächen/i;

test.each([
  [false, null], [true, null], [true, "-1001234567890"],
] as const)("API und Texte: Telegram %s, Forum-Gruppe %s", async (configured, groupId) => {
  const dir = await mkdtemp(join(tmpdir(), "tybo-web-telegram-mode-"));
  const password = "test-passwort-lang";
  const server = await createWebServer({ host: "127.0.0.1", port: 0, password, allowedHosts: [] }, {
    dataDir: join(dir, "web"), sessionFile: join(dir, "sessions.json"), log: () => {},
    telegramConfigured: configured,
    telegram: {
      listConversations: async () => ({ dm: { id: "dm", title: "Direktchat", agent: "general", lastActivity: null }, topics: [] }),
      getConversation: async () => null,
      history: async () => ({ messages: [], hasMore: false }),
      groupChatId: () => groupId,
    },
  });
  try {
    const login = await fetch(`${server.url}/login`);
    expect(login.headers.get("content-security-policy")).not.toContain("unsafe-inline");
    const html = await login.text();
    expect(html).toContain("Dein Assistent im Browser.");
    expect(html).not.toMatch(forbidden);
    expect(html).not.toContain("telegramConfigured");
    expect((await fetch(`${server.url}/api/conversations`)).status).toBe(401);
    const auth = await fetch(`${server.url}/api/login`, {
      method: "POST", headers: { origin: server.url }, body: JSON.stringify({ password }),
    });
    const headers = { cookie: auth.headers.get("set-cookie")!.split(";")[0] };
    const list = await (await fetch(`${server.url}/api/conversations`, { headers })).json();
    expect(list.telegramConfigured).toBe(configured);
    expect(list.telegram.dm.id).toBe("dm");
    expect(list.telegram.chatId ?? null).toBe(groupId);
    const index = await (await fetch(`${server.url}/`, { headers })).text();
    expect(index).not.toMatch(forbidden);
  } finally {
    await server.stop();
    await rm(dir, { recursive: true, force: true });
  }
});

test("Einrichtung, /help und /goal: WebUI möglich, keine Telegram-Zusage", () => {
  expect(telegramStep.description).toContain("Ohne Telegram erreichst du");
  expect(telegramStep.description).toContain("über die WebUI");
  for (const text of [telegramStep.description, HELP_TEXT, ...Object.values(GOAL_TEXT).filter(v => typeof v === "string"),
    GOAL_TEXT.stopped("Testziel"), GOAL_TEXT.gateAdded("true"), GOAL_TEXT.maxSet(3), GOAL_TEXT.set("general", 3, "Testziel")]) {
    expect(text).not.toMatch(forbidden);
  }
  expect(HELP_TEXT).toContain("/goal <text>");
  expect(HELP_TEXT).not.toContain("dieses Topics");
});
