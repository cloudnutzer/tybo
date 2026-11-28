import { createReadStream } from "node:fs";
import { lstat, mkdir, open, rename, rm } from "node:fs/promises";
import { dirname, join, posix, win32 } from "node:path";
import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";
import { BackupError } from "./common";
import { checkAbort, exportRequest, type ExportAccess } from "./export";
import type { BackupFilter } from "./files";

/** Storage-Pfade kommen aus der Datenbank, niemals als vertrauenswürdige Dateipfade behandeln. */
export function safeStoragePath(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && !posix.isAbsolute(value) && !win32.isAbsolute(value)
    && !/[\\\x00-\x1f\x7f]/.test(value) && !value.split("/").some(p => !p || p === "." || p === "..");
}

export async function exportStorage(a: ExportAccess, dir: string, bucket: string, filter: BackupFilter): Promise<string[]> {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(bucket)) throw new BackupError("SUPABASE_ASSETS_BUCKET ist ungültig.");
  const lines = ["Bilder aus dem eingestellten privaten Storage-Bucket:"];
  const seen = new Set<string>();
  // Bei Fortsetzung Bilder frisch holen; ein inzwischen gelöschtes Bild darf nicht als alte Kopie bleiben.
  await rm(join(dir, "bilder"), { recursive: true, force: true });
  // JSONL lesen ohne die ganze assets-Tabelle in den Speicher zu holen.
  const input = createReadStream(join(dir, "tabellen", "assets.jsonl"));
  const reader = createInterface({ input, crlfDelay: Infinity });
  try {
    for await (const line of reader) {
      checkAbort(a.signal);
      if (!line.trim()) continue;
      const path: unknown = JSON.parse(line).storage_path;
      if (!safeStoragePath(path)) throw new BackupError("Ein Bild hat einen unsicheren Storage-Pfad; die Sicherung bleibt unvollständig.");
      if (seen.has(path)) continue;
      seen.add(path);
      const name = filter.redact(path);
      const missing = () => lines.push(`  Fehlend (404): ${name}`);
      const encoded = path.split("/").map(encodeURIComponent).join("/");
      const signed = await exportRequest(a, `/storage/v1/object/sign/${encodeURIComponent(bucket)}/${encoded}`, "POST", JSON.stringify({ expiresIn: 300 }));
      if (signed.status === 404) { missing(); continue; }
      if (!signed.ok) throw new BackupError(`Ein Bild-Link lässt sich nicht erzeugen (HTTP ${signed.status}).`);
      const data = await signed.json() as { signedURL?: unknown };
      if (typeof data.signedURL !== "string") throw new BackupError("Storage liefert keinen gültigen Bild-Link.");
      const raw = data.signedURL;
      const url = new URL(raw.startsWith("/object/") ? `/storage/v1${raw}` : raw, a.base);
      if (url.origin !== a.base || url.username || url.password || !url.pathname.startsWith("/storage/v1/object/sign/")) {
        throw new BackupError("Storage liefert einen unerwarteten Bild-Link.");
      }
      // Keine Zugangsdaten an Download-URLs, keine Weiterleitungen und nie Links protokollieren.
      const response = await a.ctx.fetch(url.toString(), { timeoutMs: 60_000, signal: a.signal, redirect: "manual" });
      if (response.status === 404) { missing(); continue; }
      if (!response.ok || !response.body) throw new BackupError(`Ein Bild lässt sich nicht laden (HTTP ${response.status}).`);
      const target = join(dir, "bilder", path);
      if (await lstat(target).then(() => true, e => { if (e.code === "ENOENT") return false; throw e; })) {
        throw new BackupError("Zwei Bildpfade kollidieren auf diesem Dateisystem; es wird nichts überschrieben.");
      }
      await mkdir(dirname(target), { recursive: true, mode: 0o700 });
      const temp = `${target}.${randomUUID()}.tmp`;
      const f = await open(temp, "wx", 0o600);
      let bytes = 0;
      try {
        const stream = response.body.getReader();
        try {
          for (;;) {
            checkAbort(a.signal);
            const part = await stream.read();
            if (part.done) break;
            await f.writeFile(part.value);
            bytes += part.value.byteLength;
          }
        } finally { await stream.cancel().catch(() => {}); }
        await f.sync();
      } catch (e) {
        await rm(temp, { force: true });
        throw e;
      } finally { await f.close(); }
      await rename(temp, target);
      lines.push(`  bilder/${name}: ${bytes} Bytes`);
    }
  } finally { reader.close(); input.destroy(); }
  return lines;
}
