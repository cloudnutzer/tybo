/** /wissen über alle drei Befehlskanäle, echtes Rückfragen-Register, nur Supabase-Attrappe. */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decideChoice, expireChoice, getChoice, onChoiceDecided, setChoicesFileForTests, type Choice } from "../src/lib/choices";
import { commandRegistry } from "../src/lib/commands/builtin";
import { runTelegramCommand } from "../src/lib/commands/telegram";
import type { CommandServices } from "../src/lib/commands/types";
import { createKnowledgeChoices, KNOWLEDGE_DELETE_TEXT, type KnowledgeChoicesDeps } from "../src/lib/knowledge-choices";
import { supabaseKnowledge } from "../src/lib/store/supabase/knowledge";
import { getSupabase } from "../src/lib/supabase";
import { createBotCommands } from "../src/web/bot-commands";
import { deletionFixture } from "./deletion-fixture";

const ID = "aaaaaaaa-1111-4000-8000-000000000001";
const OLD = "aaaaaaaa-1111-4000-8000-000000000002";
const KEEP = "aaaaaaaa-1111-4000-8000-000000000003";
const WEB = "bbbbbbbb-1111-4000-8000-000000000001";
async function command(channel: "telegram" | "web" | "terminal", text: string, services: Partial<CommandServices>) {
  const sent: string[] = [];
  const reply = async (text: string) => void sent.push(text);
  if (channel === "telegram") {
    await runTelegramCommand({ chat: { reply }, chatId: "-100123", topicId: 7, sessionKey: "topic:-100123:7", agent: "general", text,
      match: commandRegistry.match(text, channel)!, services: services as CommandServices,
      working: () => () => {}, resetSession: async () => ({ status: "unavailable" }), agentTurn: async () => {}, boardMeeting: async () => {} });
  } else {
    const unused = () => { throw new Error("Kein Modell oder Bot im Test"); };
    const port = createBotCommands({ registry: commandRegistry, services: services as CommandServices, userId: "web", groupId: () => null,
      agentForTopic: () => undefined, sendPlain: unused, sendAndRecord: unused, saveMessage: async () => true, resetConversation: unused,
      runStreamingTurn: unused, processIntents: unused, sendAsAgent: unused, log: () => {} });
    await port.run({ conversationId: WEB, agent: "general", text, source: channel, messageId: "m1", receivedAt: new Date().toISOString(),
      signal: new AbortController().signal, sink: {} as never, notice: reply, answer: async () => {}, ask: async () => {}, endAsk: () => {}, commit: () => {} });
  }
  return sent.join("\n");
}

