import { afterAll, expect, test } from "bun:test";
import { appendFile, lstat, mkdir, readFile, readdir, stat, symlink, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { BACKUP_DATA_FILES, backupFilter, MAX_BACKUP_FILE_BYTES } from "../src/setup/backup/files";
import { safeStoragePath } from "../src/setup/backup/storage";
import { renderProfile } from "../src/setup/steps/profile";
import { BACKUP_SETTINGS_ENV, backupHarness } from "./database-backup-fixture";
import { cleanup } from "./setup-fixture";

afterAll(cleanup);
const put = async (root: string, rel: string, value: string | Buffer) => {
  const path = join(root, rel);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, value);
};
async function tree(dir: string): Promise<string[]> {
  const files: string[] = [];
  for (const n of await readdir(dir)) {
    const p = join(dir, n);
    if ((await lstat(p)).isDirectory()) files.push(...await tree(p));
    else files.push(p);
  }
  return files;
}

test("Test-.env, Sicherungskopie, MCP-Konfiguration und Zustand: kein Marker im Ordner oder stdout/stderr", async () => {
  const h = await backupHarness();
  const marker = "test-env-marker-611-nicht-exportieren";
  await appendFile(h.ctx.envPath, `\nTEST_API_KEY=${marker}\n`);
  await put(h.ctx.root, "data/backups/env-alt", marker);
  await put(h.ctx.root, "config/mcp-servers.json", JSON.stringify({ token: marker }));
  await put(h.ctx.root, "config/profile.md", "Ein Testprofil");
  await put(h.ctx.root, "data/threads.json", JSON.stringify({ text: marker }));
  await put(h.ctx.root, "data/cli-token", marker);
  await put(h.ctx.root, "data/web-sessions.json", marker);
  await put(h.ctx.root, "data/launchd-backup/test.plist", marker);
  await put(h.ctx.root, "config/leer.lock", "Sperre");
  await put(h.ctx.root, "config/.google-tokens.json", '{"token":"anderes-anmeldetoken"}');
  for (const folder of ["jobs", "outbox", "uploads"]) await put(h.ctx.root, `data/${folder}/test.json`, marker);
  await put(h.ctx.root, `config/${marker}.json`, "{}");
  expect(await h.run()).toBe(0);
  const all = (await Promise.all((await tree(h.dir)).map(p => readFile(p, "utf8")))).join("\n") + h.out.join("\n") + h.err.join("\n");
  for (const secret of [marker, ...Object.values(h.env)]) expect(all).not.toContain(secret);
  const manifest = await readFile(join(h.dir, "sicherung.txt"), "utf8");
  expect(manifest).toContain("config/mcp-servers.json: enthält einen .env-Wert");
  expect(manifest).toContain("data/threads.json: enthält einen .env-Wert");
  const files = (await tree(join(h.dir, "lokal"))).map(p => p.slice(h.dir.length + 1));
  expect(files).toEqual(["lokal/config/profile.md"]);
});

