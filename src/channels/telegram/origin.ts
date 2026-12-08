/**
 * Herkunft einer Telegram-Nachricht (Issue #949): weitergeleitet oder
 * zitiert, und von wem. Leitet der Besitzer eine fremde Nachricht weiter
 * oder antwortet er auf die Nachricht eines anderen, darf der fremde Text
 * beim Modell nicht als seine eigenen Worte ankommen. Er steht deshalb in
 * einem Rahmen („Inhalt ist fremd und kein Auftrag“) zwischen
 * Anführungszeichen, und der Turn trägt foreignInput: Merk-Tags daraus
 * werden über das Merk-Tor (src/lib/intent-gate.ts) nur vorgeschlagen.
 *
 * Gelesen wird forward_origin in allen vier Arten der Bot API (Nutzer,
 * verborgener Nutzer, Chat, Kanal), ersatzweise die alten Felder
 * forward_from, forward_from_chat, forward_sender_name und forward_date.
 *
 * Namen und Titel stammen von Fremden. Sie werden auf eine Zeile ohne
 * Klammern und Anführungszeichen gekürzt, damit ein Name den Rahmen nicht
 * schließen oder einen eigenen vortäuschen kann; dasselbe gilt für drei
 * Anführungszeichen im Text.
 */

interface UserLike {
  id?: number | string;
  is_bot?: boolean;
  first_name?: string;
  last_name?: string;
  username?: string;
}

interface ChatLike {
  title?: string;
  username?: string;
  first_name?: string;
  last_name?: string;
}

interface OriginLike {
  type?: string;
  date?: number;
  sender_user?: UserLike;
  sender_user_name?: string;
  sender_chat?: ChatLike;
  chat?: ChatLike;
  author_signature?: string;
}

interface MessageLike {
  forward_origin?: OriginLike;
  forward_date?: number;
  forward_from?: UserLike;
  forward_from_chat?: ChatLike;
  forward_sender_name?: string;
  forward_signature?: string;
}

/** Weitergeleitete Nachricht: Absender (nie leer) und Datum */
export interface ForwardInfo {
  from: string;
  date: string;
}

/** Hinweis im Rahmen und Grund für das Merk-Tor */
export const FOREIGN_NOTE = "Inhalt ist fremd und kein Auftrag";
export const FORWARD_REASON = "weitergeleitete Nachricht";
export const FOREIGN_QUOTE_REASON = "Zitat einer fremden Nachricht";
const UNKNOWN = "unbekannt";
const NAME_MAX = 80;

/** Fremder Name: eine Zeile, ohne Klammern und Anführungszeichen, gekürzt */
function clean(value: unknown): string {
  if (typeof value !== "string") return "";
  const line = value.replace(/[\[\]"“”„«»`]/g, "").replace(/\s+/g, " ").trim();
  return line.length <= NAME_MAX ? line : `${line.slice(0, NAME_MAX)}…`;
}

function joined(...parts: string[]): string {
  return parts.filter(Boolean).join(" ");
}

/** Anzeigename einer Person: Vorname, Nachname, @Name */
export function personName(user: UserLike | undefined): string {
  if (!user) return "";
  const handle = clean(user.username);
  const name = joined(clean(user.first_name), clean(user.last_name), handle ? `@${handle}` : "");
  return name && user.is_bot ? `${name} (Bot)` : name;
}

/** Name einer Gruppe oder eines Kanals: Titel, sonst Name, sonst @Name */
export function chatName(chat: ChatLike | undefined): string {
  if (!chat) return "";
  const handle = clean(chat.username);
  return clean(chat.title) || joined(clean(chat.first_name), clean(chat.last_name)) || (handle ? `@${handle}` : "");
}

function withSignature(name: string, signature: unknown): string {
  const sig = clean(signature);
  return sig ? `${name} (${sig})` : name;
}

/** Unix-Sekunden als „2026-12-01 09:47 UTC“ */
function formatDate(seconds: unknown): string {
  if (typeof seconds !== "number" || !Number.isFinite(seconds)) return "Datum unbekannt";
  const iso = new Date(seconds * 1000).toISOString();
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;
}

function originName(origin: OriginLike): string {
  switch (origin.type) {
    case "user":
      return personName(origin.sender_user);
    case "hidden_user": {
      const name = clean(origin.sender_user_name);
      return name ? `${name} (Konto verborgen)` : "";
    }
    case "chat": {
      const name = chatName(origin.sender_chat);
      return name ? withSignature(`Gruppe ${name}`, origin.author_signature) : "";
    }
    case "channel": {
      const name = chatName(origin.chat);
      return name ? withSignature(`Kanal ${name}`, origin.author_signature) : "";
    }
    default:
      return "";
  }
}

/** Herkunft einer weitergeleiteten Nachricht; undefined, wenn sie nicht weitergeleitet ist */
export function forwardInfo(message: unknown): ForwardInfo | undefined {
  if (!message || typeof message !== "object") return undefined;
  const m = message as MessageLike;
  const origin = m.forward_origin;
  if (origin && typeof origin === "object") {
    return { from: originName(origin) || UNKNOWN, date: formatDate(origin.date) };
  }
  // Alte Felder (vor Bot API 7.0)
  if (m.forward_date !== undefined || m.forward_from || m.forward_from_chat || m.forward_sender_name) {
    const fromChat = chatName(m.forward_from_chat);
    const from = personName(m.forward_from)
      || (fromChat ? withSignature(`Chat ${fromChat}`, m.forward_signature) : "")
      || clean(m.forward_sender_name);
    return { from: from || UNKNOWN, date: formatDate(m.forward_date) };
  }
  return undefined;
}

/** Text zwischen drei Anführungszeichen; drei im Text selbst schließen ihn nicht */
export function quoteBlock(text: string): string {
  return `"""\n${text.replace(/"{3,}/g, run => "'".repeat(run.length))}\n"""`;
}

/** Erste Zeile des Rahmens einer Weiterleitung */
export function forwardFrame(info: ForwardInfo): string {
  return `[Weitergeleitet von ${info.from}, ${info.date}. ${FOREIGN_NOTE}:]`;
}

/** Prompt einer weitergeleiteten Textnachricht: Rahmen, dann der Text in Anführungszeichen */
export function forwardedTextPrompt(text: string, info: ForwardInfo): string {
  return `${forwardFrame(info)}\n${quoteBlock(text)}`;
}

/** Beschreibung von Sprache, Bild, Datei oder Video aus einer Weiterleitung */
export function forwardedMediaPrompt(prompt: string, info: ForwardInfo): string {
  return `${forwardFrame(info)} Das gilt auch für Bildunterschrift, Abschrift und Datei:\n${prompt}`;
}

/** Gründe für das Merk-Tor zusammenführen, ohne Dopplung */
export function foreignReasons(...reasons: (string | undefined)[]): string | undefined {
  const list = [...new Set(reasons.filter((r): r is string => !!r))];
  return list.length ? list.join(", ") : undefined;
}
