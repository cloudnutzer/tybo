/**
 * Text-Eingang aus Telegram (Issue #344): was mit einer Textnachricht des
 * Besitzers passiert, bevor ein Agent antwortet. Reihenfolge:
 *
 * Der Kanal verwirft zuvor Befehle an fremde Bots und entfernt eigene
 * Botnamen für den Abgleich, vor Warteschlange und gezielten Job-Antworten.
 * 1. Topic-Namen nebenbei merken (ohne zu warten)
 * 2. Nachricht speichern, ein Zitat als kurzer Vermerk in den Metadaten
 * 3. Befehl der gemeinsamen Befehls-Schicht (Issue #74, seit #346 auch /credit): fertig
 *    Bei fehlendem Pflicht-Argument folgt ein Nutzungshinweis als Klartext;
 *    ein einzelnes ähnliches Befehlswort ergibt einen Vorschlag, keinen Turn.
 * 4. @agentbot-Erwähnung eines aktiven Agenten: dieser Agent antwortet
 * 5. Topic ohne Agent: einmal fragen, wem es gehört (Register, sonst alte Knöpfe)
 * 6. Antwort des Topic-Agenten bzw. von general
 *
 * Zitiert der Nutzer per Telegram-Reply eine Nachricht, steht sie vor dem
 * Prompt: die Session sieht sonst nur die Antwort, nicht den Bezug, vor allem
 * wenn die zitierte Nachricht aus einem anderen Prozess kam.
 *
 * Herkunft (Issue #949, src/channels/telegram/origin.ts): Eine
 * weitergeleitete Nachricht ist nie ein Auftrag. Sie ist kein Befehl, keine
 * Antwort auf eine Job-Frage und keine Erwähnung eines Agenten, sondern geht
 * gerahmt an den Agenten des Topics; der Turn trägt foreignInput. Ein Zitat
 * nennt den echten Absender; stammt es weder vom Nutzer noch vom Bot (oder
 * ist es selbst weitergeleitet), wird es ebenso gerahmt.
 */
import type { CommandMatch } from "../../lib/commands/types";
import type { Message } from "../../lib/store/types";
import { legacyButtonPages, TOPIC_MAP_TEXT } from "../../lib/topic-choices";
import { chatName, FOREIGN_NOTE, FOREIGN_QUOTE_REASON, FORWARD_REASON, forwardedTextPrompt, forwardInfo, personName, quoteBlock } from "./origin";

/** Längstes Zitat im Prompt, danach ein Kürzungsvermerk */
export const QUOTE_MAX_CHARS = 3000;
/** Länge des Zitats in den Metadaten der gespeicherten Nachricht */
export const QUOTE_NOTE_CHARS = 300;

export interface ReplyQuote {
  text: string;
  /** Die zitierte Nachricht kam von einem Bot (tybo oder ein Agenten-Bot) */
  byBot: boolean;
  /**
   * Die zitierte Nachricht stammt von jemand anderem (Issue #949): Name des
   * Absenders bzw. „weitergeleitet von …“; fehlt bei eigenen und Bot-Nachrichten
   */
  foreignAuthor?: string;
}

interface QuotedMessage {
  text?: string;
  caption?: string;
  forum_topic_created?: unknown;
  from?: { id?: number | string; is_bot?: boolean; first_name?: string; last_name?: string; username?: string };
  sender_chat?: { title?: string; username?: string };
}

/** Wer als eigen gilt: die ID des Besitzers und die Namen der eigenen Bots (Haupt- und Agenten-Bots) */
export interface QuoteOwners {
  ownId?: number | string;
  /** fehlt die Liste, gilt wie bisher jeder Bot als eigener */
  botUsernames?: readonly string[];
}

/**
 * Wer die zitierte Nachricht geschrieben hat, wenn nicht der Nutzer selbst
 * oder ein Bot (Issue #949). Eigen ist sie nur mit derselben Absender-ID wie
 * die antwortende Nachricht, ohne Absender-Chat und nicht weitergeleitet.
 */
function foreignAuthorOf(quoted: QuotedMessage, owners: QuoteOwners): string | undefined {
  const forwarded = forwardInfo(quoted);
  if (forwarded) return `weitergeleitet von ${forwarded.from}, ${forwarded.date}`;
  if (quoted.sender_chat) return chatName(quoted.sender_chat) || "unbekannt";
  if (quoted.from?.is_bot === true) {
    // Ein fremder Bot in der Gruppe (RSS, GitHub …) ist nicht tybo
    const names = owners.botUsernames?.filter(Boolean).map(n => n.toLowerCase());
    if (!names?.length) return undefined;
    return names.includes(String(quoted.from.username ?? "").toLowerCase()) ? undefined : personName(quoted.from) || "unbekannt";
  }
  const { ownId } = owners;
  const own = ownId !== undefined && quoted.from?.id !== undefined && String(quoted.from.id) === String(ownId);
  return own ? undefined : personName(quoted.from) || "unbekannt";
}

