import { lstat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { BRAND } from "../../brand";
import type { DatabaseCommandOptions } from "../local-supabase";
import { atomicBackupFile, BACKUP_MANIFEST, backupStamp, BackupError, checkBackupTree, claimBackupDir } from "./common";
import { beginExport, checkAbort, exportSource, exportTables, loadExportState, saveExportState } from "./export";
import { backupFilter, copyLocalFiles, localFileLines, type BackupFilter } from "./files";
import { exportStorage } from "./storage";
import { assetsBucket } from "../../lib/assets/bucket";
import { checkBackupOwner, markBackup, pruneBackups, readBackupConfig } from "./retention";

export async function runRemoteBackup(o: DatabaseCommandOptions, ziel?: string, resume?: string): Promise<number> {
  let dir: string | undefined;
  let filter: BackupFilter | undefined;
  let resumable = false;
  try {
    filter = await backupFilter(o);
    const { out, err } = o;
    o = { ...o, out: line => out(filter!.redact(line)), err: line => err(filter!.redact(line)) };
    const config = await readBackupConfig(o, ziel, resume);
    if (!o.env.SUPABASE_URL?.trim()) throw new BackupError(`SUPABASE_URL fehlt. Zuerst ${BRAND.cli} setup datenbank ausführen.`);
    let url: URL;
    try { url = new URL(o.env.SUPABASE_URL.trim()); }
    catch { throw new BackupError("SUPABASE_URL ist keine gültige Supabase-Adresse."); }
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash || url.pathname !== "/") {
      throw new BackupError("SUPABASE_URL ist keine gültige Supabase-Adresse.");
    }
    const key = o.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
    if (!key) throw new BackupError("SUPABASE_SERVICE_ROLE_KEY fehlt. Für die Sicherung wird der vorhandene Server-Schlüssel benötigt.");
    const a = { ctx: o.ctx, base: url.origin, key, signal: o.signal };
    const bucket = assetsBucket(o.env);
    const source = exportSource(a.base, bucket);
    if (resume) {
      dir = resolve(o.cwd ?? process.cwd(), resume.startsWith("~/") ? join(o.ctx.home, resume.slice(2)) : resume);
      if (!(await lstat(dir)).isDirectory()) throw new BackupError("Der Sicherungsordner ist kein regulärer Ordner.");
      await checkBackupOwner(dir, config);
      await checkBackupTree(dir);
      if (await lstat(join(dir, BACKUP_MANIFEST)).then(() => true, e => { if (e.code === "ENOENT") return false; throw e; })) {
        throw new BackupError("Diese Sicherung ist bereits vollständig und wird nicht verändert.");
      }
    }
    // Beim Fortsetzen ebenfalls frisch prüfen: keine Erfolgsmeldung bei unerreichbarer Datenbank.
    const fresh = await beginExport(a, source);
    const state = dir ? await loadExportState(dir, source) : fresh;
    if (!dir) {
      dir = await claimBackupDir(config.parent, backupStamp(o.ctx.now()));
      await markBackup(dir, config, o.ctx.now(), "rest");
    }
    resumable = true;
    o.out(`Sichere nach ${dir} …`);
    await saveExportState(dir, state);
    await exportTables(a, dir, state);
    const storage = await exportStorage(a, dir, bucket, filter);
    const local = await copyLocalFiles(o, dir, filter);
    checkAbort(o.signal);
    const lines = [
      `${BRAND.name}: Supabase-Export über REST`, `Beginn: ${state.startedAt}`, `Abgeschlossen: ${o.ctx.now().toISOString()}`,
      "Vektoren: embedding ausgelassen (messages, message_chunks, memory, assets, knowledge).",
      "Kein gemeinsamer Datenbank-Schnappschuss; neue Zeilen können enthalten sein, vor dem Lesen gelöschte fehlen.",
      ...Object.entries(state.tables).map(([name, p]) => `tabellen/${name}.jsonl: ${p.rows} Zeilen`),
      ...storage, ...localFileLines(local),
      "Zurückspielen von Hand: docs/einrichtung.md, Sicherung und Export.",
      "Die .env ist nicht enthalten und muss getrennt gesichert werden.", "",
    ];
    await atomicBackupFile(join(dir, BACKUP_MANIFEST), lines.map(l => filter!.redact(l)).join("\n"));
    resumable = false;
    let removed: number;
    try { removed = await pruneBackups(config, o.ctx.now(), dir); }
    catch { throw new BackupError("Sicherung vollständig, aber alte Sicherungen ließen sich nicht aufräumen."); }
    o.out(`Alte Sicherungsordner entfernt: ${removed}.`);
    o.out(`Sicherung fertig: ${dir}`);
    o.out(`Fehlende Bilder: ${storage.filter(l => l.startsWith("  Fehlend")).length}; Hinweise zu lokalen Dateien: ${local.skipped.length}. Einzelheiten in sicherung.txt.`);
    o.out("Die .env ist nicht enthalten und muss getrennt gesichert werden.");
    return 0;
  } catch (e) {
    const reason = o.signal?.aborted ? "Sicherung abgebrochen." : e instanceof BackupError ? e.message : "Sicherung fehlgeschlagen. Verbindung und Schreibrechte prüfen.";
    o.err(`${reason}${dir && resumable ? ` Unvollständiger Ordner bleibt erhalten. Fortsetzen: ${BRAND.cli} datenbank sichern --fortsetzen "${dir}".` : ""}`);
    return o.signal?.aborted ? 130 : 1;
  }
}
