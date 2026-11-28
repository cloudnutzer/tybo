/** Issue #585: beide Update-Wege mit echtem Git, ausschließlich in Temp-Ordnern. */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const SCRIPT = resolve(import.meta.dir, "..", "install.sh");
const GIT = Bun.which("git")!;
const SHELLS = ["/bin/sh", ...(existsSync("/bin/dash") ? ["/bin/dash"] : [])];
const MCP = "config/mcp-servers.json";
const MESSAGE = "tybo: config/mcp-servers.json enthält eigene Einträge. Sie bleibt erhalten und gehört ab jetzt dir.";
const ORIGINAL = '{"servers":{"firecrawl":{"type":"http","url":"https://example.invalid/mcp"}}}\n';
const OWN = Buffer.from('{\r\n  "servers": {"bücher": {"command": "bun", "args": ["eigener-server.ts"]}}\r\n}');
const AUTHOR = { GIT_AUTHOR_NAME: "tybo", GIT_AUTHOR_EMAIL: "noreply@tybo.ai", GIT_COMMITTER_NAME: "tybo", GIT_COMMITTER_EMAIL: "noreply@tybo.ai" };
type Mode = "update" | "rebuild";
let root: string;
let counter = 0;
beforeAll(() => { root = realpathSync(mkdtempSync(join(tmpdir(), "tybo-585 install-"))); });
afterAll(() => rmSync(root, { recursive: true, force: true }));

interface Fixture {
  dir: string; home: string; bare: string; seed: string; clone: string;
  env: Record<string, string>; oldHead: string; newHead: string;
}
const quote = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;
function git(f: Pick<Fixture, "env">, cwd: string, ...args: string[]): string {
  const r = Bun.spawnSync([GIT, ...args], { cwd, env: { ...f.env, ...AUTHOR }, stdout: "pipe", stderr: "pipe" });
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString()}`);
  return r.stdout.toString().trimEnd();
}
function file(base: string, name: string, content: string | Buffer): void {
  const path = join(base, name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}
function program(base: string, name: string, body: string): void {
  file(base, name, `#!/bin/sh\n${body}\n`);
  chmodSync(join(base, name), 0o755);
}

