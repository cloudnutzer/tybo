import { BRAND } from "./brand";
import { reserveBudget, settleBudget } from "./lib/daily-budget";
/**
 * Voice-Bridge: tybo im Echtzeitmodus fuer den ElevenLabs-Agenten (Name aus VOICE_AGENT_NAME, Standard BRAND.name).
 *
 * ElevenLabs (Custom LLM) -> https://bridge.example.com (eigener Cloudflare Tunnel)
 *   -> dieser Prozess (Port 8013) -> claude-opus-5 via Anthropic Messages API
 *
 * Anschlüsse an tybo (siehe docs/sprechen.md, Sprach-Brücke und Gedächtnisstufen):
 * Nur nach persönlichem Nachweis: am Altweg Nummer plus Gesprächs-PIN oder
 * angerufene Nummer auf der Liste, bei Rezepten deren Stufe voll. Bis SA3-2
 * bleibt pinConfirmed produktiv ungesetzt: eingehend ohne Rezept immer neutral.
 *   - Kontext: general-Agent-Prompt + profile.md + letzte 20 Nachrichten (10 Min Cache), Memory frisch je Anfrage
 *   - Tools:   history_search aus der Built-in-Registry (lokal ausgefuehrt)
 *   - Historie: jeder persönliche Turn per saveMessage (type voice_call)
 *   - Denkauftrag: POST /process an den laufenden Bot, Antwort kommt in Telegram
 *   - Anlass:  ausgehende Anrufe aus der Anrufliste des Bots (src/lib/phone/bridge-note.ts)
 *   - Rezepte: Kopf x-tybo-rezept, was ein Gespraech bekommt, bestimmt die Stufe (src/lib/voice-bridge/recipes.ts)
 *   - Ablehnungen: maskiertes Log je Zug, Outbox-Meldung höchstens stündlich,
 *     Zustand in data/voice-bridge-denied-access.json übersteht Neustarts
 *
 * Start: bun run src/voice-bridge.ts   (launchd: ai.tybo.voice-bridge)
 */

import { join } from "path";
import { loadEnv } from "./lib/env";

await loadEnv(join(process.cwd(), ".env"));

// Dynamische Imports: erst nach loadEnv, weil die Module process.env beim Laden lesen.
const { deepThinkText, errorLabel, handleBridge } = await import("./lib/voice-bridge/bridge");
const { createRecipeResolver } = await import("./lib/voice-bridge/recipes");
const { createDeniedAccessNotifier } = await import("./lib/voice-bridge/denied-access");
const { spokenText } = await import("./lib/voice-brain/tags");
const { createVoiceContext, VOICE_CONTEXT_TTL_MS } = await import("./lib/voice-brain/context");
const { realRecentJobs } = await import("./lib/voice-brain/jobs");
const { voiceAgentName } = await import("./lib/voice-agent-name");
type BridgeEnv = import("./lib/voice-bridge/bridge").BridgeEnv;
type BridgeHooks = import("./lib/voice-bridge/bridge").BridgeHooks;
await import("./lib/tools/index");
const { getBuiltinTool, callBuiltinTool } = await import("./lib/tools/registry");
const { getUserProfile } = await import("./agents/base");
const { default: generalAgent } = await import("./agents/general");
const { getFreshMemoryContext } = await import("./lib/memory");
const { processVoiceIntents } = await import("./lib/intent-gate");
const { setReviewNotifier } = await import("./lib/session-distill");
const { createReviewNotifier } = await import("./lib/review-choices");
const { createTelegramChoices } = await import("./lib/telegram-choices");
const { Api } = await import("grammy");
type TurnTools = import("./lib/turn-tools").TurnTools;
const { storeOr } = await import("./lib/store");
// Anlass ausgehender Anrufe (Issue #366): Anrufliste des Bots, je Turn frisch gelesen
const { callNote } = await import("./lib/phone/bridge-note");
const { createPhoneLedger, phoneLedgerPath } = await import("./lib/phone/ledger");
const phoneLedger = createPhoneLedger(phoneLedgerPath());
type StoredMessage = import("./lib/store/types").Message;
// Speicher (Issue #314): ohne Datenbank leer bzw. false
const getRecentMessages = (chatId: string, limit: number, topicId?: number | null) =>
  storeOr([], store => store.messages.recent(chatId, limit, topicId));
const saveMessage = (message: StoredMessage) => storeOr(false, store => store.messages.save(message));

