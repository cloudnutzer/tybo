/** #822: echter Wissenspfad bis zur Antwort, Anbieter und Datenbank nur als HTTP-Attrappen. */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { runJsonTurn } from "../src/lib/chat-turn";
import { buildResumePrompt } from "../src/lib/prompt-builder";
import { markSupabaseUnavailable, resetSupabaseAvailability } from "../src/lib/supabase-request";
import { clearRegistryCache } from "../supabase/functions/_shared/embedding";
import { useFakeSupabase } from "./supabase-fixture";

const VARS = ["OPENAI_API_KEY", "EMBEDDING_PROVIDER", "EMBEDDING_MODEL", "TYBO_SUPABASE_TIMEOUT_MS"];
type Mode = "ok" | "embedding-error" | "embedding-hangs" | "rpc-error" | "rpc-hangs";
let mode: Mode;
let fake: ReturnType<typeof useFakeSupabase>;
let saved: Record<string, string | undefined>;
let prompt: string;
let recorded: string[] | undefined;

beforeEach(() => {
  saved = Object.fromEntries(VARS.map(key => [key, process.env[key]]));
  mode = "ok";
  prompt = "";
  recorded = undefined;
  clearRegistryCache();
  resetSupabaseAvailability();
  fake = useFakeSupabase({ respond: request => {
    if (request.url.pathname === "/rest/v1/rpc/embedding_provider_status") {
      return Response.json({ state: "festgehalten", provider: "openai", model: "text-embedding-3-small" });
    }
    if (request.url.pathname === "/v1/embeddings") {
      if (mode === "embedding-error") return Response.json({}, { status: 503 });
      if (mode === "embedding-hangs") return new Promise<Response>(() => {});
      return Response.json({ data: [{ embedding: [1, ...Array(1535).fill(0)] }] });
    }
    if (request.url.pathname === "/rest/v1/rpc/knowledge_context") {
      if (mode === "rpc-error") return Response.json({}, { status: 500 });
      if (mode === "rpc-hangs") return new Promise<Response>(() => {});
      return Response.json([{ id: "k-neu", category: "learning", title: "Gespeicherte Recherche", content: "Die Option fehlt.",
        reason: "semantic", similarity: 0.54, stage: 2 }]);
    }
  } });
  process.env.OPENAI_API_KEY = "test-embedding-key";
  process.env.EMBEDDING_PROVIDER = "openai";
  process.env.EMBEDDING_MODEL = "text-embedding-3-small";
  process.env.TYBO_SUPABASE_TIMEOUT_MS = "60";
});

afterEach(() => {
  fake.restore();
  for (const key of VARS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
  clearRegistryCache();
  resetSupabaseAvailability();
});

async function turn(userMessage = "Kann ich die Suchleiste im Notizprogramm abschalten?") {
  const answer = await runJsonTurn({
    userMessage, chatId: "wissens-test", agentName: "general", engine: "claude",
    sink: { progress() {}, notice() {}, start() {}, finish() {} },
    deps: {
      isSessionModeEnabled: () => true,
      sessionEpoch: () => 0,
      getSettings: () => ({}),
      getAgentConfig: () => undefined,
      takeCallRecap: () => undefined,
      getResumableSession: async () => ({ key: "dm:wissens-test:general", agentName: "general", engine: "claude",
        engineSessionId: "S-wissen", model: "", startedAt: 1, lastActivity: Date.now(), messageCount: 2, shownKnowledgeIds: ["k-alt"] }),
      buildResumePrompt: opts => buildResumePrompt(opts, {
        recentIds: async () => [], memorySince: async () => "", followUp: async () => ({ messages: [], facts: [] }),
      }),
      getEngine: () => ({ id: "claude", describe: () => "Testmotor", run: async request => {
        prompt = request.prompt;
        expect(request.resumeSessionId).toBe("S-wissen");
        return { engine: "claude", sessionId: "S-wissen", text: "Testantwort", isError: false };
      } }),
      recordSessionTurn: async (_key, _agent, _model, _engine, _session, _watermark, _epoch, _facts, knowledge) => {
        recorded = knowledge;
        return true;
      },
      log: async () => {},
    },
  });
  expect(answer).toBe("Testantwort");
}

const callsTo = (path: string) => fake.requests.filter(request => request.url.pathname === path);

test("Standardquellen: ein Embedding und eine Wissens-RPC liefern den Abschnitt und die IDs", async () => {
  await turn();
  expect(prompt).toContain("## RELEVANT KNOWLEDGE");
  expect(prompt).toContain("Die Option fehlt.");
  expect(recorded).toEqual(["k-alt", "k-neu"]);
  expect(callsTo("/v1/embeddings")).toHaveLength(1);
  expect(callsTo("/rest/v1/rpc/knowledge_context")).toHaveLength(1);
  expect(JSON.parse(callsTo("/rest/v1/rpc/knowledge_context")[0].body)).toMatchObject({
    p_per_category: 0, p_per_term: 0, p_terms: [], p_matches: 5, match_threshold: 0.5,
  });
});

for (const failure of ["embedding-error", "embedding-hangs", "rpc-error", "rpc-hangs"] as const) {
  test(`${failure}: Antwort kommt ohne Abschnitt und ohne neue IDs innerhalb der Turn-Frist`, async () => {
    mode = failure;
    const start = performance.now();
    await turn();
    expect(performance.now() - start).toBeLessThan(600);
    expect(prompt).not.toContain("## RELEVANT KNOWLEDGE");
    expect(recorded).toEqual(["k-alt"]);
    expect(callsTo("/v1/embeddings")).toHaveLength(1);
    expect(callsTo("/rest/v1/rpc/knowledge_context")).toHaveLength(failure.startsWith("embedding") ? 0 : 1);
    expect(callsTo("/rest/v1/knowledge")).toEqual([]);
  });
}

test("bekannte Datenbankstörung: weder Embedding noch RPC, Antwort kommt", async () => {
  markSupabaseUnavailable();
  await turn();
  expect(prompt).not.toContain("## RELEVANT KNOWLEDGE");
  expect(recorded).toEqual(["k-alt"]);
  expect(fake.requests).toEqual([]);
});

test("leerer Suchtext: weder Embedding noch RPC, Antwort kommt", async () => {
  await turn("  \n\t ");
  expect(prompt).not.toContain("## RELEVANT KNOWLEDGE");
  expect(recorded).toEqual(["k-alt"]);
  expect(fake.requests).toEqual([]);
});
