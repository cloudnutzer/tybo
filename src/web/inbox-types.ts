/** Vertrag zwischen HTTP-Annahme, dauerhaftem Journal und Turn-Anbindung. */
import type { MessageAttachment } from "./attachments";
import type { HubConversation, MessageSource } from "./chat";

export interface InboxResult {
  status: number;
  body: { error: string; closed?: boolean } | { conversationId: string; messageId: string; queued: boolean };
}

export type InboxReservation =
  | { kind: "new"; id: string }
  | { kind: "existing"; result: Promise<InboxResult> }
  | { kind: "full" };

export interface InboxJournalPort {
  reserve(session: string, key: string): InboxReservation;
  finish(id: string, result: InboxResult): void;
  stageUpload(id: string, conversationId: string, uploadId: string): void;
  clearUploads(id: string): void;
}

export interface InboxInput {
  requestId: string;
  conversation: HubConversation;
  text: string;
  source: MessageSource;
  fileOnly: boolean;
  attachments: MessageAttachment[];
}

export interface InboxPort {
  journal: InboxJournalPort;
  closing(): boolean;
  available(conversationId: string): boolean;
  /** Erfolg erst nach dem verbindlichen Journal-Eintrag, danach niemals mehr werfen. */
  accept(input: InboxInput): Promise<InboxResult>;
}

export class InboxError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export const inboxFailure = (status: number, error: string): InboxResult => ({ status, body: { error } });
export const cacheInboxResult = (status: number): boolean => [202, 400, 404, 413, 415].includes(status);