const PORT = parseInt(process.env.VOICE_BRIDGE_PORT || "8013", 10);
const CHAT_ID = process.env.TELEGRAM_USER_ID || "";
const BOT_PROCESS_URL = `http://localhost:${process.env.HEALTH_PORT || "3000"}/process`;
// Bearer-Token für /process im Bot-Prozess (Deep Thinking); leer = nicht eingerichtet
const GATEWAY_SECRET = process.env.GATEWAY_SECRET ?? "";
const LOCAL_TOOL_NAMES = ["history_search"];

const env: BridgeEnv = {
  VOICE_ANTHROPIC_API_KEY: process.env.VOICE_ANTHROPIC_API_KEY || "",
  VOICE_BRIDGE_TOKEN: process.env.VOICE_BRIDGE_TOKEN || "",
  VOICE_MODEL: process.env.VOICE_MODEL,
  VOICE_DEFAULT_EFFORT: process.env.VOICE_DEFAULT_EFFORT,
  VOICE_AGENT_NAME: process.env.VOICE_AGENT_NAME,
  VOICE_ALLOWED_CALLERS: process.env.VOICE_ALLOWED_CALLERS || process.env.USER_PHONE_NUMBER,
  VOICE_ALLOW_UNIDENTIFIED: process.env.VOICE_ALLOW_UNIDENTIFIED,
  VOICE_DEFAULT_COUNTRY_CODE: process.env.VOICE_DEFAULT_COUNTRY_CODE,
};

if (!env.VOICE_ANTHROPIC_API_KEY) console.error("[voice-bridge] VOICE_ANTHROPIC_API_KEY fehlt in .env");
if (!env.VOICE_BRIDGE_TOKEN) console.error("[voice-bridge] VOICE_BRIDGE_TOKEN fehlt in .env");
if (!env.VOICE_ALLOWED_CALLERS) console.error("[voice-bridge] Keine Rufnummer freigeschaltet (VOICE_ALLOWED_CALLERS oder USER_PHONE_NUMBER): alle Anrufe werden abgewiesen");

// ---------------------------------------------------------------------------
// Kontext: Profil und Verlauf einmal pro Gespraech (10 Min Cache), Memory frisch je Anfrage
// ---------------------------------------------------------------------------

const voiceContext = createVoiceContext({
  agent: generalAgent,
  ttlMs: VOICE_CONTEXT_TTL_MS,
  deps: {
    getUserProfile,
    getMemoryContext: getFreshMemoryContext,
    getRecentMessages,
    // Aufträge aus allen Gesprächen (Issue #914), wie im Telefonhörer
    getRecentJobs: realRecentJobs(),
    timeZone: process.env.USER_TIMEZONE,
    log: (line) => console.log(`[voice-bridge] ${line}`),
  },
});

const loadContext = () => voiceContext.load(CHAT_ID);

// ---------------------------------------------------------------------------
// Lokale Tools aus der Built-in-Registry
// ---------------------------------------------------------------------------

function localTools() {
  return LOCAL_TOOL_NAMES.map((name) => getBuiltinTool(name))
    .filter((t): t is NonNullable<typeof t> => !!t && t.isAvailable())
    .map((t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema }));
}

async function runLocalTool(name: string, input: Record<string, unknown>): Promise<string> {
  const started = Date.now();
  const result = await callBuiltinTool(name, input);
  console.log(`[voice-bridge] Tool ${name} in ${Date.now() - started} ms${result.isError ? " (Fehler)" : ""}`);
  return result.content.slice(0, 6000);
}

// ---------------------------------------------------------------------------
// Historie + Intent-Tags
// ---------------------------------------------------------------------------

// Merk-Vorschlaege aus Turns mit fremden Inhalten (Issue #53, #117): eigener
// Prozess ohne pollenden Bot. Die Rueckfrage kommt in dasselbe Register
// (data/choices.json), Versand und Festhalten wie im Bot (sendChoice ueber die
// Bot-API); Klicks aus Telegram und Browser beantwortet der laufende Bot
const reviewChoices = createTelegramChoices({ api: new Api(process.env.TELEGRAM_BOT_TOKEN || ""), owner: CHAT_ID });
setReviewNotifier(createReviewNotifier({ sendChoice: (choice) => reviewChoices.sendChoice(choice) }));
// Auswahl bei mehrdeutigen DONE/CANCEL/FORGET (Issue #316): Frage ins Register, den Klick beantwortet der Bot
const { setMemoryAsker, setMemoryFailureNotice } = await import("./lib/memory");
const { createMemoryAsker, createMemoryChoices } = await import("./lib/memory/choices");
const { sendAndRecord } = await import("./lib/outbox");
setMemoryAsker(createMemoryAsker({ sendChoice: (choice) => reviewChoices.sendChoice(choice) }));
// Nicht gespeicherte Ziele (Issue #518): Meldung im Direktchat
setMemoryFailureNotice(createMemoryChoices({ sendAndRecord: (input) => sendAndRecord(input), dmChatId: () => CHAT_ID || undefined }).failureNotice);

