import { copyFile, cp, mkdir, mkdtemp, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { WebConfig } from "../src/web/config";

export const REVIEW_PASSWORD = crypto.randomUUID();
export const REVIEW_ORIGIN = "https://review.example";
export const reviewConfig = (extra: Partial<WebConfig> = {}): WebConfig => ({
  host: "127.0.0.1", port: 0, password: REVIEW_PASSWORD, allowedHosts: [], publicOrigin: REVIEW_ORIGIN, ...extra,
});
export const tunnelHeaders = (extra: Record<string, string> = {}) => ({
  host: "review.example", origin: REVIEW_ORIGIN, "cf-connecting-ip": "203.0.113.18", ...extra,
});

export async function waitForReview(check: () => Promise<boolean>): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    if (await check()) return;
    await Bun.sleep(10);
  }
  throw new Error("Prüf-Server hat den erwarteten Zustand nicht erreicht");
}

/** Eigener Projektstamm ohne .env, data und Bot; nur Abhängigkeiten sind verlinkt. */
export async function reviewProject() {
  const root = await mkdtemp(join(tmpdir(), "tybo-review-test-"));
  const project = join(root, "project");
  const cwd = join(root, "cwd");
  const temp = join(root, "tmp");
  await mkdir(join(project, "scripts"), { recursive: true });
  await mkdir(cwd);
  await mkdir(temp);
  const source = resolve(import.meta.dir, "..");
  await copyFile(join(source, "scripts/web-review.ts"), join(project, "scripts/web-review.ts"));
  await cp(join(source, "src/web"), join(project, "src/web"), { recursive: true });
  for (const file of ["src/brand.ts", "src/agents/names.ts", "src/agents/token-names.ts", "src/lib/tag-protocol.ts"]) {
    await mkdir(join(project, file, ".."), { recursive: true });
    await copyFile(join(source, file), join(project, file));
  }
  await symlink(join(source, "node_modules"), join(project, "node_modules"));
  const env = { PATH: process.env.PATH ?? "", HOME: root, TMPDIR: temp, WEB_PASSWORD: REVIEW_PASSWORD, WEB_PUBLIC_ORIGIN: REVIEW_ORIGIN };
  return { root, project, cwd, temp, env, script: join(project, "scripts/web-review.ts") };
}

/** Nur der eigene Unterprozess wird beendet, und sein Ende wird immer abgewartet. */
export async function startReviewProcess(p: Awaited<ReturnType<typeof reviewProject>>) {
  const probe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response(null, { status: 404 }) });
  const port = probe.port!;
  await probe.stop(true);
  const child = Bun.spawn([process.execPath, "--no-env-file", p.script], {
    cwd: p.cwd, env: { ...p.env, WEB_PORT: String(port) }, stdin: "ignore", stdout: "pipe", stderr: "pipe",
  });
  const stdout = new Response(child.stdout).text();
  const stderr = new Response(child.stderr).text();
  const url = `http://127.0.0.1:${port}`;
  const stop = async (signal: "SIGTERM" | "SIGKILL" = "SIGTERM") => {
    if (child.exitCode === null) child.kill(signal);
    const timeout = setTimeout(() => { if (child.exitCode === null) child.kill("SIGKILL"); }, 5_000);
    try {
      const code = await child.exited;
      return { code, log: await stdout + await stderr };
    } finally { clearTimeout(timeout); }
  };
  try {
    await waitForReview(async () => {
      if (child.exitCode !== null) throw new Error("Prüf-Einstieg vor Bereitschaft beendet");
      try { return (await fetch(url + "/login")).status === 200; }
      catch { return false; }
    });
  } catch (error) { await stop(); throw error; }
  return { url, stop };
}
