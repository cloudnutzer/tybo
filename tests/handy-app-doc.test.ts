/**
 * Anleitung „tybo als App auf dem Handy" (Issue #229): die Datei gibt es,
 * README.md, docs/einrichtung.md, docs/webui/README.md und
 * docs/webui/fernzugang.md verlinken sie, ihre relativen Links führen zu
 * vorhandenen Dateien, und sie nennt die Grenzen. Issue #603: Der Ablauf
 * bei Verlust trennt Sitzungen, Push und Telegram vom Schlüsseltausch.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { Lexer } from "marked";

const ROOT = resolve(import.meta.dir, "..");
const GUIDE = "docs/handy-app.md";
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
const LOSS_HEADING = "## Handy verloren oder Zugang in fremden Händen";
const LOCKED_HEADING = "### Gesperrtes Handy verloren, kein Hinweis auf fremde Nutzung";
const ACCESS_HEADING = "### Jemand hat tybo bedient oder Fremdzugriff ist möglich";

function section(text: string, heading: string): string {
  const start = text.indexOf(`\n${heading}\n`);
  expect({ heading, found: start >= 0 }).toEqual({ heading, found: true });
  const body = text.slice(start + heading.length + 2);
  const depth = heading.indexOf(" ");
  const end = body.search(new RegExp(`^#{1,${depth}} `, "m"));
  return end < 0 ? body : body.slice(0, end);
}

/** Auch nach Tabellen und Unterlisten muss Markdown eine durchgehende Schrittfolge ergeben. */
function steps(text: string): string[] {
  const lists = Lexer.lex(text).filter(token => token.type === "list");
  expect(lists).toHaveLength(1);
  expect(lists[0].ordered).toBe(true);
  expect(lists[0].start).toBe(1);
  return lists[0].items.map(item => item.text.replace(/\s+/g, " ").trim());
}

/** Anker der hier verlinkten Überschriften wie bei GitHub, Umlaute bleiben erhalten. */
function headingAnchors(markdown: string): string[] {
  return Lexer.lex(markdown)
    .filter(token => token.type === "heading")
    .map(token => token.text.toLowerCase().replace(/[^\p{L}\p{N}\p{M}_\s-]/gu, "").replace(/\s/g, "-"));
}

function expectValidAnchor(from: string, href: string): void {
  const [file, anchor] = href.split("#");
  const target = file ? resolve(ROOT, dirname(from), file) : resolve(ROOT, from);
  expect({ from, href, exists: existsSync(target) }).toEqual({ from, href, exists: true });
  expect({ from, href, found: headingAnchors(readFileSync(target, "utf8")).includes(decodeURIComponent(anchor)) })
    .toEqual({ from, href, found: true });
}

/** Relative Markdown-Links einer Datei, ohne Anker */
function relativeLinks(path: string): string[] {
  return [...read(path).matchAll(/\]\(([^)\s]+)\)/g)]
    .map(m => m[1])
    .filter(href => !/^[a-z]+:/i.test(href) && !href.startsWith("#"))
    .map(href => href.split("#")[0]);
}

