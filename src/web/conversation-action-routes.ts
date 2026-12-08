/** Live-Ereignisse, Session-Reset, Ziele und Rückfragen eines Gesprächs. */
import { SESSION_RESET_TEXT, sessionResetNote, type ConversationSessionReset } from "./session-reset";
import { GOAL_CARD_TEXT, isGoalCardAction, type GoalPort } from "./goals";
import { CHOICE_TEXT, type ChoicePort } from "./choices";
import { isChoiceId, isConversationId, type ConversationStore } from "./store";
import { parseTelegramConversationId, type TelegramSource } from "./telegram";
import { errorName, json, messageSource, methodNotAllowed, parseObject, type RouteRequest } from "./route-http";
import type { ConversationHub } from "./conversation-route-types";

/** Höchstzahl Fragen je Stand-Abfrage */
const MAX_CHOICE_SNAPSHOT = 200;

interface ActionPorts {
  resetConversation?: ConversationSessionReset;
  goals?: Pick<GoalPort, "get" | "act">;
  choices?: Pick<ChoicePort, "view" | "decide">;
  telegram?: Pick<TelegramSource, "getConversation">;
}

export function createConversationActionRoutes({ deps, store, log }: {
  deps: ActionPorts;
  store: Pick<ConversationStore, "getConversation">;
  log: (message: string) => void;
}) {
  /**
   * Live-Ereignisse, an die Anmeldung gebunden: nach Abmelden, Ablauf oder
   * (Terminal) Stopp des Servers keine Daten mehr
   */
  function events({ target, id, req, auth, keepOpen }: Pick<RouteRequest, "req" | "auth" | "keepOpen"> & { target: Pick<ConversationHub, "subscribe">; id: string }): Response {
    keepOpen();
    return target.subscribe(id, req.signal, {
      session: auth.session,
      isAuthorized: () => auth.isAuthorized(),
    });
  }

  /**
   * POST /api/conversations/<id>/reset (Issue #61): Session frisch starten
   * wie /new in Telegram, der Verlauf bleibt. Unter der Sperre des Hubs: eine
   * laufende Antwort (auch mit offener Rückfrage) oder eine gleichzeitig
   * geschickte Nachricht ergibt 409; Antworten aus Telegram prüft der Port.
   */
  async function resetConversationSession({ target, id, method }: { target: Pick<ConversationHub, "exclusive">; id: string; method: string }): Promise<Response> {
    if (method !== "POST") return methodNotAllowed("POST");
    const reset = deps.resetConversation;
    if (!reset) return json({ error: SESSION_RESET_TEXT.notConfigured }, 503);
    let result;
    try {
      result = await target.exclusive(id, () => reset(id));
    } catch (e) {
      log(`Session von Gespräch ${id} nicht zurückgesetzt (${errorName(e)})`);
      return json({ error: SESSION_RESET_TEXT.failed }, 500);
    }
    if (result.status === "busy") return json({ error: SESSION_RESET_TEXT.busy }, 409);
    if (result.status === "closing") return json({ error: "Die WebUI wird gerade beendet" }, 503);
    const value = result.value;
    if (value.status === "busy") return json({ error: SESSION_RESET_TEXT.busy }, 409);
    if (value.status === "unavailable") return json({ error: SESSION_RESET_TEXT.unavailable }, 503);
    log(`Session von Gespräch ${id} zurückgesetzt (${value.reset})`);
    return json({ reset: value.reset, sessionMode: value.sessionMode, note: sessionResetNote(value) });
  }

  /**
   * GET /api/conversations/<id>/goal: Status-Karte oder { card: null }.
   * POST mit { action, goalId }: Knopf der Karte (Issue #76), wirkt wie der
   * Knopf bzw. Befehl in Telegram. 409 mit stale und aktueller Karte, wenn der
   * Knopf nicht mehr passt (anderes Ziel, schon gedrückt, Zustand gewechselt).
   */
  async function goalRoute({ id, method, body }: Pick<RouteRequest, "method" | "body"> & { id: string }): Promise<Response> {
    const port = deps.goals;
    if (method === "GET") {
      if (!port) return json({ card: null });
      try {
        return json({ card: await port.get(id) });
      } catch (e) {
        log(`Ziel von ${id} nicht lesbar (${errorName(e)})`);
        return json({ error: GOAL_CARD_TEXT.failed }, 503);
      }
    }
    if (method !== "POST") return methodNotAllowed("GET, POST");
    if (!port) return json({ error: GOAL_CARD_TEXT.notConfigured }, 503);
    const parsed = parseObject(body);
    const action = parsed?.action;
    const goalId = parsed?.goalId;
    if (!isGoalCardAction(action) || typeof goalId !== "number" || !Number.isSafeInteger(goalId) || goalId <= 0) {
      return json({ error: GOAL_CARD_TEXT.invalid }, 400);
    }
    let outcome;
    try {
      outcome = await port.act(id, action, goalId);
    } catch (e) {
      log(`Ziel-Aktion in ${id} fehlgeschlagen (${errorName(e)})`);
      return json({ error: GOAL_CARD_TEXT.failed }, 500);
    }
    if (outcome.status === "unavailable") return json({ error: GOAL_CARD_TEXT.unavailable }, 503);
    if (outcome.status === "stale") return json({ error: GOAL_CARD_TEXT.stale, stale: true, card: outcome.card }, 409);
    return json({ card: outcome.card });
  }

  /**
   * POST /api/conversations/<id>/choices/<choiceId> mit { option } (Issue
   * #115): entscheidet die Rückfrage wie ein Knopf in Telegram, aber nur,
   * wenn sie zu genau diesem Gespräch gehört (sonst 404, auch für die Kopie
   * einer Web-Frage im Direktchat). Ohne die Sperre des Gesprächs: gerade ein
   * laufender Turn wartet auf diese Entscheidung. Antworten: 200 { choice },
   * 409 { choice, already: true } bzw. { choice, expired: true }, 400 bei
   * fehlender oder unbekannter option, 404 bei unbekannter oder fremder Frage.
   */
  /** Gibt es das Gespräch (Telegram oder Web)? */
  async function choiceConversationExists(conversationId: string): Promise<boolean> {
    if (parseTelegramConversationId(conversationId)) {
      try {
        return !!(deps.telegram && (await deps.telegram.getConversation(conversationId, { activity: false })));
      } catch (e) {
        log(`Telegram-Gespräch nicht lesbar (${errorName(e)})`);
        return false;
      }
    }
    return isConversationId(conversationId) && !!(await store.getConversation(conversationId));
  }

  /**
   * GET /api/conversations/<id>/choices?ids=a,b: aktueller Stand dieser
   * Rückfragen aus Sicht des Gesprächs, wie im Verlauf (unbekannte gelten als
   * abgelaufen). Der Browser fragt damit nach jedem Abgleich die offenen
   * Fragen ab, auch die aus älteren, nachgeladenen Seiten, deren Ereignisse
   * in einer Verbindungslücke verloren gingen. 503, wenn das Register nicht
   * lesbar ist: dann bleibt der bisherige Stand stehen.
   */
  async function choiceSnapshotRoute({ conversationId, method, rawIds }: { conversationId: string; method: string; rawIds: string | null }): Promise<Response> {
    if (method !== "GET") return methodNotAllowed("GET");
    if (!(await choiceConversationExists(conversationId))) return json({ error: CHOICE_TEXT.notFound }, 404);
    const port = deps.choices;
    if (!port) return json({ error: CHOICE_TEXT.notConfigured }, 503);
    const ids = [...new Set((rawIds ?? "").split(",").filter(id => isChoiceId(id)))];
    if (ids.length > MAX_CHOICE_SNAPSHOT) return json({ error: CHOICE_TEXT.invalid }, 400);
    try {
      return json({ choices: await Promise.all(ids.map(id => port.view(id, conversationId))) });
    } catch (e) {
      log(`Rückfragen in ${conversationId} nicht lesbar (${errorName(e)})`);
      return json({ error: CHOICE_TEXT.failed }, 503);
    }
  }

  async function choiceRoute({ conversationId, choiceId, method, body, auth }: Pick<RouteRequest, "method" | "body" | "auth"> & { conversationId: string; choiceId: string }): Promise<Response> {
    if (method !== "POST") return methodNotAllowed("POST");
    const notFound = () => json({ error: CHOICE_TEXT.notFound }, 404);
    if (!(await choiceConversationExists(conversationId))) return notFound();
    const port = deps.choices;
    if (!port) return json({ error: CHOICE_TEXT.notConfigured }, 503);
    const option = parseObject(body)?.option;
    if (typeof option !== "string" || !option) return json({ error: CHOICE_TEXT.invalid }, 400);
    let result;
    try {
      // Kanal aus der Anmeldung: Browser web, lokaler Schlüssel terminal
      result = await port.decide(conversationId, choiceId, option, messageSource(auth));
    } catch (e) {
      log(`Rückfrage in ${conversationId} nicht entschieden (${errorName(e)})`);
      return json({ error: CHOICE_TEXT.failed }, 500);
    }
    switch (result.status) {
      case "decided":
        return json({ choice: result.choice });
      case "already":
        return json({ error: result.message ?? CHOICE_TEXT.already, ...(result.message ? { message: result.message } : {}), choice: result.choice, already: true }, 409);
      case "expired":
        return json({ error: result.message ?? CHOICE_TEXT.expired, ...(result.message ? { message: result.message } : {}), choice: result.choice, expired: true }, 409);
      case "invalid_option":
        return json({ error: CHOICE_TEXT.invalid }, 400);
      default:
        return notFound();
    }
  }

  return { events, resetConversationSession, goalRoute, choiceSnapshotRoute, choiceRoute };
}

export type ConversationActionRoutes = ReturnType<typeof createConversationActionRoutes>;