/**
 * Zitat einer Nachricht. In Forum-Topics zeigt jede Nachricht technisch auf
 * die Service-Nachricht der Topic-Anlage; die trägt keinen Inhalt und zählt
 * nicht als Zitat. Bildunterschriften zählen wie Text.
 */
export function replyQuote(message: unknown, owners: number | string | QuoteOwners = {}): ReplyQuote | undefined {
  const msg = message as { reply_to_message?: QuotedMessage; from?: { id?: number | string } } | undefined;
  const quoted = msg?.reply_to_message;
  if (!quoted || quoted.forum_topic_created) return undefined;
  const content = quoted.text || quoted.caption;
  if (!content) return undefined;
  const given = typeof owners === "object" ? owners : { ownId: owners };
  const foreignAuthor = foreignAuthorOf(quoted, { ...given, ownId: given.ownId ?? msg?.from?.id });
  return {
    text: content.length <= QUOTE_MAX_CHARS ? content : `${content.slice(0, QUOTE_MAX_CHARS)}\n[... gekuerzt]`,
    byBot: !foreignAuthor && quoted.from?.is_bot === true,
    ...(foreignAuthor ? { foreignAuthor } : {}),
  };
}

/** Prompt mit vorangestelltem Zitat; ohne Zitat unverändert. Ein fremdes Zitat steht im Rahmen (Issue #949) */
export function promptWithQuote(prompt: string, quote: ReplyQuote | undefined): string {
  if (!quote) return prompt;
  if (quote.foreignAuthor) {
    return `[Der User antwortet per Telegram-Reply auf eine Nachricht von ${quote.foreignAuthor}. ${FOREIGN_NOTE}:]\n${quoteBlock(quote.text)}\n\n[Nachricht des Users:]\n${prompt}`;
  }
  const author = quote.byBot ? "dir (dem Bot)" : "sich selbst";
  return `[Der User antwortet per Telegram-Reply auf diese Nachricht von ${author}:]\n"""\n${quote.text}\n"""\n\n${prompt}`;
}

/** Was vom grammY-Context gebraucht wird */
export interface TextUpdate {
  from?: { id: number | string };
  /** der eigene Bot (grammY: ctx.me) */
  me?: { username?: string };
  chat?: { id: number | string };
  message?: { text?: string; message_id?: number; message_thread_id?: number; reply_to_message?: unknown };
  reply(text: string, other?: Record<string, unknown>): Promise<unknown>;
}

export interface TextReplyRequest<C> {
  ctx: C;
  chatId: string;
  userMessage: string;
  currentMessageId: string;
  agentName: string;
  topicId?: number;
  threads: true;
  /** Fremder Inhalt im Prompt (Weiterleitung, fremdes Zitat), für Merk-Tor und Gespräch */
  foreignInput?: string;
}

export interface TextInboxDeps<C extends TextUpdate> {
  /** Gezielte Antwort auf eine Job-Frage, vor Speicherung und normalem Chat-Turn. */
  jobReply?(ctx: C): Promise<boolean>;
  captureTopicName(topicId: number, message: unknown): Promise<unknown>;
  saveMessage(message: Message): Promise<unknown>;
  matchCommand(text: string): CommandMatch | null | undefined;
  /** Nutzungshinweis oder Tippfehler-Vorschlag nach einem Fehltreffer, als Klartext statt Turn */
  commandHint?(text: string): string | undefined;
  runCommand(ctx: C, chatId: string, topicId: number | undefined, text: string, match: CommandMatch): Promise<void>;
  agentForMention(text: string): { agent: string; cleanedText: string } | null;
  isActiveAgent(agent: string): boolean;
  topicAgent(topicId: number, chatId: string): string | undefined;
  /** true genau einmal je Topic: nur dann wird gefragt */
  claimTopicQuestion(chatId: string, topicId: number): Promise<boolean>;
  /** Frage über das Rückfragen-Register; false, wenn das nicht klappte */
  askTopicAgent(chatId: string, topicId: number): Promise<boolean>;
  agentNames(): string[];
  /** Benutzernamen der Agenten-Bots: ein Zitat von ihnen gilt als Nachricht des Bots (Issue #949) */
  agentBotUsernames?(): readonly string[];
  /** Antwort eines Agenten (createTelegramReply) */
  reply(request: TextReplyRequest<C>): Promise<void>;
}

