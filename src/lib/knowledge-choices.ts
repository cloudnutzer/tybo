/** /wissen: aktive Einträge zeigen und eine Kennung über das Rückfragen-Register löschen. */
import { createHash } from "node:crypto";
import { createChoice, expireChoice, type Choice, type ChoiceConversation, type ChoiceHandler } from "./choices";
import type { PostWeb } from "./review-choices";
import type { KnowledgeStore } from "./store/ports";
import type { KnowledgeEntry } from "./store/types";

export const KNOWLEDGE_PAGE_SIZE = 20;
export const KNOWLEDGE_DELETE_TEXT = {
  unavailable: "Wissenseinträge verwalten ist nur mit Supabase möglich.",
  missing: "Kein aktiver Wissenseintrag mit dieser Kennung gefunden.",
  offered: "Die Rückfrage steht bereit. Gelöscht wird erst nach der Bestätigung.",
  not_delivered: "Die Rückfrage konnte nicht zugestellt werden. Nichts gelöscht.",
  cancelled: "Abgebrochen. Der Wissenseintrag bleibt.",
  changed: "Der Eintrag wurde inzwischen geändert. Nichts gelöscht. Bitte erneut /wissen loeschen mit seiner Kennung aufrufen.",
  failed: "Löschen des Wissens nicht bestätigt. Bereits entfernte Vorgänger bleiben gelöscht. Bitte erneut /wissen prüfen.",
};
const fingerprint = (entry: KnowledgeEntry) => "delete-" + createHash("sha256").update(JSON.stringify(entry)).digest("hex").slice(0, 24);

export interface KnowledgeChoicesDeps {
  store(): KnowledgeStore | null;
  sendChoice(choice: Choice): Promise<{ sent: boolean }>;
  postWeb?: PostWeb;
  notify(conversation: ChoiceConversation, text: string): Promise<void>;
}

export function createKnowledgeChoices(deps: KnowledgeChoicesDeps) {
  async function list(page: number): Promise<KnowledgeEntry[] | null> {
    const store = deps.store();
    return store ? store.recent(KNOWLEDGE_PAGE_SIZE, undefined, { strict: true, offset: (page - 1) * KNOWLEDGE_PAGE_SIZE }) : null;
  }
  async function offerDelete(id: string, conversation: ChoiceConversation): Promise<"unavailable" | "missing" | "offered" | "not_delivered"> {
    const store = deps.store();
    if (!store) return "unavailable";
    const entry = await store.byId(id);
    if (!entry) return "missing";
    const choice = await createChoice({ kind: "knowledge", conversation, ref: id, action: fingerprint(entry),
      text: `Wissenseintrag ${id} samt ersetzten Vorgängern endgültig löschen? Er verschwindet aus Wissensliste, Suche und neuem Kontext. Nachrichten, Fakten, Ziele und Bilder bleiben.`,
      options: [{ key: "cancel", label: "Abbrechen" }, { key: "delete", label: "Löschen" }],
      expiresAt: Date.now() + 10 * 60_000,
    });
    let shown = false;
    if (conversation.type === "web" && deps.postWeb) {
      shown = await deps.postWeb(conversation.conversationId, { text: choice.text, kind: "notice", source: "wissen", choiceId: choice.id }).catch(() => false);
    }
    shown = (await deps.sendChoice(choice).catch(() => ({ sent: false }))).sent || shown;
    if (shown) return "offered";
    await expireChoice(choice.id);
    return "not_delivered";
  }
  const handler: ChoiceHandler = async choice => {
    if (choice.result?.key === "cancel") return deps.notify(choice.conversation, KNOWLEDGE_DELETE_TEXT.cancelled);
    if (choice.result?.key !== "delete" || !choice.ref) throw new Error("Ungültige Wissensrückfrage");
    const store = deps.store();
    if (!store) return deps.notify(choice.conversation, KNOWLEDGE_DELETE_TEXT.unavailable);
    let message: string;
    try {
      const entry = await store.byId(choice.ref);
      if (!entry) message = KNOWLEDGE_DELETE_TEXT.missing;
      else if (choice.action !== fingerprint(entry)) message = KNOWLEDGE_DELETE_TEXT.changed;
      else {
        const count = await store.deleteById(choice.ref);
        message = `Wissenseintrag ${choice.ref} gelöscht, einschließlich ${Math.max(0, count - 1)} ersetzter Vorgänger. Bestehende Gesprächsverläufe und laufende Sessions bleiben; /new beginnt hier mit frischem Kontext.`;
      }
    } catch {
      await deps.notify(choice.conversation, KNOWLEDGE_DELETE_TEXT.failed);
      throw new Error("Wissen nicht gelöscht");
    }
    await deps.notify(choice.conversation, message);
  };
  return { list, offerDelete, handler };
}
export type KnowledgeChoices = ReturnType<typeof createKnowledgeChoices>;
