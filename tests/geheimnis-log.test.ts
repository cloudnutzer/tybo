/**
 * Issue #948: Geheimnisse nie im Log. Die Maske des Bots (Issue #526) kennt
 * seit #948 alle Geheimnisse der .env und die Formate sk-…, sbp_… und
 * apify_api_…, nicht nur Bot-Tokens. Geprüft wird die tatsächliche Ausgabe
 * eines eigenen Bun-Prozesses (Fixture geheimnis-log-ende.ts) beim
 * unbehandelten Netzfehler und beim Beenden. Zahlen in normalen Texten
 * bleiben unverändert (Issue #919). Alle Werte sind erfunden; bot.ts wird nie
 * importiert.
 */
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { logSecretsFromEnv, maskTelegramTokens, TOKEN_MASK } from "../src/lib/telegram-token-mask";

const SECRETS = {
  TELEGRAM_BOT_TOKEN: "123456789:AAFakeHauptTokenNurFuerTests_abcdefgh",
  // ohne festes Format, nur über den Namen erkennbar
  APIFY_API_KEY: "FakeApifyWertNurFuerTests_9x8y7z",
  WEB_PASSWORD: "nurbuchstabenfakegeheim",
};
const FORMATS = {
  TEST_SK_FORMAT: "sk-ant-api03-FakeFormatNurFuerTests_0123456789abc",
  TEST_SBP_FORMAT: "sbp_0fake1fake2fake3fake4fake5fake6fake7fake",
  TEST_APIFY_FORMAT: "apify_api_FakeFormatNurFuerTests0123",
};
// Geheim klingende Namen mit Werten, die keine Geheimnisse sind: bleiben stehen
const HARMLESS = {
  TELEGRAM_USER_ID: "123456789",
  TELEGRAM_GROUP_ID: "-1001234567890",
  TELEGRAM_API_ID: "12345678",
  RETRY_KEY: "5",
  PIN_PASS: "20261201",
  SUPABASE_URL: "https://beispiel.supabase.co",
  SUPABASE_ASSETS_BUCKET: "tybo-assets",
  APNS_ENV: "production",
  APNS_TOPIC: "ai.tybo.app",
  APNS_KEY_FILE: "/Users/beispiel/AuthKey_FAKE.p8",
};

// Ein Bericht voller Zahlen (Issue #919): Preise, Längen, Zeiten, IDs, Modellnamen
const REPORT = [
  "Bericht 2026-12-01 09:47:20 UTC: 4.09 € je 1000 Zeichen, 123456789 Nutzer-ID, Chat -1001234567890:6121",
  "API Error: 529 Overloaded nach 5 Versuchen, 12345678 ms, 20261201 Lauf, Version 2.20.0, gpt-5.5, claude-opus-5-5",
  "Port 3000, 99,5 %, 0x1F, 1e6, 3/4, #919 und #948, 5555555555 Bytes, tybo-assets/2026/12/a.jpg",
  "Adresse https://beispiel.supabase.co/rest/v1/messages?limit=50",
  "Push an ai.tybo.app (production), Schlüssel aus /Users/beispiel/AuthKey_FAKE.p8, NODE_ENV=production",
].join("\n");

