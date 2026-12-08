import { expect, test } from "bun:test";

const source = await Bun.file(new URL("../src/web/public/app.js", import.meta.url)).text();
type Target = { id: string; selected: boolean; focused: boolean; tabIndex?: number;
  getAttribute(): string; setAttribute(): void; removeAttribute(): void; scrollIntoView(): void; focus(): void };
type Context = {
  state: { generation: number; hasMore: boolean; loadingOlder: boolean; messages: { id: string; createdAt: string }[] };
  el: { messages: { querySelectorAll(selector: string): Target[] } };
  loadOlder(): Promise<void>; showConnection(text: string): void;
};
const reveal = new Function("document", "window", `${source}\nreturn revealFileMessage;`)({ getElementById: () => null }, { navigator: {} }) as
  (entry: { messageId: string; createdAt: string }, context: Context) => Promise<boolean>;

function fixture() {
  const notices: string[] = [];
  const nodes: Target[] = [];
  const target: Target = { id: "old", selected: false, focused: false, getAttribute() { return this.id; },
    setAttribute() { this.selected = true; }, removeAttribute() { this.selected = false; }, scrollIntoView() {}, focus() { this.focused = true; } };
  const state = { generation: 1, hasMore: true, loadingOlder: false, messages: [{ id: "new", createdAt: "2026-12-01T10:00:00Z" }] };
  const ctx: Context = { state, el: { messages: { querySelectorAll: selector => selector === "[data-file-target]" ? nodes.filter(node => node.selected) : nodes } },
    loadOlder: async () => {}, showConnection: text => { notices.push(text); } };
  return { ctx, nodes, target, notices, entry: { messageId: "old", createdAt: "2026-11-01T10:00:00Z" } };
}

test("lädt mehrere ältere Seiten und markiert und fokussiert genau die Zielnachricht", async () => {
  const f = fixture();
  let pages = 0;
  f.ctx.loadOlder = async () => {
    f.ctx.state.messages.unshift({ id: String(++pages), createdAt: "2026-11-30T10:00:00Z" });
    if (pages === 4) f.nodes.push(f.target);
  };
  expect(await reveal(f.entry, f.ctx)).toBe(true);
  expect(pages).toBe(4);
  expect(f.target.selected && f.target.focused).toBe(true);
  expect(f.notices.at(-1)).toBe("Datei im Verlauf gefunden.");
});

test("Grenze von 20 Seiten mit verständlicher Rückmeldung", async () => {
  const f = fixture();
  let pages = 0;
  f.ctx.loadOlder = async () => { f.ctx.state.messages.unshift({ id: String(++pages), createdAt: "2026-11-30T10:00:00Z" }); };
  expect(await reveal(f.entry, f.ctx)).toBe(false);
  expect(pages).toBe(20);
  expect(f.notices.at(-1)).toContain("20 älteren Seiten");
});

test("Fehler, fehlende Nachricht und Gesprächswechsel enden ohne endlose Suche", async () => {
  const failed = fixture();
  expect(await reveal(failed.entry, failed.ctx)).toBe(false);
  expect(failed.notices.at(-1)).toContain("erneut versuchen");
  const gone = fixture();
  gone.ctx.state.hasMore = false;
  expect(await reveal(gone.entry, gone.ctx)).toBe(false);
  expect(gone.notices.at(-1)).toContain("nicht mehr vorhanden");
  const switched = fixture();
  switched.ctx.loadOlder = async () => { switched.ctx.state.generation++; switched.nodes.push(switched.target); };
  expect(await reveal(switched.entry, switched.ctx)).toBe(false);
  expect(switched.target.selected).toBe(false);
});

test("echter Seitenlader übernimmt Nachrichten und prüft offene Rückfragen nach dem Laden", async () => {
  let choices = 0, syncs = 0;
  const ctx = {
    state: { conversation: { id: "topic-927" }, hasMore: true, loadingOlder: false, generation: 1, syncTimer: null,
      messages: [{ id: "new", createdAt: "2026-12-01T10:00:00Z" }] },
    el: { log: { scrollHeight: 100, scrollTop: 10 } },
    isTelegram: () => true, renderMessages() {}, showConnection() {},
    api: async () => ({ ok: true, data: { messages: [{ id: "old", createdAt: "2026-11-01T10:00:00Z" }], hasMore: true } }),
    mergeMessages: (messages: { id: string; createdAt: string }[]) => { ctx.state.messages.unshift(...messages); return true; },
    unresolvedChoiceId: () => { choices++; return "choice"; },
    syncMessages: async () => { syncs++; },
  };
  const create = new Function("document", "window", `${source}\nreturn createOlderMessageLoader;`)({ getElementById: () => null }, { navigator: {} }) as
    (context: typeof ctx) => () => Promise<void>;
  await create(ctx)();
  expect(ctx.state.messages[0]?.id).toBe("old");
  expect(ctx.state.loadingOlder).toBe(false);
  expect(ctx.state.hasMore).toBe(true);
  expect(choices).toBe(1);
  expect(syncs).toBe(1);
});