test("realistische .env erhält Profil, JSON, Web-Gespräche, Pfade und Zeilenzahlen auch beim Fortsetzen", async () => {
  const h = await backupHarness({
    messages: [1, 2, 3, 4, 5].map(id => ({ id })),
    memory: [1, 2, 3].map(id => ({ id })),
  });
  const marker = "test-realistische-env-marker-611";
  await appendFile(h.ctx.envPath, "\n" + Object.entries(BACKUP_SETTINGS_ENV).map(([k, v]) => `${k}=${v}`).join("\n") + `\nTEST_API_KEY=${marker}\n`);
  const files = {
    "config/profile.md": renderProfile(BACKUP_SETTINGS_ENV),
    "config/tybo-3-5.json": JSON.stringify({ enabled: true, port: 3100, mode: "off", limit: 3, budget: 5 }),
    "data/web/conversations.json": JSON.stringify([{ title: "Gespräch mit Alex", active: true }]),
    "data/web/12345678-1234-4234-8234-123456789012.jsonl": JSON.stringify({ text: "Hallo Alex", complete: true }) + "\n",
  };
  for (const [rel, content] of Object.entries(files)) await put(h.ctx.root, rel, content);
  await put(h.ctx.root, "config/mcp-servers.json", JSON.stringify({ token: marker }));
  const target = "tybo-sicherungen-3-5";
  const dir = join(h.ctx.root, target, basename(h.dir));
  h.before(url => { if (url.pathname.endsWith("/messages") && url.searchParams.getAll("id").includes("gt.2")) throw new Error(marker); });
  expect(await h.run(["sichern", "--ziel", target])).toBe(1);
  expect(h.out).toContain(`Sichere nach ${dir} …`);
  expect(h.err.at(-1)).toContain(`tybo datenbank sichern --fortsetzen "${dir}"`);
  h.before(() => {});
  expect(await h.run(["sichern", "--fortsetzen", dir])).toBe(0);
  expect(h.out).toContain(`Sicherung fertig: ${dir}`);
  const manifest = await readFile(join(dir, "sicherung.txt"), "utf8");
  expect(manifest).toStartWith("tybo: Supabase-Export über REST\n");
  expect(manifest).toContain("tabellen/messages.jsonl: 5 Zeilen");
  expect(manifest).toContain("tabellen/memory.jsonl: 3 Zeilen");
  for (const [rel, content] of Object.entries(files)) {
    expect(await readFile(join(dir, "lokal", rel), "utf8")).toBe(content);
    expect(manifest).toContain(`  lokal/${rel}\n`);
  }
  expect(manifest).toContain("config/mcp-servers.json: enthält einen .env-Wert");
  const all = (await Promise.all((await tree(dir)).map(p => readFile(p, "utf8")))).join("\n") + h.out.join("\n") + h.err.join("\n");
  for (const secret of [marker, ...Object.values(h.env)]) expect(all).not.toContain(secret);
});

test("Geheimnisnamen schützen auch kurze und frühere Werte; lange unbekannte Werte samt JSON-Maskierung bleiben geschützt", async () => {
  const h = await backupHarness();
  const marker = 'marker-mit-"Zitat"-und-\\-611';
  await appendFile(h.ctx.envPath, `\nTEST_SECRET=kurz\nTEST_SECRET=3\nUNBEKANNT='${marker}'\n`);
  const filter = await backupFilter({ ctx: h.ctx, env: { ...h.env, WEB_PASSWORD: "off" } });
  for (const secret of ["kurz", "3", "off", marker, JSON.stringify(marker).slice(1, -1)]) {
    expect(filter.contains(secret)).toBe(true);
    expect(filter.redact(secret)).not.toContain(secret);
  }
});

test("lange Profilnamen und Zeitzonen sind keine Geheimnisse", async () => {
  const h = await backupHarness();
  const settings = { USER_NAME: "Alex aus dem Testprofil", USER_TIMEZONE: "America/Argentina/Buenos_Aires", BOT_NAME: "tybo aus dem Testprofil" };
  await appendFile(h.ctx.envPath, "\n" + Object.entries(settings).map(([k, v]) => `${k}=${v}`).join("\n"));
  const profile = renderProfile(settings);
  await put(h.ctx.root, "config/profile.md", profile);
  expect(await h.run()).toBe(0);
  expect(await readFile(join(h.dir, "lokal/config/profile.md"), "utf8")).toBe(profile);
  const filter = await backupFilter(h);
  for (const value of Object.values(settings)) expect(filter.redact(value)).toBe(value);
});