describe("docs/handy-app.md", () => {
  test("existiert mit Titel und Abschnitten für iPhone, Android, Benachrichtigungen, Kanäle und Grenzen", () => {
    const text = read(GUIDE);
    expect(text.startsWith("# tybo als App auf dem Handy\n")).toBe(true);
    for (const heading of ["## Voraussetzung: eine HTTPS-Adresse", "## iPhone und iPad", "## Android", "### Aus anderen Apps an tybo teilen (nur Android)", "## Benachrichtigungen", "## Nur Web-App, nur Telegram oder beides", "## Grenzen"]) {
      expect({ heading, found: text.includes(`\n${heading}\n`) }).toEqual({ heading, found: true });
    }
  });

  test("nennt Voraussetzungen und Grenzen", () => {
    const text = read(GUIDE);
    for (const needle of [
      "WEB_PUBLIC_ORIGIN",
      "Session duration",
      "iOS 16.4",
      "Zum Home-Bildschirm",
      "App installieren",
      "Kein Teilen-Ziel auf dem iPhone",
      "Keine Offline-Nutzung",
      "http://<IP>:3100",
      "Anmeldung läuft ab",
      "Benachrichtigungen brauchen den Rechner",
      "Anderes Gespräch",
      "Foto aufnehmen",
    ]) {
      expect({ needle, found: text.includes(needle) }).toEqual({ needle, found: true });
    }
    // Keine feste Adresse (Issue #231): drei Wege über tybo setup zugang, keine app.tybo.ai
    for (const needle of ["tybo setup zugang", "Tailscale", "Cloudflare Tunnel mit eigener Domain", "Nur auf diesem Rechner"]) {
      expect({ needle, found: text.includes(needle) }).toEqual({ needle, found: true });
    }
    expect(text).not.toContain("app.tybo.ai");
    expect(text).not.toContain("—");
  });

  test("README, Einrichtung, WebUI-README und Fernzugang verlinken die Anleitung", () => {
    const linking: [string, string][] = [
      ["README.md", "docs/handy-app.md"],
      ["docs/einrichtung.md", "handy-app.md"],
      ["docs/webui/README.md", "../handy-app.md"],
      ["docs/webui/fernzugang.md", "../handy-app.md"],
    ];
    for (const [file, href] of linking) {
      expect({ file, linked: relativeLinks(file).includes(href) }).toEqual({ file, linked: true });
      expect(resolve(ROOT, dirname(file), href)).toBe(join(ROOT, GUIDE));
    }
    expect(read("README.md")).toContain("\n## tybo on your phone\n");
  });

  test("alle relativen Links der Anleitung führen zu vorhandenen Dateien", () => {
    const links = relativeLinks(GUIDE);
    expect(links.length).toBeGreaterThan(0);
    for (const href of links) {
      expect({ href, exists: existsSync(resolve(ROOT, dirname(GUIDE), href)) }).toEqual({ href, exists: true });
    }
  });
});

