/**
 * Demo-Modus für Screenshots (Issue #5): web:dev mit WEB_DEV_DEMO=1.
 *
 * Legt ein frisches temporäres Verzeichnis an, schreibt dort eine
 * vorbereitete Beispiel-Unterhaltung hinein und startet den Web-Server mit
 * der Option demo. Vorhandene Gespräche und Sessions aus data/ werden weder
 * gelesen noch angezeigt. Beim Stoppen wird das Verzeichnis gelöscht.
 * Direktchat und Topics kommen aus einer Attrappe (createDemoTelegram), nie
 * aus dem echten Nachrichtenspeicher. Nachrichten „aus Telegram" simuliert
 * DemoServer.receiveTelegram (Issue #20, für den Browser-Durchlauf).
 * Topics anlegen, umbenennen, schließen und löschen (Issue #29) läuft über
 * die echte Topic-Verwaltung mit einer Telegram-Attrappe (createDemoTopics);
 * nichts geht nach Telegram. Seit Issue #30 ist das ältere Beispiel-Topic
 * „Archiv" geschlossen, die Rechte des Bots sind einstellbar (topicRights)
 * und neue Topics bekommen wie im Bot den Titel aus der ersten Nachricht.
 * Status und „Jetzt neu starten" (Issue #37) kommen aus createDemoStatus:
 * der Neustart wird nur im Speicher vermerkt, nie als echter Marker.
 * Einstellungen, Agenten-Anweisungen und Modell-Listen (Issue #38) kommen aus
 * createDemoSettings, createDemoInstructions und createDemoModels: nur im
 * Speicher, ohne Netzabruf, nie config/.
 * Der Agenten-Katalog (Issue #50) kommt aus createDemoAgentCatalog: im
 * Speicher, mit den Topics der Attrappe und der Einstellungs-Attrappe
 * verbunden (gelöschte Agenten fehlen dort sofort), nie config/agents.json.
 * Rückfrage-Knöpfe (Issue #115): im Topic „Strategie" eine offene und eine
 * erledigte Werkzeug-Freigabe aus createDemoChoices, einem Register nur im
 * Speicher; nie data/choices.json.
 */

import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { deflateSync } from "node:zlib";
import type { MessageSavedListener, SavedMessageEvent } from "../lib/store/events";
import type { TopicStateEntry } from "../lib/topic-state";
import { tmpdir } from "node:os";
import { BRAND } from "../brand";
import { join } from "node:path";
import { toApiAttachment, type ApiAttachment } from "./attachments";
import { toApiMessage, type MessageSource, type WebChat } from "./chat";
import type { WebConfig } from "./config";
import { assertReviewConfig } from "./review-config";
import { createReviewChat } from "./review-chat";
import { REVIEW_WELCOME, REVIEW_WELCOME_EN, reviewPresentation, seedReviewConversations } from "./review-data";
import { createFakeChat, FAKE_REPLY } from "./fake-chat";
import type { FileSource, FilesDeps } from "./files";
import type { NoticeFile } from "./notice";
import { createWebServer, DEMO_HOST, type WebServer } from "./server";
import { createDemoApns } from "./demo-apns";
import { agentLabel, FALLBACK_AGENT_NAMES } from "./agents";
import { AgentPortError, CATALOG_ID_PATTERN, type AgentCatalogPort, type TopicUsageEntry } from "./agent-catalog";
import { InstructionsChanged, type InstructionsPort } from "./instructions";
import { goalCardActions, type GoalCard, type GoalPort } from "./goals";
import { createChoicePort, type ChoicePort, type ChoiceRegister, type RegisterChoice, type RegisterDecideOutcome } from "./choices";
import { COMMANDS_TEXT, type CommandListEntry, type CommandPort } from "./commands";
import { CLAUDE_MODELS, type ModelCatalog } from "./models";
import type { OpenRouterKeyPort } from "./openrouter-key";
import type { EffectiveSettings, ModelAndEffort, SettingsData, SettingsPort, SpeechOptions, ValidateResult } from "./settings";
import type { LocalModeStatus, VoicePort } from "./voice";
import type { SpeechPort } from "./speech";
import { keyStatus, type StatusPort, type StatusEngineAvailability, type Supervisor } from "./status";
import { toolGapsResponse, type EngineTools } from "./tool-parity-types";
import { cleanEngineMessage, type ConversationEngineChoice, type ConversationEngineStage, type EngineAvailability, type EngineBlockView, type EnginePort, type EngineStageView, type EngineSwitchView } from "./engines";
import { UploadStore } from "./uploads";
import { ReviewUploadStore } from "./review-uploads";
import { createDemoInbox } from "./demo-inbox";
import { compareHistory, historyBefore } from "./inbox-history";
import { demoConversationFileRows, DEMO_FILES_TOPIC, writeDemoConversationFiles } from "./demo-conversation-files";
import { webFileMessage } from "./conversation-files";
import type { KeysPort } from "./keys";
import type { PushDeps } from "./push-api";
import type { RoutineActInput, RoutineHistoryInput, RoutineInput, RoutineListInput, RoutineRunInput, RoutinesPort } from "./routines";
import type { JobItem, JobsPort } from "./jobs";
import type { PipelinesPort } from "./pipelines";
import type { PipelineStatus, PipelineStatusFile } from "./pipeline-status";
import type { ThreadCloseReason, ThreadRecord, ThreadsPort } from "./threads";
import type { ReminderRecord, RemindersPort, UnconfirmedReminderRecord } from "./reminders";
import { ConversationStore, type ReplyInfo } from "./store";
import type { ConversationSessionReset } from "./session-reset";
import { createTopicManager, TopicAgentGone, type TelegramTopicApi, type TopicManager, type TopicRights, type TopicStatePort } from "./topics";
import {
  TELEGRAM_HISTORY_LIMIT,
  type TelegramApiMessage,
  type TelegramConversation,
  type TelegramConversationList,
  type TelegramLiveEvent,
  type TelegramLiveFeed,
  type TelegramTopicChangeEvent,
  type TelegramSource,
} from "./telegram";

export const DEMO_REPLY = [
  "## Vergleich der Varianten",
  "",
  "Hier die drei Optionen im Überblick. Die Tabelle ist absichtlich breit, damit man sieht, dass sie in sich scrollt.",
  "",
  "| Variante | Kosten pro Monat | Aufwand Einrichtung | Wartung | Datenschutz | Empfehlung |",
  "|---|---|---|---|---|---|",
  "| Lokal auf dem Mac | 0 Euro | gering | selten | alles bleibt zu Hause | für den Anfang |",
  "| Kleiner VPS | etwa 5 Euro | mittel | Updates monatlich | beim Anbieter | wenn der Mac oft schläft |",
  "| Hybrid | etwa 5 Euro plus API | hoch | zwei Systeme | gemischt | nur bei Bedarf |",
  "",
  "### Beispiel für die Einstellung",
  "",
  "```sh",
  "WEB_ENABLED=true WEB_HOST=127.0.0.1 WEB_PORT=3100 WEB_PASSWORD=ein-langes-passwort bun run start   # eine sehr lange Zeile zum Scrollen",
  "```",
  "",
  "### Nächste Schritte",
  "",
  "1. Passwort mit mindestens 12 Zeichen festlegen",
  "2. Port wählen, der noch frei ist",
  "3. Im Heimnetz nur mit `WEB_HOST=0.0.0.0` freigeben",
  "4. Im Browser `http://localhost:3100` öffnen",
  "5. Anmelden und die erste Nachricht schicken",
  "6. Auf dem Handy dieselbe Adresse mit der IP des Macs öffnen",
  "7. Lesezeichen auf dem Startbildschirm ablegen",
  "8. Nach einer Woche prüfen, ob alles rund läuft",
  "",
  "> Hinweis: Im Heimnetz läuft die Verbindung unverschlüsselt.",
  "",
  "Bei Fragen einfach weiterschreiben. [REMEMBER: Demo-Tag, darf nicht sichtbar sein]",
].join("\n");

/** Schreibt die Beispiel-Unterhaltung in einen leeren Speicher. */
export async function seedDemoConversation(store: ConversationStore): Promise<string> {
  // Älteres Gespräch mit einem anderen Agenten, damit Seitenleiste und
  // Agentenfarben im Screenshot sichtbar sind
  const older = await store.createConversation("research");
  await store.appendMessage(older.id, { role: "user", text: "Was kostet ein kleiner VPS im Monat?" });
  await store.appendMessage(older.id, { role: "assistant", text: "Meist **4 bis 6 Euro** im Monat für 2 vCPU und 4 GB RAM." });
  const conversation = await store.createConversation("general");
  const id = conversation.id;
  await store.appendMessage(id, { role: "user", text: `Wie betreibe ich ${BRAND.name} am besten? Bitte mit Tabelle und Beispiel.` });
  // Angaben unter der Antwort (Issue #22); die ältere Antwort oben hat keine, wie vor #22 gespeichert
  await store.appendMessage(id, { role: "assistant", text: DEMO_REPLY, agent: "general", model: "claude-opus-5-5", durationMs: 42_000 });
  await store.appendMessage(id, { role: "user", text: "Und eine kurze Testantwort bitte, <b>ohne</b> Formatierung aus meinem Text." });
  // Wie nach einem Fallback: das Fallback-Modell steht unter der Antwort
  await store.appendMessage(id, { role: "assistant", text: FAKE_REPLY, agent: "general", model: "minimax/minimax-m2.7", durationMs: 187_000 });
  await store.appendMessage(id, { role: "user", text: "Noch eine lange Recherche, bitte" });
  await store.appendMessage(id, { role: "error", text: "Abgebrochen." });
  return id;
}

// ---------------------------------------------------------------------------
// Telegram-Attrappe für die Demo (Issue #18): Direktchat mit langem Verlauf,
// aktuelle und ältere Topics. Zeiten relativ zum Start, damit „vor 5 Min."
// und „Ältere Topics" in jedem Screenshot stimmen.
// ---------------------------------------------------------------------------

const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;

/** Nachrichten im Direktchat: mehr als zwei Seiten, damit das Nachladen zweimal greift */
export const DEMO_DM_MESSAGES = 120;

const DM_QUESTIONS = [
  "Was steht heute an?",
  "Erinnere mich morgen an den Zahnarzt.",
  "Wie war noch mal der Plan für den VPS?",
  "Fass mir die Mails von gestern kurz zusammen.",
  "Wie wird das Wetter am Wochenende?",
];
const DM_ANSWERS = [
  "Heute stehen **zwei Termine** an: 10 Uhr Standup, 15 Uhr Review.",
  "Erledigt, ich melde mich morgen um 9 Uhr.",
  "Plan: erst lokal testen, dann auf den VPS, am Ende `WEB_HOST` nur im Heimnetz freigeben.",
  "Drei Mails: eine Rechnung, eine Terminbestätigung, ein Newsletter.",
  "Samstag sonnig, Sonntag Regen ab Mittag.",
];

/** ISO mit Mikrosekunden wie aus Postgres; der Cursor für ?before= muss sie behalten */
function micro(time: number, n: number): string {
  return new Date(time).toISOString().replace("Z", String(100 + (n % 900)).padStart(3, "0") + "Z");
}

type DemoRow = ReplyInfo & {
  via?: "app";
  id: string;
  role: "user" | "assistant";
  text: string;
  createdAt: string;
  /** Meldung (Issue #47) mit Absender und ggf. Datei */
  kind?: "notice";
  source?: string;
  file?: NoticeFile;
  /** Anhänge einer eigenen Nachricht aus dem Browser (Issue #73) */
  attachments?: ApiAttachment[];
  /** Rückfrage mit Knöpfen (Issue #115) */
  choiceId?: string;
};

/** Historische Wechselmeldung und Turn-Hinweis im Wortlaut von M14-10. */
export const DEMO_ENGINE_NOTICE = "Motorwechsel: Claude Code steht bei 96 % (Woche, Fable). Ab der nächsten Nachricht antwortet Codex. Zurück geht es von selbst nach dem Reset am Do, 19.11., 13:00 Uhr. Stand und Wahl: /motor";
export const DEMO_ENGINE_HINT = "Hier antwortet jetzt Codex statt Claude Code (Limit erreicht). Der Verlauf ist übergeben.";

function demoDirectChat(now: number): DemoRow[] {
  const rows: DemoRow[] = [];
  // Alle 40 Minuten eine Nachricht, die jüngste vor 20 Minuten
  for (let n = 0; n < DEMO_DM_MESSAGES; n++) {
    const time = now - 20 * MINUTE - (DEMO_DM_MESSAGES - 1 - n) * 40 * MINUTE;
    const pair = Math.floor(n / 2);
    if (n % 2 === 0) {
      rows.push({ id: `dm-${n}`, role: "user", text: `${DM_QUESTIONS[pair % DM_QUESTIONS.length]} (Nr. ${pair + 1})`, createdAt: micro(time, n) });
    } else {
      // Jede fünfte Antwort kommt von Research, sonst General
      const agent = pair % 5 === 4 ? "research" : "general";
      // Die ältesten Antworten ohne Modell und Dauer, wie vor Issue #22 gespeichert
      const info = n < DEMO_DM_MESSAGES - 20 ? {} : { model: "claude-opus-5-5", durationMs: 3_000 + pair * 700 };
      rows.push({ id: `dm-${n}`, role: "assistant", text: DM_ANSWERS[pair % DM_ANSWERS.length], createdAt: micro(time, n), agent, ...info });
    }
  }
  // Die vorhandene Anzahl und die Cursor bleiben für die Nachladeprobe erhalten.
  Object.assign(rows[rows.length - 3], { kind: "notice", source: "system", text: DEMO_ENGINE_NOTICE });
  return rows;
}

function demoTopicChat(prefix: string, lastAt: number, agent: string, pairs: ([string, string] | [string, string, ReplyInfo])[]): DemoRow[] {
  const rows: DemoRow[] = [];
  pairs.forEach(([question, answer, info], i) => {
    const time = lastAt - (pairs.length - 1 - i) * 30 * MINUTE;
    rows.push({ id: `${prefix}-${2 * i}`, role: "user", text: question, createdAt: micro(time - 2 * MINUTE, i) });
    rows.push({
      id: `${prefix}-${2 * i + 1}`,
      role: "assistant",
      text: answer,
      createdAt: micro(time, i),
      agent,
      model: "claude-opus-5-5",
      durationMs: 8_000 + i * 5_000,
      ...info,
    });
  });
  return rows;
}

// ---------------------------------------------------------------------------
// Meldungen und Dateien der Demo (Issue #47): ein Topic „Pipeline" mit einer
// Pipeline-Meldung, einem Bild (Vorschau) und einem HTML-Report (nur
// Download). Die Dateien liegen in einer eigenen Demo-Ablage, nie in
// data/outbox.
// ---------------------------------------------------------------------------

/** Beispieldateien der Demo; ids fest, damit Browser-Durchlauf und Tests sie kennen */
export const DEMO_FILES = {
  image: { id: "5f0c2a9e-4b1d-4c7a-8e3f-2d6b9a1c0e47", name: "Kostenverlauf September.png", mime: "image/png" },
  report: { id: "9b3e7d21-6a4f-4e8c-b5d0-7c1f2e8a9d36", name: "Report Oktober.html", mime: "text/html" },
} as const;

const DEMO_REPORT_HTML =
  "<!doctype html><title>Report</title><h1>Report Oktober</h1><script>document.title='ausgeführt'</script>";

