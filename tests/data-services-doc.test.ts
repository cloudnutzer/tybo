/**
 * Issue #604: Jeder Katalogzugang braucht einen Dienstabschnitt oder eine
 * begründete Ausnahme. Dienste ohne Katalogschlüssel bleiben eine eigene
 * Pflichtliste. Die Gegenproben verwenden denselben Wächter wie die echte Doku.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { AGENT_TOKEN_MAP } from "../src/agents/token-names";
import { KEY_CATALOG } from "../src/web/key-catalog";

const ROOT = resolve(import.meta.dir, "..");
const read = (file: string) => readFileSync(resolve(ROOT, file), "utf8");
const DOC = read("docs/daten-und-dienste.md");
const CATALOG_NAMES = KEY_CATALOG.map(entry => entry.name);
const AGENT_TOKENS = new Set(Object.values(AGENT_TOKEN_MAP));
const AGENT_TOKEN_PATTERN = "TELEGRAM_BOT_TOKEN_<KENNUNG>";

/** Bewusste Zuordnung statt Suche nach beliebigen Anbieternamen irgendwo im Text. */
const KEY_SERVICES: ReadonlyMap<string, string> = new Map([
  ["ANTHROPIC_API_KEY", "Anthropic: Claude Code und API"],
  ["OPENAI_API_KEY", "OpenAI: Embeddings"],
  ["GEMINI_API_KEY", "Google: Gemini"],
  ["OPENROUTER_API_KEY", "OpenRouter, Kimi K3 und Fireworks"],
  ["XAI_API_KEY", "xAI"],
  ["FIRECRAWL_API_KEY", "Firecrawl"],
  ["APIFY_API_KEY", "Apify"],
  ["CLOUDFLARE_API_TOKEN", "Cloudflare: Deploy-Werkzeuge"],
  ["CLOUDFLARE_ACCOUNT_ID", "Cloudflare: Deploy-Werkzeuge"],
  ["GITHUB_TOKEN", "GitHub: Repositories und Werkzeuge"],
  ["ELEVENLABS_API_KEY", "ElevenLabs"],
  ["ELEVENLABS_VOICE_ID", "ElevenLabs"],
  ["ELEVENLABS_AGENT_ID", "ElevenLabs"],
  ["ELEVENLABS_PHONE_NUMBER_ID", "ElevenLabs"],
  ["ELEVENLABS_WEBHOOK_SECRET", "ElevenLabs"],
  ["GOOGLE_CLIENT_ID", "Google: Kalender und Gmail"],
  ["GOOGLE_CLIENT_SECRET", "Google: Kalender und Gmail"],
  ["GOOGLE_REFRESH_TOKEN", "Google: Kalender und Gmail"],
  ["NOTION_TOKEN", "Notion"],
  ["NOTION_DATABASE_ID", "Notion"],
  ["TELEGRAM_BOT_TOKEN", "Telegram"],
  ...Object.values(AGENT_TOKEN_MAP).map((name): [string, string] => [name, "Telegram"]),
  ["WEB_PUSH_PUBLIC_KEY", "Push-Dienste der Browser"],
  ["WEB_PUSH_PRIVATE_KEY", "Push-Dienste der Browser"],
  ["WEB_PUSH_SUBJECT", "Push-Dienste der Browser"],
  ["SUPABASE_URL", "Supabase"],
  ["SUPABASE_ANON_KEY", "Supabase"],
  ["SUPABASE_SERVICE_ROLE_KEY", "Supabase"],
  ["SUPABASE_ACCESS_TOKEN", "Supabase"],
]);

/** Kein Dienst nach außen: eng benannte Ausnahmen, nie pauschal WEB_* freigeben. */
const NO_EXTERNAL_SERVICE: ReadonlyMap<string, string> = new Map([
  ["TELEGRAM_USER_ID", "Zugangsprüfung für den bereits zugeordneten Telegram-Kanal"],
  ["GATEWAY_SECRET", "Authentifizierung eigener tybo-Prozesse, kein zusätzlicher Drittanbieter"],
  ["WEB_ENABLED", "Schaltet den eigenen Web-Server"],
  ["WEB_PASSWORD", "Anmeldung am eigenen Web-Server"],
  ["WEB_HOST", "Lokale Bind-Adresse des eigenen Web-Servers"],
  ["WEB_PORT", "Port des eigenen Web-Servers"],
  ["WEB_ALLOWED_HOSTS", "Prüfung eingehender Host-Kopfzeilen"],
  ["WEB_ALLOW_KEY_EDIT", "Lokale Schreibfreigabe für die Schlüssel-Seite"],
]);