describe("/wissen", () => {
  let root: string;
  let f: ReturnType<typeof deletionFixture>;
  let sent: Choice[];
  let notified: string[];
  let off: () => void;
  const store = () => supabaseKnowledge(getSupabase, { embed: async () => null });
  const wire = (over: Partial<KnowledgeChoicesDeps> = {}) => {
    const knowledge = createKnowledgeChoices({ store, sendChoice: async c => (sent.push(c), { sent: true }),
      postWeb: async () => true, notify: async (_c, text) => void notified.push(text), ...over });
    off = onChoiceDecided("knowledge", knowledge.handler);
    return { knowledge };
  };
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "tybo-wissen-"));
    setChoicesFileForTests(join(root, "choices.json"));
    f = deletionFixture({ knowledge: [
      { id: ID, status: "active", title: "Vertraulicher Test", category: "project", content: "Kundennotiz" },
      { id: OLD, status: "superseded", superseded_by: ID, title: "Alt", content: "Kundennotiz" },
      { id: KEEP, status: "active", title: "Kaffee", category: "reference", content: "Espresso" },
    ], embedding_reindex_queue: [{ tab: "knowledge", row_id: ID }, { tab: "knowledge", row_id: OLD }] });
    sent = []; notified = []; off = () => {};
  });
  afterEach(() => { off(); f.restore(); setChoicesFileForTests(null); rmSync(root, { recursive: true, force: true }); });

  test.each(["telegram", "web", "terminal"] as const)("%s: aktive Liste, Bestätigung, danach aus recent/search/context entfernt", async channel => {
    const services = wire();
    const listed = await command(channel, "/wissen", services);
    expect(listed).toContain(ID);
    expect(listed).toContain(KEEP);
    expect(listed).not.toContain(OLD);
    expect(await command(channel, `/wissen loeschen ${ID}`, services)).toBe(KNOWLEDGE_DELETE_TEXT.offered);
    expect(f.requests.some(r => r.method === "DELETE")).toBe(false);
    const choice = sent[0];
    expect(choice.options.map(o => o.key)).toEqual(["cancel", "delete"]);
    expect(choice.text).toContain("ersetzten Vorgängern");
    expect(choice.text).toContain("Nachrichten, Fakten, Ziele und Bilder bleiben");
    expect(choice.text).not.toContain("Kundennotiz");
    expect(choice.conversation).toEqual(channel === "telegram" ? { type: "telegram", chatId: "-100123", topicId: 7 } : { type: "web", conversationId: WEB });
    expect((await decideChoice(choice.id, "delete", channel)).status).toBe("decided");
    expect((await store().recent(10)).map(r => r.id)).toEqual([KEEP]);
    expect(await store().search("Kundennotiz", 10)).toEqual([]);
    expect(await store().context({ terms: ["Kundennotiz"], perCategory: 10, perTerm: 10, matches: 10, strict: true })).toEqual([]);
    expect(f.tables.embedding_reindex_queue).toEqual([]);
    expect(notified[0]).toContain("einschließlich 1 ersetzter Vorgänger");
    const deletes = f.requests.filter(r => r.method === "DELETE").length;
    expect((await decideChoice(choice.id, "delete", channel)).status).toBe("already");
    expect(f.requests.filter(r => r.method === "DELETE")).toHaveLength(deletes);
  });

  test.each(["cancel", "expired", "changed"])("%s: keine Löschung", async reason => {
    await command("web", `/wissen loeschen ${ID}`, wire());
    if (reason === "expired") await expireChoice(sent[0].id);
    if (reason === "changed") f.tables.knowledge[0].content = "Neuer Inhalt";
    await decideChoice(sent[0].id, reason === "cancel" ? "cancel" : "delete", "web");
    expect(f.requests.some(r => r.method === "DELETE")).toBe(false);
    expect(f.tables.knowledge).toHaveLength(3);
    if (reason !== "expired") expect(notified[0]).toBe(reason === "cancel" ? KNOWLEDGE_DELETE_TEXT.cancelled : KNOWLEDGE_DELETE_TEXT.changed);
  });

  test("Seiten, abgelaufene Einträge und unvollständige Kennungen", async () => {
    const services = wire();
    f.tables.knowledge = Array.from({ length: 21 }, (_, n) => ({ id: `id-${n}`, status: "active", title: `Wissen ${n}` }));
    f.tables.knowledge.push({ id: "abgelaufen", status: "active", expires_at: "2000-01-01T00:00:00Z", title: "Veraltet" });
    expect(await command("web", "/wissen", services)).toContain("Weitere Einträge: /wissen 2");
    const second = await command("web", "/wissen 2", services);
    expect(second).toContain("id-20");
    expect(second).not.toContain("id-19");
    expect(second).not.toContain("abgelaufen");
    expect(await command("web", "/wissen loeschen aaaaaaaa", services)).toContain("vollständige Kennung");
    expect(sent).toEqual([]);
  });

  test("ohne Datenbank, nicht vorhandener Eintrag und nicht zugestellte Rückfrage", async () => {
    expect(await command("web", "/wissen", {})).toBe(KNOWLEDGE_DELETE_TEXT.unavailable);
    expect(await command("web", "/wissen", wire({ store: () => null }))).toBe(KNOWLEDGE_DELETE_TEXT.unavailable);
    expect(await command("web", `/wissen loeschen ${OLD}`, wire())).toBe(KNOWLEDGE_DELETE_TEXT.missing);
    const services = wire({ postWeb: async () => false, sendChoice: async c => (sent.push(c), { sent: false }) });
    expect(await command("web", `/wissen loeschen ${ID}`, services)).toBe(KNOWLEDGE_DELETE_TEXT.not_delivered);
    expect((await getChoice(sent[0].id))?.state).toBe("expired");
    expect(f.requests.some(r => r.method === "DELETE")).toBe(false);
  });

  test("Lesefehler ist keine leere Liste; still verweigertes DELETE ist kein Erfolg", async () => {
    const services = wire();
    f.intercept(r => r.url.pathname.endsWith("/knowledge") ? Response.json({ message: "kaputt" }, { status: 503 }) : undefined);
    expect(await command("web", "/wissen", services)).toContain("nicht lesbar");
    f.intercept(undefined);
    await command("web", `/wissen loeschen ${ID}`, services);
    f.intercept(r => r.method === "DELETE" && r.url.pathname.endsWith("/knowledge") ? new Response(null, { status: 204 }) : undefined);
    const outcome = await decideChoice(sent[0].id, "delete", "web");
    expect(outcome.status === "decided" && outcome.choice.handlerError).toBeTruthy();
    expect(notified).toEqual([KNOWLEDGE_DELETE_TEXT.failed]);
    expect(f.tables.knowledge).toHaveLength(3);
  });
});
