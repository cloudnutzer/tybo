// Chat-Seite der WebUI (Issue #5, Design #13): Verlauf, Senden, Live-Ereignisse,
// Stopp, Seitenleiste mit den Web-Gesprächen, Schalter Hell/Dunkel (#15).
// Telegram-Gespräche lesen (#18) und schreiben, gespiegelt nach Telegram (#19).
// Neue Nachrichten aus Telegram live, Aktivität und Neu-Punkt in der Seitenleiste (#20).
// Web-Gespräche verwalten: Agent beim Anlegen wählen, umbenennen, löschen (#21).
// Unter jeder Antwort Agent, Modell, Dauer und ein Kopieren-Knopf (#22).
// Meldungen und Dateien anderer Dienste als ruhige Notiz mit Download (#47).
// Einstellungen (#38): Ansicht aus settings.js unter #/einstellungen/agenten,
// „Agent ändern …" im Topic-Menü; Reiter Modelle und Status (#39).
// Hinweis „Neue Version“ mit „Neu laden“, Entwürfe überstehen das Neuladen (#111).
// Service Worker der installierbaren Web-App, Übernahme beim Neuladen (#224).
// Reines JavaScript ohne Abhängigkeiten. Nutzertext, Fehler, Fortschritt und
// Hinweise kommen immer über textContent in die Seite; nur das vom Server
// gerenderte und bereinigte HTML einer Antwort (message.html) wird eingesetzt.
"use strict";

// Werkzeugnamen aus dem Fortschritt: rohe Namen (Attrappe) und die früheren
// englischen Anzeigenamen. Die deutschen Bezeichnungen aus
// src/lib/engines/tool-labels.ts gehen unverändert durch (toolLabel).
const TOOL_LABELS = {
  Read: "Datei lesen",
  "Reading file": "Datei lesen",
  Write: "Datei schreiben",
  "Writing file": "Datei schreiben",
  Edit: "Datei bearbeiten",
  "Editing file": "Datei bearbeiten",
  Glob: "Dateien suchen",
  "Searching files": "Dateien suchen",
  Grep: "Code durchsuchen",
  "Searching code": "Code durchsuchen",
  Bash: "Befehl ausführen",
  "Running command": "Befehl ausführen",
  WebSearch: "Websuche",
  "Searching the web": "Websuche",
  WebFetch: "Seite abrufen",
  "Fetching page": "Seite abrufen",
  Task: "Aufgabe weitergeben",
  "Delegating task": "Aufgabe weitergeben",
  AskUserQuestion: "Rückfrage",
  "Asking a question": "Rückfrage",
};

const MAX_INPUT_LINES = 8;
/** Höchstens dieser Anteil des sichtbaren Bereichs für das Eingabefeld (Issue #869) */
const INPUT_VIEWPORT_SHARE = 0.4;
/** So viele Zeilen bleiben dem Eingabefeld auch auf sehr kleinem sichtbarem Bereich */
const MIN_INPUT_LINES = 2;
/** Nach einer Größenänderung noch einmal messen: iOS meldet beim Zu- und Aufklappen Zwischenwerte (Issue #869) */
const VIEWPORT_SETTLE_MS = 300;
/** Text, den der Server nach einem Stopp speichert (ABORTED_TEXT in src/web/chat.ts) */
const STOPPED_TEXT = "Abgebrochen.";
const RECONNECT_MAX_MS = 10_000;
/** Balken „Verbindung unterbrochen“ erst nach dieser Frist ohne Verbindung (Issue #1074) */
const CONNECTION_NOTICE_MS = 3000;
/** Länger verborgen: auch eine scheinbar offene Leitung neu aufbauen, iOS legt sie oft stumm tot (Issue #1074) */
const RESUME_STALE_MS = 30_000;
/** Ein so junger Verbindungsversuch läuft noch; Sichtbar und pageshow kurz hintereinander bauen nicht doppelt auf */
const RESUME_FRESH_MS = 2000;
/** Text des Verbindungsbalkens bei Abriss des Ereignisstroms */
const CONNECTION_LOST_TEXT = "Verbindung unterbrochen, verbinde neu";
/** readyState einer EventSource */
const EVENTS_OPEN = 1;
const EVENTS_CLOSED = 2;
/** Höchstzahl Rückfragen je Stand-Abfrage, wie MAX_CHOICE_SNAPSHOT in server.ts */
const CHOICE_SNAPSHOT_MAX = 200;
/** Kennung einer Rückfrage, wie CHOICE_ID_PATTERN in src/web/store.ts */
const CHOICE_ID_PATTERN = /^[A-Za-z0-9]{1,12}$/;

// --- Anwesenheit (Issue #226) ----------------------------------------------

/** PRESENCE_PATH in server.ts; der Server hält Meldungen 70 Sekunden */
const PRESENCE_PATH = "/api/presence";
const PRESENCE_INTERVAL_MS = 30_000;

/** Direktlink auf ein Gespräch (Issue #226): #/gespraech/<id>, etwa aus einer Benachrichtigung */
const CONVERSATION_LINK_PATTERN = /^#\/gespraech\/([^/?#]{1,80})$/;
/** Aufnahme im vorhandenen Zielgespräch (Issue #886); einfache Direktlinks bleiben unverändert */
const RECORDING_LINK_PATTERN = /^#\/gespraech\/([^/?#]{1,80})\/aufnahme$/;
/** Web-Gespräch (UUID), Direktchat oder Topic, wie isConversationId und parseTelegramConversationId im Server */
const LINK_ID_PATTERN = /^(dm|topic-[1-9][0-9]{0,9}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;
const UNKNOWN_LINK_TEXT = "Dieses Gespräch gibt es nicht mehr. Hier ist der Direktchat.";
/** Nachricht des Service Workers nach einem Tipp auf eine Benachrichtigung (sw.js) */
const OPEN_CONVERSATION_MESSAGE = "open-conversation";
/** Antwort an den Service Worker: die Chat-App hat das Gespräch übernommen */
const OPEN_CONVERSATION_ACK = "open-conversation-ack";

/**
 * Gespräch aus der Adresse: { id } bei einem gültigen Direktlink, { id: null }
 * bei einem kaputten (dann Hinweis), null ohne Direktlink. record startet die
 * Aufnahme, direct wählt das Startgespräch für #/aufnahme (Issue #886).
 */
function conversationLink(hash) {
  const value = String(hash || "");
  if (value === "#/aufnahme") return { id: null, record: true, direct: true };
  const recording = RECORDING_LINK_PATTERN.exec(value);
  const match = recording || CONVERSATION_LINK_PATTERN.exec(value);
  if (!match) return null;
  let id = "";
  try {
    id = decodeURIComponent(match[1]);
  } catch {
    id = "";
  }
  return { id: LINK_ID_PATTERN.test(id) ? id : null, ...(recording ? { record: true } : {}) };
}

/** Direktlink-Adresse zu einem Gespräch */
function conversationLinkHash(id) {
  return "#/gespraech/" + encodeURIComponent(id);
}

/** Adresse, die die Anmeldung behalten soll: Direktlinks, Einstellungen und Teilen (Issue #229) */
function keptHash(hash) {
  // Nach einer Anmeldung nie automatisch aufnehmen, nur das Gespräch behalten.
  const value = String(hash || "").replace(/^(#\/gespraech\/[^/?#]{1,80})\/aufnahme$/, "$1");
  return CONVERSATION_LINK_PATTERN.test(value) || SHARE_HASH_PATTERN.test(value) || /^#\/einstellungen(\/[a-z-]{1,40})?$/.test(value) || value === THREADS_VIEW_HASH
    ? value
    : "";
}

// --- Offene Fäden (Issue #293) ---------------------------------------------

/** Adresse der Ansicht „Offene Fäden" */
const THREADS_VIEW_HASH = "#/faeden";
/**
 * Nach einer Antwort laufen Auflösen und Erkennung auf dem Nebenmodell,
 * nacheinander und je Gespräch in einer Warteschlange. Fest nachgefragt wird
 * nach diesen Abständen (ab der Antwort); danach weiter alle
 * THREADS_PENDING_POLL_MS, solange der Server pending meldet, höchstens
 * THREADS_FOLLOW_MAX_MS lang.
 */
const THREADS_REFRESH_DELAYS_MS = [1_500, 8_000];
const THREADS_PENDING_POLL_MS = 5_000;
const THREADS_FOLLOW_MAX_MS = 30 * 60_000;
const THREADS_VIEW_TEXT = {
  none: "Keine offenen Fäden.",
  off: "Offene Fäden sind ausgeschaltet. Einschalten unter Einstellungen, Modelle, Abschnitt „Offene Fäden“.",
  unavailable: "Offene Fäden sind hier nicht eingerichtet.",
  failed: "Fäden konnten nicht geladen werden.",
  loading: "Lädt …",
  closedHeading: "Geschlossen in den letzten 7 Tagen",
  closedNone: "In den letzten 7 Tagen wurde kein Faden geschlossen.",
  noJump: "Dieses Gespräch zeigt die WebUI nicht.",
  closed: nr => "Faden " + nr + " geschlossen.",
  gone: nr => "Faden " + nr + " war schon geschlossen.",
  closeFailed: "Schließen hat nicht geklappt. Bitte noch einmal versuchen.",
  offline: "Keine Verbindung zum Server.",
};

/** TT.MM.JJJJ in Ortszeit des Browsers */
function threadDate(iso) {
  const t = Date.parse(String(iso || ""));
  if (!Number.isFinite(t)) return "";
  const d = new Date(t);
  return String(d.getDate()).padStart(2, "0") + "." + String(d.getMonth() + 1).padStart(2, "0") + "." + d.getFullYear();
}

// --- Handy: Tastatur, Zurück und Wischen (Issue #229) ------------------------

/** Wie die Schublade in style.css: darunter ist die Seitenleiste eine Schublade */
const DRAWER_QUERY = "(max-width: 55.99rem)";
/** Schlüssel in history.state: welcher Eintrag der App das ist */
const NAV_KEY = "tyboNav";
/** Wischen öffnet nur, wenn es in diesem Randstreifen (Pixel) beginnt */
const SWIPE_EDGE_PX = 20;
/** So weit (Pixel) muss ein Wisch waagrecht gehen */
const SWIPE_MIN_PX = 60;

/**
 * Sichtbarer Bereich bei offener Bildschirmtastatur: { height, top } in
 * Pixeln, wenn der sichtbare Bereich (visualViewport) kleiner als das
 * Layout ist oder verschoben (iOS schiebt die Seite beim Tippen hoch);
 * null, wenn alles passt, bei Zoom (dann nichts anfassen) und bei
 * unbrauchbaren Werten.
 */
function keyboardViewport(vv, layoutHeight) {
  if (!vv || typeof vv.height !== "number" || !(vv.height > 0) || !(layoutHeight > 0)) return null;
  if (typeof vv.scale === "number" && Math.abs(vv.scale - 1) > 0.01) return null;
  const height = Math.round(vv.height);
  const top = Math.max(0, Math.round(typeof vv.offsetTop === "number" ? vv.offsetTop : 0));
  if (height >= Math.round(layoutHeight) - 1 && top === 0) return null;
  // Kleiner als eine Kopfzeile samt Eingabe: eher ein Messfehler als eine Tastatur
  if (height < 120) return null;
  return { height, top };
}

/**
 * Höchsthöhe des Eingabefelds in Pixeln (Issue #869): höchstens
 * MAX_INPUT_LINES Zeilen und höchstens INPUT_VIEWPORT_SHARE des sichtbaren
 * Bereichs (visualViewport, bei Zoom die Fensterhöhe), nie weniger als
 * MIN_INPUT_LINES Zeilen. Sonst wächst das Feld auf dem Außendisplay des
 * iPhone Duo bei offener Tastatur unter die Tastatur. extra: Innenabstand
 * und Rand. Ohne brauchbare Höhe gilt nur die Zeilengrenze.
 */
function inputMaxHeight(line, extra, vv, innerHeight) {
  const byLines = line * MAX_INPUT_LINES + extra;
  const zoomed = !!vv && typeof vv.scale === "number" && Math.abs(vv.scale - 1) > 0.01;
  const visible = vv && !zoomed && typeof vv.height === "number" && vv.height > 0 ? vv.height : innerHeight;
  if (!(visible > 0)) return byLines;
  const floor = line * MIN_INPUT_LINES + extra;
  return Math.max(floor, Math.min(byLines, Math.floor(visible * INPUT_VIEWPORT_SHARE)));
}

/** Höhe des Eingabefelds nach seinem Inhalt, bis inputMaxHeight; darüber scrollt das Feld in sich */
function autosizeInput(input) {
  input.style.height = "auto";
  const style = window.getComputedStyle(input);
  const line = parseFloat(style.lineHeight) || 22;
  const padding = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
  const border = parseFloat(style.borderTopWidth) + parseFloat(style.borderBottomWidth);
  const max = inputMaxHeight(line, padding + border, window.visualViewport, window.innerHeight);
  const wanted = input.scrollHeight + border;
  input.style.height = Math.min(wanted, max) + "px";
  input.style.overflowY = wanted > max ? "auto" : "hidden";
  // Nach dem Zu- oder Aufklappen bleibt der Cursor am Textende sichtbar (Issue #869)
  if (wanted > max && document.activeElement === input && input.selectionEnd === input.value.length) {
    input.scrollTop = input.scrollHeight;
  }
}

/**
 * Handler für Größenänderungen (Tastatur, Drehen, Zu- und Aufklappen des
 * iPhone Duo): run sofort, im nächsten Frame und nach VIEWPORT_SETTLE_MS
 * noch einmal. iOS meldet beim Klappen Breite, Höhe und offsetTop
 * nacheinander; ohne zweite Messung bliebe ein Zwischenwert stehen (Issue #869).
 */
function viewportSettler(run) {
  let timer = null;
  return () => {
    run();
    if (typeof window.requestAnimationFrame === "function") window.requestAnimationFrame(() => run());
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      run();
    }, VIEWPORT_SETTLE_MS);
  };
}

/** Art eines Verlaufseintrags der App: "base" (Liste), "chat", "drawer" oder null (fremd, Einstellungen) */
function navMark(historyState) {
  const mark = historyState && typeof historyState === "object" ? historyState[NAV_KEY] : null;
  return mark === "base" || mark === "chat" || mark === "drawer" ? mark : null;
}

/**
 * Zurück oder Vor landet auf einem Eintrag: "open" (Schublade zeigen: die
 * Gesprächsliste oder ein Schubladen-Eintrag), "close" (Gespräch) oder null
 * (Einträge ohne Markierung, etwa Einstellungen: das regelt der Hash).
 */
function navOnPop(mark) {
  if (mark === "base" || mark === "drawer") return "open";
  if (mark === "chat") return "close";
  return null;
}

/** Schublade geht auf: nur über einem Gespräch ein eigener Eintrag ("push") */
function navOnOpen(mark) {
  return mark === "chat" ? "push" : null;
}

/**
 * Schublade geht ohne Zurück zu (Scrim, Schließen, Wischen, Wahl eines
 * Gesprächs): über ihrem eigenen Eintrag einen Schritt zurück ("back"), auf
 * der Gesprächsliste den Gesprächs-Eintrag neu anlegen ("push"), sonst nichts.
 */
function navOnClose(mark) {
  if (mark === "drawer") return "back";
  if (mark === "base") return "push";
  return null;
}

/**
 * Wisch am Handy: "open" (geschlossen, Start im linken Randstreifen, nach
 * rechts), "close" (offen, nach links) oder null. Vor allem waagrecht:
 * höchstens halb so weit senkrecht wie waagrecht.
 */
function swipeGesture(start, end, drawerOpen) {
  if (!start || !end) return null;
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  if (Math.abs(dy) > Math.abs(dx) / 2) return null;
  if (!drawerOpen && start.x <= SWIPE_EDGE_PX && dx >= SWIPE_MIN_PX) return "open";
  if (drawerOpen && dx <= -SWIPE_MIN_PX) return "close";
  return null;
}

// --- Teilen-Ziel (Issue #229) ------------------------------------------------

/** Umleitung des Service Workers nach dem Ablegen (sw.js), mit /fehler, wenn das Ablegen scheiterte */
const SHARE_HASH_PATTERN = /^#\/teilen(\/fehler)?$/;
/** Wie SHARE_MAX_AGE_MS in sw.js: ältere Übergaben verwirft die App */
const SHARE_MAX_AGE_MS = 10 * 60 * 1000;
/** Wie SHARE_CLOCK_SKEW_MS in sw.js: so weit darf ein Zeitpunkt in der Zukunft liegen */
const SHARE_CLOCK_SKEW_MS = 60 * 1000;
const SHARE_ID_PATTERN = /^[0-9a-f]{32}$/;
/** Übergabe noch im Schreiben: so oft und in diesem Abstand erneut nachsehen */
const SHARE_RETRY_MAX = 20;
const SHARE_RETRY_MS = 500;
const SHARE_TEXT = {
  failed: "Teilen hat nicht geklappt: Das Gerät konnte die Inhalte nicht zwischenspeichern. Bitte noch einmal teilen.",
  unplaced: "Noch in keinem Gespräch.",
  choose: "Gespräch in der Liste wählen.",
  move: "Anderes Gespräch",
  chooseButton: "Gespräch wählen",
  left: n => "Höchstens " + MAX_ATTACHMENTS + " Anhänge je Nachricht: " + (n === 1 ? "1 geteilte Datei ist" : n + " geteilte Dateien sind") + " im vorherigen Gespräch geblieben.",
  dropped: n => "Höchstens " + MAX_ATTACHMENTS + " Anhänge je Nachricht: " + (n === 1 ? "1 geteilte Datei wurde" : n + " geteilte Dateien wurden") + " nicht übernommen.",
  expired: "Geteilter Inhalt war älter als zehn Minuten und ist verworfen. Bitte noch einmal teilen.",
  sendingElsewhere: "Entwurf wird noch in einem anderen Fenster gesendet.",
};

/** Name des Caches, in den sw.js geteilte Inhalte legt */
function shareCacheName(brand) {
  return String((brand && brand.cli) || "webui") + "-teilen";
}

/** Kennung und Nummer (null bei der Beschreibung) eines Cache-Eintrags; null bei fremden */
function shareEntry(requestUrl) {
  let path = "";
  try {
    path = new URL(String(requestUrl), "http://x").pathname;
  } catch {
    return null;
  }
  const match = /^\/teilen\/([0-9a-f]{32})(?:\/([0-9]{1,2}))?$/.exec(path);
  return match ? { id: match[1], n: match[2] === undefined ? null : Number(match[2]) } : null;
}

/** Wie shareFresh in sw.js: jünger als zehn Minuten, höchstens eine Minute in der Zukunft */
function shareFresh(at, now) {
  return typeof at === "number" && at - now < SHARE_CLOCK_SKEW_MS && now - at < SHARE_MAX_AGE_MS;
}

/**
 * Liest alle vollständigen, nicht abgelaufenen Übergaben aus dem Cache des
 * Service Workers, älteste zuerst: { id, meta, requests }. Abgelaufene und
 * kaputte löscht es dabei. Dateien ohne Beschreibung mit junger Kennung
 * (Zeitpunkt in den ersten zwölf Stellen, wie shareId in sw.js) schreibt der
 * Worker gerade noch: sie bleiben liegen und zählen in pending. Ohne Cache:
 * leere Liste.
 */
async function readShareHandoffs(storage, name, now) {
  if (!storage || typeof storage.has !== "function" || !(await storage.has(name))) return { cache: null, handoffs: [], pending: 0 };
  const cache = await storage.open(name);
  const groups = new Map();
  for (const request of await cache.keys()) {
    const entry = shareEntry(request.url);
    if (!entry) continue;
    if (!groups.has(entry.id)) groups.set(entry.id, { meta: null, files: new Map(), all: [] });
    const group = groups.get(entry.id);
    group.all.push(request);
    if (entry.n === null) group.meta = request;
    else group.files.set(entry.n, request);
  }
  const handoffs = [];
  let pending = 0;
  for (const [id, group] of groups) {
    const response = group.meta ? await cache.match(group.meta) : null;
    if (!response) {
      if (shareFresh(parseInt(id.slice(0, 12), 16), now)) pending++;
      else await Promise.all(group.all.map(request => cache.delete(request)));
      continue;
    }
    let meta = null;
    try {
      meta = await response.json();
    } catch {
      meta = null;
    }
    if (!(meta && meta.id === id && shareFresh(meta.at, now) && Array.isArray(meta.files))) {
      await Promise.all(group.all.map(request => cache.delete(request)));
      continue;
    }
    handoffs.push({ id, meta, metaRequest: group.meta, files: group.files, all: group.all });
  }
  handoffs.sort((a, b) => a.meta.at - b.meta.at);
  return { cache, handoffs, pending };
}

/** Titel, Text und Link als ein Entwurfstext; doppelte Teile nur einmal */
function sharedDraftText(meta) {
  const clean = value => (typeof value === "string" ? value.trim() : "");
  const text = clean(meta.text);
  const url = clean(meta.url);
  const title = clean(meta.title);
  const parts = [];
  if (title && !text.includes(title) && title !== url) parts.push(title);
  if (text) parts.push(text);
  if (url && !text.includes(url)) parts.push(url);
  return parts.join("\n");
}

/** Entwurf mit angehängtem Text; ein vorhandener Entwurf bleibt davor stehen */
function appendDraft(existing, text) {
  if (!text) return existing || "";
  const before = String(existing || "").replace(/\s+$/, "");
  return before ? before + "\n\n" + text : text;
}

/** Entfernt einen angehängten Text wieder; null, wenn der Entwurf inzwischen anders endet */
function removeAppendedDraft(draft, text) {
  const value = String(draft || "");
  if (!text) return value;
  if (value === text) return "";
  if (value.endsWith("\n\n" + text)) return value.slice(0, value.length - text.length - 2);
  return null;
}

/** Entfernt einen Text am Anfang des Entwurfs (danach Angehängtes bleibt); null, wenn er dort nicht mehr steht */
function removeLeadingDraft(draft, text) {
  const value = String(draft || "");
  if (!text) return value;
  if (value === text) return "";
  if (value.startsWith(text + "\n\n")) return value.slice(text.length + 2);
  return null;
}

/** „Geteilt: 1 Bild, Text" aus Dateiarten und Text */
function shareSummary(kinds, meta) {
  const count = { image: 0, document: 0, audio: 0, video: 0 };
  for (const kind of kinds) if (count[kind] !== undefined) count[kind]++;
  const parts = [];
  if (count.image) parts.push(count.image === 1 ? "1 Bild" : count.image + " Bilder");
  if (count.document) parts.push(count.document === 1 ? "1 Dokument" : count.document + " Dokumente");
  if (count.audio) parts.push(count.audio === 1 ? "1 Sprachdatei" : count.audio + " Sprachdateien");
  if (count.video) parts.push(count.video === 1 ? "1 Video" : count.video + " Videos");
  const text = typeof meta.text === "string" ? meta.text.trim() : "";
  const url = typeof meta.url === "string" ? meta.url.trim() : "";
  if (text && text !== url) parts.push("Text");
  else if (url || text) parts.push("Link");
  else if (typeof meta.title === "string" && meta.title.trim()) parts.push("Text");
  return parts.length ? "Geteilt: " + parts.join(", ") : "Geteilt";
}

/** Hinweis zu Dateien, die der Service Worker nicht übernommen hat */
function shareRejectedText(rejected, telegramConfigured = false) {
  const list = Array.isArray(rejected) ? rejected.filter(r => r && typeof r === "object") : [];
  if (!list.length) return "";
  const first = list[0];
  const name = typeof first.name === "string" && first.name ? first.name + ": " : "";
  let reason = attachmentTypeError(ATTACHMENT_TEXT.type, telegramConfigured);
  if (first.reason === "empty") reason = ATTACHMENT_TEXT.empty;
  else if (first.reason === "count") reason = ATTACHMENT_TEXT.tooMany;
  else if (first.reason === "size" && ATTACHMENT_LIMITS[first.kind]) reason = attachmentTooLargeText(first.kind);
  const more = list.length > 1 ? " " + (list.length - 1 === 1 ? "1 weitere Datei" : list.length - 1 + " weitere Dateien") + " ebenfalls nicht übernommen." : "";
  return name + reason + more;
}

/**
 * Entwürfe samt nicht gesendeten Anhängen, solange die Seite verborgen oder
 * verlassen ist (Issue #229): Teilen aus einer anderen App lädt das Fenster
 * neu oder öffnet ein neues. Je Tab und Sicherung (fortlaufende Nummer) eine
 * Beschreibung /entwurf/<tab>/<stand> und die Dateien
 * /entwurf/<tab>/<stand>/<n>, im Cache des Geräts, also für alle Fenster.
 * Ein vollständiger Stand bleibt liegen, bis der nächste vollständig ist.
 */
const DRAFT_STASH_PATH = "/entwurf/";

function draftCacheName(brand) {
  return String((brand && brand.cli) || "webui") + "-entwuerfe";
}

/** Tab, Stand und Nummer (null bei der Beschreibung) eines Entwurfs-Eintrags; null bei fremden */
function draftEntry(requestUrl) {
  let path = "";
  try {
    path = new URL(String(requestUrl), "http://x").pathname;
  } catch {
    return null;
  }
  const match = /^\/entwurf\/([0-9a-f]{32})\/([0-9]{1,9})(?:\/([0-9]{1,2}))?$/.exec(path);
  return match ? { tab: match[1], gen: Number(match[2]), n: match[3] === undefined ? null : Number(match[3]) } : null;
}

/** Zufällige Kennung für Anwesenheit oder einen einmaligen Auftrag */
function randomTabId(win) {
  const bytes = new Uint8Array(16);
  try {
    win.crypto.getRandomValues(bytes);
  } catch {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  return Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
}

// --- Neue Version (Issue #111) ----------------------------------------------

/** Oberflächen-Version des Servers (src/web/ui-version.ts) */
const UI_VERSION_PATH = "/api/version";
const UI_VERSION_PATTERN = /^[0-9a-f]{16}$/;
/** Prüfen beim Sichtbarwerden des Tabs höchstens so oft; Wiederverbinden prüft immer */
const VERSION_CHECK_MIN_MS = 60_000;
/** Rückfrage vor dem Neuladen, wenn der Entwurfsspeicher versagt */
const DRAFTS_LOST_TEXT = "Entwürfe ließen sich nicht sichern und gehen verloren.";
/** Entwürfe über das Neuladen per Hinweis-Knopf, nur in diesem Tab (sessionStorage) */
const RELOAD_DRAFTS_KEY = "tybo-reload-drafts";

// --- Service Worker (Issue #224) ---------------------------------------------

const SERVICE_WORKER_PATH = "/sw.js";
/** Wie SKIP_WAITING in sw.js: ein wartender Worker übernimmt */
const SKIP_WAITING_MESSAGE = { type: "skip-waiting" };
/** So lange wartet „Neu laden" höchstens auf die Übernahme durch den neuen Worker */
const WORKER_TAKEOVER_MAX_MS = 3000;

/**
 * Service Worker nur im sicheren Kontext (HTTPS, localhost); über
 * http://<LAN-IP> bleibt die WebUI eine normale Webseite. null ohne.
 */
function serviceWorkerContainer(win) {
  if (typeof isIosShell === "function" && isIosShell(win)) return null;
  try {
    const nav = win ? win.navigator : null;
    return win.isSecureContext && nav && nav.serviceWorker && typeof nav.serviceWorker.register === "function"
      ? nav.serviceWorker
      : null;
  } catch {
    return null;
  }
}

/** Version aus dem Meta-Tag der geladenen Seite; null, wenn keine da ist */
function pageUiVersion(meta) {
  const value = meta && typeof meta.getAttribute === "function" ? meta.getAttribute("content") : null;
  return typeof value === "string" && UI_VERSION_PATTERN.test(value) ? value : null;
}

/** Entwürfe (ID → Text) als Text für sessionStorage; null ohne Entwurf */
function serializeReloadDrafts(drafts) {
  const out = {};
  let any = false;
  for (const [id, text] of drafts) {
    if (typeof id !== "string" || typeof text !== "string" || !text) continue;
    out[id] = text;
    any = true;
  }
  return any ? JSON.stringify({ drafts: out }) : null;
}

/** Gesicherte Entwürfe lesen; Unlesbares ergibt eine leere Liste */
function parseReloadDrafts(raw) {
  const result = new Map();
  if (typeof raw !== "string" || !raw) return result;
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return result;
  }
  const drafts = parsed && typeof parsed === "object" ? parsed.drafts : null;
  if (!drafts || typeof drafts !== "object" || Array.isArray(drafts)) return result;
  for (const [id, text] of Object.entries(drafts)) {
    if (typeof text === "string" && text) result.set(id, text);
  }
  return result;
}

/** Deutscher Name für einen Werkzeugschritt. */
function toolLabel(name) {
  const raw = String(name || "").trim();
  if (TOOL_LABELS[raw]) return TOOL_LABELS[raw];
  if (raw.startsWith("mcp__")) return "Werkzeug: " + (raw.split("__")[1] || "MCP").replace(/[-_]/g, " ");
  if (raw.startsWith("Using ")) return "Werkzeug: " + raw.slice(6);
  return raw || "Werkzeug";
}

/** Abkürzungen, die groß geschrieben werden (wie agentLabel in src/web/agents.ts) */
const AGENT_ACRONYMS = { cto: "CTO", coo: "COO", cfo: "CFO", ceo: "CEO", cmo: "CMO" };
/** Anzeigenamen aus GET /api/agents, sobald geladen */
const agentLabels = new Map();

/** Anzeigename des Agenten, z.B. "general" wird "General", "cto" wird "CTO". */
function agentLabel(agent) {
  const a = String(agent || "");
  if (!a) return "";
  if (agentLabels.has(a)) return agentLabels.get(a);
  if (Object.prototype.hasOwnProperty.call(AGENT_ACRONYMS, a)) return AGENT_ACRONYMS[a];
  return a.charAt(0).toUpperCase() + a.slice(1);
}

/**
 * true, wenn rev nicht älter ist als have ({ boot, seq } vom Server), wie
 * isNotOlder in settings.js: späterer Prozess neuer, sonst höhere seq; ohne
 * Nummer auf einer Seite übernehmen.
 */
function revisionNotOlder(have, rev) {
  const valid = r => !!r && typeof r.boot === "number" && typeof r.seq === "number";
  if (!valid(have) || !valid(rev)) return true;
  if (rev.boot !== have.boot) return rev.boot > have.boot;
  return rev.seq >= have.seq;
}

/** Standardtitel eines Web-Gesprächs (DEFAULT_TITLE in src/web/store.ts) */
const DEFAULT_TITLE = "Neues Gespräch";
/** Obergrenze für einen von Hand gesetzten Titel (CUSTOM_TITLE_MAX_CHARS in src/web/store.ts) */
const TITLE_MAX_CHARS = 80;
/** Gültige Agentennamen (AGENT_NAME_PATTERN in src/web/agents.ts) */
const AGENT_NAME = /^[a-z][a-z0-9_-]{0,31}$/;

/**
 * Titel wie der Server: Leerraum (auch Zeilenumbrüche und Steuerzeichen)
 * zusammenziehen, außen abschneiden, dann 1 bis 80 Zeichen (Codepoints).
 * null, wenn ungültig.
 */
function normalizeTitle(value) {
  const clean = String(value == null ? "" : value).replace(/[\s\p{Cc}]+/gu, " ").trim();
  const length = [...clean].length;
  return length >= 1 && length <= TITLE_MAX_CHARS ? clean : null;
}

/** Telegram erlaubt 1 bis 128 Zeichen für Topic-Namen (TOPIC_TITLE_MAX_CHARS in src/web/topics.ts) */
const TOPIC_TITLE_MAX_CHARS = 128;

/**
 * Topic-Titel wie der Server (normalizeTopicTitle in src/web/topics.ts):
 * nur außen Leerraum abschneiden, 1 bis 128 Zeichen, keine Steuerzeichen.
 * null, wenn ungültig.
 */
function normalizeTopicTitle(value) {
  const clean = String(value == null ? "" : value).trim();
  const length = [...clean].length;
  if (length < 1 || length > TOPIC_TITLE_MAX_CHARS || /\p{Cc}/u.test(clean)) return null;
  return clean;
}

/** Topic außer General: lässt sich umbenennen, schließen und löschen (Entscheidung 0005) */
function isManagedTopicId(id) {
  const match = /^topic-([1-9][0-9]{0,9})$/.exec(String(id));
  return !!match && Number(match[1]) > 1;
}

/** Umbenennen geht bei Web-Gesprächen und Topics, nicht bei General und dem Direktchat */
function canRenameId(id) {
  return !isTelegramId(id) || isManagedTopicId(id);
}

/** Drei Punkte für die Menü-Knöpfe an den Gesprächseinträgen, wie im Menü der Kopfzeile */
function moreIcon() {
  if (typeof document.createElementNS !== "function") return null;
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  for (const cx of [5, 12, 19]) {
    const dot = document.createElementNS(ns, "circle");
    dot.setAttribute("cx", String(cx));
    dot.setAttribute("cy", "12");
    dot.setAttribute("r", "1.2");
    svg.appendChild(dot);
  }
  return svg;
}

/** Schloss für geschlossene Topics, gezeichnet wie die übrigen Icons */
function lockIcon() {
  if (typeof document.createElementNS !== "function") return null;
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const body = document.createElementNS(ns, "rect");
  for (const [k, v] of [["x", "5"], ["y", "11"], ["width", "14"], ["height", "10"], ["rx", "2"]]) body.setAttribute(k, v);
  svg.appendChild(body);
  const shackle = document.createElementNS(ns, "path");
  shackle.setAttribute("d", "M8 11V7a4 4 0 0 1 8 0v4");
  svg.appendChild(shackle);
  return svg;
}

// ---------------------------------------------------------------------------
// Telegram-Gespräche in der Seitenleiste (Issue #18)
// ---------------------------------------------------------------------------

/** Topics mit Aktivität in diesen Tagen stehen oben, die übrigen unter „Ältere Topics" */
const RECENT_TOPIC_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;
/** Name aus src/brand.ts, gesetzt von /brand.js (Issue #100); erst beim Gebrauch gelesen */
function brandName() {
  return window.TYBO_BRAND.name;
}
/** Zuletzt geöffnetes Gespräch, pro Browser; Schlüssel bleibt trotz Umbenennung (Issue #100) */
const LAST_CONVERSATION_KEY = "tybo-last-conversation";
/** Gespräche mit Neu-Punkt, pro Browser, damit er ein Neuladen übersteht */
// Schlüssel bleibt trotz Umbenennung (Issue #100)
const UNREAD_KEY = "tybo-unread";
/** Sammelstrom mit der letzten Aktivität aller Gespräche (TELEGRAM_ACTIVITY_PATH in server.ts) */
const ACTIVITY_EVENTS_PATH = "/api/telegram/events";

/** Direktchat ("dm") und Topics ("topic-<n>") kommen aus Telegram, alles andere ist ein Web-Gespräch. */
function isTelegramId(id) {
  return id === "dm" || /^topic-[1-9][0-9]{0,9}$/.test(String(id));
}

/**
 * Millisekunden eines ISO-Zeitpunkts; Mikrosekunden (Postgres) werden für
 * die Rechnung auf Millisekunden gekürzt. NaN bei allem anderen.
 */
function parseTime(value) {
  if (typeof value !== "string" || !value) return NaN;
  return Date.parse(value.replace(/(\.\d{3})\d+/, "$1"));
}

/**
 * Sortierschlüssel für createdAt: Nachkommastellen auf sechs Stellen
 * aufgefüllt, sonst sortiert ".123Z" als Text hinter ".123001Z".
 */
function timeKey(value) {
  return String(value || "").replace(/\.(\d{1,6})Z$/, (_, f) => "." + f.padEnd(6, "0") + "Z");
}

/**
 * Letzte Aktivität relativ zu now: „gerade eben", „vor 5 Min.", „vor 3 Std."
 * (heute), „gestern", „12.9." (dieses Jahr), „12.9.2025". Kalendertage in der
 * Zeitzone des Browsers. Leer bei fehlendem oder ungültigem Zeitpunkt.
 */
function relativeTime(value, now) {
  const time = parseTime(value);
  if (!Number.isFinite(time)) return "";
  const nowMs = typeof now === "number" ? now : Date.now();
  const diff = Math.max(0, nowMs - time);
  if (diff < 60 * 1000) return "gerade eben";
  if (diff < 60 * 60 * 1000) return "vor " + Math.floor(diff / 60000) + " Min.";
  const date = new Date(time);
  const today = new Date(nowMs);
  const startOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
  if (time >= startOfToday) return "vor " + Math.floor(diff / (60 * 60 * 1000)) + " Std.";
  const startOfYesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1).getTime();
  if (time >= startOfYesterday) return "gestern";
  const day = date.getDate() + "." + (date.getMonth() + 1) + ".";
  return date.getFullYear() === today.getFullYear() ? day : day + date.getFullYear();
}

/**
 * Teilt die Topics: aktuell ist, wessen letzte Aktivität höchstens 30 Tage
 * (genau 30 × 24 Stunden eingeschlossen) zurückliegt. Ohne bekannte
 * Aktivität (null, ungültig) gilt ein Topic als älter; es wird kein Datum
 * erfunden. Die Reihenfolge des Servers bleibt erhalten.
 * Issue #30: Geschlossene Topics stehen immer unter „Ältere Topics". In
 * diesem Browser angelegte Topics (pinned, IDs) stehen, solange sie noch
 * keine Aktivität haben, ganz oben, auch nach jedem Abgleich der Liste.
 */
function splitTopics(topics, now, pinned) {
  const nowMs = typeof now === "number" ? now : Date.now();
  const isPinned = id => !!pinned && typeof pinned.has === "function" && pinned.has(id);
  const top = [];
  const recent = [];
  const older = [];
  for (const t of Array.isArray(topics) ? topics : []) {
    if (!t || typeof t !== "object") continue;
    const time = parseTime(t.lastActivity);
    if (t.closed === true) older.push(t);
    else if (Number.isFinite(time) && nowMs - time <= RECENT_TOPIC_DAYS * DAY_MS) recent.push(t);
    else if (!Number.isFinite(time) && isPinned(t.id)) top.push(t);
    else older.push(t);
  }
  // Zuletzt angelegtes zuerst (Set in Reihenfolge des Anlegens)
  if (top.length > 1) {
    const order = [...pinned];
    top.sort((a, b) => order.indexOf(b.id) - order.indexOf(a.id));
  }
  return { recent: top.concat(recent), older };
}

/**
 * Jüngste Aktivität: Web-Gespräche nach updatedAt, Telegram nach lastActivity.
 * Gleiche oder fehlende Zeiten: Direktchat vor offenen Topics vor Web;
 * innerhalb der Gruppen bleibt die Reihenfolge erhalten. Geschlossene Topics
 * sind nur der letzte Ausweg. Ohne Telegram bleiben die Web-Gespräche in
 * Server-Reihenfolge vor dem Web-Direktchat.
 */
function pickStartConversation(conversations, dm, topics, { pinned, now, telegramConfigured = true } = {}) {
  if (!dm && !topics.length) return conversations[0] || null;
  const { recent, older } = splitTopics(topics, now, pinned);
  const openTopics = recent.concat(older.filter(t => t.closed !== true));
  if (!telegramConfigured) return conversations[0] || dm || openTopics[0] || older[0] || null;
  const candidates = [
    ...(dm ? [dm] : []),
    ...openTopics,
    ...conversations,
  ];
  let selected = null;
  let latest = -Infinity;
  for (const candidate of candidates) {
    const parsed = parseTime(isTelegramId(candidate.id) ? candidate.lastActivity : candidate.updatedAt);
    const time = Number.isFinite(parsed) ? parsed : -Infinity;
    if (!selected || time > latest) {
      selected = candidate;
      latest = time;
    }
  }
  return selected || older[0] || null;
}

/**
 * Setzt die letzte Aktivität eines Topics nach vorne und sortiert es wie der
 * Server ein: jüngste Aktivität zuerst, ohne Aktivität am Ende. Ein älterer
 * Zeitpunkt als der bekannte ändert nichts. Gibt die neue Liste zurück, die
 * übergebene bleibt unverändert; false, wenn das Topic fehlt.
 */
function applyTopicActivity(topics, id, lastActivity) {
  const list = Array.isArray(topics) ? topics.slice() : [];
  const index = list.findIndex(t => t && t.id === id);
  if (index < 0) return false;
  const current = list[index];
  if (current.lastActivity && timeKey(current.lastActivity) >= timeKey(lastActivity)) return list;
  const updated = Object.assign({}, current, { lastActivity });
  list.splice(index, 1);
  const key = timeKey(lastActivity);
  let at = list.findIndex(t => !t.lastActivity || timeKey(t.lastActivity) < key);
  if (at < 0) at = list.length;
  list.splice(at, 0, updated);
  return list;
}

/** Filter der Seitenleiste: Teilstring im Titel, ohne Groß/Klein; leerer Filter passt immer. */
function matchesFilter(title, filter) {
  const f = String(filter || "").trim().toLocaleLowerCase("de");
  return !f || String(title || "").toLocaleLowerCase("de").includes(f);
}

/**
 * Suchfeld der Seitenleiste: filtert bei jeder Eingabe neu. Das x leert mit
 * einem Tipp (iOS zeigt bei type=search keins) und lässt den Fokus im Feld.
 * Escape leert zuerst die Suche, erst das nächste schließt die Schublade.
 */
function bindConversationFilter(filter, clear, render) {
  const clearFilter = () => {
    filter.value = "";
    clear.hidden = true;
    render();
    filter.focus();
  };
  filter.addEventListener("input", () => {
    clear.hidden = filter.value === "";
    render();
  });
  clear.addEventListener("click", clearFilter);
  filter.addEventListener("keydown", event => {
    if (event.key !== "Escape" || filter.value === "") return;
    event.preventDefault();
    if (typeof event.stopPropagation === "function") event.stopPropagation();
    clearFilter();
  });
}

/**
 * Einzige Stelle, an der HTML in die Seite kommt: das vom Server gerenderte
 * und bereinigte message.html von Antworten und Meldungen. Ohne es der Text.
 */
function setServerHtml(body, message) {
  if (typeof message.html === "string") {
    body.innerHTML = message.html;
    addCodeCopyButtons(body);
  } else {
    body.textContent = String(message.text ?? "");
  }
}

// ---------------------------------------------------------------------------
// Meldungen und Dateien (Issue #47, Entscheidung 0006)
// ---------------------------------------------------------------------------

/** Anzeigenamen der Absender; unbekannte Kennungen erscheinen, wie sie sind */
const NOTICE_SOURCES = {
  pipeline: "Pipeline",
  // Hintergrund-Jobs (docs/hintergrund-jobs.md); ohne Telegram auch in Web-Gesprächen (Issue #227)
  job: "Job",
  briefing: "Briefing",
  checkin: "Check-in",
  watchdog: "Watchdog",
  watcher: "Watcher",
  datei: "Datei",
  befehl: "Befehl",
  ziel: "Ziel",
  // Rückfragen aus dem Register (Issue #115, source wie CHOICE_SOURCES in src/lib/telegram-choices.ts)
  freigabe: "Freigabe",
  review: "Vorschlag",
  topic: "Topic",
  // Erinnerung an offene Fäden (Issue #292)
  faeden: "Fäden",
  // Auswahl bei mehrdeutigen Merk-Tags (Issue #316)
  gedaechtnis: "Gedächtnis",
  // Erinnerungen aus [REMIND:] (Issue #322)
  erinnerung: "Erinnerung",
  // Rückfragen des Modells (Issue #335)
  rueckfrage: "Rückfrage",
  // Telefonanrufe: Zusammenfassung und Auftrag (Issue #366)
  anruf: "Anruf",
  // Sprachagenten: Testlauf und Löschen (Issue #492)
  sprachagent: "Sprachagent",
  // Bot-interne Meldungen ohne Telegram (Issue #227): Neustart, Credit-Guard
  system: "System",
  // Meldung nach dem Telefonat (Issue #259): was gemerkt wurde
  telefonhoerer: "Telefonhörer",
};

/**
 * Steuerbefehle, die auch während einer Antwort und während Rückfragen
 * ([INVOKE:]) rausgehen: /stop bzw. /abbruch allein (Issue #74), dazu
 * /goal pause und /goal stop samt Aliasen (Issue #76, wie goalUnscoped im Register)
 * sowie Anzeige, Automatik und Prüfen von /motor (Issues #666, #668).
 */
function isUrgentCommand(text) {
  const value = String(text || "").trim().normalize("NFC");
  return /^\/(stop|abbruch)(@\S+)?$/i.test(value) || /^\/goal(@\S+)?\s+(pause|stop|cancel|done|abbrechen)$/i.test(value)
    || /^\/(motor|engine)(@\S+)?(?:\s+(?:werkzeuge|pruefen|prüfen|auto(?:\s+\S+(?:\s+\S+)*)?))?$/i.test(value);
}

// ---------------------------------------------------------------------------
// Befehlsliste beim Tippen von / (Issue #77)
// ---------------------------------------------------------------------------

/**
 * Befehle, die nur die Oberfläche kennt und nie zum Server gehen
 * (Entscheidung 0013): /b64 macht aus Base64-Code ein Bild (Issue #73).
 * Form wie die Einträge aus GET /api/commands.
 */
const LOCAL_COMMANDS = [
  { name: "b64", aliases: [], description: "Bild aus Base64-Code anhängen (für Geräte ohne Bild-Upload)", args: "required", argsHint: "<code>" },
];

/**
 * Einträge aus GET /api/commands in eine feste Form bringen: Name ohne
 * Schrägstrich, klein; unbrauchbare Einträge fallen weg.
 */
function normalizeCommands(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const c of list) {
    if (!c || typeof c.name !== "string") continue;
    const name = c.name.trim().replace(/^\//, "").toLowerCase();
    if (!/^[a-z0-9_-]+$/.test(name)) continue;
    const aliases = Array.isArray(c.aliases)
      ? c.aliases.filter(a => typeof a === "string").map(a => a.trim().replace(/^\//, "").toLowerCase()).filter(Boolean)
      : [];
    out.push({
      name,
      aliases,
      description: typeof c.description === "string" ? c.description : "",
      args: c.args === "optional" || c.args === "required" ? c.args : "none",
      argsHint: typeof c.argsHint === "string" ? c.argsHint : "",
    });
  }
  return out;
}

/** Tippt jemand „/bo" (Schrägstrich am Anfang, noch ohne Leerzeichen): „bo"; sonst null. */
function commandQuery(value) {
  const m = /^\/([^\s/]*)$/.exec(String(value || ""));
  return m ? m[1].toLowerCase() : null;
}

/** Befehle, deren Name oder Alias mit der Eingabe beginnt; Treffer im Namen zuerst, sonst alphabetisch. */
function filterCommands(commands, query) {
  const q = String(query || "").toLowerCase();
  const byName = [];
  const byAlias = [];
  for (const c of commands) {
    if (c.name.startsWith(q)) byName.push(c);
    else if (c.aliases.some(a => a.startsWith(q))) byAlias.push(c);
  }
  const order = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  return byName.sort(order).concat(byAlias.sort(order));
}

/** Was nach der Auswahl im Feld steht: mit Argumenten ein Leerzeichen dahinter. */
function commandFill(command) {
  return "/" + command.name + (command.args === "none" ? "" : " ");
}

const FILE_ID_PATTERN =/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** Vorschau nur für diese Bildtypen (wie die Server-Route mit ?inline=1) */
const PREVIEW_TYPES = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif" };
/** Zum Abspielen im Chat, wie MEDIA_TYPES in src/web/files.ts */
const MEDIA_TAGS = {
  mp3: "audio", m4a: "audio", wav: "audio", ogg: "audio", oga: "audio", opus: "audio", flac: "audio",
  mp4: "video", m4v: "video", mov: "video", webm: "video",
};

/** Absender als Text: bekannte deutsch, unbekannte roh, ohne Angabe „Meldung". */
function noticeSourceLabel(source) {
  const raw = typeof source === "string" ? source.trim() : "";
  if (!raw) return "Meldung";
  return Object.prototype.hasOwnProperty.call(NOTICE_SOURCES, raw) ? NOTICE_SOURCES[raw] : raw;
}

/** Uhrzeit „09:41" in der Zeitzone des Browsers; leer bei ungültigem Zeitpunkt. */
function clockTime(value) {
  const time = parseTime(value);
  if (!Number.isFinite(time)) return "";
  const d = new Date(time);
  return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
}

const WEEKDAYS = ["Sonntag", "Montag", "Dienstag", "Mittwoch", "Donnerstag", "Freitag", "Samstag"];
const MONTHS = ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"];

/**
 * Zeitstempel einer Nachricht (Issue #186) relativ zu now, in der Zeitzone
 * des Browsers: short ist „21:08" (heute), „gestern 21:08", „26.09. 21:08"
 * (dieses Jahr) oder „26.09.2025 21:08"; full das ausgeschriebene Datum für
 * Tooltip und Screenreader, „Samstag, 26. September 2026, 21:08 Uhr".
 * Verglichen werden Kalendertage, nicht 24 Stunden (Sommerzeit, Jahreswechsel).
 * null bei fehlendem oder ungültigem Zeitpunkt.
 */
function messageTime(value, now) {
  const clock = clockTime(value);
  if (!clock) return null;
  const date = new Date(parseTime(value));
  const today = new Date(typeof now === "number" ? now : Date.now());
  const startOfDay = offset => new Date(today.getFullYear(), today.getMonth(), today.getDate() + offset).getTime();
  const time = date.getTime();
  const two = n => String(n).padStart(2, "0");
  const day = two(date.getDate()) + "." + two(date.getMonth() + 1) + ".";
  let short;
  if (time >= startOfDay(0) && time < startOfDay(1)) short = clock;
  else if (time >= startOfDay(-1) && time < startOfDay(0)) short = "gestern " + clock;
  else if (date.getFullYear() === today.getFullYear()) short = day + " " + clock;
  else short = day + date.getFullYear() + " " + clock;
  const full = WEEKDAYS[date.getDay()] + ", " + date.getDate() + ". " + MONTHS[date.getMonth()] + " " + date.getFullYear() + ", " + clock + " Uhr";
  return { short, full };
}

/** Kalendertag in der Zeitzone des Browsers, z.B. "2026-8-26" (Monat ab 0) */
function localDay(ms) {
  const d = new Date(ms);
  return d.getFullYear() + "-" + d.getMonth() + "-" + d.getDate();
}

/** Millisekunden bis kurz nach der nächsten lokalen Mitternacht */
function msUntilNextDay(now) {
  const d = new Date(now);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime() - now + 1000;
}

/**
 * <time> für eine Nachricht: sichtbar die kurze Form (für Screenreader
 * verborgen), dazu das volle Datum als title und als unsichtbarer Text, den
 * Screenreader vorlesen. Nur über textContent. null ohne gültigen Zeitpunkt.
 */
function messageTimeElement(value, className, now) {
  const label = messageTime(value, now);
  if (!label) return null;
  const at = document.createElement("time");
  at.className = className;
  at.setAttribute("datetime", String(value));
  at.setAttribute("title", label.full);
  const shown = document.createElement("span");
  shown.setAttribute("aria-hidden", "true");
  shown.textContent = label.short;
  at.appendChild(shown);
  const spoken = document.createElement("span");
  spoken.className = "visually-hidden";
  spoken.textContent = label.full;
  at.appendChild(spoken);
  return at;
}

/** Dateigröße kurz auf Deutsch: „850 Bytes", „12,3 KB", „4,2 MB". */
function formatFileSize(bytes) {
  if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes < 0) return "";
  if (bytes < 1024) return bytes + (bytes === 1 ? " Byte" : " Bytes");
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  const text = value >= 100 ? String(Math.round(value)) : value.toFixed(1).replace(".", ",").replace(/,0$/, "");
  return text + " " + units[unit];
}

/** Bildtyp für die Vorschau, wenn Name und Typ zusammenpassen; sonst null. */
function previewType(file) {
  const match = /\.([a-z0-9]+)$/i.exec(String(file.name || ""));
  const type = match ? PREVIEW_TYPES[match[1].toLowerCase()] : undefined;
  return type && file.mime === type ? type : null;
}

/** "audio" oder "video", wenn Endung und festgehaltener Typ zusammenpassen, sonst null */
function mediaTag(file) {
  const match = /\.([a-z0-9]+)$/i.exec(String(file.name || ""));
  const tag = match ? MEDIA_TAGS[match[1].toLowerCase()] : undefined;
  return tag && String(file.mime || "").split("/")[0] === tag ? tag : null;
}

function isHtmlFile(file) {
  return /\.html?$/i.test(String(file.name || "")) && file.mime === "text/html";
}

/** PDF, wenn Endung und festgehaltener Typ passen; die ersten Bytes prüft der Server (Issue #1013) */
function isPdfFile(file) {
  return /\.pdf$/i.test(String(file.name || "")) && file.mime === "application/pdf";
}

/** Blatt mit Eselsohr, gezeichnet wie die übrigen Icons */
function fileIcon() {
  if (typeof document.createElementNS !== "function") return null;
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const sheet = document.createElementNS(ns, "path");
  sheet.setAttribute("d", "M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z");
  svg.appendChild(sheet);
  const fold = document.createElementNS(ns, "path");
  fold.setAttribute("d", "M14 3v5h5");
  svg.appendChild(fold);
  return svg;
}

/**
 * Installierte App auf iPhone oder iPad (Home-Bildschirm), erkannt wie am
 * Telefonhörer (callIosApp in call.js). Dort gibt es weder Browserleiste noch
 * Download-Verwaltung: Ein Link auf eine Datei oder in einen eigenen Tab
 * ersetzt die einzige Ansicht, und nichts führt zurück (Issue #708, im
 * Simulator mit iOS 26.4 nachgestellt). Überall sonst bleiben die Links.
 */
function isIosApp() {
  return typeof callIosApp === "function" && typeof window !== "undefined" && callIosApp(window);
}

// ---------------------------------------------------------------------------
// Betrachter (Issue #708): Bild oder HTML-Datei groß, als Überlagerung der Seite
// ---------------------------------------------------------------------------

/** Der eine Betrachter der Seite, angelegt beim ersten Öffnen */
let fileViewer = null;

function createFileViewer() {
  const dialog = document.createElement("dialog");
  dialog.className = "viewer";
  const bar = document.createElement("div");
  bar.className = "viewer-bar";
  const title = document.createElement("span");
  title.className = "viewer-title";
  // Vergrößern (Issue #1016): nur bei Bildern, auch ohne Gesten bedienbar
  const zoom = document.createElement("button");
  zoom.setAttribute("type", "button");
  zoom.className = "viewer-zoom";
  zoom.hidden = true;
  // Schließen steht vor dem Inhalt und hat autofocus: showModal gibt ihm den Fokus
  const close = document.createElement("button");
  close.setAttribute("type", "button");
  close.className = "viewer-close";
  close.setAttribute("aria-label", "Schließen");
  close.setAttribute("autofocus", "");
  const icon = pathIcon(["M6 6l12 12M18 6L6 18"]);
  if (icon) close.appendChild(icon);
  bar.appendChild(title);
  bar.appendChild(zoom);
  bar.appendChild(close);
  const stage = document.createElement("div");
  stage.className = "viewer-stage";
  dialog.appendChild(bar);
  dialog.appendChild(stage);
  const viewer = { dialog, title, stage, zoom, opener: null, scale: null, pinch: null, gesture: null, drag: null };
  close.addEventListener("click", () => dialog.close());
  zoom.addEventListener("click", () => {
    const box = stage.getBoundingClientRect();
    toggleViewerZoom(viewer, box.left + box.width / 2, box.top + box.height / 2);
  });
  // Tipp neben das Bild; Escape schließt ein <dialog> von selbst
  dialog.addEventListener("click", event => {
    if (viewer.drag && viewer.drag.moved) return;
    if (event.target === dialog || event.target === stage) dialog.close();
  });
  bindViewerGestures(viewer);
  dialog.addEventListener("close", () => {
    // Das Ereignis kommt nach Escape verspätet: Ist schon wieder geöffnet, gehört der Inhalt dem neuen Bild
    if (dialog.open) return;
    // Inhalt weg: eine HTML-Datei läuft im Hintergrund nicht weiter
    stage.replaceChildren();
    resetViewerZoom(viewer);
    const opener = viewer.opener;
    viewer.opener = null;
    // iOS gibt einem angetippten Knopf keinen Fokus, also ausdrücklich zurück
    if (opener && opener.isConnected !== false && typeof opener.focus === "function") opener.focus();
  });
  document.body.appendChild(dialog);
  return viewer;
}

/**
 * Öffnet den Betrachter. kind "image": ein Bild der erlaubten Typen (Adresse
 * mit ?inline=1; die CSP erlaubt für Bilder kein blob:). kind "page": eine
 * HTML-Datei aus einer Meldung im iframe; der Server liefert sie mit eigener
 * Sandbox ohne Ursprung (SANDBOXED_HTML_CSP in src/web/files.ts), das Attribut
 * sandbox hier erlaubt dazu weder Downloads noch den Wechsel der äußeren Seite.
 */
function openViewer(kind, src, name, opener) {
  if (!fileViewer) fileViewer = createFileViewer();
  const { dialog, title, stage, zoom } = fileViewer;
  if (typeof dialog.showModal !== "function" || dialog.open) return;
  const content = document.createElement(kind === "page" ? "iframe" : "img");
  if (kind === "page") {
    content.className = "viewer-page";
    content.setAttribute("sandbox", "allow-scripts allow-popups allow-popups-to-escape-sandbox");
    content.setAttribute("referrerpolicy", "no-referrer");
    content.setAttribute("title", name);
  } else {
    content.className = "viewer-image";
    content.setAttribute("alt", name);
    content.setAttribute("draggable", "false");
    content.addEventListener("click", event => {
      // Ende eines Ziehens mit der Maus ist kein Tipp
      if (fileViewer.drag && fileViewer.drag.moved) return;
      toggleViewerZoom(fileViewer, event.clientX, event.clientY);
    });
  }
  content.setAttribute("src", src);
  stage.replaceChildren(content);
  resetViewerZoom(fileViewer);
  zoom.hidden = kind === "page";
  title.textContent = name;
  dialog.setAttribute("aria-label", name);
  fileViewer.opener = opener;
  dialog.showModal();
}

// ---------------------------------------------------------------------------
// Vergrößern im Betrachter (Issue #1016). Der Browser zoomt hier nicht selbst
// (touch-action: pan-x pan-y an der Bühne): In der installierten App auf dem
// iPhone würde er die ganze Seite samt „Schließen“ vergrößern. Stattdessen
// wächst das Bild in einer scrollbaren Bühne, verschoben wird mit einem
// Finger (Scrollen), vergrößert mit zwei Fingern, Tipp aufs Bild, dem Knopf
// in der Kopfzeile, Strg/Cmd + Mausrad bzw. Trackpad. scale zählt in
// Bildpunkten pro CSS-Pixel; null heißt eingepasst wie bisher.
// ---------------------------------------------------------------------------

/** Das geladene Bild im Betrachter, sonst null */
function viewerImage(viewer) {
  const img = viewer.stage.children ? viewer.stage.children[0] : null;
  return img && img.className === "viewer-image" && img.naturalWidth > 0 && img.naturalHeight > 0 ? img : null;
}

/** Maßstab, mit dem das Bild eingepasst in die Bühne passt (höchstens 1) */
function viewerFitScale(viewer, img) {
  const stage = viewer.stage;
  const style = typeof getComputedStyle === "function" ? getComputedStyle(stage) : null;
  const padX = style ? (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0) : 0;
  const padY = style ? (parseFloat(style.paddingTop) || 0) + (parseFloat(style.paddingBottom) || 0) : 0;
  const width = Math.max(1, stage.clientWidth - padX);
  const height = Math.max(1, stage.clientHeight - padY);
  return Math.min(1, width / img.naturalWidth, height / img.naturalHeight);
}

/** Grenzen: eingepasst bis zum Vierfachen davon, mindestens doppelte Bildgröße */
function viewerZoomLimits(viewer, img) {
  const fit = viewerFitScale(viewer, img);
  return { fit, max: Math.max(2, fit * 4) };
}

function resetViewerZoom(viewer) {
  viewer.scale = null;
  viewer.pinch = null;
  viewer.gesture = null;
  viewer.drag = null;
  viewer.stage.removeAttribute("data-zoomed");
  const img = viewer.stage.children ? viewer.stage.children[0] : null;
  if (img && img.style) img.style.width = "";
  setViewerZoomButton(viewer, false);
}

function setViewerZoomButton(viewer, zoomed) {
  const button = viewer.zoom;
  button.setAttribute("aria-label", zoomed ? "Einpassen" : "Vergrößern");
  button.setAttribute("aria-pressed", zoomed ? "true" : "false");
  const icon = pathIcon(zoomed ? VIEWER_ZOOM_OUT_ICON : VIEWER_ZOOM_IN_ICON);
  button.replaceChildren(...(icon ? [icon] : []));
}

const VIEWER_ZOOM_IN_ICON = ["M10.5 4a6.5 6.5 0 1 0 0 13a6.5 6.5 0 1 0 0-13z", "M20 20l-4.9-4.9", "M10.5 7.5v6M7.5 10.5h6"];
const VIEWER_ZOOM_OUT_ICON = ["M10.5 4a6.5 6.5 0 1 0 0 13a6.5 6.5 0 1 0 0-13z", "M20 20l-4.9-4.9", "M7.5 10.5h6"];

/**
 * Setzt den Maßstab und hält dabei den Bildpunkt unter (x, y) an seiner
 * Stelle. Bis knapp über eingepasst zählt als eingepasst.
 */
function zoomViewer(viewer, scale, x, y) {
  const img = viewerImage(viewer);
  if (!img) return;
  const { fit, max } = viewerZoomLimits(viewer, img);
  const next = Math.min(max, Math.max(fit, scale));
  if (next <= fit * 1.02) {
    resetViewerZoom(viewer);
    return;
  }
  const before = img.getBoundingClientRect();
  const fx = before.width > 0 ? (x - before.left) / before.width : 0.5;
  const fy = before.height > 0 ? (y - before.top) / before.height : 0.5;
  viewer.stage.setAttribute("data-zoomed", "");
  img.style.width = Math.round(img.naturalWidth * next) + "px";
  viewer.scale = next;
  setViewerZoomButton(viewer, true);
  const after = img.getBoundingClientRect();
  viewer.stage.scrollLeft += after.left + Math.min(1, Math.max(0, fx)) * after.width - x;
  viewer.stage.scrollTop += after.top + Math.min(1, Math.max(0, fy)) * after.height - y;
}

/** Tipp oder Knopf: eingepasst ↔ Originalgröße (mindestens doppelt so groß) */
function toggleViewerZoom(viewer, x, y) {
  const img = viewerImage(viewer);
  if (!img) return;
  if (viewer.scale !== null) {
    resetViewerZoom(viewer);
    return;
  }
  const { fit } = viewerZoomLimits(viewer, img);
  zoomViewer(viewer, Math.max(1, fit * 2), x, y);
}

function touchDistance(touches) {
  return Math.hypot(touches[0].clientX - touches[1].clientX, touches[0].clientY - touches[1].clientY);
}

/** Zwei Finger, Mausrad mit Strg/Cmd, Trackpad in Safari und Ziehen mit der Maus */
function bindViewerGestures(viewer) {
  const { stage, dialog } = viewer;
  const current = img => viewer.scale ?? viewerZoomLimits(viewer, img).fit;
  stage.addEventListener("touchstart", event => {
    const img = viewerImage(viewer);
    if (!img || event.touches.length !== 2) return;
    event.preventDefault();
    viewer.pinch = { distance: Math.max(1, touchDistance(event.touches)), scale: current(img) };
  }, { passive: false });
  stage.addEventListener("touchmove", event => {
    if (!viewer.pinch || event.touches.length !== 2) return;
    event.preventDefault();
    const [a, b] = [event.touches[0], event.touches[1]];
    zoomViewer(viewer, viewer.pinch.scale * touchDistance(event.touches) / viewer.pinch.distance, (a.clientX + b.clientX) / 2, (a.clientY + b.clientY) / 2);
  }, { passive: false });
  const endPinch = event => {
    if (event.touches.length < 2) viewer.pinch = null;
  };
  stage.addEventListener("touchend", endPinch);
  stage.addEventListener("touchcancel", endPinch);
  stage.addEventListener("wheel", event => {
    const img = viewerImage(viewer);
    if (!img || !(event.ctrlKey || event.metaKey)) return;
    event.preventDefault();
    zoomViewer(viewer, current(img) * Math.exp(-event.deltaY / 100), event.clientX, event.clientY);
  }, { passive: false });
  // Safari: Trackpad am Mac meldet gesture*; auf iPhone und iPad zählen die Touch-Ereignisse oben
  const touch = typeof window !== "undefined" && "ontouchstart" in window;
  dialog.addEventListener("gesturestart", event => {
    event.preventDefault();
    const img = viewerImage(viewer);
    viewer.gesture = !touch && img ? current(img) : null;
  });
  dialog.addEventListener("gesturechange", event => {
    event.preventDefault();
    if (viewer.gesture !== null) zoomViewer(viewer, viewer.gesture * event.scale, event.clientX, event.clientY);
  });
  dialog.addEventListener("gestureend", event => {
    event.preventDefault();
    viewer.gesture = null;
  });
  // Maus: vergrößertes Bild ziehen; wer zieht, tippt nicht
  stage.addEventListener("pointerdown", event => {
    if (event.pointerType !== "mouse" || event.button !== 0 || viewer.scale === null) return;
    viewer.drag = { x: event.clientX, y: event.clientY, left: stage.scrollLeft, top: stage.scrollTop, moved: false };
  });
  stage.addEventListener("pointermove", event => {
    const drag = viewer.drag;
    if (!drag || event.pointerType !== "mouse") return;
    if (!(event.buttons & 1)) {
      viewer.drag = null;
      return;
    }
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    if (!drag.moved && Math.hypot(dx, dy) < 4) return;
    drag.moved = true;
    stage.scrollLeft = drag.left - dx;
    stage.scrollTop = drag.top - dy;
  });
  stage.addEventListener("pointerup", () => {
    // Das click nach dem Loslassen sieht noch moved; danach ist das Ziehen vorbei
    const drag = viewer.drag;
    if (drag) setTimeout(() => { if (viewer.drag === drag) viewer.drag = null; }, 0);
  });
}

const FILE_SAVE_TEXT = {
  idle: "Herunterladen",
  loading: "Lädt …",
  ready: "Sichern oder teilen",
  readyNote: "Geladen. Noch einmal tippen, dann öffnet sich der Dialog zum Sichern.",
  offline: "Server nicht erreichbar. Bitte noch einmal versuchen.",
  session: "Nicht mehr angemeldet. Die App neu öffnen und anmelden.",
  missing: "Die Datei gibt es nicht mehr.",
  failed: "Die Datei ließ sich nicht laden. Bitte noch einmal versuchen.",
  shareFailed: "Sichern hat nicht geklappt. Bitte noch einmal versuchen.",
  noShare: "Sichern geht in der installierten App nicht. Die Seite in Safari öffnen und die Datei dort herunterladen.",
};

/** Typ für das Teilen: der festgehaltene, wenn er wie ein MIME-Typ aussieht (der Download selbst kommt immer als octet-stream) */
function shareType(mime) {
  return typeof mime === "string" && /^[a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*$/i.test(mime) ? mime : "application/octet-stream";
}

/** Nimmt der Teilen-Dialog des Systems eine Datei mit diesem Namen und Typ? Wirft nie. */
function canShareFile(name, type) {
  try {
    const nav = window.navigator;
    if (!nav || typeof nav.share !== "function" || typeof nav.canShare !== "function") return false;
    return nav.canShare({ files: [new File([], name, { type })] }) === true;
  } catch {
    return false;
  }
}

/**
 * „Herunterladen" in der installierten App auf dem iPhone (Issue #708): kein
 * Link, sondern ein Knopf. Er lädt die Datei über dieselbe Route (dort bleiben
 * alle Zugriffsprüfungen) und gibt sie an den Teilen-Dialog des Systems („In
 * Dateien sichern", „Bild sichern"), der sich von selbst wieder schließt.
 * Verfällt die Nutzergeste während des Ladens (NotAllowedError), bleibt die
 * Datei geladen und der nächste Tipp öffnet den Dialog. note: Zeile unter der
 * Karte für Hinweise und Fehler.
 */
function fileSaveButton(href, name, mime, note) {
  const type = shareType(mime);
  const button = document.createElement("button");
  button.setAttribute("type", "button");
  button.className = "quiet-button file-download";
  /** Geladene Datei; bleibt für den nächsten Tipp */
  let loaded = null;
  /** Ein Tipp wird gerade bearbeitet (Laden oder offener Dialog): kein zweiter daneben */
  let running = false;
  /** Die Datei lädt gerade */
  let busy = false;
  /** Datei geladen, Geste verfallen: Der nächste Tipp öffnet den Dialog */
  let waiting = false;
  function paint() {
    button.textContent = busy ? FILE_SAVE_TEXT.loading : waiting ? FILE_SAVE_TEXT.ready : FILE_SAVE_TEXT.idle;
    button.setAttribute("aria-label", name + (busy ? " wird geladen" : waiting ? " sichern oder teilen" : " herunterladen"));
    if (busy) {
      button.setAttribute("aria-busy", "true");
      button.setAttribute("aria-disabled", "true");
    } else {
      button.removeAttribute("aria-busy");
      button.removeAttribute("aria-disabled");
    }
  }
  function say(text, error) {
    note.textContent = text;
    note.className = error ? "file-note file-note-error" : "file-note";
    note.hidden = !text;
  }
  /** Lädt die Datei; wirft mit dem Text für die Zeile unter der Karte */
  async function load() {
    let res;
    try {
      res = await fetch(href, { credentials: "same-origin" });
    } catch {
      throw new Error(FILE_SAVE_TEXT.offline);
    }
    if (res.status === 401) throw new Error(FILE_SAVE_TEXT.session);
    if (res.status === 404) throw new Error(FILE_SAVE_TEXT.missing);
    if (!res.ok) throw new Error(FILE_SAVE_TEXT.failed);
    try {
      return new File([await res.blob()], name, { type });
    } catch {
      throw new Error(FILE_SAVE_TEXT.offline);
    }
  }
  async function save() {
    if (!canShareFile(name, type)) {
      say(FILE_SAVE_TEXT.noShare, true);
      return;
    }
    // Schon geladen: Der Tipp selbst ist die Geste, ein zweites Verfallen gibt es nicht
    const direct = !!loaded;
    running = true;
    waiting = false;
    busy = !direct;
    paint();
    try {
      if (!loaded) loaded = await load();
    } catch (e) {
      say(e.message, true);
    }
    busy = false;
    paint();
    if (loaded) {
      try {
        await window.navigator.share({ files: [loaded] });
      } catch (e) {
        const kind = e && e.name;
        if (kind === "NotAllowedError" && !direct) {
          waiting = true;
          say(FILE_SAVE_TEXT.readyNote, false);
        } else if (kind !== "AbortError") {
          // Abbruch im Dialog ist keine Meldung wert
          say(FILE_SAVE_TEXT.shareFailed, true);
        }
      }
    }
    running = false;
    paint();
  }
  button.addEventListener("click", () => {
    if (running) return;
    say("", false);
    save();
  });
  paint();
  return button;
}

/**
 * Karte einer Datei: Name, Größe und „Herunterladen" (Link auf
 * /api/files/<id>, der Server liefert immer als Anhang). Bilder der
 * erlaubten Typen zusätzlich als Vorschau darüber. null bei ungültiger id.
 */
function fileCard(file) {
  if (!file || typeof file !== "object" || typeof file.id !== "string" || !FILE_ID_PATTERN.test(file.id)) return null;
  if (file.expired === true) return fileCardElement(file, null, null);
  const href = "/api/files/" + encodeURIComponent(file.id);
  const inlineHref = href + "?inline=1";
  const tag = mediaTag(file);
  if (tag) {
    const player = document.createElement(tag);
    player.className = "file-media";
    player.setAttribute("controls", "");
    player.setAttribute("preload", tag === "video" ? "metadata" : "none");
    player.setAttribute("src", inlineHref);
    player.setAttribute("aria-label", String(file.name) + " abspielen");
    return fileCardElement(file, href, null, [], player);
  }
  if (isHtmlFile(file)) {
    // Auch die native Hülle behält HTML im Betrachter; Downloads übernimmt sie selbst (#642).
    const trapped = isIosApp() || (typeof isIosShell === "function" && isIosShell(window));
    const open = document.createElement(trapped ? "button" : "a");
    open.className = "quiet-button file-open";
    if (trapped) {
      open.setAttribute("type", "button");
      open.addEventListener("click", () => openViewer("page", inlineHref, String(file.name), open));
    } else {
      open.setAttribute("href", inlineHref);
      open.setAttribute("target", "_blank");
      open.setAttribute("rel", "noopener");
    }
    open.setAttribute("aria-label", String(file.name) + " öffnen");
    open.textContent = "Öffnen";
    return fileCardElement(file, href, null, [open]);
  }
  // PDF (Issue #1013): eigener Tab mit dem eingebauten Betrachter, kein iframe
  // (iOS zeigt dort nur die erste Seite). Die native Hülle öffnet einen Link
  // mit target=_blank auf die eigene Adresse als Blatt mit „Fertig“. In der
  // installierten Web-App ersetzt der Tab dagegen die App ohne Rückweg (iOS
  // 27.1 im Simulator): dort bleibt es bei „Herunterladen“ mit Teilen-Dialog.
  if (isPdfFile(file) && !isIosApp()) {
    const open = document.createElement("a");
    open.className = "quiet-button file-open";
    open.setAttribute("href", inlineHref);
    open.setAttribute("target", "_blank");
    open.setAttribute("rel", "noopener");
    open.setAttribute("aria-label", String(file.name) + " öffnen");
    open.textContent = "Öffnen";
    return fileCardElement(file, href, null, [open]);
  }
  if (previewType(file)) {
    // Bild (Issue #1016): „Öffnen“ neben „Herunterladen“. Die native Hülle zeigt
    // einen Link mit target=_blank auf die eigene Adresse als Blatt mit
    // „Fertig“, dort vergrößert iOS selbst. Sonst der Betrachter, der
    // vergrößern kann: gleich in Browser und installierter Web-App, in der ein
    // Tab die App ohne Rückweg ersetzen würde.
    const shell = typeof isIosShell === "function" && isIosShell(window);
    const open = document.createElement(shell ? "a" : "button");
    open.className = "quiet-button file-open";
    if (shell) {
      open.setAttribute("href", inlineHref);
      open.setAttribute("target", "_blank");
      open.setAttribute("rel", "noopener");
    } else {
      open.setAttribute("type", "button");
      open.addEventListener("click", () => openViewer("image", inlineHref, String(file.name), open));
    }
    open.setAttribute("aria-label", String(file.name) + " öffnen");
    open.textContent = "Öffnen";
    return fileCardElement(file, href, inlineHref, [open]);
  }
  return fileCardElement(file, href, null);
}

/**
 * Karte mit Name, Größe, Herunterladen und, wenn previewHref gesetzt ist, der
 * Vorschau darüber (ein Knopf, der das Bild im Betrachter öffnet); extra:
 * weitere Elemente vor „Herunterladen"; player: Audio oder Video über der
 * Karte. In der installierten App auf dem iPhone ist „Herunterladen" ein
 * Knopf zum Sichern (fileSaveButton), sonst ein gewöhnlicher Download-Link.
 */
function fileCardElement(file, href, previewHref, extra, player) {
  const name = typeof file.name === "string" && file.name ? file.name : "Datei";
  const wrap = document.createElement("div");
  wrap.className = "file";
  if (previewHref) {
    const img = document.createElement("img");
    img.className = "file-preview";
    img.setAttribute("src", previewHref);
    img.setAttribute("alt", name);
    img.setAttribute("loading", "lazy");
    const zoom = document.createElement("button");
    zoom.setAttribute("type", "button");
    zoom.className = "file-zoom";
    zoom.setAttribute("aria-label", name + " groß ansehen");
    zoom.addEventListener("click", () => openViewer("image", previewHref, name, zoom));
    zoom.appendChild(img);
    wrap.appendChild(zoom);
  }
  if (player) wrap.appendChild(player);
  const card = document.createElement("div");
  card.className = "file-card";
  const icon = fileIcon();
  if (icon) card.appendChild(icon);
  const info = document.createElement("div");
  info.className = "file-info";
  const title = document.createElement("span");
  title.className = "file-name";
  title.textContent = name;
  info.appendChild(title);
  const size = formatFileSize(file.size);
  if (size) {
    const meta = document.createElement("span");
    meta.className = "file-size";
    meta.textContent = size;
    info.appendChild(meta);
  }
  if (file.expired === true) {
    const expired = document.createElement("span");
    expired.className = "file-size file-expired";
    expired.textContent = "Datei abgelaufen";
    info.appendChild(expired);
    card.appendChild(info);
    wrap.appendChild(card);
    return wrap;
  }
  card.appendChild(info);
  for (const node of extra || []) card.appendChild(node);
  if (isIosApp()) {
    const note = document.createElement("p");
    note.className = "file-note";
    note.setAttribute("role", "status");
    note.hidden = true;
    card.appendChild(fileSaveButton(href, name, file.mime, note));
    wrap.appendChild(card);
    wrap.appendChild(note);
    return wrap;
  }
  const link = document.createElement("a");
  link.className = "quiet-button file-download";
  link.setAttribute("href", href);
  link.setAttribute("download", name);
  link.setAttribute("aria-label", name + " herunterladen");
  link.textContent = "Herunterladen";
  card.appendChild(link);
  wrap.appendChild(card);
  return wrap;
}

// ---------------------------------------------------------------------------
// Anhänge im Web-Chat (Issue #73, Entscheidung 0012)
// ---------------------------------------------------------------------------

const MB = 1048576;
/** Wie MAX_ATTACHMENTS und MEDIA_LIMITS auf dem Server (src/web/attachments.ts, media-check.ts) */
const MAX_ATTACHMENTS = 5;
const ATTACHMENT_LIMITS = { image: 20 * MB, document: 20 * MB, audio: 25 * MB, video: 95 * MB };
const ATTACHMENT_KIND_LABEL = { image: "Bild", document: "Dokument", audio: "Sprachdatei", video: "Video" };
const NAMED_DOCUMENT_EXTENSIONS = ["docx", "xlsx", "pptx", "csv", "txt"];
const IMAGE_EXTENSIONS = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp" };
const AUDIO_EXTENSIONS = ["ogg", "oga", "opus", "m4a", "wav", "mp3", "mpeg"];
/** MP4 und WebM ohne Typ zählen als Video (höhere Grenze); ob es Ton ist, erkennt der Server an den Bytes */
const VIDEO_EXTENSIONS = ["mp4", "m4v", "mov", "webm", "mkv"];
/**
 * Lokale Vorschau vor dem Hochladen als data:-URL (die CSP erlaubt für
 * Bilder nur 'self' und data:, kein blob:). Bis zu dieser Größe die Bytes
 * selbst, darüber (bis 20 MB) ein verkleinertes Bild aus einem canvas.
 */
const LOCAL_PREVIEW_MAX_BYTES = 8 * MB;
/** Längste Seite der verkleinerten Vorschau in Pixeln (Chip 2.5rem, doppelte Dichte reicht) */
const SCALED_PREVIEW_SIDE = 160;

const ATTACHMENT_TEXT = {
  noConversation: "Erst ein Gespräch öffnen, dann anhängen.",
  closed: "Dieses Topic ist geschlossen, Anhänge gehen erst nach „Wieder öffnen“.",
  tooMany: "Höchstens " + MAX_ATTACHMENTS + " Anhänge je Nachricht.",
  type: "Nur Bilder (PNG, JPEG, WebP, GIF), Dokumente (PDF, DOCX, XLSX, PPTX, CSV, TXT), Sprachdateien und Videos (MP4, MOV, WebM, MKV).",
  empty: "Die Datei ist leer.",
  retry: "Nicht alle Anhänge sind hochgeladen. Senden versucht es noch einmal, oder den Anhang entfernen.",
  withAnswer: "Eine Antwort auf eine Rückfrage nimmt keine Anhänge. Erst antworten, dann die Anhänge schicken.",
  offline: "Server nicht erreichbar.",
  sending: "Die Nachricht wird gerade gesendet. Weitere Anhänge bitte danach hinzufügen.",
};

/** Ausweg nur zu einem eingerichteten Kanal; behält den genaueren Servergrund. */
function attachmentTypeError(reason, telegramConfigured) {
  const text = String(reason || ATTACHMENT_TEXT.type).replace(/\s*Als PDF speichern(?: oder über Telegram schicken)?\.$/, "");
  return text + (telegramConfigured ? " Als PDF speichern oder über Telegram schicken." : " Als PDF speichern.");
}

/** Art aus Typ oder Endung; der Server prüft Inhalt und bei Office/Text die Endung. */
function attachmentKind(file) {
  const type = String((file && file.type) || "").toLowerCase();
  const match = /\.([a-z0-9]+)$/i.exec(String((file && file.name) || ""));
  const ext = match ? match[1].toLowerCase() : "";
  // Browser melden Office/CSV je nach System unterschiedlich, etwa CSV als
  // application/vnd.ms-excel. Ohne passende Endung kein neuer Dokumenttyp.
  if (NAMED_DOCUMENT_EXTENSIONS.includes(ext)) return "document";
  if (IMAGE_EXTENSIONS[type]) return "image";
  if (type === "application/pdf") return "document";
  if (type.startsWith("audio/")) return "audio";
  if (type.startsWith("video/")) return "video";
  if (!type || type === "application/octet-stream") {
    if (["png", "jpg", "jpeg", "gif", "webp"].includes(ext)) return "image";
    if (ext === "pdf") return "document";
    if (AUDIO_EXTENSIONS.includes(ext)) return "audio";
    if (VIDEO_EXTENSIONS.includes(ext)) return "video";
  }
  return null;
}

/** Hinweis bei zu großer Datei, wie mediaTooLargeText auf dem Server (src/web/media-check.ts) */
function attachmentTooLargeText(kind) {
  const limit = ATTACHMENT_KIND_LABEL[kind] + " ist zu groß (höchstens " + ATTACHMENT_LIMITS[kind] / MB + " MB).";
  return kind === "video" ? limit + " Kürzer aufnehmen oder als Link schicken." : limit;
}

/** Grund, warum eine Datei nicht angehängt wird; null, wenn sie passt. */
function attachmentProblem(file, kind, telegramConfigured = false) {
  if (!kind) return attachmentTypeError(ATTACHMENT_TEXT.type, telegramConfigured);
  const size = typeof file.size === "number" ? file.size : 0;
  if (size < 1) return ATTACHMENT_TEXT.empty;
  if (size > ATTACHMENT_LIMITS[kind]) return attachmentTooLargeText(kind);
  return null;
}

/** Bytes als Base64, in Stücken, damit große Bilder den Aufruf nicht sprengen */
function bytesToBase64(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

/** Bildtyp aus den ersten Bytes: PNG, JPEG, GIF, WebP; sonst null (wie detectMedia auf dem Server). */
function sniffImage(bytes) {
  const at = (i, list) => list.every((b, k) => bytes[i + k] === b);
  if (bytes.length >= 8 && at(0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (bytes.length >= 3 && at(0, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (bytes.length >= 6 && (at(0, [0x47, 0x49, 0x46, 0x38, 0x37, 0x61]) || at(0, [0x47, 0x49, 0x46, 0x38, 0x39, 0x61]))) return "image/gif";
  if (bytes.length >= 12 && at(0, [0x52, 0x49, 0x46, 0x46]) && at(8, [0x57, 0x45, 0x42, 0x50])) return "image/webp";
  return null;
}

/**
 * Adresse eines Anhangs im Verlauf: nur die gesprächsgebundene Route aus #72,
 * für Direktchat, Topics und (Issue #112) Web-Gespräche mit UUID, nichts anderes
 */
const ATTACHMENT_URL_PATTERN =
  /^\/api\/conversations\/(dm|topic-[1-9][0-9]{0,9}|[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\/attachments\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/**
 * Anhang einer eigenen Nachricht (POST-Antwort, Live-Ereignis, Verlauf):
 * Dateikarte mit Download, bei Bildern die Vorschau darüber. null, wenn die
 * Angaben nicht passen.
 */
function attachmentCard(a) {
  if (!a || typeof a !== "object" || typeof a.url !== "string" || !ATTACHMENT_URL_PATTERN.test(a.url)) return null;
  if (a.expired === true) return fileCardElement(a, null, null);
  const preview = typeof a.previewUrl === "string" && a.previewUrl === a.url + "?inline=1" ? a.previewUrl : null;
  // Sprachdateien in Web-Gesprächen zum Abspielen (Issue #112); Telegram-Gespräche bleiben bei der Karte
  const conversationId = a.url.split("/")[3];
  if (a.kind !== "audio" || !AUDIO_MIMES.includes(a.mime) || isTelegramId(conversationId)) return fileCardElement(a, a.url, preview);
  // Neuaufbau desselben Verlaufs: dieselbe Karte samt Player, eine laufende Wiedergabe behält ihren Pauseknopf
  const kept = historyPlayers.get(a.url);
  if (kept && kept.pass !== historyPass) {
    kept.pass = historyPass;
    return kept.card;
  }
  // Dieselbe Datei zweimal in einem Verlauf: die zweite nur als Karte
  if (kept) return fileCardElement(a, a.url, preview);
  const player = document.createElement("audio");
  player.setAttribute("preload", "none");
  player.hidden = true;
  const life = { pass: historyPass, disposed: false, card: null, dispose: null };
  life.card = fileCardElement(a, a.url, preview, [historyPlayButton(a, player, life), player]);
  historyPlayers.set(a.url, life);
  return life.card;
}

/**
 * Player im Verlauf je Anhang-Adresse (Issue #112). Ein Neuaufbau desselben
 * Verlaufs übernimmt sie, was danach nicht mehr im Verlauf steht, wird beendet:
 * Wiedergabe gestoppt, laufender Download verworfen, Objekt-URL freigegeben.
 */
const historyPlayers = new Map();
let historyPass = 0;

/** Vor dem Aufbau des Verlaufs: ab hier übernommene Player gehören zum neuen Stand */
function beginHistoryPlayers() {
  historyPass++;
}

/** Nach dem Aufbau: Player, die nicht übernommen wurden, beenden; ohne keep alle */
function releaseHistoryPlayers(keep) {
  for (const [url, life] of historyPlayers) {
    if (keep && life.pass === historyPass) continue;
    historyPlayers.delete(url);
    life.dispose();
  }
}

/** Sprachdateien, die der Server annimmt (MIMES in src/web/attachments.ts) */
const AUDIO_MIMES = ["audio/ogg", "audio/mp4", "audio/webm", "audio/wav", "audio/mpeg"];

/**
 * Abspielen/Pause für eine Sprachdatei im Verlauf. Die Datei kommt erst beim
 * ersten Antippen über dieselbe Route wie der Download (dort bleiben alle
 * Zugriffsprüfungen, der Server liefert immer als Anhang) und spielt dann als
 * Objekt-URL mit dem gespeicherten Typ; die CSP erlaubt media-src blob:.
 */
function historyPlayButton(a, player, life) {
  const name = typeof a.name === "string" && a.name ? a.name : "Sprachdatei";
  const button = document.createElement("button");
  button.setAttribute("type", "button");
  button.className = "icon-button attachment-play";
  let loading = null;
  let objectUrl = null;
  life.dispose = () => {
    life.disposed = true;
    if (typeof player.pause === "function" && player.paused === false) player.pause();
    player.removeAttribute("src");
    if (objectUrl && typeof window.URL.revokeObjectURL === "function") window.URL.revokeObjectURL(objectUrl);
    objectUrl = null;
  };
  function paint() {
    const playing = player.paused === false && !player.ended;
    button.setAttribute("aria-label", playing ? "Pause" : name + " abspielen");
    button.setAttribute("aria-pressed", playing ? "true" : "false");
    button.replaceChildren();
    const icon = pathIcon(playing ? ["M8 5v14M16 5v14"] : ["M8 5l11 7-11 7z"]);
    if (icon) button.appendChild(icon);
  }
  function load() {
    if (!loading) {
      loading = fetch(a.url, { credentials: "same-origin" })
        .then(res => {
          if (!res.ok) throw new Error("status " + res.status);
          return res.blob();
        })
        .then(blob => {
          // Inzwischen anderes Gespräch oder Nachricht weg: nichts mehr anlegen
          if (life.disposed) return;
          objectUrl = window.URL.createObjectURL(new Blob([blob], { type: a.mime }));
          player.setAttribute("src", objectUrl);
        })
        .catch(e => {
          loading = null;
          throw e;
        });
    }
    return loading;
  }
  player.addEventListener("play", paint);
  player.addEventListener("pause", paint);
  player.addEventListener("ended", paint);
  button.addEventListener("click", () => {
    if (player.paused === false && !player.ended) {
      player.pause();
      return;
    }
    button.disabled = true;
    load()
      .then(() => {
        // Ein verspäteter Download startet keine Wiedergabe ohne sichtbaren Knopf
        if (life.disposed) return;
        const started = typeof player.play === "function" ? player.play() : null;
        if (started && typeof started.catch === "function") started.catch(() => {});
      })
      .catch(() => {
        button.setAttribute("aria-label", name + " gerade nicht abspielbar, noch einmal versuchen");
      })
      .finally(() => {
        button.disabled = false;
      });
  });
  paint();
  return button;
}

const B64_TEXT = {
  empty: "Nach /b64 fehlt der Base64-Code. Nichts gesendet.",
  invalid: "Das ist kein gültiger Base64-Code. Nichts gesendet.",
  notImage: "Der Code ergibt kein Bild (PNG, JPEG, WebP oder GIF). Nichts gesendet.",
  tooLarge: "Bild ist zu groß (höchstens " + ATTACHMENT_LIMITS.image / MB + " MB). Nichts gesendet.",
};

/**
 * Base64-Code in einer Eingabe (Entscheidung 0012): nach /b64 am Anfang
 * oder als Text, der mit data:image/ beginnt. Gibt den Code zurück (auch
 * leer), sonst null.
 */
function base64Source(value) {
  const v = String(value || "").replace(/^\s+/, "");
  const command = /^\/b64(?=\s|$)/i.exec(v);
  if (command) return v.slice(command[0].length);
  return /^data:image\//i.test(v) ? v : null;
}

/**
 * Base64 zu Bild: mit oder ohne data:image/…;base64,-Anfang, Leerraum und
 * Zeilenumbrüche egal, auch URL-sicheres Alphabet und fehlendes Auffüllen.
 * Die ersten Bytes müssen PNG, JPEG, WebP oder GIF sein.
 * { ok: true, bytes, mime, base64 } oder { ok: false, error }
 */
function decodeImageBase64(code) {
  let s = String(code || "").replace(/\s+/g, "");
  const head = /^data:([^,]*),/i.exec(s);
  if (head) {
    if (!/^image\/[a-z0-9.+-]+;base64$/i.test(head[1])) return { ok: false, error: B64_TEXT.invalid };
    s = s.slice(head[0].length);
  }
  if (!s) return { ok: false, error: B64_TEXT.empty };
  s = s.replace(/-/g, "+").replace(/_/g, "/");
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(s)) return { ok: false, error: B64_TEXT.invalid };
  const bare = s.replace(/=+$/, "");
  if (bare.length % 4 === 1) return { ok: false, error: B64_TEXT.invalid };
  if (Math.floor((bare.length * 3) / 4) > ATTACHMENT_LIMITS.image) return { ok: false, error: B64_TEXT.tooLarge };
  const base64 = bare + "===".slice((bare.length + 3) % 4);
  let binary;
  try {
    binary = atob(base64);
  } catch {
    return { ok: false, error: B64_TEXT.invalid };
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  const mime = sniffImage(bytes);
  if (!mime) return { ok: false, error: B64_TEXT.notImage };
  return { ok: true, bytes, mime, base64 };
}

/** Anzeigename eines Anhangs; ohne Namen einer wie auf dem Server („bild.png"). */
function attachmentName(name, kind, type) {
  const clean = String(name || "").replace(/[\u0000-\u001f\u007f]/g, "").trim();
  if (clean) return clean;
  if (kind === "image") return "bild." + (IMAGE_EXTENSIONS[String(type || "").toLowerCase()] || "png");
  if (kind === "video") return "video.mp4";
  return kind === "document" ? (type === "application/pdf" ? "dokument.pdf" : "dokument") : "sprachdatei";
}

/** Symbol eines Anhangs ohne Vorschau: Note für Sprachdateien, sonst das Blatt */
function attachmentIcon(kind) {
  if (kind !== "audio") return fileIcon();
  if (typeof document.createElementNS !== "function") return null;
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const note = document.createElementNS(ns, "path");
  note.setAttribute("d", "M9 18V5l12-2v13");
  svg.appendChild(note);
  for (const [cx, cy] of [[6, 18], [18, 16]]) {
    const c = document.createElementNS(ns, "circle");
    c.setAttribute("cx", String(cx));
    c.setAttribute("cy", String(cy));
    c.setAttribute("r", "3");
    svg.appendChild(c);
  }
  return svg;
}

// ---------------------------------------------------------------------------
// Sprachaufnahme im Browser (Issue #109, Nachtrag zu Entscheidung 0012)
// ---------------------------------------------------------------------------

/** Höchstdauer einer Aufnahme, danach stoppt sie von selbst */
const RECORDING_MAX_MS = 5 * 60 * 1000;
/** Aufnahmeformate in dieser Reihenfolge: Chrome und Firefox WebM, Safari MP4 */
const RECORDING_FORMATS = ["audio/webm;codecs=opus", "audio/mp4", "audio/ogg;codecs=opus"];
/** Endung je tatsächlich erkanntem Format (wie detectMedia auf dem Server) */
const RECORDING_EXTENSIONS = { "audio/webm": "webm", "audio/mp4": "m4a", "audio/ogg": "ogg" };

const RECORDING_TEXT = {
  denied: "Kein Zugriff auf das Mikrofon. Erlaube es in den Einstellungen des Browsers und tippe dann noch einmal aufs Mikrofon. Nichts gesendet.",
  noDevice: "Kein Mikrofon gefunden. Nichts gesendet.",
  failed: "Die Aufnahme ließ sich nicht starten. Nichts gesendet.",
  unsupported: "Dieser Browser kann hier keine Sprache aufnehmen. Sprachdateien gehen weiter über die Büroklammer.",
  empty: "Die Aufnahme ist leer. Nichts angehängt.",
  broken: "Die Aufnahme ist abgebrochen. Nichts angehängt.",
};

/** Sichtbare Ablehnungen nur für den Aufnahmelink, dessen Startknopf nicht gesperrt werden kann */
const RECORDING_LINK_TEXT = {
  recording: "Eine Aufnahme läuft bereits. Beende oder verwirf sie zuerst.",
  running: "In diesem Gespräch läuft gerade eine Antwort. Starte die Aufnahme danach erneut.",
  talk: "Der Sprechmodus ist noch offen. Beende ihn vor der Aufnahme.",
  call: "Der Telefonhörer ist noch offen. Beende ihn vor der Aufnahme.",
  loading: "Die Seite lädt noch. Öffne den Aufnahmelink danach erneut.",
  hidden: "Öffne die Seite im Vordergrund und starte die Aufnahme erneut.",
  noConversation: "Es gibt noch kein Gespräch für die Aufnahme. Wähle zuerst ein Gespräch.",
};

/**
 * Aufnahme ist nur im sicheren Kontext (HTTPS, localhost) möglich und nur,
 * wenn der Browser Mikrofon und MediaRecorder hat. Sonst gibt es keinen Knopf
 * (Heimnetz über http bleibt, wie es war).
 */
function recordingSupported(win) {
  const devices = win && win.navigator && win.navigator.mediaDevices;
  return !!(win && win.isSecureContext === true && devices && typeof devices.getUserMedia === "function" && typeof win.MediaRecorder === "function");
}

/** Erstes Format, das der Recorder kann; null, wenn keins */
function recordingFormat(Recorder) {
  if (!Recorder || typeof Recorder.isTypeSupported !== "function") return null;
  for (const type of RECORDING_FORMATS) {
    try {
      if (Recorder.isTypeSupported(type)) return type;
    } catch {
      // nächstes Format
    }
  }
  return null;
}

/** Format einer Aufnahme aus den ersten Bytes: WebM, MP4 oder OGG; sonst null */
function sniffRecording(bytes) {
  const at = (i, list) => bytes.length >= i + list.length && list.every((b, k) => bytes[i + k] === b);
  if (at(0, [0x1a, 0x45, 0xdf, 0xa3])) return "audio/webm";
  if (at(4, [0x66, 0x74, 0x79, 0x70])) return "audio/mp4";
  if (at(0, [0x4f, 0x67, 0x67, 0x53])) return "audio/ogg";
  return null;
}

/** Laufzeit als mm:ss */
function formatClock(ms) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const pad = n => String(n).padStart(2, "0");
  return pad(Math.floor(seconds / 60)) + ":" + pad(seconds % 60);
}

/** Dateiname einer Aufnahme: aufnahme-JJJJMMTT-hhmmss.<endung>, Ortszeit */
function recordingName(date, ext) {
  const pad = n => String(n).padStart(2, "0");
  const day = date.getFullYear() + pad(date.getMonth() + 1) + pad(date.getDate());
  const time = pad(date.getHours()) + pad(date.getMinutes()) + pad(date.getSeconds());
  return "aufnahme-" + day + "-" + time + "." + ext;
}

/** Alle Spuren eines Mikrofon-Streams beenden; das Mikrofon ist danach frei */
function stopTracks(stream) {
  if (!stream || typeof stream.getTracks !== "function") return;
  for (const track of stream.getTracks()) {
    try {
      track.stop();
    } catch {
      // schon beendet
    }
  }
}

/** Meldung, wenn das Mikrofon nicht freigegeben oder nicht da ist */
function microphoneProblem(err) {
  const name = err && typeof err.name === "string" ? err.name : "";
  if (name === "NotAllowedError" || name === "SecurityError" || name === "PermissionDeniedError") return RECORDING_TEXT.denied;
  if (name === "NotFoundError" || name === "DevicesNotFoundError" || name === "OverconstrainedError") return RECORDING_TEXT.noDevice;
  return RECORDING_TEXT.failed;
}

/** Kleines Symbol aus Pfaden (Abspielen, Pause) */
function pathIcon(paths) {
  if (typeof document.createElementNS !== "function") return null;
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  for (const d of paths) {
    const path = document.createElementNS(ns, "path");
    path.setAttribute("d", d);
    svg.appendChild(path);
  }
  return svg;
}

/**
 * Meldung eines Hintergrunddienstes oder gebaute Datei: keine Blase, kein
 * Agentenkopf. Oben eine kleine Zeile „Absender · Uhrzeit", darunter der
 * Text als vom Server gerendertes Markdown, bei Dateien die Karte.
 * Absender, Dateiname und Größe nur über textContent.
 */
function noticeElement(message, ui) {
  const item = document.createElement("article");
  item.className = "msg msg-notice";
  if (message.id) item.setAttribute("data-id", message.id);
  const head = document.createElement("div");
  head.className = "notice-head";
  const source = document.createElement("span");
  source.className = "notice-source";
  source.textContent = noticeSourceLabel(message.source);
  head.appendChild(source);
  const time = clockTime(message.createdAt);
  if (time) {
    const at = document.createElement("time");
    at.className = "notice-time";
    at.setAttribute("datetime", String(message.createdAt));
    at.textContent = time;
    head.appendChild(at);
  }
  item.appendChild(head);
  const card = fileCard(message.file);
  // Bei Dateien steht der Dateiname schon auf der Karte; Text nur, wenn er mehr sagt (Beschriftung)
  const text = String(message.text ?? "");
  const redundant = card && text.trim() === String(message.file.name || "");
  if (!redundant) {
    const body = document.createElement("div");
    body.className = "notice-body content";
    setServerHtml(body, message);
    item.appendChild(body);
  }
  if (card) item.appendChild(card);
  const choice = choiceOrNull(message.choice);
  if (choice) item.appendChild(choiceElement(choice, ui));
  return item;
}

// ---------------------------------------------------------------------------
// Rückfrage-Knöpfe (Issue #115, Entscheidung 0017)
// ---------------------------------------------------------------------------

const CHOICE_STATES = ["open", "done", "expired"];
const CHOICE_VIA_TEXT = { telegram: "in Telegram", web: "im Browser", terminal: "im Terminal" };

/**
 * Nur eine vollständige Rückfrage des Servers; sonst null (dann keine
 * Knöpfe). Beschriftungen bleiben Text, sie gehen nur über textContent raus.
 */
function choiceOrNull(value) {
  if (!value || typeof value !== "object" || typeof value.id !== "string" || !value.id) return null;
  if (!CHOICE_STATES.includes(value.state)) return null;
  const options = Array.isArray(value.options)
    ? value.options.filter(o => o && typeof o.key === "string" && o.key && typeof o.label === "string" && o.label)
    : [];
  const choice = { id: value.id, state: value.state, options: value.state === "open" ? options : [] };
  const r = value.result;
  if (value.state === "done" && r && typeof r.label === "string" && Object.prototype.hasOwnProperty.call(CHOICE_VIA_TEXT, r.via)) {
    choice.result = { key: String(r.key || ""), label: r.label, via: r.via, at: typeof r.at === "string" ? r.at : "" };
  }
  if (typeof value.elsewhere === "string" && value.elsewhere) choice.elsewhere = value.elsewhere;
  return choice;
}

/** „Erledigt: Erlauben · im Browser · 14:32" bzw. „Abgelaufen"; null, solange die Frage offen ist */
function choiceStatusText(choice) {
  if (choice.state === "expired") return "Abgelaufen";
  if (choice.state !== "done") return null;
  if (!choice.result) return "Erledigt";
  const parts = ["Erledigt: " + choice.result.label, CHOICE_VIA_TEXT[choice.result.via]];
  const time = clockTime(choice.result.at);
  if (time) parts.push(time);
  return parts.join(" · ");
}

/**
 * Knöpfe bzw. Ergebnis unter einer Nachricht. ui (aus init) kennt die
 * gesperrten Fragen (pending), Meldungen (errors) und die Aktionen pick und
 * open; ohne ui sind die Knöpfe nur Anzeige.
 */
function choiceElement(choice, ui) {
  const box = document.createElement("div");
  box.className = "choice";
  box.setAttribute("data-choice", choice.id);
  box.setAttribute("data-state", choice.state);
  const status = choiceStatusText(choice);
  if (status) {
    const line = document.createElement("p");
    line.className = "choice-status";
    line.textContent = (ui && ui.notices && ui.notices.get(choice.id)) || status;
    box.appendChild(line);
    return box;
  }
  if (choice.options.length) {
    const actions = document.createElement("div");
    actions.className = "choice-actions";
    actions.setAttribute("role", "group");
    actions.setAttribute("aria-label", "Auswahl");
    const pending = !!ui && ui.pending.has(choice.id);
    choice.options.forEach((option, index) => {
      const button = document.createElement("button");
      button.type = "button";
      // Der erste Knopf trägt die Handlungsfarbe, die übrigen bleiben leise
      button.className = index === 0 ? "quiet-button choice-button primary" : "quiet-button choice-button";
      button.setAttribute("data-key", option.key);
      button.textContent = option.label;
      button.disabled = !ui || pending;
      if (ui) button.addEventListener("click", () => ui.pick(choice.id, option.key));
      actions.appendChild(button);
    });
    if (pending) actions.setAttribute("aria-busy", "true");
    box.appendChild(actions);
  } else {
    // Frage aus einem anderen Gespräch (Kopie im Direktchat): dort entscheiden
    const line = document.createElement("p");
    line.className = "choice-status";
    line.textContent = choice.elsewhere ? "Antwort im Gespräch, aus dem die Frage kommt." : "Antwort in Telegram.";
    box.appendChild(line);
    if (choice.elsewhere && ui) {
      const link = document.createElement("button");
      link.type = "button";
      link.className = "quiet-button choice-button choice-open";
      link.textContent = "Zum Gespräch";
      link.addEventListener("click", () => ui.open(choice.elsewhere));
      box.appendChild(link);
    }
  }
  const error = ui ? ui.errors.get(choice.id) : "";
  if (error) {
    const note = document.createElement("p");
    note.className = "choice-error";
    note.setAttribute("role", "alert");
    note.textContent = error;
    box.appendChild(note);
  }
  return box;
}

/**
 * Baut das Element für eine Nachricht. Nutzer- und Fehlernachrichten nur
 * als Text; Antworten als das bereinigte HTML des Servers. Antworten tragen
 * zusätzlich einen Kopf mit Agentenname und Farbpunkt (per CSS davor gezeigt).
 * Der Sprecher kommt aus message.agent (Telegram kennt mehrere), sonst aus
 * dem Agenten des Gesprächs. Darunter die Fußzeile mit Angaben und Kopieren.
 */
function messageElement(message, agent, ui) {
  if (message && message.kind === "notice") return noticeElement(message, ui);
  const role = message.role === "assistant" || message.role === "error" ? message.role : "user";
  const item = document.createElement("article");
  // Ein Stopp auf eigenen Wunsch ist kein Fehler: ruhige Notiz statt rotem Kasten
  const stopped = role === "error" && String(message.text ?? "").trim() === STOPPED_TEXT;
  item.className = stopped ? "msg msg-note" : "msg msg-" + role;
  if (message.id) item.setAttribute("data-id", message.id);
  // Eigene Anhänge (Issue #73): Karten über dem Text; ohne Text keine leere Blase
  const cards = role === "user" && Array.isArray(message.attachments) ? message.attachments.map(attachmentCard).filter(Boolean) : [];
  if (cards.length) {
    item.className += " msg-with-attachments";
    const files = document.createElement("div");
    files.className = "msg-attachments";
    for (const card of cards) files.appendChild(card);
    item.appendChild(files);
  }
  if (!cards.length || String(message.text ?? "").trim()) {
    const body = document.createElement("div");
    body.className = role === "assistant" ? "bubble content" : "bubble";
    if (role === "assistant") setServerHtml(body, message);
    else body.textContent = String(message.text ?? "");
    item.appendChild(body);
  }
  // Eigene Nachricht (Issue #186): leise Uhrzeit rechtsbündig unter Blase bzw. Anhängen
  if (role === "user") {
    // Am Telefonhörer gesagt (Issue #260): leise Angabe vor der Uhrzeit, in derselben Zeile
    if (message.source === CALL_SOURCE) {
      const line = document.createElement("div");
      line.className = "msg-user-time msg-call-line";
      const label = document.createElement("span");
      label.className = "msg-call-meta";
      label.textContent = CALL_USER_LABEL;
      line.appendChild(label);
      const at = messageTimeElement(message.createdAt, "msg-time");
      if (at) line.appendChild(at);
      item.appendChild(line);
    } else {
      const at = messageTimeElement(message.createdAt, "msg-time msg-user-time");
      if (at) item.appendChild(at);
    }
  }
  // Rückfrage (Issue #115): Knöpfe bzw. Ergebnis unter der Antwort
  const choice = role === "assistant" ? choiceOrNull(message.choice) : null;
  if (choice) item.appendChild(choiceElement(choice, ui));
  if (role === "assistant") {
    const speaker = typeof message.agent === "string" && message.agent ? message.agent : agent;
    const head = document.createElement("div");
    head.className = "msg-head";
    head.setAttribute("data-agent", String(speaker || "general"));
    const dot = document.createElement("span");
    dot.className = "agent-dot";
    head.appendChild(dot);
    const name = document.createElement("span");
    name.textContent = agentLabel(speaker) || brandName();
    head.appendChild(name);
    item.appendChild(head);
    // Kopie nach Telegram gescheitert (Issue #1049): Hinweis unter dem Inhalt, vor der Fußzeile
    const mirrorNote = mirrorNoteText(message);
    if (mirrorNote) {
      const note = document.createElement("p");
      note.className = "msg-mirror-note";
      note.setAttribute("data-mirror", message.mirror);
      note.textContent = mirrorNote;
      item.appendChild(note);
    }
    // Hinter dem Kopf, per CSS aber unter dem Inhalt (der Kopf steht mit order -1 davor)
    const foot = replyFooter(message);
    if (foot) item.appendChild(foot);
  }
  return item;
}

/**
 * Hinweis an der Antwortkarte, wenn die eigene Nachricht nicht oder nur
 * teilweise nach Telegram kam (Issue #1049, mirror an der Antwort). Leer ohne Angabe.
 */
function mirrorNoteText(message) {
  if (message.mirror === "failed") return "Kopie nach Telegram fehlgeschlagen, deine Nachricht steht nur hier.";
  if (message.mirror === "partial") return "Kopie nach Telegram nur teilweise angekommen, vollständig steht deine Nachricht nur hier.";
  return "";
}

// ---------------------------------------------------------------------------
// Fußzeile unter Antworten: Uhrzeit, Agent, Modell, Dauer, Kopieren (Issue #22, #186)
// ---------------------------------------------------------------------------

/** Telefonhörer (Issue #260): source von Äußerung und Antwort, wie CALL_SOURCE in src/web/chat.ts */
const CALL_SOURCE = "call";
const CALL_USER_LABEL = "am Telefon gesagt";
const CALL_REPLY_LABEL = "Telefonhörer";

/** So lange steht „Kopiert" bzw. die Fehlermeldung neben dem Knopf */
const COPY_STATUS_MS = 2000;
const COPIED_TEXT = "Kopiert";
const COPY_FAILED_TEXT = "Kopieren nicht möglich";

/** Dauer kurz auf Deutsch: „0,4 s", „42 s", „3 min 5 s", „1 h 2 min"; null ohne gültigen Wert. */
function formatDuration(ms) {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return null;
  if (ms < 1000) return (Math.max(ms, 100) / 1000).toFixed(1).replace(".", ",") + " s";
  const total = Math.round(ms / 1000);
  if (total < 60) return total + " s";
  const minutes = Math.floor(total / 60);
  if (minutes < 60) return total % 60 ? minutes + " min " + (total % 60) + " s" : minutes + " min";
  return minutes % 60 ? Math.floor(minutes / 60) + " h " + (minutes % 60) + " min" : Math.floor(minutes / 60) + " h";
}

/**
 * Motoren mit Anzeigenamen: unter der Antwort (Issue #125, seit #126 auch
 * Claude Code) und in der Pille der Kopfzeile (Issue #126)
 */
const ENGINE_NAMES = { claude: "Claude Code", codex: "Codex", opencode: "OpenCode", api: "Anthropic API", agy: "Google Antigravity" };

/** Nächste Stufe; ohne Vorschau bleibt der eingestellte Motor immer sichtbar. */
function enginePillText(engine, standard, stage, compact = false) {
  if (stage && stage.role === "none") return "Kein Motor frei";
  if (stage && typeof stage.label === "string" && stage.label) {
    const label = compact && Object.hasOwn(ENGINE_NAMES, stage.engine) ? ENGINE_NAMES[stage.engine] : stage.label;
    return label + (stage.role === "backup" ? " · springt ein" : "");
  }
  return Object.hasOwn(ENGINE_NAMES, engine) ? ENGINE_NAMES[engine]
    : Object.hasOwn(ENGINE_NAMES, standard) ? ENGINE_NAMES[standard] : ENGINE_NAMES.claude;
}

/** Reiner Zustandssatz für Pille und späteres Menü, immer in der Bot-Zeitzone. */
function engineStageText(stage, timeZone = "UTC") {
  if (!stage) return "";
  if (stage.role === "first") return stage.label + " antwortet.";
  if (stage.role === "manual") return stage.label + " ist für dieses Gespräch gewählt.";
  const reason = stage.reason;
  let explanation = "";
  // Zeit und Fensternamen kommen aus settings.js, wie im Reiter Modelle.
  const time = (iso, day) => {
    const value = engineTime(iso, timeZone, day);
    return day ? value.replace(" ", ", ") + " Uhr" : value;
  };
  if (reason) {
    if (reason.kind === "not_ready") {
      explanation = reason.label + " ist nicht bereit" + (reason.message ? " (" + reason.message + ")" : "") + ". ";
    } else {
      const reset = reason.resetKnown !== false && reason.kind !== "outage";
      const window = reason.window ? engineWindowLabel(reason.window) : "";
      const percent = typeof reason.percent === "number" ? Math.round(reason.percent) + " %" : "";
      const measurement = window && percent ? window + ": " + percent : "";
      const detail = reason.kind === "outage" ? "Ausfall" : reason.kind === "limit" ? "Limit erreicht" : measurement;
      const bracket = reset ? detail : (detail ? detail + (reason.kind === "outage" ? "" : ", Reset unbekannt") : "Reset unbekannt");
      explanation = reason.label + (reset ? " ist" : " ist pausiert")
        + (reason.until ? " bis " + time(reason.until, reset) : "") + (reset ? " gesperrt" : "")
        + (bracket ? " (" + bracket + ")" : "") + ". ";
    }
  }
  if (stage.role === "none") return explanation + "Kein Motor ist frei. "
    + (stage.until ? "Bis " + time(stage.until, true) + " antworten" : "Es antworten")
    + " Ersatzmodelle mit eingeschränktem Werkzeugumfang.";
  return explanation + stage.label + " springt ein.";
}

/** Anmeldeart im Gespräch unabhängig von der Einstellungsansicht. */
function engineMenuAgyAuthText(auth) {
  return auth === "apiKey" ? "Schlüssel, bezahlt je Verbrauch" : auth === "account" ? "Google-Konto, Abo-Kontingent" : "Anmeldeart unbekannt";
}

/** Nur Anzeige: keine allgemeine Reihenfolge, Sperrliste oder Modellzuordnung im Browser. */
function engineMenuView({ conversationId, engineStage, engineChoices, overrides, engines, timeZone = "UTC" }) {
  const knownChoice = Array.isArray(overrides);
  const override = knownChoice && overrides.find(entry => entry.conversationId === conversationId);
  const selected = knownChoice ? (override ? override.engine : "standard") : null;
  const choices = Array.isArray(engineChoices) ? engineChoices : (Array.isArray(engines) ? engines
    : Object.entries(ENGINE_NAMES).map(([id, label]) => ({ id, label }))).map(e => ({ engine: e.id, label: e.label }));
  const rows = [{ engine: "standard", label: "Standard (Automatik)", status: "", note: "", paid: false, disabled: false, checked: selected === "standard" }];
  for (const choice of choices) {
    let status = "";
    let note = "";
    if (choice.state === "free" || choice.state === "answering") status = "frei";
    else if (choice.state === "blocked") {
      const reset = choice.resetKnown === true && choice.cause !== "outage";
      status = (reset ? "gesperrt bis " : "pausiert bis ") + engineTime(choice.blockedUntil, timeZone, reset);
      note = "bis dahin springt die nächste Stufe ein";
    } else if (choice.state === "not_ready") {
      status = choice.engine === "agy" ? "nicht bereit" + (choice.installationUnknown ? "; Installation nicht geprüft" : "") : choice.installed ? "nicht angemeldet" : "nicht installiert";
      note = choice.message || "";
    }
    if (choice.engine === "agy") note = engineMenuAgyAuthText(choice.auth) + (note ? ". " + note : "");
    rows.push({ engine: choice.engine, label: choice.label, status, note,
      paid: choice.engine === "agy" && choice.auth === "apiKey" || choice.engine === "api" || (choice.engine === "opencode" && typeof choice.model === "string" && choice.model.startsWith("openrouter/")),
      disabled: choice.state === "not_ready" || choice.engine === "agy" && !choice.state, checked: selected === choice.engine });
  }
  return { sentence: engineStageText(engineStage, timeZone), rows };
}

function engineMenuLock({ running, closed, sending, recording, talking, calling, busy }) {
  if (closed) return "Das Topic ist geschlossen. Erst wieder öffnen.";
  if (running) return "Erst die laufende Antwort abwarten oder stoppen.";
  if (sending || busy) return "Erst das laufende Senden abwarten.";
  if (recording) return "Erst die Aufnahme beenden oder verwerfen.";
  if (talking || calling) return "Erst das Gespräch am Mikrofon beenden.";
  return "";
}

/**
 * Leise Zeile unter einer Antwort, z.B. „General · Claude Code · claude-opus-5-5 · 42 s"
 * oder „General · Codex · gpt-5.6-sol · 42 s". Den Motor nennt nur eine
 * Antwort, die ihn mitbringt: Fallback-Antworten und ältere haben keinen.
 * Nur, was die Nachricht selbst mitbringt: ältere Antworten ohne Angaben
 * zeigen weniger oder nichts, der Agent des Gesprächs wird nicht eingesetzt.
 */
function replyMetaText(message) {
  // Antwort am Telefonhörer (Issue #260): „Telefonhörer · claude-sonnet-5-5", ohne Motor und Dauer
  if (message.source === CALL_SOURCE) {
    const model = typeof message.model === "string" ? message.model.trim() : "";
    return model ? CALL_REPLY_LABEL + " · " + model : CALL_REPLY_LABEL;
  }
  const parts = [];
  if (typeof message.agent === "string" && message.agent) parts.push(agentLabel(message.agent));
  if (typeof message.engine === "string" && Object.hasOwn(ENGINE_NAMES, message.engine)) parts.push(ENGINE_NAMES[message.engine]);
  if (message.engine === "agy") parts.push(message.accounting === "subscription" ? "Google-Konto, Abo-Kontingent"
    : message.accounting === "usage" ? "Schlüssel, bezahlt je Verbrauch" : "Anmeldeart unbekannt");
  if (typeof message.model === "string" && message.model.trim()) parts.push(message.model.trim());
  const duration = formatDuration(message.durationMs);
  if (duration) parts.push(duration);
  return parts.join(" · ");
}

/** Zwei überlappende Blätter, gezeichnet wie die übrigen Icons */
function copyIcon() {
  if (typeof document.createElementNS !== "function") return null;
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const front = document.createElementNS(ns, "rect");
  for (const [k, v] of [["x", "9"], ["y", "9"], ["width", "11"], ["height", "11"], ["rx", "2"]]) front.setAttribute(k, v);
  svg.appendChild(front);
  const back = document.createElementNS(ns, "path");
  back.setAttribute("d", "M5 15V6a2 2 0 0 1 2-2h8");
  svg.appendChild(back);
  return svg;
}

/**
 * Ersatzweg ohne Clipboard-API: Über HTTP an der Heimnetz-IP ist die Seite
 * kein sicherer Kontext, dort fehlt navigator.clipboard. Ein unsichtbares
 * Textfeld wird markiert und per execCommand("copy") kopiert. true nur,
 * wenn der Browser das Kopieren bestätigt.
 */
function copyWithTextarea(text) {
  if (typeof document.execCommand !== "function" || !document.body) return false;
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.setAttribute("aria-hidden", "true");
  area.className = "copy-buffer";
  document.body.appendChild(area);
  let ok = false;
  try {
    area.select();
    // iOS Safari markiert mit select() allein nichts
    if (typeof area.setSelectionRange === "function") area.setSelectionRange(0, text.length);
    ok = document.execCommand("copy") === true;
  } catch {
    ok = false;
  }
  if (typeof area.remove === "function") area.remove();
  else if (typeof document.body.removeChild === "function") document.body.removeChild(area);
  return ok;
}

/** Legt Text in die Zwischenablage: erst die Clipboard-API, sonst der Ersatzweg. true bei Erfolg. */
async function copyToClipboard(text) {
  const nav = typeof window !== "undefined" ? window.navigator : undefined;
  const clipboard = nav && nav.clipboard;
  if (clipboard && typeof clipboard.writeText === "function") {
    try {
      await clipboard.writeText(text);
      return true;
    } catch {
      // abgelehnt (keine Berechtigung, kein Fokus): Ersatzweg versuchen
    }
  }
  return copyWithTextarea(text);
}

/**
 * Kopieren-Knopf an jedem Codeblock: der Block kommt in einen Rahmen
 * (.code-block), der Knopf steht oben rechts darin und scrollt nicht mit.
 * Kopiert wird der Text des Blocks, ohne den Knopf. Status nur über
 * textContent, wie in der Fußzeile.
 */
function addCodeCopyButtons(root) {
  if (typeof root.querySelectorAll !== "function") return;
  for (const pre of Array.from(root.querySelectorAll("pre"))) {
    const parent = pre.parentNode;
    if (!parent || typeof parent.insertBefore !== "function") continue;
    const frame = document.createElement("div");
    frame.className = "code-block";
    parent.insertBefore(frame, pre);
    frame.appendChild(pre);
    frame.appendChild(codeCopyButton(pre));
  }
}

function codeCopyButton(pre) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "code-copy";
  button.setAttribute("aria-label", "Code kopieren");
  button.setAttribute("title", "Code kopieren");
  const icon = copyIcon();
  if (icon) button.appendChild(icon);
  const status = document.createElement("span");
  status.className = "code-copy-status";
  status.setAttribute("role", "status");
  button.appendChild(status);
  let timer = null;
  button.addEventListener("click", async () => {
    const ok = await copyToClipboard(String(pre.textContent ?? ""));
    status.textContent = ok ? COPIED_TEXT : COPY_FAILED_TEXT;
    button.setAttribute("data-copy", ok ? "ok" : "failed");
    // Der Ersatzweg nimmt dem Knopf den Fokus
    if (typeof button.focus === "function") button.focus();
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      status.textContent = "";
      button.removeAttribute("data-copy");
    }, COPY_STATUS_MS);
  });
  return button;
}

/**
 * Fußzeile einer Antwort: Kopieren-Knopf, Uhrzeit (Issue #186), Metazeile
 * und Kopierstatus. Alles nur über textContent; kopiert wird copyText vom
 * Server (Markdown ohne Steuer-Tags). Ohne copyText gibt es keinen Knopf,
 * ohne gültiges createdAt keine Uhrzeit, ohne Angaben keine Metazeile.
 * null, wenn alles fehlt.
 */
function replyFooter(message) {
  const meta = replyMetaText(message);
  const copyText = typeof message.copyText === "string" && message.copyText ? message.copyText : null;
  // Die Uhrzeit steht vorn: sie steht so bei jeder Antwort an derselben Stelle und nicht neben der Dauer
  const at = messageTimeElement(message.createdAt, "msg-time");
  if (!meta && !copyText && !at) return null;
  const foot = document.createElement("div");
  foot.className = "msg-foot";
  let status = null;
  if (copyText) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "icon-button copy-button";
    button.setAttribute("aria-label", "Antwort kopieren");
    button.setAttribute("title", "Antwort kopieren");
    const icon = copyIcon();
    if (icon) button.appendChild(icon);
    status = document.createElement("span");
    status.className = "copy-status";
    status.setAttribute("role", "status");
    let timer = null;
    button.addEventListener("click", async () => {
      const ok = await copyToClipboard(copyText);
      // „Kopiert" nur bei Erfolg, sonst eine Fehlermeldung
      status.textContent = ok ? COPIED_TEXT : COPY_FAILED_TEXT;
      foot.setAttribute("data-copy", ok ? "ok" : "failed");
      // Der Ersatzweg nimmt dem Knopf den Fokus
      if (typeof button.focus === "function") button.focus();
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        status.textContent = "";
        foot.removeAttribute("data-copy");
      }, COPY_STATUS_MS);
    });
    foot.appendChild(button);
  }
  if (at) foot.appendChild(at);
  if (meta) {
    const line = document.createElement("span");
    line.className = "msg-meta";
    line.textContent = meta;
    foot.appendChild(line);
  }
  if (status) foot.appendChild(status);
  return foot;
}

/** Kurzer Text für die Statuszeile zum jüngsten Fortschrittsschritt. */
function activityLabel(kind, text) {
  if (kind === "tool") return toolLabel(text) + " …";
  if (kind === "snippet") return "Formuliert die Antwort …";
  return String(text ?? "");
}

/** Ein Eintrag der Fortschrittsliste: Werkzeug, Snippet (kursiv) oder Hinweis. */
function progressItem(kind, text) {
  const li = document.createElement("li");
  if (kind === "tool") {
    li.className = "step step-tool";
    li.textContent = toolLabel(text);
  } else if (kind === "snippet") {
    li.className = "step step-snippet";
    const em = document.createElement("em");
    em.textContent = String(text ?? "");
    li.appendChild(em);
  } else {
    li.className = "step step-notice";
    li.textContent = String(text ?? "");
  }
  return li;
}

// --- Gesprächs- und Aufnahmelinks (Issues #226 und #886) --------------------

/** #/aufnahme: Direktchat mit Telegram, sonst das erste vorhandene Web-Gespräch */
function recordingConversation({ state, firstExisting }) {
  return state.telegramConfigured ? state.telegram.dm : firstExisting();
}

/** Vor jedem Gesprächswechsel prüfen: openConversation würde diese Arbeit verwerfen. */
function recordingLinkConflict({ state, talkActive, callActive }) {
  if (state.recording) return RECORDING_LINK_TEXT.recording;
  if (state.sending) return ATTACHMENT_TEXT.sending;
  if (talkActive()) return RECORDING_LINK_TEXT.talk;
  if (callActive()) return RECORDING_LINK_TEXT.call;
  return null;
}

/** Erst den Zustand des Zielgesprächs laden; spätere Navigation darf keine Aufnahme erben. */
async function startLinkedRecording(ui, loaded) {
  const { state, canRecord, chatInView, showAttachNote, startRecording } = ui;
  const generation = state.generation;
  const ready = await loaded;
  if (state.leaving || generation !== state.generation || !chatInView()) return;
  const refusal = recordingLinkConflict(ui)
    || (document.visibilityState === "hidden" || state.presence.gone ? RECORDING_LINK_TEXT.hidden : null)
    || (!ready ? RECORDING_TEXT.failed : null)
    || (!canRecord ? RECORDING_TEXT.unsupported : null)
    || (state.running ? RECORDING_LINK_TEXT.running : null);
  if (refusal) showAttachNote(refusal);
  else {
    void startRecording();
    // startRecording setzt state.recording synchron vor dem ersten await.
    // Nur der Link-Start verfällt, falls die Seite während der Freigabe unsichtbar wird.
    if (state.recording) state.recording.fromLink = true;
  }
}

/**
 * Öffnet das Gespräch aus einem Direktlink oder einer Benachrichtigung. Aus
 * den Einstellungen zurück in den Chat; fehlt es in der Liste, erst die Liste
 * neu holen (etwa ein eben angelegtes Topic), sonst Direktchat mit Hinweis.
 * Bis zum Öffnen steht das Ziel in state.linkTarget: leitet das Neuholen zur
 * Anmeldung um (Sitzung abgelaufen), nimmt goToLogin es mit, und hier
 * überschreibt danach nichts mehr den Zustand.
 */
async function openLinked(ui, id, { record = false, direct = false } = {}) {
  const { state, firstExisting, showAttachNote, findConversation, refreshConversations,
    openConversation, syncMessages, showLinkNotice, closeSidebar, showChat } = ui;
  if (state.leaving) return;
  const conflict = record && recordingLinkConflict(ui);
  if (conflict) {
    showAttachNote(conflict);
    return;
  }
  if (id) state.linkTarget = id;
  try {
    showChat();
    closeSidebar();
    let target = direct ? recordingConversation(ui) : id ? findConversation(id) : null;
    if (!target && id) {
      const generation = state.generation;
      await refreshConversations();
      if (state.leaving) return;
      if (record && generation !== state.generation) return;
      target = findConversation(id);
    }
    // Während des Abrufs kann inzwischen ein Sprachmodus oder eine Aufnahme begonnen haben.
    const conflict = record && recordingLinkConflict(ui);
    if (conflict) {
      showAttachNote(conflict);
      return;
    }
    if (target) {
      if (splitTopics(state.telegram.topics, undefined, state.pinned).older.some(t => t.id === target.id)) state.olderOpen = true;
      const loaded = !state.conversation || state.conversation.id !== target.id ? openConversation(target) : record ? syncMessages() : null;
      if (record) await startLinkedRecording(ui, loaded);
      return;
    }
    if (direct) {
      showAttachNote(RECORDING_LINK_TEXT.noConversation);
      return;
    }
    const fallback = state.telegram.dm || firstExisting();
    if (fallback && (!state.conversation || state.conversation.id !== fallback.id)) openConversation(fallback);
    showLinkNotice();
  } finally {
    // Ein neuerer Link hat übernommen oder die Seite geht zur Anmeldung: dann bleibt es stehen
    if (id && state.linkTarget === id && !state.leaving) state.linkTarget = null;
  }
}

/** Adresse #/gespraech/<id> nach dem Laden (hashchange): öffnen und die Adresse wieder leeren */
function routeConversationLink(ui) {
  const { state, replaceHash, showAttachNote } = ui;
  const link = conversationLink(window.location.hash);
  if (!link || (state.busy && !link.record)) return;
  replaceHash(null);
  if (state.busy) {
    if (link.record) {
      state.recordingLinkNotice = RECORDING_LINK_TEXT.loading;
      showAttachNote(state.recordingLinkNotice);
    }
    return;
  }
  void openLinked(ui, link.id, link);
}

/**
 * Aufnahme sofort verbrauchen, auch vor einem fehlgeschlagenen Abruf oder der Anmeldung.
 * Einfache Direktlinks übernimmt wie bisher erst die geladene Gesprächsliste.
 */
function consumeRecordingLink({ state, replaceHash }) {
  const link = conversationLink(window.location.hash);
  if (!link || !link.record) return null;
  state.linkTarget = link.id;
  replaceHash(null);
  return link;
}

// ---------------------------------------------------------------------------
// Seite
// ---------------------------------------------------------------------------

/** Daten eines Server-Ereignisses als JSON; kaputt oder leer ergibt null. */
function parseEventData(event) {
  try {
    return JSON.parse(event.data);
  } catch {
    return null;
  }
}

/**
 * Ereignisströme beim Öffnen der App (Issue #1074). iOS trennt Gesprächs- und
 * Aktivitätsstrom im Hintergrund. Sichtbar, pageshow und online bauen ohne
 * Wartezeit neu auf, wenn keine offene Leitung steht, nach langem Verbergen
 * auch eine scheinbar offene. Der Balken „Verbindung unterbrochen“ erscheint
 * erst, wenn nach CONNECTION_NOTICE_MS noch keine Verbindung steht.
 */
function createLiveResume({ state, el, showConnection, connectEvents, connectActivity }) {
  let noticeTimer = null;
  let noticeGeneration = 0;
  let hiddenAt = null;
  let eventsSince = 0;
  let activitySince = 0;
  let activityStarted = false;
  const hidden = () => document.visibilityState === "hidden";

  function clearNotice() {
    if (noticeTimer) clearTimeout(noticeTimer);
    noticeTimer = null;
  }

  /** Ein laufender Timer bleibt: wiederholte Fehlschläge schieben die Frist nicht hinaus */
  function scheduleNotice() {
    if (noticeTimer || state.leaving) return;
    const generation = state.generation;
    noticeGeneration = generation;
    noticeTimer = setTimeout(() => {
      noticeTimer = null;
      if (generation !== state.generation || state.leaving || state.connected) return;
      // Verborgen zählt nicht: beim Zurückkehren beginnt die Frist neu
      if (hidden()) return;
      showConnection(CONNECTION_LOST_TEXT);
    }, CONNECTION_NOTICE_MS);
  }

  /** Neuer Gesprächsstrom; der Balken-Timer eines anderen Gesprächs gilt nicht mehr */
  function eventsStarted() {
    if (noticeGeneration !== state.generation) clearNotice();
    eventsSince = Date.now();
  }

  function activityConnecting() {
    activityStarted = true;
    activitySince = Date.now();
  }

  function markHidden() {
    if (hiddenAt === null) hiddenAt = Date.now();
  }

  function resume() {
    if (state.leaving || hidden()) return;
    const now = Date.now();
    const returning = hiddenAt !== null;
    const stale = returning && now - hiddenAt >= RESUME_STALE_MS;
    hiddenAt = null;
    if (state.conversation) {
      // Ein Balken aus der Zeit im Hintergrund gilt nicht: neue Frist ab jetzt.
      // Bei online ohne Pause bleibt die laufende Frist.
      if (returning) {
        clearNotice();
        if (el.connection.textContent === CONNECTION_LOST_TEXT) showConnection("");
      }
      const source = state.events;
      const dead = !source || source.readyState === EVENTS_CLOSED;
      const hanging = !state.connected && now - eventsSince >= RESUME_FRESH_MS;
      if (dead || hanging || stale) {
        state.reconnectDelay = 1000;
        connectEvents();
      }
      if (!state.connected) scheduleNotice();
    }
    if (activityStarted) {
      const source = state.activityEvents;
      const dead = !source || source.readyState === EVENTS_CLOSED;
      const hanging = (!source || source.readyState !== EVENTS_OPEN) && now - activitySince >= RESUME_FRESH_MS;
      if (dead || hanging || stale) {
        state.activityDelay = 1000;
        connectActivity();
      }
    }
  }

  // Vor den übrigen Handlern von init(): pagehide merkt den Zeitpunkt, bevor die Ströme schließen
  window.addEventListener("pagehide", markHidden);
  window.addEventListener("pageshow", resume);
  window.addEventListener("online", resume);
  if (typeof document.addEventListener === "function") {
    document.addEventListener("visibilitychange", () => (hidden() ? markHidden() : resume()));
  }
  return { clearNotice, scheduleNotice, eventsStarted, activityConnecting };
}

/** Ältere Verlaufsseiten mit den Zuständen des offenen Gesprächs laden. */
function createOlderMessageLoader({ state, el, isTelegram, renderMessages, api, showConnection, mergeMessages, syncMessages, unresolvedChoiceId }) {
  return async function loadOlder() {
    const conversation = state.conversation;
    if (!conversation || !isTelegram() || !state.hasMore || state.loadingOlder) return;
    const oldest = state.messages.find(m => m && typeof m.createdAt === "string" && m.createdAt);
    if (!oldest) return;
    const generation = state.generation;
    state.loadingOlder = true;
    renderMessages();
    let loaded = null;
    try {
      const { ok, data } = await api(
        "GET",
        "/api/conversations/" + conversation.id + "/messages?before=" + encodeURIComponent(oldest.createdAt + "|" + oldest.id)
      );
      if (ok && data && Array.isArray(data.messages)) loaded = data;
    } catch {
      // unten als Hinweis gemeldet
    }
    if (generation !== state.generation) return;
    state.loadingOlder = false;
    if (!loaded) {
      if (!state.leaving) showConnection("Ältere Nachrichten konnten nicht geladen werden");
      renderMessages();
      return;
    }
    showConnection("");
    const fromBottom = el.log.scrollHeight - el.log.scrollTop;
    const added = mergeMessages(loaded.messages, true);
    // Kam nichts Neues, gibt es auch nichts mehr zu holen (keine Endlosschleife)
    state.hasMore = !!loaded.hasMore && added;
    renderMessages();
    el.log.scrollTop = el.log.scrollHeight - fromBottom;
    // Rückfrage beim Server nicht lesbar: Stand nachholen, bei Fehlern mit neuem Versuch
    if (loaded.messages.some(m => m && unresolvedChoiceId(m)) && !state.syncTimer) void syncMessages();
  };
}

/**
 * conversation-files.js fehlt oder brach ab (#1042): Eintrag in der Konsole und
 * der Hinweis mit „Neu laden“ statt eines still verborgenen Knopfs „Dateien“.
 * update.note ersetzt dort den Text „Neue Version“.
 */
function missingConversationFiles(update, showUpdate) {
  console.error("tybo: conversation-files.js nicht geladen, der Knopf „Dateien“ bleibt aus. Neu laden holt die Datei erneut.");
  update.note = "Ein Teil von " + brandName() + " wurde nicht geladen (Dateien).";
  showUpdate();
  return { select() {}, live() {} };
}

/** Dateiziel nachladen, begrenzt auf 20 Seiten; ein Gesprächswechsel beendet die Suche. */
async function revealFileMessage(entry, { state, el, loadOlder, showConnection }) {
  const generation = state.generation;
  const find = () => [...el.messages.querySelectorAll("[data-message-id]")].find(node => node.getAttribute("data-message-id") === entry.messageId);
  let target = find();
  if (!target && (!state.messages.length || state.loadingOlder)) {
    showConnection("Der Verlauf wird noch geladen. Bitte erneut versuchen.");
    return false;
  }
  let pages = 0;
  while (!target && state.hasMore && pages < 20) {
    showConnection(`Nachricht wird gesucht, ältere Seite ${pages + 1} von höchstens 20 …`);
    const count = state.messages.length;
    await loadOlder();
    if (generation !== state.generation) return false;
    pages++;
    target = find();
    if (!target && state.messages.length === count) {
      showConnection("Die Nachricht konnte nicht geladen werden. Bitte erneut versuchen.");
      return false;
    }
    const oldest = state.messages[0];
    if (!target && oldest && Date.parse(oldest.createdAt) < Date.parse(entry.createdAt)) break;
  }
  if (!target) {
    showConnection(pages === 20 && state.hasMore
      ? "Die Suche endet nach 20 älteren Seiten. Lade weitere ältere Nachrichten und versuche es erneut."
      : "Die Nachricht ist im Verlauf nicht mehr vorhanden.");
    return false;
  }
  for (const previous of el.messages.querySelectorAll("[data-file-target]")) previous.removeAttribute("data-file-target");
  target.setAttribute("data-file-target", "");
  target.tabIndex = -1;
  target.scrollIntoView({ block: "center" });
  target.focus({ preventScroll: true });
  showConnection("Datei im Verlauf gefunden.");
  return true;
}

function init() {
  const el = {
    log: document.getElementById("chat-log"),
    messages: document.getElementById("messages"),
    activity: document.getElementById("activity"),
    progress: document.getElementById("progress"),
    stop: document.getElementById("stop"),
    form: document.getElementById("composer"),
    input: document.getElementById("input"),
    send: document.getElementById("send"),
    agent: document.getElementById("agent-name"),
    engine: document.getElementById("engine-name"),
    engineStatus: document.getElementById("engine-status"),
    engineMenu: document.getElementById("engine-menu"),
    newChat: document.getElementById("new-chat"),
    connection: document.getElementById("connection"),
    empty: document.getElementById("empty"),
    title: document.getElementById("chat-title"),
    list: document.getElementById("conversation-list"),
    sidebar: document.getElementById("sidebar"),
    scrim: document.getElementById("scrim"),
    menu: document.getElementById("menu"),
    sidebarClose: document.getElementById("sidebar-close"),
    activityToggle: document.getElementById("activity-toggle"),
    activityText: document.getElementById("activity-text"),
    filter: document.getElementById("conversation-filter"),
    filterEmpty: document.getElementById("filter-empty"),
    dmGroup: document.getElementById("dm-group"),
    dmList: document.getElementById("dm-list"),
    topicGroup: document.getElementById("topic-group"),
    topicList: document.getElementById("topic-list"),
    olderToggle: document.getElementById("older-toggle"),
    olderLabel: document.getElementById("older-label"),
    olderList: document.getElementById("older-list"),
    webGroup: document.getElementById("web-group"),
    loadOlder: document.getElementById("load-older"),
    emptyTitle: document.getElementById("empty-title"),
    emptyText: document.getElementById("empty-text"),
    agentPicker: document.getElementById("agent-picker"),
    agentOptions: document.getElementById("agent-options"),
    titleInput: document.getElementById("title-input"),
    conversationMenu: document.getElementById("conversation-menu"),
    conversationActions: document.getElementById("conversation-actions"),
    emptyNew: document.getElementById("empty-new"),
    closedNote: document.getElementById("closed-note"),
    main: document.getElementById("main"),
    openSettings: document.getElementById("open-settings"),
    /** Jobs (Issue #626) und Offene Fäden (Issue #293) mit eigener Ansicht. */
    openJobs: document.getElementById("open-jobs"),
    jobsBack: document.getElementById("jobs-back"),
    openPipelines: document.getElementById("open-pipelines"),
    pipelinesBack: document.getElementById("pipelines-back"),
    openThreads: document.getElementById("open-threads"),
    threadsCount: document.getElementById("threads-count"),
    threadsView: document.getElementById("threads-view"),
    threadsBack: document.getElementById("threads-back"),
    threadsTitle: document.getElementById("threads-title"),
    threadsShowClosed: document.getElementById("threads-show-closed"),
    threadsStatus: document.getElementById("threads-status"),
    threadsBody: document.getElementById("threads-body"),
    settingsBack: document.getElementById("settings-back"),
    settingsTitle: document.getElementById("settings-title"),
    goalCard: document.getElementById("goal-card"),
    commandList: document.getElementById("command-list"),
    attach: document.getElementById("attach"),
    fileInput: document.getElementById("file-input"),
    /** Kamera am Handy (Issue #229): zweites Feld mit capture, kleines Menü an der Büroklammer */
    cameraInput: document.getElementById("camera-input"),
    attachMenu: document.getElementById("attach-menu"),
    attachCamera: document.getElementById("attach-camera"),
    attachFile: document.getElementById("attach-file"),
    attachments: document.getElementById("attachments"),
    attachNote: document.getElementById("attach-note"),
    /** Zeile „Geteilt: …" über den Anhängen (Issue #229) */
    shareNote: document.getElementById("share-note"),
    shareText: document.getElementById("share-text"),
    shareMove: document.getElementById("share-move"),
    record: document.getElementById("record"),
    recorder: document.getElementById("recorder"),
    recorderTime: document.getElementById("recorder-time"),
    recorderStop: document.getElementById("recorder-stop"),
    recorderDiscard: document.getElementById("recorder-discard"),
    /** Sprechmodus (Issue #250): Knopf, Eingabebox (die der Bereich ersetzt) und der Bereich mit seinen Teilen */
    box: document.getElementById("composer-box"),
    talk: document.getElementById("talk"),
    talkPanel: document.getElementById("talk-panel"),
    talkDot: document.getElementById("talk-dot"),
    talkState: document.getElementById("talk-state"),
    talkStep: document.getElementById("talk-step"),
    talkLevel: document.getElementById("talk-level"),
    talkLevelBar: document.getElementById("talk-level-bar"),
    talkNote: document.getElementById("talk-note"),
    talkHeard: document.getElementById("talk-heard"),
    talkReply: document.getElementById("talk-reply"),
    talkConfirm: document.getElementById("talk-confirm"),
    talkYes: document.getElementById("talk-yes"),
    talkNo: document.getElementById("talk-no"),
    talkPause: document.getElementById("talk-pause"),
    talkResume: document.getElementById("talk-resume"),
    talkHangup: document.getElementById("talk-hangup"),
    talkClose: document.getElementById("talk-close"),
    /** Telefonhörer (Issue #258): Knopf und Ansicht an der Stelle des Sprechmodus */
    call: document.getElementById("call"),
    callPanel: document.getElementById("call-panel"),
    callAgent: document.getElementById("call-agent"),
    callTime: document.getElementById("call-time"),
    callDot: document.getElementById("call-dot"),
    callState: document.getElementById("call-state"),
    callStep: document.getElementById("call-step"),
    callLevel: document.getElementById("call-level"),
    callLevelBar: document.getElementById("call-level-bar"),
    callExpect: document.getElementById("call-expect"),
    callNote: document.getElementById("call-note"),
    callLines: document.getElementById("call-lines"),
    callApproval: document.getElementById("call-approval"),
    callApprovalText: document.getElementById("call-approval-text"),
    callApprovalChoices: document.getElementById("call-approval-choices"),
    callHint: document.getElementById("call-hint"),
    callHintText: document.getElementById("call-hint-text"),
    callHintOk: document.getElementById("call-hint-ok"),
    callMute: document.getElementById("call-mute"),
    callAgain: document.getElementById("call-again"),
    callHangup: document.getElementById("call-hangup"),
    callClose: document.getElementById("call-close"),
    /** Hinweis „Neue Version“ im Chat und in den Einstellungen (Issue #111) */
    updateNotes: [document.getElementById("update-note"), document.getElementById("settings-update-note")],
  };

  const state = {
    /**
     * Offene Fäden (Issue #293): enabled und count aus GET /api/threads,
     * data die letzte Antwort, phase der Ansicht, seq gegen verspätete
     * Antworten, timer und follow für das Nachholen nach einer Antwort
     * (follow beendet eine ältere Kette), closing die Fäden, deren
     * Schließen gerade läuft
     */
    threads: { enabled: false, count: 0, data: null, phase: "idle", seq: 0, showClosed: false, timer: null, follow: 0, following: false, closing: new Set(), pushed: false, leaving: false, open: false },
    conversation: null,
    /** Anwesenheit (Issue #226): Tab-Kennung, laufende Nummer, Zeitgeber; gone nach dem Verlassen */
    presence: { tab: randomTabId(window), seq: 0, timer: null, gone: false },
    /** Hinweis nach einem Direktlink auf ein unbekanntes Gespräch; weg beim nächsten Gesprächswechsel */
    linkNotice: "",
    /** Gespräch, das openLinked gerade öffnet: übersteht eine Umleitung zur Anmeldung; sonst null */
    linkTarget: null,
    /** Aufnahmelink während start(): Hinweis nach dem ersten Gesprächswechsel nochmals zeigen */
    recordingLinkNotice: "",
    /** Status-Karte des Ziels im offenen Gespräch (Issue #76), null ohne Ziel */
    goal: null,
    /** Ein Knopf der Karte wartet auf den Server */
    goalPending: false,
    /** Meldung unter den Knöpfen (veraltet, Fehler) */
    goalError: "",
    /** Zählt goal-Ereignisse; eine ältere Antwort auf GET oder POST überschreibt sie nicht */
    goalSeq: 0,
    /** Rückfragen (Issue #115), deren Klick gerade beim Server liegt: Knöpfe gesperrt, auch über Neuzeichnen und Gesprächswechsel */
    choicePending: new Set(),
    /** Freigabe-Knöpfe in der Telefonhörer-Ansicht (Issue #259): laufende POSTs und Meldungen */
    callChoicePending: new Set(),
    callChoiceErrors: new Map(),
    /** Meldung unter den Knöpfen einer Rückfrage (ID → Text) */
    choiceErrors: new Map(),
    choiceNotices: new Map(),
    /**
     * Endzustand je Rückfrage (ID → { state, result }), sobald einer bekannt
     * ist. Eine verspätete Antwort (GET, POST, SSE) mit „offen" öffnet die
     * Knöpfe nie wieder; der erste Endzustand bleibt.
     */
    choiceFinal: new Map(),
    /** Web-Gespräche für die Seitenleiste, jüngstes zuerst */
    conversations: [],
    /** Direktchat (oder null) und Topics aus GET /api/conversations */
    telegram: { dm: null, topics: [] },
    telegramConfigured: false,
    storeBackend: "file",
    /** Standard-Motor aus GET /api/conversations (Issue #126), null ohne Angabe */
    engineDefault: null,
    engineTimeZone: "UTC",
    engineMenuData: null,
    engineMenuRequest: 0,
    engineMenuNotice: null,
    engineSettingsTarget: false,
    /** „Ältere Topics" aufgeklappt (gilt nur ohne Filter) */
    olderOpen: false,
    /** Telegram-Gespräche mit neuer Nachricht seit dem letzten Öffnen (Neu-Punkt), gespeichert bis zum Öffnen */
    unread: loadUnread(),
    /** Sammelstrom der Aktivität (auch ohne Telegram-Gespräche, für Motor-Änderungen) */
    activityEvents: null,
    activityTimer: null,
    activityDelay: 1000,
    /** Der Sammelstrom war schon einmal offen: beim Wiederverbinden die Liste abgleichen */
    activityWasOpen: false,
    /** Telegram-Verlauf: Es gibt ältere Nachrichten vor der ersten geladenen */
    hasMore: false,
    /** Ein Nachladen älterer Nachrichten läuft */
    loadingOlder: false,
    /** Angefangene Entwürfe je Gespräch (ID → Text), bis zum Neuladen der Seite */
    drafts: new Map(),
    /** Telegram: Die erste Verlaufsseite des offenen Gesprächs ist da (bestimmt hasMore) */
    historyLoaded: false,
    /** IDs, die beim nächsten Zeichnen kurz einblenden */
    fresh: new Set(),
    /** Kalendertag des letzten Zeichnens und Timer auf Mitternacht (Issue #186) */
    renderedDay: "",
    dayTimer: null,
    /** Nachrichten des aktuellen Gesprächs, nach createdAt sortiert */
    messages: [],
    running: false,
    /** Eine Rückfrage des laufenden Turns wartet auf die eingetippte Antwort */
    awaiting: false,
    /** Kennung dieser Rückfrage; geht mit der Antwort zurück an den Server */
    approvalId: null,
    sending: false,
    stopping: false,
    busy: false,
    /** Zählt Gesprächswechsel; ältere Antworten werden verworfen */
    generation: 0,
    /** Zählt status-Ereignisse, um sie gegen die Antwort auf POST abzugleichen */
    statusSeq: 0,
    events: null,
    reconnectTimer: null,
    reconnectDelay: 1000,
    /** true, solange die SSE-Verbindung offen ist */
    connected: false,
    /** Wiederholung des Verlaufabgleichs nach einem Fehlschlag */
    syncTimer: null,
    syncDelay: 1000,
    leaving: false,
    /** Agenten für neue Gespräche; bis GET /api/agents antwortet nur General */
    agents: [{ name: "general", label: "General" }],
    defaultAgent: "general",
    /** Version des übernommenen Agenten-Katalogs ({ boot, seq }, Issue #51) */
    agentsRevision: null,
    /** Auswahl des Agenten unter „Neues Gespräch" offen, markierter Eintrag */
    pickerOpen: false,
    pickerIndex: 0,
    /** Titel wird in der Kopfzeile bearbeitet bzw. gerade gespeichert */
    editingTitle: false,
    renaming: false,
    /** Offenes Menü: { place: "header" | "entry", id, confirm, focus } oder null */
    menu: null,
    /** ID des Gesprächs, das gerade gelöscht wird */
    deleting: null,
    /** ID des Topics, das gerade geschlossen oder geöffnet wird */
    closing: null,
    /** In diesem Browser angelegte Topics: stehen oben, bis sie Aktivität haben (Issue #30) */
    pinned: new Set(),
    /**
     * Rechte des Bots in der Gruppe (GET /api/telegram/rights):
     * { status: "loading" | "ok" | "failed", group, manageTopics, deleteMessages, error, at } oder null
     */
    rights: null,
    /** ID des Topics, dessen Agent gerade geändert wird (Issue #38) */
    changingAgent: null,
    /**
     * Zählt bestätigte Änderungen an Einträgen (Agent, Name, geschlossen), die
     * applyConversation übernimmt. Eine Liste, die vorher angefragt wurde,
     * kann sie noch nicht enthalten und wird neu geholt statt übernommen
     * (dieselbe Befundklasse wie Codex Runde 4 bis 7 zu PR #43).
     */
    entryChanges: 0,
    /** Die Einstellungen wurden aus dieser Seite geöffnet: Zurück geht einen Verlaufsschritt zurück */
    settingsPushed: false,
    /** Zurück-Knopf gedrückt, der Schritt zurück steht noch aus */
    closingSettings: false,
    /** Befehle aus GET /api/commands (Issue #77); null bis zur ersten Antwort */
    commands: null,
    /** "idle" | "loading" | "ok" | "failed" */
    commandsStatus: "idle",
    /** Befehlsliste über der Eingabe offen, Treffer und markierter Eintrag */
    commandOpen: false,
    commandMatches: [],
    commandIndex: 0,
    /** Auswahl per Pfeiltaste verschoben: nur dann bleibt sie in Web-Gesprächen beim Neuaufbau der Liste stehen */
    commandMoved: false,
    /** Eingabe, bei der die Liste per Escape oder Auswahl geschlossen wurde; bleibt zu, bis sich der Text ändert */
    commandDismissed: null,
    /**
     * Anhänge vor dem Senden je Gespräch (ID → Liste), bis zum Neuladen der
     * Seite (Issue #73). Hochgeladene gehören zu ihrem Gespräch und behalten
     * ihre Upload-ID, auch wenn inzwischen ein anderes offen ist.
     * Eintrag: { key, file, name, size, kind, preview, status, id, error };
     * status "ready" | "uploading" | "done" | "error"
     */
    attachments: new Map(),
    attachmentSeq: 0,
    /** Laufende Sprachaufnahme (Issue #109): { phase, conversationId, stream, recorder, … } oder null */
    recording: null,
    /** Sprechmodi aus GET /api/voice (Issue #250); null, solange nichts geladen ist oder der Status fehlt */
    voice: null,
    /** Ziehen über dem Chat: Zähler für dragenter/dragleave der Kindelemente */
    dragDepth: 0,
    /**
     * Neue Version (Issue #111): loaded aus dem Meta-Tag (ohne ihn keine
     * Prüfung), available sobald der Server eine andere nennt. checking: die
     * laufende Anfrage, gleichzeitige Anlässe teilen sie. lastCheck für die
     * Minutengrenze beim Sichtbarwerden, deferTimer holt eine gebremste
     * Prüfung nach. risks: offene Rückfrage vor dem Neuladen (Texte) oder null.
     */
    update: {
      loaded: pageUiVersion(document.getElementById("ui-version")),
      available: false,
      checking: null,
      lastCheck: -Infinity,
      deferTimer: null,
      risks: null,
      /** Registrierung des Service Workers (Issue #224) oder null */
      registration: null,
    },
    /** Die Live-Verbindung des Gesprächs war weg: beim nächsten open die Version prüfen */
    eventsLost: false,
    /**
     * Geteilter Inhalt aus dem Teilen-Menü (Issue #229), bis er gesendet ist:
     * { id, meta, files, text, conversationId (null: noch in keinem
     * Gespräch), itemKeys (Anhänge daraus), textAdded (an den Entwurf
     * gehängt), moving („Anderes Gespräch" gewählt), summary, release }
     */
    shared: null,
    /** Menü der Büroklammer (Kamera, Datei) offen, nur auf Touch-Geräten (Issue #229) */
    attachMenu: false,
    /** Beginn einer Berührung für das Wischen (Issue #229): { x, y } oder null */
    touch: null,
    /** Der Verlauf stand zuletzt ganz unten: bleibt es, wenn die Tastatur den Platz verkleinert */
    pinnedBottom: true,
    /** Abmelden läuft: beim Verlassen keine Entwürfe sichern */
    loggingOut: false,
    /** Übernahmen laufen nacheinander */
    shareQueue: Promise.resolve(),
    /** Schon übernommene Übergaben: nie ein zweites Mal */
    shareTaken: new Set(),
    /** Nachsehen, solange der Worker noch schreibt (scheduleShareRetry) */
    shareRetryTimer: null,
    shareRetries: 0,
    /** Sichern und Verwerfen der Entwürfe im Gerät laufen nacheinander */
    draftStashQueue: Promise.resolve(),
    /** Nummer der letzten eigenen Sicherung im Gerät */
    draftStashGen: 0,
    /** Was zuletzt vollständig im Gerät liegt; gleicher Stand wird nicht neu geschrieben */
    draftStashSig: null,
    /** Beschreibung des eigenen Stands im Gerät; fehlt sie, hat ein anderes Fenster ihn übernommen */
    draftStashMeta: null,
    /** Gespräche im eigenen Stand im Gerät */
    draftStashConversations: new Set(),
    /**
     * Gespräche, deren Stand ein anderes Fenster übernommen hat: der Inhalt
     * lebt dort weiter. Bis zum Sichtbarwerden sichert dieses Fenster nur noch
     * die übrigen (etwa ein Gespräch, dessen Senden inzwischen zu Ende ist).
     */
    draftStashGone: new Set(),
    /** Übernommener Stand nannte ein Gespräch, das ein anderes Fenster gerade sendet */
    draftsSendingElsewhere: false,
    /** Übernahme gesicherter Entwürfe beim Laden; Start und Teilen warten darauf */
    draftRestore: Promise.resolve(),
    /** Senden läuft: { conversation, text }; dieses Gespräch kommt nicht in die Sicherung */
    sendingNow: null,
  };

  const touchInput = window.matchMedia && window.matchMedia("(pointer: coarse)").matches;
  // matches bleibt bei Drehen und Fensterwechsel aktuell (Issue #593).
  const drawerMedia = window.matchMedia ? window.matchMedia(DRAWER_QUERY) : null;
  /**
   * Zurück am Handy (Issue #229): unter 56rem bekommen Gesprächsliste,
   * Gespräch und offene Schublade eigene Verlaufseinträge, damit Zurück
   * erst die Schublade schließt, dann zur Liste führt und erst danach die
   * App verlässt. Am Rechner bleibt der Verlauf wie er ist.
   */
  const nav = !!(
    window.history &&
    typeof window.history.pushState === "function" &&
    typeof window.history.replaceState === "function" &&
    typeof window.history.back === "function" &&
    window.matchMedia &&
    window.matchMedia(DRAWER_QUERY).matches
  );
  // Mikrofon nur im sicheren Kontext (Issue #109); einmal beim Laden geprüft
  const canRecord = recordingSupported(window);

  function goToLogin() {
    reportPresence({ gone: true });
    state.leaving = true;
    discardRecording();
    hangUpTalk();
    hangUpCall();
    closeEvents();
    closeActivity();
    // Direktlink (Issue #226) übersteht die Anmeldung, auch einer, der gerade
    // geöffnet wird (Adresse schon geleert oder aus einer Benachrichtigung)
    const hash = state.linkTarget ? conversationLinkHash(state.linkTarget) : window.location.hash;
    window.location.href = "/login" + keptHash(hash);
  }

  async function api(method, path, body) {
    const res = await fetch(path, {
      method,
      credentials: "same-origin",
      headers: body === undefined ? {} : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return apiResult(res);
  }

  /** Antwort des Servers lesen; 401 führt zur Anmeldung */
  async function apiResult(res) {
    if (res.status === 401) {
      goToLogin();
      throw new Error("Nicht angemeldet");
    }
    let data = null;
    try {
      data = await res.json();
    } catch {
      // keine JSON-Antwort
    }
    return { status: res.status, ok: res.ok, data };
  }

  const conversationFiles = window.TyboConversationFiles?.create({ api, fileCard,
    attachmentCard: file => fileCardElement(file, file.expired ? null : file.url, file.expired ? null : file.previewUrl), sourceLabel: noticeSourceLabel,
    showMessage: entry => revealFileMessage(entry, { state, el, loadOlder, showConnection }) }) ?? missingConversationFiles(state.update, showUpdate);

  // --- Anzeige ---------------------------------------------------------------

  function nearBottom() {
    return el.log.scrollHeight - el.log.scrollTop - el.log.clientHeight < 80;
  }

  function scrollToBottom() {
    el.log.scrollTop = el.log.scrollHeight;
  }

  function renderMessages() {
    const agent = state.conversation ? state.conversation.agent : "";
    const fragment = document.createDocumentFragment();
    beginHistoryPlayers();
    for (const m of state.messages) {
      const node = messageElement(m, agent, choiceUi);
      if (m.id) node.setAttribute("data-message-id", m.id);
      if (m.id && state.fresh.has(m.id)) node.setAttribute("data-fresh", "");
      fragment.appendChild(node);
    }
    state.fresh.clear();
    el.messages.replaceChildren(fragment);
    releaseHistoryPlayers(true);
    el.empty.hidden = state.messages.length > 0;
    // Ohne Gespräch (Issue #30): nichts wird angelegt, der Leerzustand bietet „Neues Gespräch" an
    el.emptyNew.hidden = !!state.conversation;
    if (!state.conversation) {
      el.emptyTitle.textContent = "Noch kein Gespräch";
      el.emptyText.textContent = state.telegramConfigured && state.telegram.chatId
        ? "Leg ein neues Gespräch an. Es erscheint auch als Topic in Telegram."
        : "Leg ein neues Gespräch an.";
    }
    el.loadOlder.hidden = !(isTelegram() && state.hasMore);
    el.loadOlder.disabled = state.loadingOlder;
    el.loadOlder.textContent = state.loadingOlder ? "Lädt …" : "Ältere Nachrichten laden";
    watchDayChange();
  }

  // --- Zeitstempel über Mitternacht (Issue #186) ------------------------------

  /**
   * Bleibt die Seite über Mitternacht offen, wird aus „21:08" am neuen Tag
   * „gestern 21:08": einmal kurz nach Mitternacht neu zeichnen. Im
   * Hintergrund pausieren Timer, deshalb prüft auch das Zurückkehren in den
   * Tab (refreshDay). Kein Dauer-Polling.
   */
  function watchDayChange() {
    const now = Date.now();
    const today = localDay(now);
    // Schon für heute gestellt: nicht bei jedem Zeichnen neu
    if (state.dayTimer && state.renderedDay === today) return;
    state.renderedDay = today;
    if (state.dayTimer) clearTimeout(state.dayTimer);
    state.dayTimer = setTimeout(() => {
      state.dayTimer = null;
      refreshDay();
    }, msUntilNextDay(now));
  }

  /** Neuer Kalendertag seit dem letzten Zeichnen: Verlauf neu zeichnen */
  function refreshDay() {
    if (localDay(Date.now()) !== state.renderedDay) renderMessages();
  }

  // --- Rückfragen (Issue #115) ----------------------------------------------

  /** Aktionen für choiceElement */
  const choiceUi = {
    pending: state.choicePending,
    errors: state.choiceErrors,
    notices: state.choiceNotices,
    pick: (id, key) => void pickChoice(id, key),
    open: id => openById(id),
  };

  /**
   * Rückfrage einer Nachricht mit dem bekannten Endzustand; ein Endzustand
   * wird nie wieder offen. Nur „Abgelaufen" darf ein gemeldetes Erledigt
   * noch ersetzen: eine abgelaufene Frage lässt sich nicht mehr entscheiden,
   * ein späteres done heißt also, das Abgelaufen war falsch.
   */
  function settledChoice(choice) {
    const valid = choiceOrNull(choice);
    if (!valid) return null;
    if (valid.state !== "open") {
      const known = state.choiceFinal.get(valid.id);
      if (!known || (known.state === "expired" && valid.state === "done")) {
        state.choiceFinal.set(valid.id, { state: valid.state, result: valid.result });
      }
    }
    const final = state.choiceFinal.get(valid.id);
    if (!final) return valid;
    const settled = { id: valid.id, state: final.state, options: [] };
    if (final.result) settled.result = final.result;
    if (valid.elsewhere) settled.elsewhere = valid.elsewhere;
    return settled;
  }

  function sameChoice(a, b) {
    return JSON.stringify(a || null) === JSON.stringify(b || null);
  }

  /**
   * Nachricht mit geprüfter Rückfrage (Endzustand beachtet). choiceId ohne
   * choice heißt: das Register war beim Server nicht lesbar. Die Kennung
   * bleibt dann stehen, damit syncChoices den Stand nachholen kann.
   */
  function withChoice(m) {
    const { choice: raw, choiceId, ...rest } = m;
    if ("choice" in m) {
      const choice = settledChoice(raw);
      return choice ? Object.assign(rest, { choice }) : rest;
    }
    return unresolvedChoiceId(m) ? Object.assign(rest, { choiceId }) : rest;
  }

  /** Kennung einer Rückfrage, deren Stand noch fehlt, sonst "" */
  function unresolvedChoiceId(m) {
    return !m.choice && typeof m.choiceId === "string" && CHOICE_ID_PATTERN.test(m.choiceId) ? m.choiceId : "";
  }

  /**
   * Neuer Zustand einer Rückfrage (SSE choice, Antwort auf den Klick): gilt
   * für jede Nachricht im offenen Gespräch mit dieser Frage. true, wenn sich
   * etwas geändert hat.
   */
  function applyChoice(value) {
    const choice = choiceOrNull(value);
    if (!choice) return false;
    if (choice.state !== "open") settledChoice(choice);
    let changed = false;
    state.messages = state.messages.map(m => {
      // Stand noch nicht gelesen (Register war nicht lesbar): jetzt übernehmen
      if (unresolvedChoiceId(m) === choice.id) {
        changed = true;
        const { choiceId: _id, ...rest } = m;
        return Object.assign(rest, { choice: settledChoice(choice) });
      }
      if (!m.choice || m.choice.id !== choice.id) return m;
      // Aus Sicht dieser Nachricht: ein Verweis auf ein anderes Gespräch bleibt
      const next = settledChoice(Object.assign({}, choice, m.choice.elsewhere ? { elsewhere: m.choice.elsewhere, options: [] } : {}));
      if (sameChoice(next, m.choice)) return m;
      changed = true;
      return Object.assign({}, m, { choice: next });
    });
    if (changed) {
      const stick = nearBottom();
      renderMessages();
      if (stick) scrollToBottom();
    }
    return changed;
  }

  /**
   * Klick auf einen Knopf: genau ein POST, solange er läuft sind alle Knöpfe
   * der Frage gesperrt. 200 und 409 bringen den Endzustand, 404 heißt: hier
   * nicht (mehr) entscheidbar. Andere Fehler geben die Knöpfe wieder frei.
   */
  async function pickChoice(id, key) {
    const conversation = state.conversation;
    if (!conversation || state.choicePending.has(id) || state.choiceFinal.has(id)) return;
    const message = state.messages.find(m => m.choice && m.choice.id === id);
    if (!message || message.choice.state !== "open" || !message.choice.options.some(o => o.key === key)) return;
    state.choicePending.add(id);
    state.choiceErrors.delete(id);
    state.choiceNotices.delete(id);
    renderMessages();
    let error = "";
    try {
      const { status, data } = await api("POST", "/api/conversations/" + conversation.id + "/choices/" + encodeURIComponent(id), { option: key });
      if (data && data.choice) {
        settledChoice(data.choice);
        if (typeof data.message === "string" && data.message) state.choiceNotices.set(id, data.message);
      }
      else if (status === 404 || (data && data.expired)) settledChoice({ id, state: "expired", options: [] });
      else error = data && typeof data.error === "string" && data.error ? data.error : "Die Auswahl ist fehlgeschlagen.";
    } catch {
      error = "Server nicht erreichbar.";
    } finally {
      state.choicePending.delete(id);
    }
    if (error && !state.choiceFinal.has(id)) state.choiceErrors.set(id, error);
    else state.choiceErrors.delete(id);
    // Nur das jetzt offene Gespräch neu zeichnen; der Endzustand gilt dort, wo die Frage steht
    const final = state.choiceFinal.get(id);
    if (!(final && applyChoice(Object.assign({ id, options: [] }, final)))) renderMessages();
  }

  /**
   * Knopf in der Freigabe-Zeile des Telefonhörers (Issue #259): derselbe POST
   * wie im Verlauf, für das Gespräch des Telefonats. Den neuen Stand bringt
   * der Server (approval ohne diese Frage); der Verlauf übernimmt das Ergebnis.
   */
  async function pickCallChoice(id, key) {
    const view = callMode ? callMode.view() : null;
    const conversationId = view && view.conversationId;
    if (!conversationId || state.callChoicePending.has(id)) return;
    state.callChoicePending.add(id);
    state.callChoiceErrors.delete(id);
    renderCall();
    let error = "";
    try {
      const { status, data } = await api("POST", "/api/conversations/" + conversationId + "/choices/" + encodeURIComponent(id), { option: key });
      if (data && data.choice) settledChoice(data.choice);
      else if (status === 404 || (data && data.expired)) settledChoice({ id, state: "expired", options: [] });
      else error = data && typeof data.error === "string" && data.error ? data.error : "Die Auswahl ist fehlgeschlagen.";
    } catch {
      error = "Server nicht erreichbar.";
    } finally {
      state.callChoicePending.delete(id);
    }
    if (error) state.callChoiceErrors.set(id, error);
    else state.callChoiceErrors.delete(id);
    const final = state.choiceFinal.get(id);
    if (final && state.conversation && state.conversation.id === conversationId) applyChoice(Object.assign({ id, options: [] }, final));
    renderCall();
  }

  /** Gespräch aus einem Verweis öffnen (Kopie einer Web-Frage im Direktchat) */
  function openById(id) {
    const target = findConversation(id);
    if (target) openConversation(target);
  }

  /** Fügt Nachrichten ein, ohne doppelte IDs; true, wenn etwas neu war oder sich eine Rückfrage geändert hat. */
  function mergeMessages(list, prepend = false) {
    let changed = false, inserted = 0;
    for (const raw of list) {
      if (!raw || typeof raw !== "object") continue;
      const m = withChoice(raw);
      const i = m.id ? state.messages.findIndex(x => x.id === m.id) : -1;
      if (i >= 0) {
        // Bekannte Nachricht: nur der Zustand ihrer Rückfrage kann sich ändern.
        // Ohne lesbaren Stand (nur choiceId) bleibt der bisherige stehen.
        const old = state.messages[i];
        if (m.choice && !sameChoice(old.choice, m.choice)) {
          const { choiceId: _id, ...rest } = old;
          state.messages[i] = Object.assign(rest, { choice: m.choice });
          changed = true;
        } else if (m.choiceId && !old.choice && !old.choiceId) {
          state.messages[i] = Object.assign({}, old, { choiceId: m.choiceId });
        }
        continue;
      }
      state.messages.splice(prepend ? inserted++ : state.messages.length, 0, m);
      changed = true;
    }
    if (changed) {
      state.messages.sort((a, b) => {
        const ka = timeKey(a.createdAt);
        const kb = timeKey(b.createdAt);
        return ka < kb ? -1 : ka > kb ? 1 : 0;
      });
    }
    return changed;
  }

  function addMessages(list) {
    conversationFiles.live(list);
    for (const m of list) {
      if (m && m.id && !state.messages.some(x => x.id === m.id)) state.fresh.add(m.id);
    }
    if (mergeMessages(list)) {
      renderMessages();
      scrollToBottom();
      // Eine gerade eingetroffene Frage kann das Senden freigeben
      updateControls();
      // Sprechmodus (Issue #250): die Antwort auf die eigene Äußerung kann dabei sein
      if (speechMode) speechMode.messagesChanged();
    }
  }

  /** Meldung ohne Nachrichten-ID (z.B. Speichern fehlgeschlagen), nur lokal. */
  function addLocalError(text) {
    addMessages([{ id: "lokal-" + Date.now() + "-" + Math.random().toString(36).slice(2), role: "error", text, createdAt: new Date().toISOString() }]);
  }

  /** Fehlermeldung im offenen Gespräch; ohne Gespräch im Hinweisbalken */
  function reportError(text) {
    if (state.conversation) addLocalError(text);
    else showConnection(text);
  }

  /**
   * Eine Freigabe darf nur beantwortet werden, wenn die Frage mit genau dieser
   * Kennung schon im Verlauf steht. Sonst könnte ein „ja" zur sichtbaren alten
   * Frage eine neuere, noch nicht angezeigte Frage freigeben. Seit Issue #116
   * ist die Kennung die Register-ID der Rückfrage (choice.id bzw. choiceId,
   * in Telegram-Gesprächen kommt die Nachricht über den Nachrichtenspeicher).
   */
  function approvalShown() {
    const id = state.approvalId;
    return !!id && state.messages.some(m => m && (m.approvalId === id || m.choiceId === id || (!!m.choice && m.choice.id === id)));
  }

  /** Offenes Gespräch ist ein geschlossenes Topic: Schreiben gesperrt (Issue #30) */
  function isClosed() {
    return !!state.conversation && state.conversation.closed === true;
  }

  function updateControls() {
    const focusedVoice = [el.record, el.talk, el.call].some(button => !button.hidden && document.activeElement === button);
    // Wie beim Senden zählen reine Leerzeichen nicht als Text. Nur die
    // Startknöpfe weichen; Aufnahmezeile und Sprachbereiche bleiben bedienbar.
    const compact = !!drawerMedia?.matches && !!el.input.value.trim();
    const answerable = state.awaiting && approvalShown();
    const closed = isClosed();
    // Lesende Motorabfragen und Steuerbefehle dürfen auch während einer Antwort raus.
    const urgentTyped = state.running && isUrgentCommand(el.input.value);
    const locked = (state.running && !answerable && !urgentTyped) || state.sending || state.busy || !state.conversation || closed;
    // Anhänge allein reichen zum Senden (Issue #73)
    el.send.disabled = locked || (!el.input.value.trim() && !currentAttachments().length);
    // Geschlossenes Topic oder gar kein Gespräch: Eingabe aus, beim Topic mit Hinweis
    el.input.disabled = closed || !state.conversation;
    el.closedNote.hidden = !closed;
    el.activity.hidden = !state.running;
    // Während der Arbeit wird Senden zu Stopp; bei einer offenen Freigabe-Frage
    // stehen beide da: Senden für die Antwort, Stopp bricht den Turn ab
    el.stop.hidden = !state.running;
    el.send.hidden = state.running && !answerable && !urgentTyped;
    el.stop.disabled = state.stopping;
    el.stop.setAttribute("aria-label", state.stopping ? "Wird gestoppt" : "Stopp");
    el.newChat.disabled = state.busy;
    // Büroklammer in jedem offenen Gespräch (Issue #112), gesperrt im geschlossenen Topic und beim Senden
    el.attach.hidden = !state.conversation;
    el.attach.disabled = closed || state.sending;
    // Mikrofon rechts neben Senden/Stopp, wo auch Anhänge gehen (Issue #109), nur im sicheren Kontext
    const recording = state.recording;
    const recorderShown = !!recording && recording.phase !== "requesting";
    // Sprechmodus (Issue #250): solange er läuft, ersetzt sein Bereich die Eingabebox
    const talking = talkActive();
    // Telefonhörer (Issue #258): ebenso; Aufnahme, Sprechmodus und Telefonhörer schließen sich aus
    const calling = callActive();
    el.record.hidden = !canRecord || el.attach.hidden || recorderShown || compact;
    el.record.disabled = closed || state.sending || !!recording || talking || calling;
    el.recorder.hidden = !recorderShown;
    // Knopf „Sprechen": nur mit bereitem Modus in einem Browser, der ihn kann; gesperrt ohne Gespräch,
    // im geschlossenen Topic, beim Senden und während einer Aufnahme
    el.talk.hidden = !talkMode() || recorderShown || compact;
    el.talk.disabled = !state.conversation || closed || state.sending || !!recording || talking || calling;
    // Knopf „Telefonhörer": nur mit modes.call.ready in einem Browser, der ihn kann; sonst gibt es ihn nicht
    el.call.hidden = !callStatus() || recorderShown || compact;
    el.call.disabled = !state.conversation || closed || state.sending || !!recording || talking || calling;
    el.box.hidden = talking || calling;
    if (recorderShown) {
      // Während der Aufnahme: Zeit, Stopp und Verwerfen statt Feld, Büroklammer und Senden
      el.input.hidden = true;
      el.attach.hidden = true;
      el.send.hidden = true;
      el.recorderStop.disabled = recording.phase !== "recording";
    } else {
      el.input.hidden = false;
    }
    // Auch ein eingesetzter Entwurf kann den fokussierten Knopf ausblenden.
    // Vorhandenen Fokus im Feld oder in einem Sprachbereich nicht versetzen.
    if (compact && focusedVoice && !recorderShown && !talking && !calling && !el.input.disabled) el.input.focus();
    renderEngineMenu();
  }

  function setRunning(running, awaiting, approvalId) {
    const wasRunning = state.running;
    state.running = !!running;
    state.approvalId = state.running && awaiting && typeof approvalId === "string" ? approvalId : null;
    state.awaiting = !!state.approvalId;
    if (!state.running) {
      state.stopping = false;
      el.progress.replaceChildren();
    }
    if (state.running && !wasRunning) {
      el.progress.replaceChildren();
      el.activityText.textContent = brandName() + " denkt nach …";
      scrollToBottom();
    }
    if (state.awaiting) el.activityText.textContent = "Wartet auf deine Antwort";
    updateControls();
    // Sprechmodus (Issue #250): Stand des Turns, aus Ereignis, Abgleich oder Senden
    if (speechMode) speechMode.status(state.running, state.awaiting);
  }

  function addProgress(kind, text) {
    const stick = nearBottom();
    el.progress.appendChild(progressItem(kind, text));
    el.activityText.textContent = activityLabel(kind, text);
    // Sprechmodus (Issue #250): „Denkt …" zeigt den jüngsten Schritt
    if (speechMode) speechMode.progress(el.activityText.textContent);
    if (stick) scrollToBottom();
  }

  /** Verbindungsbalken; ohne Text bleibt ein Hinweis zum Direktlink (Issue #226) stehen, bis das Gespräch wechselt */
  function showConnection(text) {
    const shown = text || state.linkNotice || "";
    el.connection.textContent = shown;
    el.connection.hidden = !shown;
  }

  function showLinkNotice() {
    state.linkNotice = UNKNOWN_LINK_TEXT;
    showConnection("");
  }

  function autosize() { autosizeInput(el.input); }

  // --- Gespräch laden --------------------------------------------------------

  /** Holt den Verlauf; wirft bei Netzwerk- und HTTP-Fehlern. */
  async function loadMessages() {
    const conversation = state.conversation;
    if (!conversation) return;
    const generation = state.generation;
    const seq = state.statusSeq;
    // Sprechmodus (Issue #250): ein Abgleich, der vor der Annahme einer Äußerung begann, entscheidet dort nichts
    const speechMark = speechMode ? speechMode.mark() : 0;
    const { ok, status, data } = await api("GET", "/api/conversations/" + conversation.id + "/messages");
    if (generation !== state.generation) return;
    // Gespräch oder Topic inzwischen gelöscht (anderer Browser)? Nur wenn es
    // auch in der Liste fehlt, sonst wie jeder Fehler: später neu versuchen.
    // Direktchat und General verschwinden nie.
    if (status === 404 && canRenameId(conversation.id) && (await confirmGone(conversation.id))) {
      if (generation === state.generation) void conversationGone(conversation.id);
      return;
    }
    if (!ok || !data) throw new Error("Verlauf nicht geladen (Fehler " + status + ")");
    if (isTelegramId(conversation.id)) {
      // Telegram: jüngste Seite dazumischen, nicht ersetzen. Nachgeladene
      // ältere Seiten und per SSE Gekommenes (auch reine Live-Meldungen wie
      // „Abgebrochen.") bleiben; gleiche IDs (msgId) erscheinen nur einmal.
      const list = Array.isArray(data.messages) ? data.messages : [];
      mergeMessages(list);
      // Ob es Älteres gibt, sagt nur die erste Seite; ein Abgleich später
      // sieht nur die jüngsten und darf den Nachlade-Knopf nicht verstecken
      if (!state.historyLoaded) {
        state.historyLoaded = true;
        state.hasMore = !!data.hasMore && list.length > 0;
      }
      renderMessages();
      scrollToBottom();
      if (seq === state.statusSeq) setRunning(!!data.running);
      else updateControls();
      if (speechMode) speechMode.synced(state.running, speechMark);
      return;
    }
    // Neu geladen: Server-Stand ist maßgeblich, später per SSE Gekommenes bleibt.
    // War eine Rückfrage beim Server nicht lesbar (nur choiceId), bleibt der
    // bisher gezeigte Stand, bis syncChoices den aktuellen bringt.
    const list = Array.isArray(data.messages) ? data.messages : [];
    const known = new Set(list.map(m => m && m.id));
    const later = state.messages.filter(m => !known.has(m.id) && !String(m.id).startsWith("lokal-"));
    const before = new Map(state.messages.map(m => [m.id, m]));
    state.messages = [];
    mergeMessages(list.map(m => {
      const old = m && !m.choice && m.choiceId ? before.get(m.id) : null;
      if (!old || !old.choice || old.choice.id !== m.choiceId) return m;
      const { choiceId: _id, ...rest } = m;
      return Object.assign(rest, { choice: old.choice });
    }));
    mergeMessages(later);
    renderMessages();
    scrollToBottom();
    // Kam zwischendurch ein status-Ereignis, ist es aktueller als diese Antwort
    if (seq === state.statusSeq) setRunning(!!data.running, !!data.awaiting, data.approvalId);
    else updateControls();
    if (speechMode) speechMode.synced(state.running, speechMark);
  }

  function clearSyncTimer() {
    if (state.syncTimer) clearTimeout(state.syncTimer);
    state.syncTimer = null;
  }

  /**
   * Stand aller Rückfragen, die im geladenen Verlauf noch offen stehen
   * (Issue #115). Der Verlauf bringt nur die jüngste Seite; Fragen auf älteren,
   * nachgeladenen Seiten, die in einer Verbindungslücke entschieden wurden,
   * kämen sonst nie an. Wirft bei Fehlern, dann wiederholt syncMessages.
   */
  async function syncChoices() {
    const conversation = state.conversation;
    if (!conversation) return;
    const generation = state.generation;
    const ids = [];
    for (const m of state.messages) {
      // Offene Fragen und solche, deren Stand beim Laden nicht lesbar war
      const unresolved = unresolvedChoiceId(m);
      const id = unresolved || (m.choice && m.choice.state === "open" && !state.choiceFinal.has(m.choice.id) ? m.choice.id : "");
      if (id && !ids.includes(id)) ids.push(id);
    }
    for (let i = 0; i < ids.length; i += CHOICE_SNAPSHOT_MAX) {
      const part = ids.slice(i, i + CHOICE_SNAPSHOT_MAX);
      const { ok, status, data } = await api(
        "GET",
        "/api/conversations/" + conversation.id + "/choices?ids=" + part.map(encodeURIComponent).join(",")
      );
      if (generation !== state.generation) return;
      if (!ok || !data || !Array.isArray(data.choices)) throw new Error("Rückfragen nicht geladen (Fehler " + status + ")");
      for (const choice of data.choices) applyChoice(choice);
    }
  }

  /**
   * Gleicht den Verlauf mit dem Server ab und wiederholt das bei Fehlern, bis
   * es klappt. Der Hinweis bleibt stehen, bis ein Abgleich bei offener
   * Verbindung gelungen ist.
   */
  async function syncMessages() {
    const generation = state.generation;
    clearSyncTimer();
    try {
      await loadMessages();
      if (generation !== state.generation) return;
      await syncChoices();
      if (generation !== state.generation) return;
      state.syncDelay = 1000;
      if (state.connected) showConnection("");
      return true;
    } catch {
      if (generation !== state.generation || state.leaving) return;
      if (state.connected) showConnection("Verlauf konnte nicht geladen werden, neuer Versuch läuft");
      clearSyncTimer();
      const delay = state.syncDelay;
      state.syncDelay = Math.min(delay * 2, RECONNECT_MAX_MS);
      state.syncTimer = setTimeout(() => {
        state.syncTimer = null;
        if (generation === state.generation && !state.leaving) void syncMessages();
      }, delay);
    }
  }

  /**
   * Telegram: lädt die Seite vor der ältesten geladenen Nachricht. Cursor ist
   * createdAt|id, mit unveränderten Mikrosekunden und URL-kodiert. Die
   * sichtbare Stelle bleibt stehen: Der Abstand zum unteren Ende des
   * Verlaufs ist vor und nach dem Voranstellen gleich. Doppelklicks und
   * Antworten, die erst nach einem Gesprächswechsel eintreffen, bleiben ohne Wirkung.
   */
  const loadOlder = createOlderMessageLoader({ state, el, isTelegram, renderMessages, api, showConnection, mergeMessages, syncMessages, unresolvedChoiceId });
  const live = createLiveResume({ state, el, showConnection, connectEvents, connectActivity });
  const parse = parseEventData;

  // --- Seitenleiste ---------------------------------------------------------

  function conversationTitle(conversation) {
    return String((conversation && conversation.title) || "Neues Gespräch");
  }

  /** Offenes Gespräch ist ein Telegram-Gespräch (Direktchat oder Topic) */
  function isTelegram() {
    return !!state.conversation && isTelegramId(state.conversation.id);
  }

  /**
   * Ein Eintrag der Seitenleiste. Titel und Namen nur als Text; Telegram-
   * Einträge zeigen rechts die letzte Aktivität.
   */
  function conversationItem(c, withTime) {
    const li = document.createElement("li");
    const button = document.createElement("button");
    button.className = "conversation";
    button.setAttribute("type", "button");
    button.setAttribute("data-id", String(c.id));
    if (state.conversation && c.id === state.conversation.id) button.setAttribute("aria-current", "true");
    const title = document.createElement("span");
    title.className = "conversation-title";
    title.textContent = conversationTitle(c);
    button.appendChild(title);
    const meta = document.createElement("span");
    meta.className = "conversation-meta";
    meta.setAttribute("data-agent", String(c.agent || "general"));
    const dot = document.createElement("span");
    dot.className = "agent-dot";
    meta.appendChild(dot);
    const name = document.createElement("span");
    name.textContent = agentLabel(c.agent) || "General";
    meta.appendChild(name);
    // Geschlossenes Topic: gedämpft, mit Schloss und Namen für Screenreader
    if (c.closed === true) {
      button.setAttribute("data-closed", "true");
      const lock = document.createElement("span");
      lock.className = "closed-mark";
      lock.setAttribute("role", "img");
      lock.setAttribute("aria-label", "geschlossen");
      lock.setAttribute("title", "Geschlossen");
      const icon = lockIcon();
      if (icon) lock.appendChild(icon);
      meta.appendChild(lock);
    }
    if (withTime) {
      const when = relativeTime(isTelegramId(c.id) ? c.lastActivity : c.updatedAt);
      if (when) {
        const time = document.createElement("span");
        time.className = "conversation-time";
        time.textContent = when;
        meta.appendChild(time);
      }
    }
    // Neue Nachricht, seit das Gespräch zuletzt offen war: neutraler Punkt, kein Akzentblau
    if (state.unread.has(c.id) && !(state.conversation && state.conversation.id === c.id)) {
      button.setAttribute("data-unread", "true");
      const unread = document.createElement("span");
      unread.className = "unread-dot";
      unread.setAttribute("role", "img");
      unread.setAttribute("aria-label", "neu");
      unread.setAttribute("title", "Neue Nachricht");
      meta.appendChild(unread);
    }
    button.appendChild(meta);
    button.setAttribute("data-focus-key", "open:" + c.id);
    button.addEventListener("click", () => {
      closeSidebar();
      if (!state.conversation || state.conversation.id !== c.id) openConversation(c);
      else stopShareMove();
    });
    li.appendChild(button);
    // Menü für Web-Gespräche und Topics außer General (Direktchat und General nicht)
    if (canRenameId(c.id)) {
      li.className = "conversation-row";
      const open = !!state.menu && state.menu.place === "entry" && state.menu.id === c.id;
      const more = document.createElement("button");
      more.className = "icon-button entry-menu";
      more.setAttribute("type", "button");
      more.setAttribute("aria-label", "Optionen für " + conversationTitle(c));
      more.setAttribute("aria-expanded", open ? "true" : "false");
      more.setAttribute("data-focus-key", "menu:" + c.id);
      const icon = moreIcon();
      if (icon) more.appendChild(icon);
      more.addEventListener("click", () => toggleMenu("entry", c.id));
      li.appendChild(more);
      if (open) li.appendChild(actionsPanel(c, "entry"));
    }
    return li;
  }

  function fillList(list, items, withTime) {
    const fragment = document.createDocumentFragment();
    for (const c of items) fragment.appendChild(conversationItem(c, withTime));
    list.replaceChildren(fragment);
  }

  /**
   * Zeichnet die drei Gruppen. Der Filter wirkt nur lokal auf die Titel.
   * Bei aktivem Filter stehen passende ältere Topics aufgeklappt da; ohne
   * Filter gilt wieder der eigene Einklappzustand. Leere Gruppen verschwinden.
   */
  function renderConversationList() {
    // Neu gezeichnete Einträge ersetzen die alten Knöpfe: Fokus danach wiederherstellen
    const focused = document.activeElement && typeof document.activeElement.getAttribute === "function"
      ? document.activeElement.getAttribute("data-focus-key")
      : null;
    renderGroups();
    if (focused && !state.menuFocus) focusKey(focused);
  }

  /** Setzt den Fokus auf das Element mit diesem data-focus-key, falls es eines gibt. */
  function focusKey(key) {
    if (!key || typeof document.querySelector !== "function") return;
    const target = document.querySelector('[data-focus-key="' + key.replace(/["\\]/g, "") + '"]');
    if (target && typeof target.focus === "function") target.focus();
  }

  function renderGroups() {
    const filter = el.filter ? el.filter.value : "";
    const filtering = !!String(filter).trim();
    const match = c => matchesFilter(conversationTitle(c), filter);

    const dm = state.telegram.dm && match(state.telegram.dm) ? [state.telegram.dm] : [];
    fillList(el.dmList, dm, true);
    el.dmGroup.hidden = dm.length === 0;

    const { recent, older } = splitTopics(state.telegram.topics, undefined, state.pinned);
    const recentShown = recent.filter(match);
    const olderShown = older.filter(match);
    fillList(el.topicList, recentShown, true);
    fillList(el.olderList, olderShown, true);
    el.topicList.hidden = recentShown.length === 0;
    const olderOpen = filtering || state.olderOpen;
    el.olderLabel.textContent = "Ältere Topics (" + olderShown.length + ")";
    el.olderToggle.hidden = filtering || olderShown.length === 0;
    el.olderToggle.setAttribute("aria-expanded", olderOpen ? "true" : "false");
    el.olderList.hidden = !olderOpen || olderShown.length === 0;
    el.topicGroup.hidden = recentShown.length + olderShown.length === 0;

    const web = state.conversations.filter(match);
    fillList(el.list, web, true);
    // Nur, wenn es (passende) Web-Gespräche gibt; neue entstehen nur ohne Forum-Gruppe (Nachtrag zu 0005, Issue #227)
    el.webGroup.hidden = web.length === 0;

    el.filterEmpty.hidden = !filtering || dm.length + recentShown.length + olderShown.length + web.length > 0;
  }

  /** Übernimmt die Antwort von GET /api/conversations; fehlendes telegram heißt: keine. */
  function applyConversationList(data) {
    state.conversations = Array.isArray(data.conversations) ? data.conversations : [];
    state.telegramConfigured = data.telegramConfigured === true;
    state.storeBackend = data.storeBackend === "supabase" ? "supabase" : "file";
    const telegram = data.telegram && typeof data.telegram === "object" ? data.telegram : {};
    state.telegram = {
      dm: telegram.dm && typeof telegram.dm === "object" && telegram.dm.id === "dm" ? telegram.dm : null,
      topics: Array.isArray(telegram.topics) ? telegram.topics.filter(t => t && isTelegramId(t.id) && t.id !== "dm") : [],
      // Chat-ID der Forum-Gruppe; fehlt sie, gilt kein Topic-Name als zugeordnet (Issue #51)
      chatId: typeof telegram.chatId === "string" && telegram.chatId ? telegram.chatId : null,
    };
    state.engineDefault = data.engine && typeof data.engine.default === "string" ? data.engine.default : null;
    state.engineTimeZone = data.engine && typeof data.engine.timeZone === "string" ? data.engine.timeZone : "UTC";
  }

  /** Eintrag mit dieser ID aus allen drei Gruppen, sonst null */
  function findConversation(id) {
    if (!id) return null;
    if (state.telegram.dm && state.telegram.dm.id === id) return state.telegram.dm;
    return state.telegram.topics.find(t => t.id === id) || state.conversations.find(c => c.id === id) || null;
  }

  /**
   * Neuer Stand eines Eintrags über den alten. closed kommt nur vom neuen:
   * Wiederöffnen liefert kein closed-Feld, ein altes closed: true darf nicht bleiben.
   * exactTitle ebenso, aber nur bei einem vollständigen Serverstand (mit title):
   * nach dem Umbenennen fehlt es dort, ein Teilstand wie { id, closed: true }
   * lässt den weiterhin gültigen exakten Namen stehen.
   */
  function mergeEntry(old, updated) {
    const base = Object.assign({}, old);
    delete base.closed;
    if (typeof updated.title === "string") delete base.exactTitle;
    return Object.assign(base, updated);
  }

  /** Neues Gespräch vorn in seine Gruppe: Topics zu den Topics (oben angeheftet), ältere Web-Gespräche zu den Web-Gesprächen */
  function addConversation(conversation) {
    if (isTelegramId(conversation.id)) {
      state.telegram.topics = [conversation].concat(state.telegram.topics.filter(t => t.id !== conversation.id));
      state.pinned.delete(conversation.id);
      state.pinned.add(conversation.id);
    } else {
      state.conversations = [conversation].concat(state.conversations.filter(c => c.id !== conversation.id));
    }
  }

  /**
   * Vorhandenes Gespräch mit der jüngsten Aktivität (Issue #867), ohne eines
   * anzulegen (Issue #30); null, wenn es gar keines gibt.
   */
  function firstExisting() {
    return pickStartConversation(state.conversations, state.telegram.dm, state.telegram.topics, { pinned: state.pinned, telegramConfigured: state.telegramConfigured });
  }

  /**
   * Nach dem Abgleich mit dem Server: Gespräche, deren letzte
   * Aktivität jünger ist als bisher bekannt (z.B. Nachricht während einer
   * Verbindungslücke), bekommen den Neu-Punkt, außer dem offenen.
   */
  function markNewerActivity(before, beforeWeb) {
    const previous = new Map();
    if (before.dm) previous.set(before.dm.id, before.dm.lastActivity);
    for (const t of before.topics) previous.set(t.id, t.lastActivity);
    for (const c of beforeWeb) previous.set(c.id, c.lastActivity);
    const after = [...(state.telegram.dm ? [state.telegram.dm] : []), ...state.telegram.topics, ...state.conversations];
    for (const entry of after) {
      if (!Number.isFinite(parseTime(entry.lastActivity))) continue;
      if (state.conversation && state.conversation.id === entry.id) continue;
      const known = previous.get(entry.id);
      if (known && timeKey(known) >= timeKey(entry.lastActivity)) continue;
      markUnread(entry.id);
    }
  }

  /** Holt die Liste neu (z.B. für den Titel nach der ersten Nachricht). */
  async function refreshConversations(createdConversation) {
    try {
      const changes = state.entryChanges;
      const { ok, data } = await api("GET", "/api/conversations");
      if (!ok || !data || !Array.isArray(data.conversations)) return;
      // Inzwischen bestätigte Änderung: diese Liste ist älter, eine neue enthält sie
      if (changes !== state.entryChanges) {
        void refreshConversations(createdConversation);
        return;
      }
      const before = state.telegram;
      const beforeWeb = state.conversations;
      applyConversationList(data);
      // Ein gerade angelegtes Gespräch kann in der Liste noch fehlen.
      if (createdConversation && !findConversation(createdConversation.id)) addConversation(createdConversation);
      markNewerActivity(before, beforeWeb);
      const current = state.conversation && findConversation(state.conversation.id);
      if (current) {
        // Agent in einem anderen Browser geändert: Sprecher älterer Antworten festhalten
        keepSpeakers(current.agent);
        // Nur die vollständige Liste ersetzt die Vorschau, auch wenn die neue fehlt.
        delete state.conversation.engineStage;
        delete state.conversation.engineChoices;
        state.conversation = mergeEntry(state.conversation, current);
        if (!state.editingTitle) el.title.textContent = conversationTitle(state.conversation);
        renderAgentChip();
        updatePlaceholder();
        updateControls();
      }
      renderConversationList();
      renderHeaderMenu();
    } catch {
      // Liste ist Beiwerk; der Chat funktioniert auch ohne
    }
  }

  /** Agent-Chip der Kopfzeile aus dem offenen Gespräch, daneben die Motor-Pille (Issue #126) */
  function renderAgentChip() {
    const conversation = state.conversation;
    el.agent.textContent = conversation ? agentLabel(conversation.agent) : "";
    el.agent.setAttribute("data-agent", String((conversation && conversation.agent) || "general"));
    renderEnginePill();
  }

  /** Vorschau nur aus dem frischen Listeneintrag; engine-Ereignisse gleichen die Liste ab. */
  function renderEnginePill() {
    if (!el.engine) return;
    const conversation = state.conversation;
    const listed = conversation ? findConversation(conversation.id) : null;
    const engine = listed && typeof listed.engine === "string" ? listed.engine : conversation && conversation.engine;
    const stage = listed && listed.engineStage;
    const text = conversation ? enginePillText(engine, state.engineDefault, stage) : "";
    const compact = conversation ? enginePillText(engine, state.engineDefault, stage, true) : "";
    el.engine.textContent = text;
    if (text !== compact) {
      el.engine.textContent = "";
      const full = document.createElement("span");
      full.className = "engine-pill-full";
      full.textContent = text;
      const short = document.createElement("span");
      short.className = "engine-pill-compact";
      short.textContent = compact;
      el.engine.appendChild(full);
      el.engine.appendChild(short);
    }
    el.engine.hidden = !conversation;
    // data-engine nennt wie die Pille den antwortenden Motor, bei none ist es leer.
    el.engine.setAttribute("data-engine", conversation ? (stage ? stage.engine || "" : engine || state.engineDefault || "claude") : "");
    const sentence = stage ? engineStageText(stage, state.engineTimeZone) : text + " antwortet.";
    const description = conversation ? sentence : "";
    el.engine.setAttribute("title", description);
    if (el.engineStatus && el.engineStatus.textContent !== description) el.engineStatus.textContent = description;
    renderEngineMenu();
  }

  /** Ein Menü teilt den Zustand und den Fokus mit den Gesprächsmenüs. */
  function renderEngineMenu() {
    if (!el.engineMenu) return;
    const open = !!state.menu && state.menu.place === "engine" && !!state.conversation && state.menu.id === state.conversation.id;
    el.engine.setAttribute("aria-expanded", String(open));
    el.engineMenu.hidden = !open;
    if (!open) { el.engineMenu.replaceChildren(); return; }
    const focused = focusedKey();
    const conversation = findConversation(state.conversation.id);
    const data = state.engineMenuData;
    const view = engineMenuView({ conversationId: state.conversation.id,
      engineStage: conversation && conversation.engineStage,
      engineChoices: data && conversation && conversation.engineChoices,
      engines: data && data.engines, overrides: data && data.overrides, timeZone: state.engineTimeZone });
    const lock = engineChoiceLock();
    const sentence = document.createElement("p");
    sentence.className = "actions-hint engine-menu-summary";
    sentence.textContent = view.sentence || el.engine.getAttribute("title");
    const rows = view.rows.map(row => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "button-quiet engine-menu-choice";
      button.setAttribute("role", "menuitemradio");
      button.setAttribute("aria-checked", String(row.checked));
      button.setAttribute("aria-disabled", String(row.disabled || !!lock));
      button.setAttribute("tabindex", "-1");
      button.setAttribute("data-focus-key", "engine:" + row.engine + ":" + state.conversation.id);
      button.setAttribute("data-engine-choice", row.engine);
      button.addEventListener("click", () => void chooseEngine(row));
      const name = document.createElement("span");
      name.className = "engine-menu-name";
      name.textContent = row.label;
      const status = document.createElement("span");
      status.className = "engine-menu-state";
      status.textContent = row.status;
      button.appendChild(name);
      button.appendChild(status);
      if (row.note || row.paid) {
        const note = document.createElement("span");
        note.className = "engine-menu-note";
        note.textContent = [row.note, row.paid && row.engine !== "agy" ? "zahlt je Verbrauch" : ""].filter(Boolean).join(" · ");
        button.appendChild(note);
      }
      return button;
    });
    const link = document.createElement("a");
    link.className = "button-quiet engine-menu-link";
    link.href = "#/einstellungen/modelle";
    link.setAttribute("role", "menuitem");
    link.setAttribute("data-focus-key", "engine:settings:" + state.conversation.id);
    link.textContent = "Reihenfolge und Limits";
    link.addEventListener("click", () => {
      state.engineSettingsTarget = true;
      closeMenu(true);
    });
    const hint = document.createElement("p");
    hint.className = "actions-hint engine-menu-summary";
    hint.setAttribute("role", "status");
    hint.textContent = lock || (state.engineMenuNotice && state.engineMenuNotice.id === state.conversation.id ? state.engineMenuNotice.text : "");
    hint.hidden = !hint.textContent;
    el.engineMenu.replaceChildren(sentence, ...rows, hint, link);
    positionEngineMenu();
    if (focused && focused.startsWith("engine:") && !state.menuFocus) focusKey(focused);
  }

  /** Unter der Pille bleiben, ohne hinter die feste Seitenleiste zu ragen. */
  function positionEngineMenu() {
    if (!el.engineMenu || el.engineMenu.hidden || typeof el.engineMenu.getBoundingClientRect !== "function") return;
    el.engineMenu.style.right = "0px";
    const box = el.engineMenu.getBoundingClientRect();
    const area = el.main.getBoundingClientRect();
    const left = Math.max(area.left + 12, Math.min(box.left, area.right - box.width - 12));
    el.engineMenu.style.right = (box.left - left) + "px";
  }

  function engineChoiceLock() {
    return engineMenuLock({ running: state.running, closed: isClosed(), sending: state.sending,
      recording: !!state.recording, talking: talkActive(), calling: callActive(), busy: state.busy });
  }

  /** Befehlsweg ohne Composer: Entwurf, Anhänge und offene Freigaben bleiben unberührt. */
  async function chooseEngine(row) {
    const conversation = state.conversation;
    if (!conversation || row.disabled || engineChoiceLock()) { renderEngineMenu(); return; }
    closeMenu(true);
    if (row.checked) return;
    const generation = state.generation;
    const seq = state.statusSeq;
    state.engineMenuNotice = null;
    state.sending = true;
    updateControls();
    try {
      const { status, data } = await api("POST", "/api/conversations/" + conversation.id + "/messages", { text: "/motor " + row.engine });
      if (generation !== state.generation) return;
      if (status === 202 && data && data.message) {
        addMessages([data.message]);
        if (seq === state.statusSeq) setRunning(data.running !== false);
        void refreshConversations();
      } else if (status === 409) {
        const closed = data && data.closed === true;
        if (closed) applyConversation({ id: conversation.id, closed: true });
        state.engineMenuNotice = { id: conversation.id, text: closed
          ? "Das Topic ist geschlossen. Erst wieder öffnen."
          : "Erst die laufende Antwort abwarten oder stoppen." };
        if (!state.menu) toggleMenu("engine", conversation.id);
        renderEngineMenu();
        await syncMessages();
        if (closed) void refreshConversations();
      } else addLocalError((data && data.error) || "Motorwechsel fehlgeschlagen (Fehler " + status + ").");
    } catch {
      if (generation === state.generation && !state.leaving) addLocalError("Server nicht erreichbar, Motorwechsel nicht bestätigt.");
    } finally {
      state.sending = false;
      updateControls();
    }
  }

  /** Auswahlmarkierung nur aus frischen Ausnahmen, nie aus der antwortenden Stufe. */
  async function loadEngineMenu() {
    const request = ++state.engineMenuRequest;
    let next = null;
    try {
      const { ok, data } = await api("GET", "/api/engines");
      if (ok && data && Array.isArray(data.engines) && Array.isArray(data.overrides)) next = data;
    } catch { /* Ohne Übersicht bleiben die bekannten Namen wählbar, ohne Markierung. */ }
    if (request !== state.engineMenuRequest) return;
    state.engineMenuData = next;
    renderEngineMenu();
  }

  function engineMenuKeydown(event) {
    if (!state.menu || state.menu.place !== "engine") return;
    const items = Array.from(el.engineMenu.querySelectorAll('[role="menuitemradio"], [role="menuitem"]'));
    if (!items.length) return;
    const index = items.indexOf(document.activeElement);
    let next;
    if (event.key === "ArrowDown") next = (index + 1) % items.length;
    else if (event.key === "ArrowUp") next = (index - 1 + items.length) % items.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = items.length - 1;
    else if (event.key === "Tab") { closeMenu(false); return; }
    else return;
    event.preventDefault();
    items[next].focus();
  }

  /**
   * Vor einem Agentenwechsel im offenen Gespräch: Antworten ohne eigenen
   * Sprecher behalten den bisherigen Agenten, statt beim nächsten Zeichnen
   * den neuen zu zeigen (Issue #38).
   */
  function keepSpeakers(nextAgent) {
    const previous = state.conversation && state.conversation.agent;
    if (!previous || !nextAgent || previous === nextAgent) return;
    state.messages = state.messages.map(m =>
      m && m.role === "assistant" && !(typeof m.agent === "string" && m.agent) ? Object.assign({}, m, { agent: previous }) : m
    );
  }

  function sidebarOpen() {
    return el.sidebar.getAttribute("data-open") === "true";
  }

  /** Schublade zeigen, ohne den Verlauf anzufassen (auch nach Zurück) */
  function showSidebar() {
    // Anzahl der offenen Fäden frisch (Issue #293)
    void loadThreads();
    void loadJobs();
    void loadPipelines();
    el.sidebar.setAttribute("data-open", "true");
    el.scrim.hidden = false;
    el.menu.setAttribute("aria-expanded", "true");
    el.newChat.focus();
  }

  /** Schublade schließen, ohne den Verlauf anzufassen */
  function hideSidebar() {
    const wasOpen = sidebarOpen();
    el.sidebar.setAttribute("data-open", "false");
    el.scrim.hidden = true;
    el.menu.setAttribute("aria-expanded", "false");
    // Fokus zurück zum Menü-Knopf, aber nur, wenn die Schublade offen war
    if (wasOpen) el.menu.focus();
  }

  /** Volle Adresse der Seite für einen Verlaufseintrag */
  function currentUrl() {
    const loc = window.location;
    return String(loc.pathname || "/") + String(loc.search || "") + String(loc.hash || "");
  }

  function openSidebar() {
    const wasOpen = sidebarOpen();
    showSidebar();
    if (!wasOpen && nav && navOnOpen(navMark(window.history.state)) === "push") {
      window.history.pushState({ [NAV_KEY]: "drawer" }, "", currentUrl());
    }
  }

  function closeSidebar() {
    const wasOpen = sidebarOpen();
    hideSidebar();
    if (!wasOpen || !nav) return;
    const action = navOnClose(navMark(window.history.state));
    if (action === "back") window.history.back();
    else if (action === "push") window.history.pushState({ [NAV_KEY]: "chat" }, "", currentUrl());
  }

  /**
   * Einträge beim Laden anlegen: darunter die Gesprächsliste (ohne
   * Direktlink in der Adresse, damit Zurück ihn nicht noch einmal öffnet),
   * darüber das Gespräch. Nach Neuladen stehen sie schon.
   */
  function setupNav() {
    if (!nav) return;
    const mark = navMark(window.history.state);
    if (mark === "chat") return;
    if (mark === "drawer") {
      showSidebar();
      return;
    }
    const loc = window.location;
    const plain = String(loc.pathname || "/") + String(loc.search || "");
    // Vor dem Ersetzen merken: danach steht die Liste ohne Hash in der Adresse
    const hash = String(loc.hash || "");
    if (mark !== "base") window.history.replaceState({ [NAV_KEY]: "base" }, "", plain);
    window.history.pushState({ [NAV_KEY]: "chat" }, "", plain + hash);
  }

  /** Zurück oder Vor innerhalb der App: Schublade passend zum Eintrag */
  function onPopState(event) {
    const action = navOnPop(navMark(event && "state" in event ? event.state : window.history.state));
    if (action === "open") {
      if (!sidebarOpen()) showSidebar();
    } else if (action === "close") {
      stopShareMove();
      hideSidebar();
    }
  }

  /** Wischen beginnt nicht auf Code-Blöcken, Tabellen und Eingaben: die scrollen oder markieren selbst */
  function swipeBlocked(target) {
    return !!(target && typeof target.closest === "function" && target.closest("pre, table, input, textarea, .attach-menu"));
  }

  function onTouchStart(event) {
    const t = event && event.touches && event.touches.length === 1 ? event.touches[0] : null;
    state.touch = t && !swipeBlocked(event.target) ? { x: t.clientX, y: t.clientY } : null;
  }

  function onTouchEnd(event) {
    const start = state.touch;
    state.touch = null;
    const t = event && event.changedTouches ? event.changedTouches[0] : null;
    if (!start || !t || !chatInView()) return;
    const gesture = swipeGesture(start, { x: t.clientX, y: t.clientY }, sidebarOpen());
    if (gesture === "open") openSidebar();
    else if (gesture === "close") {
      stopShareMove();
      closeSidebar();
    }
  }

  /**
   * Bildschirmtastatur (Issue #229): Chrome auf Android verkleinert das
   * Layout selbst (interactive-widget=resizes-content). iOS nicht: dort
   * begrenzen --app-height und --app-top den App-Rahmen auf den sichtbaren
   * Bereich, damit Eingabe und letzte Nachricht über der Tastatur bleiben.
   * Stand der Verlauf unten, bleibt er unten; sonst bleibt die Leseposition.
   */
  function applyViewport() {
    const root = document.documentElement;
    if (!root || !root.style || typeof root.style.setProperty !== "function") return;
    const box = keyboardViewport(window.visualViewport, root.clientHeight);
    const stick = state.pinnedBottom;
    if (box) {
      root.style.setProperty("--app-height", box.height + "px");
      root.style.setProperty("--app-top", box.top + "px");
    } else {
      root.style.removeProperty("--app-height");
      root.style.removeProperty("--app-top");
    }
    autosize(); // Breite und sichtbare Höhe ändern Umbruch und Höchsthöhe der Eingabe (Issue #869)
    positionEngineMenu();
    if (stick) scrollToBottom();
  }

  // --- Kamera an der Büroklammer (Issue #229) --------------------------------

  function attachMenuOpen() {
    return state.attachMenu;
  }

  function openAttachMenu() {
    if (state.menu) closeMenu(false);
    state.attachMenu = true;
    el.attachMenu.hidden = false;
    el.attach.setAttribute("aria-expanded", "true");
    el.attachCamera.focus();
  }

  function closeAttachMenu(focus) {
    if (!attachMenuOpen()) return;
    state.attachMenu = false;
    el.attachMenu.hidden = true;
    el.attach.setAttribute("aria-expanded", "false");
    if (focus) el.attach.focus();
  }

  /** Gewählte oder aufgenommene Dateien aus einem der beiden Felder anhängen */
  function takeInputFiles(input) {
    const files = Array.from(input.files || []);
    // Zurücksetzen, damit dieselbe Datei noch einmal gewählt werden kann
    input.value = "";
    if (files.length) addAttachments(files.map(file => ({ file })));
    el.input.focus();
  }

  /** Merkt das Gespräch für den nächsten Start; gesperrter Speicher stört nicht. */
  function rememberConversation(id) {
    try {
      window.localStorage.setItem(LAST_CONVERSATION_KEY, String(id));
    } catch {
      // privater Modus oder Speicher voll
    }
  }

  /** Neu-Punkte laden; nur Gesprächs-IDs, gesperrter oder kaputter Speicher ergibt keine. */
  function loadUnread() {
    try {
      const list = JSON.parse(window.localStorage.getItem(UNREAD_KEY) || "[]");
      return new Set(Array.isArray(list) ? list.filter(id => typeof id === "string" && LINK_ID_PATTERN.test(id)) : []);
    } catch {
      return new Set();
    }
  }

  function saveUnread() {
    try {
      window.localStorage.setItem(UNREAD_KEY, JSON.stringify([...state.unread]));
    } catch {
      // privater Modus oder Speicher voll
    }
  }

  function markUnread(id) {
    if (state.unread.has(id)) return;
    state.unread.add(id);
    saveUnread();
  }

  function clearUnread(id) {
    if (!state.unread.delete(id)) return;
    saveUnread();
  }

  function rememberedConversation() {
    try {
      const value = window.localStorage.getItem(LAST_CONVERSATION_KEY);
      return typeof value === "string" ? value : null;
    } catch {
      return null;
    }
  }

  /**
   * Eingabe und Leerzustand passend zur Art des Gesprächs. Ein angefangener
   * Entwurf bleibt beim Gespräch, in dem er getippt wurde, und kommt beim
   * Zurückwechseln wieder.
   */
  /** Am Handy kurz; am Desktop bei Telegram mit dem aktuellen Gesprächsnamen. */
  function updatePlaceholder() {
    const conversation = state.conversation;
    el.input.setAttribute("placeholder", drawerMedia?.matches ? "Nachricht"
      : !conversation ? "Erst ein Gespräch wählen oder anlegen"
      : "Nachricht an " + (isTelegramId(conversation.id) ? conversationTitle(conversation) : brandName()));
  }

  function applyMode(previousId, conversation) {
    if (previousId) {
      if (el.input.value) state.drafts.set(previousId, el.input.value);
      else state.drafts.delete(previousId);
    }
    el.input.value = state.drafts.get(conversation.id) || "";
    state.commandDismissed = null;
    closeCommandList();
    // Anhänge bleiben beim Gespräch, in dem sie angelegt wurden
    state.dragDepth = 0;
    setDropping(false);
    showAttachNote("");
    renderAttachments();
    const telegram = state.telegramConfigured && isTelegramId(conversation.id);
    updatePlaceholder();
    el.emptyTitle.textContent = telegram ? "Noch keine Nachrichten" : "Womit kann ich helfen?";
    el.emptyText.textContent = telegram
      ? "Für dieses Telegram-Gespräch ist noch nichts gespeichert. Was du hier schreibst, erscheint auch in Telegram. " +
        "Bilder, Dokumente (PDF, DOCX, XLSX, PPTX, CSV, TXT), Sprachdateien und Videos über die Büroklammer, per Ziehen oder mit Strg/Cmd+V; " +
        "wo Bild-Uploads gesperrt sind: /b64 und dahinter den Base64-Code."
      : "Enter sendet, Shift+Enter macht eine neue Zeile. " +
        "Bilder, Dokumente (PDF, DOCX, XLSX, PPTX, CSV, TXT), Sprachdateien und Videos über die Büroklammer, per Ziehen oder mit Strg/Cmd+V; " +
        "wo Bild-Uploads gesperrt sind: /b64 und dahinter den Base64-Code.";
    updateControls();
    autosize();
  }

  function openConversation(conversation) {
    const previousId = state.conversation ? state.conversation.id : null;
    // Eine laufende Aufnahme gehört zum alten Gespräch: verwerfen, Mikrofon frei
    discardRecording();
    // Ebenso der Sprechmodus (Issue #250): Gesprächswechsel legt auf
    hangUpTalk();
    hangUpCall();
    // Offene Bearbeitung, Menüs und Agentenauswahl gehören zum alten Stand
    cancelRename();
    state.menu = null;
    if (state.pickerOpen) closePicker(false);
    state.generation++;
    state.conversation = conversation;
    conversationFiles.select(conversation.id);
    state.messages = [];
    state.statusSeq = 0;
    state.syncDelay = 1000;
    state.hasMore = false;
    state.historyLoaded = false;
    state.loadingOlder = false;
    el.messages.replaceChildren();
    // Player des alten Gesprächs: Wiedergabe stoppen, Downloads verwerfen, Objekt-URLs freigeben
    releaseHistoryPlayers(false);
    el.empty.hidden = true;
    el.loadOlder.hidden = true;
    el.title.textContent = conversationTitle(conversation);
    renderAgentChip();
    // Web-Gespräche und Topics außer General lassen sich umbenennen und verwalten
    const manageable = canRenameId(conversation.id);
    el.title.disabled = !manageable;
    if (manageable) el.title.setAttribute("title", "Zum Umbenennen antippen");
    else el.title.setAttribute("title", "");
    el.conversationMenu.hidden = !manageable;
    renderHeaderMenu();
    rememberConversation(conversation.id);
    clearUnread(conversation.id);
    renderConversationList();
    applyMode(previousId, conversation);
    setRunning(false);
    state.linkNotice = "";
    showConnection("");
    state.goalPending = false;
    applyGoal(null);
    connectEvents();
    const loaded = syncMessages();
    void loadGoal();
    reportPresence();
    void closeSettledNotifications();
    // Geteilter Inhalt (Issue #229): noch ohne Gespräch oder „Anderes Gespräch" gewählt
    if (state.shared && (state.shared.moving || !state.shared.conversationId)) resumeShare();
    else renderShare();
    return loaded;
  }

  // --- Ziel (/goal, Issue #76) -----------------------------------------------

  const GOAL_ACTION_LABELS = { pause: "Pause", resume: "Weiter", more: "Weiter (+5)", stop: "Stopp" };

  /** Nur eine vollständige Karte des Servers; alles andere heißt: keine Karte */
  function goalCardOrNull(card) {
    if (!card || typeof card !== "object") return null;
    if (typeof card.goalId !== "number" || typeof card.goal !== "string") return null;
    if (typeof card.turnsUsed !== "number" || typeof card.maxTurns !== "number") return null;
    const actions = Array.isArray(card.actions) ? card.actions.filter(a => Object.prototype.hasOwnProperty.call(GOAL_ACTION_LABELS, a)) : [];
    return { ...card, actions };
  }

  function applyGoal(card) {
    state.goal = goalCardOrNull(card);
    state.goalError = "";
    renderGoalCard();
  }

  /** Karte des offenen Gesprächs laden: beim Öffnen und nach jedem Neuverbinden */
  async function loadGoal() {
    const conversation = state.conversation;
    if (!conversation) return;
    const generation = state.generation;
    const seq = state.goalSeq;
    try {
      const { ok, data } = await api("GET", "/api/conversations/" + conversation.id + "/goal");
      if (generation !== state.generation || seq !== state.goalSeq || state.goalPending) return;
      if (ok && data) applyGoal(data.card);
    } catch {
      // offline; das nächste open lädt erneut
    }
  }

  async function pressGoal(action) {
    const conversation = state.conversation;
    const card = state.goal;
    // Solange ein Knopf wartet, zählt kein zweiter (Doppelklick)
    if (!conversation || !card || state.goalPending) return;
    state.goalPending = true;
    state.goalError = "";
    renderGoalCard();
    const generation = state.generation;
    const seq = state.goalSeq;
    try {
      const { ok, status, data } = await api("POST", "/api/conversations/" + conversation.id + "/goal", { action, goalId: card.goalId });
      if (generation !== state.generation) return;
      // Ein goal-Ereignis ist neuer als diese Antwort
      if (data && "card" in data && seq === state.goalSeq) state.goal = goalCardOrNull(data.card);
      if (!ok) {
        const fallback = status === 409 ? "Der Knopf passt nicht mehr zum Stand des Ziels." : "Die Aktion ist fehlgeschlagen.";
        state.goalError = data && typeof data.error === "string" && data.error ? data.error : fallback;
      }
    } catch {
      if (generation === state.generation) state.goalError = "Server nicht erreichbar.";
    } finally {
      if (generation === state.generation) {
        state.goalPending = false;
        renderGoalCard();
      }
    }
  }

  function goalStateText(card) {
    if (card.status === "paused") return "pausiert";
    return card.running ? "arbeitet" : "aktiv";
  }

  /**
   * Karte über der Eingabe: „Ziel" mit Zustand, der Zieltext, Runde x von n
   * und Agent, der letzte Stand, die Knöpfe. Texte nur über textContent.
   */
  function renderGoalCard() {
    const box = el.goalCard;
    const card = state.goal;
    if (!card) {
      box.hidden = true;
      box.replaceChildren();
      return;
    }
    const head = document.createElement("div");
    head.className = "goal-head";
    const label = document.createElement("span");
    label.className = "goal-label";
    label.textContent = "Ziel";
    head.appendChild(label);
    const pill = document.createElement("span");
    pill.className = "goal-state";
    pill.setAttribute("data-state", card.status === "paused" ? "paused" : card.running ? "running" : "active");
    pill.textContent = goalStateText(card);
    head.appendChild(pill);

    const text = document.createElement("p");
    text.className = "goal-text";
    text.textContent = card.goal;

    const meta = document.createElement("p");
    meta.className = "goal-meta";
    const agent = typeof card.agent === "string" && card.agent ? " · " + (agentLabel(card.agent) || card.agent) : "";
    meta.textContent = "Runde " + card.turnsUsed + " von " + card.maxTurns + agent;

    const parts = [head, text, meta];
    if (typeof card.note === "string" && card.note) {
      const note = document.createElement("p");
      note.className = "goal-note";
      note.textContent = "Letzter Stand: " + card.note;
      parts.push(note);
    }
    if (card.actions.length) {
      const actions = document.createElement("div");
      actions.className = "goal-actions";
      for (const action of card.actions) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "quiet-button goal-button";
        button.setAttribute("data-action", action);
        button.textContent = GOAL_ACTION_LABELS[action];
        button.disabled = state.goalPending;
        button.addEventListener("click", () => void pressGoal(action));
        actions.appendChild(button);
      }
      parts.push(actions);
    }
    if (state.goalError) {
      const error = document.createElement("p");
      error.className = "goal-error";
      error.setAttribute("role", "alert");
      error.textContent = state.goalError;
      parts.push(error);
    }
    box.replaceChildren(...parts);
    box.hidden = false;
  }

  /**
   * Legt ein Gespräch an; ohne agent nimmt der Server General. Seit Issue #29
   * ist das ein Telegram-Topic (topic-<n>), ohne Forum-Gruppe (Issue #227) ein
   * reines Web-Gespräch. Ergebnis: { conversation, error }.
   * conversation fehlt, wenn nichts angelegt wurde; error ist die Meldung des
   * Servers (keine Gruppe, fehlendes Recht, Telegram lehnt ab). Ein 500 mit
   * conversation heißt: Topic angelegt, aber nicht alles gespeichert.
   */
  async function createConversation(agent) {
    const { status, data } = await api("POST", "/api/conversations", agent ? { agent } : {});
    const conversation = data && data.conversation && typeof data.conversation === "object" && typeof data.conversation.id === "string"
      ? data.conversation
      : null;
    const serverError = data && typeof data.error === "string" && data.error ? data.error : null;
    if (status === 201 && conversation) return { conversation, error: null };
    return { conversation, error: serverError || "Neues Gespräch konnte nicht angelegt werden (Fehler " + status + ")." };
  }

  /**
   * Kein Gespräch offen und keines da (Issue #30): Leerzustand mit „Neues
   * Gespräch", Eingabe gesperrt. Es wird nie von selbst eines angelegt,
   * denn das wäre ein echtes Telegram-Topic.
   */
  function showNoConversation() {
    state.conversation = null;
    conversationFiles.select(null);
    state.messages = [];
    state.goalPending = false;
    applyGoal(null);
    el.title.textContent = brandName();
    el.title.disabled = true;
    el.title.setAttribute("title", "");
    el.agent.textContent = "";
    renderEnginePill();
    el.conversationMenu.hidden = true;
    el.input.value = "";
    closeCommandList();
    updatePlaceholder();
    renderHeaderMenu();
    renderConversationList();
    renderMessages();
    setRunning(false);
    autosize();
  }

  async function start() {
    state.busy = true;
    updateControls();
    let link = consumeRecordingLink(linkUi);
    // Agentenliste nebenher; bis sie da ist, bietet die Auswahl nur General an
    void loadAgents();
    // Offene Fäden (Issue #293): Eintrag und Anzahl in der Seitenleiste
    void loadThreads();
    void loadJobs();
    void loadPipelines();
    try {
      const { ok, data } = await api("GET", "/api/conversations");
      if (!ok || !data) throw new Error("Liste nicht geladen");
      applyConversationList(data);
      // Zuletzt geöffnetes Gespräch, falls es noch existiert; sonst das mit
      // der jüngsten Aktivität über Web, Direktchat und offene Topics. Nie anlegen:
      // das wäre bei jedem Seitenaufruf ein neues Telegram-Topic (Issue #30)
      // Direktlink (Issue #226) geht vor; unbekannt oder gelöscht: Direktchat mit Hinweis
      link = link || conversationLink(window.location.hash);
      if (link) replaceHash(null);
      const linked = link && link.direct ? recordingConversation(linkUi) : link && link.id ? findConversation(link.id) : null;
      const first = link && link.direct ? linked : linked || (link ? state.telegram.dm : null) || findConversation(rememberedConversation()) || firstExisting();
      // Entwürfe und Anhänge von vor dem Teilen (Issue #229) vor dem ersten Öffnen
      await state.draftRestore;
      // Vor dem Gespräch: dessen Strom bleibt der zuletzt geöffnete
      connectActivity();
      if (!first) {
        showNoConversation();
        if (link && link.direct) showAttachNote(RECORDING_LINK_TEXT.noConversation);
        else if (link) showLinkNotice();
        return;
      }
      // Liegt es unter „Ältere Topics", die Gruppe aufklappen, damit die Markierung zu sehen ist
      if (splitTopics(state.telegram.topics, undefined, state.pinned).older.some(t => t.id === first.id)) state.olderOpen = true;
      const loaded = openConversation(first);
      if (link && !linked) showLinkNotice();
      if (link && link.record && linked) await startLinkedRecording(linkUi, loaded);
    } catch {
      if (!state.leaving) showConnection("Server nicht erreichbar. Bitte die Seite neu laden.");
    } finally {
      state.busy = false;
      if (!state.leaving) state.linkTarget = null;
      updateControls();
      if (state.recordingLinkNotice) {
        showAttachNote(state.recordingLinkNotice);
        state.recordingLinkNotice = "";
      }
      // Geteilte Inhalte (Issue #229): nach #/teilen und auch sonst, falls eine Übergabe liegt
      if (!state.leaving && !routeShareLink()) void takeShares();
    }
  }

  // --- Neue Version (Issue #111) ---------------------------------------------

  /**
   * Fragt die Version des Servers ab. Gleichzeitige Anlässe (beide
   * Live-Verbindungen, Sichtbarwerden) teilen eine Anfrage. Fehler bleiben
   * still, der nächste Anlass fragt erneut.
   */
  function checkUiVersion() {
    const u = state.update;
    if (!u.loaded || u.available || state.leaving) return Promise.resolve();
    if (u.checking) return u.checking;
    u.lastCheck = Date.now();
    u.checking = (async () => {
      try {
        const { ok, data } = await api("GET", UI_VERSION_PATH);
        const version = ok && data ? data.version : null;
        if (typeof version === "string" && UI_VERSION_PATTERN.test(version) && version !== u.loaded) {
          showUpdate();
          // Neuen Worker gleich holen, damit er beim Knopf „Neu laden" bereitsteht
          updateServiceWorker();
        }
      } catch {
        // offline oder abgemeldet; bei 401 hat api() schon umgeleitet
      } finally {
        u.checking = null;
      }
    })();
    return u.checking;
  }

  /**
   * Tab wieder sichtbar: prüfen, höchstens einmal pro Minute. Eine gebremste
   * Prüfung wird nach Ablauf der Minute einmal nachgeholt, damit sie den
   * Hinweis nicht dauerhaft verhindert; kein Dauer-Polling.
   */
  function onVisible() {
    if (document.visibilityState === "hidden") return;
    const u = state.update;
    if (!u.loaded || u.available) return;
    const wait = u.lastCheck + VERSION_CHECK_MIN_MS - Date.now();
    if (wait <= 0) {
      // Ein überholter Timer (im Hintergrund pausiert) darf nicht gleich noch einmal fragen
      if (u.deferTimer) clearTimeout(u.deferTimer);
      u.deferTimer = null;
      void checkUiVersion();
      return;
    }
    if (u.deferTimer) return;
    u.deferTimer = setTimeout(() => {
      u.deferTimer = null;
      // Inzwischen geprüft (etwa beim Wiederverbinden): die Grenze gilt ab dort neu
      onVisible();
    }, wait);
  }

  function showUpdate() {
    const u = state.update;
    if (u.available) return;
    u.available = true;
    if (u.deferTimer) clearTimeout(u.deferTimer);
    u.deferTimer = null;
    renderUpdateNotes();
  }

  function updateButton(label, primary, onClick) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = primary ? "update-button primary" : "update-button";
    button.textContent = label;
    button.addEventListener("click", onClick);
    return button;
  }

  /** Beide Hinweise (Chat, Einstellungen) gleich; leer sind sie unsichtbar */
  function renderUpdateNotes(focusCancel) {
    const u = state.update;
    for (const note of el.updateNotes) {
      if (!note) continue;
      if (!u.available) {
        note.replaceChildren();
        continue;
      }
      const text = document.createElement("p");
      text.className = "update-text";
      const actions = document.createElement("div");
      actions.className = "update-actions";
      let cancel = null;
      if (u.risks) {
        text.textContent = u.risks.join(" ") + " Trotzdem neu laden?";
        cancel = updateButton("Abbrechen", false, () => cancelReload());
        actions.appendChild(updateButton("Neu laden", true, () => reloadNow()));
        actions.appendChild(cancel);
      } else {
        text.textContent = u.note || "Neue Version von " + brandName() + " verfügbar";
        actions.appendChild(updateButton("Neu laden", true, () => requestReload()));
      }
      note.replaceChildren(text, actions);
      // Fokus nur im sichtbaren Hinweis; Abbrechen ist die sichere Wahl
      const visible = (note === el.updateNotes[1]) === (el.main.getAttribute("data-view") === "settings");
      if (focusCancel && cancel && visible) cancel.focus();
    }
  }

  // --- Entwürfe über das Neuladen (Issue #111) --------------------------------

  function sessionStore() {
    try {
      return window.sessionStorage || null;
    } catch {
      // gesperrt (etwa Datenschutz-Einstellungen)
      return null;
    }
  }

  /**
   * Sichert alle Entwürfe samt aktueller Eingabe je Gespräch. true, wenn
   * nichts verloren geht (auch: es gibt keinen Entwurf), false bei gesperrtem
   * oder vollem Speicher.
   */
  function saveReloadDrafts() {
    const drafts = new Map(state.drafts);
    const id = state.conversation ? state.conversation.id : null;
    if (id) {
      if (el.input.value) drafts.set(id, el.input.value);
      else drafts.delete(id);
    }
    // Was gerade gesendet wird, kann schon beim Server sein (Issue #229): lieber
    // verworfen als nach dem Neuladen ein zweites Mal im Entwurf
    const sending = state.sendingNow;
    if (sending && drafts.has(sending.conversation)) {
      const rest = removeLeadingDraft(drafts.get(sending.conversation), sending.text);
      if (rest) drafts.set(sending.conversation, rest);
      else drafts.delete(sending.conversation);
    }
    const raw = serializeReloadDrafts(drafts);
    const store = sessionStore();
    try {
      if (raw === null) {
        if (store) store.removeItem(RELOAD_DRAFTS_KEY);
        return true;
      }
      if (!store) return false;
      store.setItem(RELOAD_DRAFTS_KEY, raw);
      return store.getItem(RELOAD_DRAFTS_KEY) === raw;
    } catch {
      return raw === null;
    }
  }

  /** Sicherung vom Verlassen verwerfen (Seite kam aus dem Zurück-Cache zurück) */
  function clearReloadDrafts() {
    const store = sessionStore();
    try {
      if (store) store.removeItem(RELOAD_DRAFTS_KEY);
    } catch {
      // gesperrt: nichts zu verwerfen
    }
  }

  /** Beim Laden: gesicherte Entwürfe übernehmen (vor dem ersten applyMode) und entfernen */
  function restoreReloadDrafts() {
    const store = sessionStore();
    if (!store) return;
    let raw = null;
    try {
      raw = store.getItem(RELOAD_DRAFTS_KEY);
      if (raw !== null) store.removeItem(RELOAD_DRAFTS_KEY);
    } catch {
      return;
    }
    for (const [id, text] of parseReloadDrafts(raw)) {
      if (!state.drafts.has(id)) state.drafts.set(id, text);
    }
  }

  // --- Entwürfe über den Seitenwechsel beim Teilen (Issue #229) --------------

  /** Sichern und Verwerfen nacheinander, Fehler bleiben still */
  function queueDraftStash(task) {
    state.draftStashQueue = state.draftStashQueue.then(() => withDraftLock(task)).catch(() => {});
    return state.draftStashQueue;
  }

  function draftStorage() {
    const storage = window.caches;
    return storage && typeof storage.open === "function" && typeof storage.has === "function" ? storage : null;
  }

  /**
   * Eine Sperre für alle Fenster (Web Locks): Schreiben, Verwerfen und
   * Übernehmen der Stände im Gerät laufen nie gleichzeitig. Wer übernimmt,
   * wartet also, bis ein anderes Fenster fertig geschrieben hat; stirbt es
   * dabei, gibt der Browser die Sperre frei. task bekommt true, wenn die
   * Sperre gilt. Ohne Web Locks läuft task gleich.
   */
  function withDraftLock(task, waitMs) {
    const nav = window.navigator;
    const locks = nav && nav.locks && typeof nav.locks.request === "function" ? nav.locks : null;
    if (!locks) return task(false);
    const name = draftCacheName(window.TYBO_BRAND);
    // Übernahme beim Laden: nicht endlos auf ein eingefrorenes Fenster warten
    if (!waitMs || typeof AbortController !== "function") return locks.request(name, () => task(true));
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), waitMs);
    let started = false;
    return Promise.resolve(
      locks.request(name, { signal: abort.signal }, () => {
        started = true;
        clearTimeout(timer);
        return task(true);
      })
    ).catch(error => {
      clearTimeout(timer);
      if (started) throw error;
      return task(false);
    });
  }

  /** Einträge des Caches nach Tab und Stand: tab -> gen -> { meta, files } */
  async function draftGroups(cache) {
    const tabs = new Map();
    for (const request of await cache.keys()) {
      const entry = draftEntry(request.url);
      if (!entry) continue;
      if (!tabs.has(entry.tab)) tabs.set(entry.tab, new Map());
      const gens = tabs.get(entry.tab);
      if (!gens.has(entry.gen)) gens.set(entry.gen, { meta: null, files: new Map() });
      const group = gens.get(entry.gen);
      if (entry.n === null) group.meta = request;
      else group.files.set(entry.n, request);
    }
    return tabs;
  }

  /** Einen Stand löschen, die Beschreibung zuerst (ohne sie gilt der Rest als unfertig) */
  async function deleteDraftGen(cache, group) {
    if (group.meta) await cache.delete(group.meta);
    for (const request of group.files.values()) await cache.delete(request);
  }

  /** Eigene Stände löschen, bis auf keep */
  async function deleteDraftStash(cache, tab, keep) {
    const gens = (await draftGroups(cache)).get(tab);
    if (!gens) return;
    for (const [gen, group] of gens) if (gen !== keep) await deleteDraftGen(cache, group);
  }

  /** Kennung je Datei, damit ein unveränderter Stand erkennbar ist */
  const draftFileIds = new WeakMap();
  let draftFileCount = 0;
  function draftFileId(file) {
    if (!draftFileIds.has(file)) draftFileIds.set(file, ++draftFileCount);
    return draftFileIds.get(file);
  }

  /** Gespräche, in denen gerade gesendet oder hochgeladen wird */
  function sendingConversations() {
    const busy = new Set();
    if (state.sendingNow) busy.add(state.sendingNow.conversation);
    for (const [conversation, list] of state.attachments) {
      if (list.some(item => item.status === "uploading")) busy.add(conversation);
    }
    return busy;
  }

  /**
   * Was in die Sicherung kommt: Entwürfe samt aktueller Eingabe und nicht
   * gesendete Anhänge aller ruhenden Gespräche. Ein Gespräch, in dem gerade
   * gesendet oder hochgeladen wird, bleibt in diesem Fenster (Issue #229): ob
   * sein Inhalt beim Server ankommt, weiß nur dieses Fenster. Die Sicherung
   * nennt es nur (busy), damit das übernehmende Fenster darauf hinweist.
   * Gespräche, deren Stand schon ein anderes Fenster übernommen hat, fehlen.
   */
  function collectDraftStash() {
    const busy = sendingConversations();
    const skip = id => busy.has(id) || state.draftStashGone.has(id);
    const drafts = {};
    for (const [id, text] of state.drafts) {
      if (typeof id === "string" && typeof text === "string" && text && !skip(id)) drafts[id] = text;
    }
    const current = state.conversation ? state.conversation.id : null;
    if (current) {
      delete drafts[current];
      if (el.input.value && !skip(current)) drafts[current] = el.input.value;
    }
    const items = [];
    for (const [conversation, list] of state.attachments) {
      if (skip(conversation)) continue;
      for (const item of list) {
        if (item.file) items.push({ conversation, item });
      }
    }
    const conversations = new Set([...Object.keys(drafts), ...items.map(({ conversation }) => conversation)]);
    const held = [...busy].sort();
    const sig = JSON.stringify([drafts, items.map(({ conversation, item }) => [conversation, draftFileId(item.file), item.name, item.kind, item.duration]), held]);
    return { drafts, items, held, conversations, sig, empty: !conversations.size && !held.length };
  }

  /**
   * Seite wird verborgen (Wechsel in die App, aus der geteilt wird) oder
   * verlassen: Entwürfe und Anhänge ruhender Gespräche im Gerät ablegen
   * (collectDraftStash). Ein neu geladenes oder neues Fenster übernimmt sie
   * (restoreDraftStash). Unveränderter Stand (pagehide gleich nach dem
   * Verbergen): nichts tun. Sonst ein neuer Stand, die Beschreibung zuletzt;
   * erst danach fällt der vorige weg. Bricht das Schreiben ab (Seite ist weg),
   * bleibt der vorige vollständig liegen.
   */
  function stashDrafts() {
    return queueDraftStash(async () => {
      const storage = draftStorage();
      if (!storage || state.loggingOut) return;
      let stash = collectDraftStash();
      if (stash.sig === state.draftStashSig) return;
      const tab = state.presence.tab;
      const name = draftCacheName(window.TYBO_BRAND);
      // Ein anderes Fenster hat den eigenen Stand übernommen: dessen Gespräche
      // leben dort weiter und kommen nicht noch einmal in die Sicherung (sonst
      // käme Übernommenes doppelt an). Gesichert wird nur noch der Rest, etwa
      // ein Gespräch, dessen Senden inzwischen zu Ende ist
      if (state.draftStashMeta) {
        const taken = !(await storage.has(name)) || !(await (await storage.open(name)).match(state.draftStashMeta));
        if (taken) {
          for (const id of state.draftStashConversations) state.draftStashGone.add(id);
          state.draftStashMeta = null;
          state.draftStashConversations = new Set();
          stash = collectDraftStash();
        }
      }
      if (stash.empty && !(await storage.has(name))) {
        state.draftStashSig = stash.sig;
        return;
      }
      const cache = await storage.open(name);
      if (stash.empty) {
        await deleteDraftStash(cache, tab, null);
        state.draftStashSig = stash.sig;
        state.draftStashMeta = null;
        state.draftStashConversations = new Set();
        return;
      }
      const { items } = stash;
      const gen = ++state.draftStashGen;
      const base = DRAFT_STASH_PATH + tab + "/" + gen;
      const meta = { v: 1, tab, gen, drafts: stash.drafts, files: [], busy: stash.held };
      for (let n = 0; n < items.length; n++) {
        const { conversation, item } = items[n];
        await cache.put(base + "/" + n, new Response(item.file, { headers: { "Content-Type": item.file.type || "application/octet-stream" } }));
        meta.files.push({ n, conversation, name: item.name, type: item.file.type || "", kind: item.kind, duration: item.duration });
      }
      await cache.put(base, new Response(JSON.stringify(meta), { headers: { "Content-Type": "application/json" } }));
      state.draftStashSig = stash.sig;
      state.draftStashMeta = base;
      state.draftStashConversations = stash.conversations;
      await deleteDraftStash(cache, tab, gen);
    });
  }

  /** Eigener Stand im Gerät vergessen: die nächste Sicherung umfasst wieder alles */
  function resetDraftStashState() {
    state.draftStashSig = null;
    state.draftStashMeta = null;
    state.draftStashConversations = new Set();
    state.draftStashGone = new Set();
  }

  /** Seite wieder sichtbar oder aus dem Zurück-Cache: der eigene Stand im Gerät gilt nicht mehr */
  function dropDraftStash() {
    return queueDraftStash(async () => {
      resetDraftStashState();
      const storage = draftStorage();
      const name = draftCacheName(window.TYBO_BRAND);
      if (!storage || !(await storage.has(name))) return;
      await deleteDraftStash(await storage.open(name), state.presence.tab, null);
    });
  }

  /** Abmelden: alle Stände im Gerät verwerfen, auch die anderer Fenster */
  function clearDraftStashes() {
    return queueDraftStash(async () => {
      resetDraftStashState();
      const storage = draftStorage();
      if (storage && typeof storage.delete === "function") await storage.delete(draftCacheName(window.TYBO_BRAND));
    });
  }

  /** Ohne Web Locks: so oft und so lange auf unfertige Stände warten */
  const DRAFT_RESTORE_TRIES = 8;
  const DRAFT_RESTORE_PAUSE_MS = 250;
  /** Mit Web Locks: so lange höchstens auf ein schreibendes Fenster warten */
  const DRAFT_RESTORE_LOCK_MS = 3000;

  /**
   * Beim Laden: gesicherte Stände übernehmen (vor dem ersten Öffnen eines
   * Gesprächs). Texte hinter einen eigenen Entwurf, außer er enthält sie
   * schon, Anhänge bis zur Grenze je Gespräch. Je Tab zählt der jüngste vollständige Stand; wer
   * dessen Beschreibung löscht, hat ihn: laden zwei Fenster gleichzeitig,
   * bekommt ihn nur eines. Mit Web Locks wartet die Übernahme, bis kein
   * Fenster mehr schreibt; unfertige Stände sind dann abgebrochen und fallen
   * weg. Ohne wartet sie kurz auf Tabs, von denen nur Unfertiges da ist,
   * und räumt es danach als abgebrochen weg.
   */
  async function restoreDraftStash() {
    for (let attempt = 1; ; attempt++) {
      const last = attempt >= DRAFT_RESTORE_TRIES;
      const waiting = await withDraftLock(locked => restoreDraftStashOnce(locked, last), DRAFT_RESTORE_LOCK_MS);
      if (!waiting || last) return;
      await new Promise(resolve => setTimeout(resolve, DRAFT_RESTORE_PAUSE_MS));
    }
  }

  /**
   * Ein Durchgang; true, wenn ohne Sperre noch ein Stand im Schreiben sein
   * kann. final: nicht mehr warten, Unfertiges gilt als abgebrochen.
   */
  async function restoreDraftStashOnce(locked, final) {
    const storage = draftStorage();
    const name = draftCacheName(window.TYBO_BRAND);
    if (!storage || !(await storage.has(name))) return false;
    const cache = await storage.open(name);
    let waiting = false;
    for (const [tab, gens] of await draftGroups(cache)) {
      // Den eigenen Stand (dieses Fenster) übernimmt es nicht
      if (tab === state.presence.tab) continue;
      const complete = [...gens.keys()].filter(gen => gens.get(gen).meta).sort((a, b) => b - a);
      if (!complete.length) {
        // Unter der Sperre schreibt niemand mehr: abgebrochene Reste
        if (locked || final) for (const group of gens.values()) await deleteDraftGen(cache, group);
        else waiting = true;
        continue;
      }
      const newest = complete[0];
      const group = gens.get(newest);
      let meta = null;
      try {
        const response = await cache.match(group.meta);
        meta = response ? await response.json() : null;
      } catch {
        meta = null;
      }
      if (!(await cache.delete(group.meta))) continue;
      // Ältere Stände sind abgelöst; jüngere unfertige nur unter der Sperre sicher tot
      for (const [gen, other] of gens) {
        if (gen !== newest && (gen < newest || locked)) await deleteDraftGen(cache, other);
      }
      const drafts = meta && meta.drafts && typeof meta.drafts === "object" && !Array.isArray(meta.drafts) ? meta.drafts : {};
      // Ein Gespräch, das jenes Fenster gerade sendete, blieb dort: Hinweis beim Teilen
      if (meta && Array.isArray(meta.busy) && meta.busy.length) state.draftsSendingElsewhere = true;
      for (const [id, value] of Object.entries(drafts)) {
        if (typeof value !== "string" || !value) continue;
        const own = state.drafts.get(id);
        // Derselbe Text (etwa auch im Tab gesichert) oder ein Teil davon kommt
        // nicht doppelt; ein anderer (Stand eines anderen Fensters) kommt dahinter
        if (!own) state.drafts.set(id, value);
        else if (!own.includes(value) && !value.includes(own)) state.drafts.set(id, appendDraft(own, value));
      }
      for (const f of meta && Array.isArray(meta.files) ? meta.files : []) {
        const request = f && typeof f.n === "number" ? group.files.get(f.n) : null;
        if (!request || typeof f.conversation !== "string" || !f.conversation) continue;
        try {
          const response = await cache.match(request);
          if (!response) continue;
          const blob = await response.blob();
          const file = new File([blob], typeof f.name === "string" && f.name ? f.name : "datei", { type: typeof f.type === "string" ? f.type : blob.type });
          const kind = f.kind === "audio" || f.kind === "document" || f.kind === "image" || f.kind === "video" ? f.kind : attachmentKind(file);
          if (attachmentProblem(file, kind)) continue;
          const list = attachmentsOf(f.conversation).slice();
          if (list.length >= MAX_ATTACHMENTS) continue;
          list.push(attachmentItem({ file, name: f.name, duration: f.duration }, kind));
          state.attachments.set(f.conversation, list);
          if (kind === "image") void loadPreview(list[list.length - 1]);
        } catch {
          // fehlt oder unlesbar: diese Datei fällt weg
        }
      }
      for (const request of group.files.values()) await cache.delete(request);
    }
    return waiting;
  }

  /** Was beim Neuladen verloren ginge; leer heißt ohne Rückfrage neu laden */
  function reloadRisks(draftsSaved) {
    const risks = [];
    if (state.recording) risks.push("Eine Sprachaufnahme läuft und geht verloren.");
    if (speechMode && speechMode.engaged()) risks.push("Der Sprechmodus läuft und wird beendet.");
    if (callMode && callMode.engaged()) risks.push("Ein Gespräch am Telefonhörer läuft und wird aufgelegt.");
    let uploading = false;
    let unsent = false;
    for (const list of state.attachments.values()) {
      for (const item of list) {
        if (item.status === "uploading") uploading = true;
        else unsent = true;
      }
    }
    if (uploading) risks.push("Ein Upload läuft noch und bricht ab.");
    if (unsent) risks.push("Nicht gesendete Anhänge gehen verloren.");
    let unsaved = false;
    try {
      unsaved = !!(settingsView && typeof settingsView.hasUnsavedChanges === "function" && settingsView.hasUnsavedChanges());
    } catch {
      unsaved = true;
    }
    if (unsaved) risks.push("Ungespeicherte Einstellungen gehen verloren.");
    if (!draftsSaved) risks.push(DRAFTS_LOST_TEXT);
    return risks;
  }

  /** Knopf „Neu laden“: Entwürfe sichern, bei Verlust erst nachfragen */
  function requestReload() {
    const risks = reloadRisks(saveReloadDrafts());
    if (!risks.length) {
      reloadPage();
      return;
    }
    state.update.risks = risks;
    renderUpdateNotes(true);
  }

  function cancelReload() {
    state.update.risks = null;
    renderUpdateNotes();
    // Gesicherte Entwürfe gelten nur für dieses Neuladen
    const store = sessionStore();
    try {
      if (store) store.removeItem(RELOAD_DRAFTS_KEY);
    } catch {
      // nichts zu tun
    }
  }

  /**
   * Nach der Rückfrage bestätigt: Entwürfe erneut sichern (sie können sich
   * geändert haben), dann laden. Scheitert die Sicherung jetzt erst (etwa
   * Text nach einer Rückfrage nur wegen eines Anhangs), erneut nachfragen.
   */
  function reloadNow() {
    const saved = saveReloadDrafts();
    const confirmed = state.update.risks || [];
    if (!saved && !confirmed.includes(DRAFTS_LOST_TEXT)) {
      state.update.risks = reloadRisks(false);
      renderUpdateNotes(true);
      return;
    }
    reloadPage();
  }

  function reloadPage() {
    discardRecording();
    hangUpTalk();
    hangUpCall();
    const container = serviceWorkerContainer(window);
    const registration = state.update.registration;
    const waiting = container && registration ? registration.waiting : null;
    if (!waiting) {
      leavePage();
      return;
    }
    // Wartender Worker (Issue #224): erst übernehmen lassen, dann laden, damit
    // die neue Seite nicht unter dem alten Worker läuft; höchstens kurz warten.
    // Solange ist die Seite gesperrt; direkt vor dem Laden werden die Entwürfe
    // erneut gesichert, ein neues Verlustrisiko fragt statt zu laden.
    const confirmed = state.update.risks || [];
    let done = false;
    let timer = null;
    const finish = () => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      lockForReload(false);
      const risks = reloadRisks(saveReloadDrafts());
      if (risks.some(risk => !confirmed.includes(risk))) {
        state.update.risks = risks;
        renderUpdateNotes(true);
        return;
      }
      leavePage();
    };
    lockForReload(true);
    container.addEventListener("controllerchange", finish);
    timer = setTimeout(finish, WORKER_TAKEOVER_MAX_MS);
    try {
      waiting.postMessage(SKIP_WAITING_MESSAGE);
    } catch {
      finish();
    }
  }

  function leavePage() {
    state.leaving = true;
    closeEvents();
    closeActivity();
    window.location.reload();
  }

  /** Während der Übernahme durch den neuen Worker keine Eingaben (Issue #224) */
  function lockForReload(locked) {
    for (const part of [el.main, el.sidebar]) {
      if (part) part.inert = locked;
    }
    el.input.readOnly = locked;
  }

  // --- Service Worker (Issue #224) -------------------------------------------

  /** Registriert sw.js; Fehler bleiben still, die WebUI geht auch ohne */
  function registerServiceWorker() {
    const container = serviceWorkerContainer(window);
    if (!container) return;
    try {
      container.register(SERVICE_WORKER_PATH, { scope: "/", updateViaCache: "none" }).then(
        (registration) => {
          state.update.registration = registration || null;
          void closeSettledNotifications();
        },
        () => {}
      );
    } catch {
      // etwa gesperrt in Datenschutz-Einstellungen
    }
  }

  /** Nach dem Hinweis „Neue Version": neuen Worker jetzt prüfen lassen */
  function updateServiceWorker() {
    const registration = state.update.registration;
    if (!registration || typeof registration.update !== "function") return;
    try {
      Promise.resolve(registration.update()).catch(() => {});
    } catch {
      // nichts zu tun, der Browser prüft beim nächsten Laden selbst
    }
  }

  // --- Direktlink und Benachrichtigungen (Issue #226) --------------------------

  const linkUi = {
    state, canRecord, firstExisting, talkActive, callActive, chatInView, showAttachNote,
    startRecording, replaceHash, findConversation, refreshConversations, openConversation,
    syncMessages, showLinkNotice, closeSidebar,
    showChat: () => {
      if ((settingsView && settingsView.isOpen()) || threadsViewOpen() || (jobsView && jobsView.isOpen()) || (pipelinesView && pipelinesView.isOpen())) {
        replaceHash(null);
        routeFromHash();
      }
    },
  };

  /** Tipp auf eine Benachrichtigung bei offenem Fenster: der Service Worker schickt das Gespräch */
  function listenToServiceWorker() {
    const container = serviceWorkerContainer(window);
    if (!container || typeof container.addEventListener !== "function") return;
    container.addEventListener("message", event => {
      const data = event && event.data;
      if (!data || data.type !== OPEN_CONVERSATION_MESSAGE || typeof data.conversationId !== "string") return;
      // Bestätigen, sonst lädt der Worker das Fenster mit dem Gesprächslink neu
      const port = event.ports && event.ports[0];
      if (port && typeof port.postMessage === "function") {
        try {
          port.postMessage({ type: OPEN_CONVERSATION_ACK });
        } catch {
          // Kanal schon zu: der Worker lädt neu
        }
      }
      if (!LINK_ID_PATTERN.test(data.conversationId)) return;
      void openLinked(linkUi, data.conversationId);
    });
    // Mit addEventListener stellt der Browser Nachrichten erst danach zu
    try {
      if (typeof container.startMessages === "function") container.startMessages();
    } catch {
      // ältere Browser liefern ohne
    }
  }

  // --- Teilen-Ziel (Issue #229) -----------------------------------------------

  /**
   * Adresse #/teilen (Umleitung des Service Workers nach dem Teilen): leeren,
   * bei #/teilen/fehler den Hinweis zeigen und die Übergaben übernehmen.
   * true, wenn die Adresse eine Teilen-Adresse war.
   */
  function routeShareLink() {
    const match = SHARE_HASH_PATTERN.exec(String(window.location.hash || ""));
    if (!match) return false;
    replaceHash(null);
    if (match[1]) showAttachNote(SHARE_TEXT.failed);
    void takeShares();
    return true;
  }

  /** Nachsehen, ob eine gerade geschriebene Übergabe fertig ist; begrenzt, falls der Worker abbrach */
  function scheduleShareRetry() {
    if (state.shareRetryTimer || state.shareRetries >= SHARE_RETRY_MAX) return;
    state.shareRetries++;
    state.shareRetryTimer = setTimeout(() => {
      state.shareRetryTimer = null;
      void takeShares();
    }, SHARE_RETRY_MS);
  }

  /** Übergaben aus dem Cache des Service Workers holen, nacheinander, nie doppelt */
  function takeShares() {
    state.shareQueue = state.shareQueue.then(takeSharesOnce).catch(() => {});
    return state.shareQueue;
  }

  /**
   * Übergabe für dieses Fenster sichern, damit ein zweites Fenster sie nicht
   * auch übernimmt. Mit Web Locks: eine Sperre je Übergabe, gehalten bis sie
   * untergebracht und gelöscht ist (schließt das Fenster vorher, gibt der
   * Browser sie frei und die Übergabe bleibt für das nächste liegen). Ohne:
   * wer die Beschreibung löscht, hat sie. Ergebnis: Freigabe oder null.
   */
  async function claimShare(cache, handoff) {
    const nav = window.navigator;
    const locks = nav && nav.locks && typeof nav.locks.request === "function" ? nav.locks : null;
    if (!locks) return (await cache.delete(handoff.metaRequest)) ? () => {} : null;
    let granted;
    const answer = new Promise(resolve => (granted = resolve));
    let free;
    const held = new Promise(resolve => (free = resolve));
    try {
      Promise.resolve(
        locks.request(shareCacheName(window.TYBO_BRAND) + "/" + handoff.id, { ifAvailable: true }, lock => {
          granted(!!lock);
          return lock ? held : undefined;
        })
      ).catch(() => granted(false));
    } catch {
      granted(false);
    }
    if (!(await answer)) return null;
    // Ein anderes Fenster kann sie inzwischen untergebracht und gelöscht haben
    if (!(await cache.match(handoff.metaRequest))) {
      free();
      return null;
    }
    return free;
  }

  async function takeSharesOnce() {
    if (state.leaving) return;
    await state.draftRestore;
    // Erst die vorige Übergabe in einem Gespräch unterbringen
    if (state.shared && !state.shared.conversationId) return;
    let read;
    try {
      read = await readShareHandoffs(window.caches, shareCacheName(window.TYBO_BRAND), Date.now());
    } catch {
      return;
    }
    // Der Worker schreibt noch eine Übergabe: gleich noch einmal nachsehen
    if (read.pending) scheduleShareRetry();
    else state.shareRetries = 0;
    const cache = read.cache;
    // Beschreibung zuerst: ohne sie gilt der Rest überall als halbe Übergabe
    const remove = handoff => cache.delete(handoff.metaRequest)
      .then(() => Promise.all(handoff.all.map(request => cache.delete(request))))
      .catch(() => {});
    for (const handoff of read.handoffs) {
      if (state.shareTaken.has(handoff.id)) {
        await remove(handoff);
        continue;
      }
      if (state.shared && !state.shared.conversationId) break;
      const free = await claimShare(cache, handoff);
      if (!free) continue;
      const drop = () => remove(handoff).then(free);
      const files = [];
      for (const f of handoff.meta.files) {
        const request = f && typeof f.n === "number" ? handoff.files.get(f.n) : null;
        if (!request) continue;
        try {
          const response = await cache.match(request);
          if (!response) continue;
          const blob = await response.blob();
          files.push(new File([blob], typeof f.name === "string" && f.name ? f.name : "datei", { type: typeof f.type === "string" ? f.type : blob.type }));
        } catch {
          // fehlt oder unlesbar: diese Datei fällt weg
        }
      }
      if (state.leaving) {
        free();
        return;
      }
      state.shareTaken.add(handoff.id);
      const meta = handoff.meta;
      state.shared = {
        id: handoff.id,
        meta,
        files,
        text: sharedDraftText(meta),
        conversationId: null,
        itemKeys: [],
        textAdded: "",
        moving: false,
        summary: shareSummary(files.map(attachmentKind), meta),
        release: drop,
      };
      placeShared();
      // Kein Gespräch frei (keins offen, geschlossen, Senden läuft): später weiter
      if (!state.shared || !state.shared.conversationId) break;
    }
  }

  /** Noch nicht untergebrachter oder zu verschiebender Inhalt: jetzt ins offene Gespräch */
  function resumeShare() {
    const waiting = !!state.shared && !state.shared.conversationId;
    placeShared();
    if (waiting && state.shared && state.shared.conversationId) void takeShares();
  }

  /**
   * Bringt den geteilten Inhalt im offenen Gespräch unter: Text an den
   * Entwurf, Dateien als Anhänge, nie senden. Lag er schon in einem anderen
   * Gespräch („Anderes Gespräch"), wandert nur der geteilte Anteil: Anhänge,
   * die dort noch nicht hochgeladen sind, und der angehängte Text, solange er
   * unverändert am Ende des Entwurfs steht (sonst bleibt er dort, hier kommt
   * eine Kopie hin). Was über fünf Anhänge ginge, bleibt im alten Gespräch.
   */
  function placeShared() {
    const shared = state.shared;
    const target = state.conversation;
    // Wartete er zu lange (kein Gespräch frei, Senden lief): wie im Gerät nach zehn Minuten verwerfen
    if (shared && !shared.conversationId && !(Date.now() - shared.meta.at < SHARE_MAX_AGE_MS)) {
      expireShared();
      return;
    }
    if (!shared || !target) {
      renderShare();
      return;
    }
    if (shared.conversationId === target.id) {
      shared.moving = false;
      renderShare();
      return;
    }
    const refusal = attachRefusal() || (state.sending ? ATTACHMENT_TEXT.sending : null);
    if (refusal) {
      shared.moving = false;
      renderShare();
      showAttachNote(refusal);
      return;
    }
    const fromId = shared.conversationId;
    const notes = [];
    let oldItems = [];
    let entries;
    if (fromId) {
      oldItems = attachmentsOf(fromId).filter(item => shared.itemKeys.includes(item.key) && !item.id && item.status !== "uploading");
      entries = oldItems.map(item => ({ file: item.file, name: item.name, kind: item.kind, preview: item.preview, duration: item.duration }));
    } else {
      notes.push(shareRejectedText(shared.meta.rejected, state.telegramConfigured));
      entries = shared.files.map(file => ({ file }));
      // Ein Gespräch sendete beim Wechsel noch und blieb im anderen Fenster (Issue #229)
      if (state.draftsSendingElsewhere) notes.push(SHARE_TEXT.sendingElsewhere);
      state.draftsSendingElsewhere = false;
    }
    const before = currentAttachments().length;
    const added = entries.length ? addAttachments(entries) : 0;
    const placed = currentAttachments().slice(before);
    if (fromId) {
      const moved = oldItems.slice(0, added);
      moved.forEach(releaseAudio);
      const rest = attachmentsOf(fromId).filter(item => !moved.includes(item));
      if (rest.length) state.attachments.set(fromId, rest);
      else state.attachments.delete(fromId);
      if (oldItems.length > added) notes.push(SHARE_TEXT.left(oldItems.length - added));
    } else if (entries.length > added) {
      notes.push(SHARE_TEXT.dropped(entries.length - added));
    }
    let text = shared.text;
    if (fromId) {
      text = shared.textAdded;
      const stripped = text ? removeAppendedDraft(state.drafts.get(fromId) || "", text) : null;
      if (stripped !== null) {
        if (stripped) state.drafts.set(fromId, stripped);
        else state.drafts.delete(fromId);
      }
    }
    if (text) el.input.value = appendDraft(el.input.value, text);
    shared.conversationId = target.id;
    shared.itemKeys = placed.map(item => item.key);
    shared.textAdded = text;
    shared.moving = false;
    shared.files = [];
    shared.summary = shareSummary(placed.map(item => item.kind), text ? shared.meta : {});
    if (shared.release) {
      void shared.release();
      shared.release = null;
    }
    showAttachNote(notes.filter(Boolean).join(" "));
    renderAttachments();
    updateControls();
    autosize();
    renderShare();
  }

  /** Abgelaufener, noch nicht untergebrachter Inhalt: aus Zustand und Gerät entfernen, Hinweis */
  function expireShared() {
    const shared = state.shared;
    state.shared = null;
    if (shared.release) {
      void shared.release();
      shared.release = null;
    }
    renderShare();
    showAttachNote(SHARE_TEXT.expired);
    // Eine jüngere Übergabe kann noch liegen
    void takeShares();
  }

  /** Zeile „Geteilt: …" im Gespräch mit dem geteilten Inhalt, ohne Gespräch immer */
  function renderShare() {
    const shared = state.shared;
    const here = !!shared && (!shared.conversationId || (!!state.conversation && state.conversation.id === shared.conversationId));
    el.shareNote.hidden = !here;
    if (!here) return;
    const hint = shared.moving ? SHARE_TEXT.choose : shared.conversationId ? "" : SHARE_TEXT.unplaced;
    el.shareText.textContent = shared.summary + (hint ? ". " + hint : "");
    el.shareMove.textContent = shared.conversationId ? SHARE_TEXT.move : SHARE_TEXT.chooseButton;
    el.shareMove.setAttribute("aria-expanded", shared.moving ? "true" : "false");
  }

  /** „Anderes Gespräch": Liste öffnen; das nächste gewählte Gespräch nimmt den geteilten Inhalt mit */
  function startShareMove() {
    if (!state.shared) return;
    state.shared.moving = true;
    renderShare();
    openSidebar();
  }

  /** Liste ohne Wahl geschlossen: der geteilte Inhalt bleibt, wo er ist */
  function stopShareMove() {
    if (!state.shared || !state.shared.moving) return;
    state.shared.moving = false;
    renderShare();
  }

  /**
   * Beim Öffnen der App und beim Zurückkehren: Benachrichtigungen des gerade
   * sichtbaren Gesprächs schließen, dazu die zu Rückfragen, die inzwischen
   * entschieden oder abgelaufen sind (Kategorie und Frage-Kennung stehen in
   * der Benachrichtigung; der tag allein kann inzwischen eine neuere Antwort
   * bezeichnen). Fehler bleiben still.
   */
  async function closeSettledNotifications() {
    const registration = state.update.registration;
    if (!registration || typeof registration.getNotifications !== "function") return;
    if (typeof document.visibilityState === "string" && document.visibilityState !== "visible") return;
    let list = [];
    try {
      list = (await registration.getNotifications()) || [];
    } catch {
      return;
    }
    const open = state.conversation && chatInView() ? state.conversation.id : null;
    const choices = new Map();
    for (const n of list) {
      const data = n && n.data;
      if (!data || typeof data.conversationId !== "string") continue;
      if (data.conversationId === open) {
        n.close();
        continue;
      }
      if (data.category !== "choice" || typeof data.choiceId !== "string" || !LINK_ID_PATTERN.test(data.conversationId)) continue;
      const entry = choices.get(data.conversationId) || [];
      entry.push(n);
      choices.set(data.conversationId, entry);
    }
    for (const [conversationId, notes] of choices) {
      try {
        const ids = notes.map(n => n.data.choiceId).join(",");
        const { ok, data } = await api("GET", "/api/conversations/" + conversationId + "/choices?ids=" + encodeURIComponent(ids));
        if (!ok || !data || !Array.isArray(data.choices)) continue;
        for (const n of notes) {
          const choice = data.choices.find(c => c && c.id === n.data.choiceId);
          if (choice && choice.state !== "open") n.close();
        }
      } catch {
        // offline; beim nächsten Öffnen wieder
      }
    }
  }

  // --- Anwesenheit (Issue #226) ----------------------------------------------

  /**
   * Meldet dem Server, welches Gespräch dieser Tab gerade sichtbar offen hat
   * (in den Einstellungen: keines). Sichtbar heißt: Seite im Vordergrund und
   * mit Fokus. Für ein sichtbares Gespräch schickt der Server keinen Push.
   * Jede Meldung trägt eine steigende Nummer, damit eine verspätete einen
   * neueren Wechsel nicht überschreibt. gone: Seite wird verlassen (per
   * sendBeacon, das auch beim Schließen noch rausgeht).
   */
  function reportPresence(options) {
    const gone = !!(options && options.gone);
    if (state.presence.gone || (state.leaving && !gone)) return;
    if (gone) state.presence.gone = true;
    // Einstellungen oder Offene Fäden (Issue #293): kein Gespräch zu sehen
    const settingsOpen = !chatInView();
    const hidden = typeof document.visibilityState === "string" && document.visibilityState !== "visible";
    let focused = true;
    try {
      if (typeof document.hasFocus === "function") focused = document.hasFocus();
    } catch {
      // ohne Auskunft zählt nur die Sichtbarkeit
    }
    const body = JSON.stringify({
      tab: state.presence.tab,
      seq: ++state.presence.seq,
      conversation: !gone && !settingsOpen && state.conversation ? state.conversation.id : null,
      visible: !gone && !hidden && focused,
      ...(gone ? { gone: true } : {}),
    });
    const nav = window.navigator;
    if (gone && nav && typeof nav.sendBeacon === "function") {
      try {
        if (nav.sendBeacon(PRESENCE_PATH, new Blob([body], { type: "text/plain" }))) return;
      } catch {
        // dann wie sonst per fetch
      }
    }
    try {
      Promise.resolve(
        fetch(PRESENCE_PATH, {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body,
          keepalive: gone,
        })
      ).catch(() => {});
    } catch {
      // offline; die nächste Meldung kommt spätestens in 30 Sekunden
    }
  }

  /** Erste Meldung und danach alle 30 Sekunden, solange die Seite offen ist */
  function startPresence() {
    reportPresence();
    if (state.presence.timer) clearInterval(state.presence.timer);
    state.presence.timer = setInterval(() => reportPresence(), PRESENCE_INTERVAL_MS);
  }

  // --- Live-Ereignisse -------------------------------------------------------

  /** keepNotice: ein wartender Balken bleibt, der Ausfall dauert an (Neuaufbau) */
  function closeEvents(keepNotice) {
    if (!keepNotice) live.clearNotice();
    if (state.reconnectTimer) clearTimeout(state.reconnectTimer);
    state.reconnectTimer = null;
    // Ein offener Wiederholungsversuch entfällt, das nächste open gleicht ab
    clearSyncTimer();
    if (state.events) state.events.close();
    state.events = null;
    state.connected = false;
  }

  function connectEvents() {
    closeEvents(true);
    const conversation = state.conversation;
    if (!conversation || state.leaving) return;
    const generation = state.generation;
    const source = new EventSource("/api/conversations/" + conversation.id + "/events");
    state.events = source;
    live.eventsStarted();
    const current = () => state.events === source && generation === state.generation;

    source.addEventListener("open", () => {
      if (!current()) return;
      state.reconnectDelay = 1000;
      state.connected = true;
      live.clearNotice();
      // Nach einem Abbruch (etwa Neustart des Bots) kann eine neue Oberfläche da sein
      if (state.eventsLost) {
        state.eventsLost = false;
        void checkUiVersion();
      }
      // Nach jedem open abgleichen: was vor der ersten Anmeldung oder in einer
      // Lücke entstanden ist, kam nie als Ereignis. Der Hinweis verschwindet
      // erst nach gelungenem Abgleich.
      void syncMessages();
      // Ebenso die Karte des Ziels (Issue #76): Änderungen in der Lücke kamen nie als Ereignis
      void loadGoal();
    });
    // Ziel geändert (Issue #76): aus Browser, Terminal, Telegram oder der laufenden Arbeit
    source.addEventListener("goal", event => {
      if (!current()) return;
      const data = parse(event);
      if (!data || !("card" in data)) return;
      state.goalSeq++;
      state.goal = goalCardOrNull(data.card);
      renderGoalCard();
    });
    // Rückfrage entschieden oder abgelaufen (Issue #115), aus jedem Kanal
    source.addEventListener("choice", event => {
      if (!current()) return;
      const data = parse(event);
      if (!data || data.conversationId !== conversation.id) return;
      applyChoice(data.choice);
      void loadJobs();
    });
    source.addEventListener("status", event => {
      if (!current()) return;
      const data = parse(event);
      if (!data) return;
      state.statusSeq++;
      setRunning(!!data.running, !!data.awaiting, data.approvalId);
    });
    source.addEventListener("progress", event => {
      if (!current()) return;
      const data = parse(event);
      if (data) addProgress(data.kind === "tool" ? "tool" : "snippet", data.text);
    });
    source.addEventListener("notice", event => {
      if (!current()) return;
      const data = parse(event);
      if (data) addProgress("notice", data.text);
    });
    source.addEventListener("message", event => {
      if (!current()) return;
      const data = parse(event);
      if (!data) return;
      addMessages([data]);
      // Rückfrage beim Server nicht lesbar: Stand nachholen, bei Fehlern mit neuem Versuch
      if (unresolvedChoiceId(data) && !state.syncTimer) void syncMessages();
      // Antwort da: Fäden erkennt und schließt der Server danach (Issue #293)
      if (data.role === "assistant") scheduleThreadsRefresh();
      if (data.source === "job") void loadJobs();
    });
    // Gespräch wurde gelöscht (auch in einem anderen Browser)
    source.addEventListener("deleted", () => {
      if (!current()) return;
      void conversationGone(conversation.id);
    });
    source.addEventListener("error", event => {
      if (!current()) return;
      // Fachlicher Fehler vom Server: benanntes Ereignis mit Daten
      if (typeof event.data === "string") {
        const data = parse(event);
        if (!data) return;
        if (data.id) addMessages([data]);
        else addLocalError(String(data.text || "Unbekannter Fehler"));
        // Sprechmodus (Issue #250): nur der fachliche Fehler des Turns, nie der Abriss der Verbindung unten
        if (speechMode) speechMode.turnError();
        return;
      }
      // Verbindung weg: selbst neu verbinden, vorher Anmeldung prüfen
      source.close();
      state.events = null;
      state.connected = false;
      state.eventsLost = true;
      if (state.leaving) return;
      // Balken erst nach der Frist (Issue #1074)
      live.scheduleNotice();
      const delay = state.reconnectDelay;
      state.reconnectDelay = Math.min(delay * 2, RECONNECT_MAX_MS);
      state.reconnectTimer = setTimeout(async () => {
        state.reconnectTimer = null;
        if (generation !== state.generation) return;
        try {
          await api("GET", "/api/me");
        } catch {
          // offline oder abgemeldet; bei 401 hat api() schon umgeleitet
        }
        if (generation === state.generation && !state.leaving) connectEvents();
      }, delay);
    });
  }

  // --- Aktivität der Gespräche (Seitenleiste) ----------------------

  function closeActivity() {
    if (state.activityTimer) clearTimeout(state.activityTimer);
    state.activityTimer = null;
    if (state.activityEvents) state.activityEvents.close();
    state.activityEvents = null;
  }

  /**
   * Neue Antwort oder Meldung: letzte Aktivität live setzen,
   * ist es nicht offen, bekommt es den Neu-Punkt. Ein unbekanntes Topic
   * (neu angelegt) holt die Liste neu.
   */
  function applyActivity(id, lastActivity) {
    if (!LINK_ID_PATTERN.test(id) || !Number.isFinite(parseTime(lastActivity))) return;
    const knownWeb = !isTelegramId(id) && state.conversations.find(c => c.id === id);
    if (knownWeb && knownWeb.lastActivity && timeKey(knownWeb.lastActivity) >= timeKey(lastActivity)) return;
    // Neue Antwort oder Meldung: Fäden nachholen (Issue #293)
    scheduleThreadsRefresh();
    void loadJobs();
    const open = !!state.conversation && state.conversation.id === id;
    if (!open) markUnread(id);
    if (id === "dm") {
      const dm = state.telegram.dm;
      if (!dm) {
        void refreshConversations();
        return;
      }
      if (!dm.lastActivity || timeKey(dm.lastActivity) < timeKey(lastActivity)) {
        state.telegram.dm = Object.assign({}, dm, { lastActivity });
      }
    } else if (!isTelegramId(id)) {
      const entry = state.conversations.find(c => c.id === id);
      if (!entry) { void refreshConversations(); return; }
      if (!entry.lastActivity || timeKey(entry.lastActivity) < timeKey(lastActivity)) {
        state.conversations = state.conversations.map(c => c.id === id
          ? Object.assign({}, c, { lastActivity, updatedAt: timeKey(c.updatedAt) > timeKey(lastActivity) ? c.updatedAt : lastActivity })
          : c).sort((a, b) => timeKey(b.updatedAt).localeCompare(timeKey(a.updatedAt)));
      }
      if (entry.title === DEFAULT_TITLE) void refreshConversations();
    } else {
      const topics = applyTopicActivity(state.telegram.topics, id, lastActivity);
      if (!topics) {
        void refreshConversations();
        return;
      }
      state.telegram.topics = topics;
      // Neues Topic: den Titel setzt der Server aus der ersten Nachricht, die Liste holt ihn
      const topic = topics.find(t => t.id === id);
      if (topic && topic.title === DEFAULT_TITLE) void refreshConversations();
    }
    renderConversationList();
  }

  /**
   * Ein Strom für alle Gespräche, unabhängig vom offenen Gespräch.
   * Er bringt nur ID und Zeitpunkt (activity) oder nur die ID (topic), nie
   * Nachrichteninhalt; den bekommt nur der Strom des offenen Gesprächs.
   * Auch ohne Direktchat und Topics offen: Motor-Änderungen (engine) gelten
   * für reine Web-Gespräche genauso (Issue #126).
   */
  function connectActivity() {
    closeActivity();
    if (state.leaving) return;
    const source = new EventSource(ACTIVITY_EVENTS_PATH);
    state.activityEvents = source;
    live.activityConnecting();
    const current = () => state.activityEvents === source;
    source.addEventListener("open", () => {
      if (!current()) return;
      state.activityDelay = 1000;
      // Was während der Lücke passiert ist, kam nie als Ereignis; auch eine neue Oberfläche
      if (state.activityWasOpen) {
        void refreshConversations();
        if (state.menu && state.menu.place === "engine") void loadEngineMenu();
        void checkUiVersion();
      }
      state.activityWasOpen = true;
    });
    source.addEventListener("activity", event => {
      if (!current()) return;
      const data = parse(event);
      if (data && typeof data.id === "string") applyActivity(data.id, data.lastActivity);
    });
    // Rückfrage entschieden oder abgelaufen (Issue #115): nur Kennung und Zustand.
    // Steht sie im offenen Gespräch noch offen da, den Verlauf abgleichen
    source.addEventListener("choice", event => {
      if (!current()) return;
      const data = parse(event);
      if (data) void loadJobs();
      if (!data || typeof data.id !== "string" || data.state === "open" || !state.conversation) return;
      const shown = state.messages.some(m => (m.choice && m.choice.id === data.id && m.choice.state === "open") || unresolvedChoiceId(m) === data.id);
      if (shown && !state.choicePending.has(data.id)) void syncMessages();
    });
    // Topic in Telegram umbenannt oder angelegt (Issue #32): Liste abgleichen,
    // das setzt Seitenleiste und Kopfzeile; kein Neu-Punkt, es kam keine Nachricht
    source.addEventListener("topic", event => {
      if (!current()) return;
      const data = parse(event);
      if (data && typeof data.id === "string" && isTelegramId(data.id)) void refreshConversations();
    });
    // Motor geändert (Issue #126): /motor aus Telegram, Browser oder Terminal,
    // Standard oder „Auf Standard" auf der Einstellungsseite. Ohne Inhalt: Liste
    // abgleichen, das setzt die Pille der Kopfzeile ohne Neuladen
    source.addEventListener("engine", () => {
      if (!current()) return;
      void refreshConversations();
      if (state.menu && state.menu.place === "engine") void loadEngineMenu();
      if (settingsView && typeof settingsView.refreshEngines === "function") void settingsView.refreshEngines();
    });
    source.addEventListener("error", () => {
      if (!current()) return;
      source.close();
      state.activityEvents = null;
      if (state.leaving) return;
      const delay = state.activityDelay;
      state.activityDelay = Math.min(delay * 2, RECONNECT_MAX_MS);
      state.activityTimer = setTimeout(() => {
        state.activityTimer = null;
        if (!state.leaving) connectActivity();
      }, delay);
    });
  }

  // --- Befehlsliste (Issue #77) ----------------------------------------------

  /** Holt GET /api/commands einmal; nach einem Fehlschlag beim nächsten Öffnen erneut. */
  async function loadCommands() {
    if (state.commandsStatus === "loading" || state.commandsStatus === "ok") return;
    state.commandsStatus = "loading";
    try {
      const { status, data } = await api("GET", "/api/commands");
      if (status === 200 && data && Array.isArray(data.commands)) {
        state.commands = normalizeCommands(data.commands);
        state.commandsStatus = "ok";
      } else {
        state.commandsStatus = "failed";
      }
    } catch {
      state.commandsStatus = "failed";
    }
    // Eingabe inzwischen verlassen: die späte Antwort öffnet die Liste nicht wieder
    if (document.activeElement === el.input) updateCommandList();
  }

  /** Öffnet, filtert oder schließt die Liste passend zur Eingabe. */
  function updateCommandList() {
    const value = el.input.value;
    const query = commandQuery(value);
    if (query === null || value === state.commandDismissed || !state.conversation || isClosed()) {
      if (value !== state.commandDismissed) state.commandDismissed = null;
      closeCommandList();
      return;
    }
    state.commandDismissed = null;
    if (!state.commandOpen && (state.commandsStatus === "idle" || state.commandsStatus === "failed")) void loadCommands();
    // /b64 nur, wo Anhänge gehen (Issue #73; seit #112 auch in Web-Gesprächen, nicht im geschlossenen Topic)
    const known = (attachRefusal() ? [] : LOCAL_COMMANDS).concat(state.commands || []);
    const matches = filterCommands(known, query);
    const waiting = state.commandsStatus === "loading" || state.commandsStatus === "idle";
    const failed = state.commandsStatus === "failed";
    // Keine Treffer: ohne Hinweis zu, damit normales Senden ungestört bleibt
    if (!matches.length && !waiting && !failed) {
      closeCommandList();
      return;
    }
    // Web-Gespräche (Issue #112): sonst bliebe der zuerst allein bekannte /b64 markiert, wenn die
    // Befehle des Servers nachkommen. Telegram-Gespräche behalten die Markierung wie bisher.
    const telegram = !!state.conversation && isTelegramId(state.conversation.id);
    const previous = telegram || state.commandMoved ? state.commandMatches[state.commandIndex] : null;
    const keep = previous ? matches.findIndex(c => c.name === previous.name) : -1;
    state.commandMatches = matches;
    state.commandIndex = keep >= 0 ? keep : 0;
    state.commandOpen = true;
    renderCommandList();
  }

  function closeCommandList() {
    if (!state.commandOpen && el.commandList.hidden) return;
    state.commandOpen = false;
    state.commandMatches = [];
    state.commandIndex = 0;
    state.commandMoved = false;
    renderCommandList();
  }

  /** Namen und Beschreibungen nur über textContent. */
  function renderCommandList() {
    const open = state.commandOpen;
    el.commandList.hidden = !open;
    if (!open) {
      el.commandList.replaceChildren();
      if (el.input.removeAttribute) el.input.removeAttribute("aria-activedescendant");
      return;
    }
    const fragment = document.createDocumentFragment();
    let active = null;
    state.commandMatches.forEach((command, index) => {
      const li = document.createElement("li");
      li.className = "command-option";
      li.id = "command-option-" + index;
      li.setAttribute("role", "option");
      li.setAttribute("data-name", command.name);
      li.setAttribute("aria-selected", index === state.commandIndex ? "true" : "false");
      const head = document.createElement("span");
      head.className = "command-head";
      const name = document.createElement("span");
      name.className = "command-name";
      name.textContent = "/" + command.name;
      head.appendChild(name);
      if (command.argsHint) {
        const hint = document.createElement("span");
        hint.className = "command-args";
        hint.textContent = command.argsHint;
        head.appendChild(hint);
      }
      li.appendChild(head);
      if (command.description) {
        const desc = document.createElement("span");
        desc.className = "command-desc";
        desc.textContent = command.description;
        li.appendChild(desc);
      }
      li.addEventListener("click", () => pickCommand(index));
      if (index === state.commandIndex) active = li;
      fragment.appendChild(li);
    });
    // Hinweis auch unter lokalen Befehlen (/b64), solange die Liste des Servers fehlt
    const serverMissing = state.commandsStatus !== "ok";
    if (!state.commandMatches.length || serverMissing) {
      const note = document.createElement("li");
      note.className = "command-note";
      note.setAttribute("role", "presentation");
      note.textContent = state.commandsStatus === "failed" ? "Befehlsliste gerade nicht erreichbar." : "Befehle werden geladen …";
      fragment.appendChild(note);
    }
    el.commandList.replaceChildren(fragment);
    // Markierten Eintrag im sichtbaren Ausschnitt halten, auch beim Umlauf
    if (active && typeof active.scrollIntoView === "function") active.scrollIntoView({ block: "nearest" });
    if (state.commandMatches.length) el.input.setAttribute("aria-activedescendant", "command-option-" + state.commandIndex);
    else if (el.input.removeAttribute) el.input.removeAttribute("aria-activedescendant");
  }

  /** Übernimmt den Befehl ins Feld, sendet nie. */
  function pickCommand(index) {
    const command = state.commandMatches[index];
    if (!command) return;
    const value = commandFill(command);
    el.input.value = value;
    state.commandDismissed = value;
    closeCommandList();
    updateControls();
    autosize();
    el.input.focus();
    if (typeof el.input.setSelectionRange === "function") el.input.setSelectionRange(value.length, value.length);
  }

  /**
   * Tasten bei offener Liste; true, wenn die Taste verbraucht ist. Läuft vor
   * dem Senden per Enter. Nicht während IME-Eingabe; Shift+Enter bleibt
   * Zeilenumbruch, auf Touch-Geräten wählt nur Antippen (Enter wie bisher).
   */
  function commandKeydown(event) {
    if (!state.commandOpen || event.isComposing || event.keyCode === 229) return false;
    const count = state.commandMatches.length;
    if (event.key === "Escape") {
      event.preventDefault();
      // Sonst schlösse das Fenster zusätzlich Menü oder Schublade
      if (typeof event.stopPropagation === "function") event.stopPropagation();
      state.commandDismissed = el.input.value;
      closeCommandList();
      return true;
    }
    if (!count) return false;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      state.commandIndex = (state.commandIndex + (event.key === "ArrowDown" ? 1 : -1) + count) % count;
      state.commandMoved = true;
      renderCommandList();
      return true;
    }
    if (event.key === "Enter" && !event.shiftKey && !touchInput) {
      event.preventDefault();
      pickCommand(state.commandIndex);
      return true;
    }
    return false;
  }

  // --- Anhänge (Issue #73) ---------------------------------------------------

  function attachmentsOf(id) {
    return (id && state.attachments.get(id)) || [];
  }

  function currentAttachments() {
    return state.conversation ? attachmentsOf(state.conversation.id) : [];
  }

  /** Warum im offenen Gespräch nichts angehängt werden kann; null, wenn es geht */
  function attachRefusal() {
    if (!state.conversation) return ATTACHMENT_TEXT.noConversation;
    if (isClosed()) return ATTACHMENT_TEXT.closed;
    return null;
  }

  /** Hinweis über den Chips (abgelehnte Datei, ungültiger Code); leer blendet ihn aus */
  function showAttachNote(text) {
    el.attachNote.textContent = text || "";
    el.attachNote.hidden = !text;
  }

  /**
   * Einziger Weg in die Anhangsliste: Büroklammer, Ziehen, Einfügen und /b64
   * landen alle hier. Einträge { file, name?, kind?, preview? }. Prüft Art,
   * Größe und Anzahl; was nicht passt, nennt der Hinweis über den Chips.
   * Gibt die Zahl der angehängten Dateien zurück.
   */
  function addAttachments(entries) {
    const refusal = attachRefusal();
    if (refusal) {
      showAttachNote(refusal);
      return 0;
    }
    // Während des Sendens gehört die Liste dem laufenden Senden: ablehnen, sichtbar
    if (state.sending) {
      showAttachNote(ATTACHMENT_TEXT.sending);
      return 0;
    }
    const id = state.conversation.id;
    let list = state.attachments.get(id);
    if (!list) {
      list = [];
      state.attachments.set(id, list);
    }
    const problems = [];
    let added = 0;
    for (const entry of entries) {
      const file = entry.file;
      const kind = entry.kind || attachmentKind(file);
      const problem = attachmentProblem(file, kind, state.telegramConfigured);
      if (problem) {
        problems.push(problem);
        continue;
      }
      if (list.length >= MAX_ATTACHMENTS) {
        problems.push(ATTACHMENT_TEXT.tooMany);
        break;
      }
      const item = attachmentItem(entry, kind);
      list.push(item);
      added++;
      if (!item.preview && kind === "image") void loadPreview(item);
    }
    if (!list.length) state.attachments.delete(id);
    showAttachNote(problems[0] || "");
    renderAttachments();
    updateControls();
    return added;
  }

  /** Neuer Anhang aus einem geprüften Eintrag { file, name?, preview?, duration? } */
  function attachmentItem(entry, kind) {
    const file = entry.file;
    return {
      key: "a" + ++state.attachmentSeq,
      file,
      name: attachmentName(entry.name || file.name, kind, file.type),
      size: file.size,
      kind,
      preview: entry.preview || null,
      // Aufnahme aus dem Browser (Issue #109): Dauer und lokale Wiedergabe
      duration: typeof entry.duration === "number" ? entry.duration : null,
      audioUrl: null,
      player: null,
      status: "ready",
      id: null,
      error: "",
    };
  }

  /** Vorschau aus den Bytes, nur für erkannte Bildtypen (nie der angegebene Typ) */
  async function loadPreview(item) {
    try {
      if (item.size <= LOCAL_PREVIEW_MAX_BYTES) {
        const bytes = new Uint8Array(await item.file.arrayBuffer());
        const mime = sniffImage(bytes);
        if (!mime) return;
        item.preview = "data:" + mime + ";base64," + bytesToBase64(bytes);
      } else {
        item.preview = await scaledPreview(item.file);
        if (!item.preview) return;
      }
      if (currentAttachments().includes(item)) renderAttachments();
    } catch {
      // ohne Vorschau: das Symbol bleibt
    }
  }

  /**
   * Große Bilder (über 8 MB): im Browser dekodieren und auf höchstens
   * SCALED_PREVIEW_SIDE Pixel verkleinert als PNG-data:-URL. Nur, wenn die
   * ersten Bytes ein Bild sind; ohne createImageBitmap oder canvas null.
   */
  async function scaledPreview(file) {
    if (typeof window.createImageBitmap !== "function" || typeof file.slice !== "function") return null;
    if (!sniffImage(new Uint8Array(await file.slice(0, 16).arrayBuffer()))) return null;
    const bitmap = await window.createImageBitmap(file);
    try {
      const scale = Math.min(1, SCALED_PREVIEW_SIDE / Math.max(bitmap.width, bitmap.height, 1));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const context = canvas.getContext && canvas.getContext("2d");
      if (!context) return null;
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const url = canvas.toDataURL("image/png");
      return /^data:image\/png;base64,/.test(url) ? url : null;
    } finally {
      if (typeof bitmap.close === "function") bitmap.close();
    }
  }

  function removeAttachment(key) {
    if (state.sending || !state.conversation) return;
    const id = state.conversation.id;
    const list = attachmentsOf(id);
    const index = list.findIndex(item => item.key === key);
    if (index < 0) return;
    releaseAudio(list[index]);
    list.splice(index, 1);
    if (!list.length) state.attachments.delete(id);
    showAttachNote("");
    renderAttachments();
    updateControls();
    el.input.focus();
  }

  function attachmentStatusText(item) {
    if (item.status === "uploading") return "Lädt hoch …";
    if (item.status === "error") return item.error || "Hochladen fehlgeschlagen.";
    const size = [item.duration !== null ? formatClock(item.duration) : "", formatFileSize(item.size)].filter(Boolean).join(" · ");
    return item.status === "done" ? (size ? size + " · hochgeladen" : "hochgeladen") : size;
  }

  /**
   * Wiedergabe einer Aufnahme vor dem Senden: ein <audio> ohne eigene
   * Bedienung je Anhang, die Objekt-URL entsteht erst hier (und nach der
   * Rückkehr auf die Seite neu). Die CSP erlaubt dafür media-src blob:.
   */
  function recordingPlayer(item) {
    if (!item.audioUrl && window.URL && typeof window.URL.createObjectURL === "function") {
      item.audioUrl = window.URL.createObjectURL(item.file);
    }
    if (!item.player) {
      const player = document.createElement("audio");
      player.setAttribute("preload", "metadata");
      player.hidden = true;
      player.addEventListener("play", () => renderAttachments());
      player.addEventListener("pause", () => renderAttachments());
      player.addEventListener("ended", () => renderAttachments());
      item.player = player;
    }
    if (item.audioUrl && item.player.getAttribute("src") !== item.audioUrl) item.player.setAttribute("src", item.audioUrl);
    return item.player;
  }

  /** Objekt-URL und Wiedergabe eines Anhangs freigeben (Entfernen, Senden, Verlassen) */
  function releaseAudio(item) {
    if (!item) return;
    if (item.player) {
      if (typeof item.player.pause === "function") item.player.pause();
      item.player.removeAttribute("src");
      item.player = null;
    }
    if (item.audioUrl) {
      if (window.URL && typeof window.URL.revokeObjectURL === "function") window.URL.revokeObjectURL(item.audioUrl);
      item.audioUrl = null;
    }
  }

  /** Abspielen/Pause für eine Aufnahme im Chip */
  function playButton(item) {
    const player = recordingPlayer(item);
    const playing = player.paused === false && !player.ended;
    const button = document.createElement("button");
    button.setAttribute("type", "button");
    button.className = "icon-button attachment-play";
    button.setAttribute("aria-label", playing ? "Pause" : "Aufnahme abspielen");
    button.setAttribute("aria-pressed", playing ? "true" : "false");
    const icon = pathIcon(playing ? ["M8 5v14M16 5v14"] : ["M8 5l11 7-11 7z"]);
    if (icon) button.appendChild(icon);
    button.addEventListener("click", () => {
      if (player.paused === false && !player.ended) {
        player.pause();
        return;
      }
      const started = typeof player.play === "function" ? player.play() : null;
      if (started && typeof started.catch === "function") started.catch(() => {});
    });
    return button;
  }

  /** Chip über der Eingabe: Vorschau oder Symbol, Name, Größe bzw. Zustand, Entfernen. Alles als Text. */
  function attachmentChip(item) {
    const chip = document.createElement("li");
    chip.className = "attachment-chip";
    chip.setAttribute("data-key", item.key);
    chip.setAttribute("data-status", item.status);
    if (item.preview) {
      const img = document.createElement("img");
      img.className = "attachment-thumb";
      img.setAttribute("src", item.preview);
      img.setAttribute("alt", "");
      chip.appendChild(img);
    } else {
      const box = document.createElement("span");
      box.className = "attachment-thumb attachment-symbol";
      const icon = attachmentIcon(item.kind);
      if (icon) box.appendChild(icon);
      chip.appendChild(box);
    }
    const info = document.createElement("span");
    info.className = "attachment-info";
    const name = document.createElement("span");
    name.className = "attachment-name";
    name.textContent = item.name;
    info.appendChild(name);
    const meta = document.createElement("span");
    meta.className = "attachment-meta";
    meta.textContent = attachmentStatusText(item);
    info.appendChild(meta);
    chip.appendChild(info);
    if (item.duration !== null && item.kind === "audio") {
      chip.appendChild(playButton(item));
      chip.appendChild(item.player);
    }
    const remove = document.createElement("button");
    remove.setAttribute("type", "button");
    remove.className = "icon-button attachment-remove";
    remove.setAttribute("aria-label", item.name + " entfernen");
    remove.disabled = state.sending;
    if (typeof document.createElementNS === "function") {
      const ns = "http://www.w3.org/2000/svg";
      const svg = document.createElementNS(ns, "svg");
      svg.setAttribute("viewBox", "0 0 24 24");
      svg.setAttribute("aria-hidden", "true");
      const cross = document.createElementNS(ns, "path");
      cross.setAttribute("d", "M7 7l10 10M17 7L7 17");
      svg.appendChild(cross);
      remove.appendChild(svg);
    }
    remove.addEventListener("click", () => removeAttachment(item.key));
    chip.appendChild(remove);
    return chip;
  }

  function renderAttachments() {
    const list = currentAttachments();
    el.attachments.replaceChildren(...list.map(attachmentChip));
    el.attachments.hidden = list.length === 0;
  }

  /** Das Ziehen trägt Dateien (nicht markierten Text oder Links) */
  function draggingFiles(event) {
    const types = event.dataTransfer && event.dataTransfer.types;
    return !!types && Array.prototype.indexOf.call(types, "Files") >= 0;
  }

  /** Ruhige Markierung der Ablagefläche, nur wo Anhänge gehen */
  function setDropping(on) {
    if (on && !attachRefusal()) el.main.setAttribute("data-drop", "true");
    else if (el.main.removeAttribute) el.main.removeAttribute("data-drop");
  }

  function renderAttachmentsOf(id) {
    if (state.conversation && state.conversation.id === id) renderAttachments();
  }

  /**
   * Base64-Code als Bild anhängen (/b64, data:image/…); rest bleibt danach im
   * Feld. Ungültiger Code: Hinweis, nichts angehängt, das Feld bleibt, wie es
   * war. true, wenn das Bild angehängt ist.
   */
  function takeBase64(code, rest) {
    const refusal = attachRefusal();
    if (refusal) {
      showAttachNote(refusal);
      return false;
    }
    const result = decodeImageBase64(code);
    if (!result.ok) {
      showAttachNote(result.error);
      return false;
    }
    const file = new Blob([result.bytes], { type: result.mime });
    const preview = result.bytes.length <= LOCAL_PREVIEW_MAX_BYTES ? "data:" + result.mime + ";base64," + result.base64 : null;
    const added = addAttachments([{ file, name: "bild." + IMAGE_EXTENSIONS[result.mime], kind: "image", preview }]);
    if (!added) return false;
    el.input.value = rest;
    updateControls();
    autosize();
    updateCommandList();
    return true;
  }

  /** Eine Datei als Rohdaten hochladen (POST …/attachments), Name prozentkodiert in X-File-Name */
  async function uploadFile(conversationId, item) {
    const res = await fetch("/api/conversations/" + conversationId + "/attachments", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": item.file.type || "application/octet-stream", "X-File-Name": encodeURIComponent(item.name) },
      body: item.file,
    });
    return apiResult(res);
  }

  /**
   * Lädt die noch nicht hochgeladenen Anhänge der Liste nacheinander hoch;
   * schon hochgeladene behalten ihre ID. Zustand und Fehler stehen am Chip.
   * Die IDs in Reihenfolge, oder null, wenn einer fehlschlug, eine ID fehlt
   * oder das Gespräch inzwischen gewechselt wurde.
   */
  async function uploadPending(conversationId, list, generation) {
    let failed = false;
    for (const item of list.slice()) {
      if (item.status === "done" && item.id) continue;
      if (generation !== state.generation || state.leaving) return null;
      item.status = "uploading";
      item.error = "";
      renderAttachmentsOf(conversationId);
      try {
        const { status, data } = await uploadFile(conversationId, item);
        if (status === 201 && data && typeof data.id === "string" && FILE_ID_PATTERN.test(data.id)) {
          item.id = data.id;
          item.status = "done";
        } else {
          item.status = "error";
          item.error = (data && typeof data.error === "string" && data.error) || "Hochladen fehlgeschlagen (Fehler " + status + ").";
          if (status === 415) item.error = attachmentTypeError(item.error, state.telegramConfigured);
          failed = true;
        }
      } catch {
        item.status = "error";
        item.error = ATTACHMENT_TEXT.offline;
        failed = true;
      }
      renderAttachmentsOf(conversationId);
    }
    if (failed) {
      if (state.conversation && state.conversation.id === conversationId) showAttachNote(ATTACHMENT_TEXT.retry);
      return null;
    }
    const ids = list.map(item => item.id);
    return ids.every(id => typeof id === "string" && FILE_ID_PATTERN.test(id)) ? ids : null;
  }

  /** Dateien aus der Zwischenablage: files, sonst die Datei-Einträge in items (ältere Safari) */
  function clipboardFiles(data) {
    if (data.files && data.files.length) return Array.from(data.files);
    const out = [];
    for (const item of Array.from(data.items || [])) {
      if (!item || item.kind !== "file" || typeof item.getAsFile !== "function") continue;
      const file = item.getAsFile();
      if (file) out.push(file);
    }
    return out;
  }

  /**
   * Strg/Cmd+V (Issue #73): Bilder und andere Dateien werden Anhänge, auch
   * mehrere; Text fügt der Browser wie gewohnt ein, auch neben Bildern.
   * Nur clipboardData, keine Clipboard-API: geht auch ohne sicheren Kontext
   * im Heimnetz.
   */
  function onPaste(event) {
    const data = event.clipboardData;
    if (!data) return;
    const files = clipboardFiles(data);
    const text = typeof data.getData === "function" ? String(data.getData("text/plain") || "") : "";
    // Base64-Code (Entscheidung 0012): sofort zum Bild, der Code kommt nie ins Feld,
    // auch wenn die Zwischenablage zugleich Dateien trägt
    const value = String(el.input.value || "");
    const start = typeof el.input.selectionStart === "number" ? el.input.selectionStart : value.length;
    const end = typeof el.input.selectionEnd === "number" ? el.input.selectionEnd : value.length;
    const before = value.slice(0, start);
    const after = value.slice(end);
    const code = text ? base64Source(before + text + after) : null;
    let source = null;
    let rest = "";
    if (code !== null && /^\s*\/b64/i.test(before + text) && code.trim()) {
      source = code;
    } else if (/^\s*data:image\//i.test(text)) {
      source = text;
      rest = before + after;
    }
    if (source !== null) {
      event.preventDefault();
      // Ungültiger Code: auch die Dateien bleiben draußen, das Feld bleibt, wie es war
      if (takeBase64(source, rest) && files.length) addAttachments(files.map(file => ({ file })));
      return;
    }
    if (files.length) {
      // Kopierte Dateien bringen oft nur ihren Namen als Text mit: den nicht einfügen
      const names = files.map(f => String((f && f.name) || "").trim());
      if (!text.trim() || names.includes(text.trim())) event.preventDefault();
      addAttachments(files.map(file => ({ file })));
    }
  }

  // --- Sprachaufnahme (Issue #109) -------------------------------------------

  /**
   * Mikrofon antippen: Freigabe anfragen, dann aufnehmen. Nur wo Anhänge
   * gehen, nicht beim Senden, nicht bei fünf Anhängen. Jeder Schritt prüft,
   * ob die Aufnahme noch dieselbe ist: Verwerfen, Gesprächswechsel und
   * Verlassen setzen state.recording zurück, späte Freigaben und Ereignisse
   * geben dann nur noch das Mikrofon frei.
   */
  async function startRecording() {
    if (!canRecord || state.recording || state.sending || talkActive() || callActive()) return;
    const refusal = attachRefusal();
    if (refusal) {
      showAttachNote(refusal);
      return;
    }
    if (currentAttachments().length >= MAX_ATTACHMENTS) {
      showAttachNote(ATTACHMENT_TEXT.tooMany);
      return;
    }
    const type = recordingFormat(window.MediaRecorder);
    if (!type) {
      showAttachNote(RECORDING_TEXT.unsupported);
      return;
    }
    const rec = { phase: "requesting", conversationId: state.conversation.id, type, stream: null, recorder: null, chunks: [], startedAt: 0, stoppedAt: 0, tick: null, limit: null };
    state.recording = rec;
    showAttachNote("");
    updateControls();
    let stream;
    try {
      stream = await window.navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (err) {
      if (state.recording !== rec) return;
      state.recording = null;
      showAttachNote(microphoneProblem(err));
      updateControls();
      return;
    }
    // Inzwischen verworfen (Gesprächswechsel, Verlassen): Mikrofon sofort wieder frei
    if (state.recording !== rec) {
      stopTracks(stream);
      return;
    }
    rec.stream = stream;
    try {
      const recorder = new window.MediaRecorder(stream, { mimeType: type });
      rec.recorder = recorder;
      recorder.ondataavailable = event => {
        if (state.recording === rec && event && event.data && event.data.size > 0) rec.chunks.push(event.data);
      };
      recorder.onstop = () => void finishRecording(rec);
      recorder.onerror = () => failRecording(rec, RECORDING_TEXT.broken);
      recorder.start();
    } catch {
      failRecording(rec, RECORDING_TEXT.failed);
      return;
    }
    rec.phase = "recording";
    rec.startedAt = Date.now();
    rec.limit = setTimeout(() => stopRecording(rec), RECORDING_MAX_MS);
    el.recorderTime.textContent = formatClock(0);
    updateControls();
    scheduleTick(rec);
    if (typeof el.recorderStop.focus === "function") el.recorderStop.focus();
  }

  /** Laufende Zeit, sekundengenau nach der Uhr (Timer im Hintergrund können sich verspäten) */
  function scheduleTick(rec) {
    const elapsed = Date.now() - rec.startedAt;
    rec.tick = setTimeout(() => {
      if (state.recording !== rec || rec.phase !== "recording") return;
      const now = Date.now() - rec.startedAt;
      el.recorderTime.textContent = formatClock(Math.min(now, RECORDING_MAX_MS));
      if (now >= RECORDING_MAX_MS) stopRecording(rec);
      else scheduleTick(rec);
    }, 1000 - (elapsed % 1000));
  }

  function clearRecordingTimers(rec) {
    clearTimeout(rec.tick);
    clearTimeout(rec.limit);
    rec.tick = null;
    rec.limit = null;
  }

  /** Stopp (Knopf oder Höchstdauer): der Recorder liefert die letzten Daten, dann entsteht der Chip */
  function stopRecording(rec) {
    if (!rec || state.recording !== rec || rec.phase !== "recording") return;
    rec.phase = "stopping";
    rec.stoppedAt = Date.now();
    clearRecordingTimers(rec);
    el.recorderTime.textContent = formatClock(Math.min(rec.stoppedAt - rec.startedAt, RECORDING_MAX_MS));
    try {
      rec.recorder.stop();
    } catch {
      failRecording(rec, RECORDING_TEXT.broken);
      return;
    }
    // Das Mikrofon ist sofort frei; die gepufferten Daten kommen trotzdem
    stopTracks(rec.stream);
    updateControls();
  }

  /**
   * Nach dem stop-Ereignis: genau ein Anhang aus allen Daten, Typ und Endung
   * nach den ersten Bytes. Nur im Gespräch, in dem aufgenommen wurde, und
   * nur, wenn die Aufnahme nicht inzwischen verworfen wurde.
   */
  async function finishRecording(rec) {
    if (state.recording !== rec) return;
    // Stoppt der Browser selbst (Mikrofon weg), gilt das wie Stopp
    if (!rec.stoppedAt) rec.stoppedAt = Date.now();
    rec.phase = "finishing";
    clearRecordingTimers(rec);
    stopTracks(rec.stream);
    const blob = new Blob(rec.chunks);
    let mime = null;
    try {
      mime = blob.size ? sniffRecording(new Uint8Array(await blob.slice(0, 12).arrayBuffer())) : null;
    } catch {
      mime = null;
    }
    if (state.recording !== rec) return;
    detachRecorder(rec);
    state.recording = null;
    if (!state.conversation || state.conversation.id !== rec.conversationId) {
      updateControls();
      return;
    }
    if (!blob.size || !mime) {
      showAttachNote(blob.size ? RECORDING_TEXT.broken : RECORDING_TEXT.empty);
      updateControls();
      return;
    }
    const file = new Blob([blob], { type: mime });
    const duration = Math.min(rec.stoppedAt - rec.startedAt, RECORDING_MAX_MS);
    const added = addAttachments([{ file, name: recordingName(new Date(rec.startedAt), RECORDING_EXTENSIONS[mime]), kind: "audio", duration }]);
    if (!added) updateControls();
    if (typeof el.input.focus === "function") el.input.focus();
  }

  function detachRecorder(rec) {
    if (!rec.recorder) return;
    rec.recorder.ondataavailable = null;
    rec.recorder.onstop = null;
    rec.recorder.onerror = null;
  }

  /**
   * Aufnahme verwerfen (Knopf, Gesprächswechsel, Einstellungen, Verlassen):
   * nichts wird angehängt, alle Spuren stoppen. Eine noch offene
   * Freigabe-Anfrage gibt ihr Mikrofon beim Eintreffen selbst frei.
   */
  function discardRecording() {
    const rec = state.recording;
    if (!rec) return;
    state.recording = null;
    clearRecordingTimers(rec);
    detachRecorder(rec);
    if (rec.recorder && rec.recorder.state !== "inactive") {
      try {
        rec.recorder.stop();
      } catch {
        // schon beendet
      }
    }
    stopTracks(rec.stream);
    rec.chunks = [];
    updateControls();
  }

  /** Fehler beim Start oder während der Aufnahme: verwerfen, Meldung am Eingabefeld */
  function failRecording(rec, text) {
    if (state.recording !== rec) return;
    discardRecording();
    showAttachNote(text);
  }

  // --- Sprechmodus (Issue #250) ----------------------------------------------

  /**
   * Zustandsmaschine aus speech.js; ohne speech.js gibt es den Modus nicht.
   * Sie bekommt, was im Gespräch passiert (status, Nachrichten, Abgleich),
   * und meldet Änderungen zurück, damit der Bereich neu gezeichnet wird.
   */
  const speechMode = typeof createSpeechMode === "function"
    ? createSpeechMode({
      win: window,
      fetch: (...args) => fetch(...args),
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: id => clearTimeout(id),
      storage: localStore(),
      messages: () => state.messages,
      running: () => state.running,
      onChange: () => renderTalk(),
      onLevel: () => renderTalkLevel(),
      // Die eigene Nachricht kommt in reinen Web-Gesprächen nicht als Ereignis: über den Verlauf nachladen
      onAccepted: () => {
        void syncMessages();
        // Der Titel entsteht aus der ersten Nachricht
        if (state.conversation && conversationTitle(state.conversation) === "Neues Gespräch") void refreshConversations();
      },
      requestSync: () => void syncMessages(),
      onUnauthorized: () => goToLogin(),
      // Inzwischen geschlossen (anderer Browser): sperren wie beim Senden
      onClosed: id => {
        applyConversation({ id, closed: true });
        void refreshConversations();
      },
      microphoneProblem,
      stopTracks,
    })
    : null;

  function localStore() {
    try {
      return window.localStorage || null;
    } catch {
      return null;
    }
  }

  /**
   * Telefonhörer (Issue #258): Zustandsmaschine aus call.js; ohne call.js
   * gibt es ihn nicht. Er spricht über den WebSocket GET /api/call und
   * meldet Änderungen zurück, damit die Ansicht neu gezeichnet wird.
   */
  const callMode = typeof createCallMode === "function"
    ? createCallMode({
      win: window,
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: id => clearTimeout(id),
      storage: localStore(),
      onChange: () => renderCall(),
      onLevel: () => renderCallLevel(),
      onTick: () => renderCallTime(),
      onUnauthorized: () => goToLogin(),
      microphoneProblem,
      stopTracks,
    })
    : null;

  /** Der Sprechmodus belegt den Platz der Eingabebox (auch ein stehender Fehler, bis er geschlossen ist) */
  function talkActive() {
    return !!speechMode && speechMode.active();
  }

  /**
   * Erster bereiter Modus, den dieser Browser kann, oder null. Die Liste
   * kommt aus readySpeechModes (heute nur local); ein weiterer Modus
   * (Issue #245) hängt sich dort ein, ohne dass dieser Code umgebaut wird.
   */
  function talkMode() {
    if (!speechMode || typeof readySpeechModes !== "function" || typeof speechModeSupported !== "function") return null;
    for (const mode of readySpeechModes(state.voice)) {
      if (mode.id === "local" && speechModeSupported(window, mode.status)) return mode;
    }
    return null;
  }

  /** GET /api/voice; ohne Antwort (503, Netz) gibt es keinen Knopf */
  async function loadVoice() {
    if (!speechMode && !callMode) return;
    try {
      const { ok, data } = await api("GET", "/api/voice");
      state.voice = ok && data ? data : null;
    } catch {
      state.voice = null;
    }
    updateControls();
  }

  /** Tipp auf „Sprechen": Mikrofon und Ausgabe werden in diesem Tipp angefragt bzw. freigeschaltet */
  function startTalk() {
    const mode = talkMode();
    if (!mode || !state.conversation || isClosed() || state.sending || state.recording || talkActive() || callActive()) return;
    closeCommandList();
    showAttachNote("");
    speechMode.start(state.conversation.id, mode.status);
    if (typeof el.talkPanel.focus === "function") el.talkPanel.focus();
  }

  /** Auflegen per Knopf (oder Fehler geschlossen): zurück zur Eingabebox */
  function endTalk() {
    if (!talkActive()) return;
    speechMode.hangUp();
    if (!el.talk.hidden && !el.talk.disabled && typeof el.talk.focus === "function") el.talk.focus();
    else if (!el.input.disabled && typeof el.input.focus === "function") el.input.focus();
  }

  /** Auflegen ohne Fokuswechsel: Gesprächswechsel, Abmelden, Verlassen, Neuladen, Einstellungen */
  function hangUpTalk() {
    if (talkActive()) speechMode.hangUp();
  }

  /** Bereich des Sprechmodus nach dem Zustand zeichnen; der Zustand steht immer als Text da */
  function renderTalk() {
    if (!speechMode) return;
    const view = speechMode.view();
    el.talkPanel.hidden = !view.active;
    if (view.active) {
      el.talkPanel.setAttribute("data-phase", view.phase);
      // Antippen wirkt nur beim Sprechen (unterbrechen, freischalten) und beim Denken (abbrechen?)
      el.talkPanel.setAttribute("data-tap", view.phase === "speaking" || (view.phase === "thinking" && !view.confirm) ? "true" : "false");
      el.talkDot.setAttribute("data-mic", view.micOpen ? "open" : "closed");
      el.talkState.textContent = view.label;
      el.talkStep.textContent = view.step || "";
      el.talkNote.textContent = view.note || "";
      el.talkNote.hidden = !view.note;
      el.talkHeard.textContent = view.heard ? "Du: " + view.heard : "";
      el.talkHeard.hidden = !view.heard;
      el.talkReply.textContent = view.reply ? brandName() + ": " + view.reply : "";
      el.talkReply.hidden = !view.reply;
      el.talkLevel.hidden = !view.micOpen;
      el.talkConfirm.hidden = !view.confirm;
      el.talkPause.hidden = !view.canPause || view.confirm;
      el.talkResume.hidden = !view.canResume;
      el.talkHangup.hidden = view.ended;
      el.talkClose.hidden = !view.ended;
      renderTalkLevel();
    }
    updateControls();
  }

  /** Pegel: stehender Balken, Breite springt ohne Übergang */
  function renderTalkLevel() {
    if (!speechMode) return;
    const view = speechMode.view();
    const width = view.micOpen ? Math.min(100, Math.round(Math.sqrt(Math.max(0, view.level)) * 140)) : 0;
    el.talkLevelBar.style.width = width + "%";
    el.talkLevelBar.setAttribute("data-voice", view.voiceActive ? "true" : "false");
  }

  // --- Telefonhörer (Issue #258) -----------------------------------------------

  /** Die Ansicht des Telefonhörers belegt den Platz der Eingabebox (auch „Aufgelegt" und ein Fehler, bis geschlossen) */
  function callActive() {
    return !!callMode && callMode.active();
  }

  /** modes.call, wenn bereit und dieser Browser ihn kann; sonst null (dann gibt es keinen Knopf) */
  function callStatus() {
    if (!callMode || typeof readyCallMode !== "function" || typeof callSupported !== "function") return null;
    const status = readyCallMode(state.voice);
    return status && callSupported(window, status) ? status : null;
  }

  /** Tipp auf „Telefonhörer": AudioContext, Mikrofon und Verbindung entstehen in diesem Tipp */
  function startCall() {
    const status = callStatus();
    if (!status || !state.conversation || isClosed() || state.sending || state.recording || talkActive() || callActive()) return;
    closeCommandList();
    showAttachNote("");
    callMode.start(state.conversation.id, status, agentLabel(state.conversation.agent || "general"));
    if (typeof el.callPanel.focus === "function") el.callPanel.focus();
  }

  /** Auflegen per Knopf, Schließen nach „Aufgelegt" oder Fehler: zurück zur Eingabebox */
  function endCall() {
    if (!callActive()) return;
    callMode.hangUp();
    if (!el.call.hidden && !el.call.disabled && typeof el.call.focus === "function") el.call.focus();
    else if (!el.input.disabled && typeof el.input.focus === "function") el.input.focus();
  }

  /** Auflegen ohne Fokuswechsel: Gesprächswechsel, Abmelden, Verlassen, Neuladen, Einstellungen */
  function hangUpCall() {
    if (callActive()) callMode.hangUp();
  }

  /** Ansicht des Telefonhörers nach dem Zustand zeichnen; der Zustand steht immer als Text da */
  function renderCall() {
    if (!callMode) return;
    const view = callMode.view();
    el.callPanel.hidden = !view.active;
    if (view.active) {
      el.callPanel.setAttribute("data-phase", view.phase);
      el.callPanel.setAttribute("data-tap", view.tappable ? "true" : "false");
      el.callAgent.textContent = view.agent || "";
      el.callDot.setAttribute("data-mic", view.micOpen ? "open" : "closed");
      el.callState.textContent = view.label;
      el.callStep.textContent = view.step || "";
      el.callExpect.textContent = view.expectation || "";
      el.callExpect.hidden = !view.expectation;
      el.callNote.textContent = view.note || "";
      el.callNote.hidden = !view.note;
      const lines = view.lines.map(line => {
        const p = document.createElement("p");
        p.className = "talk-line";
        p.setAttribute("data-who", line.who);
        p.textContent = (line.who === "user" ? "Du: " : brandName() + ": ") + line.text;
        return p;
      });
      el.callLines.replaceChildren(...lines);
      el.callLines.hidden = !lines.length;
      // Wartende Freigabe (Issue #259): dieselben Knöpfe wie im Verlauf, ein gesprochenes „ja" gibt nichts frei
      const approvals = view.approvals || [];
      el.callApproval.hidden = !approvals.length;
      if (approvals.length) {
        el.callApprovalText.textContent = CALL_TEXT.approval;
        const ui = { pending: state.callChoicePending, errors: state.callChoiceErrors, pick: pickCallChoice, open: () => {} };
        el.callApprovalChoices.replaceChildren(...approvals.map(a => choiceElement({ id: a.id, state: "open", options: a.options }, ui)));
      } else el.callApprovalChoices.replaceChildren();
      el.callHint.hidden = !view.hint;
      if (view.hint) el.callHintText.textContent = CALL_TEXT.hint;
      el.callMute.hidden = !view.canMute;
      el.callMute.setAttribute("aria-pressed", view.muted ? "true" : "false");
      el.callAgain.hidden = !view.canRetry;
      el.callHangup.hidden = !view.canHangup;
      el.callClose.hidden = !view.ended;
      el.callLevel.hidden = !(view.micOpen && (view.phase === "listening" || view.phase === "speaking"));
      renderCallTime();
      renderCallLevel();
    }
    updateControls();
  }

  /** Gesprächsdauer mm:ss; nach dem Auflegen „nach mm:ss" */
  function renderCallTime() {
    if (!callMode) return;
    const view = callMode.view();
    el.callTime.textContent = view.duration ? (view.ended ? "nach " + view.duration : view.duration) : "";
  }

  /** Pegel: stehender Balken, Breite springt ohne Übergang */
  function renderCallLevel() {
    if (!callMode) return;
    const view = callMode.view();
    const width = view.micOpen ? Math.min(100, Math.round(Math.sqrt(Math.max(0, view.level)) * 140)) : 0;
    el.callLevelBar.style.width = width + "%";
    el.callLevelBar.setAttribute("data-voice", view.voiceActive ? "true" : "false");
  }

  // --- Aktionen --------------------------------------------------------------

  async function send() {
    const conversation = state.conversation;
    if (!conversation || isClosed() || state.sending) return;
    // Erst die Aufnahme stoppen oder verwerfen (Issue #109); Enter geht dann nicht ins Leere
    if (state.recording) return;
    // Im Sprechmodus (Issue #250) und am Telefonhörer (Issue #258) ist die Eingabebox weg: nichts Getipptes nebenher senden
    if (talkActive() || callActive()) return;
    // /b64 und data:image/… (Issue #73): spätestens hier zum Anhang, nie als Text an den Server
    const code = base64Source(el.input.value);
    if (code !== null && !takeBase64(code, "")) return;
    const text = el.input.value;
    const answerable = state.awaiting && approvalShown();
    const urgent = isUrgentCommand(text);
    // Fester Stand der Liste: genau diese Einträge werden hochgeladen, gesendet und danach entfernt
    const pending = attachmentsOf(conversation.id).slice();
    // Steuerbefehle während einer Antwort gehen ohne Anhänge raus, die Chips bleiben stehen
    const withAttachments = pending.length > 0 && !(state.running && urgent);
    if (!text.trim() && !withAttachments) return;
    if (state.running && !answerable && !urgent) return;
    if (withAttachments && answerable) {
      showAttachNote(ATTACHMENT_TEXT.withAnswer);
      return;
    }
    state.sending = true;
    // Dieses Gespräch bleibt bis zum Ende in diesem Fenster, nicht in der Sicherung im Gerät
    state.sendingNow = { conversation: conversation.id, text };
    updateControls();
    if (withAttachments) renderAttachments();
    const generation = state.generation;
    const seq = state.statusSeq;
    try {
      // Erst hochladen, dann die Nachricht; schlägt ein Upload fehl, geht keine Nachricht raus
      const ids = withAttachments ? await uploadPending(conversation.id, pending, generation) : null;
      if (withAttachments && !ids) return;
      if (generation !== state.generation) return;
      // Antwort auf eine Rückfrage: an genau die angezeigte Frage gebunden
      const body = answerable ? { text, approvalId: state.approvalId } : ids ? { text, attachments: ids } : { text };
      const { status, data } = await api("POST", "/api/conversations/" + conversation.id + "/messages", body);
      const sent = status === 202 && data && data.message;
      // Gesendetes verschwindet auch nach einem Gesprächswechsel, sonst ginge es ein zweites Mal raus
      if (sent) forgetSent(conversation.id, text, ids ? pending : null);
      if (generation !== state.generation) return;
      if (sent) {
        closeCommandList();
        // Der Hinweis auf abgelehnte Anhänge bleibt stehen
        if (ids && el.attachNote.textContent !== ATTACHMENT_TEXT.sending) showAttachNote("");
        addMessages([data.message]);
        // Ohne status-Ereignis in der Zwischenzeit gilt der Turn als laufend;
        // ein Befehl wie /stop meldet selbst, ob danach noch etwas läuft (Issue #74)
        if (seq === state.statusSeq) setRunning(data.running !== false);
        // Der Titel entsteht aus der ersten Nachricht
        if (conversationTitle(state.conversation) === "Neues Gespräch") void refreshConversations();
      } else if (status === 409 && data && data.closed === true) {
        // Inzwischen geschlossen (anderer Browser): sperren, Entwurf bleibt, Meldung des Servers
        applyConversation({ id: conversation.id, closed: true });
        addLocalError(String(data.error || "Das Topic ist geschlossen."));
        void refreshConversations();
      } else if (status === 409) {
        if (data && data.stale) addLocalError(String(data.error || "Die Freigabe-Frage ist nicht mehr offen."));
        await syncMessages();
      } else {
        // Abgelaufene Uploads (nach 24 Stunden weg): beim nächsten Senden neu hochladen
        if (ids && status === 400 && data && typeof data.error === "string" && /^Anhang unbekannt/.test(data.error)) {
          for (const item of pending) {
            item.status = "ready";
            item.id = null;
          }
        }
        addLocalError((data && data.error) || "Senden fehlgeschlagen (Fehler " + status + ").");
      }
    } catch {
      if (!state.leaving) addLocalError("Server nicht erreichbar, Nachricht nicht gesendet.");
    } finally {
      state.sending = false;
      state.sendingNow = null;
      updateControls();
      renderAttachments();
      // Verborgen gesendet (Issue #229): das Gespräch ruht jetzt; was davon
      // nicht gesendet ist, kommt in die Sicherung
      if (document.visibilityState === "hidden") void stashDrafts();
      // Geteilter Inhalt wartete auf das Ende des Sendens (Issue #229)
      if (state.shared && !state.shared.conversationId) resumeShare();
    }
  }

  /**
   * Nach dem Senden: genau die gesendeten Anhänge und den gesendeten Text aus
   * dem Gespräch nehmen, ob es noch offen ist oder nicht. Danach Getipptes
   * oder ein neuer Entwurf bleibt stehen.
   */
  function forgetSent(id, text, pending) {
    // Gesendet: die Zeile „Geteilt: …" hat ihren Zweck erfüllt (Issue #229)
    if (state.shared && state.shared.conversationId === id) {
      state.shared = null;
      renderShare();
    }
    if (pending) {
      for (const item of pending) releaseAudio(item);
      const rest = attachmentsOf(id).filter(item => !pending.includes(item));
      if (rest.length) state.attachments.set(id, rest);
      else state.attachments.delete(id);
    }
    if (state.conversation && state.conversation.id === id) {
      if (el.input.value === text) el.input.value = "";
      if (!el.input.value) state.drafts.delete(id);
      updateControls();
      autosize();
    } else if (state.drafts.get(id) === text) {
      state.drafts.delete(id);
    }
  }

  async function stopTurn() {
    const conversation = state.conversation;
    if (!conversation || !state.running || state.stopping) return;
    state.stopping = true;
    updateControls();
    try {
      const { data } = await api("POST", "/api/conversations/" + conversation.id + "/stop");
      // Lief nichts mehr, den Stand neu holen
      if (!data || !data.stopping) {
        state.stopping = false;
        await loadMessages();
      }
    } catch {
      state.stopping = false;
    }
    updateControls();
  }

  async function newConversation(agent) {
    if (state.busy) return;
    state.busy = true;
    updateControls();
    try {
      const { conversation, error } = await createConversation(agent);
      if (conversation) {
        addConversation(conversation);
        closePicker(false);
        closeSidebar();
        // Erstes Topic überhaupt: jetzt auch den Sammelstrom der Aktivität öffnen
        if (!state.activityEvents && !state.activityTimer) connectActivity();
        openConversation(conversation);
        el.input.focus();
        // Die Antwort auf das Anlegen enthält noch keine Motor-Vorschau.
        await refreshConversations(conversation);
      }
      // Abgelehnt oder nur teilweise gespeichert: die Meldung des Servers zeigen
      if (error) reportError(error);
    } catch {
      if (!state.leaving) reportError("Server nicht erreichbar, kein Gespräch angelegt.");
    } finally {
      state.busy = false;
      updateControls();
      renderPicker(false);
    }
  }

  // --- Gespräche verwalten (Issue #21) ---------------------------------------

  /**
   * Holt die Agenten für die Auswahl; Fehler lassen es beim bisherigen Stand
   * (anfangs General). Auch bei jedem Öffnen der Auswahl (Issue #50), damit
   * gelöschte Agenten ohne Neuladen der Seite verschwinden.
   */
  let agentsRequest = 0;
  async function loadAgents() {
    const request = ++agentsRequest;
    try {
      const { ok, data } = await api("GET", "/api/agents");
      if (!ok || !data) return;
      // Ohne Versionsnummer (alter Server): nur die letzte Anfrage zählt
      if (!data.revision && request !== agentsRequest) return;
      applyAgents(data);
    } catch {
      // Auswahl bleibt bei General
    }
  }

  /**
   * Stand von /api/agents übernehmen, aus loadAgents oder aus den
   * Einstellungen nach Anlegen, Löschen, Wiederherstellen (Issue #51). Ein
   * älterer Stand (revision wie in settings.js) ersetzt nie einen neueren.
   * Danach sind Seitenleiste, Agenten-Chip, Auswahl für neue Gespräche und
   * „Agent ändern …" aktuell. false, wenn verworfen.
   */
  function applyAgents(data) {
    if (!data || !Array.isArray(data.agents)) return false;
    if (!revisionNotOlder(state.agentsRevision, data.revision)) return false;
    const list = data.agents
      .filter(a => a && typeof a.name === "string" && AGENT_NAME.test(a.name))
      .map(a => ({ name: a.name, label: typeof a.label === "string" && a.label.trim() ? a.label.trim() : agentLabel(a.name) }));
    if (!list.length) return false;
    if (data.revision && typeof data.revision.seq === "number") state.agentsRevision = data.revision;
    for (const a of list) agentLabels.set(a.name, a.label);
    const selected = state.pickerOpen && state.agents[state.pickerIndex] ? state.agents[state.pickerIndex].name : null;
    state.agents = list;
    state.defaultAgent = list.some(a => a.name === data.defaultAgent) ? data.defaultAgent : list[0].name;
    // Namen neu zeichnen, die schon mit dem Ersatznamen da stehen
    if (state.conversation) renderAgentChip();
    renderConversationList();
    if (state.pickerOpen) {
      // Markierung bleibt beim selben Agenten; ist er weg, zurück auf den Standard
      const index = list.findIndex(a => a.name === selected);
      const fallback = list.findIndex(a => a.name === state.defaultAgent);
      state.pickerIndex = index >= 0 ? index : Math.max(fallback, 0);
      const active = document.activeElement;
      renderPicker(Boolean(active && el.agentOptions.contains && el.agentOptions.contains(active)));
    }
    // Offenes „Agent ändern …" zeigt die neue Liste
    if (state.menu) renderMenus();
    return true;
  }

  /**
   * Auswahl des Agenten unter „Neues Gespräch": Liste mit Agentenpunkt und
   * Name, in der Seitenleiste (am Handy in der Schublade), kein Dialog.
   * Genau ein Tab-Stopp (der markierte Eintrag).
   */
  function renderPicker(focus) {
    el.agentPicker.hidden = !state.pickerOpen;
    el.newChat.setAttribute("aria-expanded", state.pickerOpen ? "true" : "false");
    if (!state.pickerOpen) {
      el.agentOptions.replaceChildren();
      return;
    }
    const fragment = document.createDocumentFragment();
    let selectedButton = null;
    state.agents.forEach((agent, i) => {
      const li = document.createElement("li");
      const button = document.createElement("button");
      button.className = "conversation agent-option";
      button.setAttribute("type", "button");
      button.setAttribute("role", "option");
      button.setAttribute("data-agent-option", agent.name);
      const selected = i === state.pickerIndex;
      button.setAttribute("aria-selected", selected ? "true" : "false");
      button.setAttribute("tabindex", selected ? "0" : "-1");
      button.disabled = state.busy;
      const name = document.createElement("span");
      name.className = "agent-option-name";
      name.setAttribute("data-agent", agent.name);
      const dot = document.createElement("span");
      dot.className = "agent-dot";
      name.appendChild(dot);
      const label = document.createElement("span");
      label.textContent = agent.label;
      name.appendChild(label);
      button.appendChild(name);
      button.addEventListener("click", () => {
        state.pickerIndex = i;
        void newConversation(agent.name);
      });
      li.appendChild(button);
      fragment.appendChild(li);
      if (selected) selectedButton = button;
    });
    el.agentOptions.replaceChildren(fragment);
    if (focus && selectedButton) selectedButton.focus();
  }

  function openPicker() {
    if (state.busy) return;
    state.menu = null;
    renderMenus();
    const index = state.agents.findIndex(a => a.name === state.defaultAgent);
    state.pickerIndex = index >= 0 ? index : 0;
    state.pickerOpen = true;
    renderPicker(true);
    // Katalog kann sich seit dem Laden der Seite geändert haben (Issue #50)
    void loadAgents();
  }

  function closePicker(focusNewChat) {
    state.pickerOpen = false;
    renderPicker(false);
    if (focusNewChat) el.newChat.focus();
  }

  /** Pfeiltasten wandern (reihum), Pos1/Ende an den Rand, Enter übernimmt, Escape schließt. */
  function pickerKeydown(event) {
    const count = state.agents.length;
    if (!state.pickerOpen || !count) return;
    const steps = { ArrowDown: 1, ArrowUp: -1 };
    let next = null;
    if (event.key in steps) next = (state.pickerIndex + steps[event.key] + count) % count;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = count - 1;
    else if (event.key === "Enter") {
      event.preventDefault();
      const agent = state.agents[state.pickerIndex] || state.agents[0];
      void newConversation(agent.name);
      return;
    } else if (event.key === "Escape") {
      event.preventDefault();
      if (typeof event.stopPropagation === "function") event.stopPropagation();
      closePicker(true);
      return;
    }
    if (next === null) return;
    event.preventDefault();
    state.pickerIndex = next;
    renderPicker(true);
  }

  /** Offenes Gespräch lässt sich umbenennen und verwalten (Web-Gespräch oder Topic außer General, nicht der Direktchat) */
  function canManage() {
    return !!state.conversation && canRenameId(state.conversation.id);
  }

  /** Titel in der Kopfzeile als Eingabefeld: Enter speichert, Escape bricht ab. */
  function startRename() {
    if (!canManage() || state.editingTitle) return;
    state.menu = null;
    renderMenus();
    state.editingTitle = true;
    el.titleInput.value = conversationTitle(state.conversation);
    el.titleInput.removeAttribute && el.titleInput.removeAttribute("aria-invalid");
    el.titleInput.disabled = false;
    el.title.hidden = true;
    el.titleInput.hidden = false;
    el.titleInput.focus();
    if (typeof el.titleInput.select === "function") el.titleInput.select();
  }

  /** Beendet die Bearbeitung ohne zu speichern; der Titel kommt aus dem aktuellen Stand. */
  function cancelRename(focusTitle) {
    if (!state.editingTitle) return;
    state.editingTitle = false;
    el.titleInput.hidden = true;
    el.title.hidden = false;
    if (state.conversation) el.title.textContent = conversationTitle(state.conversation);
    if (focusTitle) el.title.focus();
  }

  /**
   * Übernimmt ein geändertes Gespräch oder Topic (umbenannt, geschlossen,
   * geöffnet) in Kopfzeile und Liste. closed kommt nur vom neuen Stand.
   */
  function applyConversation(updated) {
    if (!updated || typeof updated !== "object" || typeof updated.id !== "string") return;
    state.entryChanges++;
    const replace = c => (c.id === updated.id ? mergeEntry(c, updated) : c);
    state.conversations = state.conversations.map(replace);
    state.telegram.topics = state.telegram.topics.map(replace);
    if (state.conversation && state.conversation.id === updated.id) {
      state.conversation = mergeEntry(state.conversation, updated);
      if (!state.editingTitle) el.title.textContent = conversationTitle(state.conversation);
      updatePlaceholder();
      // Geschlossenes Topic, das offen ist: „Ältere Topics" aufklappen, damit die Markierung zu sehen ist
      if (state.conversation.closed === true) state.olderOpen = true;
      updateControls();
    }
    renderConversationList();
    renderHeaderMenu();
  }

  async function saveRename() {
    const conversation = state.conversation;
    if (!state.editingTitle || state.renaming || !conversation) return;
    const raw = el.titleInput.value;
    // Leer gelassen: nichts ändern
    if (!String(raw).trim()) return cancelRename(true);
    // Topics nach den Regeln von Telegram (bis 128 Zeichen), Web-Gespräche wie bisher
    const topic = isTelegramId(conversation.id);
    const title = topic ? normalizeTopicTitle(raw) : normalizeTitle(raw);
    if (title === null) {
      el.titleInput.setAttribute("aria-invalid", "true");
      showConnection(topic
        ? "Der Name darf höchstens " + TOPIC_TITLE_MAX_CHARS + " Zeichen lang sein, ohne Steuerzeichen."
        : "Der Titel darf höchstens " + TITLE_MAX_CHARS + " Zeichen lang sein.");
      return;
    }
    if (title === conversationTitle(conversation)) return cancelRename(true);
    state.renaming = true;
    el.titleInput.disabled = true;
    const generation = state.generation;
    try {
      const { status, data } = await api("PATCH", "/api/conversations/" + conversation.id, { title });
      if (generation !== state.generation) return;
      // 500 mit conversation (Topic): in Telegram umbenannt, nur nicht überall gespeichert
      if ((status === 200 || status === 500) && data && data.conversation && data.conversation.id === conversation.id) {
        showConnection(status === 200 ? "" : String(data.error || "Umbenannt, aber nicht gespeichert."));
        state.editingTitle = false;
        el.titleInput.hidden = true;
        el.title.hidden = false;
        applyConversation(data.conversation);
        el.title.focus();
      } else if (status === 404 && (await confirmGone(conversation.id))) {
        cancelRename(false);
        void conversationGone(conversation.id);
      } else {
        el.titleInput.setAttribute("aria-invalid", "true");
        showConnection((data && data.error) || "Umbenennen fehlgeschlagen (Fehler " + status + ").");
      }
    } catch {
      if (!state.leaving) showConnection("Server nicht erreichbar, Titel nicht geändert.");
    } finally {
      state.renaming = false;
      el.titleInput.disabled = false;
      if (state.editingTitle) el.titleInput.focus();
    }
  }

  /** Umbenennen aus dem Menü eines Eintrags: Gespräch öffnen, dann den Titel bearbeiten. */
  function renameFrom(conversation) {
    if (!state.conversation || state.conversation.id !== conversation.id) openConversation(conversation);
    closeSidebar();
    startRename();
  }

  /**
   * Menü eines Web-Gesprächs (Kopfzeile oder Eintrag in der Seitenleiste):
   * Umbenennen und Löschen, Löschen erst nach der Rückfrage „Gespräch löschen?".
   */
  function actionsPanel(conversation, place) {
    const panel = document.createElement("div");
    panel.className = place === "entry" ? "entry-actions" : "actions-list";
    panel.setAttribute("role", "group");
    const confirming = !!state.menu && state.menu.confirm;
    const busy = state.deleting === conversation.id || state.closing === conversation.id || state.changingAgent === conversation.id;
    const add = (label, key, handler, strong) => {
      const button = document.createElement("button");
      button.className = strong ? "quiet-button action-confirm" : "quiet-button";
      button.setAttribute("type", "button");
      button.setAttribute("data-focus-key", place + ":" + key + ":" + conversation.id);
      button.textContent = label;
      button.disabled = busy;
      button.addEventListener("click", handler);
      panel.appendChild(button);
      return button;
    };
    if (isManagedTopicId(conversation.id)) {
      if (confirming) topicDeletePanel(panel, conversation, place, add);
      else if (state.menu && state.menu.agentPick) topicAgentPanel(panel, conversation, place);
      else topicMenuPanel(panel, conversation, place, add);
      return panel;
    }
    if (confirming) {
      panel.setAttribute("aria-label", "Gespräch löschen?");
      const question = document.createElement("p");
      question.className = "actions-question";
      question.textContent = "Gespräch löschen?";
      panel.appendChild(question);
      panel.className += " delete-confirm";
      deletionHints(panel, false);
      add(busy ? "Wird gelöscht …" : "Löschen", "delete-yes", () => void deleteConversation(conversation.id), true);
      if (state.storeBackend === "supabase") add("Samt Verlauf im Gedächtnis löschen", "delete-history", () => void deleteConversation(conversation.id, true), true);
      add("Abbrechen", "delete-no", () => closeMenu(true));
      panelError(panel);
    } else {
      panel.setAttribute("aria-label", "Optionen für " + conversationTitle(conversation));
      add("Umbenennen", "rename", () => {
        closeMenu(false);
        renameFrom(conversation);
      });
      add("Löschen", "delete", () => {
        // Fokus auf „Abbrechen": ein zweites Enter löscht nicht aus Versehen
        state.menu = Object.assign({}, state.menu, { confirm: true, focus: place + ":delete-no:" + conversation.id });
        renderMenus();
      });
    }
    return panel;
  }

  /** Bei beiden Löschwegen steht ausdrücklich dabei, was erhalten bleibt. */
  function deletionHints(panel, topic) {
    const hint = document.createElement("p");
    hint.className = "actions-hint";
    const local = topic ? "Alle Nachrichten darin verschwinden aus Telegram." : "Der lokale Verlauf, Anhänge und die Session werden gelöscht.";
    hint.textContent = local + (state.storeBackend === "supabase"
      ? " Bei „Löschen“ gilt: Der Verlauf im Gedächtnis von " + brandName() + " bleibt. „Samt Verlauf im Gedächtnis löschen“ entfernt zusätzlich den Nachrichtenverlauf samt Suchvektoren."
      : "");
    panel.appendChild(hint);
    const remains = document.createElement("p");
    remains.className = "actions-hint";
    remains.textContent = "Erhalten bleiben Fakten und Ziele, Wissenseinträge, gespeicherte Bilder, offene Fäden, Rückfragen, Dateien von Meldungen und Job-Logs.";
    panel.appendChild(remains);
  }

  /** Meldung im offenen Menü (Serverfehler), als Text in der Fehlerfarbe */
  function panelError(panel) {
    if (!state.menu || !state.menu.error) return;
    const error = document.createElement("p");
    error.className = "actions-error";
    error.setAttribute("role", "alert");
    error.textContent = state.menu.error;
    panel.appendChild(error);
  }

  /**
   * Menü eines Topics (Issue #30): Umbenennen, Schließen bzw. Wieder öffnen,
   * „Löschen …". Löschen braucht das Recht „Nachrichten löschen"; fehlt es
   * oder ist es unbekannt, ist der Knopf gesperrt und darunter steht, warum.
   */
  function topicMenuPanel(panel, topic, place, add) {
    panel.setAttribute("aria-label", "Optionen für " + conversationTitle(topic));
    add("Umbenennen", "rename", () => {
      closeMenu(false);
      renameFrom(topic);
    });
    const closed = topic.closed === true;
    add(state.closing === topic.id ? (closed ? "Wird geöffnet …" : "Wird geschlossen …") : closed ? "Wieder öffnen" : "Schließen",
      "close", () => void setTopicClosed(topic.id, !closed));
    // Unabhängig von den Löschrechten (Issue #38)
    add("Agent ändern …", "agent", () => {
      state.menu = Object.assign({}, state.menu, { agentPick: true, error: null, focus: place + ":agent-option-" + (topic.agent || "general") + ":" + topic.id });
      renderMenus();
    });
    const rights = state.rights;
    const allowed = !!rights && rights.status === "ok" && rights.group === true && rights.deleteMessages === true;
    const del = add("Löschen …", "delete", () => {
      if (!allowed) return;
      // Fokus auf Abbrechen: ein zweites Enter löscht nichts
      state.menu = Object.assign({}, state.menu, { confirm: true, typed: "", error: null, focus: place + ":delete-no:" + topic.id });
      renderMenus();
    });
    if (!allowed) {
      del.disabled = true;
      const hint = document.createElement("p");
      hint.className = "actions-hint";
      hint.id = place + "-delete-hint-" + topic.id;
      del.setAttribute("aria-describedby", hint.id);
      if (!rights || rights.status === "loading") {
        hint.textContent = "Rechte des Bots werden geprüft …";
      } else if (rights.status === "failed") {
        hint.textContent = (rights.error || "Die Rechte des Bots konnten nicht geprüft werden.") + " Löschen bleibt gesperrt.";
      } else if (!rights.group) {
        hint.textContent = "Keine Forum-Gruppe eingerichtet, Löschen ist nicht möglich.";
      } else {
        hint.textContent = "Dem Bot fehlt das Recht „Nachrichten löschen\". In Telegram: Gruppe → Administratoren → Bot → „Nachrichten löschen\" einschalten.";
      }
      panel.appendChild(hint);
      if (rights && rights.status !== "loading") {
        add("Rechte erneut prüfen", "rights", () => void loadRights(true));
      }
    }
    panelError(panel);
  }

  /**
   * Rückfrage vor dem endgültigen Löschen eines Topics: Name nennen,
   * eintippen lassen, roter Knopf erst bei exakt gleichem Namen aktiv.
   * Name und Meldungen nur als Text; die Eingabe wird nicht normalisiert.
   * Verlangt wird der Name, den DELETE prüft: exactTitle, falls der Server ihn
   * liefert (Bestand mit Leerraum außen), sonst der Titel.
   */
  function topicDeletePanel(panel, topic, place, add) {
    const exact = typeof topic.exactTitle === "string" && topic.exactTitle ? topic.exactTitle : topic.title;
    const name = String(exact == null ? "" : exact);
    const busy = state.deleting === topic.id;
    panel.className += " delete-confirm";
    panel.setAttribute("aria-label", "Topic löschen");
    const question = document.createElement("p");
    question.className = "actions-question";
    question.textContent = "Topic ‚" + name + "' in Telegram endgültig löschen?";
    panel.appendChild(question);
    deletionHints(panel, true);
    const inputId = place + "-confirm-name-" + topic.id;
    const label = document.createElement("label");
    label.className = "confirm-label";
    label.setAttribute("for", inputId);
    label.textContent = "Zum Bestätigen Namen eintippen";
    panel.appendChild(label);
    const input = document.createElement("input");
    input.className = "confirm-input";
    input.id = inputId;
    input.setAttribute("type", "text");
    input.setAttribute("autocomplete", "off");
    input.setAttribute("spellcheck", "false");
    input.setAttribute("data-focus-key", place + ":confirm-name:" + topic.id);
    input.value = (state.menu && state.menu.typed) || "";
    input.disabled = busy;
    panel.appendChild(input);
    const matches = () => input.value === name;
    const confirm = document.createElement("button");
    confirm.className = "danger-button";
    confirm.setAttribute("type", "button");
    confirm.setAttribute("data-focus-key", place + ":delete-yes:" + topic.id);
    confirm.textContent = busy ? "Wird gelöscht …" : "Löschen";
    confirm.disabled = busy || !matches();
    confirm.addEventListener("click", () => {
      if (matches()) void deleteTopic(topic.id, input.value);
    });
    const withHistory = state.storeBackend === "supabase" ? document.createElement("button") : null;
    if (withHistory) {
      withHistory.className = "danger-button";
      withHistory.setAttribute("type", "button");
      withHistory.setAttribute("data-focus-key", place + ":delete-history:" + topic.id);
      withHistory.textContent = "Samt Verlauf im Gedächtnis löschen";
      withHistory.disabled = busy || !matches();
      withHistory.addEventListener("click", () => { if (matches() && !busy) void deleteTopic(topic.id, input.value, true); });
    }
    input.addEventListener("input", () => {
      if (withHistory) withHistory.disabled = busy || !matches();
      // Ohne Neuzeichnen: Fokus und Cursor bleiben im Feld
      if (state.menu) state.menu.typed = input.value;
      confirm.disabled = busy || !matches();
    });
    input.addEventListener("keydown", event => {
      if (event.key !== "Enter" || event.isComposing) return;
      event.preventDefault();
      if (matches() && !busy) void deleteTopic(topic.id, input.value);
    });
    panel.appendChild(confirm);
    if (withHistory) panel.appendChild(withHistory);
    add("Abbrechen", "delete-no", () => closeMenu(true));
    panelError(panel);
  }

  /**
   * „Agent ändern …" (Issue #38): Liste der Agenten mit Punkt und Namen, der
   * aktuelle ist markiert (aria-current). Wahl sendet PATCH { agent }.
   */
  function topicAgentPanel(panel, topic, place) {
    const busy = state.changingAgent === topic.id;
    panel.setAttribute("aria-label", "Agent für " + conversationTitle(topic) + " wählen");
    const question = document.createElement("p");
    question.className = "actions-question";
    question.textContent = busy ? "Agent wird geändert …" : "Welcher Agent antwortet hier?";
    panel.appendChild(question);
    for (const agent of state.agents) {
      const button = document.createElement("button");
      button.className = "quiet-button agent-choice";
      button.setAttribute("type", "button");
      button.setAttribute("data-focus-key", place + ":agent-option-" + agent.name + ":" + topic.id);
      button.setAttribute("data-agent-choice", agent.name);
      const current = agent.name === (topic.agent || "general");
      if (current) button.setAttribute("aria-current", "true");
      button.disabled = busy;
      const name = document.createElement("span");
      name.className = "agent-option-name";
      name.setAttribute("data-agent", agent.name);
      const dot = document.createElement("span");
      dot.className = "agent-dot";
      name.appendChild(dot);
      const label = document.createElement("span");
      label.textContent = agent.label + (current ? " (aktuell)" : "");
      name.appendChild(label);
      button.appendChild(name);
      button.addEventListener("click", () => {
        if (current) closeMenu(true);
        else void changeTopicAgent(topic.id, agent.name);
      });
      panel.appendChild(button);
    }
    const cancel = document.createElement("button");
    cancel.className = "quiet-button";
    cancel.setAttribute("type", "button");
    cancel.setAttribute("data-focus-key", place + ":agent-cancel:" + topic.id);
    cancel.textContent = "Abbrechen";
    cancel.disabled = busy;
    cancel.addEventListener("click", () => closeMenu(true));
    panel.appendChild(cancel);
    panelError(panel);
  }

  /**
   * PATCH /api/conversations/topic-<n> mit { agent } (Issue #38). Danach
   * zeigen Seitenleiste und, falls das Topic offen ist, die Kopfzeile den
   * neuen Agenten; ältere Antworten behalten ihren Sprecher. Fehler stehen im
   * Menü, die Auswahl bleibt offen.
   */
  async function changeTopicAgent(id, agent) {
    if (state.changingAgent || state.deleting || state.closing) return;
    state.changingAgent = id;
    if (state.menu) state.menu.error = null;
    renderMenus();
    let error = null;
    try {
      const { status, data } = await api("PATCH", "/api/conversations/" + id, { agent });
      if (status === 200 && data && data.conversation && data.conversation.id === id) {
        state.changingAgent = null;
        if (state.conversation && state.conversation.id === id) keepSpeakers(data.conversation.agent);
        const menu = state.menu && state.menu.id === id ? state.menu : null;
        if (menu) state.menu = null;
        applyConversation(data.conversation);
        if (state.conversation && state.conversation.id === id) {
          renderAgentChip();
          renderMessages();
        }
        if (typeof data.note === "string" && data.note) showConnection(data.note);
        if (menu && menu.place === "header") el.conversationMenu.focus();
        else if (menu) focusKey("menu:" + id);
        // Der Agent bestimmt das Modell der nächsten Stufe.
        void refreshConversations();
        return;
      }
      if (status === 404 && (await confirmGone(id))) {
        state.changingAgent = null;
        state.menu = null;
        await conversationGone(id);
        return;
      }
      error = (data && data.error) || "Agent nicht geändert (Fehler " + status + ").";
    } catch {
      error = "Server nicht erreichbar, Agent nicht geändert.";
    }
    state.changingAgent = null;
    if (state.menu && state.menu.id === id) state.menu.error = error;
    else reportError(error);
    renderMenus();
  }

  function renderHeaderMenu() {
    renderEngineMenu();
    const open = !!state.menu && state.menu.place === "header" && canManage() && state.menu.id === state.conversation.id;
    const focused = focusedKey();
    el.conversationMenu.setAttribute("aria-expanded", open ? "true" : "false");
    el.conversationActions.hidden = !open;
    if (open) el.conversationActions.replaceChildren(actionsPanel(state.conversation, "header"));
    else el.conversationActions.replaceChildren();
    // Neu gezeichnet (z.B. nach einem Abgleich der Liste): Fokus im Menü behalten
    if (open && focused && focused.startsWith("header:") && !state.menuFocus) focusKey(focused);
  }

  /** data-focus-key des fokussierten Elements, sonst null */
  function focusedKey() {
    const active = document.activeElement;
    return active && typeof active.getAttribute === "function" ? active.getAttribute("data-focus-key") || null : null;
  }

  /**
   * Rechte des Bots holen, höchstens alle 60 s (der Server hält sie
   * ebenso lange). Ein Fehler zählt nie als erteiltes Recht.
   */
  async function loadRights(force) {
    const current = state.rights;
    if (state.rightsLoading) return;
    if (!force && current && current.status === "ok" && Date.now() - current.at < 60_000) return;
    state.rightsLoading = true;
    // Ein bekannter Stand bleibt sichtbar, bis der neue da ist
    if (!current || current.status !== "ok") {
      state.rights = { status: "loading", at: Date.now() };
      renderMenus();
    }
    let next;
    try {
      const { ok, data } = await api("GET", "/api/telegram/rights");
      if (ok && data && typeof data === "object") {
        next = { status: "ok", group: data.group === true, manageTopics: data.manageTopics === true, deleteMessages: data.deleteMessages === true, at: Date.now() };
      } else {
        next = { status: "failed", error: data && typeof data.error === "string" ? data.error : null, at: Date.now() };
      }
    } catch {
      next = { status: "failed", error: "Server nicht erreichbar.", at: Date.now() };
    }
    state.rightsLoading = false;
    state.rights = next;
    renderMenus();
  }

  /** POST .../close bzw. .../reopen; Fehler stehen im Menü, sonst schließt es */
  async function setTopicClosed(id, closed) {
    if (state.closing || state.deleting || state.changingAgent) return;
    state.closing = id;
    if (state.menu) state.menu.error = null;
    renderMenus();
    let error = null;
    try {
      const { status, data } = await api("POST", "/api/conversations/" + id + (closed ? "/close" : "/reopen"));
      // 500 mit conversation: in Telegram geändert, nur der Zustand fehlt
      if ((status === 200 || status === 500) && data && data.conversation && data.conversation.id === id) {
        state.closing = null;
        applyConversation(data.conversation);
        if (status !== 200) error = String(data.error || "Geändert, aber nicht gespeichert.");
      } else if (status === 404 && (await confirmGone(id))) {
        state.closing = null;
        state.menu = null;
        await conversationGone(id);
        return;
      } else {
        error = (data && data.error) || (closed ? "Schließen" : "Öffnen") + " fehlgeschlagen (Fehler " + status + ").";
      }
    } catch {
      error = "Server nicht erreichbar, nichts geändert.";
    }
    state.closing = null;
    if (error) {
      if (state.menu && state.menu.id === id) state.menu.error = error;
      else reportError(error);
    } else if (state.menu && state.menu.id === id) {
      const place = state.menu.place;
      state.menu = null;
      renderMenus();
      if (place === "header") el.conversationMenu.focus();
      else focusKey("menu:" + id);
      return;
    }
    renderMenus();
  }

  /**
   * DELETE /api/conversations/topic-<n> mit dem exakt eingetippten Namen.
   * deleted: true (auch mit cleanup „unvollständig") heißt gelöscht; 404
   * nach Abgleich ebenso. Alles andere: Meldung des Servers in der Rückfrage.
   */
  async function deleteTopic(id, confirmName, deleteHistory) {
    if (state.deleting || state.closing) return;
    state.deleting = id;
    if (state.menu) state.menu.error = null;
    renderMenus();
    let error = null;
    try {
      const { status, data } = await api("DELETE", "/api/conversations/" + id, Object.assign({ confirm: confirmName }, deleteHistory ? { deleteHistory: true } : {}));
      if ((status === 200 && data && data.deleted === true) || (status === 404 && (await confirmGone(id)))) {
        state.deleting = null;
        state.menu = null;
        await conversationGone(id);
        if (data && data.cleanup) showConnection("Topic gelöscht, das Aufräumen in " + brandName() + " war unvollständig (Details im Log).");
        return;
      }
      error = (data && data.error) || "Löschen fehlgeschlagen (Fehler " + status + ").";
      // Recht fehlt laut Server: Anzeige der Rechte auffrischen
      if (status === 403) state.rights = null;
    } catch {
      error = "Server nicht erreichbar, Topic nicht gelöscht.";
    }
    state.deleting = null;
    if (state.menu && state.menu.id === id) state.menu.error = error;
    else reportError(error);
    renderMenus();
    if (state.rights === null && state.menu) void loadRights(true);
  }

  /** Zeichnet beide Menüorte neu und setzt danach den gewünschten Fokus. */
  function renderMenus() {
    const focus = state.menu && state.menu.focus;
    state.menuFocus = !!focus;
    renderConversationList();
    renderHeaderMenu();
    state.menuFocus = false;
    if (focus) {
      state.menu.focus = null;
      focusKey(focus);
    }
  }

  function toggleMenu(place, id) {
    if (state.menu && state.menu.place === place && state.menu.id === id) return closeMenu(true);
    if (state.pickerOpen) closePicker(false);
    closeAttachMenu(false);
    state.menu = { place, id, confirm: false, agentPick: false, focus: place + (place === "engine" ? ":standard:" : ":rename:") + id, typed: "", error: null };
    if (place === "engine") state.engineMenuData = null;
    renderMenus();
    if (place === "engine") void loadEngineMenu();
    // Topic: ob Löschen erlaubt ist, weiß nur der Server
    if (place !== "engine" && isManagedTopicId(id)) void loadRights(false);
  }

  /** Schließt das offene Menü; mit focusToggle geht der Fokus zurück an seinen Knopf. */
  function closeMenu(focusToggle) {
    const menu = state.menu;
    if (!menu) return;
    state.menu = null;
    if (menu.place === "engine") state.engineMenuNotice = null;
    renderMenus();
    if (!focusToggle) return;
    if (menu.place === "engine") el.engine.focus();
    else if (menu.place === "header") el.conversationMenu.focus();
    else focusKey("menu:" + menu.id);
  }

  /** DELETE; läuft gerade eine Antwort, lehnt der Server mit 409 ab. */
  async function deleteConversation(id, deleteHistory) {
    if (state.deleting) return;
    state.deleting = id;
    renderMenus();
    try {
      const { status, data } = await api("DELETE", "/api/conversations/" + id, deleteHistory ? { deleteHistory: true } : undefined);
      if (status === 200 || status === 404) {
        state.deleting = null;
        state.menu = null;
        await conversationGone(id);
        return;
      }
      if (state.menu && state.menu.id === id) state.menu.error = (data && data.error) || "Löschen fehlgeschlagen.";
      if (status === 409) addLocalError("Solange " + brandName() + " antwortet, lässt sich das Gespräch nicht löschen. Erst stoppen oder die Antwort abwarten.");
      else addLocalError((data && data.error) || "Löschen fehlgeschlagen (Fehler " + status + ").");
    } catch {
      if (state.menu && state.menu.id === id) state.menu.error = "Server nicht erreichbar, Gespräch nicht gelöscht.";
      if (!state.leaving) addLocalError("Server nicht erreichbar, Gespräch nicht gelöscht.");
    } finally {
      state.deleting = null;
      renderMenus();
    }
  }

  /** true, wenn der Server das Web-Gespräch bzw. Topic nicht mehr in seiner Liste führt */
  async function confirmGone(id) {
    try {
      const { ok, data } = await api("GET", "/api/conversations");
      if (!ok || !data || !Array.isArray(data.conversations)) return false;
      if (!isTelegramId(id)) return !data.conversations.some(c => c && c.id === id);
      // Topics: nur mit Telegram-Teil in der Antwort entscheiden, sonst lieber nicht aufräumen
      const topics = data.telegram && Array.isArray(data.telegram.topics) ? data.telegram.topics : null;
      return !!topics && !topics.some(t => t && t.id === id);
    } catch {
      return false;
    }
  }

  function forgetConversation(id) {
    try {
      if (window.localStorage.getItem(LAST_CONVERSATION_KEY) === id) window.localStorage.removeItem(LAST_CONVERSATION_KEY);
    } catch {
      // privater Modus oder Speicher gesperrt
    }
  }

  /** Entfernt ein Web-Gespräch oder Topic aus den lokalen Listen, Neu-Punkten und Anheftungen */
  function dropConversation(id) {
    state.conversations = state.conversations.filter(c => c.id !== id);
    state.telegram.topics = state.telegram.topics.filter(t => t.id !== id);
    state.pinned.delete(id);
    clearUnread(id);
  }

  /**
   * Ein Web-Gespräch oder Topic gibt es nicht mehr (hier oder in einem
   * anderen Browser gelöscht): aus Liste, Entwürfen und gemerkter Auswahl
   * entfernen. War es offen, Live-Verbindung und Wiederholungen beenden und
   * ein vorhandenes Gespräch öffnen (jüngstes Web-Gespräch, Direktchat,
   * Topic). Gibt es keines mehr, bleibt der Leerzustand; nie wird eines
   * angelegt, denn das wäre ein neues Telegram-Topic (Issue #30).
   */
  async function conversationGone(id) {
    const wasKnown = !!findConversation(id);
    dropConversation(id);
    state.drafts.delete(id);
    forgetConversation(id);
    if (state.menu && state.menu.id === id) state.menu = null;
    const open = !!state.conversation && state.conversation.id === id;
    if (!open) {
      if (wasKnown) renderMenus();
      return;
    }
    cancelRename(false);
    closeEvents();
    discardRecording();
    hangUpTalk();
    hangUpCall();
    state.generation++;
    state.conversation = null;
    conversationFiles.select(null);
    state.messages = [];
    el.input.value = "";
    closeCommandList();
    updateControls();
    autosize();
    // Lokale Reihenfolge kann veraltet sein (Antworten verschieben die
    // Aktivität auf dem Server): Liste vor der Auswahl abgleichen
    await refreshConversations();
    if (state.conversation) {
      renderMenus();
      return;
    }
    // Der Abgleich kann den Eintrag noch kurz führen (Löschen läuft noch)
    dropConversation(id);
    const next = firstExisting();
    if (!next) {
      showNoConversation();
      return;
    }
    if (splitTopics(state.telegram.topics, undefined, state.pinned).older.some(t => t.id === next.id)) state.olderOpen = true;
    openConversation(next);
  }

  // --- Einstellungen (Issue #38) -----------------------------------------------

  const jobsView = window.TyboJobs ? window.TyboJobs.create({
    api, choiceElement, settledChoice, choicePending: state.choicePending, choiceErrors: state.choiceErrors, choiceNotices: state.choiceNotices,
    openConversation: openThreadConversation, requestId: () => randomTabId(window),
  }) : null;
  let jobsPushed = false;
  let jobsLeaving = false;
  const loadJobs = () => jobsView ? jobsView.load() : Promise.resolve();
  const pipelinesView = window.TyboPipelines ? window.TyboPipelines.create({ api, openConversation: openThreadConversation }) : null;
  const loadPipelines = () => pipelinesView ? pipelinesView.load() : Promise.resolve();
  let pipelinesPushed = false;
  let pipelinesLeaving = false;

  const settingsView = typeof createSettingsView === "function"
    ? createSettingsView({
      api,
      goToLogin,
      logout,
      agentLabel,
      setTimeout,
      clearTimeout,
      // Agenten angelegt, gelöscht, wiederhergestellt (Issue #51): Auswahl und Seitenleiste nachziehen
      onAgentsChanged: (data, options) => {
        if (data) applyAgents(data);
        // Gelöschte Agenten: ihre Topics nutzen jetzt General
        // Ältere Listen-Antworten (noch mit dem gelöschten Agenten) verfallen
        if (options && options.topicsChanged) {
          state.entryChanges++;
          void refreshConversations();
        }
      },
      // Name nur, wenn das Topic nachweislich aus der Gruppe der Seitenleiste stammt
      topicTitle: (chatId, topicId) => {
        if (!state.telegram.chatId || chatId !== state.telegram.chatId) return null;
        const topic = state.telegram.topics.find(t => t.id === "topic-" + topicId);
        return topic ? conversationTitle(topic) : null;
      },
      // Offene Fäden an oder aus (Issue #293): Eintrag in der Seitenleiste nachführen
      onThreadsChanged: () => void loadThreads(),
      // Reiterwechsel ersetzt die Adresse, ohne neuen Verlaufseintrag (Issue #39)
      onTab: tab => {
        replaceHash(settingsHash(tab));
        routeFromHash();
      },
    })
    : null;

  /** Adresse ohne neuen Verlaufseintrag setzen; null entfernt den Hash */
  function replaceHash(hash) {
    const loc = window.location;
    if (!window.history || typeof window.history.replaceState !== "function") return;
    // Markierung des Eintrags (Zurück am Handy, Issue #229) bleibt erhalten
    window.history.replaceState(window.history.state === undefined ? null : window.history.state, "", String(loc.pathname || "/") + String(loc.search || "") + (hash || ""));
  }

  /**
   * Zeigt Chat oder Einstellungen passend zur Adresse. #/einstellungen und
   * nicht fertige Reiter werden zu #/einstellungen/agenten. Neuladen und
   * Direktaufruf landen so in derselben Ansicht, der Browser-Zurück-Knopf
   * führt zum Chat.
   */
  function routeFromHash() {
    const hash = window.location ? window.location.hash : "";
    let tab = settingsView ? settingsTabFromHash(hash) : null;
    // Zurück-Knopf: landet der Schritt zurück wieder in den Einstellungen, Hash entfernen
    if (tab && state.closingSettings) {
      replaceHash(null);
      tab = null;
    }
    state.closingSettings = false;
    let pipelines = !tab && hash === "#/pipelines" && !!pipelinesView;
    if (pipelines && pipelinesLeaving) { replaceHash(null); pipelines = false; }
    pipelinesLeaving = false;
    if (pipelines) {
      hideThreadsView();
      if (jobsView && jobsView.isOpen()) { jobsView.hide(); jobsPushed = false; }
      if (settingsView && settingsView.isOpen()) { settingsView.hide(); el.openSettings.removeAttribute("aria-current"); }
      if (state.menu) closeMenu(false);
      if (state.pickerOpen) closePicker(false);
      cancelRename(false); closeSidebar(); discardRecording(); hangUpTalk(); hangUpCall();
      el.main.setAttribute("data-view", "pipelines");
      if (!pipelinesView.isOpen()) pipelinesView.show();
      reportPresence();
      return;
    }
    if (pipelinesView && pipelinesView.isOpen()) {
      pipelinesView.hide(); pipelinesPushed = false;
      el.main.setAttribute("data-view", "chat");
      if (!tab && hash !== THREADS_VIEW_HASH && hash !== "#/jobs" && !el.input.disabled) el.input.focus();
      reportPresence();
    }
    let jobs = !tab && hash === "#/jobs" && !!jobsView;
    if (jobs && jobsLeaving) { replaceHash(null); jobs = false; }
    jobsLeaving = false;
    if (jobs) {
      hideThreadsView();
      if (settingsView && settingsView.isOpen()) { settingsView.hide(); el.openSettings.removeAttribute("aria-current"); }
      if (state.menu) closeMenu(false);
      if (state.pickerOpen) closePicker(false);
      cancelRename(false); closeSidebar(); discardRecording(); hangUpTalk(); hangUpCall();
      el.main.setAttribute("data-view", "jobs");
      if (!jobsView.isOpen()) jobsView.show();
      reportPresence();
      return;
    }
    if (jobsView && jobsView.isOpen()) {
      jobsView.hide(); jobsPushed = false;
      el.main.setAttribute("data-view", "chat");
      if (!tab && hash !== THREADS_VIEW_HASH && !el.input.disabled) el.input.focus();
      reportPresence();
    }
    // Offene Fäden (Issue #293): #/faeden; Zurück-Knopf wie bei den Einstellungen
    let threads = !tab && hash === THREADS_VIEW_HASH && !!el.threadsView;
    if (threads && state.threads.leaving) {
      replaceHash(null);
      threads = false;
    }
    state.threads.leaving = false;
    if (threads) {
      showThreadsView();
      return;
    }
    if (threadsViewOpen()) {
      hideThreadsView();
      state.threads.pushed = false;
      if (!tab) {
        el.main.setAttribute("data-view", "chat");
        if (!el.input.disabled) el.input.focus();
        reportPresence();
      }
    }
    if (tab) {
      if (hash !== settingsHash(tab)) replaceHash(settingsHash(tab));
      const wasOpen = settingsView.isOpen();
      if (state.menu) closeMenu(false);
      if (state.pickerOpen) closePicker(false);
      cancelRename(false);
      closeSidebar();
      // Die Eingabebox ist in den Einstellungen nicht zu sehen: keine unsichtbare Aufnahme
      discardRecording();
      // und kein offenes Mikrofon des Sprechmodus oder Telefonhörers hinter den Einstellungen (Issue #250, #258)
      hangUpTalk();
      hangUpCall();
      el.main.setAttribute("data-view", "settings");
      el.openSettings.setAttribute("aria-current", "page");
      settingsView.show(tab);
      if (state.engineSettingsTarget && tab === "modelle") {
        const scroll = typeof document.querySelector === "function" && document.querySelector("#settings .settings-scroll");
        if (scroll) scroll.scrollTop = 0;
        state.engineSettingsTarget = false;
      }
      if (!wasOpen) el.settingsTitle.focus();
      if (!wasOpen) reportPresence();
      return;
    }
    state.settingsPushed = false;
    if (!settingsView || !settingsView.isOpen()) return;
    settingsView.hide();
    // Hören oder Sprechen können sich geändert haben (Issue #250): Knopf „Sprechen" neu bewerten
    void loadVoice();
    el.main.setAttribute("data-view", "chat");
    el.openSettings.removeAttribute("aria-current");
    if (!el.input.disabled) el.input.focus();
    reportPresence();
  }


  // --- Offene Fäden (Issue #293) ---------------------------------------------

  /** Chat zu sehen, nicht Einstellungen oder Offene Fäden */
  function chatInView() {
    const view = el.main.getAttribute("data-view");
    return view !== "settings" && view !== "threads" && view !== "jobs" && view !== "pipelines";
  }

  function threadsViewOpen() {
    return state.threads.open === true;
  }

  /** Eintrag in der Seitenleiste: nur, wenn Fäden an sind; Anzahl nur, wenn es offene gibt */
  function renderThreadsEntry() {
    if (!el.openThreads) return;
    const t = state.threads;
    el.openThreads.hidden = !t.enabled;
    if (!el.threadsCount) return;
    el.threadsCount.hidden = !t.enabled || t.count <= 0;
    el.threadsCount.textContent = t.count > 0 ? String(t.count) : "";
    el.threadsCount.setAttribute("aria-label", t.count === 1 ? "1 offener Faden" : t.count + " offene Fäden");
  }

  /**
   * GET /api/threads; mit offener Ansicht und „Auch geschlossene" dazu die
   * geschlossenen. Die neueste Antwort gewinnt. Ergebnis: true, solange
   * Nacharbeit aussteht oder der Stand nicht sicher ist (Fehler, überholt)
   */
  async function loadThreads() {
    if (!el.openThreads || state.leaving) return false;
    const t = state.threads;
    const seq = ++t.seq;
    const withClosed = threadsViewOpen() && t.showClosed;
    if (!t.data && threadsViewOpen()) {
      t.phase = "loading";
      renderThreads();
    }
    let res;
    try {
      res = await api("GET", "/api/threads" + (withClosed ? "?alle=1" : ""));
    } catch {
      if (seq !== t.seq) return true;
      if (!t.data) t.phase = "failed";
      renderThreads();
      return true;
    }
    if (seq !== t.seq) return true;
    const data = res.data;
    let pending = true;
    if (res.ok && data && typeof data === "object" && Array.isArray(data.open)) {
      t.enabled = data.enabled === true;
      t.count = t.enabled && Number.isInteger(data.count) ? data.count : 0;
      t.data = { enabled: t.enabled, open: data.open, closed: Array.isArray(data.closed) ? data.closed : [], withClosed };
      t.phase = "ok";
      pending = t.enabled && data.pending === true;
    } else {
      // 503: ohne Fäden-Quelle gibt es keinen Eintrag
      if (res.status === 503) {
        t.enabled = false;
        t.count = 0;
        t.phase = "unavailable";
        pending = false;
      } else if (!t.data) t.phase = "failed";
    }
    renderThreadsEntry();
    renderThreads();
    // Erstladen, Neuladen, Öffnen der Ansicht: meldet der Server Nacharbeit
    // und läuft keine Kette, selbst nachfragen bis zum Endstand
    if (pending && res.ok && !t.following) followThreads([THREADS_PENDING_POLL_MS]);
    return pending;
  }

  /**
   * Nach einer Antwort: Auflösen und Erkennung laufen erst danach. Fest nach
   * THREADS_REFRESH_DELAYS_MS nachholen, dann weiter, solange der Server
   * Nacharbeit meldet (pending); die Antwort mit pending false ist der
   * endgültige Stand. Eine neue Antwort startet die Kette neu.
   */
  function scheduleThreadsRefresh() {
    if (!el.openThreads) return;
    followThreads(THREADS_REFRESH_DELAYS_MS);
  }

  /**
   * Nachfrage-Kette: fest nach delays (ab Start), danach alle
   * THREADS_PENDING_POLL_MS, solange pending gilt, höchstens
   * THREADS_FOLLOW_MAX_MS. Ersetzt eine laufende Kette; t.following gilt,
   * bis die Kette endet
   */
  function followThreads(delays) {
    const t = state.threads;
    if (t.timer) clearTimeout(t.timer);
    const follow = ++t.follow;
    t.following = true;
    const started = Date.now();
    let step = 0;
    const next = ms => {
      t.timer = setTimeout(() => void run(), ms);
    };
    async function run() {
      t.timer = null;
      if (follow !== t.follow) return;
      if (state.leaving) return void (t.following = false);
      const pending = await loadThreads();
      if (follow !== t.follow) return;
      step++;
      if (step < delays.length) next(delays[step] - delays[step - 1]);
      else if (pending && Date.now() - started < THREADS_FOLLOW_MAX_MS) next(THREADS_PENDING_POLL_MS);
      else t.following = false;
    }
    next(delays[0]);
  }

  function threadNode(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function threadButton(text, key, onClick, disabled) {
    const button = threadNode("button", "quiet-button", text);
    button.type = "button";
    button.setAttribute("data-thread-action", key);
    button.disabled = !!disabled;
    button.addEventListener("click", onClick);
    return button;
  }

  /** Ein Faden der Liste: Thema, Kontext, Frage, Ort und Alter, bei offenen die Knöpfe */
  function threadItem(thread) {
    const li = threadNode("li", "thread-item");
    li.setAttribute("data-thread-id", String(thread.id));
    li.setAttribute("data-state", thread.state === "closed" ? "closed" : "open");
    const head = threadNode("p", "thread-topic");
    head.appendChild(threadNode("span", "thread-nr", String(thread.nr) + "."));
    head.appendChild(document.createTextNode(" " + String(thread.topic || "")));
    li.appendChild(head);
    if (thread.context) li.appendChild(threadNode("p", "thread-context", String(thread.context)));
    li.appendChild(threadNode("p", "thread-question", "Frage: " + String(thread.question || "")));
    const conversation = thread.conversation && typeof thread.conversation === "object" ? thread.conversation : {};
    const meta = [String(conversation.name || "")];
    if (thread.state === "closed") {
      const when = threadDate(thread.closedAt);
      if (when) meta.push("geschlossen am " + when);
      if (thread.closedReason) meta.push(String(thread.closedReason));
    } else {
      if (thread.age) meta.push(String(thread.age));
      if (thread.deadlineText) meta.push("Frist " + String(thread.deadlineText));
      if (thread.reminder) meta.push(String(thread.reminder));
    }
    li.appendChild(threadNode("p", "thread-meta", meta.filter(Boolean).join(" · ")));
    const target = typeof conversation.id === "string" && LINK_ID_PATTERN.test(conversation.id) ? conversation.id : null;
    const busy = state.threads.closing.has(thread.id);
    const actions = threadNode("div", "settings-actions thread-actions");
    actions.appendChild(threadButton("Zum Gespräch", "open", () => openThreadConversation(target), !target));
    if (thread.state !== "closed") {
      actions.appendChild(threadButton("Erledigt", "done", () => void closeThread(thread, "erledigt"), busy));
      actions.appendChild(threadButton("Nicht mehr wichtig", "drop", () => void closeThread(thread, "nicht mehr wichtig"), busy));
    }
    li.appendChild(actions);
    if (!target) li.appendChild(threadNode("p", "actions-hint", THREADS_VIEW_TEXT.noJump));
    if (thread.error) {
      const error = threadNode("p", "actions-error", String(thread.error));
      error.setAttribute("role", "alert");
      li.appendChild(error);
    }
    return li;
  }

  /** Inhalt der Ansicht aus dem letzten Stand */
  function renderThreads() {
    if (!el.threadsBody || !threadsViewOpen()) return;
    const t = state.threads;
    if (el.threadsShowClosed) {
      el.threadsShowClosed.setAttribute("aria-pressed", t.showClosed ? "true" : "false");
      el.threadsShowClosed.hidden = !t.data || !t.data.enabled;
    }
    const body = el.threadsBody;
    body.textContent = "";
    const note = text => body.appendChild(threadNode("p", "settings-empty", text));
    if (!t.data) {
      note(t.phase === "unavailable" ? THREADS_VIEW_TEXT.unavailable : t.phase === "failed" ? THREADS_VIEW_TEXT.failed : THREADS_VIEW_TEXT.loading);
      return;
    }
    if (t.phase === "unavailable") return void note(THREADS_VIEW_TEXT.unavailable);
    if (!t.data.enabled) return void note(THREADS_VIEW_TEXT.off);
    const errors = t.errors || {};
    if (t.data.open.length === 0) note(THREADS_VIEW_TEXT.none);
    else {
      const list = threadNode("ul", "thread-list");
      list.setAttribute("aria-label", "Offene Fäden");
      for (const thread of t.data.open) list.appendChild(threadItem(Object.assign({}, thread, errors[thread.id] ? { error: errors[thread.id] } : {})));
      body.appendChild(list);
    }
    if (t.showClosed && t.data.withClosed) {
      const section = threadNode("section", "thread-closed");
      const heading = threadNode("h2", "group-label", THREADS_VIEW_TEXT.closedHeading);
      heading.id = "threads-closed-title";
      section.setAttribute("aria-labelledby", heading.id);
      section.appendChild(heading);
      if (t.data.closed.length === 0) section.appendChild(threadNode("p", "settings-empty", THREADS_VIEW_TEXT.closedNone));
      else {
        const list = threadNode("ul", "thread-list");
        for (const thread of t.data.closed) list.appendChild(threadItem(thread));
        section.appendChild(list);
      }
      body.appendChild(section);
    }
  }

  /** „Erledigt" oder „Nicht mehr wichtig": POST /api/threads/<id>/close, danach neu laden */
  async function closeThread(thread, reason) {
    const t = state.threads;
    if (t.closing.has(thread.id)) return;
    t.closing.add(thread.id);
    t.errors = t.errors || {};
    delete t.errors[thread.id];
    if (el.threadsStatus) el.threadsStatus.textContent = "";
    renderThreads();
    let message = null;
    try {
      const res = await api("POST", "/api/threads/" + encodeURIComponent(thread.id) + "/close", { reason });
      if (res.ok) message = THREADS_VIEW_TEXT.closed(thread.nr);
      else if (res.status === 404) message = THREADS_VIEW_TEXT.gone(thread.nr);
      else t.errors[thread.id] = (res.data && typeof res.data.error === "string" && res.data.error) || THREADS_VIEW_TEXT.closeFailed;
    } catch {
      t.errors[thread.id] = THREADS_VIEW_TEXT.offline;
    }
    t.closing.delete(thread.id);
    if (message && el.threadsStatus) el.threadsStatus.textContent = message;
    await loadThreads();
    // Der Faden ist weg: Fokus auf die Überschrift statt ins Leere
    if (message && el.threadsTitle && threadsViewOpen()) el.threadsTitle.focus();
  }

  /** „Zum Gespräch": Ansicht schließen und das Gespräch öffnen */
  function openThreadConversation(id) {
    if (!id) return;
    replaceHash(null);
    routeFromHash();
    void openLinked(linkUi, id);
  }

  /** Ansicht zeigen (aus routeFromHash) */
  function showThreadsView() {
    const wasOpen = threadsViewOpen();
    if (state.menu) closeMenu(false);
    if (state.pickerOpen) closePicker(false);
    cancelRename(false);
    closeSidebar();
    // Wie bei den Einstellungen: keine unsichtbare Aufnahme, kein offenes Mikrofon dahinter
    discardRecording();
    hangUpTalk();
    hangUpCall();
    if (settingsView && settingsView.isOpen()) {
      settingsView.hide();
      el.openSettings.removeAttribute("aria-current");
    }
    state.threads.open = true;
    el.threadsView.hidden = false;
    el.main.setAttribute("data-view", "threads");
    el.openThreads.setAttribute("aria-current", "page");
    if (!wasOpen) {
      if (el.threadsStatus) el.threadsStatus.textContent = "";
      renderThreads();
      el.threadsTitle.focus();
      reportPresence();
      void loadThreads();
    }
  }

  function hideThreadsView() {
    if (!threadsViewOpen()) return;
    state.threads.open = false;
    el.threadsView.hidden = true;
    el.openThreads.removeAttribute("aria-current");
  }

  function openThreadsView() {
    if (!el.threadsView) return;
    if (threadsViewOpen()) {
      closeSidebar();
      return;
    }
    state.threads.pushed = true;
    window.location.hash = THREADS_VIEW_HASH;
    // Manche Umgebungen melden hashchange nicht zuverlässig
    if (!threadsViewOpen()) routeFromHash();
  }

  /** Zurück zum Chat: aus der Seite geöffnet einen Schritt zurück, sonst den Hash entfernen */
  function closeThreadsView() {
    if (state.threads.pushed && window.history && typeof window.history.back === "function") {
      state.threads.pushed = false;
      state.threads.leaving = true;
      window.history.back();
      return;
    }
    replaceHash(null);
    routeFromHash();
  }

  function openSettings() {
    if (!settingsView) return;
    if (settingsView.isOpen()) {
      closeSidebar();
      return;
    }
    state.settingsPushed = true;
    window.location.hash = settingsHash("agenten");
    // Manche Umgebungen melden hashchange nicht zuverlässig
    if (!settingsView.isOpen()) routeFromHash();
  }

  /** Zurück zum Chat: aus der Seite geöffnet einen Schritt zurück, sonst den Hash entfernen */
  function closeSettings() {
    if (state.settingsPushed && window.history && typeof window.history.back === "function") {
      state.settingsPushed = false;
      state.closingSettings = true;
      window.history.back();
      return;
    }
    replaceHash(null);
    routeFromHash();
  }

  async function logout() {
    // Nach dem Abmelden keine Entwürfe für die nächste Anmeldung in diesem Tab
    state.loggingOut = true;
    reportPresence({ gone: true });
    discardRecording();
    hangUpTalk();
    hangUpCall();
    closeEvents();
    closeActivity();
    state.leaving = true;
    const cleared = clearDraftStashes();
    try {
      await fetch("/api/logout", { method: "POST", credentials: "same-origin" });
    } catch {
      // Umleiten auch ohne Antwort
    }
    await cleared;
    window.location.href = "/login";
  }

  el.form.addEventListener("submit", event => {
    event.preventDefault();
    void send();
  });
  el.input.addEventListener("keydown", event => {
    // Enter sendet am Rechner; nicht während der Eingabe per IME und nicht
    // auf Touch-Geräten (dort sendet nur der Knopf)
    // Offene Befehlsliste zuerst: dort übernimmt Enter den Befehl, statt zu senden
    if (commandKeydown(event)) return;
    if (event.key !== "Enter" || event.shiftKey || event.isComposing || event.keyCode === 229) return;
    if (touchInput) return;
    event.preventDefault();
    void send();
  });
  el.input.addEventListener("input", () => {
    updateControls();
    autosize();
    updateCommandList();
  });
  el.input.addEventListener("focus", () => updateCommandList());
  el.input.addEventListener("paste", onPaste);
  // Anhänge (Issue #73): Büroklammer öffnet die Dateiauswahl, Ziehen auf den Chat
  el.attach.addEventListener("click", () => {
    if (state.sending) return;
    // Am Handy (Issue #229): kleines Menü mit Kamera und Dateiwahl; am Rechner direkt die Dateiwahl
    if (touchInput) {
      if (attachMenuOpen()) closeAttachMenu(true);
      else openAttachMenu();
      return;
    }
    el.fileInput.click();
  });
  el.attachCamera.addEventListener("click", () => {
    closeAttachMenu(false);
    el.cameraInput.click();
  });
  el.attachFile.addEventListener("click", () => {
    closeAttachMenu(false);
    el.fileInput.click();
  });
  el.cameraInput.addEventListener("change", () => takeInputFiles(el.cameraInput));
  // Sprachaufnahme (Issue #109)
  el.record.addEventListener("click", () => void startRecording());
  el.recorderStop.addEventListener("click", () => stopRecording(state.recording));
  el.recorderDiscard.addEventListener("click", () => {
    discardRecording();
    el.input.focus();
  });
  el.fileInput.addEventListener("change", () => takeInputFiles(el.fileInput));
  // Sprechmodus (Issue #250)
  el.talk.addEventListener("click", () => startTalk());
  el.talkPause.addEventListener("click", () => speechMode && speechMode.pause());
  el.talkResume.addEventListener("click", () => speechMode && speechMode.resume());
  el.talkHangup.addEventListener("click", () => endTalk());
  el.talkClose.addEventListener("click", () => endTalk());
  el.talkYes.addEventListener("click", () => speechMode && speechMode.confirmStop(true));
  el.talkNo.addEventListener("click", () => speechMode && speechMode.confirmStop(false));
  // Tipp auf den Bereich (nicht auf einen Knopf) unterbricht die Antwort bzw. fragt beim Denken nach
  el.talkPanel.addEventListener("click", event => {
    const target = event && event.target;
    if (target && typeof target.closest === "function" && target.closest("button")) return;
    if (speechMode) speechMode.tap();
  });
  // Leertaste, wenn der Fokus im Bereich liegt; auf einem Knopf drückt sie den Knopf
  el.talkPanel.addEventListener("keydown", event => {
    if (!event || (event.key !== " " && event.key !== "Spacebar")) return;
    const target = event.target;
    if (target && typeof target.closest === "function" && target.closest("button")) return;
    if (typeof event.preventDefault === "function") event.preventDefault();
    if (speechMode) speechMode.tap();
  });
  // Telefonhörer (Issue #258)
  el.call.addEventListener("click", () => startCall());
  el.callMute.addEventListener("click", () => callMode && callMode.mute(!callMode.view().muted));
  el.callHangup.addEventListener("click", () => endCall());
  el.callClose.addEventListener("click", () => endCall());
  el.callAgain.addEventListener("click", () => callMode && callMode.retry());
  el.callHintOk.addEventListener("click", () => callMode && callMode.acknowledgeHint());
  // Tipp auf die Ansicht (nicht auf einen Knopf) unterbricht tybo
  el.callPanel.addEventListener("click", event => {
    const target = event && event.target;
    if (target && typeof target.closest === "function" && target.closest("button")) return;
    if (callMode) callMode.tap();
  });
  // Leertaste, wenn der Fokus in der Ansicht liegt; auf einem Knopf drückt sie den Knopf
  el.callPanel.addEventListener("keydown", event => {
    if (!event || (event.key !== " " && event.key !== "Spacebar")) return;
    const target = event.target;
    if (target && typeof target.closest === "function" && target.closest("button")) return;
    if (typeof event.preventDefault === "function") event.preventDefault();
    if (callMode) callMode.tap();
  });
  el.main.addEventListener("dragenter", event => {
    if (!draggingFiles(event) || !chatInView()) return;
    event.preventDefault();
    state.dragDepth++;
    setDropping(true);
  });
  el.main.addEventListener("dragover", event => {
    if (!draggingFiles(event) || !chatInView()) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = attachRefusal() ? "none" : "copy";
  });
  el.main.addEventListener("dragleave", event => {
    if (!draggingFiles(event)) return;
    state.dragDepth = Math.max(0, state.dragDepth - 1);
    if (!state.dragDepth) setDropping(false);
  });
  el.main.addEventListener("drop", event => {
    if (!draggingFiles(event)) return;
    event.preventDefault();
    state.dragDepth = 0;
    setDropping(false);
    if (!chatInView()) return;
    const files = Array.from(event.dataTransfer.files || []);
    if (files.length) addAttachments(files.map(file => ({ file })));
  });
  // Daneben fallen gelassen: nicht die Datei öffnen und die Seite verlassen
  window.addEventListener("dragover", event => {
    if (draggingFiles(event)) event.preventDefault();
  });
  window.addEventListener("drop", event => {
    if (draggingFiles(event)) event.preventDefault();
  });
  el.input.addEventListener("blur", () => closeCommandList());
  // Antippen oder Klicken eines Eintrags nimmt der Eingabe den Fokus nicht
  el.commandList.addEventListener("mousedown", event => event.preventDefault());
  el.stop.addEventListener("click", () => void stopTurn());
  el.menu.addEventListener("click", () => openSidebar());
  el.sidebarClose.addEventListener("click", () => {
    stopShareMove();
    closeSidebar();
  });
  el.scrim.addEventListener("click", () => {
    stopShareMove();
    closeSidebar();
  });
  el.shareMove.addEventListener("click", () => startShareMove());
  window.addEventListener("keydown", event => {
    if (event.key !== "Escape") return;
    // Erst das Innerste schließen: Menüs, dann Agentenauswahl, dann Schublade
    if (attachMenuOpen()) closeAttachMenu(true);
    else if (state.menu) closeMenu(true);
    else if (state.pickerOpen) closePicker(true);
    else if (el.sidebar.getAttribute("data-open") === "true") {
      stopShareMove();
      closeSidebar();
    }
  });
  el.activityToggle.addEventListener("click", () => {
    const open = el.progress.hidden;
    const stick = nearBottom();
    el.progress.hidden = !open;
    el.activityToggle.setAttribute("aria-expanded", open ? "true" : "false");
    // Aufgeklappte Schritte nicht hinter der Eingabe verstecken
    if (open && stick) scrollToBottom();
  });
  el.newChat.addEventListener("click", () => (state.pickerOpen ? closePicker(true) : openPicker()));
  // Leerzustand ohne Gespräch: dieselbe Agentenauswahl, am Handy in der geöffneten Schublade
  el.emptyNew.addEventListener("click", () => {
    const drawer = window.matchMedia && window.matchMedia("(max-width: 55.99rem)").matches;
    if (drawer) openSidebar();
    openPicker();
  });
  el.agentOptions.addEventListener("keydown", pickerKeydown);
  el.title.addEventListener("click", () => startRename());
  el.conversationMenu.addEventListener("click", () => {
    if (state.conversation) toggleMenu("header", state.conversation.id);
  });
  if (el.engine) el.engine.addEventListener("click", () => {
    if (state.conversation) toggleMenu("engine", state.conversation.id);
  });
  if (el.engineMenu) el.engineMenu.addEventListener("keydown", engineMenuKeydown);
  el.titleInput.addEventListener("keydown", event => {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === "Enter") {
      event.preventDefault();
      void saveRename();
    } else if (event.key === "Escape") {
      event.preventDefault();
      if (typeof event.stopPropagation === "function") event.stopPropagation();
      showConnection("");
      cancelRename(true);
    }
  });
  el.titleInput.addEventListener("input", () => {
    if (el.titleInput.removeAttribute) el.titleInput.removeAttribute("aria-invalid");
  });
  // Fokus verlassen ohne Enter: nichts ändern (vorsichtig, kein Speichern aus Versehen)
  el.titleInput.addEventListener("blur", () => {
    if (!state.renaming) cancelRename(false);
  });
  // Klick außerhalb schließt das Menü der Büroklammer
  window.addEventListener("click", event => {
    if (!attachMenuOpen()) return;
    const target = event.target;
    if (target && typeof target.closest === "function" && target.closest("#attach-menu, #attach")) return;
    closeAttachMenu(false);
  });
  // Klick außerhalb schließt ein offenes Menü
  window.addEventListener("click", event => {
    if (!state.menu) return;
    const target = event.target;
    if (target && typeof target.closest === "function" && target.closest(".actions-panel, .actions-list, .entry-actions, .entry-menu, #conversation-menu, #engine-name")) return;
    closeMenu(state.menu.place === "engine");
  });
  // Filtert nur die schon geladene Liste, ohne Anfrage an den Server
  bindConversationFilter(el.filter, document.getElementById("conversation-filter-clear"), renderConversationList);
  el.olderToggle.addEventListener("click", () => {
    state.olderOpen = !state.olderOpen;
    renderConversationList();
  });
  el.loadOlder.addEventListener("click", () => void loadOlder());
  if (settingsView) {
    el.openSettings.addEventListener("click", () => openSettings());
    el.settingsBack.addEventListener("click", () => closeSettings());
    window.addEventListener("hashchange", () => routeFromHash());
  } else {
    el.openSettings.hidden = true;
  }
  // Jobs (Issue #626)
  if (jobsView) {
    el.openJobs.addEventListener("click", () => {
      if (jobsView.isOpen()) { closeSidebar(); return; }
      jobsPushed = true;
      window.location.hash = "#/jobs";
      routeFromHash();
    });
    el.jobsBack.addEventListener("click", () => {
      if (jobsPushed && window.history && typeof window.history.back === "function") {
        jobsPushed = false; jobsLeaving = true; window.history.back();
      } else { replaceHash(null); routeFromHash(); }
    });
    if (!settingsView && !el.threadsView) window.addEventListener("hashchange", routeFromHash);
  }
  if (pipelinesView) {
    el.openPipelines.addEventListener("click", () => {
      if (pipelinesView.isOpen()) { closeSidebar(); return; }
      pipelinesPushed = true; window.location.hash = "#/pipelines"; routeFromHash();
    });
    el.pipelinesBack.addEventListener("click", () => {
      if (pipelinesPushed && window.history && typeof window.history.back === "function") {
        pipelinesPushed = false; pipelinesLeaving = true; window.history.back();
      } else { replaceHash(null); routeFromHash(); }
    });
    if (!settingsView && !el.threadsView && !jobsView) window.addEventListener("hashchange", routeFromHash);
  }
  // Offene Fäden (Issue #293)
  if (el.openThreads && el.threadsView) {
    el.openThreads.addEventListener("click", () => openThreadsView());
    el.threadsBack.addEventListener("click", () => closeThreadsView());
    el.threadsShowClosed.addEventListener("click", () => {
      state.threads.showClosed = !state.threads.showClosed;
      renderThreads();
      void loadThreads();
    });
    if (!settingsView) window.addEventListener("hashchange", () => routeFromHash());
  }
  window.addEventListener("pagehide", () => {
    reportPresence({ gone: true });
    closeEvents();
    closeActivity();
    if (jobsView) jobsView.hide();
    if (pipelinesView) pipelinesView.stop();
    // Seite verlassen (Issue #109): Aufnahme verwerfen, Mikrofon und Objekt-URLs frei
    discardRecording();
    // Sprechmodus (Issue #250): auflegen, Mikrofon, Ausgabe und Wake Lock frei
    hangUpTalk();
    hangUpCall();
    for (const list of state.attachments.values()) list.forEach(releaseAudio);
    // Entwürfe sichern (Issue #229): das Teilen aus einer anderen App lädt
    // das App-Fenster neu oder öffnet ein neues, die Anmeldung nach Ablauf
    // lädt auch neu. Text sofort im Tab, dazu alles samt Anhängen im Gerät.
    if (!state.loggingOut) {
      saveReloadDrafts();
      void stashDrafts();
    }
  });
  // Aus dem Zurück-Cache: Wiedergabe der Aufnahmen neu aufbauen
  window.addEventListener("pageshow", event => {
    // Die Seite lebt weiter: die Sicherung vom Verlassen gilt nicht mehr
    if (event && event.persisted) {
      clearReloadDrafts();
      void dropDraftStash();
    }
    renderAttachments();
    if (event && event.persisted) { routeFromHash(); void loadJobs(); void loadPipelines(); }
    // Aus dem Zurück-Cache: der Server hat den Tab beim Verlassen vergessen
    if (state.presence.gone && !state.leaving) {
      state.presence.gone = false;
      reportPresence();
    }
  });
  // Fokuswechsel (anderes Fenster, andere App) meldet visibilitychange nicht
  window.addEventListener("focus", () => reportPresence());
  window.addEventListener("blur", () => reportPresence());
  // Neue Version (Issue #111): beim Zurückkehren in den Tab prüfen
  if (typeof document.addEventListener === "function") {
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden" && state.recording && state.recording.fromLink && state.recording.phase === "requesting") {
        discardRecording();
        showAttachNote(RECORDING_LINK_TEXT.hidden);
      }
      // Wechsel in eine andere App (etwa zum Teilen, Issue #229): Entwürfe
      // und Anhänge im Gerät ablegen; wieder da: der Stand gilt nicht mehr
      if (document.visibilityState === "hidden") void stashDrafts();
      else if (document.visibilityState === "visible") void dropDraftStash();
      reportPresence();
      if (document.visibilityState === "visible") void closeSettledNotifications();
      // Sprechmodus (Issue #250): der Browser gibt den Wake Lock im Hintergrund frei
      if (speechMode) speechMode.visibility(document.visibilityState === "visible");
      // Telefonhörer (Issue #258): Wake Lock zurückholen; hält iOS den Ton im Hintergrund an, legt er auf
      if (callMode) callMode.visibility(document.visibilityState === "visible");
      onVisible();
      if (document.visibilityState !== "hidden") refreshDay();
      if (document.visibilityState === "visible") void loadThreads();
      if (jobsView) jobsView.visibility();
      if (pipelinesView) pipelinesView.visibility();
    });
  }

  if (touchInput) {
    el.input.setAttribute("enterkeyhint", "enter");
    el.attach.setAttribute("aria-haspopup", "menu");
    el.attach.setAttribute("aria-controls", "attach-menu");
    el.attach.setAttribute("aria-expanded", "false");
  }
  // Handy (Issue #229): Verlaufseinträge, Zurück, Wischen, Tastatur
  setupNav();
  if (nav) {
    window.addEventListener("popstate", onPopState);
    window.addEventListener("touchstart", onTouchStart, { passive: true });
    window.addEventListener("touchend", onTouchEnd, { passive: true });
    window.addEventListener("touchcancel", () => { state.touch = null; }, { passive: true });
  }
  el.log.addEventListener("scroll", () => {
    state.pinnedBottom = nearBottom();
  });
  const onViewportResize = viewportSettler(applyViewport);
  if (window.visualViewport && typeof window.visualViewport.addEventListener === "function") {
    window.visualViewport.addEventListener("resize", onViewportResize);
    window.visualViewport.addEventListener("scroll", applyViewport);
  }
  window.addEventListener("resize", onViewportResize);
  if (drawerMedia && typeof drawerMedia.addEventListener === "function") {
    drawerMedia.addEventListener("change", () => {
      updateControls();
      updatePlaceholder();
      autosize();
    });
  }
  applyViewport();
  updateControls();
  if (drawerMedia?.matches) updatePlaceholder();
  autosize();
  // Sprechmodus (Issue #250): welche Modi bereit sind
  void loadVoice();
  // Vor start(): das erste applyMode setzt den gesicherten Entwurf ein
  restoreReloadDrafts();
  // Dazu, was vor dem Teilen im Gerät abgelegt wurde (auch von einem anderen Fenster)
  state.draftRestore = restoreDraftStash().catch(() => {});
  registerServiceWorker();
  // Push-Abo dieses Geräts nach dem Laden (auch nach neuer Anmeldung) mit dem Server abgleichen (Issue #225)
  if (!(typeof isIosShell === "function" && isIosShell(window)) && typeof syncPushSubscription === "function") {
    let storage = null;
    try {
      storage = window.localStorage;
    } catch {
      // ohne localStorage kennt die Seite ihr Gerät nicht, dann gibt es nichts abzugleichen
    }
    void syncPushSubscription({ api, win: window, storage });
  }
  window.addEventListener("hashchange", () => routeConversationLink(linkUi));
  window.addEventListener("hashchange", () => {
    if (!state.busy) routeShareLink();
  });
  listenToServiceWorker();
  void start();
  routeFromHash();
  startPresence();
}

if (typeof document !== "undefined" && document.getElementById("chat-log")) init();