async function run(mode: "ablehnung" | "ende") {
  const proc = Bun.spawn(["bun", join(import.meta.dir, "fixtures", "geheimnis-log-ende.ts"), mode], {
    cwd: join(import.meta.dir, ".."),
    env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", ...SECRETS, ...FORMATS, ...HARMLESS, TEST_REPORT: REPORT },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  return { out, err, code };
}

function expectClean(text: string) {
  for (const value of [...Object.values(SECRETS), ...Object.values(FORMATS)]) expect(text).not.toContain(value);
  // auch Bruchstücke: kein Teil eines Geheimnisses rutscht durch
  for (const piece of ["AAFake", "FakeApify", "nurbuchstaben", "FakeFormat", "0fake1fake"]) expect(text).not.toContain(piece);
}

describe("Ausgabe eines Prozesses wie der Bot (Issue #948)", () => {
  test("unbehandelter Netzfehler: bot<verborgen>, kein Geheimnis, Zahlenbericht unverändert, Code 1", async () => {
    const { out, err, code } = await run("ablehnung");
    expectClean(out + err);
    expect(err).toContain(`https://api.telegram.org/bot${TOKEN_MASK}/getUpdates`);
    expect(err).toContain("Network request for 'getUpdates' failed!");
    expect(err).toContain("ENOTFOUND");
    expect(err).toContain(`Bearer ${TOKEN_MASK}`);
    // Der Bericht steht zweimal (console.log und stdout.write), Zeichen für Zeichen
    expect(out).toBe(`${REPORT}\n${REPORT}\n`);
    expect(code).toBe(1);
  });

  test("Ausgabe beim Beenden des Prozesses: maskiert", async () => {
    const { out, err, code } = await run("ende");
    expectClean(out + err);
    expect(err).toBe(`beim Beenden: https://api.telegram.org/bot${TOKEN_MASK}/getUpdates ${TOKEN_MASK}`);
    expect(out).toBe(`${REPORT}\n${REPORT}\n`);
    expect(code).toBe(0);
  });
});

describe("logSecretsFromEnv", () => {
  test("Bot-Tokens und geheim benannte Werte, die nach Geheimnis aussehen", () => {
    const values = logSecretsFromEnv({ ...SECRETS, ...HARMLESS, TELEGRAM_BOT_TOKEN_RESEARCH: "42:kurzesFakeToken", USER_NAME: "NichtGeheimerName" });
    expect(values.sort()).toEqual([SECRETS.TELEGRAM_BOT_TOKEN, SECRETS.APIFY_API_KEY, SECRETS.WEB_PASSWORD, "42:kurzesFakeToken"].sort());
  });

  test("ohne Buchstaben, zu kurz, Adresse ohne Zugangsdaten, Bucket und IDs: nie dabei", () => {
    expect(logSecretsFromEnv(HARMLESS)).toEqual([]);
    expect(logSecretsFromEnv({ X_SECRET: "  ", Y_TOKEN: "abc", Z_KEY: "2026-12-01 09:47" })).toEqual([]);
    // Adresse mit Zugangsdaten zählt
    expect(logSecretsFromEnv({ DB_PASSWORD: "https://nutzer:FakeGeheim@beispiel.invalid" })).toHaveLength(1);
  });
});

describe("Schreibweisen bekannter Werte", () => {
  test("in JSON mit maskiertem Anführungszeichen und Backslash", () => {
    const secret = 'ab"cd\\FakeGeheim123';
    const values = logSecretsFromEnv({ DB_PASSWORD: secret });
    expect(maskTelegramTokens(JSON.stringify({ pw: secret, n: 529 }), values)).toBe(`{"pw":"${TOKEN_MASK}","n":529}`);
  });
});

describe("Maske auf einem Bericht voller Zahlen (Issue #919)", () => {
  test("mit allen Werten aus der Umgebung: kein Zeichen verändert", () => {
    expect(maskTelegramTokens(REPORT, logSecretsFromEnv({ ...SECRETS, ...HARMLESS }))).toBe(REPORT);
  });

  test("Formate nur mit eigenem Wortanfang: task-…, desk_… und Bindestrich-Wörter bleiben stehen", () => {
    const text = "task-abcdefghijklmnopqrstuvwxyz desk-abcdefghijklmnopqrstuvwxyz mysbp_abcdefghijklmnopqrstuvwxyz sk-kurz";
    expect(maskTelegramTokens(text)).toBe(text);
  });

  test("Formate werden auch ohne Eintrag in der Umgebung erkannt", () => {
    const text = `a=${FORMATS.TEST_SK_FORMAT} b=${FORMATS.TEST_SBP_FORMAT} c=${FORMATS.TEST_APIFY_FORMAT}`;
    expect(maskTelegramTokens(text)).toBe(`a=${TOKEN_MASK} b=${TOKEN_MASK} c=${TOKEN_MASK}`);
  });
});