/** Unabhängig vom Katalog: Tokens für Deploys/Repos decken Tunnel/Updates nicht ab. */
const SERVICES_WITHOUT_CATALOG_KEY = [
  "OpenAI: Codex",
  "OpenCode und models.dev",
  "Ollama",
  "Cloudflare: Tunnel und Access",
  "Tailscale",
  "Push-Dienste der Browser",
  "GitHub: Updates und Sprach-Downloads",
  "Hugging Face",
  "PyTorch und weitere Paketquellen",
  "Browser-Stimme",
  "Twilio als Telefonweg",
  "Eigener SIP-Anbieter",
  "Eigene MCP-Server und Konnektoren",
] as const;

const FIELDS = ["Inhalte", "Wann", "Abschalten", "Anbieter und Bedingungen"] as const;

function sections(markdown: string): Array<{ title: string; body: string }> {
  return markdown.split(/^## /m).slice(1).map(block => {
    const end = block.indexOf("\n");
    return { title: block.slice(0, end).trim(), body: block.slice(end + 1) };
  });
}

function fields(body: string): Map<string, string> {
  const values = new Map<string, string>();
  for (const block of body.split(/^- \*\*/m).slice(1)) {
    const end = block.indexOf(":**");
    if (end !== -1) values.set(block.slice(0, end), block.slice(end + 3).trim());
  }
  return values;
}

function validDate(text: string): boolean {
  const match = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(text);
  if (!match) return false;
  const [, day, month, year] = match.map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/** Jeder Anbieter-Link trägt seinen eigenen Stand; eine Fußnote anderswo genügt nicht. */
function validSources(provider: string): boolean {
  const links = [...provider.matchAll(/\[[^\]]+\]\((https:\/\/[^)\s]+)\)/g)];
  if (!links.length) {
    // Die pauschal ungeprüften Speicherfristen dürfen eine fehlende Anbieterquelle nicht verdecken.
    const conditions = provider.split(/\bSitz,/)[0];
    return conditions.includes("nicht geprüft") && !/\bgeprüft \d/.test(conditions);
  }
  return links.every(link => {
    const suffix = provider.slice(link.index! + link[0].length);
    const status = /^\s+\((?:geprüft (\d{2}\.\d{2}\.\d{4})|nicht geprüft)\)/.exec(suffix);
    return !!status && (!status[1] || validDate(status[1]));
  });
}

function documentationProblems(names: readonly string[], markdown: string): string[] {
  const problems: string[] = [];
  const blocks = sections(markdown);
  const byTitle = new Map(blocks.map(block => [block.title, block.body]));
  if (blocks.length !== byTitle.size) problems.push("Dienstabschnitt doppelt");

  for (const name of names) {
    const service = KEY_SERVICES.get(name);
    const exception = NO_EXTERNAL_SERVICE.get(name);
    if (service && exception) problems.push(`${name}: gleichzeitig Dienst und Ausnahme`);
    if (!service && !exception) problems.push(`${name}: weder Dienst noch Ausnahme`);
    if (!service) continue;
    const body = byTitle.get(service);
    if (body === undefined) {
      problems.push(`${name}: Dienstabschnitt fehlt: ${service}`);
    } else {
      const variable = AGENT_TOKENS.has(name) ? AGENT_TOKEN_PATTERN : name;
      if (!body.includes(`\`${variable}\``)) problems.push(`${name}: Variable fehlt im Dienstabschnitt ${service}`);
    }
  }

  for (const service of SERVICES_WITHOUT_CATALOG_KEY) {
    if (!byTitle.has(service)) problems.push(`Dienst ohne Katalogschlüssel fehlt: ${service}`);
  }
  for (const { title, body } of blocks) {
    const content = fields(body);
    for (const field of FIELDS) {
      if (!content.get(field)?.trim()) problems.push(`${title}: Angabe fehlt: ${field}`);
    }
    if (!validSources(content.get("Anbieter und Bedingungen") ?? "")) {
      problems.push(`${title}: Anbieterquelle mit Prüfdatum oder „nicht geprüft“ fehlt`);
    }
  }
  return problems;
}

function withoutSection(markdown: string, title: string): string {
  const block = sections(markdown).find(section => section.title === title);
  if (!block) throw new Error(`Gegenprobe findet Abschnitt nicht: ${title}`);
  return markdown.replace(`## ${block.title}\n${block.body}`, "");
}