/** Kleines PNG mit ruhigem Verlauf, ohne Abhängigkeiten gebaut */
function demoPng(width = 480, height = 200): Uint8Array {
  const crcTable = new Int32Array(256).map((_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c;
  });
  const crc = (bytes: Uint8Array) => {
    let c = -1;
    for (const b of bytes) c = crcTable[(c ^ b) & 0xff]! ^ (c >>> 8);
    return (c ^ -1) >>> 0;
  };
  const chunk = (type: string, data: Uint8Array) => {
    const out = new Uint8Array(12 + data.length);
    const view = new DataView(out.buffer);
    view.setUint32(0, data.length);
    out.set(new TextEncoder().encode(type), 4);
    out.set(data, 8);
    view.setUint32(8 + data.length, crc(out.subarray(4, 8 + data.length)));
    return out;
  };
  const header = new Uint8Array(13);
  const hv = new DataView(header.buffer);
  hv.setUint32(0, width);
  hv.setUint32(4, height);
  header.set([8, 2, 0, 0, 0], 8);
  const raw = new Uint8Array(height * (1 + width * 3));
  for (let y = 0; y < height; y++) {
    const row = y * (1 + width * 3);
    // Balken wie ein kleines Diagramm, sonst heller Grund
    for (let x = 0; x < width; x++) {
      const bar = Math.floor(x / 40);
      const top = height - 30 - ((bar * 37) % 120);
      const inBar = x % 40 > 8 && y > top && y < height - 20;
      const i = row + 1 + x * 3;
      raw.set(inBar ? [31, 111, 214] : [236, 239, 244], i);
    }
  }
  const signature = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const parts = [signature, chunk("IHDR", header), chunk("IDAT", deflateSync(raw)), chunk("IEND", new Uint8Array())];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

/** Inhalte der Beispieldateien */
export function demoFileContents(): Record<keyof typeof DEMO_FILES, Uint8Array> {
  return { image: demoPng(), report: new TextEncoder().encode(DEMO_REPORT_HTML) };
}

function demoNoticeRows(now: number): DemoRow[] {
  const contents = demoFileContents();
  const file = (key: keyof typeof DEMO_FILES): NoticeFile => ({ ...DEMO_FILES[key], size: contents[key].byteLength });
  return [
    {
      id: "n-0", role: "assistant", kind: "notice", source: "pipeline", createdAt: micro(now - 125 * MINUTE, 1),
      text: "**Issue #47** ist fertig: Pull Request geöffnet, `bun run check` grün.\n\n- Download-Route mit Tests\n- Abfrage alle 15 Sekunden",
    },
    { id: "n-1", role: "assistant", kind: "notice", source: "datei", createdAt: micro(now - 122 * MINUTE, 2), text: "Kostenverlauf als Bild", file: file("image") },
    { id: "n-2", role: "assistant", kind: "notice", source: "datei", createdAt: micro(now - 120 * MINUTE, 3), text: DEMO_FILES.report.name, file: file("report") },
  ];
}

// ---------------------------------------------------------------------------
// Rückfrage-Knöpfe der Demo (Issue #115): zwei Werkzeug-Freigaben im Topic
// „Strategie", die erste erledigt (in Telegram), die zweite offen
// ---------------------------------------------------------------------------

/** Kennungen fest, damit Browser-Durchlauf und Tests sie kennen */
export const DEMO_CHOICES = { done: "DemoFertig01", open: "DemoOffen001" } as const;
const DEMO_CHOICE_OPTIONS = [
  { key: "ok", label: "Erlauben" },
  { key: "no", label: "Ablehnen" },
];

function demoChoiceRows(after: number): DemoRow[] {
  return [
    {
      id: "c-0", role: "assistant", kind: "notice", source: "freigabe", createdAt: micro(after + 2 * MINUTE, 1), choiceId: DEMO_CHOICES.done,
      text: "**Strategy** möchte `WebSearch` ausführen: „Newsletter Öffnungsraten 2026“",
    },
    {
      id: "c-1", role: "assistant", kind: "notice", source: "freigabe", createdAt: micro(after + 4 * MINUTE, 2), choiceId: DEMO_CHOICES.open,
      text: "**Strategy** möchte `Write` ausführen: `docs/newsletter-plan.md`",
    },
  ];
}

export interface DemoChoices extends ChoicePort {
  expireInDemo?(id: string): void;
  /** Simuliert einen Klick in Telegram (via telegram) */
  decideInTelegram(id: string, key: string): Promise<RegisterDecideOutcome>;
}

/**
 * Rückfragen der Demo: ein Register nur im Speicher mit denselben Regeln wie
 * src/lib/choices.ts (erster Klick gewinnt, unbekannte Option lässt offen),
 * dahinter der echte ChoicePort. Nichts aus src/lib, nie data/choices.json.
 */
export function createDemoChoices(now: number = Date.now(), jobTopicId = 31): DemoChoices {
  const conversation = { type: "telegram" as const, chatId: DEMO_GROUP_ID, topicId: 31 };
  const choices = new Map<string, RegisterChoice>([
    [DEMO_CHOICES.done, {
      id: DEMO_CHOICES.done, conversation, options: DEMO_CHOICE_OPTIONS, state: "done",
      result: { key: "ok", label: "Erlauben", via: "telegram", at: now - 12 * DAY + 3 * MINUTE },
    }],
    [DEMO_JOB_CHOICE, { id: DEMO_JOB_CHOICE, kind: "job", ref: DEMO_JOB_IDS.waiting, conversation: { ...conversation, topicId: jobTopicId }, options: [{ key: "a1", label: "Nur kostenlose Angebote" }, { key: "a2", label: "Auch kostenpflichtige Angebote" }], state: "open" }],
    [DEMO_CHOICES.open, { id: DEMO_CHOICES.open, conversation, options: DEMO_CHOICE_OPTIONS, state: "open" }],
  ]);
  const listeners = new Set<(change: { type: string; choice: RegisterChoice }) => void>();
  const copy = (c: RegisterChoice): RegisterChoice => structuredClone(c);
  async function decide(id: string, key: string, via: "telegram" | "web" | "terminal"): Promise<RegisterDecideOutcome> {
    const c = choices.get(id);
    if (!c) return { status: "unknown" };
    if (c.state === "done") return { status: "already", choice: copy(c) };
    if (c.state === "expired") return { status: "expired" };
    const option = c.options.find(o => o.key === key);
    if (!option) return { status: "invalid_key", choice: copy(c) };
    c.state = "done";
    c.result = { key: option.key, label: option.label, via, at: Date.now() };
    for (const listener of [...listeners]) listener({ type: "decided", choice: copy(c) });
    return { status: "decided", choice: copy(c) };
  }
  const register: ChoiceRegister = {
    get: async id => (choices.has(id) ? copy(choices.get(id)!) : undefined),
    list: async () => [...choices.values()].map(copy),
    decide,
    onChange(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
  const port = createChoicePort({ register, groupId: () => DEMO_GROUP_ID, log: () => {} });
  return { ...port, decideInTelegram: (id, key) => decide(id, key, "telegram"), expireInDemo(id) {
    const c = choices.get(id);
    if (!c || c.state !== "open") return;
    c.state = "expired";
    for (const listener of [...listeners]) listener({ type: "expired", choice: copy(c) });
  } };
}

/** Legt die Beispieldateien in der Demo-Ablage an (dir/<id>/<name>) */
export async function writeDemoFiles(dir: string): Promise<void> {
  const contents = demoFileContents();
  for (const key of Object.keys(DEMO_FILES) as (keyof typeof DEMO_FILES)[]) {
    const { id, name } = DEMO_FILES[key];
    await mkdir(join(dir, id), { recursive: true });
    await writeFile(join(dir, id, name), contents[key]);
  }
}

/** Chat-ID der Forum-Gruppe in Demo und web:dev (nie eine echte Gruppe) */
export const DEMO_GROUP_ID = "-1000000000001";

export interface DemoTelegram extends TelegramSource {
  /** Legt eine Nachricht wie aus Telegram an (Verlauf und Aktivität); null bei unbekannter ID */
  receive(id: string, role: "user" | "assistant", text: string, agent?: string): TelegramLiveEvent | null;
  /** Legt eine Meldung wie aus der Outbox an (Issue #47), optional mit Rückfrage (choiceId, Issue #118); null bei unbekannter ID */
  receiveNotice(id: string, source: string, text: string, file?: NoticeFile, choiceId?: string): TelegramLiveEvent | null;
  /** Dateiquelle über alle Meldungen der Attrappe (Issue #47) */
  files: FileSource;
  /**
   * Nutzernachricht aus dem Browser mit Anhängen in den Verlauf (Issue #73),
   * wie der Turn im Bot sie mit metadata.attachments speichert: so zeigt der
   * Verlauf sie auch nach dem Neuladen. false bei unbekannter ID.
   */
  recordUserMessage(id: string, messageId: string, text: string, createdAt: string, attachments: ApiAttachment[], via?: "app"): boolean;
  /** Topic anlegen oder Titel/Agent ändern (für die Topic-Verwaltung der Demo) */
  upsertTopic(topicId: number, fields: { title?: string; agent?: string }): void;
  /** Agent je Topic (Issue #50: Topic-Zahlen und Umstellen beim Löschen eines Agenten) */
  topicAgents(): { topicId: number; agent: string }[];
}

export interface DemoTelegramOptions {
  /** Nur verständliche Hinweise zur App-Prüfung, keine technischen Beispieldaten. */
  review?: boolean;
  /** Topic-Zustand (Issue #29): gelöschte fehlen, geschlossene tragen closed */
  topicState?(chatId: string): Promise<Map<number, TopicStateEntry>>;
  /** false: ohne Beispieldaten, nur General (normales web:dev) */
  seed?: boolean;
}

/** Telegram-Quelle der Demo; now ist der Startzeitpunkt. */
export function createDemoTelegram(now: number = Date.now(), options: DemoTelegramOptions = {}): DemoTelegram {
  const seed = options.seed !== false && !options.review;
  const topics: (TelegramConversation & { rows: DemoRow[] })[] = seed ? [
    {
      id: "topic-443", title: "Recherche", agent: "research", lastActivity: null,
      rows: demoTopicChat("r", now - 5 * MINUTE, "research", [
        ["Was kostet ein kleiner VPS bei Hetzner?", "Ab etwa **4 Euro** im Monat für 2 vCPU und 4 GB RAM.", { engine: "claude" }],
        // Nach /motor codex (Issue #126): Antwort-Angabe mit Codex, Modell aus der Codex-Konfiguration
        ["Und bei anderen Anbietern?", "Meist ähnlich, im ersten Jahr oft günstiger, danach teurer.", { engine: "codex", model: "gpt-5.6-sol" }],
      ]),
    },
    // Meldungen und Dateien (Issue #47)
    { id: "topic-60", title: "Pipeline", agent: "general", lastActivity: null, rows: demoNoticeRows(now) },
    { id: DEMO_FILES_TOPIC, title: "Dateiablage", agent: "general", lastActivity: null, rows: demoConversationFileRows(now, demoFileContents().image) as DemoRow[] },
    {
      id: "topic-12", title: "Finanzen", agent: "finance", lastActivity: null,
      // Nach /motor opencode (Issue #129): Antwort-Angabe mit OpenCode und OpenRouter-Modell
      rows: demoTopicChat("f", now - 26 * 60 * MINUTE, "finance", [
        ["Wie hoch waren die API-Kosten im August?", "Rund **38 Euro**, davon 80 % Opus.", { engine: "opencode", model: "openrouter/anthropic/claude-opus-5.5" }],
      ]),
    },
    {
      id: "topic-31", title: "Strategie", agent: "strategy", lastActivity: null,
      rows: [
        ...demoTopicChat("s", now - 12 * DAY, "strategy", [["Lohnt sich ein Newsletter?", "Nur mit festem Rhythmus, sonst nicht."]]),
        ...demoChoiceRows(now - 12 * DAY),
      ],
    },
    {
      id: "topic-7", title: "Archiv <alt> & Co", agent: "cto", lastActivity: null,
      rows: demoTopicChat("a", now - 45 * DAY, "cto", [["Welche Node-Version läuft auf dem VPS?", "Keine, dort läuft nur Bun 1.3."]]),
    },
    // General ohne gespeicherte Nachrichten: letzte Aktivität unbekannt
    { id: "topic-1", title: "General", agent: "general", lastActivity: null, rows: [] },
  ] : [{ id: "topic-1", title: "General", agent: "general", lastActivity: null, rows: [] }];
  for (const t of topics) t.lastActivity = t.rows.at(-1)?.createdAt ?? null;
  const dmRows: DemoRow[] = options.review ? [
    { id: "review-de", role: "assistant", text: REVIEW_WELCOME, createdAt: new Date(now - MINUTE).toISOString(), model: "attrappe" },
    { id: "review-en", role: "assistant", text: REVIEW_WELCOME_EN, createdAt: new Date(now).toISOString(), model: "attrappe" },
  ] : seed ? demoDirectChat(now) : [];
  const dm: TelegramConversation | null = seed || options.review ? { id: "dm", title: options.review ? "Demo: Direktchat" : "Direktchat", agent: "general", lastActivity: dmRows.at(-1)!.createdAt } : null;

  const strip = ({ rows: _rows, ...t }: TelegramConversation & { rows: DemoRow[] }): TelegramConversation => t;
  async function list(): Promise<TelegramConversationList> {
    let states = new Map<number, TopicStateEntry>();
    let unreadable = false;
    if (options.topicState) {
      try {
        states = await options.topicState(DEMO_GROUP_ID);
      } catch {
        unreadable = true;
      }
    }
    const visible: TelegramConversation[] = [];
    for (const t of topics) {
      const topicId = Number(t.id.slice("topic-".length));
      const state = states.get(topicId);
      if (topicId !== 1 && (unreadable || state?.deleted)) continue;
      visible.push(topicId !== 1 && state?.closed ? { ...strip(t), closed: true } : strip(t));
    }
    return { dm: dm ? { ...dm } : null, topics: visible };
  }
  async function getConversation(id: string): Promise<TelegramConversation | null> {
    const current = await list();
    if (id === "dm") return current.dm;
    return current.topics.find(t => t.id === id) ?? null;
  }
  const rowsFor = (id: string) => (id === "dm" ? (dm ? dmRows : undefined) : topics.find(t => t.id === id)?.rows);

  return {
    receive(id, role, text, agent) {
      const rows = rowsFor(id);
      if (!rows) return null;
      const row: DemoRow = { id: crypto.randomUUID(), role, text, createdAt: new Date().toISOString(), ...(agent ? { agent } : {}) };
      rows.push(row);
      if (id === "dm") dm!.lastActivity = row.createdAt;
      else topics.find(t => t.id === id)!.lastActivity = row.createdAt;
      return { conversationId: id, at: row.createdAt, message: toApiMessage(row) };
    },
    recordUserMessage(id, messageId, text, createdAt, attachments, via) {
      const rows = rowsFor(id);
      if (!rows || rows.some(r => r.id === messageId)) return false;
      rows.push({ id: messageId, role: "user", text, createdAt, ...(attachments.length ? { attachments } : {}), ...(via ? { via } : {}) });
      if (id === "dm") dm!.lastActivity = createdAt;
      else topics.find(t => t.id === id)!.lastActivity = createdAt;
      return true;
    },
    receiveNotice(id, source, text, file, choiceId) {
      const rows = rowsFor(id);
      if (!rows) return null;
      const row: DemoRow = {
        id: crypto.randomUUID(), role: "assistant", kind: "notice", source, text, createdAt: new Date().toISOString(),
        ...(file ? { file } : {}), ...(choiceId ? { choiceId } : {}),
      };
      rows.push(row);
      if (id === "dm") dm!.lastActivity = row.createdAt;
      else topics.find(t => t.id === id)!.lastActivity = row.createdAt;
      return { conversationId: id, at: row.createdAt, message: toApiMessage(row) };
    },
    files: {
      async find(fileId) {
        for (const rows of [dmRows, ...topics.map(t => t.rows)]) {
          const row = rows.find(r => r.kind === "notice" && r.file?.id === fileId);
          if (row?.file) return row.file;
        }
        return null;
      },
    },
    topicAgents: () => topics.map(t => ({ topicId: Number(t.id.slice("topic-".length)), agent: t.agent })),
    upsertTopic(topicId, fields) {
      const id = `topic-${topicId}`;
      let topic = topics.find(t => t.id === id);
      if (!topic) {
        topic = { id, title: `Topic ${topicId}`, agent: "general", lastActivity: null, rows: [] };
        topics.unshift(topic);
      }
      if (fields.title !== undefined) topic.title = fields.title;
      if (fields.agent !== undefined) topic.agent = fields.agent;
    },
    listConversations: list,
    groupChatId: () => DEMO_GROUP_ID,
    getConversation,
    async filePage(id, options) {
      if (!(await getConversation(id))) return null;
      const before = options.before ? `${options.before.createdAt}|${options.before.id}` : undefined;
      return [...(rowsFor(id) ?? [])].filter(row => row.file || row.attachments?.length)
        .sort(compareHistory).filter(row => historyBefore(row, before)).reverse().slice(0, options.limit).map(webFileMessage);
    },
    async history(id, before) {
      if (!(await getConversation(id))) return null;
      const rows = rowsFor(id);
      if (!rows) return null;
      // Bei gleichem Zeitpunkt bleibt die Einfügereihenfolge erhalten, unabhängig von der zufälligen ID.
      const ordered = [...rows].sort((a, b) => compareHistory({ ...a, id: "" }, { ...b, id: "" }));
      const cursorIndex = before === undefined ? -1 : ordered.findIndex(r => `${r.createdAt}|${r.id}` === before);
      const older = cursorIndex < 0 ? ordered.filter(r => historyBefore(r, before)) : ordered.slice(0, cursorIndex);
      const page = older.slice(-TELEGRAM_HISTORY_LIMIT);
      // toApiMessage übernimmt Agent, Modell und Dauer nur bei Antworten
      const messages: TelegramApiMessage[] = page.map(row => toApiMessage(row));
      return { messages, hasMore: older.length > page.length };
    },
  };
}

/** Telegram-Attrappe für die Topic-Verwaltung der Demo: merkt sich nur Aufrufe, neue Topics ab 900 */
export function createDemoTopicApi(rights: TopicRights = { manageTopics: true, deleteMessages: true }): TelegramTopicApi & { calls: string[] } {
  let next = 900;
  const calls: string[] = [];
  return {
    calls,
    async createForumTopic() {
      calls.push("createForumTopic");
      return { topicId: next++ };
    },
    async editForumTopic() {
      calls.push("editForumTopic");
    },
    async closeForumTopic() {
      calls.push("closeForumTopic");
    },
    async reopenForumTopic() {
      calls.push("reopenForumTopic");
    },
    async deleteForumTopic() {
      calls.push("deleteForumTopic");
    },
    async getMyRights() {
      return { ...rights };
    },
  };
}

/**
 * Topic-Zustand der Demo im Arbeitsspeicher (web:dev lädt nichts aus
 * src/lib); Verhalten wie TopicStateStore in src/lib/topic-state.ts.
 */
export function createMemoryTopicState(): TopicStatePort {
  const map = new Map<string, TopicStateEntry>();
  const key = (chatId: string, topicId: number) => `${chatId}:${topicId}`;
  return {
    async forChat(chatId) {
      const out = new Map<number, TopicStateEntry>();
      for (const [k, v] of map) if (k.startsWith(`${chatId}:`)) out.set(Number(k.slice(chatId.length + 1)), { ...v });
      return out;
    },
    async get(chatId, topicId) {
      return { ...(map.get(key(chatId, topicId)) ?? {}) };
    },
    async setFlag(chatId, topicId, flag, on) {
      const entry = { ...(map.get(key(chatId, topicId)) ?? {}) };
      if (on) entry[flag] = true;
      else delete entry[flag];
      if (Object.keys(entry).length) map.set(key(chatId, topicId), entry);
      else map.delete(key(chatId, topicId));
    },
    async claimAutoTitle(chatId, topicId) {
      const entry = map.get(key(chatId, topicId));
      if (!entry?.autoTitle) return false;
      await this.setFlag(chatId, topicId, "autoTitle", false);
      return !entry.deleted;
    },
  };
}

export interface DemoTopics {
  telegram: DemoTelegram;
  topics: TopicManager;
  /**
   * Meldet eine gespeicherte Nachricht wie der Nachrichtenspeicher des Bots
   * (Issue #30): Daraus setzt die Topic-Verwaltung den Titel neuer Topics.
   */
  messageSaved(event: SavedMessageEvent): void;
}

/**
 * Telegram-Quelle und Topic-Verwaltung für Demo und web:dev: Zustand,
 * Zuordnung und Namen nur im Arbeitsspeicher, keine Sessions und keine
 * Telegram-Ausführungen. Automatische Titel entstehen aus messageSaved
 * (Issue #30), das startDemoServer beim Schreiben in ein Topic aufruft.
 * Mit Beispieldaten ist das ältere Topic „Archiv" (topic-7) geschlossen.
 */
export function createDemoTopics(
  options: {
    review?: boolean;
    seed?: boolean;
    now?: number;
    rights?: TopicRights;
    log?: (m: string) => void;
    /** Wie botSetMapping (Issue #50): Zuordnung zu einem inzwischen gelöschten Agenten wird abgelehnt */
    isActiveAgent?: (name: string) => boolean;
  } = {}
): DemoTopics {
  const state = createMemoryTopicState();
  const telegram = createDemoTelegram(options.now ?? Date.now(), { review: options.review, seed: options.seed, topicState: chatId => state.forChat(chatId) });
  if (options.seed !== false && !options.review) void state.setFlag(DEMO_GROUP_ID, 7, "closed", true);
  const savedListeners = new Set<MessageSavedListener>();
  const topics = createTopicManager({
    api: createDemoTopicApi(options.rights),
    groupId: () => DEMO_GROUP_ID,
    state,
    setMapping: async (_chatId, topicId, agent) => {
      if (options.isActiveAgent && !options.isActiveAgent(agent)) throw new TopicAgentGone();
      telegram.upsertTopic(topicId, { agent });
    },
    removeMapping: async () => {},
    saveName: async (topicId, name) => telegram.upsertTopic(topicId, { title: name }),
    forgetName: async () => {},
    resetSession: async () => {},
    executions: { isActive: () => false, block: () => () => {}, abort: () => 0, waitIdle: async () => true },
    onMessageSaved(listener) {
      savedListeners.add(listener);
      return () => savedListeners.delete(listener);
    },
    log: options.log,
  });
  return {
    telegram,
    topics,
    messageSaved(event) {
      for (const listener of [...savedListeners]) void Promise.resolve(listener(event)).catch(() => {});
    },
  };
}

/**
 * Schreiben in ein Demo-Topic (Issue #30): meldet die Nutzernachricht wie der
 * Nachrichtenspeicher, wartet auf den automatischen Titel und meldet dann die
 * Aktivität, damit offene Seitenleisten den neuen Titel holen. Danach
 * antwortet die übergebene Attrappe.
 */
export function withDemoAutoTitle(
  chat: WebChat,
  demo: DemoTopics,
  publishActivity: (event: TelegramLiveEvent) => void
): WebChat {
  return {
    async runTurn(opts) {
      const match = /^topic-(\d+)$/.exec(opts.conversationId);
      if (match) {
        const at = new Date().toISOString();
        demo.messageSaved({ chatId: DEMO_GROUP_ID, role: "user", content: opts.text, metadata: { topicId: Number(match[1]) }, createdAt: at });
        await demo.topics.idle();
        publishActivity({ conversationId: opts.conversationId, at });
      }
      return chat.runTurn(opts);
    },
    stop: id => chat.stop(id),
    ...(chat.answer ? { answer: (id: string, text: string, approvalId: string, source?: MessageSource) => chat.answer!(id, text, approvalId, source) } : {}),
  };
}

export interface DemoStatus extends StatusPort {
  /** Notizen der angeforderten Neustarts (nur im Speicher) */
  restartNotes: string[];
}

/** Home-Ordner der Routinen-Attrappe; die API kürzt Log-Pfade darauf zu ~/… */
export const DEMO_ROUTINES_HOME = "/Users/demo";

const demoRoutine = (r: Partial<RoutineInput> & Pick<RoutineInput, "id" | "name">): RoutineInput => ({
  kind: "scheduled",
  scheduleText: "täglich 06:30",
  state: "active",
  lastExit: 0,
  logPath: `${DEMO_ROUTINES_HOME}/tybo/logs/${r.name}.log`,
  errorLogPath: `${DEMO_ROUTINES_HOME}/tybo/logs/${r.name}.error.log`,
  source: "launchd",
  own: true,
  wrapped: false,
  lastRun: null,
  nextRun: null,
  ...r,
});

/** Eingabe für einen Demo-Faden: Gespräch der WebUI, Texte, Alter in Stunden */
export interface DemoThreadInput {
  conversation: ThreadRecord["conversation"];
  topic: string;
  context: string;
  question: string;
  /** So viele Stunden alt */
  ageHours?: number;
  deadline?: string;
  reminders?: number;
}

/** Beispiel-Fäden (Issue #293): Topic, Direktchat, General, mit Frist und nach der ersten Erinnerung */
export const DEMO_THREADS: DemoThreadInput[] = [
  {
    conversation: { type: "topic", id: "topic-31", place: "Topic 31" },
    topic: "Issues für den Umzug anlegen",
    context: "Plan für den Umzug auf den neuen Rechner steht, die Schritte sind besprochen.",
    question: "Soll ich die Issues für die drei Meilensteine anlegen?",
    ageHours: 5,
  },
  {
    conversation: { type: "topic", id: "topic-12", place: "Topic 12" },
    topic: "Vertrag mit dem Stromanbieter",
    context: "Das Angebot läuft aus, zwei Tarife liegen nebeneinander, der zweite ist günstiger bei hohem Verbrauch.",
    question: "Nehmen wir Variante A mit fester Laufzeit oder Variante B mit monatlicher Kündigung?",
    ageHours: 80,
    deadline: "2026-11-02",
    reminders: 1,
  },
  {
    conversation: { type: "dm", id: "dm", place: "Direktchat" },
    topic: "Wochenplan",
    context: "Die Woche ist voll, zwei Termine überschneiden sich am Donnerstag.",
    question: "Welchen der beiden Termine am Donnerstag soll ich verschieben?",
    ageHours: 30,
  },
];

/** Beispiel-Erinnerung der Demo (Issue #323): Abstand zu jetzt in Stunden */
export interface DemoReminderInput {
  text: string;
  inHours: number;
  recurrenceText?: string;
  status?: "pending" | "running";
  place: string;
}

export const DEMO_REMINDERS: DemoReminderInput[] = [
  { text: "Paket bei der Post abholen", inHours: -1, place: "Direktchat" },
  { text: "Zahnarzt anrufen und Termin verschieben", inHours: 3, place: "Direktchat" },
  { text: "Tabletten nehmen", inHours: 20, recurrenceText: "täglich 08:00", place: "Topic Gesundheit" },
  { text: "Wochenrückblick schreiben", inHours: 50, recurrenceText: "jeden Freitag 17:00", place: "Web-Gespräch" },
];

/**
 * Erinnerungs-Attrappe für web:dev und Demo (Issue #323): Einträge nur im
 * Speicher, Texte wie /erinnerungen (src/lib/schedule/overview.ts). Eine
 * Erinnerung mit status running lässt sich wie im Bot nicht absagen.
 * cancelled() zählt erfolgreiche Absagen.
 */
export function createDemoReminders(options: { initial?: DemoReminderInput[]; unconfirmed?: UnconfirmedReminderRecord[]; now?: () => number } = {}): RemindersPort & { cancelled(): number } {
  const now = options.now ?? Date.now;
  const two = (n: number) => String(n).padStart(2, "0");
  const stamp = (ms: number) => {
    const d = new Date(ms);
    return `${two(d.getDate())}.${two(d.getMonth() + 1)}. ${two(d.getHours())}:${two(d.getMinutes())}`;
  };
  const start = now();
  const items: Array<ReminderRecord & { gone: boolean }> = (options.initial ?? DEMO_REMINDERS).map((r, i) => {
    const due = Math.floor((start + r.inHours * HOUR) / MINUTE) * MINUTE;
    return {
      id: `d3e0${String(i + 1).padStart(4, "0")}-0000-4000-8000-000000000000`,
      ref: `d3e0${String(i + 1).padStart(4, "0")}`,
      text: r.text,
      dueAt: new Date(due).toISOString(),
      dueText: stamp(due),
      recurrenceText: r.recurrenceText ?? null,
      status: r.status ?? "pending",
      overdue: false,
      place: r.place,
      lastError: null,
      gone: false,
    };
  });
  let cancelledCount = 0;
  const recent: UnconfirmedReminderRecord[] = options.unconfirmed ?? [
    { id: "d3e10001-0000-4000-8000-000000000000", text: "Die Erinnerung von 14:00 kam möglicherweise nicht an: Blumen gießen", place: "Direktchat",
      reportedAt: new Date(start - HOUR).toISOString(), reportedText: stamp(start - HOUR), lastError: "Nachmeldung: Ursprüngliche Zustellung unbestätigt",
      stateText: "Nachmeldung zugestellt; ursprüngliche Zustellung bleibt unbestätigt." },
    { id: "d3e10002-0000-4000-8000-000000000000", text: "Unterlagen mitnehmen", place: "Topic Reisen",
      reportedAt: new Date(start - 2 * HOUR).toISOString(), reportedText: stamp(start - 2 * HOUR), lastError: "Zustellung abgelehnt",
      stateText: "Nach drei Ablehnungen nicht zugestellt. Es gibt keinen weiteren Versuch." },
  ];
  return {
    async unconfirmed() {
      return structuredClone(recent.filter(r => Date.parse(r.reportedAt) >= now() - 7 * DAY)
        .sort((a, b) => b.reportedAt.localeCompare(a.reportedAt)).slice(0, 5));
    },
    async list() {
      const at = now();
      return items
        .filter(r => !r.gone)
        .sort((a, b) => Date.parse(a.dueAt) - Date.parse(b.dueAt))
        .map(({ gone: _gone, ...r }) => ({ ...r, overdue: r.status === "pending" && Date.parse(r.dueAt) < at }));
    },
    async cancel(id) {
      const r = items.find(x => x.id === id);
      if (!r) return { status: "unknown", text: `Keine Erinnerung mit der Kennung ${id}. /erinnerungen zeigt alle offenen.` };
      if (r.gone) return { status: "already-cancelled", text: `„${r.text}“ ist schon abgesagt.` };
      if (r.status === "running") return { status: "sending", text: `„${r.text}“ wird gerade zugestellt und lässt sich jetzt nicht absagen. Eine Serie kannst du gleich danach absagen.` };
      r.gone = true;
      cancelledCount++;
      const text = r.recurrenceText ? `Serie abgesagt: ${r.text} (${r.recurrenceText}). Es kommen keine weiteren Termine.` : `Abgesagt: ${r.text}`;
      return { status: "cancelled", text };
    },
    cancelled: () => cancelledCount,
  };
}

/**
 * Fäden-Attrappe für web:dev und Demo (Issue #293): Fäden nur im Speicher,
 * an und aus über settings.threads.enabled der übergebenen Einstellungen
 * (fehlt der Wert: an), wie in bot.ts ohne Neustart. add legt einen Faden
 * nachträglich an (Browser-Durchlauf: verzögerte Erkennung nach einer
 * Antwort), closeCalls zählt erfolgreiche Abschlüsse.
 */
export function createDemoThreads(
  options: { settings?: { data(): SettingsData }; initial?: DemoThreadInput[]; now?: () => number } = {}
): ThreadsPort & { add(input: DemoThreadInput): string; closed(): number } {
  const now = options.now ?? Date.now;
  const threads: ThreadRecord[] = [];
  let nextNr = 1;
  let closedCount = 0;
  const ageText = (ms: number) => {
    const minutes = Math.floor(Math.max(0, ms) / MINUTE);
    if (minutes < 1) return "seit gerade eben";
    if (minutes < 60) return minutes === 1 ? "seit 1 Minute" : `seit ${minutes} Minuten`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return hours === 1 ? "seit 1 Stunde" : `seit ${hours} Stunden`;
    const days = Math.floor(hours / 24);
    return days === 1 ? "seit 1 Tag" : `seit ${days} Tagen`;
  };
  const dateText = (ts: number) => {
    const d = new Date(ts);
    return `${String(d.getDate()).padStart(2, "0")}.${String(d.getMonth() + 1).padStart(2, "0")}.${d.getFullYear()}`;
  };
  const remindDays = () => options.settings?.data().threads?.remindDays ?? 3;
  function add(input: DemoThreadInput): string {
    const nr = nextNr++;
    const id = `demo${String(nr).padStart(6, "0")}`;
    const createdAt = now() - (input.ageHours ?? 0) * HOUR;
    const reminders = input.reminders ?? 0;
    const nextReminderAt = createdAt + remindDays() * DAY * (reminders + 1);
    threads.push({
      id,
      nr,
      state: "open",
      topic: input.topic,
      context: input.context,
      question: input.question,
      conversation: { ...input.conversation },
      createdAt,
      ageText: "",
      ...(input.deadline ? { deadline: input.deadline, deadlineText: input.deadline.split("-").reverse().join(".") } : {}),
      nextReminderAt,
      reminders,
    });
    return id;
  }
  for (const t of options.initial ?? DEMO_THREADS) add(t);
  const view = (t: ThreadRecord): ThreadRecord => {
    const at = now();
    const reminderText = t.nextReminderAt === undefined ? undefined : `${t.reminders >= 1 ? "zweite Erinnerung" : "Erinnerung"} am ${dateText(t.nextReminderAt)}`;
    return { ...structuredClone(t), ageText: ageText(at - t.createdAt), ...(t.state === "open" && reminderText ? { reminderText } : {}) };
  };
  return {
    enabled: () => options.settings?.data().threads?.enabled !== false,
    async list(includeClosed) {
      const at = now();
      return {
        open: threads.filter(t => t.state === "open").map(view),
        closed: includeClosed ? threads.filter(t => t.state === "closed" && (t.closedAt ?? 0) >= at - 7 * DAY).map(view) : [],
      };
    },
    async close(id: string, reason: ThreadCloseReason) {
      const t = threads.find(x => x.id === id);
      if (!t || t.state !== "open") return "not-open";
      t.state = "closed";
      t.closedAt = now();
      t.closedReason = reason === "done" ? "erledigt" : "nicht mehr wichtig";
      closedCount++;
      return "closed";
    },
    add,
    closed: () => closedCount,
  };
}

/** Beispiel-Routinen (Issue #284): alle Zustände, ein langer Name, ein fremdes Label aus config/routines.json; Zeiten und Verlauf ergänzt createDemoRoutines */
export const DEMO_ROUTINES: readonly RoutineInput[] = [
  demoRoutine({ id: "ai.tybo.health-check", name: "health-check", scheduleText: "täglich 03:30, auch beim Anmelden", wrapped: true }),
  demoRoutine({ id: "ai.tybo.morning-briefing", name: "morning-briefing", scheduleText: "werktags 07:00", lastExit: 1, wrapped: true }),
  demoRoutine({ id: "ai.tybo.smart-checkin", name: "smart-checkin", scheduleText: "täglich 09:00, 13:00 und 17:00", state: "paused", lastExit: null, wrapped: true }),
  demoRoutine({ id: "ai.tybo.watchdog", name: "watchdog", scheduleText: "alle 10 Minuten", state: "not-loaded", lastExit: null }),
  demoRoutine({
    id: "com.example.watch.preisalarm-fuer-sehr-lange-produktnamen",
    name: "com.example.watch.preisalarm-fuer-sehr-lange-produktnamen",
    scheduleText: 'eigener Zeitplan ({"Hour":6})',
    state: "unknown",
    lastExit: null,
    logPath: "/var/log/preisalarm.log",
    errorLogPath: null,
    own: false,
  }),
  demoRoutine({ id: "ai.tybo.telegram-relay", name: "telegram-relay", kind: "daemon", scheduleText: "Dauerdienst", state: "running" }),
  demoRoutine({ id: "ai.tybo.cloudflare-tunnel", name: "cloudflare-tunnel", kind: "daemon", scheduleText: "Dauerdienst", state: "stopped", lastExit: -9 }),
];

const HOUR = 3_600_000;

/** Ein Beispiel-Lauf, Beginn hoursAgo Stunden vor now */
function demoRun(now: number, hoursAgo: number, seconds: number, exitCode: number, tail: string[] = [], logPath?: string): RoutineRunInput {
  const startedAt = now - hoursAgo * HOUR;
  return {
    startedAt: new Date(startedAt).toISOString(),
    endedAt: new Date(startedAt + seconds * 1000).toISOString(),
    durationMs: seconds * 1000,
    exitCode,
    tail,
    ...(logPath ? { logPath } : {}),
  };
}

/**
 * Verlauf der Beispiel-Routinen (Issue #285), neueste zuerst: health-check
 * zuletzt ok mit einem Fehler davor, morning-briefing zuletzt mit Fehler
 * und Ausgabe, smart-checkin eingebunden ohne Lauf, die übrigen ohne Wrapper.
 */
export function demoRoutineRuns(now: number): Record<string, RoutineRunInput[]> {
  const briefingLog = `${DEMO_ROUTINES_HOME}/tybo/logs/morning-briefing.error.log`;
  return {
    "ai.tybo.health-check": [
      demoRun(now, 6, 12, 0, ["Nachtcheck: 14 ✅ 1 ⚠️ 0 ❌"]),
      demoRun(now, 30, 3, 1, ["Supabase nicht erreichbar"]),
      demoRun(now, 54, 14, 0, ["Nachtcheck: 15 ✅ 0 ⚠️ 0 ❌"]),
    ],
    "ai.tybo.morning-briefing": [
      demoRun(now, 3, 4, 1, ["Briefing wird gebaut …", `Fehler: ${DEMO_ROUTINES_HOME}/tybo/config/schedule.json nicht lesbar`, "Abbruch mit Exit 1"], briefingLog),
      demoRun(now, 27, 41, 0, ["Briefing gesendet"], briefingLog),
    ],
    "ai.tybo.smart-checkin": [],
  };
}

/** Beispiel-Routinen mit letztem und nächstem Lauf relativ zu now */
export function demoRoutineList(now: number): RoutineInput[] {
  const runs = demoRoutineRuns(now);
  const next: Record<string, string> = {
    "ai.tybo.health-check": new Date(now + 18 * HOUR).toISOString(),
    "ai.tybo.morning-briefing": new Date(now + 21 * HOUR).toISOString(),
  };
  return DEMO_ROUTINES.map(r => ({ ...r, lastRun: runs[r.id]?.[0] ?? null, nextRun: next[r.id] ?? null }));
}

/**
 * Routinen-Attrappe für web:dev und Demo (Issue #284): feste Liste, leer
 * oder „nicht verfügbar"; ruft nie launchctl, plutil oder pm2 auf. Verlauf
 * (Issue #285) aus demoRoutineRuns; failRuns: Labels, deren Verlauf mit
 * einem Fehler endet (für die Browser-Prüfung).
 */
export function createDemoRoutines(
  variant: "list" | "empty" | "unavailable" = "list",
  options: { now?: () => number; failRuns?: string[] } = {}
): RoutinesPort {
  const now = options.now ?? Date.now;
  // Knöpfe (Issue #288): Zustand nur im Speicher, nie launchctl
  const states = new Map<string, RoutineInput["state"]>();
  const current = (t: number): RoutineInput[] =>
    demoRoutineList(t).map(r => {
      const state = states.get(r.id) ?? r.state;
      const nextRun = state === "active" ? (r.nextRun ?? new Date(t + 18 * HOUR).toISOString()) : null;
      return { ...r, state, nextRun, actions: demoActions({ ...r, state }) };
    });
  return {
    home: DEMO_ROUTINES_HOME,
    async list(): Promise<RoutineListInput> {
      if (variant === "unavailable") return { available: false, source: null, routines: [], notes: [] };
      if (variant === "empty") return { available: true, source: "launchd", routines: [], notes: [] };
      return {
        available: true,
        source: "launchd",
        routines: current(now()),
        notes: ["Aus config/routines.json nicht gefunden: com.example.backup"],
      };
    },
    async runs(id): Promise<RoutineHistoryInput | null> {
      if (variant !== "list") return null;
      if (options.failRuns?.includes(id)) throw new Error("Demo: Verlauf nicht lesbar");
      const t = now();
      const routine = current(t).find(r => r.id === id);
      return routine ? { routine, runs: demoRoutineRuns(t)[id] ?? [] } : null;
    },
    async act(id, action, confirm): Promise<RoutineActInput> {
      if (action !== "run" && !confirm) return { status: "confirm-required" };
      const routine = variant === "list" ? current(now()).find(r => r.id === id) : undefined;
      if (!routine) return { status: "unknown", text: `Keine Routine ${id}.` };
      if (routine.kind === "daemon") return { status: "blocked", text: `${routine.name} ist ein Dauerdienst und lässt sich hier nicht pausieren, fortsetzen oder testen.`, routine };
      const after = (state: RoutineInput["state"]) => {
        states.set(id, state);
        return current(now()).find(r => r.id === id) ?? null;
      };
      if (action === "run") {
        if (routine.state !== "active") return { status: "wrong-state", text: `${routine.name} ist ${routine.state === "paused" ? "pausiert. Erst fortsetzen, dann testen." : "nicht bereit."}`, routine };
        return { status: "done", text: `▶️ ${routine.name} gestartet. Nach dem Lauf steht er oben im Verlauf (/routinen ${routine.name}).`, routine };
      }
      if (action === "pause") {
        if (routine.state === "paused") return { status: "already", text: `${routine.name} ist schon pausiert.`, routine };
        return { status: "done", text: `⏸️ ${routine.name} ist pausiert. Nächster Lauf: keiner, bis du fortsetzt.`, routine: after("paused") };
      }
      if (routine.state === "active") return { status: "already", text: `${routine.name} ist schon aktiv.`, routine };
      return { status: "done", text: `▶️ ${routine.name} ist wieder aktiv.`, routine: after("active") };
    },
  };
}

/** Knöpfe wie menuActions in src/lib/routines/actions.ts */
function demoActions(r: RoutineInput): string[] {
  if (r.kind === "daemon" || r.source !== "launchd") return [];
  if (r.state === "active") return ["run", "pause"];
  if (r.state === "paused" || r.state === "not-loaded") return ["resume"];
  return [];
}

/**
 * Status-Attrappe für web:dev und Demo (Issue #37): feste Beispielwerte,
 * einige Schlüssel als gesetzt markiert. „Jetzt neu starten" schreibt nie
 * data/restart-requested, der laufende Bot bekäme ihn sonst mit.
 */
export function createDemoStatus(options: { supervisor?: Supervisor | null; now?: () => number; agyAuth?: "apiKey" | "account" } = {}): DemoStatus {
  const now = options.now ?? Date.now;
  const startedAt = now() - (2 * 60 + 17) * 60_000;
  const supervisor = options.supervisor === undefined ? "launchd" : options.supervisor;
  const restartNotes: string[] = [];
  // Nur Platzhalter, damit keyStatus „gesetzt" meldet; die Werte verlassen keyStatus nie
  const keys = keyStatus({
    ANTHROPIC_API_KEY: "demo",
    OPENROUTER_API_KEY: "demo",
    GEMINI_API_KEY: "demo",
    SUPABASE_URL: "demo",
    SUPABASE_ANON_KEY: "demo",
    SUPABASE_SERVICE_ROLE_KEY: "demo",
    TELEGRAM_BOT_TOKEN_RESEARCH: "demo",
  });
  return {
    restartNotes,
    version: () => "0.0.0-demo",
    commit: async () => "demo000",
    startedAt: () => startedAt,
    supervisor: async () => supervisor,
    storage: () => "supabase",
    semanticSearch: async () => "aktiv",
    sessions: async () => ({ mode: "resume", stored: 4, resumable: 3 }),
    activeExecutions: () => 0,
    activeClaudeCalls: () => 0,
    restartRequested: async () => restartNotes.length > 0,
    requestRestart: async note => {
      restartNotes.push(note);
    },
    keys: () => keys,
    // Motoren (Issue #126): feste Angaben, nie ein echter Prüfbefehl
    engines: async () => structuredClone(DEMO_STATUS_ENGINES.map(a => a.engine === "agy" && options.agyAuth === "account" ? { ...a, ...DEMO_AGY_ACCOUNT } : a)),
    claudePermissions: async () => ({ filesRead: 1, warnings: [
      { kind: "broad_mcp", server: "mcp__claude_ai_Gmail", tools: ["reply", "create_draft", "trash_thread", "trash_message"] },
      { kind: "ineffective_deny", server: "mcp__claude_ai_Gmail", rule: "mcp__claude_ai_Gmail__send_message" },
    ] }),
    // Bauordner (Issue #1061): feste Zeilen mit erfundenem Pfad, nie der Stand dieses Rechners
    buildFolder: async () => [
      { label: "Bauordner", level: "ok", text: "/Users/demo/tybo-projekte. Claude Code darf dort in Antworten im Gespräch Dateien lesen, anlegen und ändern, ohne Rückfrage. Ausgenommen: Agenten mit eigener Werkzeugliste, befragte Agenten, /board und Hintergrund-Jobs." },
      { label: "Bauordner: Befehle", level: "ok", text: "In der Sandbox von Claude Code (verfügbar). Schreiben nur im Bauordner, kein Lesen im Home-Ordner und im Ordner von tybo, kein zweiter Versuch ohne Sandbox; startet die Sandbox nicht, läuft kein Befehl." },
      { label: "Bauordner: Netz", level: "ok", text: "Aus Befehlen nur die Paketquellen npm und PyPI (Pakete nachladen: an)." },
    ],
    now,
  };
}

/**
 * Schlüssel-Attrappe (Issue #62): eine .env nur im Speicher mit erfundenen
 * Platzhaltern, Ändern erlaubt. Nie die echte .env, nichts aus src/lib.
 */
export function createDemoKeys(options: { editAllowed?: boolean } = {}): KeysPort & { values: Map<string, string> } {
  const editAllowed = options.editAllowed ?? true;
  const values = new Map<string, string>([
    ["TELEGRAM_BOT_TOKEN", "000000000:demo-platzhalter-hauptbot"],
    ["TELEGRAM_USER_ID", "123456789"],
    ["ANTHROPIC_API_KEY", "demo-platzhalter-anthropic-a1b2"],
    ["OPENROUTER_API_KEY", "demo-platzhalter-openrouter-c3d4"],
    ["SUPABASE_URL", "https://demo-platzhalter.supabase.co"],
    ["SUPABASE_SERVICE_ROLE_KEY", "demo-platzhalter-supabase-e5f6"],
    ["WEB_ENABLED", "true"],
    ["USER_NAME", "Demo"],
    ...(editAllowed ? [["WEB_ALLOW_KEY_EDIT", "true"] as [string, string]] : []),
  ]);
  const atStart = Object.fromEntries(values);
  return {
    values,
    read: async () => Object.fromEntries(values),
    set: async (name, value) => {
      values.set(name, value);
    },
    remove: async name => values.delete(name),
    running: () => atStart,
    editEnabledAtStart: () => editAllowed,
  };
}

/**
 * Ziel-Attrappe (Issue #76): ein Ziel im Topic „Strategie" (topic-31), die
 * Knöpfe ändern nur den Speicher. Nichts aus src/lib, keine Goal-Engine.
 */
export function createDemoGoals(): GoalPort {
  let card: GoalCard | null = {
    goalId: 1790000000000,
    goal: "Preismodell für das Beratungspaket bis Freitag festlegen",
    agent: "strategy",
    status: "active",
    running: true,
    turnsUsed: 3,
    maxTurns: 10,
    note: "Nächster Schritt: drei Preisstufen gegen die Kosten rechnen",
    actions: ["pause", "stop"],
  };
  const listeners = new Set<(conversationId: string, card: GoalCard | null) => void>();
  const ID = "topic-31";
  return {
    async get(conversationId) {
      return conversationId === ID ? card : null;
    },
    async act(conversationId, action, goalId) {
      if (conversationId !== ID || !card || card.goalId !== goalId || !card.actions.includes(action)) {
        return { status: "stale", card: conversationId === ID ? card : null };
      }
      if (action === "stop") card = null;
      else {
        const next = { ...card };
        if (action === "pause") Object.assign(next, { status: "paused", running: false, note: "Vom User pausiert" });
        else Object.assign(next, { status: "active", running: true, ...(action === "more" ? { maxTurns: next.maxTurns + 5 } : {}) });
        next.actions = goalCardActions(next);
        card = next;
      }
      for (const listener of [...listeners]) listener(ID, card);
      return { status: "ok", card };
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export interface DemoServer {
  server: WebServer;
  /** Temporäres Verzeichnis mit Sessions und Gesprächen der Demo */
  dir: string;
  /** Simuliert eine in Telegram geschriebene Nachricht: live an offene Browser; false bei unbekannter ID */
  receiveTelegram(id: string, role: "user" | "assistant", text: string, agent?: string): boolean;
  /** Simuliert eine Meldung aus einem anderen Prozess (Issue #47), optional mit Rückfrage (Issue #118): live an offene Browser */
  receiveNotice(id: string, source: string, text: string, file?: NoticeFile, choiceId?: string): boolean;
  /** Demo-Ablage der Beispieldateien (im temporären Verzeichnis) */
  filesDir: string;
  /** Rückfragen der Demo (Issue #115): decideInTelegram simuliert einen Klick in Telegram */
  choices: DemoChoices;
  /**
   * Simuliert eine geschriebene Topic-Zuordnung (Issue #119): Topic anlegen
   * oder Titel/Agent setzen und das Topic-Ereignis an offene Browser melden
   */
  changeTopic(topicId: number, fields: { title?: string; agent?: string }): void;
  stop(): Promise<void>;
}

export async function startDemoServer(
  config: WebConfig,
  deps: {
    /** Eigener Prüf-Server: öffentlicher Tunnel, Passwort statt automatischer Demo-Anmeldung. */
    review?: boolean;
    /** Nur Demo/Test: erzeugt ohne übergebenen Chat eine Attrappe mit dieser Antwortdauer. */
    chatDelayMs?: number;
    askTimeoutMs?: number;
    chat?: WebChat;
    telegramChat?: WebChat;
    /** Rechte des Bots in der Demo-Gruppe (Issue #30), Standard: alle */
    topicRights?: TopicRights;
    /** Status-Attrappe (Issue #37), Standard: createDemoStatus() */
    status?: StatusPort;
    /** Routinen-Attrappe (Issue #284), Standard: createDemoRoutines() */
    routines?: RoutinesPort;
    jobs?: JobsPort;
    pipelines?: PipelinesPort;
    /** Fäden-Attrappe (Issue #293), Standard: createDemoThreads über den Demo-Einstellungen */
    threads?: ThreadsPort;
    /** Erinnerungs-Attrappe (Issue #323), Standard: createDemoReminders() mit Beispieldaten */
    reminders?: RemindersPort;
    /** Motor-Attrappe (Issue #126), Standard: createDemoEngines über den Demo-Einstellungen */
    engines?: EnginePort;
    /** Fertige Anzeige-Attrappe, nie ein Schlüssel oder Netzabruf (Issue #674). */
    openrouterKey?: OpenRouterKeyPort;
    /** Einstellungen, Anweisungen, Modell-Listen (Issue #38), Standard: Attrappen im Speicher */
    settings?: SettingsPort & { data?(): SettingsData };
    /** Status der Sprechmodi (Issue #248), Standard: createDemoVoice über den Demo-Einstellungen */
    voice?: VoicePort;
    /** Sprechmodus (Issue #249); ohne Angabe die Demo-Attrappe (createDemoSpeech) */
    speech?: SpeechPort;
    instructions?: InstructionsPort;
    models?: ModelCatalog;
    /** Agenten-Katalog (Issue #50), Standard: createDemoAgentCatalog mit den Demo-Topics */
    agentCatalog?: AgentCatalogPort;
    /** Ziele (Issue #76), Standard: createDemoGoals() */
    goals?: GoalPort;
    /** Rückfragen (Issue #115), Standard: createDemoChoices() */
    choices?: DemoChoices;
    /** Slash-Befehle (Issue #77), Standard: createDemoCommands() */
    commands?: CommandPort;
    /** Schlüssel (Issue #62), Standard: createDemoKeys() im Speicher */
    keys?: KeysPort;
    /**
     * Web Push (Issue #225): Schlüssel nur im Speicher, Abos im temporären
     * Verzeichnis der Demo. Ohne: Reiter „Benachrichtigungen" meldet „nicht eingerichtet".
     */
    push?: PushDeps;
    /** Feste Oberflächen-Version (Issue #111), für den Versionswechsel im Browser-Durchlauf */
    uiVersion?: string;
    log?: (message: string) => void;
  } = {}
): Promise<DemoServer> {
  if (deps.review) assertReviewConfig(config, true);
  // Vor dem Anlegen von Dateien prüfen; createWebServer prüft noch einmal
  if (config.host !== DEMO_HOST) throw new Error(`Demo-Modus nur auf ${DEMO_HOST}, nicht auf ${config.host}`);
  const dir = await mkdtemp(join(tmpdir(), "tybo-web-demo-"));
  try {
    const dataDir = join(dir, "web");
    const seed = deps.review ? seedReviewConversations : seedDemoConversation;
    await seed(new ConversationStore({ dir: dataDir }));
    // Beispieldateien der Meldungen (Issue #47) in einer eigenen Ablage
    const filesDir = join(dir, "outbox");
    await writeDemoFiles(filesDir);
    if (!deps.review) await writeDemoConversationFiles(dir, demoFileContents().image);
    const agents = createDemoAgents({ review: deps.review, rights: deps.topicRights, log: deps.log, settings: DEMO_SETTINGS });
    const choices = deps.choices ?? createDemoChoices();
    const demoTopics = agents.topics;
    const { telegram, topics } = demoTopics;
    const listeners = new Set<(event: TelegramLiveEvent) => void>();
    const publish = (event: TelegramLiveEvent) => {
      for (const listener of [...listeners]) listener(event);
    };
    const topicListeners = new Set<(event: TelegramTopicChangeEvent) => void>();
    const telegramLive: TelegramLiveFeed = {
      subscribe(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      subscribeTopicChanges(listener) {
        topicListeners.add(listener);
        return () => topicListeners.delete(listener);
      },
    };
    // Nachrichten mit Anhängen bleiben im Verlauf der Attrappe (Issue #73); ohne Anhänge wie bisher nur live
    const withAttachmentLog = (chat: WebChat): WebChat => ({
      ...chat,
      async runTurn(opts) {
        if (!opts.accepted && (deps.review || opts.attachments?.length || opts.via === "app") && opts.messageId) {
          telegram.recordUserMessage(
            opts.conversationId,
            opts.messageId,
            opts.text,
            opts.receivedAt ?? new Date().toISOString(),
            (opts.attachments ?? []).map(a => toApiAttachment(opts.conversationId, a)),
            opts.via
          );
        }
        const result = await chat.runTurn(opts);
        if ((deps.review || opts.via === "app") && !result.aborted && !result.failed && result.text.trim()) {
          const event = telegram.receive(opts.conversationId, "assistant", result.text, opts.agent);
          if (event?.message) return { ...result, messageId: event.message.id };
        }
        return result;
      },
    });
    const apns = deps.review ? undefined : createDemoApns();
    const demoChat = () => deps.review ? createReviewChat(deps.askTimeoutMs)
      : deps.chatDelayMs === undefined ? undefined : createFakeChat({ delayMs: deps.chatDelayMs, stepMs: 0 });
    const telegramChat = deps.telegramChat ?? demoChat();
    const server = await createWebServer(config, {
      askTimeoutMs: deps.askTimeoutMs,
      inboxStorage: createDemoInbox(),
      inboxFile: join(dir, "web-inbox.sqlite"),
      demo: true,
      review: deps.review,
      apns: apns?.sender,
      demoApns: apns?.list,
      // Die Demo besitzt nur lokale Beispieldaten, keinen Supabase-Verlauf.
      storeBackend: "file",
      dataDir,
      sessionFile: join(dir, "web-sessions.json"),
      deviceFile: join(dir, "web-devices.json"),
      chat: deps.chat ?? demoChat(),
      telegram,
      telegramConfigured: true,
      telegramLive,
      // Schreiben in Topics antwortet in der Demo die Attrappe; nichts geht nach Telegram
      telegramChat: telegramChat ? withAttachmentLog(withDemoAutoTitle(telegramChat, demoTopics, publish)) : undefined,
      // Anhänge (Issue #73): eigene Ablage im temporären Verzeichnis der Demo
      uploads: deps.review ? new ReviewUploadStore({ dir: join(dir, "uploads"), log: deps.log })
        : new UploadStore({ dir: join(dir, "uploads"), log: deps.log }),
      // Topics verwalten (Issue #29) gegen die Attrappe
      topics,
      // Status mit Neustart nur im Speicher (Issue #37)
      status: deps.status ?? createDemoStatus(),
      // Routinen (Issue #284): feste Beispieldaten, nie launchctl oder pm2
      routines: deps.routines ?? createDemoRoutines(),
      jobs: deps.jobs ?? createDemoJobs(choices),
      pipelines: deps.pipelines ?? createDemoPipelines(),
      // Offene Fäden (Issue #293): Beispieldaten im Speicher, an und aus über dieselben Einstellungen
      threads: deps.threads ?? createDemoThreads({ settings: deps.settings?.data ? (deps.settings as SettingsPort & { data(): SettingsData }) : agents.settings }),
      // Erinnerungen (Issue #323): Beispieldaten im Speicher, nie data/reminders.json oder Supabase
      reminders: deps.reminders ?? createDemoReminders(),
      // Einstellungen nur im Speicher, Modell-Listen ohne Netz (Issue #38)
      settings: deps.settings ?? agents.settings,
      // Motor (Issue #126): Codex verfügbar, „Recherche" weicht ab; nie ein echter Prüfbefehl.
      // Über denselben Einstellungen wie /api/settings, auch wenn sie hereingereicht werden
      engines: deps.engines ?? createDemoEngines(deps.settings?.data ? (deps.settings as SettingsPort & { data(): SettingsData }) : agents.settings),
      openrouterKey: deps.openrouterKey ?? createDemoOpenRouterKey(),
      // Sprechmodus (Issue #248): Status aus festen Anbietern und denselben Demo-Einstellungen
      voice: deps.voice ?? createDemoVoice(deps.settings?.data ? (deps.settings as SettingsPort & { data(): SettingsData }) : agents.settings),
      // Sprechmodus (Issue #249): fester erkannter Text, die Browser-Stimme spricht
      speech: deps.speech ?? createDemoSpeech(),
      // Agenten verwalten nur im Speicher, mit Topics und Einstellungen verbunden (Issue #50)
      agentCatalog: deps.agentCatalog ?? agents.catalog,
      instructions: deps.instructions ?? createDemoInstructions(),
      // /new aus dem Terminal-Chat (Issue #61): keine echte Session, nur der Hinweis
      resetConversation: demoSessionReset,
      models: deps.models ?? createDemoModels(),
      // Download und Vorschau der Beispieldateien (Issue #47)
      files: { source: telegram.files, dir: filesDir } satisfies FilesDeps,
      // Status-Karte eines Ziels im Topic „Strategie" (Issue #76), nur im Speicher
      goals: deps.goals ?? createDemoGoals(),
      // Rückfrage-Knöpfe im Topic „Strategie" (Issue #115), Register nur im Speicher
      choices,
      // Befehlsliste und Rückmeldungen (Issue #77) mit dem echten Register, ohne Wirkung
      commands: deps.commands ?? createDemoCommands(),
      // Schlüssel nur im Speicher, nie die echte .env (Issue #62)
      keys: deps.keys ?? createDemoKeys(),
      push: deps.review ? undefined : deps.push,
      uiVersion: deps.uiVersion,
      log: deps.log,
      ...(deps.review ? reviewPresentation() : {}),
    });
    return {
      server,
      dir,
      filesDir,
      choices,
      receiveNotice(id, source, text, file, choiceId) {
        const event = telegram.receiveNotice(id, source, text, file, choiceId);
        if (!event) return false;
        publish(event);
        return true;
      },
      changeTopic(topicId, fields) {
        telegram.upsertTopic(topicId, fields);
        for (const listener of [...topicListeners]) listener({ conversationId: `topic-${topicId}` });
      },
      receiveTelegram(id, role, text, agent) {
        const event = telegram.receive(id, role, text, agent);
        if (!event) return false;
        publish(event);
        return true;
      },
      async stop() {
        await server.stop();
        await rm(dir, { recursive: true, force: true });
      },
    };
  } catch (e) {
    await rm(dir, { recursive: true, force: true });
    throw e;
  }
}

/**
 * Befehle der Demo (Issue #77), wie GET /api/commands sie im Bot liefert.
 * Feste Liste, weil web:dev nur aus src/web laden darf; ein Test gleicht sie
 * mit dem echten Register (src/lib/commands) ab.
 */
export const DEMO_COMMANDS: readonly CommandListEntry[] = [
  { name: "help", aliases: ["hilfe"], description: "Spickzettel aller Befehle", args: "none" },
  { name: "stop", aliases: ["abbruch"], description: "Laufende Antwort oder Ziel-Arbeit sofort abbrechen", args: "none" },
  { name: "new", aliases: ["reset"], description: "Gespräch frisch starten, der Verlauf bleibt", args: "none" },
  { name: "topics", aliases: [], description: "Welches Topic welchem Agenten gehört", args: "none" },
  {
    name: "motor",
    aliases: ["engine"],
    description: "Motor und Stand zeigen, wechseln, Automatik an/aus, neu prüfen",
    args: "optional",
    argsHint: "[werkzeuge|claude|codex|opencode|api|standard|auto an|auto aus|pruefen]",
  },
  {
    name: "agent",
    aliases: [],
    description: "Agenten anpassen, z.B. /agent research: antworte kuerzer",
    args: "optional",
    argsHint: "[<agent>[: <anweisung>|undo|reset]]",
  },
  {
    name: "goal",
    aliases: [],
    description: "Stehendes Ziel: ich arbeite selbstständig weiter, bis es erreicht ist",
    args: "optional",
    argsHint: "[<ziel>|status|pause|weiter|stop|max <n>|gate add <cmd>|gate list|gate clear]",
  },
  { name: "goals", aliases: [], description: "Gespeicherte Ziele", args: "none" },
  // Gedächtnis (Issue #333)
  { name: "remember", aliases: [], description: "Fakt dauerhaft merken", args: "optional", argsHint: "<fakt>" },
  { name: "forget", aliases: [], description: "Gespeicherten Fakt vergessen, der den Text enthält", args: "optional", argsHint: "<text>" },
  { name: "memory", aliases: ["facts"], description: "Alle gespeicherten Fakten", args: "none" },
  { name: "track", aliases: [], description: "Ziel speichern, mit Frist: <ziel> | deadline: <frist>", args: "optional", argsHint: "<ziel> [| deadline: <frist>]" },
  { name: "done", aliases: [], description: "Gespeichertes Ziel als erledigt markieren", args: "optional", argsHint: "<text>" },
  { name: "cancel", aliases: [], description: "Gespeichertes Ziel streichen", args: "optional", argsHint: "<text>" },
  { name: "recall", aliases: ["search", "find"], description: "Frühere Gespräche durchsuchen", args: "optional", argsHint: "<frage>" },
  { name: "kern", aliases: ["core"], description: "Fester Kern im Prompt: zeigen, Entwurf aus den Fakten, ändern, löschen", args: "optional", argsHint: "[entwurf | setzen <text> | loeschen]" },
  { name: "wissen", aliases: [], description: "Aktive Wissenseinträge zeigen und nach Rückfrage löschen", args: "optional", argsHint: "[Seite | loeschen <Kennung>]" },
  { name: "learn", aliases: [], description: "Quelle in die Knowledge Base destillieren", args: "optional", argsHint: "<URL oder Text>" },
  { name: "credit", aliases: [], description: "Verbrauch: Claude-Abo und Motoren im laufenden Zyklus", args: "none" },
  { name: "plan", aliases: [], description: "Eigene Obergrenze und Verbrauchszähler anzeigen", args: "optional" },
  { name: "critic", aliases: [], description: "Stress-Test einer Idee durch den Critic", args: "required", argsHint: "<idee>" },
  { name: "board", aliases: [], description: "Board-Sitzung: alle Board-Agenten nacheinander, dann die Zusammenfassung", args: "optional", argsHint: "[thema]" },
  { name: "routine", aliases: [], description: "Den hier gezeigten Ablauf als Routine einfrieren", args: "optional", argsHint: "[Hinweis]" },
  { name: "routinen", aliases: [], description: "Zeitgesteuerte Dienste: Zeitplan, Status, letzter und nächster Lauf", args: "optional", argsHint: "[name]" },
  { name: "jobs", aliases: [], description: "Hintergrund-Jobs: laufende und zuletzt beendete", args: "none" },
  { name: "tasks", aliases: [], description: "Aufträge dieses Gesprächs: was läuft und was auf deine Antwort wartet", args: "none" },
  { name: "faeden", aliases: ["threads"], description: "Offene Fäden: meine Fragen, auf die noch eine Antwort fehlt", args: "optional", argsHint: "[alle | zu <nr>]" },
  { name: "erinnerungen", aliases: ["reminders"], description: "Offene Erinnerungen aller Gespräche, absagen mit der Kennung", args: "optional", argsHint: "[absagen <kennung>]" },
  { name: "voice", aliases: [], description: "Antwort als Sprachnachricht", args: "required", argsHint: "<text>" },
  { name: "anruf", aliases: [], description: "Ich rufe dich an, mit oder ohne Anlass", args: "optional", argsHint: "[anlass]" },
  { name: "sprachagent", aliases: [], description: "Sprachagenten: liste, testen, loeschen, link, neu, aendern", args: "optional", argsHint: "[liste | testen <kennung> | loeschen <kennung> | link <kennung> | neu <beschreibung> | aendern <kennung> <wunsch>]" },
  { name: "sprachagenten", aliases: [], description: "Alle Sprachagenten (wie /sprachagent liste)", args: "optional", argsHint: "[testen <kennung> | loeschen <kennung> | link <kennung> | neu <beschreibung> | aendern <kennung> <wunsch>]" },
];

/** Befehlsname am Anfang der Nachricht („/New@bot x" → „new"), sonst null */
function demoCommandName(text: string): string | null {
  const m = /^\/([a-z0-9_]+)(?:@\S+)?(?:\s|$)/i.exec(text.trim());
  if (!m) return null;
  const word = m[1].toLowerCase();
  const found = DEMO_COMMANDS.find(c => c.name === word || c.aliases.includes(word));
  return found ? found.name : null;
}

/** Wie COMMAND_TEXT.voiceSent in src/lib/commands/builtin.ts (ein Test gleicht ab) */
export const DEMO_VOICE_SENT_TEXT = "Sprachnachricht in Telegram gesendet.";

/**
 * Befehls-Port für Demo, web:dev und den Browser-Durchlauf (Issue #77):
 * ausgeführt wird nichts. /new antwortet wie nach einem Reset, /board
 * scheitert wie ohne eingerichtete Board-Sitzungen (zeigt den Fehlerkasten),
 * /voice (Issue #78) zeigt eine Antwort und die Meldung wie in einem
 * gespiegelten Gespräch, ohne Audio; alle anderen melden, dass die Demo sie
 * nur nachstellt.
 */
export function createDemoCommands(): CommandPort {
  return {
    list: () => DEMO_COMMANDS.map(c => ({ ...c, aliases: [...c.aliases] })),
    match(text) {
      const name = demoCommandName(text);
      return name ? { name, whileBusy: name === "stop" } : null;
    },
    async run(req) {
      const name = demoCommandName(req.text);
      if (!name) return { failed: COMMANDS_TEXT.failed };
      if (name === "board") return { failed: COMMANDS_TEXT.boardUnavailable };
      if (name === "new") await req.notice("Neue Session gestartet. Der Verlauf bleibt stehen.");
      else if (name === "voice") {
        const args = req.text.trim().replace(/^\/\S+\s*/, "");
        await req.answer(`Demo-Antwort auf „${args}". Im Bot käme sie zusätzlich als Sprachnachricht in Telegram an.`, { agent: req.agent });
        await req.notice(DEMO_VOICE_SENT_TEXT);
      }
      else await req.notice(`/${name} ist in der Demo nur nachgestellt, es passiert nichts.`);
      return {};
    },
  };
}

/**
 * Session-Reset für Demo und web:dev (Issue #61): es gibt keine Claude-
 * Sessions, also ist nie etwas zurückzusetzen.
 */
export const demoSessionReset: ConversationSessionReset = async (_id, options) => {
  await options?.beforeReset?.();
  await options?.whileBlocked?.();
  return { status: "done", reset: 0, sessionMode: true };
};

/** Effort-Stufen wie EFFORT_LEVELS in src/lib/settings.ts (die Demo importiert src/lib nicht) */
const DEMO_EFFORT_LEVELS = ["low", "medium", "high", "xhigh", "max"] as const;
const DEMO_AGY_EFFORT_LEVELS = ["low", "medium", "high", "xhigh"] as const;

/**
 * Motoren der Demo (Issue #126), wie SELECTABLE_ENGINES, CODEX_EFFORT_LEVELS,
 * CODEX_SANDBOX_LEVELS in src/lib/settings.ts; ein Test gleicht sie ab.
 */
export const DEMO_ENGINE_OPTIONS = {
  engines: [
    { id: "claude", label: "Claude Code" },
    { id: "codex", label: "Codex" },
    { id: "opencode", label: "OpenCode" },
    { id: "api", label: "Anthropic API" },
    { id: "agy", label: "Google Antigravity" },
  ],
  agy: { auth: "apiKey", released: true },
  codexEffortLevels: [...DEMO_EFFORT_LEVELS],
  codexSandboxLevels: ["read-only", "workspace-write", "full"],
  codexDefaultSandbox: "full",
  opencodePermissionLevels: ["ask-deny", "auto"],
  opencodeDefaultPermission: "auto",
} as const;

/**
 * Sprach-Anbieter der Demo (Issue #248), Kennungen wie STT_IDS und TTS_IDS in
 * src/lib/speech/ids.ts (ein Test gleicht ab). Je Stufe mindestens ein
 * verfügbarer und ein nicht verfügbarer Anbieter; nie eine echte Prüfung.
 */
export const DEMO_SPEECH_OPTIONS: SpeechOptions = {
  stt: [
    { id: "parakeet", label: "Parakeet", local: true, available: false, reason: "nicht installiert" },
    { id: "whisper-cpp", label: "whisper.cpp", local: true, available: true },
    { id: "elevenlabs", label: "ElevenLabs", local: false, available: false, reason: "ELEVENLABS_API_KEY fehlt" },
    { id: "gemini", label: "Gemini", local: false, available: true },
  ],
  tts: [
    { id: "browser", label: "Browser-Stimme", local: true, where: "browser", available: true },
    { id: "qwen3-mlx", label: "Qwen3-TTS", local: true, where: "server", available: false, reason: "Python-Umgebung für Qwen3-TTS fehlt" },
    { id: "elevenlabs", label: "ElevenLabs", local: false, where: "server", available: false, reason: "ELEVENLABS_API_KEY fehlt" },
    { id: "gemini", label: "Gemini", local: false, where: "server", available: true },
    // Issue #252: lokale Stimme eingerichtet, Piper nicht (mit Namensnennung wie in src/lib/speech/pocket.ts und piper.ts)
    {
      id: "pocket",
      label: "Pocket TTS (Kyutai)",
      local: true,
      where: "server",
      available: true,
      note: "Stimme: Kyutai Pocket TTS, Modell und Stimme juergen CC-BY-4.0 (huggingface.co/kyutai/pocket-tts-without-voice-cloning)",
    },
    {
      id: "piper",
      label: "Piper (Thorsten)",
      local: true,
      where: "server",
      available: false,
      reason: "nicht eingerichtet, tybo setup sprache ausführen",
      note: "Stimme: Piper (piper-tts 1.8.0, GPL-3.0, eigener Prozess) mit de_DE-thorsten-medium, Datensatz Thorsten-Voice CC0 (huggingface.co/rhasspy/piper-voices)",
    },
    // Issue #253: eigene Stimme, gewählt im Abschnitt „Eigene Stimme"
    {
      id: "clone",
      label: "Eigene Stimme (KI-Stimme)",
      local: true,
      where: "server",
      available: false,
      reason: "keine eigene Stimme gewählt (Abschnitt Eigene Stimme)",
    },
  ],
  languages: ["de", "en"],
};

/** Sprachcode wie SPEECH_LANGUAGE_PATTERN in src/lib/speech/ids.ts */
const DEMO_SPEECH_LANGUAGE = /^(auto|[a-z]{2})$/;

/**
 * Status des Sprechmodus der Demo wie localMode in src/lib/speech/chain.ts,
 * aus DEMO_SPEECH_OPTIONS und speech in den Demo-Einstellungen.
 */
export function demoLocalMode(settings: SettingsData, options: SpeechOptions = DEMO_SPEECH_OPTIONS): LocalModeStatus {
  const sttChoice = settings.speech?.stt ?? "auto";
  const ttsChoice = settings.speech?.tts ?? "auto";
  let stt: LocalModeStatus["stt"] = null;
  let sttReason: string | undefined;
  if (sttChoice !== "auto") {
    const p = options.stt.find(o => o.id === sttChoice);
    stt = { id: sttChoice, label: p?.label ?? sttChoice, local: p?.local ?? false, available: !!p?.available };
    if (!stt.available) sttReason = `Hören: ${stt.label} ist nicht verfügbar${p?.reason ? ` (${p.reason})` : ""}`;
  } else {
    const p = options.stt.find(o => o.available);
    if (p) stt = { id: p.id, label: p.label, local: p.local, available: true };
    else sttReason = "Hören: kein Anbieter eingerichtet";
  }
  const ttsId = ttsChoice === "auto" ? "browser" : ttsChoice;
  const t = options.tts.find(o => o.id === ttsId);
  const tts: LocalModeStatus["tts"] = { id: ttsId, label: t?.label ?? ttsId, where: t?.where ?? "server", available: !!t?.available };
  const ttsReason = tts.available ? undefined : `Sprechen: ${tts.label} ist nicht verfügbar${t?.reason ? ` (${t.reason})` : ""}`;
  const ready = !!stt && stt.available && tts.available;
  const reason = [sttReason, ttsReason].filter(Boolean).join("; ");
  return { ready, ...(ready || !reason ? {} : { reason }), stt, tts };
}

/** Sprach-Status der Demo (Issue #248) über den Demo-Einstellungen */
export function createDemoVoice(settings: { data(): SettingsData }, options: SpeechOptions = DEMO_SPEECH_OPTIONS): VoicePort {
  return { localMode: () => demoLocalMode(settings.data(), options) };
}

/** Was die Demo aus jeder Äußerung „erkennt" */
export const DEMO_TRANSCRIPT = "Was steht heute an?";

/**
 * Sprechmodus der Demo (Issue #249): jede Äußerung ergibt denselben Text, und
 * es spricht der Browser (POST /api/speech/tts antwortet mit 409). Nie ein
 * echter Anbieter, kein Netzwerk.
 */
export function createDemoSpeech(): SpeechPort {
  return {
    recognize: async () => ({ ok: true, text: DEMO_TRANSCRIPT, provider: "demo" }),
    synthesize: async () => ({ ok: false, reason: "browser" }),
  };
}

/** Verfügbarkeit in der Demo: OpenCode nicht bereit, übrige Motoren angemeldet, erfundene Versionen. */
export const DEMO_ENGINE_AVAILABILITY: EngineAvailability[] = [
  { engine: "claude", label: "Claude Code", installed: true, loggedIn: true, version: "2.1.281" },
  { engine: "codex", label: "Codex", installed: true, loggedIn: true, version: "0.155.1" },
  { engine: "opencode", label: "OpenCode", installed: false, loggedIn: false, message: "OpenCode ist nicht installiert" },
  { engine: "api", label: "Anthropic API", installed: true, loggedIn: true },
  { engine: "agy", label: "Google Antigravity", installed: true, loggedIn: null, ready: true, installationUnknown: false,
    agy: { auth: "apiKey", released: true, budget: { agyUsd: 4.3, globalUsd: 7.3, runUsd: 0.5 } } },
];

/** Synthetischer gesperrter Kontozustand für die Browserprobe der Sperranzeige, nicht der Produktstand. */
export const DEMO_AGY_ACCOUNT: EngineAvailability = {
  engine: "agy", label: "Google Antigravity", installed: false, installationUnknown: true, loggedIn: null, ready: false,
  message: "agy ist für diese Anmeldeart nicht zur Auswahl freigegeben.",
  agy: { auth: "account", released: false, identity: "unverified", creditsRemaining: 0 },
};

/** Nur erfundene Werkzeugnamen; der Status hat einen eigenen Antworttyp. */
export const DEMO_STATUS_ENGINES: StatusEngineAvailability[] = DEMO_ENGINE_AVAILABILITY.map(availability => {
  const engine = availability.engine;
  const tools: EngineTools = {
    inventory: {
      mcp: [{ name: "beispiel-dateien", origin: engine === "codex" || engine === "api" ? "tybo" : "engine" }],
      skills: engine === "api" ? [] : [{ name: "beispiel-gruss", origin: engine === "codex" ? "tybo" : "engine" }],
      notes: engine === "claude" ? "self" : engine === "codex" ? "passed" : "off", state: "ok",
    },
    gaps: { mcp: [], hints: [], skills: [], notes: false, plugins: null, fixed: [] },
  };
  if (engine !== "claude") {
    tools.gaps.mcp = [{ name: "beispiel-suche", reason: engine === "codex" ? "auth_unknown" : "not_in_engine" }];
    tools.gaps.fixed = ["connectors", "plugins", "hooks", "builtin"];
    tools.gaps.plugins = 2;
    tools.gaps.notes = engine !== "codex";
  } else tools.inventory.mcp.push({ name: "beispiel-suche", origin: "engine" });
  if (engine === "codex") tools.gaps.hints = [{ name: "beispiel-tybo-dienst", reason: "secret_in_url" }];
  if (engine === "api") tools.gaps.fixed.push("skills");
  if (engine === "agy") {
    tools.inventory = { mcp: [{ name: "beispiel-nativ", origin: "native" }, { name: "beispiel-dateien", origin: "tybo" }],
      skills: [{ name: "beispiel-skill", origin: "native", status: "bound", reason: "version_unproven" },
        { name: "beispiel-gruss", origin: "tybo", status: "found", reason: "temporary" }], notes: "passed", state: "unknown", skillVersion: "unproven",
      sourceIssues: [{ source: "agy_skill_manifest", reason: "permission_denied" }],
      rules: { sources: [{ file: "AGENTS.md", scope: "project", origin: "engine", depth: 0 }], claude: "off", conflict: true, truncated: false },
      claudeNotes: { status: "passed", truncated: true }, skillLimits: [{ id: "connectors", reason: "separate_approval" },
        { id: "plugins", reason: "separate_approval" }, { id: "hooks", reason: "not_transferred" }] };
    tools.gaps = { mcp: [{ name: "beispiel-suche", reason: "http_unproven" }], hints: [{ name: "beispiel-server", reason: "command_missing" }],
      skills: [{ name: "beispiel-skill", reason: "version_unproven" }], notes: false, plugins: null, fixed: ["builtin"] };
  }
  return { ...availability, tools: { inventory: tools.inventory, gaps: toolGapsResponse(tools.gaps, engine) } };
});

/** Session-Schlüssel des Direktchats der Demo (erfundene Nutzer-ID) */
export const DEMO_DM_SESSION_KEY = "dm:1000000001";
/** Das Topic „Recherche" der Demo läuft mit Codex (Ausnahme wie nach /motor codex) */
export const DEMO_CODEX_TOPIC = "topic-443";
/** Im Topic „Finanzen" ist OpenCode eingestellt; da er fehlt, antwortet eine Ersatzstufe (Issue #675) */
export const DEMO_OPENCODE_TOPIC = "topic-12";

/** Session-Schlüssel wie conversationSessionKey im Bot, für die Demo-Gespräche */
export function demoSessionKey(conversationId: string): string | null {
  if (conversationId === "dm") return DEMO_DM_SESSION_KEY;
  const topic = /^topic-(\d{1,10})$/.exec(conversationId);
  // General kommt wie in Telegram ohne Thread-ID an: group:<chat>
  if (topic) return topic[1] === "1" ? `group:${DEMO_GROUP_ID}` : `topic:${DEMO_GROUP_ID}:${topic[1]}`;
  return /^[A-Za-z0-9-]{1,64}$/.test(conversationId) ? `web:${conversationId}` : null;
}

/** Beispielstand der Einstellungen in der Demo, mit der Codex-Ausnahme für „Recherche" und OpenCode für „Finanzen" */
export const DEMO_SETTINGS: SettingsData = {
  agents: { general: { model: "claude-fable-5-2" }, research: { model: "claude-sonnet-5" }, critic: { effort: "xhigh" } },
  engine: {
    topics: { [`topic:${DEMO_GROUP_ID}:443`]: "codex", [`topic:${DEMO_GROUP_ID}:12`]: "opencode" },
    backups: [{ engine: "claude", model: "claude-opus-5-5" }, { engine: "codex" },
      { engine: "claude", model: "claude-sonnet-5-5" }, { engine: "opencode" }],
    auto: { threshold: 95 },
  },
};

/**
 * Motor-Attrappe (Issue #126) über den Einstellungen der Demo: Standard und
 * Ausnahmen aus settings.data(), Verfügbarkeit fest. Änderungen erkennt ein
 * Abgleich wie im Bot (createBotEngines), auch nach PATCH /api/settings.
 */
export function createDemoEngines(
  settings: Pick<SettingsPort, "readForWrite" | "write"> & { data(): SettingsData },
  options: { availability?: EngineAvailability[]; watchMs?: number; now?: () => number; agyAuth?: "apiKey" | "account" } = {}
): EnginePort {
  const availability = () => options.availability ?? DEMO_ENGINE_AVAILABILITY.map(a => a.engine === "agy" && options.agyAuth === "account" ? DEMO_AGY_ACCOUNT : a);
  const standard = () => {
    const own = settings.data().engine?.default;
    return own ? { engine: own, source: "settings" as const } : { engine: "claude", source: "code" as const };
  };
  const resolvedModels = (): Record<string, string | null> => {
    const data = settings.data();
    const model = data.agents?.general?.model ?? data.defaults?.model ?? DEMO_CODE_DEFAULTS.model;
    return { claude: model,
      // Wie apiModel; der Demo-Server importiert keine Motor-Laufzeit.
      api: /^claude-[a-z0-9][\w.-]*$/.test(model) ? model : DEMO_CODE_DEFAULTS.model,
      codex: data.engine?.codex?.model ?? null, opencode: data.engine?.opencode?.model ?? null, agy: options.agyAuth === "account" ? null : data.engine?.agy?.model ?? "gemini-4-neon" };
  };
  const overrides = (): Record<string, string> => ({ ...(settings.data().engine?.topics ?? {}) });
  // Feste Beispielmessungen ab dem Start der Demo, nie Dateien oder Motoren abfragen.
  const now = (options.now ?? Date.now)();
  const since = new Date(now - 60_000).toISOString();
  const reset = new Date(now + 24 * 60 * 60_000).toISOString();
  const blocks: EngineBlockView[] = [
    { engine: "claude", cause: "threshold", window: "weekly_scoped:fable", percent: 96, since, until: reset, resetKnown: true },
    { engine: "claude", cause: "limit", family: "opus", since, until: new Date(now + 60 * 60_000).toISOString(), resetKnown: false },
  ];
  const usage: EngineSwitchView["usage"] = {
    claude: [{ id: "weekly_scoped:fable", state: "known", percent: 96, measuredAt: since, resetsAt: reset, source: "report" },
      { id: "session", state: "expired", measuredAt: since, resetsAt: new Date(now - 1).toISOString(), source: "stream" }],
    codex: [{ id: "weekly_all", state: "known", percent: 42, measuredAt: since, resetsAt: reset, source: "session-file" }],
    opencode: [], api: [],
    agy: options.agyAuth === "account" ? [
      { id: "scoped:neon:300", state: "known", percent: 20, measuredAt: since, resetsAt: reset, source: "report" },
      { id: "scoped:neon:10080", state: "known", percent: 42, measuredAt: since, source: "report" },
      { id: "scoped:hydrogen:300", state: "unknown", measuredAt: since, source: "report" },
    ] : [],
  };
  const switchStatus = async (availability: readonly EngineAvailability[], data = settings.data(), wish?: string, agent = "general"): Promise<EngineSwitchView> => {
    const threshold = data.engine?.auto?.threshold ?? 95;
    const auto = { enabled: !!data.engine?.backups?.length && (data.engine?.auto?.enabled ?? true), threshold,
      returnBelow: data.engine?.auto?.returnBelow ?? threshold - 15 };
    const activeBlocks = data.engine?.backups?.length ? blocks.filter(block => Date.parse(block.until) > (options.now ?? Date.now)() && (block.cause !== "threshold" || auto.enabled)) : [];
    const idOf = (stage: { engine: string; model?: string }) => stage.engine === "claude" && stage.model ? `claude:${stage.model}` : stage.engine;
    const stages: { engine: string; model?: string }[] = [{ engine: wish ?? data.engine?.default ?? "claude" }];
    for (const stage of [{ engine: data.engine?.default ?? "claude" }, ...data.engine?.backups ?? []]) {
      if (stage.engine !== "api" && !stages.some(previous => idOf(previous) === idOf(stage) || (!stage.model && previous.engine === stage.engine))) stages.push(stage);
    }
    let answering = false;
    const order: EngineStageView[] = stages.map(stage => {
      const chosenModel = stage.model ?? (stage.engine === "claude" || stage.engine === "api"
        ? data.agents?.[agent]?.model ?? data.defaults?.model ?? DEMO_CODE_DEFAULTS.model
        : stage.engine === "agy" ? resolvedModels().agy : stage.engine === "codex" ? data.engine?.codex?.model : data.engine?.opencode?.model);
      const model = stage.engine === "api" && !/^claude-[a-z0-9][\w.-]*$/.test(chosenModel ?? "") ? DEMO_CODE_DEFAULTS.model : chosenModel;
      const status = availability.find(entry => entry.engine === stage.engine);
      const base = { id: idOf(stage), engine: stage.engine, label: status?.label ?? stage.engine, model: model ?? null };
      if (stage.engine === "agy" ? status?.ready !== true : !status?.installed || status.loggedIn !== true) return { ...base, state: "not_ready" };
      const family = model?.match(/(?:^|-)(fable|opus)(?=-|$)/)?.[1];
      const block = stage.engine === "claude" && family ? activeBlocks.find(entry => entry.family === family || entry.window === `weekly_scoped:${family}`) : undefined;
      if (block) return { ...base, state: "blocked", blockedUntil: block.until, cause: block.cause, resetKnown: block.resetKnown,
        ...(block.window ? { window: block.window } : {}) };
      const state = answering ? "free" : "answering";
      answering = true;
      return { ...base, state };
    });
    return { order, auto, usage: structuredClone(usage), blocks: structuredClone(activeBlocks) };
  };
  const listeners = new Set<() => void>();
  let timer: ReturnType<typeof setInterval> | null = null;
  let last = "";
  const snapshot = () => JSON.stringify(settings.data());
  return {
    engines: DEMO_ENGINE_OPTIONS.engines,
    standard,
    resolvedModels,
    timeZone: () => "Europe/Berlin",
    overrides,
    agentEngines: () => Object.fromEntries(Object.entries(settings.data().agents ?? {})
      .filter(([, entry]) => entry.engine !== undefined).map(([name, entry]) => [name, entry.engine!])),
    sessionKey: demoSessionKey,
    conversationSnapshot(conversations) {
      const data = settings.data();
      const base = data.engine?.default ?? "claude";
      const availability = options.availability ?? DEMO_ENGINE_AVAILABILITY.map(a => a.engine === "agy" && options.agyAuth === "account" ? DEMO_AGY_ACCOUNT : a);
      const engines = Object.fromEntries(conversations.map(c => [c.id, data.engine?.topics?.[demoSessionKey(c.id) ?? ""] ?? data.agents?.[c.agent]?.engine ?? base]));
      const choices: Record<string, ConversationEngineChoice[]> = {};
      const stages = Promise.all(conversations.map(async c => {
          const view = await switchStatus(availability, data, engines[c.id], c.agent);
          let answering = view.order.find(stage => stage.state === "answering");
          let reason = view.order[0];
          // Ohne Ersatzstufen gilt wie im Bot der alte Rückfall auf Claude Code.
          if (!data.engine?.backups?.length) {
            const wanted = availability.find(a => a.engine === engines[c.id]);
            const engine = engines[c.id] === "claude" || (engines[c.id] === "agy" ? wanted?.ready : wanted?.installed && wanted.loggedIn) ? engines[c.id] : "claude";
            answering = { id: engine, engine, label: DEMO_ENGINE_OPTIONS.engines.find(e => e.id === engine)!.label, state: "answering",
              model: engine === "claude" ? data.agents?.[c.agent]?.model ?? data.defaults?.model ?? DEMO_CODE_DEFAULTS.model : resolvedModels()[engine] };
            if (engine === engines[c.id]) reason = answering;
          }
          const role = !answering ? "none" : answering.id !== reason.id ? "backup"
            : data.engine?.topics?.[demoSessionKey(c.id) ?? ""] ? "manual" : "first";
          const block = reason.state === "blocked" ? view.blocks.find(b => b.engine === reason.engine && b.until === reason.blockedUntil && b.cause === reason.cause) : undefined;
          const status = availability.find(a => a.engine === reason.engine);
          const message = status && cleanEngineMessage(status);
          const until = view.order.filter(s => s.state === "blocked").map(s => s.state === "blocked" ? s.blockedUntil : "").sort()[0];
          const stage: ConversationEngineStage = {
            engine: answering?.engine ?? null,
            label: answering ? answering.label + (answering.id.startsWith("claude:") && answering.model ? ` (${answering.model})` : "") : null,
            ...(answering?.model ? { model: answering.model } : {}), role,
            ...((role === "backup" || role === "none") ? { reason: {
              label: reason.label, kind: reason.state === "blocked" ? reason.cause : "not_ready",
              ...(block ? { until: block.until, resetKnown: block.resetKnown,
                ...(block.window ? { window: block.window } : {}), ...(block.percent !== undefined ? { percent: block.percent } : {}),
              } : {}),
              ...(reason.state === "not_ready" && message ? { message } : {}),
            } } : {}),
            ...(role === "none" && until ? { until } : {}),
          };
          choices[c.id] = await Promise.all(DEMO_ENGINE_OPTIONS.engines.map(async ({ id, label }): Promise<ConversationEngineChoice> => {
            const choice = (await switchStatus(availability, data, id, c.agent)).order[0];
            const base = { engine: id, label, ...(id === "agy" ? { auth: options.agyAuth ?? "apiKey", installationUnknown: options.agyAuth === "account" } : {}), ...(choice.model ? { model: choice.model } : {}) };
            if (choice.state === "blocked") return { ...base, state: choice.state, blockedUntil: choice.blockedUntil,
              cause: choice.cause, resetKnown: choice.resetKnown, ...(choice.window ? { window: choice.window } : {}) };
            if (choice.state === "not_ready") {
              const status = availability.find(a => a.engine === id);
              const message = status && cleanEngineMessage(status);
              return { ...base, state: choice.state, installed: status?.installed === true, ...(message ? { message } : {}) };
            }
            return { ...base, state: answering?.id === choice.id && answering.model === choice.model ? "answering" : "free" };
          }));
          return [c.id, stage] as const;
        })).then(Object.fromEntries);
      return { default: base, timeZone: "Europe/Berlin", engines, stages, choices: stages.then(() => choices) };
    },
    availability: async () => structuredClone(availability()),
    switchStatus,
    check: async () => ({ notMeasured: ["claude", "codex"] }),
    async removeOverride(key) {
      const current = await settings.readForWrite();
      const topics = { ...(current.engine?.topics ?? {}) };
      if (!Object.hasOwn(topics, key)) return false;
      delete topics[key];
      const engine = { ...(current.engine ?? {}) };
      if (Object.keys(topics).length) engine.topics = topics;
      else delete engine.topics;
      const next = { ...current };
      if (Object.keys(engine).length) next.engine = engine;
      else delete next.engine;
      await settings.write(next);
      return true;
    },
    subscribe(listener) {
      if (!listeners.size) {
        last = snapshot();
        timer = setInterval(() => {
          const now = snapshot();
          if (now === last) return;
          last = now;
          for (const l of [...listeners]) l();
        }, options.watchMs ?? 500);
        timer.unref?.();
      }
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (!listeners.size && timer) {
          clearInterval(timer);
          timer = null;
        }
      };
    },
  };
}
/** Voreinstellung der Demo, wenn weder Agent noch Standard etwas setzen */
const DEMO_CODE_DEFAULTS = { model: "claude-opus-5-5", effort: "high" } as const;

/**
 * Einstellungen-Attrappe für web:dev und Demo (Issue #38): nur im Speicher,
 * nie config/settings.json. Beispielstand: Research hat ein eigenes Modell,
 * Critic einen eigenen Effort. Prüft grob wie das Schema (bekannte Agenten,
 * Effort-Stufen, Texte ohne Steuerzeichen).
 */
export function createDemoSettings(
  initial?: SettingsData,
  /** Aktive Agenten (Issue #50: aus dem Demo-Katalog), Standard: FALLBACK_AGENT_NAMES */
  agentNames: () => readonly string[] = () => FALLBACK_AGENT_NAMES,
  agyAuth: "apiKey" | "account" = "apiKey"
): SettingsPort & { data(): SettingsData } {
  let data: SettingsData = structuredClone(
    initial ?? { agents: { research: { model: "claude-sonnet-5" }, critic: { effort: "xhigh" } } }
  );
  const oneOf = (list: readonly string[]) => `erlaubt: ${list.join(", ")}`;
  const text = (v: unknown) => typeof v === "string" && v.trim().length > 0 && v.length <= 200 && !/\p{Cc}/u.test(v);

  function validate(value: unknown): ValidateResult {
    const issues: { path: string; message: string }[] = [];
    const v = structuredClone(value ?? {}) as SettingsData;
    const entries: [string, ModelAndEffort | undefined][] = [["defaults", v.defaults]];
    for (const [name, entry] of Object.entries(v.agents ?? {})) {
      // Wie das Schema in src/lib/settings.ts: jede gültige Kennung; aktive Agenten prüft applySettingsPatch
      if (!CATALOG_ID_PATTERN.test(name)) issues.push({ path: `agents.${name}`, message: "ungültige Agenten-Kennung" });
      entries.push([`agents.${name}`, entry]);
    }
    for (const [path, entry] of entries) {
      if (entry?.model !== undefined && !text(entry.model)) issues.push({ path: `${path}.model`, message: "ungültiger Wert" });
      if (entry?.effort !== undefined && !(DEMO_EFFORT_LEVELS as readonly string[]).includes(entry.effort)) {
        issues.push({ path: `${path}.effort`, message: `erlaubt: ${DEMO_EFFORT_LEVELS.join(", ")}` });
      }
    }
    // Motor (Issue #126) grob wie das Schema: bekannte Motoren und Stufen, Modellname ohne Leerzeichen
    const engineIds = DEMO_ENGINE_OPTIONS.engines.map(e => e.id);
    for (const [name, entry] of Object.entries(v.agents ?? {})) {
      if (entry.engine !== undefined && !(engineIds as readonly string[]).includes(entry.engine)) issues.push({ path: `agents.${name}.engine`, message: oneOf(engineIds) });
    }
    const engine = v.engine;
    if (engine?.backups !== undefined) {
      if (!Array.isArray(engine.backups) || engine.backups.length > 4) {
        issues.push({ path: "engine.backups", message: "Liste mit höchstens 4 Ersatzstufen" });
      } else {
        const ids = new Set<string>();
        for (const [index, stage] of engine.backups.entries()) {
          const path = `engine.backups.${index}`;
          if (!stage || typeof stage !== "object" || Array.isArray(stage)
            || !["claude", "codex", "opencode", "agy"].includes(stage.engine)
            || Object.keys(stage).some(key => !["engine", "model", "effort"].includes(key))) {
            issues.push({ path, message: "ungültige Ersatzstufe" });
            continue;
          }
          if (stage.engine !== "claude" && (stage.model !== undefined || stage.effort !== undefined)) {
            issues.push({ path, message: "Modell und Effort nur bei Claude Code" });
          }
          if (typeof stage.model === "string") stage.model = stage.model.trim();
          if (stage.model !== undefined && (typeof stage.model !== "string" || stage.model.length > 100 || !/^[A-Za-z0-9][\w.[\]-]*$/.test(stage.model))) {
            issues.push({ path: `${path}.model`, message: "ungültiger Modellname" });
          }
          if (stage.effort !== undefined && !(DEMO_EFFORT_LEVELS as readonly string[]).includes(stage.effort)) {
            issues.push({ path: `${path}.effort`, message: oneOf(DEMO_EFFORT_LEVELS) });
          }
          const id = `${stage.engine}:${stage.model ?? ""}`;
          if (ids.has(id)) issues.push({ path, message: "Ersatzstufe doppelt" });
          ids.add(id);
        }
      }
    }
    if (engine?.auto !== undefined) {
      const auto = engine.auto;
      if (!auto || typeof auto !== "object" || Array.isArray(auto)
        || Object.keys(auto).some(key => !["enabled", "threshold", "returnBelow"].includes(key))) {
        issues.push({ path: "engine.auto", message: "ungültige Automatik" });
      } else {
        if (auto.enabled !== undefined && typeof auto.enabled !== "boolean") issues.push({ path: "engine.auto.enabled", message: "boolean erwartet" });
        if (auto.threshold !== undefined && !(Number.isInteger(auto.threshold) && auto.threshold >= 50 && auto.threshold <= 99)) {
          issues.push({ path: "engine.auto.threshold", message: "ganze Zahl von 50 bis 99" });
        }
        if (auto.returnBelow !== undefined && !(Number.isInteger(auto.returnBelow) && auto.returnBelow >= 0 && auto.returnBelow <= (auto.threshold ?? 95) - 5)) {
          issues.push({ path: "engine.auto.returnBelow", message: "ganze Zahl ab 0 und mindestens 5 Punkte unter der Schwelle" });
        }
      }
    }
    if (engine?.default !== undefined && !engineIds.includes(engine.default as never)) {
      issues.push({ path: "engine.default", message: oneOf(engineIds) });
    }
    for (const [key, value] of Object.entries(engine?.topics ?? {})) {
      if (!engineIds.includes(value as never)) issues.push({ path: `engine.topics.${key}`, message: oneOf(engineIds) });
    }
    const codex = engine?.codex;
    if (codex?.model !== undefined && !/^[A-Za-z0-9][\w.:/-]*$/.test(codex.model)) issues.push({ path: "engine.codex.model", message: "ungültiger Modellname" });
    if (codex?.effort !== undefined && !(DEMO_ENGINE_OPTIONS.codexEffortLevels as readonly string[]).includes(codex.effort)) {
      issues.push({ path: "engine.codex.effort", message: oneOf(DEMO_ENGINE_OPTIONS.codexEffortLevels) });
    }
    if (codex?.sandbox !== undefined && !(DEMO_ENGINE_OPTIONS.codexSandboxLevels as readonly string[]).includes(codex.sandbox)) {
      issues.push({ path: "engine.codex.sandbox", message: oneOf(DEMO_ENGINE_OPTIONS.codexSandboxLevels) });
    }
    // OpenCode (Issue #129) wie das Schema: Modell <anbieter>/<modell>, freie Variante mit Prüfung, zwei Rechte-Stufen
    const opencode = engine?.opencode;
    if (opencode?.model !== undefined && !/^[A-Za-z0-9][\w.:/@-]*$/.test(opencode.model)) {
      issues.push({ path: "engine.opencode.model", message: "ungültiger Modellname" });
    }
    if (opencode?.variant !== undefined && !/^[a-z0-9-]{1,20}$/.test(opencode.variant)) {
      issues.push({ path: "engine.opencode.variant", message: "1 bis 20 Zeichen aus a-z, 0-9 und -" });
    }
    if (opencode?.permission !== undefined && !(DEMO_ENGINE_OPTIONS.opencodePermissionLevels as readonly string[]).includes(opencode.permission)) {
      issues.push({ path: "engine.opencode.permission", message: oneOf(DEMO_ENGINE_OPTIONS.opencodePermissionLevels) });
    }
    // Hören und Sprechen (Issue #248) wie das Schema: auto oder bekannte Kennung, Sprache auto oder zwei Kleinbuchstaben
    const speech = v.speech;
    const sttIds = ["auto", ...DEMO_SPEECH_OPTIONS.stt.map(o => o.id)];
    const ttsIds = ["auto", ...DEMO_SPEECH_OPTIONS.tts.map(o => o.id)];
    if (speech?.stt !== undefined && !sttIds.includes(speech.stt)) issues.push({ path: "speech.stt", message: oneOf(sttIds) });
    if (speech?.tts !== undefined && !ttsIds.includes(speech.tts)) issues.push({ path: "speech.tts", message: oneOf(ttsIds) });
    if (speech?.language !== undefined && !DEMO_SPEECH_LANGUAGE.test(speech.language)) {
      issues.push({ path: "speech.language", message: "auto oder zwei Kleinbuchstaben" });
    }
    // Modell für gesprochene Fragen (Issue #249) wie SPEECH_MODEL_PATTERN in src/lib/settings.ts
    if (speech?.model !== undefined && !(/^[A-Za-z0-9][\w.:/@[\]-]*$/.test(speech.model) && speech.model.length <= 100)) {
      issues.push({ path: "speech.model", message: "ungültiger Modellname" });
    }
    if (speech?.effort !== undefined && !(DEMO_EFFORT_LEVELS as readonly string[]).includes(speech.effort)) {
      issues.push({ path: "speech.effort", message: `erlaubt: ${DEMO_EFFORT_LEVELS.join(", ")}` });
    }
    // Offene Fäden (Issue #293) wie das Schema: ganze Tage 1 bis 14, Ruhezeit zwei verschiedene volle Stunden
    const threads = v.threads;
    if (threads?.enabled !== undefined && typeof threads.enabled !== "boolean") issues.push({ path: "threads.enabled", message: "falscher Typ" });
    if (threads?.remindDays !== undefined && !(Number.isInteger(threads.remindDays) && threads.remindDays >= 1 && threads.remindDays <= 14)) {
      issues.push({ path: "threads.remindDays", message: "1 bis 14 Tage" });
    }
    const hour = (n: unknown) => Number.isInteger(n) && (n as number) >= 0 && (n as number) <= 23;
    const quiet = threads?.quietHours;
    if (quiet !== undefined) {
      if (!hour(quiet.from)) issues.push({ path: "threads.quietHours.from", message: "0 bis 23" });
      if (!hour(quiet.to)) issues.push({ path: "threads.quietHours.to", message: "0 bis 23" });
      if (hour(quiet.from) && hour(quiet.to) && quiet.from === quiet.to) issues.push({ path: "threads.quietHours", message: "Beginn und Ende der Ruhezeit müssen verschieden sein" });
    }
    // Briefing und Check-in (Issue #597), ohne Import des echten Einstellungsmoduls.
    const clock = (value: unknown) => typeof value === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
    const span = (value: { from: string; to: string } | undefined, path: string) => {
      if (value === undefined) return;
      for (const edge of ["from", "to"] as const) {
        if (!clock(value?.[edge])) issues.push({ path: `${path}.${edge}`, message: "Uhrzeit als HH:MM" });
      }
      if (clock(value?.from) && clock(value?.to) && value.from === value.to) issues.push({ path, message: "Beginn und Ende müssen verschieden sein" });
    };
    span(v.proactive?.quietHours, "proactive.quietHours");
    for (const kind of ["briefing", "checkin"] as const) {
      const value = v.proactive?.[kind];
      if (value?.enabled !== undefined && typeof value.enabled !== "boolean") issues.push({ path: `proactive.${kind}.enabled`, message: "falscher Typ" });
      span(value?.window, `proactive.${kind}.window`);
    }
    const checkin = v.proactive?.checkin;
    if (checkin?.times !== undefined) {
      if (!Array.isArray(checkin.times)) issues.push({ path: "proactive.checkin.times", message: "falscher Typ" });
      else {
        checkin.times.forEach((time, i) => { if (!clock(time)) issues.push({ path: `proactive.checkin.times.${i}`, message: "Uhrzeit als HH:MM" }); });
        if (checkin.times.length > 1440) issues.push({ path: "proactive.checkin.times", message: "höchstens 1440 Startzeiten" });
        if (new Set(checkin.times).size !== checkin.times.length) issues.push({ path: "proactive.checkin.times", message: "Startzeiten doppelt" });
      }
    }
    if (checkin?.minGapMinutes !== undefined && !(Number.isInteger(checkin.minGapMinutes) && checkin.minGapMinutes >= 0 && checkin.minGapMinutes <= 1440)) {
      issues.push({ path: "proactive.checkin.minGapMinutes", message: "ganze Minuten von 0 bis 1440" });
    }
    return issues.length ? { ok: false, issues } : { ok: true, value: v };
  }

  function effective(settings: SettingsData): EffectiveSettings {
    const out: EffectiveSettings["agents"] = {};
    for (const name of agentNames()) {
      const own = settings.agents?.[name];
      const model = own?.model ?? settings.defaults?.model;
      const effort = own?.effort ?? settings.defaults?.effort;
      out[name] = {
        model: model !== undefined ? { value: model, source: "settings" } : { value: DEMO_CODE_DEFAULTS.model, source: "code" },
        effort: effort !== undefined ? { value: effort, source: "settings" } : { value: DEMO_CODE_DEFAULTS.effort, source: "code" },
      };
    }
    return {
      agents: out,
      aux: {
        judge: { value: settings.aux?.judge ?? "claude:claude-opus-5", source: settings.aux?.judge ? "settings" : "code" },
        distill: { value: settings.aux?.distill ?? "claude:claude-haiku-5-5", source: settings.aux?.distill ? "settings" : "code" },
        review: { value: settings.aux?.review ?? "claude:claude-haiku-5-5", source: settings.aux?.review ? "settings" : "code" },
        threads: { value: settings.aux?.threads ?? "claude:claude-haiku-5-5", source: settings.aux?.threads ? "settings" : "code" },
        "call-summary": { value: settings.aux?.["call-summary"] ?? "claude:claude-haiku-5-5", source: settings.aux?.["call-summary"] ? "settings" : "code" },
      },
      // Offene Fäden (Issue #293) wie src/lib/threads/config.ts ohne .env: an, 3 Tage, 21-8
      threads: {
        enabled: settings.threads?.enabled !== undefined ? { value: settings.threads.enabled, source: "settings" } : { value: true, source: "code" },
        remindDays: settings.threads?.remindDays !== undefined ? { value: settings.threads.remindDays, source: "settings" } : { value: 3, source: "code" },
        quietHours: settings.threads?.quietHours ? { value: { ...settings.threads.quietHours }, source: "settings" } : { value: { from: 21, to: 8 }, source: "code" },
      },
      proactive: {
        quietHours: { ...(settings.proactive?.quietHours ?? { from: "21:00", to: "08:00" }) },
        briefing: { enabled: settings.proactive?.briefing?.enabled ?? true, window: { ...(settings.proactive?.briefing?.window ?? { from: "09:00", to: "12:00" }) } },
        checkin: {
          enabled: settings.proactive?.checkin?.enabled ?? true,
          window: { ...(settings.proactive?.checkin?.window ?? { from: "10:00", to: "19:00" }) },
          times: [...(settings.proactive?.checkin?.times ?? ["10:30", "11:30", "12:30", "13:30", "14:30", "15:30", "16:30", "17:30", "18:30"])],
          minGapMinutes: settings.proactive?.checkin?.minGapMinutes ?? 90,
        },
        timeZone: "UTC",
        systemTimeZone: "UTC",
      },
      fallback: {
        k3: { value: settings.fallback?.k3 ?? true, source: settings.fallback?.k3 !== undefined ? "settings" : "code" },
        k3Model: { value: "moonshotai/kimi-k3", source: "code" },
        k3Provider: { value: "Fireworks", source: "code" },
        openrouterModel: { value: settings.fallback?.openrouterModel ?? "minimax/minimax-m2.7", source: settings.fallback?.openrouterModel ? "settings" : "code" },
        ollamaModel: { value: settings.fallback?.ollamaModel ?? "qwen3:8b", source: settings.fallback?.ollamaModel ? "settings" : "code" },
        offlineOnly: { value: settings.fallback?.offlineOnly ?? false, source: settings.fallback?.offlineOnly !== undefined ? "settings" : "code" },
      },
      engine: { default: settings.engine?.default ? { value: settings.engine.default, source: "settings" } : { value: "claude", source: "code" } },
      speech: {
        stt: settings.speech?.stt ? { value: settings.speech.stt, source: "settings" } : { value: "auto", source: "code" },
        tts: settings.speech?.tts ? { value: settings.speech.tts, source: "settings" } : { value: "auto", source: "code" },
        language: settings.speech?.language ? { value: settings.speech.language, source: "settings" } : { value: "auto", source: "code" },
      },
    };
  }

  return {
    get agents() {
      return agentNames();
    },
    effortLevels: DEMO_EFFORT_LEVELS,
    current: () => structuredClone(data),
    readForWrite: async () => structuredClone(data),
    validate,
    write: async value => {
      data = structuredClone(value);
    },
    effective,
    engineOptions: { ...DEMO_ENGINE_OPTIONS, agy: { auth: agyAuth, released: agyAuth === "apiKey" } },
    validateAgy(value) {
      if (agyAuth !== "apiKey") return "agy: Für die Kontoanmeldung ist noch kein Modellkatalog belegt. Kontostart gesperrt.";
      const agy = value.engine?.agy;
      return (agy?.model ?? "gemini-4-neon") === "gemini-4-neon" && (DEMO_AGY_EFFORT_LEVELS as readonly string[]).includes(agy?.effort ?? "medium")
        && (!agy?.sandbox || agy.sandbox === "full") ? undefined : "agy: Modell, Effort oder Rechte nicht freigegeben.";
    },
    speechOptions: () => structuredClone(DEMO_SPEECH_OPTIONS),
    data: () => structuredClone(data),
  };
}

/** Anweisungen-Attrappe für web:dev und Demo (Issue #38): nur im Speicher, nie config/agent-overrides.json */
export function createDemoInstructions(
  initial: Record<string, string[]> = { research: ["Antworte kürzer und nenne immer die Quelle."] }
): InstructionsPort {
  const lists = new Map(Object.entries(structuredClone(initial)));
  const list = (agent: string) => lists.get(agent) ?? [];
  // Wie src/lib/agent-overrides.ts: mit unchanged nur, wenn die Liste noch so aussieht
  const assertUnchanged = (agent: string, unchanged?: (list: readonly string[]) => boolean) => {
    if (unchanged && !unchanged(list(agent))) throw new InstructionsChanged();
  };
  return {
    list: agent => [...list(agent)],
    add: async (agent, text) => {
      lists.set(agent, [...list(agent), text]);
      return list(agent).length;
    },
    clear: async (agent, unchanged) => {
      assertUnchanged(agent, unchanged);
      const n = list(agent).length;
      lists.delete(agent);
      return n;
    },
    removeLast: async (agent, unchanged) => {
      assertUnchanged(agent, unchanged);
      const current = list(agent);
      const removed = current.at(-1);
      lists.set(agent, current.slice(0, -1));
      return removed;
    },
  };
}

/** Fertige Schlüssel-Anzeige ohne Anmeldung und Netzabruf (Issue #674). */
export function createDemoOpenRouterKey(): OpenRouterKeyPort {
  const fetchedAt = new Date(Date.now() - 3 * 60_000).toISOString();
  return { read: async () => ({ configured: true, limit: 50, remaining: 12.4, limitReset: "monthly",
    usage: 37.6, usageMonthly: 3.2, fetchedAt }) };
}

/** Modell-Listen ohne Netzabruf für web:dev, Demo und Browser-Durchlauf (Issue #38) */
export function createDemoModels(agyAuth: "apiKey" | "account" = "apiKey"): ModelCatalog {
  return {
    list: async () => ({
      claude: { models: [...CLAUDE_MODELS], custom: true },
      openrouter: { models: [{ id: "minimax/minimax-m2.7", name: "MiniMax M2.7" }] },
      ollama: { models: ["qwen3:8b"] },
      opencode: { models: [...DEMO_OPENCODE_MODELS] },
      agy: { auth: agyAuth, models: agyAuth === "apiKey" ? [{ id: "gemini-4-neon", efforts: [...DEMO_AGY_EFFORT_LEVELS] }] : [] },
    }),
  };
}

/** Kleine Liste wie aus `opencode models` für Demo und web:dev (Issue #129), OpenRouter-Kennungen mit weiterem Schrägstrich */
export const DEMO_OPENCODE_MODELS = [
  "openai/gpt-5.5",
  "openrouter/anthropic/claude-opus-5.5",
  "openrouter/moonshotai/kimi-k2",
  "openrouter/openai/gpt-5.5",
] as const;

/** Kurzbeschreibungen der mitgelieferten Agenten in der Demo */
const DEMO_BUILTIN_DESCRIPTIONS: Record<string, string> = {
  general: "General Agent - Standard-Assistent, verteilt an andere Agenten",
  research: "Research Agent - Marktrecherche, Wettbewerb",
  content: "Content Agent (CMO) - Videos, Reichweite",
  finance: "Finance Agent (CFO) - ROI, Stückkosten",
  strategy: "Strategy Agent (CEO) - große Entscheidungen",
  critic: "Critic Agent - Gegenstimme, Stresstest",
  cto: "CTO Agent - Technik, Infrastruktur",
  coo: "COO Agent - Abläufe, Aufgaben",
};
/** Kurznamen wie AGENT_ALIASES in src/agents/names.ts plus die weiteren reservierten aus dem Katalog */
const DEMO_RESERVED = ["researcher", "cmo", "cfo", "ceo", "devils-advocate", "dev", "development", "ops", "operations", "orchestrator", "outreach", "tech"];
const DEMO_BOARD_OFF = new Set(["general"]);

export interface DemoAgentCatalog extends AgentCatalogPort {
  isActive(name: string): boolean;
  names(): string[];
}

/**
 * Agenten-Katalog der Demo und von web:dev (Issue #50): nur im Speicher, nie
 * config/agents.json. Code-Prompts sind kurze Beispieltexte. Löschen stellt
 * die Topics der Telegram-Attrappe auf General um.
 */
export function createDemoAgentCatalog(options: { telegram?: DemoTelegram } = {}): DemoAgentCatalog {
  const builtins = [...FALLBACK_AGENT_NAMES];
  const codePrompt = (name: string) =>
    `Du bist der ${agentLabel(name)}-Agent von ${BRAND.name}.\n\n(Beispiel-Prompt der Demo, nicht der echte aus src/agents/${name}.ts.)`;
  const deleted = new Set<string>();
  const prompts = new Map<string, string>();
  const board = new Map<string, boolean>();
  const custom: { name: string; description: string; systemPrompt: string }[] = [];
  const names = () => [...builtins.filter(n => !deleted.has(n)), ...custom.map(c => c.name)];
  const isActive = (name: string) => names().includes(name);
  const requireActive = (name: string) => {
    if (!isActive(name)) throw new AgentPortError("notFound", "Unbekannter Agent");
  };
  return {
    isActive,
    names,
    list: () =>
      names().map(name => {
        const own = custom.find(c => c.name === name);
        return own
          ? { name, description: own.description, origin: "custom" as const, promptSource: "custom" as const, board: board.get(name) ?? false }
          : {
              name,
              description: DEMO_BUILTIN_DESCRIPTIONS[name] ?? name,
              origin: "builtin" as const,
              promptSource: prompts.has(name) ? ("custom" as const) : ("code" as const),
              board: !DEMO_BOARD_OFF.has(name) && (board.get(name) ?? true),
            };
      }),
    deleted: () => builtins.filter(n => deleted.has(n)).map(name => ({ name, description: DEMO_BUILTIN_DESCRIPTIONS[name] ?? name })),
    prompt(name) {
      if (!isActive(name)) return undefined;
      const own = custom.find(c => c.name === name);
      if (own) return { systemPrompt: own.systemPrompt, codePrompt: null, promptSource: "custom" };
      const override = prompts.get(name);
      return { systemPrompt: override ?? codePrompt(name), codePrompt: codePrompt(name), promptSource: override !== undefined ? "custom" : "code" };
    },
    isNameTaken: name => builtins.includes(name) || DEMO_RESERVED.includes(name) || custom.some(c => c.name === name),
    async topicUsage(): Promise<TopicUsageEntry[]> {
      return (options.telegram?.topicAgents() ?? []).map(t => ({ chatId: DEMO_GROUP_ID, ...t }));
    },
    async setPrompt(name, text) {
      requireActive(name);
      const own = custom.find(c => c.name === name);
      if (own) own.systemPrompt = text;
      else prompts.set(name, text);
    },
    async resetPrompt(name) {
      requireActive(name);
      if (custom.some(c => c.name === name)) throw new AgentPortError("invalid", "Eigene Agenten haben keinen Standard-Prompt");
      prompts.delete(name);
    },
    async create(input) {
      if (builtins.includes(input.name) || DEMO_RESERVED.includes(input.name) || custom.some(c => c.name === input.name)) {
        throw new AgentPortError("taken", "Kennung vergeben");
      }
      custom.push({ ...input });
    },
    async delete(name) {
      requireActive(name);
      if (name === "general") throw new AgentPortError("invalid", "General lässt sich nicht löschen");
      if (builtins.includes(name)) {
        deleted.add(name);
        prompts.delete(name);
      } else {
        custom.splice(custom.findIndex(c => c.name === name), 1);
      }
      board.delete(name);
      const moved: { chatId: string; topicId: number }[] = [];
      for (const t of options.telegram?.topicAgents() ?? []) {
        if (t.agent !== name) continue;
        options.telegram!.upsertTopic(t.topicId, { agent: "general" });
        moved.push({ chatId: DEMO_GROUP_ID, topicId: t.topicId });
      }
      return { topics: moved };
    },
    async restore(name) {
      if (!deleted.has(name)) throw new AgentPortError("notFound", "Kein gelöschter mitgelieferter Agent");
      deleted.delete(name);
    },
    async setBoard(name, on) {
      requireActive(name);
      if (name === "general") throw new AgentPortError("invalid", "General nimmt nicht am Board teil");
      board.set(name, on);
    },
  };
}

export interface DemoAgents {
  topics: DemoTopics;
  catalog: DemoAgentCatalog;
  settings: SettingsPort & { data(): SettingsData };
}

/**
 * Topics, Agenten-Katalog und Einstellungen der Demo und von web:dev als eine
 * veränderliche Einheit im Speicher (Issue #50): Löschen eines Agenten stellt
 * seine Topics um, Einstellungen und Topic-Zuordnung kennen nur aktive Agenten.
 */
export function createDemoAgents(options: Omit<Parameters<typeof createDemoTopics>[0] & {}, "isActiveAgent"> & { settings?: SettingsData; agyAuth?: "apiKey" | "account" } = {}): DemoAgents {
  let catalog: DemoAgentCatalog | null = null;
  const topics = createDemoTopics({ ...options, isActiveAgent: name => catalog?.isActive(name) ?? true });
  catalog = createDemoAgentCatalog({ telegram: topics.telegram });
  const current = catalog;
  return { topics, catalog: current, settings: createDemoSettings(options.settings, () => current.names(), options.agyAuth) };
}

/** Jobs bleiben in web:dev vollständig im Speicher, einschließlich der Rückfrage. */
export const DEMO_JOB_CHOICE = "DemoJob00001";
export const DEMO_JOB_IDS = { queued: "20261118-110000-000004", queuedSecond: "20261118-110001-000005", waiting: "20261118-100000-000001", running: "20261118-090000-000002", aborted: "20261117-080000-000003" };
export function createDemoJobs(choices: DemoChoices = createDemoChoices(), conversation = { id: "topic-31", name: "Strategie" }): JobsPort {
  const base = { run: 1, duration: "12 Min", conversation, question: null, queuePosition: null, slot: null, immediate: false };
  const jobs: JobItem[] = [
    { ...base, id: DEMO_JOB_IDS.waiting, title: "Angebote für den Newsletter vergleichen", phase: "waiting", status: "wartet auf dich", actions: ["stop", "log"],
      question: { number: 1, text: "Soll ich auch kostenpflichtige Angebote vergleichen?", context: "Die kostenlosen Angebote sind geprüft. Für den nächsten Vergleich brauche ich deine Auswahl.",
        answers: ["Nur kostenlose Angebote", "Auch kostenpflichtige Angebote"], conversationId: conversation.id, choice: null } },
    { ...base, id: DEMO_JOB_IDS.running, title: "Quellen für den Wochenbericht prüfen", phase: "running", status: "läuft", duration: "6 Min", actions: ["stop", "log"] },
    { ...base, id: DEMO_JOB_IDS.queued, queuePosition: 1, slot: "simulator", immediate: true, title: "Navigation im Simulator prüfen", phase: "queued", status: "wartet auf Platz", duration: "unter 1 Min", actions: ["stop", "log"] },
    { ...base, id: DEMO_JOB_IDS.queuedSecond, queuePosition: 2, title: "Beispiele für den nächsten Bericht sammeln", phase: "queued", status: "wartet auf Platz", duration: "unter 1 Min", actions: ["stop", "log"] },
    { ...base, id: DEMO_JOB_IDS.aborted, title: "Entwurf für die nächste Ausgabe", phase: "ended", status: "abgebrochen", duration: "24 Min", actions: ["resume", "log", "report"] },
  ];
  const requests = new Set<string>();
  const resume = (j: JobItem) => { j.run++; j.queuePosition = null; j.phase = "running"; j.status = "läuft"; j.question = null; j.actions = ["stop", "log"]; };
  async function sync() {
    const j = jobs[0];
    if (!j.question) return;
    j.question.choice = await choices.view(DEMO_JOB_CHOICE, conversation.id);
    if (j.question.choice.state === "done") resume(j);
  }
  return {
    home: "/home/demo",
    async list() {
      await sync();
      jobs.filter(j => j.phase === "queued").forEach((j, i) => { j.queuePosition = i + 1; });
      return structuredClone([...jobs].sort((a, b) => Number(b.phase === "waiting") - Number(a.phase === "waiting") || Number(b.phase === "queued") - Number(a.phase === "queued") || Number(a.phase === "ended") - Number(b.phase === "ended")));
    },
    async content(id, kind, run) {
      await sync();
      const j = jobs.find(j => j.id === id);
      if (!j || !j.actions.includes(kind)) return null;
      if (run !== undefined && j.run !== run) return "stale";
      return { run: j.run, text: kind === "report" ? "## Zwischenstand\n\nDer Entwurf ist vorbereitet.\n\n- Quellen gesammelt\n- Nächster Schritt: Beispiele ergänzen"
        : `Lauf ${j.run} gestartet\nQuellen werden geprüft\nZugang: [verborgen]\nZwischenstand gespeichert\n${j.status}` };
    },
    async act(id, action, request, run) {
      await sync();
      if (requests.has(request)) return "already";
      requests.add(request);
      const j = jobs.find(j => j.id === id);
      if (!j) return "unknown";
      if (j.run !== run) return "stale";
      if (!j.actions.includes(action)) return "blocked";
      if (action === "resume") resume(j);
      else {
        j.phase = "ended"; j.queuePosition = null; j.status = "gestoppt"; j.question = null; j.actions = ["log"];
        if (id === DEMO_JOB_IDS.waiting) choices.expireInDemo?.(DEMO_JOB_CHOICE);
      }
      return "done";
    },
  };
}

/** Vier erfundene Pipelines; der Status bleibt vollständig im Speicher. */
export function createDemoPipelines(now = Date.now(), conversation = "topic-60") {
  const at = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
  const base: PipelineStatus = {
    id: "demo-waiting", name: "Lesegarten", description: "Eine kleine Bibliothek für gemeinsame Leselisten.",
    state: "waiting", since: at(27 * 60), lastActivityAt: at(27 * 60), restingState: null, hanging: false,
    milestone: "L2 Gemeinsam lesen", ghRepo: "beispiel/lesegarten", issue: { number: 42, title: "Leselisten gemeinsam ordnen" },
    step: { kind: "review", round: 2 }, reason: "Der Meilenstein ist bereit für deine Abnahme.",
    events: [{ at: at(28 * 60), type: "build" }, { at: at(27 * 60 + 35), type: "checks" },
      { at: at(27 * 60 + 20), type: "review", round: 2 }, { at: at(27 * 60 + 1), type: "merged" }, { at: at(27 * 60), type: "waiting" }],
    question: { at: at(27 * 60), text: "Sollen die Leselisten beim ersten Öffnen alphabetisch oder nach dem letzten Buch sortiert sein?\n\nAlphabetisch findet man bekannte Listen schnell wieder. Nach dem letzten Buch bleibt die zuletzt benutzte Liste oben. Beide Varianten funktionieren auf kleinen Bildschirmen. Bitte schreibe deine Wahl im Gespräch; dort steht auch der bisherige Verlauf." },
    conversation,
  };
  const initial: PipelineStatusFile = {
    version: 1, generatedAt: at(0), supervisors: { check: false, watch: false, follow: false }, pipelines: [base,
      { ...base, id: "demo-halted", name: "Wolkenkarte", description: "Ein Wettertagebuch für unterwegs.", state: "halted", since: at(85), lastActivityAt: at(85),
        milestone: "W1 Erste Einträge", issue: { number: 18, title: "Einträge nach Datum anzeigen" }, ghRepo: null, step: { kind: "checks" },
        reason: "Ein Prüflauf ist fehlgeschlagen. Die Plan-Session übernimmt.", question: null, events: [{ at: at(90), type: "checks" }, { at: at(85), type: "halted" }] },
      { ...base, id: "demo-running", name: "Klangpfad", description: "Eine Sammlung kleiner Hörspaziergänge.", state: "running", since: at(35), lastActivityAt: at(2),
        milestone: "K3 Orte ergänzen", issue: { number: 27, title: "Stationen auf der Karte verbinden" }, ghRepo: null, step: { kind: "ci", round: 1 },
        reason: null, question: null, events: [{ at: at(35), type: "build" }, { at: at(2), type: "ci", round: 1 }] },
      { ...base, id: "demo-resting", name: "Papierboot", description: "Ein Archiv für kurze Geschichten.", state: "resting", since: at(3 * 24 * 60), lastActivityAt: at(5 * 24 * 60), restingState: "waiting",
        milestone: "P1 Erste Sammlung", issue: null, ghRepo: null, step: null, question: null, conversation: null,
        reason: "Der letzte Meilenstein wartet auf Abnahme.", events: [{ at: at(5 * 24 * 60), type: "waiting" }] },
    ],
  };
  let replacement: PipelineStatusFile | null | undefined;
  return {
    display: () => (text: string, max: number) => text.length > max ? text.slice(0, max - 1) + "…" : text,
    async read(): Promise<PipelineStatusFile | null> {
      return structuredClone(replacement === undefined ? { ...initial, generatedAt: new Date().toISOString() } : replacement);
    },
    setSnapshot(value: PipelineStatusFile | null) { replacement = structuredClone(value); },
  } satisfies PipelinesPort & { setSnapshot(value: PipelineStatusFile | null): void };
}