async function persistTurn(userText: string, assistantRaw: string, tools: TurnTools): Promise<void> {
  if (!CHAT_ID) return;
  const spoken = spokenText(assistantRaw);
  await saveMessage({ chat_id: CHAT_ID, role: "user", content: userText, metadata: { type: "voice_call", agent: "general" } });
  if (spoken) {
    await saveMessage({ chat_id: CHAT_ID, role: "assistant", content: spoken, metadata: { type: "voice_call", agent: "general" } });
  }
  const outcome = await processVoiceIntents(assistantRaw, tools, CHAT_ID).catch((err) => {
    console.error(`[voice-bridge] processIntents: ${errorLabel(err)}`);
    return "none" as const;
  });
  if (outcome === "applied") voiceContext.invalidate(CHAT_ID); // Kontextrahmen beim nächsten Abruf neu aufbauen
}

// ---------------------------------------------------------------------------
// Denkauftrag: an den laufenden Bot, Antwort kommt ueber die normale Pipeline
// ---------------------------------------------------------------------------

async function deepThink(question: string): Promise<void> {
  const text = deepThinkText(question, voiceAgentName(env));
  if (!GATEWAY_SECRET || !CHAT_ID) {
    // Der Fehler selbst landet ohne Text im Log (errorLabel)
    console.error("[voice-bridge] Denkauftrag braucht GATEWAY_SECRET und TELEGRAM_USER_ID");
    throw new Error("Denkauftrag nicht eingerichtet");
  }
  const res = await fetch(BOT_PROCESS_URL, {
    method: "POST",
    headers: { "content-type": "application/json", ...(GATEWAY_SECRET ? { authorization: `Bearer ${GATEWAY_SECRET}` } : {}) },
    body: JSON.stringify({ text, chatId: CHAT_ID }),
  });
  if (!res.ok) {
    console.error(`[voice-bridge] Denkauftrag: Bot /process antwortet ${res.status}`);
    throw new Error("Denkauftrag abgelehnt");
  }
  console.log(`[voice-bridge] Denkauftrag an ${BRAND.name} uebergeben`);
}

// ---------------------------------------------------------------------------
// Server
// ---------------------------------------------------------------------------

const hooks: BridgeHooks = { loadContext, localTools, runLocalTool, persistTurn, deepThink,
  // pinConfirmed bleibt für Altweg und Rezeptweg bis SA3-2 ungesetzt.
  resolveRecipe: createRecipeResolver({ token: env.VOICE_BRIDGE_TOKEN }),
  personalAccessDenied: createDeniedAccessNotifier({
    stateFile: join(process.cwd(), "data", "voice-bridge-denied-access.json"),
    send: sendAndRecord,
  }),
  callNote: (ids) => callNote(phoneLedger, ids),
  reserveRequest: () => { const id = reserveBudget("voice", Number(process.env.VOICE_REQUEST_RESERVATION_USD || "1")); return (actualUsd?: number) => settleBudget(id, actualUsd); },
};

Bun.serve({
  hostname: process.env.VOICE_BRIDGE_HOST || "127.0.0.1",
  maxRequestBodySize: 256 * 1024,
  port: PORT,
  idleTimeout: 255,
  async fetch(req) {
    const started = Date.now();
    const res = await handleBridge(req, env, hooks, (p) => {
      p.catch((err) => console.error(`[voice-bridge] Hintergrund: ${errorLabel(err)}`));
    });
    if (new URL(req.url).pathname.endsWith("/chat/completions")) {
      console.log(`[voice-bridge] Turn gestartet (${res.status}) nach ${Date.now() - started} ms`);
    }
    return res;
  },
});

console.log(
  `[voice-bridge] laeuft auf :${PORT} (Modell ${env.VOICE_MODEL || "claude-opus-5"}, Effort ${env.VOICE_DEFAULT_EFFORT || "medium"}, Tools: ${localTools().map((t) => t.name).join(", ") || "keine"})`
);
