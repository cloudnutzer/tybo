/** Öffentliche Abhängigkeiten und Aufrufe des Web-Servers, ohne Laufzeit-Import des Einstiegs. */
import type { FetchCerts } from "./access";
import type { AgentCatalogPort } from "./agent-catalog";
import type { AgentInfo } from "./agents";
import type { CallPort } from "./call";
import type { CallMemoryPort } from "./call-history";
import type { ChatShutdownOptions, JobReportTurn, ReturnResult, WebChat } from "./chat";
import type { ChoicePort } from "./choices";
import type { CommandPort } from "./commands";
import type { EnginePort } from "./engines";
import type { FilesDeps } from "./files";
import type { GoalPort } from "./goals";
import type { InstructionsPort } from "./instructions";
import type { JobsPort } from "./jobs";
import type { KeysPort } from "./keys";
import type { ModelCatalog, OpenCodeModelsPort, AgyModelsPort } from "./models";
import type { OpenRouterKeyPort } from "./openrouter-key";
import type { PipelinesPort } from "./pipelines";
import type { PushDeps } from "./push-api";
import type { RemindersPort } from "./reminders";
import type { RoutinesPort } from "./routines";
import type { ConversationSessionReset } from "./session-reset";
import type { SettingsPort } from "./settings";
import type { SpeechPort } from "./speech";
import type { StatusPort } from "./status";
import type { ConversationStore } from "./store";
import type { TelegramLiveFeed, TelegramSource } from "./telegram";
import type { ThreadsPort } from "./threads";
import type { TopicManager } from "./topics";
import type { UploadStore } from "./uploads";
import type { VoicePort } from "./voice";
import type { VoiceAgentAdminPort } from "./voice-agent-admin";
import type { VoiceAgentSessionPort } from "./voice-agent-page";
import type { VoiceWizardPort } from "./voice-agent-wizard";
import type { VoiceClonePort } from "./voice-clone";
import type { WebNoticeImportDeps } from "./web-notices";

