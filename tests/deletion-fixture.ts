/** Veränderliche Supabase-Attrappe für Löschverträge, ohne echte Verbindungen. */
import { useFakeSupabase, type FakeRequest } from "./supabase-fixture";
export type DeleteRow = Record<string, any>;
export function deletionFixture(initial: Record<string, DeleteRow[]> = {}) {
  const tables: Record<string, DeleteRow[]> = {
    messages: [], message_chunks: [], memory: [], knowledge: [], assets: [], embedding_reindex_queue: [], ...initial,
  };
  const files = new Set<string>();
  let intercept: ((request: FakeRequest) => Response | Promise<Response> | undefined) | undefined;
  const fake = useFakeSupabase({ respond(request) {
    const own = intercept?.(request);
    if (own) return own;
    const { url, method } = request;
    const params = url.searchParams;
    const body = request.body ? JSON.parse(request.body) : {};
    if (url.pathname === "/functions/v1/search-memory") {
      return Response.json(tables.messages.filter(r => r.chat_id === body.chat_id && r.content.includes(body.query)));
    }
    if (url.pathname.startsWith("/rest/v1/rpc/")) return Response.json({ code: "PGRST202" }, { status: 404 });
    if (url.pathname.startsWith("/storage/v1/object/")) {
      if (method === "DELETE") {
        for (const path of body.prefixes) files.delete(path);
        return Response.json(body.prefixes.map((name: string) => ({ name })));
      }
      if (url.pathname.includes("/list/")) {
        const prefix = body.prefix ? body.prefix + "/" : "";
        const children = new Map<string, { name: string; id: string | null }>();
        for (const path of files) {
          if (!path.startsWith(prefix)) continue;
          const tail = path.slice(prefix.length);
          const name = tail.split("/")[0];
          children.set(name, { name, id: tail.includes("/") ? null : path });
        }
        const matches = [...children.values()].filter(row => !body.search || row.name.includes(body.search)).sort((a, b) => a.name.localeCompare(b.name));
        return Response.json(matches.slice(body.offset ?? 0, (body.offset ?? 0) + (body.limit ?? 100)));
      }
      if (url.pathname.includes("/sign/")) return Response.json({ signedURL: "/test" });
    }
    const table = url.pathname.match(/^\/rest\/v1\/(\w+)$/)?.[1];
    if (!table || !tables[table]) return undefined;
    let selected = tables[table].filter(row => {
      for (const [key, value] of params) {
        if (value.startsWith("eq.") && String(row[key]) !== value.slice(3)) return false;
        if (value === "is.null" && row[key] != null) return false;
        if (value.startsWith("in.(") && !value.slice(4, -1).split(",").map(v => v.replaceAll('"', '')).includes(String(row[key]))) return false;
        if (value.startsWith("ilike.") && !String(row[key]).toLowerCase().includes(value.slice(6).replaceAll("%", "").toLowerCase())) return false;
        if (key === "or") {
          const expires = /expires_at.gt.([^,)]+)/.exec(value)?.[1];
          if (expires && row.expires_at != null && row.expires_at <= expires) return false;
          const words = [...value.matchAll(/(?:title|content|description)\.ilike\.%([^%,)]*)%/g)].map(m => m[1]);
          if (words.length && !words.some(word => [row.title, row.content, row.description].some(text => String(text).toLowerCase().includes(word.toLowerCase())))) return false;
        }
      }
      return true;
    });
    const count = selected.length;
    if (method === "HEAD") return new Response(null, { headers: { "content-range": `*/${count}` } });
    if (method === "DELETE") {
      if (![...params.keys()].some(key => !["select", "order", "limit"].includes(key))) throw new Error("DELETE ohne Filter");
      if (table === "knowledge" && tables.knowledge.some(r => !selected.includes(r) && selected.some(s => s.id === r.superseded_by))) {
        return Response.json({ code: "23503" }, { status: 409 });
      }
      tables[table] = tables[table].filter(r => !selected.includes(r));
      if (table === "messages") tables.message_chunks = tables.message_chunks.filter(r => !selected.some(s => s.id === r.message_id));
      return new Response(null, { status: 204 });
    }
    const offset = Number(params.get("offset") ?? 0);
    selected = selected.slice(offset, offset + Number(params.get("limit") ?? 1000));
    if (request.headers.get("accept")?.includes("vnd.pgrst.object")) return Response.json(selected[0] ?? null);
    return Response.json(selected, { headers: { "content-range": `0-${Math.max(0, selected.length - 1)}/${count}` } });
  } });
  return { ...fake, tables, files, intercept(fn: typeof intercept) { intercept = fn; } };
}
