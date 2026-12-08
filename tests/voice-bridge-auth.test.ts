/** Tokenprüfung am Handler, ohne Server-Einstieg, Netz oder Rufnummernanruf. */
import { describe, expect, test } from "bun:test";
import { handleBridge, type BridgeEnv, type BridgeHooks } from "../src/lib/voice-bridge/bridge";

const env: BridgeEnv = { VOICE_BRIDGE_TOKEN: "bridge-test-token", VOICE_ANTHROPIC_API_KEY: "test-key" };

describe("Sprach-Brücke: gemeinsame Bearer-Prüfung", () => {
  test.each([undefined, "", "Bearer bridge-test-tokex", "Bearer falsch", "Basic bridge-test-token", "bridge-test-token"])(
    "fehlender oder falscher Request-Nachweis %s: 401 vor JSON und Hooks", async authorization => {
      let reads = 0;
      const req = new Request("https://bridge.test/v1/chat/completions", {
        method: "POST", body: "kein JSON", headers: authorization ? { authorization } : {},
      });
      req.json = async () => { reads++; throw new Error("JSON darf nicht gelesen werden"); };
      const hooks: BridgeHooks = { loadContext: async () => { reads++; return "privat"; } };
      const res = await handleBridge(req, env, hooks, () => { reads++; });
      expect(res.status).toBe(401);
      expect(await res.text()).toBe("Unauthorized");
      expect(reads).toBe(0);
    },
  );

  test("kein konfiguriertes Brücken-Token: 503 vor dem JSON-Lesen", async () => {
    let reads = 0;
    const req = new Request("https://bridge.test/v1/chat/completions", {
      method: "POST", body: "kein JSON", headers: { authorization: "Bearer bridge-test-token" },
    });
    req.json = async () => { reads++; throw new Error("JSON darf nicht gelesen werden"); };
    const res = await handleBridge(req, { ...env, VOICE_BRIDGE_TOKEN: "" }, {}, () => { reads++; });
    expect(res.status).toBe(503);
    expect(await res.text()).toBe("Integration not configured");
    expect(reads).toBe(0);
  });

  test("gültiges Token erreicht die Rufnummernprüfung", async () => {
    const req = new Request("https://bridge.test/v1/chat/completions", {
      method: "POST", body: JSON.stringify({ messages: [] }), headers: { authorization: "Bearer bridge-test-token" },
    });
    const res = await handleBridge(req, env, {}, () => {});
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    expect(await res.text()).toContain("Dieser Anschluss ist privat");
  });

  test("health bleibt ohne Request-Token und ohne eingerichtetes Token erreichbar", async () => {
    for (const token of [env.VOICE_BRIDGE_TOKEN, ""]) {
      const res = await handleBridge(new Request("https://bridge.test/health"), { ...env, VOICE_BRIDGE_TOKEN: token }, {}, () => {});
      expect(res.status).toBe(200);
      expect(await res.text()).toBe("ok");
    }
  });
});