export interface WebServerDeps {
  /** Einmal je Gesamtsperre an den Nutzer, im Bot über die Outbox. Ohne Meldeweg nur Log. */
  notifyLoginLock?: () => Promise<unknown>;
  /** Wartezeit der Kurzbefehle, Standard 20 Sekunden, höchstens 60 Sekunden. */
  askTimeoutMs?: number;
  askTiming?: import("./ask").AskTiming;
  /** Dauerhafte Inbox-Annahme; ohne Port bleibt POST /api/inbox bei 503. */
  inbox?: import("./inbox-types").InboxPort;
  inboxStorage?: import("./inbox-storage").InboxStoragePort;
  inboxFile?: string;
  removeInboxConversation?: (id: string) => Promise<void>;
  suspendInboxConversation?: (id: string) => Promise<() => void>;
  reopenInboxConversation?: (id: string) => void;
  /** Tatsächlich gewählte Ablage, ohne Datenbank bleibt kein Nachrichtenverlauf dort. */
  storeBackend?: "file" | "supabase";
  deleteMessageHistory?: (chatId: string, sessionKey: string) => Promise<unknown>;
  /**
   * Dateien aus Meldungen (Issue #47): Nachweis über den festgehaltenen
   * Eintrag und die Ablage; in bot.ts createBotFiles, in web:dev eine
   * Demo-Ablage. Ohne sie antwortet GET /api/files/<id> mit 404.
   */
  files?: FilesDeps;
  /** Standard: data/web-sessions.json im Projekt */
  sessionFile?: string;
  /** Gerätetokens; Standard neben der Sitzungsdatei, Demo im Temp-Ordner. */
  deviceFile?: string;
  /** Nur startDemoServer liefert diese Attrappe; im normalen Server keine Testroute. */
  demoApns?: () => import("./demo-apns").DemoApnsMessage[];
  /**
   * Schlüsseldatei für den Terminal-Zugang (Issue #59). Nur wenn gesetzt,
   * legt der Server nach erfolgreichem Start einen neuen Schlüssel dort ab
   * und löscht ihn beim Stopp. startWebUi setzt data/cli-token, web:dev eine
   * eigene Datei, Tests einen temporären Ordner.
   */
  cliTokenFile?: string;
  /** Standard: src/web/public */
  publicDir?: string;
  /** Gesprächsspeicher, Standard: data/web im Projekt */
  dataDir?: string;
  /**
   * Fertig geladener Gesprächsspeicher statt eines neuen aus dataDir.
   * Ohne Forum-Gruppe legt die API darin neue Web-Gespräche an.
   */
  conversationStore?: ConversationStore;
  /** Agenten-Turn; ohne ihn antwortet POST .../messages mit 503 */
  chat?: WebChat;
  /** Telegram-Direktchat und -Topics lesen; ohne sie gibt es keine */
  telegram?: TelegramSource;
  /** Telegram eingerichtet; der Direktchat kann auch ohne Telegram vorhanden sein. */
  telegramConfigured?: boolean;
  /** Turn für Telegram-Gespräche (Issue #19); ohne ihn antwortet POST dort mit 503 */
  telegramChat?: WebChat;
  /** Neue Nachrichten aus Telegram live an offene Browser (Issue #20); ohne sie nur per Neuladen */
  telegramLive?: TelegramLiveFeed;
  /**
   * Agenten, die ein neues Web-Gespräch bekommen kann (Issue #21); in bot.ts
   * aus dem Agenten-Katalog, als Funktion bei jeder Anfrage neu gelesen
   * (Issue #49: angelegte und gelöschte Agenten ohne Neustart). Standard:
   * FALLBACK_AGENT_NAMES aus ./agents
   */
  agents?: AgentInfo[] | (() => AgentInfo[]);
  /**
   * Agenten-Katalog (Issue #50): Routen zum Verwalten der Agenten. In bot.ts
   * botAgentCatalog aus ./bot-agents, in web:dev und Demo eine Attrappe
   * im Speicher. Ohne agents kommt auch die Auswahl für neue Gespräche und
   * die Topic-Zuordnung daraus. Ohne ihn antworten die neuen Routen mit 503.
   */
  agentCatalog?: AgentCatalogPort;
  /**
   * Setzt die Claude-Session eines gelöschten Web-Gesprächs zurück, Schlüssel
   * web:<id> (Issue #21); in bot.ts resetSession aus src/lib/session-manager.
   * web:dev, Demo und Tests setzen keine echte Session zurück.
   */
  resetSession?: (sessionKey: string) => Promise<unknown>;
  /** Vor dem Löschen: Ziel beenden, Aufrufe abbrechen; Freigabe erst nach dem Löschen. */
  prepareConversationDelete?: (sessionKey: string) => Promise<() => void>;
  /**
   * Session eines Gesprächs frisch starten wie /new in Telegram (Issue #61),
   * POST /api/conversations/<id>/reset. In bot.ts createBotSessionReset,
   * in web:dev und Tests eine Attrappe. Ohne ihn antwortet die Route mit 503.
   */
  resetConversation?: ConversationSessionReset;
  /**
   * Telegram-Topics verwalten (Issue #29): anlegen, umbenennen, schließen,
   * öffnen, löschen, Rechte. In bot.ts createBotTopics, in Demo und Tests
   * mit Attrappen. Ohne sie antworten Anlegen und Verwaltung mit 503.
   */
  topics?: TopicManager;
  /**
   * Einstellungen lesen und ändern (Issue #36); in bot.ts botSettings aus
   * ./bot-settings. Ohne sie antwortet /api/settings mit 503.
   */
  settings?: SettingsPort;
  /** Nach gelungenem PATCH und außerhalb der Einstellungssperre (M14-05). */
  onSettingsSaved?: () => Promise<unknown>;
  /**
   * Status der Sprechmodi für GET /api/voice (Issue #248): modes.local aus
   * der Sprach-Schnittstelle. In bot.ts botVoice aus ./bot-settings, in Demo
   * und Tests eine Attrappe. Ohne ihn antwortet die Route mit 503.
   */
  voice?: VoicePort;
  /**
   * Sprechmodus (Issue #249): Hören für POST /api/conversations/<id>/speech
   * und Sprechen für POST /api/speech/tts. In bot.ts createBotSpeech aus
   * ./bot-speech, in Tests Attrappen. Ohne ihn antworten beide Routen mit 503.
   */
  speech?: SpeechPort;
  /**
   * Telefonhörer (Issue #257): Modellweg, Erkenner und Stimme für die
   * WebSocket-Verbindung GET /api/call und modes.call in GET /api/voice. In
   * bot.ts createBotCall aus ./bot-call, in Tests Attrappen. Ohne ihn
   * antwortet /api/call mit 503 und modes.call fehlt.
   */
  call?: CallPort;
  /**
   * Telefongespräch im Verlauf (Issue #260): Äußerungen und Antworten ins
   * gemeinsame Gedächtnis (saveMessage), Meldungen in Telegram-Gesprächen
   * als Nur-Anzeige-Eintrag. In bot.ts createCallMemory aus ./bot-call, in
   * Tests Attrappen. Ohne ihn stehen reine Web-Gespräche trotzdem im
   * Gesprächsspeicher, Telegram-Gespräche bekommen nichts.
   */
  callMemory?: CallMemoryPort;
  /** Nur für Tests: Zeitlimit der Probe statt CALL_PROBE_TIMEOUT_MS */
  callProbeTimeoutMs?: number;
  /** Nur für Tests: Zeitlimit der Hörprobe statt CALL_VOICE_PROBE_TIMEOUT_MS (Issue #276) */
  callVoiceProbeTimeoutMs?: number;
  /** Nur für Tests: Uhr des Telefonhörers (Fristen, Ping) */
  callClock?: import("./call").CallClock;
  /** Nur für Tests: Zeitlimit der Erkennung statt SPEECH_STT_TIMEOUT_MS */
  speechSttTimeoutMs?: number;
  /**
   * Eigene Stimme (Issue #253): Stimmen anlegen, prüfen, verwenden, löschen
   * unter /api/speech/voices. In bot.ts createBotVoiceClone aus
   * ./bot-voice-clone, in Demo und Tests Attrappen. Ohne ihn antworten die
   * Routen mit 503.
   */
  voiceClone?: VoiceClonePort;
  /**
   * Web-Gespräch je Rezept (Issue #494): Token beim Anbieter, Web-Freigabe der
   * Brücke, Rate-Limit und Minutenbudget unter /api/voice-agents/<kennung> und
   * die Gesprächsseite /sa/<kennung>. In bot.ts createVoiceAgentSessions aus
   * ./bot-voice-agent-session, in Tests mit Fetch-Attrappe. Ohne ihn antworten
   * Routen und Seite mit 503.
   */
  voiceAgentSessions?: VoiceAgentSessionPort;
  /**
   * Nur web:dev (Issue #495): Quelltext einer SDK-Attrappe, ausgeliefert statt
   * des eingecheckten SDK unter VOICE_AGENT_SDK_PATH, wie dieses nur nach dem
   * Login. Der Bot setzt ihn nie.
   */
  voiceAgentSdkScript?: string;
  /**
   * Bereich „Sprachagenten“ (Issue #495): Liste, Rezept in Klartext,
   * Versionen, Testen, Link und Löschen unter /api/voice-agents und die Seite
   * /sprachagenten. In bot.ts createVoiceAgentAdmin aus
   * ./bot-voice-agent-admin, in web:dev eine Attrappe. Ohne ihn antworten die
   * Routen mit 503.
   */
  voiceAgentAdmin?: VoiceAgentAdminPort;
  /**
   * Wizard für Sprachagenten, Serverteil (Issue #514): Vorschlag, Entwurf,
   * feste Regeln, Anhänge und Bauen unter /api/voice-agents/wizard. Im Bot
   * createVoiceAgentWizard aus ./bot-voice-agent-wizard über denselben
   * Entwurfsdienst wie /sprachagent neu. Ohne ihn antworten die Routen mit 503.
   */
  voiceAgentWizard?: VoiceWizardPort;
  /**
   * Agenten-Anweisungen wie /agent (Issue #36); in bot.ts botInstructions
   * aus ./bot-settings. Ohne sie antworten die Routen mit 503.
   */
  instructions?: InstructionsPort;
  /**
   * Modell-Listen für GET /api/models (Issue #36). Standard: öffentliche
   * OpenRouter-Liste und lokales Ollama; Tests reichen eine Attrappe herein.
   */
  models?: ModelCatalog;
  /**
   * `opencode models` für die Standard-Modell-Liste (Issue #129); in bot.ts
   * listOpenCodeModels aus src/lib/engines/opencode.ts. Fehlt: die Liste
   * meldet OpenCode als nicht abrufbar, das Feld bleibt frei eingebbar.
   */
  opencodeModels?: OpenCodeModelsPort;
  agyModels?: AgyModelsPort;
  /**
   * Status und Neustart-Anforderung (Issue #37); in bot.ts createBotStatus
   * aus ./bot-status, in web:dev und Demo createDemoStatus (schreibt nie
   * den echten Marker). Ohne ihn antworten /api/status und /api/restart mit 503.
   */
  status?: StatusPort;
  /**
   * Routinen-Zentrale (Issue #284): GET /api/routines für den Reiter
   * „Routinen", nur lesend. In bot.ts createBotRoutines aus ./bot-routines,
   * in web:dev und Demo createDemoRoutines (feste Beispieldaten, nie
   * launchctl oder pm2). Ohne ihn antwortet die Route mit 503.
   */
  routines?: RoutinesPort;
  jobs?: JobsPort;
  pipelines?: PipelinesPort;
  /**
   * Offene Fäden (Issue #293): GET /api/threads und POST
   * /api/threads/<id>/close. In bot.ts createBotThreads aus ./bot-threads,
   * in web:dev und Demo createDemoThreads (Beispieldaten im Speicher). Ohne
   * ihn antworten die Routen mit 503.
   */
  threads?: ThreadsPort;
  /**
   * Erinnerungen (Issue #323): GET /api/reminders und POST
   * /api/reminders/<id>/cancel für den Reiter „Erinnerungen". In bot.ts
   * createBotReminders aus ./bot-reminders, in web:dev und Demo
   * createDemoReminders (Beispieldaten im Speicher). Ohne ihn antworten die
   * Routen mit 503.
   */
  reminders?: RemindersPort;
  /**
   * Motor-Wahl (Issue #126): GET /api/engines (Standard, Verfügbarkeit,
   * abweichende Gespräche), POST /api/engines/reset („Auf Standard"), Motor
   * je Gespräch in GET /api/conversations und das SSE-Ereignis engine im
   * Sammelstrom. In bot.ts createBotEngines aus ./bot-engines, in Demo und
   * Tests eine Attrappe. Ohne ihn antworten die Routen mit 503.
   */
  engines?: EnginePort;
  /** Limit des Ersatzmodell-Schlüssels (Issue #674), nur Anzeige. Ohne Port kein Netzabruf. */
  openrouterKey?: OpenRouterKeyPort;
  /**
   * Slash-Befehle (Issue #74): Beginnt eine Nachricht mit einem registrierten
   * Befehl, läuft er statt eines Turns; GET /api/commands liefert die Liste.
   * In bot.ts createBotCommands aus ./bot-commands. Ohne ihn geht jede
   * Nachricht an den Chat und /api/commands antwortet mit 503.
   */
  commands?: CommandPort;
  /**
   * Ziele (Issue #76): GET/POST /api/conversations/<id>/goal liefern die
   * Status-Karte bzw. drücken einen ihrer Knöpfe, jede Änderung geht als
   * SSE-Ereignis goal an das Gespräch. In bot.ts createBotGoals aus
   * ./bot-goals. Ohne ihn gibt es keine Karte und POST antwortet mit 503.
   */
  goals?: GoalPort;
  /**
   * Rückfragen aus dem Register (Issue #115): Nachrichten mit choiceId tragen
   * im API-Format choice (Knöpfe, Zustand, Ergebnis), POST
   * /api/conversations/<id>/choices/<choiceId> entscheidet, jede Änderung
   * geht als SSE-Ereignis choice an das Gespräch und den Sammelstrom. In
   * bot.ts createBotChoices aus ./bot-choices. Ohne ihn keine Knöpfe,
   * die Route antwortet mit 503.
   */
  choices?: ChoicePort;
  /**
   * Schlüssel (Issue #62): GET /api/keys, PUT und DELETE /api/keys/<name>
   * nach den Schutzregeln in ./keys. In bot.ts createBotKeys aus
   * ./bot-keys, in web:dev und Demo createDemoKeys (nur im Speicher).
   * Ohne ihn antworten die Routen mit 503.
   */
  keys?: KeysPort;
  /**
   * Web Push (Issue #225): VAPID-Schlüssel und Kontakt, in bot.ts aus
   * prepareBotPush (./bot-push). Abos in <dataDir>/push-subscriptions.json.
   * Ohne ihn meldet GET /api/push available: false, die übrigen Routen 503.
   */
  push?: PushDeps;
  /** APNs unabhängig von VAPID; ohne Sender bleiben vorhandene Anmeldungen verwaltbar. */
  apns?: import("./apns").ApnsSender;
  /**
   * Meldungen für reine Web-Gespräche (Issue #227): Einträge unter web:<uuid>
   * aus dem Nachrichtenspeicher (notify, Jobs, pipeline-say mit
   * TYBO_CONVERSATION_ID) übernimmt der Server in das Web-Gespräch, höchstens
   * einmal, und holt nach einem Neustart nach (Zeitpunkt in
   * <dataDir>/notice-cursor.json). In bot.ts getDisplayOnlyPage und
   * onMessageSaved; ohne sie keine Übernahme.
   */
  webNotices?: Pick<WebNoticeImportDeps, "page" | "onMessageSaved" | "intervalMs" | "every"> & { cursorFile?: string };
  /**
   * Anhänge aus dem Web-Chat (Issue #72): POST /api/conversations/<id>/attachments,
   * attachments in POST .../messages und der Download. In bot.ts eine
   * UploadStore auf data/uploads, dieselbe wie im Telegram-Turn. Der Server
   * startet ihr stündliches Aufräumen und hält es beim Stopp an. Ohne sie
   * antwortet der Upload mit 503 und Nachrichten mit Anhängen mit 400.
   */
  uploads?: UploadStore;
  /**
   * Nur für Tests: Abruf der Access-Schlüssel (Issue #99) als Attrappe.
   * Standard ist der echte Abruf bei <team>.cloudflareaccess.com.
   */
  accessCerts?: FetchCerts;
  /**
   * Nur für Tests und den Browser-Durchlauf: feste Oberflächen-Version
   * (Issue #111) statt der beim Start aus publicDir berechneten.
   */
  uiVersion?: string;
  /** Abstand der SSE-Keepalive-Kommentare, Standard 20 Sekunden */
  keepaliveMs?: number;
  now?: () => number;
  /** Nie Passwort oder Token übergeben */
  log?: (message: string) => void;
  /**
   * Nur für Screenshots aus web:dev (WEB_DEV_DEMO=1), src/bot.ts setzt das nie:
   * Anfragen ohne Session gelten als angemeldet. Startet nur auf 127.0.0.1.
   * Passwort, Host- und Origin-Prüfung bleiben; Daten gehören in ein eigenes
   * Verzeichnis (siehe src/web/demo.ts).
   */
  demo?: boolean;
  /** Nur der eigene Prüf-Einstieg setzt dies zusammen mit demo; Passwort statt Demo-Sitzung und Access. */
  review?: boolean;
}

