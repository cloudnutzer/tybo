/**
 * Issue #36, Checkbox 5: Verdrahtung. startWebUi reicht Einstellungen,
 * Anweisungen und Modell-Listen an createServer weiter; die echten Ports
 * übergibt startBotWeb (tests/app-bot-web.test.ts).
 */

import { describe, expect, test } from "bun:test";
import { join, resolve } from "node:path";
import { botInstructions, botSettings } from "../src/web/bot-settings";
import { createModelCatalog } from "../src/web/models";
import type { WebServer, WebServerDeps } from "../src/web/server";
import { startWebUi } from "../src/web/startup";

const repo = resolve(import.meta.dir, "..");

describe("startWebUi", () => {
  test("reicht settings, instructions und models an createServer weiter", async () => {
    const models = createModelCatalog({ fetch: async () => Response.json({}) });
    const onSettingsSaved = async () => {};
    let received: WebServerDeps | null = null;
    const server = await startWebUi({
      env: { WEB_ENABLED: "true", WEB_PASSWORD: "test-passwort-lang" },
      chat: { runTurn: async () => ({ text: "" }), stop() {} },
      settings: botSettings,
      onSettingsSaved,
      instructions: botInstructions,
      models,
      createServer: async (_config, deps) => {
        received = deps;
        return { url: "http://127.0.0.1:3100", eventStreamCount: () => 0, stop: async () => {} } as WebServer;
      },
      log: () => {},
      lanAddresses: () => [],
    });
    expect(server).not.toBeNull();
    expect(received!.settings).toBe(botSettings);
    expect(received!.onSettingsSaved).toBe(onSettingsSaved);
    expect(received!.instructions).toBe(botInstructions);
    expect(received!.models).toBe(models);
  });
});

// Übergabe an startWebUi: Verhalten in tests/app-bot-web.test.ts (Issue #344)


describe("Server importiert src/lib nicht", () => {
  test("settings.ts, instructions.ts und models.ts ohne Importe aus src/lib, src/agents oder src/bot", async () => {
    for (const name of ["settings.ts", "engines.ts", "instructions.ts", "models.ts", "openrouter-key.ts", "server.ts", "file-routes.ts", "route-http.ts",
      "conversation-message-routes.ts", "conversation-action-routes.ts", "conversation-list-routes.ts",
      "conversation-routes.ts", "topic-routes.ts", "conversation-route-types.ts",
      "speech-routes.ts", "tts-routes.ts", "voice-routes.ts", "call-probe-routes.ts",
      "voice-agent-routes.ts", "voice-wizard-routes.ts",
      "server-access.ts", "server-api-routes.ts", "server-apis.ts", "server-call.ts",
      "server-conversations.ts", "server-http.ts", "server-lifecycle.ts", "server-listener.ts",
      "server-push.ts", "server-request.ts", "server-subscriptions.ts", "server-types.ts"]) {
      const src = await Bun.file(join(repo, "src", "web", name)).text();
      const imports = [...src.matchAll(/^import[^;]*from\s+"([^"]+)"/gm)].map(m => m[1]);
      for (const path of imports) {
        expect({ name, path, bad: /\.\.\/(lib|agents|bot)/.test(path) }).toEqual({ name, path, bad: false });
      }
    }
  });
});
