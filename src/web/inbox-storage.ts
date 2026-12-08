/** Nur die externen Wirkungen der Inbox. Journal und Web-Dateiverlauf gehören dem Server. */
import type { InboxEntry } from "./inbox-store";

export interface InboxStoragePort {
  /** Neustart-Eingang aus execution-context, zusätzlich zum Server-Shutdown. */
  closing(): boolean;
  busy(conversationId: string): boolean;
  /** Gemeinsame Vormerkung mit Telegram; null solange das Gespräch belegt ist. */
  reserve(conversationId: string, agent: string): { value?: unknown; release(): void } | null;
  /** Direkte, bestätigte Übertragung. false/Fehler lässt die lokale Sicherung bestehen. */
  transfer(entry: InboxEntry): Promise<boolean>;
  /** Nur Text und unveränderte Dateien spiegeln, ohne Medienanalyse oder Modell. */
  mirror(entry: InboxEntry): Promise<void>;
}
