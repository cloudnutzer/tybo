import { join } from "node:path";
import { runDatabaseCommand } from "../src/setup/local-supabase";
import type { HttpRequest } from "../src/setup/context";
import { BACKUP_TABLES } from "../src/setup/backup/tables";
import { makeCtx } from "./setup-fixture";

export type Row = Record<string, any>;

export const BACKUP_SETTINGS_ENV = {
  WEB_ENABLED: "true", WEB_PORT: "3100", SESSION_MODE: "off",
  USER_NAME: "Alex", USER_TIMEZONE: "Europe/Berlin",
  MAX_AGENT_PROCESSES: "3", DAILY_API_BUDGET: "5", BOT_NAME: "tybo",
};

/** PostgREST-Attrappe mit echten Filtern, gekürzten Seiten und veränderbarem Bestand. */
export async function backupHarness(data: Record<string, Row[]> = {}) {
  const calls: Array<{ url: URL; request?: HttpRequest }> = [];
  const env = { SUPABASE_URL: "https://backup-test.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "test-sicherung-schluessel-611" };
  const out: string[] = [], err: string[] = [];
  let before: (url: URL) => void | Promise<void> = () => {};
  const ctx = await makeCtx({
    env: Object.entries(env).map(([k, v]) => `${k}=${v}`).join("\n"),
    overrides: {
      now: () => new Date("2026-11-20T08:00:00"),
      fetch: async (raw, request) => {
        const url = new URL(raw);
        calls.push({ url, request });
        await before(url);
        if (url.pathname.startsWith("/storage/v1/object/sign/")) {
          if (request?.method === "POST") return Response.json({ signedURL: url.pathname + "?token=signierter-testlink-611" });
          return new Response("Bild-Attrappe");
        }
        if (!url.pathname.startsWith("/rest/v1/")) throw new Error("Unerwarteter HTTP-Aufruf in der Attrappe");
        const table = url.pathname.split("/").at(-1)!;
        const spec = BACKUP_TABLES.find(t => t.name === table);
        if (!spec) throw new Error("Unbekannte Tabelle");
        const q = url.searchParams;
        let rows = [...(data[table] ?? [])];
        for (const [name, value] of q) {
          if (["select", "order", "limit"].includes(name)) continue;
          rows = rows.filter(row => matches(row, name === "and" ? `and${value}` : `${name}.${value}`));
        }
        const desc = q.get("order")!.includes(".desc");
        rows.sort((a, b) => {
          for (const key of spec.key) if (a[key] !== b[key]) return (a[key] < b[key] ? -1 : 1) * (desc ? -1 : 1);
          return 0;
        });
        // max_rows=2, obwohl der Export 500 verlangt.
        rows = rows.slice(0, Math.min(2, Number(q.get("limit"))));
        const select = q.get("select")!;
        if (select !== "*") rows = rows.map(row => Object.fromEntries(select.split(",").filter(k => k in row).map(k => [k, row[k]])));
        return Response.json(rows);
      },
    },
  });
  return {
    ctx, env, calls, out, err, data,
    dir: join(ctx.root, "data", "backups", "supabase-20261120-0800"),
    before: (fn: typeof before) => { before = fn; },
    run: (args = ["sichern"], signal?: AbortSignal) => runDatabaseCommand(args, { ctx, env, out: l => out.push(l), err: l => err.push(l), signal, cwd: ctx.root }),
  };
}

function splitTerms(value: string): string[] {
  let quoted = false, escaped = false, depth = 0, start = 0;
  const terms: string[] = [];
  for (let i = 0; i < value.length; i++) {
    const c = value[i];
    if (escaped) { escaped = false; continue; }
    if (c === "\\" && quoted) { escaped = true; continue; }
    if (c === '"') quoted = !quoted;
    if (quoted) continue;
    if (c === "(") depth++;
    if (c === ")") depth--;
    if (c === "," && depth === 0) { terms.push(value.slice(start, i)); start = i + 1; }
  }
  return [...terms, value.slice(start)];
}

function matches(row: Row, expression: string, logical = false): boolean {
  if (expression.startsWith("and(") || expression.startsWith("or(")) {
    const and = expression.startsWith("and(");
    const terms = splitTerms(expression.slice(and ? 4 : 3, -1));
    return and ? terms.every(t => matches(row, t, true)) : terms.some(t => matches(row, t, true));
  }
  const [, name, op, raw] = expression.match(/^([\w]+)\.(eq|gt|lt|lte)\.(.*)$/)!;
  // Einfache Textfilter nehmen auch Anführungszeichen wörtlich; Zahlen und boolesche Spalten behalten ihren Typ.
  const value = !logical && typeof row[name] === "string" ? raw : JSON.parse(raw);
  if (op === "eq") return row[name] === value;
  if (op === "gt") return row[name] > value;
  if (op === "lt") return row[name] < value;
  return row[name] <= value;
}
