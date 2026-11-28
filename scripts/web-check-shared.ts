/**
 * Gemeinsame Helfer und Erwartungen der Browser-Durchläufe
 * (scripts/web-*-check.ts). Die Durchläufe brauchen Chrome und laufen nicht in
 * `bun run check`. Was hier steht, kommt ohne Browser aus:
 * tests/web-check-shared.test.ts prüft es in der CI gegen index.html und
 * app.js. Ändert sich die Oberfläche, wird dieser Test rot, bevor ein
 * Durchlauf mit einer veralteten Erwartung scheitert.
 */

/** DevTools-Aufruf, wie ihn die Durchläufe über ihren WebSocket schicken */
export type CdpSend = (method: string, params?: object) => Promise<unknown>;

export interface RememberedNavigationDeps {
  cdp: CdpSend;
  /** Navigiert und wartet, bis das Dokument geladen ist */
  goto: (url: string) => Promise<void>;
  /** Schlüssel in localStorage, unter dem app.js das zuletzt geöffnete Gespräch merkt */
  key: string;
}

/**
 * Lädt eine Seite so, dass `id` beim Start als zuletzt geöffnetes Gespräch
 * gilt.
 *
 * Der frühere Weg war ein Wettlauf: Das Skript schrieb den Merker in die
 * gerade geladene Seite und navigierte sofort neu. Diese Seite war aber oft
 * noch im Start, öffnete kurz darauf ihr eigenes Gespräch und überschrieb den
 * Merker, bevor das neue Dokument übernahm. Je nach Last öffnete die neue
 * Seite dann das falsche Gespräch.
 *
 * Hier setzt das neue Dokument den Merker selbst, bevor eines seiner Skripte
 * läuft. Die alte Seite ist dann schon beendet und kann nichts mehr
 * überschreiben. Das eingeschleuste Skript gilt nur für diese eine
 * Navigation und wird danach entfernt, auch wenn sie scheitert.
 */
export function createRememberedNavigation(deps: RememberedNavigationDeps): (url: string, id: string) => Promise<void> {
  return async function gotoRemembered(url, id) {
    // try: Dokumente ohne Speicher (about:blank, Sandbox-Rahmen) werfen beim Zugriff
    const source = `try { localStorage.setItem(${JSON.stringify(deps.key)}, ${JSON.stringify(id)}); } catch {}`;
    const added = await deps.cdp("Page.addScriptToEvaluateOnNewDocument", { source });
    const identifier = typeof added === "object" && added !== null && "identifier" in added ? added.identifier : undefined;
    if (typeof identifier !== "string") throw new Error("Page.addScriptToEvaluateOnNewDocument lieferte keine Kennung");
    try {
      await deps.goto(url);
    } finally {
      await deps.cdp("Page.removeScriptToEvaluateOnNewDocument", { identifier });
    }
  };
}

/**
 * Wartet auf einen Zustand außerhalb der Seite, etwa einen Zähler des
 * Servers. Ein einzelner Blick direkt nach dem Laden wäre ein Wettlauf mit
 * dem Start der Seite: Sie öffnet ihre Verbindungen erst nach und nach.
 */
export async function waitUntil(condition: () => boolean | Promise<boolean>, timeoutMs = 8000, stepMs = 50): Promise<boolean> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    if (await condition()) return true;
    if (Date.now() >= end) return false;
    await new Promise(resolve => setTimeout(resolve, stepMs));
  }
}

/**
 * Hält Antworten einer Chat-Attrappe offen, solange ein Durchlauf etwas
 * „während einer Antwort“ prüft. Die Attrappe antwortet nach festen Zeiten;
 * ohne Halten muss die Prüfung in dieses Zeitfenster fallen, und unter Last
 * oder mit Screenshots ist die Antwort dann schon fertig.
 */
export function createTurnHold() {
  let held: Promise<void> | null = null;
  let open = () => {};
  return {
    /** Die Antwort der Attrappe endet erst, wenn nichts mehr gehalten wird; ihr Ergebnis bleibt gleich */
    wrap<Chat extends { runTurn(options: never): Promise<unknown> }>(chat: Chat): Chat {
      const runTurn = async (options: Parameters<Chat["runTurn"]>[0]) => {
        const result = await chat.runTurn(options);
        await held;
        return result;
      };
      return { ...chat, runTurn } as Chat;
    },
    /** Ab jetzt bleiben fertige Antworten offen, bis release() sie freigibt */
    hold() {
      held ??= new Promise<void>(resolve => { open = resolve; });
    },
    /** Gibt gehaltene Antworten frei; ohne hold() ohne Wirkung */
    release() {
      open();
      held = null;
      open = () => {};
    },
  };
}

/**
 * Runde Knöpfe rechts in der Eingabe, als direkte Geschwister in der
 * Reihenfolge von index.html. Der Telefonhörer steht seit Issue #258
 * zwischen „Sprechen“ und „Senden“.
 */
export const COMPOSER_BUTTONS = ["record", "talk", "call", "send", "stop"] as const;
export type ComposerButton = (typeof COMPOSER_BUTTONS)[number];

/** Direkte Nachbarn eines Knopfs in der Eingabe; null am Rand der Reihe */
export function composerNeighbours(id: ComposerButton): { prev: ComposerButton | null; next: ComposerButton | null } {
  const at = COMPOSER_BUTTONS.indexOf(id);
  return { prev: COMPOSER_BUTTONS[at - 1] ?? null, next: COMPOSER_BUTTONS[at + 1] ?? null };
}

/** Was unter einem Eintrag der Seitenleiste steht (.conversation-meta) */
export interface SidebarMeta {
  agent: string | null;
  name: string;
  time: string;
  /** Gesamter Text der Zeile */
  text: string;
}

/**
 * Quelltext einer Funktion, die eine .conversation-meta liest. Sie nutzt nur
 * `children`, `className`, `textContent` und `getAttribute`, läuft also im
 * Browser und in der DOM-Attrappe der Tests.
 */
export const SIDEBAR_META_READER = `(meta => {
  const parts = [...meta.children];
  const dot = parts.findIndex(part => part.className === "agent-dot");
  const time = parts.find(part => part.className === "conversation-time");
  return {
    agent: meta.getAttribute("data-agent") ?? null,
    name: dot >= 0 && parts[dot + 1] ? parts[dot + 1].textContent : "",
    time: time ? time.textContent : "",
    text: parts.map(part => part.textContent).join(""),
  };
})`;

/** Seitenausdruck: liest die erste .conversation-meta, auf die der Selektor passt */
export function sidebarMetaExpression(selector: string): string {
  return `${SIDEBAR_META_READER}(document.querySelector(${JSON.stringify(selector)}))`;
}

/** Relative Zeit eines Gesprächs mit Aktivität in der letzten Stunde (relativeTime in app.js) */
const RECENT_TIME = /^(gerade eben|vor \d+ Min\.)$/;

/**
 * Zeile eines gerade benutzten Gesprächs: Agentenpunkt, Name des Agenten und
 * letzte Aktivität, sonst kein Text. Seit Issue #609 tragen auch reine
 * Web-Gespräche die Zeit.
 */
export function isRecentSidebarMeta(meta: SidebarMeta, expected: { agent: string; name: string }): boolean {
  return meta.agent === expected.agent && meta.name === expected.name && RECENT_TIME.test(meta.time) && meta.text === expected.name + meta.time;
}
