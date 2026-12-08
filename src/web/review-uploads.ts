/** Gesamtgrenze ausschließlich für die frische Temp-Ablage des Prüf-Servers. */
import { UploadStore, type SaveResult, type UploadStoreOptions } from "./uploads";

export const REVIEW_UPLOAD_BYTES = 100 * 1024 * 1024;
export const REVIEW_UPLOAD_COUNT = 1_000;
export const REVIEW_UPLOAD_LIMIT_TEXT = "Der Demo-Speicher ist voll. Nach dem nächsten Neustart sind Uploads wieder möglich.";

export class ReviewUploadStore extends UploadStore {
  private bytes = 0;
  private count = 0;

  constructor(options: UploadStoreOptions, private readonly limits = { bytes: REVIEW_UPLOAD_BYTES, count: REVIEW_UPLOAD_COUNT }) {
    super(options);
  }

  override async save(conversationId: string, bytes: Uint8Array, name: string | undefined, id?: string): Promise<SaveResult> {
    // Vor dem ersten await reservieren: auch parallele Gespräche teilen diese Grenze.
    if (this.bytes + bytes.length > this.limits.bytes || this.count >= this.limits.count) {
      return { ok: false, status: 413, error: REVIEW_UPLOAD_LIMIT_TEXT };
    }
    this.bytes += bytes.length;
    this.count++;
    const result = await super.save(conversationId, bytes, name, id);
    if (!result.ok) {
      this.bytes -= bytes.length;
      this.count--;
    }
    // Bei Schreibfehlern bleibt die Reservierung vorsorglich belegt. Auch Löschen oder
    // Inbox-Rückabwicklung erhöht das Budget nicht; erst ein frischer Prozess setzt es zurück.
    return result;
  }
}
