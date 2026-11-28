/** Wissensverwaltung in der gemeinsamen Befehlsschicht, ohne Modellaufruf. */
import { KNOWLEDGE_DELETE_TEXT, KNOWLEDGE_PAGE_SIZE } from "../knowledge-choices";
import { threadConversation } from "../threads/detect";
import { chunkForTelegram } from "../telegram";
import { maskSecrets } from "../memory/secrets";
import { ALL_CHANNELS, type CommandDefinition } from "./types";
const USAGE = "Nutzung: /wissen [Seite] · /wissen loeschen <vollständige Kennung>";
export const KNOWLEDGE_COMMAND: CommandDefinition = {
  name: "wissen", aliases: [], description: "Aktive Wissenseinträge zeigen und nach Rückfrage löschen",
  args: "optional", argsHint: "[Seite | loeschen <Kennung>]", channels: ALL_CHANNELS,
  async run(ctx) {
    const service = ctx.services.knowledge;
    if (!service) return ctx.reply(KNOWLEDGE_DELETE_TEXT.unavailable);
    const args = ctx.args.trim();
    const remove = /^l(?:oe|ö)schen\s+([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.exec(args);
    try {
      if (remove) {
        const conversation = threadConversation(ctx.chatId, ctx.topicId);
        if (!conversation) return ctx.reply("Diesem Gespräch lässt sich keine Rückfrage zuordnen.");
        ctx.beginWrite?.();
        const outcome = await service.offerDelete(remove[1].toLowerCase(), conversation);
        return ctx.reply(KNOWLEDGE_DELETE_TEXT[outcome]);
      }
      if (args && !/^[1-9]\d{0,3}$/.test(args)) return ctx.reply(USAGE);
      const page = args ? Number(args) : 1;
      const rows = await service.list(page);
      if (rows === null) return ctx.reply(KNOWLEDGE_DELETE_TEXT.unavailable);
      const lines = rows.map(entry => `${entry.id} · ${entry.category}\n${maskSecrets(entry.title)}`);
      const text = [`Aktives Wissen, Seite ${page}:`, lines.join("\n\n") || "Keine Einträge auf dieser Seite.",
        rows.length === KNOWLEDGE_PAGE_SIZE ? `Weitere Einträge: /wissen ${page + 1}` : "", USAGE].filter(Boolean).join("\n\n");
      for (const part of chunkForTelegram(text)) await ctx.reply(part);
    } catch {
      await ctx.reply("Wissensbasis gerade nicht lesbar. Bitte später erneut versuchen.");
    }
  },
};