function fixture(mode: Mode, options: { keepTracked?: boolean; noIgnore?: boolean; collision?: boolean } = {}): Fixture {
  const dir = join(root, `fall-${++counter}`), home = join(dir, "home"), bin = join(dir, "bin");
  mkdirSync(home, { recursive: true });
  program(bin, "bun", 'printf "%s\\n" "$*" >>"$BUN_LOG"\n[ "$1" != --version ] || echo 1.3.10\nexit 0');
  // Alle Git-Operationen sind echt. Nur der ausdrücklich gewählte Fehler wird simuliert.
  program(bin, "git", `printf '%s\\n' "$3" >>"$GIT_LOG"
if [ -n "\${FAIL_GIT_OP:-}" ] && [ "$3" = "$FAIL_GIT_OP" ]; then
  cp "$2/${MCP}" "$FAILED_CONTENT"
  exit 1
fi
exec ${quote(GIT)} "$@"`);
  const env = { PATH: [bin, dirname(GIT), "/usr/bin", "/bin"].join(":"), HOME: home, TMPDIR: dir,
    GIT_CONFIG_NOSYSTEM: "1", BUN_LOG: join(dir, "bun.log"), GIT_LOG: join(dir, "git.log"), FAILED_CONTENT: join(dir, "beim-fehler") };
  const f: Fixture = { dir, home, env, bare: join(dir, "public.git"), seed: join(dir, "seed"),
    clone: join(home, "tybo '$(kein-befehl)' [a]"), oldHead: "", newHead: "" };
  git(f, dir, "init", "-q", "--bare", "-b", "master", f.bare);
  git(f, dir, "init", "-q", "-b", "master", f.seed);
  file(f.seed, ".gitignore", ".env\ndata/\nmodels/\n");
  file(f.seed, "README.md", "alter Stand\n");
  file(f.seed, "config/mcp-servers.example.json", "{}\n");
  file(f.seed, MCP, ORIGINAL);
  git(f, f.seed, "add", "-A");
  git(f, f.seed, "commit", "-qm", "alter veröffentlichter Stand");
  git(f, f.seed, "tag", "v2.15.0");
  git(f, f.seed, "remote", "add", "origin", f.bare);
  git(f, f.seed, "push", "-q", "origin", "master", "v2.15.0");
  git(f, home, "clone", "-q", f.bare, f.clone);
  f.oldHead = git(f, f.clone, "rev-parse", "HEAD");
  if (mode === "rebuild") git(f, f.seed, "checkout", "-q", "--orphan", "neu");
  // Im neuen Orphan-Zweig gelten alle alten Dateien zunächst als vorgemerkt.
  if (!options.keepTracked) git(f, f.seed, "rm", "-q", "-f", MCP);
  if (!options.noIgnore) file(f.seed, ".gitignore", `.env\ndata/\nmodels/\n${MCP}\n`);
  file(f.seed, "README.md", "neuer Stand\n");
  if (options.collision) file(f.seed, "models/eigene-datei", "neuer Inhalt\n");
  git(f, f.seed, "add", "-A", "-f");
  git(f, f.seed, "commit", "-qm", "neuer Stand mit eigenen MCP-Einstellungen");
  git(f, f.seed, "push", "-q", `--force-with-lease=master:${f.oldHead}`, "origin", "HEAD:master");
  f.newHead = git(f, f.seed, "rev-parse", "HEAD");
  return f;
}
const status = (f: Fixture) => git(f, f.clone, "status", "--porcelain", "--untracked-files=all");
const head = (f: Fixture) => git(f, f.clone, "rev-parse", "HEAD");
const content = (f: Fixture) => readFileSync(join(f.clone, MCP));
const operations = (f: Fixture) => readFileSync(f.env.GIT_LOG, "utf8").split("\n");
const backups = (f: Fixture) => readdirSync(f.dir).filter(name => name.startsWith("tybo-mcp-umstieg."));
async function install(f: Fixture, shell: string, extra: Record<string, string> = {}) {
  const p = Bun.spawn([shell, SCRIPT, "--no-setup"], { cwd: f.home,
    env: { ...f.env, TYBO_REPO_URL: f.bare, TYBO_DIR: f.clone, TYBO_TTY: join(f.dir, "kein-terminal"), ...extra },
    stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const [exit, stdout, stderr] = await Promise.all([p.exited, new Response(p.stdout).text(), new Response(p.stderr).text()]);
  return { exit, stdout, stderr };
}

for (const shell of SHELLS) for (const mode of ["update", "rebuild"] as const) {
  describe(`MCP-Umstieg: ${mode} unter ${shell}`, () => {
    test("eigene Datei bleibt bytegleich, Update läuft durch, sauberer Status, zweiter Lauf ohne Meldung", async () => {
      const f = fixture(mode);
      file(f.clone, MCP, OWN);
      chmodSync(join(f.clone, MCP), 0o600);
      expect(status(f)).toBe(` M ${MCP}`);
      const r = await install(f, shell);
      expect(r.exit, r.stderr).toBe(0);
      expect(r.stdout.split("\n").filter(line => line === MESSAGE)).toHaveLength(1);
      expect(head(f)).toBe(f.newHead);
      expect(content(f)).toEqual(OWN);
      expect(statSync(join(f.clone, MCP)).mode & 0o777).toBe(0o600);
      expect(status(f)).toBe("");
      expect(git(f, f.clone, "ls-files", MCP)).toBe("");
      expect(readFileSync(f.env.BUN_LOG, "utf8")).toContain("install --frozen-lockfile\nlink\n");
      expect(backups(f)).toEqual([]);
      const again = await install(f, shell);
      expect(again.exit).toBe(0);
      expect(again.stdout).not.toContain(MESSAGE);
      expect(content(f)).toEqual(OWN);
      expect(status(f)).toBe("");
    });

    test("unveränderte mitgelieferte Datei verschwindet ohne Umstiegsmeldung", async () => {
      const f = fixture(mode);
      const r = await install(f, shell);
      expect(r.exit).toBe(0);
      expect(r.stdout).not.toContain(MESSAGE);
      expect(existsSync(join(f.clone, MCP))).toBe(false);
      expect(head(f)).toBe(f.newHead);
      expect(status(f)).toBe("");
    });

    test.each(["weitere Änderung", "M ", "MM", " D", "D ", "MD", "Link"])("Abbruch ohne Eingriff: %s", async kind => {
      const f = fixture(mode);
      file(f.clone, MCP, OWN);
      if (["M ", "MM", "MD"].includes(kind)) git(f, f.clone, "add", MCP);
      if (kind === "MM") file(f.clone, MCP, Buffer.concat([OWN, Buffer.from("\n")]));
      if ([" D", "D ", "MD", "Link"].includes(kind)) rmSync(join(f.clone, MCP));
      if (kind === "D ") git(f, f.clone, "add", MCP);
      if (kind === "Link") symlinkSync("mcp-servers.example.json", join(f.clone, MCP));
      if (kind === "weitere Änderung") file(f.clone, "README.md", "eigene Änderung\n");
      const before = status(f), index = git(f, f.clone, "ls-files", "--stage");
      const beforeContent = existsSync(join(f.clone, MCP)) ? content(f) : undefined;
      const r = await install(f, shell);
      expect(r.exit).toBe(1);
      expect(r.stderr).toContain("lokale Änderungen in");
      expect(r.stdout).not.toContain(MESSAGE);
      expect(head(f)).toBe(f.oldHead);
      expect(status(f)).toBe(before);
      expect(git(f, f.clone, "ls-files", "--stage")).toBe(index);
      if (beforeContent) expect(content(f)).toEqual(beforeContent);
      else expect(existsSync(join(f.clone, MCP))).toBe(false);
      expect(operations(f)).not.toContain("fetch");
      expect(operations(f)).not.toContain("restore");
      expect(existsSync(f.env.BUN_LOG)).toBe(false);
      expect(backups(f)).toEqual([]);
    });

    test.each(["fetch", "eigener Commit"])("vor der Sicherung gescheitert: %s", async reason => {
      const f = fixture(mode);
      if (reason === "eigener Commit") {
        file(f.clone, "README.md", "eigener Stand\n");
        git(f, f.clone, "add", "README.md");
        git(f, f.clone, "commit", "-qm", "eigener Commit");
      }
      const before = head(f);
      file(f.clone, MCP, OWN);
      const r = await install(f, shell, reason === "fetch" ? { FAIL_GIT_OP: "fetch" } : {});
      expect(r.exit).toBe(1);
      expect(r.stderr).toContain(reason === "fetch" ? "git fetch fehlgeschlagen" : "eigene Commits");
      expect(content(f)).toEqual(OWN);
      expect(head(f)).toBe(before);
      expect(status(f)).toBe(` M ${MCP}`);
      expect(operations(f)).not.toContain("restore");
      expect(backups(f)).toEqual([]);
    });

    test("fehlgeschlagenes Auspacken legt die Nutzerfassung zurück", async () => {
      const f = fixture(mode);
      file(f.clone, MCP, OWN);
      const failedOp = mode === "update" ? "pull" : "read-tree";
      const r = await install(f, shell, { FAIL_GIT_OP: failedOp });
      expect(r.exit).toBe(1);
      // Beim Git-Aufruf lag wirklich der saubere alte Stand bereit.
      expect(readFileSync(f.env.FAILED_CONTENT, "utf8")).toBe(ORIGINAL);
      expect(content(f)).toEqual(OWN);
      expect(head(f)).toBe(f.oldHead);
      expect(status(f)).toBe(` M ${MCP}`);
      expect(backups(f)).toEqual([]);
      expect(r.stdout).not.toContain(MESSAGE);
    });

    test.each(["weiter versioniert", "nicht ignoriert"])("Ausnahme gilt nur für den vorgesehenen Umstieg: %s", async kind => {
      const f = fixture(mode, { keepTracked: kind === "weiter versioniert", noIgnore: kind === "nicht ignoriert" });
      file(f.clone, MCP, OWN);
      const r = await install(f, shell);
      expect(r.exit).toBe(1);
      expect(r.stderr).toContain("lokale Änderungen in");
      expect(content(f)).toEqual(OWN);
      expect(head(f)).toBe(f.oldHead);
      expect(operations(f)).not.toContain("restore");
    });
  });
}

for (const shell of SHELLS) test(`Neuaufbau mit Kollision verändert auch die MCP-Datei nicht (${shell})`, async () => {
  const f = fixture("rebuild", { collision: true });
  file(f.clone, MCP, OWN);
  file(f.clone, "models/eigene-datei", "eigene Daten\n");
  const r = await install(f, shell);
  expect(r.exit).toBe(1);
  expect(r.stderr).toContain("würde Dateien in");
  expect(content(f)).toEqual(OWN);
  expect(head(f)).toBe(f.oldHead);
  expect(readFileSync(join(f.clone, "models/eigene-datei"), "utf8")).toBe("eigene Daten\n");
  expect(operations(f)).not.toContain("restore");
  expect(backups(f)).toEqual([]);
});
