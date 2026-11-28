/** Issue #570: keine Empfehlung für einen eigenen Reverse-Proxy vor der WebUI. */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (file: string) => readFileSync(join(import.meta.dir, "..", file), "utf8");
const REMOTE = read("docs/webui/fernzugang.md");
const HEADING = "## Eigener Reverse-Proxy: nicht unterstützt";
const LINK = "webui/fernzugang.md#eigener-reverse-proxy-nicht-unterstützt";

/** Abschnitt bis zur nächsten Überschrift gleicher oder höherer Ebene. */
function section(doc: string, heading: string): string {
  const start = doc.indexOf(`\n${heading}\n`);
  expect(start).toBeGreaterThanOrEqual(0);
  const rest = doc.slice(start + heading.length + 2);
  const level = heading.match(/^#+/)![0].length;
  const end = rest.search(new RegExp(`\n#{1,${level}} `));
  return end < 0 ? rest : rest.slice(0, end);
}

describe("Eigener Reverse-Proxy: Dokumentation", () => {
  test("eigener Abschnitt mit zwei unterstützten Wegen, Prüfungen und Warnung vor Umschreiben", () => {
    const text = section(REMOTE, HEADING).replace(/\s+/g, " ");
    for (const term of [
      "nicht unterstützt", "Tailscale Serve", "Cloudflare Tunnel mit Cloudflare Access",
      "Host-Prüfung", "Origin-Prüfung", "421 Misdirected Request", "403 Fremder Origin",
      "WEB_ALLOWED_HOSTS", "WEB_PUBLIC_ORIGIN", "CF-Connecting-IP",
      "Host und Origin nicht im Proxy umschreiben", "Loopback-Verbindung",
      "Weiterleitungs-Kopfzeilen", "Terminal-Schlüssel", "Demomodus", "Login-Bremse",
      "Cookie ohne `Secure`", "Sperre für Schlüsseländerungen", "WEB_ALLOW_KEY_EDIT",
    ]) {
      expect(text).toContain(term);
    }
    expect(REMOTE).toContain("**Telefonhörer (WebSocket):**");
  });

  const guides = [
    ["fernzugang.md", REMOTE],
    ["sprechen.md, Telefonhörer", section(read("docs/sprechen.md"), "## Telefonhörer")],
    ["troubleshooting.md, Telefonhörer", section(read("docs/troubleshooting.md"), "### Telefonhörer")],
  ];
  for (const [name, text] of guides) {
    test(`${name}: Warnung vorhanden, bisherige Proxy-Empfehlungen entfernt`, () => {
      const normalized = text.replace(/\s+/g, " ");
      expect(normalized).toContain("nicht unterstützt");
      expect(normalized).not.toMatch(/hinter einem eigenen Proxy muss|Ein Proxy oder Tunnel muss|Ein eigener Reverse.Proxy[^.]*muss/i);
      expect(normalized).not.toContain("Verbindung bricht ab, besonders hinter einem eigenen Proxy");
    });
  }

  test("Telefonhörer-Anleitungen verweisen auf den vorhandenen Warnabschnitt", () => {
    for (const [, text] of guides.slice(1)) expect(text).toContain(`](${LINK})`);
    // Der Link-Anker gehört zur oben geprüften Überschrift, inklusive Umlaut.
    expect(HEADING.slice(3).toLowerCase().replace(":", "").replaceAll(" ", "-")).toBe(LINK.split("#")[1]);
  });

  test("Fehlersuche nennt 421 und 403 als Symptome des nicht unterstützten Zugangs", () => {
    const text = section(read("docs/troubleshooting.md"), "### Telefonhörer");
    expect(text).toMatch(/^\| `Misdirected Request` \(421\) oder `Fremder Origin` \(403\) hinter eigenem Proxy \| .*nicht unterstützt.*Host und Origin nicht umschreiben/m);
  });
});