test("Positivliste und Web-Gespräche, nur vollständige JSONL-Zeilen; Rechte und Originale bleiben", async () => {
  const h = await backupHarness();
  for (const name of BACKUP_DATA_FILES) await put(h.ctx.root, `data/${name}`, '{"stand":"ok"}');
  const id = "12345678-1234-4234-8234-123456789012";
  await put(h.ctx.root, "data/web/conversations.json", "[]");
  const content = '{"text":"Gespräch"}\n{"text":';
  await put(h.ctx.root, `data/web/${id}.jsonl`, content);
  await put(h.ctx.root, "data/web/nicht-erlaubt.json", "{}");
  await put(h.ctx.root, "data/reminders.json.sqlite", "SQLite format 3\0");
  await put(h.ctx.root, "config/unbekannt.sqlite", "SQLite format 3\0");
  expect(await h.run()).toBe(0);
  const files = await tree(join(h.dir, "lokal"));
  expect(files.length).toBe(BACKUP_DATA_FILES.length + 2);
  for (const path of files) expect((await stat(path)).mode & 0o777).toBe(0o600);
  expect(await readFile(join(h.dir, "lokal/data/web", `${id}.jsonl`), "utf8")).toBe('{"text":"Gespräch"}\n');
  expect(await readFile(join(h.ctx.root, "data/web", `${id}.jsonl`), "utf8")).toBe(content);
});

test("Links, große Dateien und als JSON getarnte Binärdateien werden genannt und ausgelassen", async () => {
  const h = await backupHarness();
  await put(h.ctx.root, "extern.txt", "Nicht kopieren");
  await symlink(join(h.ctx.root, "extern.txt"), join(h.ctx.root, "config/link.txt"));
  await symlink(join(h.ctx.root, "config"), join(h.ctx.root, "config/rekursion"));
  await put(h.ctx.root, "config/gross.txt", Buffer.alloc(MAX_BACKUP_FILE_BYTES + 1, 65));
  await put(h.ctx.root, "config/binaer.json", "SQLite format 3\0");
  expect(await h.run()).toBe(0);
  const manifest = await readFile(join(h.dir, "sicherung.txt"), "utf8");
  expect(manifest).toContain("config/gross.txt: Größenlimit");
  expect(manifest).toContain("config/link.txt: Verknüpfung");
  expect(manifest).toContain("config/binaer.json: keine UTF-8-Textdatei");
  expect(await tree(join(h.dir, "lokal"))).toEqual([]);
});

test("Bilder erst nach assets, eigener Bucket, signierte Links nie gespeichert, doppelte Pfade nur einmal", async () => {
  const h = await backupHarness({ assets: [{ id: "a", storage_path: "bilder/test bild.jpg" }, { id: "b", storage_path: "bilder/test bild.jpg" }] });
  (h.env as Record<string, string>).SUPABASE_ASSETS_BUCKET = "eigener-testbucket";
  expect(await h.run()).toBe(0);
  const requests = h.calls.filter(c => c.url.pathname.startsWith("/storage/"));
  expect(requests).toHaveLength(2);
  expect(requests[0].url.pathname).toBe("/storage/v1/object/sign/eigener-testbucket/bilder/test%20bild.jpg");
  expect(requests[0].request?.method).toBe("POST");
  expect(requests[1].request?.headers).toBeUndefined();
  expect(requests[1].request?.redirect).toBe("manual");
  const lastAssets = h.calls.findLastIndex(c => c.url.pathname === "/rest/v1/assets");
  expect(h.calls.indexOf(requests[0])).toBeGreaterThan(lastAssets);
  expect(await readFile(join(h.dir, "bilder/bilder/test bild.jpg"), "utf8")).toBe("Bild-Attrappe");
  const contents = (await Promise.all((await tree(h.dir)).map(p => readFile(p, "utf8")))).join("\n") + h.out.join("\n") + h.err.join("\n");
  expect(contents).not.toContain("signierter-testlink-611");
});