describe("Daten und Dienste: Katalog und Gegenproben", () => {
  test("jeder echte Katalogname ist zugeordnet oder ausdrücklich ausgenommen; alle Dienste sind dokumentiert", () => {
    expect(documentationProblems(CATALOG_NAMES, DOC)).toEqual([]);
    // Ausnahmen und Zuordnungen sollen beim Entfernen eines Katalognamens nicht veralten.
    for (const name of [...KEY_SERVICES.keys(), ...NO_EXTERNAL_SERVICE.keys()]) expect(CATALOG_NAMES).toContain(name);
    for (const reason of NO_EXTERNAL_SERVICE.values()) expect(reason.trim().length).toBeGreaterThan(10);
  });

  test("ein erfundener neuer Zugang lässt genau denselben Wächter scheitern, auch mit WEB_-Präfix", () => {
    for (const name of ["FUTURE_SERVICE_API_KEY", "WEB_FUTURE_SERVICE_KEY"]) {
      expect(documentationProblems([...CATALOG_NAMES, name], DOC)).toEqual([`${name}: weder Dienst noch Ausnahme`]);
    }
  });

  test("zugeordnet reicht nicht: ohne seinen Dienstabschnitt scheitert jeder externe Katalogzugang", () => {
    for (const [name, service] of KEY_SERVICES) {
      expect(documentationProblems([name], withoutSection(DOC, service))).toContain(`${name}: Dienstabschnitt fehlt: ${service}`);
    }
  });

  test("jede schlüssellose Verbindung bleibt unabhängig vom Katalog Pflicht", () => {
    for (const service of SERVICES_WITHOUT_CATALOG_KEY) {
      expect(documentationProblems([], withoutSection(DOC, service))).toContain(`Dienst ohne Katalogschlüssel fehlt: ${service}`);
    }
  });

  test("Agentenbot-Tokens aus AGENT_TOKEN_MAP brauchen das Telegram-Muster", () => {
    expect(AGENT_TOKENS.size).toBeGreaterThan(0);
    const missingPattern = DOC.replace(AGENT_TOKEN_PATTERN, "anderer Name");
    for (const name of AGENT_TOKENS) {
      expect(KEY_SERVICES.get(name)).toBe("Telegram");
      expect(documentationProblems([name], missingPattern)).toContain(`${name}: Variable fehlt im Dienstabschnitt Telegram`);
    }
  });
});

describe("Daten und Dienste: Angaben und Quellen", () => {
  test("jeder Dienst braucht alle vier Angaben", () => {
    for (const field of FIELDS) {
      const broken = DOC.replace(`- **${field}:**`, "- **Andere Angabe:**");
      expect(documentationProblems(CATALOG_NAMES, broken)).toContain(`Anthropic: Claude Code und API: Angabe fehlt: ${field}`);
    }
  });

  test("Prüfdatum gehört zum jeweiligen Anbieter-Link, ein Datum in einem anderen Abschnitt genügt nicht", () => {
    const broken = DOC.replace("(geprüft 22.11.2026)", "(ohne Datum)");
    expect(documentationProblems(CATALOG_NAMES, broken)).toContain("Anthropic: Claude Code und API: Anbieterquelle mit Prüfdatum oder „nicht geprüft“ fehlt");
  });

  test("Quellenformat unterscheidet geprüfte Links, ungeprüfte Angaben und ungültige Daten", () => {
    expect(validSources("[Bedingungen](https://example.org/terms) (geprüft 22.11.2026)")).toBe(true);
    expect(validSources("[Bedingungen](https://example.org/terms) (nicht geprüft)")).toBe(true);
    expect(validSources("Selbst gewählter Anbieter, nicht geprüft.")).toBe(true);
    expect(validSources("Anbieter ohne Quelle. Sitz, Verarbeitungsorte und Speicherfristen: nicht geprüft.")).toBe(false);
    expect(validSources("Anbieter geprüft 22.11.2026, Quelle nicht geprüft.")).toBe(false);
    expect(validSources("[Bedingungen](https://example.org/terms), nicht geprüft an anderer Stelle.")).toBe(false);
    for (const date of ["31.02.2026", "22.13.2026", "22.11.26", "2026-11-22"]) {
      expect(validSources(`[Bedingungen](https://example.org/terms) (geprüft ${date})`)).toBe(false);
    }
  });

  test("FAQ und README führen zur Übersicht; Aufbewahrung und Übersicht sind gegenseitig verlinkt", () => {
    expect(read("README.md")).toContain("](docs/daten-und-dienste.md)");
    expect(read("docs/faq.md")).toContain("](daten-und-dienste.md)");
    expect(read("docs/aufbewahrung.md")).toContain("](daten-und-dienste.md)");
    expect(DOC).toContain("](aufbewahrung.md)");
  });

  test("Liste statt breiter Tabelle, keine Gedankenstriche oder Quellzeilennummern", () => {
    expect(DOC).not.toMatch(/^\s*\|/m);
    expect(DOC).not.toContain("\u2014");
    expect(DOC).not.toMatch(/\.(?:ts|js|md):\d+|#L\d+/);
  });
});
