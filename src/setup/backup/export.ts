import { createHash } from "node:crypto";
import { mkdir, open, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { SetupContext } from "../context";
import { atomicBackupFile, BACKUP_STATE, BackupError } from "./common";
import { BACKUP_TABLES, type BackupTable } from "./tables";

const keyValue = z.union([z.string(), z.number().int().safe(), z.boolean()]);
const progressSchema = z.object({
  bytes: z.number().int().nonnegative().safe(),
  rows: z.number().int().nonnegative().safe(),
  cursor: z.array(keyValue).nullable(),
  upper: z.array(keyValue).nullable(),
  done: z.boolean(),
}).strict();
const stateSchema = z.object({
  format: z.literal("tybo-rest-v1"),
  source: z.string(),
  schema: z.string(),
  startedAt: z.string().datetime(),
  tables: z.record(progressSchema),
}).strict();
export type ExportState = z.infer<typeof stateSchema>;
type Key = z.infer<typeof keyValue>[];

export interface ExportAccess {
  ctx: SetupContext;
  base: string;
  key: string;
  signal?: AbortSignal;
}

const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const schemaHash = hash(JSON.stringify(BACKUP_TABLES));

export function exportSource(base: string, bucket: string): string {
  // Adresse und Bucket sind .env-Werte und stehen nie im Inhaltsverzeichnis.
  return hash(JSON.stringify([base, bucket]));
}

export function checkAbort(signal?: AbortSignal): void {
  if (signal?.aborted) throw new BackupError("Sicherung abgebrochen.");
}

export async function exportRequest(a: ExportAccess, path: string, method = "GET", body?: string): Promise<Response> {
  checkAbort(a.signal);
  return a.ctx.fetch(`${a.base}${path}`, {
    method, body, headers: { apikey: a.key, Authorization: `Bearer ${a.key}`, "Content-Type": "application/json" },
    timeoutMs: 60_000, signal: a.signal, redirect: "manual",
  });
}

async function page(a: ExportAccess, table: BackupTable, query: URLSearchParams): Promise<Record<string, unknown>[]> {
  const r = await exportRequest(a, `/rest/v1/${table.name}?${query}`);
  if (!r.ok) throw new BackupError(`Tabelle ${table.name} nicht lesbar (HTTP ${r.status}). Verbindung, Schlüssel und Datenbankschema prüfen.`);
  const rows: unknown = await r.json();
  if (!Array.isArray(rows) || rows.some(r => !r || typeof r !== "object" || Array.isArray(r))) {
    throw new BackupError(`Tabelle ${table.name} liefert keine gültige Zeilenliste.`);
  }
  checkAbort(a.signal);
  return rows;
}

function rowKey(table: BackupTable, row: Record<string, unknown>): Key {
  const parsed = z.array(keyValue).safeParse(table.key.map(k => row[k]));
  if (!parsed.success) throw new BackupError(`Tabelle ${table.name} liefert einen ungültigen oder zu großen Schlüssel.`);
  return parsed.data;
}

// PostgREST-Werte in logischen Ausdrücken müssen Kommas, Klammern und Anführungszeichen schützen.
function literal(value: Key[number]): string {
  return typeof value === "string" ? `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"` : String(value);
}

function bound(table: BackupTable, key: Key, upper: boolean): string {
  const clauses = table.key.map((name, i) => {
    const terms = table.key.slice(0, i).map((k, j) => `${k}.eq.${literal(key[j])}`);
    const op = upper ? (i === table.key.length - 1 ? "lte" : "lt") : "gt";
    terms.push(`${name}.${op}.${literal(key[i])}`);
    return terms.length === 1 ? terms[0] : `and(${terms.join(",")})`;
  });
  return `or(${clauses.join(",")})`;
}

export async function loadExportState(dir: string, source: string): Promise<ExportState> {
  const state = stateSchema.parse(JSON.parse(await readFile(join(dir, BACKUP_STATE), "utf8")));
  if (state.source !== source || state.schema !== schemaHash || Object.keys(state.tables).length !== BACKUP_TABLES.length) {
    throw new BackupError("Dieser Zwischenstand gehört zu einer anderen Datenbank oder Programmfassung.");
  }
  for (const table of BACKUP_TABLES) {
    const p = state.tables[table.name];
    if (!p || (p.cursor && p.cursor.length !== table.key.length) || (p.upper && p.upper.length !== table.key.length) || (!p.upper && !p.done)) {
      throw new BackupError("Der Zwischenstand der Sicherung ist ungültig.");
    }
  }
  return state;
}

/** Obergrenze je Tabelle, damit ein laufender Zustrom die Sicherung nicht endlos verlängert. */
export async function beginExport(a: ExportAccess, source: string): Promise<ExportState> {
  const state: ExportState = { format: "tybo-rest-v1", source, schema: schemaHash, startedAt: a.ctx.now().toISOString(), tables: {} };
  for (const table of BACKUP_TABLES) {
    const rows = await page(a, table, new URLSearchParams({ select: table.key.join(","), order: table.key.map(k => `${k}.desc`).join(","), limit: "1" }));
    state.tables[table.name] = { bytes: 0, rows: 0, cursor: null, upper: rows.length ? rowKey(table, rows[0]) : null, done: !rows.length };
  }
  return state;
}

export const saveExportState = (dir: string, state: ExportState) => atomicBackupFile(join(dir, BACKUP_STATE), JSON.stringify(state, null, 2) + "\n");

/** Nur bestätigte Bytes zählen. Ein abgebrochener Seiten-Write wird vollständig neu gelesen. */
export async function exportTables(a: ExportAccess, dir: string, state: ExportState): Promise<void> {
  await mkdir(join(dir, "tabellen"), { recursive: true, mode: 0o700 });
  for (const table of BACKUP_TABLES) {
    const p = state.tables[table.name];
    const path = join(dir, "tabellen", `${table.name}.jsonl`);
    const size = await stat(path).then(s => s.size, e => { if (e.code === "ENOENT") return 0; throw e; });
    if (size < p.bytes) throw new BackupError(`Die Datei der Tabelle ${table.name} ist kürzer als ihr Zwischenstand.`);
    const file = await open(path, size ? "r+" : "w", 0o600);
    try {
      await file.truncate(p.bytes);
      while (!p.done) {
        checkAbort(a.signal);
        const query = new URLSearchParams({ select: table.columns ?? "*", order: table.key.map(k => `${k}.asc`).join(","), limit: "500" });
        if (table.key.length === 1) {
          query.append(table.key[0], `lte.${p.upper![0]}`);
          if (p.cursor) query.append(table.key[0], `gt.${p.cursor[0]}`);
        } else {
          query.set("and", `(${[bound(table, p.upper!, true), ...(p.cursor ? [bound(table, p.cursor, false)] : [])].join(",")})`);
        }
        const rows = await page(a, table, query);
        if (!rows.length) {
          p.done = true;
          await saveExportState(dir, state);
          break;
        }
        const keys = rows.map(r => rowKey(table, r));
        const seen = new Set(keys.map(k => JSON.stringify(k)));
        if (seen.size !== rows.length || (p.cursor && seen.has(JSON.stringify(p.cursor)))) {
          throw new BackupError(`Tabelle ${table.name} wiederholt einen Schlüssel.`);
        }
        // Vektoren auch bei einer fehlerhaften Server-Projektion nicht speichern.
        for (const row of rows) delete row.embedding;
        const data = rows.map(r => JSON.stringify(r) + "\n").join("");
        const buffer = Buffer.from(data);
        let written = 0;
        while (written < buffer.length) {
          const result = await file.write(buffer, written, buffer.length - written, p.bytes + written);
          if (!result.bytesWritten) throw new BackupError("Die Sicherungsdatei lässt sich nicht schreiben.");
          written += result.bytesWritten;
        }
        await file.sync();
        p.bytes += buffer.length;
        p.rows += rows.length;
        p.cursor = keys.at(-1)!;
        await saveExportState(dir, state);
        // Auch bei weniger als 500 Zeilen weiter: PostgREST kann still kürzen.
      }
    } finally {
      await file.close();
    }
  }
}
