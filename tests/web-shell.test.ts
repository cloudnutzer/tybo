import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

const publicDir = resolve(import.meta.dir, "../src/web/public");
const source = await readFile(resolve(publicDir, "shell.js"), "utf8");
const isIosShell = new Function(source + "\nreturn isIosShell;")() as (win: unknown) => boolean;

test("nur das genaue Attribut erkennt die Hülle, Änderungen werden frisch gelesen", () => {
  let shell: string | null = null;
  const win = {
    navigator: { userAgent: "iPhone tyboiOS/1.0", standalone: true },
    document: { documentElement: { getAttribute: (name: string) => name === "data-tybo-shell" ? shell : null } },
  };
  for (const [value, expected] of [[null, false], ["ios", true], ["IOS", false], ["android", false], ["ios", true], [null, false]] as const) {
    shell = value;
    expect(isIosShell(win)).toBe(expected);
  }
});

test("fehlendes Dokument, null und werfende Zugriffe brechen keine Seite ab", () => {
  for (const win of [undefined, null, {}, { document: {} }, { document: { documentElement: null } },
    { get document() { throw new Error("gesperrt"); } },
    { document: { documentElement: { getAttribute() { throw new Error("gesperrt"); } } } }]) {
    expect(isIosShell(win)).toBe(false);
  }
});

test("beide Seiten laden die Erkennung synchron vor ihren Verbrauchern", async () => {
  for (const file of ["index.html", "login.html"]) {
    const html = await readFile(resolve(publicDir, file), "utf8");
    const at = html.search(/<script src="\/shell\.js(\?v=\{\{ui\.version\}\})?"><\/script>/);
    expect(at).toBeGreaterThan(0);
    expect(at).toBeLessThan(html.indexOf("</head>"));
    for (const consumer of ["push.js", "call.js", "app.js", "login.js"]) {
      if (html.includes(`/${consumer}`)) expect(at).toBeLessThan(html.indexOf(`/${consumer}`));
    }
  }
});

test("Login registriert den Worker nur ohne Hülle und im sicheren Kontext", async () => {
  const login = await readFile(resolve(publicDir, "login.js"), "utf8");
  for (const shell of [false, true]) for (const secure of [false, true]) {
    const calls: unknown[][] = [];
    const document = {
      documentElement: { getAttribute: () => shell ? "ios" : null },
      getElementById: () => ({ addEventListener() {} }),
    };
    const win = {
      document, isSecureContext: secure,
      navigator: { serviceWorker: { register: (...args: unknown[]) => { calls.push(args); return Promise.resolve(); } } },
    };
    new Function("window", "document", source + "\n" + login)(win, document);
    expect(calls).toEqual(!shell && secure ? [["/sw.js", { scope: "/", updateViaCache: "none" }]] : []);
  }
});