describe("Handy verloren (Issue #603)", () => {
  const guide = read(GUIDE);
  const recovery = section(guide, LOSS_HEADING);
  const locked = section(recovery, LOCKED_HEADING);
  const access = section(recovery, ACCESS_HEADING);

  test("eigener Abschnitt mit allen Zugangswegen und vorsichtiger Fallunterscheidung", () => {
    for (const term of ["tybo web abmelden", "WEB_PASSWORD", "Benachrichtigungen", "Tailscale", "Cloudflare Access", "BotFather", "tybo pruefen"]) {
      expect({ term, found: recovery.includes(term) }).toEqual({ term, found: true });
    }
    expect(recovery).toContain("Im Zweifel gilt dieser zweite Fall");
    expect(locked).toContain("musst du tybo nicht anhalten");
    expect(access.replace(/\s+/g, " ")).toContain("nur aus einem eigenen Terminal, nie aus einer Antwort des Bots heraus und nie als Auftrag an tybo");
  });

  test("kurzer Weg: WebUI, Push, Fernzugang und Telegram als eigene Schritte in dieser Reihenfolge", () => {
    const list = steps(locked);
    expect(list).toHaveLength(4);
    for (const [index, term] of ["tybo web abmelden", "Push-Abo", "Zugang von unterwegs", "Telegram-Sitzung"].entries()) {
      expect(list[index]).toContain(term);
    }
    expect(list[0]).toContain("Einstellungen → Status → Angemeldete Geräte → Alle Geräte abmelden");
    expect(list[1]).toContain("Einstellungen → Benachrichtigungen → Andere Geräte");
    expect(list[1]).toContain("Abmeldung beendet Push-Abos nicht");
    expect(list[1]).toContain("Inhalt zeigen");
    expect(list[3]).toContain("anderen, bereits angemeldeten Gerät");
    expect(list[3]).toContain("Sitzung beenden");
    expect(list[3]).toContain("Nutzer-ID");
    expect(list[3]).toContain("Ein neues Bot-Token sperrt das Handy nicht aus");
  });

  test("Fernzugang nennt belegte Menüs und schützt vor erneuter Anmeldung", () => {
    const remote = steps(locked)[2];
    for (const term of ["Machines", "Remove machine", "Zero Trust → Team & Resources → Users", "Action → Revoke", "Mail-Postfach", "neuen Einmal-Code", "WebUI-Passwort als Hürde"]) {
      expect(remote).toContain(term);
    }
    expect(remote).toContain("https://tailscale.com/docs/features/access-control/device-management/how-to/remove");
    expect(remote).toContain("https://developers.cloudflare.com/cloudflare-one/access-controls/access-settings/session-management/#per-user");
  });

  test("Fremdzugriff: anhalten, Sitzungen und Push sperren, Zugänge sperren, Schlüssel tauschen, starten und prüfen", () => {
    const list = steps(access);
    expect(list).toHaveLength(6);
    for (const [index, term] of ["tybo anhalten", "tybo web abmelden", "Push-Abos", "Fernzugang und Telegram sperren", "/revoke", "tybo pruefen"].entries()) {
      expect(list[index]).toContain(term);
    }
    for (const command of [
      "launchctl unload ~/Library/LaunchAgents/ai.tybo.telegram-relay.plist",
      "systemctl --user stop tybo-telegram-relay",
      "pm2 stop tybo-telegram-relay",
    ]) expect(list[0]).toContain(command);
    expect(list[0]).toContain("KeepAlive");
    expect(list[1]).toContain("WEB_PASSWORD");
    expect(list[1]).toContain("angehaltenem Bot");
    expect(list[1]).toContain("erst beim nächsten Start der WebUI");
    expect(list[1]).toContain("Sofort wirkt nur der Knopf oder der Befehl");
    expect(list[1]).toContain("webui/README.md#passwort-ändern-und-geräte-abmelden");
    expect(recovery).not.toContain("data/web-sessions.json");
    for (const term of ["WEB_PUSH_PUBLIC_KEY", "WEB_PUSH_PRIVATE_KEY", "alle Geräte"]) expect(list[2]).toContain(term);
    expect(list[3]).toContain("Solange die Telegram-Sitzung nicht beendet ist, bleibt tybo aus");
    for (const command of [
      "launchctl load ~/Library/LaunchAgents/ai.tybo.telegram-relay.plist",
      "systemctl --user start tybo-telegram-relay",
      "pm2 start tybo-telegram-relay",
    ]) expect(list[5]).toContain(command);
  });

  test("Schlüsseltausch umfasst Agenten-Bots, externe Anmeldungen und alte Sicherungen", () => {
    const rotation = steps(access)[4];
    for (const term of ["@BotFather", "/revoke", "TELEGRAM_BOT_TOKEN", "TELEGRAM_BOT_TOKEN_<KENNUNG>", "Claude Code", "Codex", "Google", "tybo setup --liste", "Einstellungen → Status", "data/backups/env-<zeit>"]) {
      expect(rotation).toContain(term);
    }
    expect(rotation.indexOf("/revoke")).toBeLessThan(rotation.indexOf("/token"));
    expect(rotation).toContain("nicht zurückspielen");
    expect(read("docs/einrichtung.md")).toContain("bei @BotFather mit `/revoke` entwerten");
  });

  test("Troubleshooting und WebUI-Sicherheit verlinken den Gesamtablauf mit gültigem Anker", () => {
    for (const [file, heading, href] of [
      ["docs/troubleshooting.md", "## WebUI: Handy verloren oder alle Geräte abmelden", "handy-app.md#handy-verloren-oder-zugang-in-fremden-händen"],
      ["docs/webui/README.md", "### Passwort ändern und Geräte abmelden", "../handy-app.md#handy-verloren-oder-zugang-in-fremden-händen"],
    ]) {
      expect(section(read(file), heading)).toContain(`](${href})`);
      expectValidAnchor(file, href);
    }
  });

  test("Anker der Handy-Anleitung, der Einrichtung und des bestehenden Notwegs bleiben gültig", () => {
    const links = [...recovery.matchAll(/\]\(([^)\s]+)\)/g)]
      .map(m => m[1]).filter(href => !/^[a-z]+:/i.test(href) && href.includes("#"));
    expect(links.length).toBeGreaterThanOrEqual(4);
    for (const href of links) expectValidAnchor(GUIDE, href);
    const existing = "../troubleshooting.md#webui-handy-verloren-oder-alle-geräte-abmelden";
    expect(read("docs/webui/README.md")).toContain(`](${existing})`);
    expectValidAnchor("docs/webui/README.md", existing);
    const setup = "handy-app.md#handy-verloren-oder-zugang-in-fremden-händen";
    expect(read("docs/einrichtung.md")).toContain(`](${setup})`);
    expectValidAnchor("docs/einrichtung.md", setup);
  });

  test("Ankerprüfung erkennt Umlaute, ignoriert Code und lehnt einen ähnlich geschriebenen Anker ab", () => {
    const found = headingAnchors([
      LOSS_HEADING,
      "## WebUI: Handy verloren oder alle Geräte abmelden",
      "```text",
      "## Nur ein Beispiel",
      "```",
    ].join("\n"));
    expect(found).toEqual([
      "handy-verloren-oder-zugang-in-fremden-händen",
      "webui-handy-verloren-oder-alle-geräte-abmelden",
    ]);
    expect(found).not.toContain("handy-verloren-oder-zugang-in-fremden-handen");
    expect(found).not.toContain("nur-ein-beispiel");
  });
});