/** Fragt einmal, welcher Agent das Topic übernimmt; ohne Register wie früher mit topicmap:-Knöpfen */
async function askForTopicAgent<C extends TextUpdate>(deps: TextInboxDeps<C>, ctx: C, chatId: string, topicId: number): Promise<void> {
  if (deps.topicAgent(topicId, chatId)) return;
  if (!(await deps.claimTopicQuestion(chatId, topicId))) return;
  if (await deps.askTopicAgent(chatId, topicId)) return;
  const pages = legacyButtonPages(topicId, deps.agentNames());
  for (let page = 0; page < pages.length; page++) {
    const text = page === 0 ? TOPIC_MAP_TEXT.question(topicId) : TOPIC_MAP_TEXT.legacyMore(page + 1, pages.length);
    await ctx.reply(text, { reply_markup: { inline_keyboard: pages[page] }, message_thread_id: topicId }).catch(() => {});
  }
}

export function createTelegramTextInbox<C extends TextUpdate>(deps: TextInboxDeps<C>): (ctx: C, commandText?: string) => Promise<void> {
  return async (ctx, commandText) => {
    const text = ctx.message?.text?.trim();
    if (!text) return;
    const forward = forwardInfo(ctx.message);
    if (!forward && (await deps.jobReply?.(ctx))) return;

    const chatId = String(ctx.chat?.id ?? "");
    const topicId = ctx.message?.message_thread_id;
    if (topicId !== undefined) void deps.captureTopicName(topicId, ctx.message).catch(() => {});

    // Weitergeleitet (Issue #949): gerahmt gespeichert und beantwortet, nie Befehl oder Erwähnung
    if (forward) {
      const framed = forwardedTextPrompt(text, forward);
      const currentMessageId = crypto.randomUUID();
      const metadata = { msgId: currentMessageId, topicId, messageId: ctx.message?.message_id, forwardedFrom: forward.from };
      await deps.saveMessage({ chat_id: chatId, role: "user", content: framed, metadata });
      if (topicId !== undefined) await askForTopicAgent(deps, ctx, chatId, topicId);
      const agentName = topicId ? deps.topicAgent(topicId, chatId) || "general" : "general";
      await deps.reply({ ctx, chatId, userMessage: framed, currentMessageId, agentName, topicId, threads: true, foreignInput: FORWARD_REASON });
      return;
    }

    // Absender der Nachricht ist der Besitzer (Prüfung im Kanal): seine ID macht ein Zitat zum eigenen
    const botUsernames = ctx.me?.username ? [ctx.me.username, ...(deps.agentBotUsernames?.() ?? [])] : undefined;
    const quote = replyQuote(ctx.message, { ownId: ctx.from?.id, botUsernames });
    const currentMessageId = crypto.randomUUID();
    const metadata = { msgId: currentMessageId, topicId, messageId: ctx.message?.message_id, replyTo: quote?.text.slice(0, QUOTE_NOTE_CHARS) };
    // Speichern hat seine eigene Frist. Das Turn-Budget beginnt erst im
    // Chat-Kern unter runExecution, nach Session-Sperre und freiem Platz.
    await deps.saveMessage({ chat_id: chatId, role: "user", content: text, metadata });

    const match = deps.matchCommand(commandText ?? text);
    if (match) {
      await deps.runCommand(ctx, chatId, topicId, text, match);
      return;
    }

    const hint = deps.commandHint?.(commandText ?? text);
    if (hint) {
      await ctx.reply(hint, { message_thread_id: topicId });
      return;
    }

    const foreignInput = quote?.foreignAuthor ? FOREIGN_QUOTE_REASON : undefined;
    const answer = (agentName: string, prompt: string) =>
      deps.reply({ ctx, chatId, userMessage: promptWithQuote(prompt, quote), currentMessageId, agentName, topicId, threads: true, ...(foreignInput ? { foreignInput } : {}) });

    // Gelöschte Agenten (Issue #49) kommen nicht mehr, auch wenn ihr Bot-Token noch gilt
    const mention = deps.agentForMention(text);
    if (mention && deps.isActiveAgent(mention.agent)) {
      await answer(mention.agent, mention.cleanedText);
      return;
    }

    if (topicId !== undefined) await askForTopicAgent(deps, ctx, chatId, topicId);
    // Bis zur Zuordnung antwortet general; ebenso im Direktchat (Topic 0 gibt es nicht)
    const agent = topicId ? deps.topicAgent(topicId, chatId) || "general" : "general";
    await answer(agent, text);
  };
}