/** Nachricht von außerhalb eines Turns in ein reines Web-Gespräch (Issue #117) */
export interface ConversationPost {
  /** Sprecher einer Ziel-Antwort, geprüft wie die Angaben normaler Antworten. */
  agent?: string;
  text: string;
  /** Meldung (mit source) statt Antwort */
  kind?: "notice";
  source?: string;
  /** Rückfrage aus dem Register, deren Knöpfe unter der Nachricht stehen */
  choiceId?: string;
}

export interface WebServer {
  /** Nur im Bot, keine HTTP-Route: Bericht durch den ChatHub des Zielgesprächs. */
  runJobReport(conversationId: string, input: JobReportTurn): Promise<ReturnResult>;
  url: string;
  /** Offene SSE-Verbindungen (für Tests) */
  eventStreamCount(): number;
  /** Meldet ein Tab dieses Gespräch gerade als sichtbar (Issue #226, für Tests) */
  isConversationVisible(conversationId: string): boolean;
  /**
   * Legt eine Nachricht in einem reinen Web-Gespräch ab und schickt sie an
   * dessen offene Browser (Issue #117: Merk-Vorschläge und ihr Ergebnis).
   * Läuft dort ein Turn, erst danach. false, wenn es das Gespräch nicht gibt
   * oder der Server beendet wird; sonst true, ohne auf den Turn zu warten.
   */
  postToConversation(conversationId: string, post: ConversationPost): Promise<boolean>;
  /**
   * Wie postToConversation, aber für Telegram-Gespräche (Issue #259:
   * Merk-Vorschlag aus einem Denkauftrag ohne Telegram): nur live an die
   * offenen Browser, ohne Ablage. Nur Rückfall, wenn der Nachrichtenspeicher
   * die Meldung nicht dauerhaft ablegen kann (createTelegramNoticeRecorder in
   * bot-turn.ts). false bei anderer Kennung oder beendetem Server.
   */
  postLive(conversationId: string, post: ConversationPost): Promise<boolean>;
  /**
   * Nimmt keine neuen Turns mehr an, bricht laufende ab, wartet begrenzt auf
   * deren Abschlussmeldung und schließt dann SSE-Verbindungen und Server.
   */
  stop(options?: ChatShutdownOptions): Promise<void>;
}