test("404 beim Signieren oder Download wird als fehlend vermerkt; andere Fehler brechen ab", async () => {
  for (const stage of ["sign", "download"]) {
    const h = await backupHarness({ assets: [{ id: "a", storage_path: "fehlt.jpg" }] });
    const fetch = h.ctx.fetch;
    h.ctx.fetch = async (url, req) => {
      if (url.includes("/storage/") && ((req?.method === "POST") === (stage === "sign"))) return new Response("nicht da", { status: 404 });
      return fetch(url, req);
    };
    expect(await h.run()).toBe(0);
    expect(await readFile(join(h.dir, "sicherung.txt"), "utf8")).toContain("Fehlend (404): fehlt.jpg");
  }
  const h = await backupHarness({ assets: [{ id: "a", storage_path: "fehler.jpg" }] });
  const fetch = h.ctx.fetch;
  h.ctx.fetch = (url, req) => url.includes("/storage/") ? Promise.resolve(new Response("geheime Fehlermeldung", { status: 500 })) : fetch(url, req);
  expect(await h.run()).toBe(1);
  expect(await stat(join(h.dir, "sicherung.txt")).then(() => true, () => false)).toBe(false);
  expect(h.err.join("\n")).not.toContain("geheime Fehlermeldung");
  h.ctx.fetch = fetch;
  expect(await h.run(["sichern", "--fortsetzen", h.dir])).toBe(0);
});

test("unsichere Storage-Pfade werden vor jedem Download abgelehnt", async () => {
  for (const path of ["../ausbruch", "/tmp/ausbruch", "x/../../ausbruch", "x/../ausbruch", "C:\\ausbruch", "x\\..\\ausbruch", "x//y", "./x", "x/\0y"]) {
    expect(safeStoragePath(path)).toBe(false);
    const h = await backupHarness({ assets: [{ id: "a", storage_path: path }] });
    expect(await h.run()).toBe(1);
    expect(h.calls.some(c => c.url.pathname.startsWith("/storage/"))).toBe(false);
    expect(await stat(join(h.dir, "sicherung.txt")).then(() => true, () => false)).toBe(false);
  }
});

test("fremde signierte URL erhält weder Schlüssel noch einen Download", async () => {
  const h = await backupHarness({ assets: [{ id: "a", storage_path: "bild.jpg" }] });
  const fetch = h.ctx.fetch;
  h.ctx.fetch = (url, req) => url.includes("/storage/") ? Promise.resolve(Response.json({ signedURL: "https://fremd.example/bild?token=privater-testlink" })) : fetch(url, req);
  expect(await h.run()).toBe(1);
  expect(h.err.join("\n")).not.toContain("privater-testlink");
  expect(h.calls.every(c => c.url.origin === h.env.SUPABASE_URL)).toBe(true);
});

test("Bildstream wird vollständig geschrieben, ein Streamfehler hinterlässt keinen vollständigen Stand", async () => {
  const h = await backupHarness({ assets: [{ id: "a", storage_path: "bild.jpg" }] });
  const fetch = h.ctx.fetch;
  let fail = true;
  h.ctx.fetch = async (url, req) => {
    if (url.includes("/storage/") && req?.method !== "POST") {
      let part = 0;
      return new Response(new ReadableStream({ pull(controller) {
        if (part === 1 && fail) { controller.error(new Error("privater Testfehler")); return; }
        if (part === 2) { controller.close(); return; }
        controller.enqueue(new Uint8Array([++part, 0, 255]));
      } }));
    }
    return fetch(url, req);
  };
  expect(await h.run()).toBe(1);
  expect(h.err.join("\n")).not.toContain("privater Testfehler");
  expect(await stat(join(h.dir, "sicherung.txt")).then(() => true, () => false)).toBe(false);
  fail = false;
  expect(await h.run(["sichern", "--fortsetzen", h.dir])).toBe(0);
  expect(await readFile(join(h.dir, "bilder/bild.jpg"))).toEqual(Buffer.from([1, 0, 255, 2, 0, 255]));
});
