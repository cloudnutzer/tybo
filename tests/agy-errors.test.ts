/** P14 ist eine anonymisierte Schlüsselprobe; alle übrigen Fälle sind synthetisch. */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { parseAgyError } from "../src/lib/engines/agy-errors";

export const syntheticBlock = { tybo_synthetic_access: { version: 1, state: "account_blocked" } };
const parse = (value: object, session?: string) => parseAgyError(`AGY_ERROR: ${JSON.stringify(value)}`, undefined, session)!;

test("P14: API_KEY_INVALID bei HTTP 400 bleibt auth", () => {
  expect(parseAgyError(readFileSync(new URL("./fixtures/agy-p14.stderr.txt", import.meta.url), "utf8")))
    .toMatchObject({ errorKind: "auth", errorDetail: "key_invalid" });
});

test.each([
  [{ error_code: 403 }, "auth", "permission_denied"],
  [{ status: "PERMISSION_DENIED", error_code: 403 }, "auth", "permission_denied"],
  [{ status: "UNAUTHENTICATED" }, "auth", "login_expired"],
  [{ reason: "API_KEY_INVALID", error_code: 400 }, "auth", "key_invalid"],
  [{ error_code: 429 }, "rate_limit", undefined],
  [{ status: "RESOURCE_EXHAUSTED", error_code: 429 }, "rate_limit", undefined],
  [{ error_code: 503 }, "capacity", "service_error"],
  [{ status: "UNAVAILABLE", short_error: "API_KEY_INVALID" }, "capacity", "service_error"],
  [{ reason: "QUOTA_EXHAUSTED", error_code: 429 }, "quota", "quota_exhausted"],
  [{ reason: "USAGE_LIMIT_EXCEEDED" }, "usage_limit", "quota_exhausted"],
  [{ reason: "CONTEXT_LENGTH_EXCEEDED" }, "context", undefined],
  [{ reason: "account_blocked", short_error: "account suspended" }, "other", undefined],
  [syntheticBlock, "auth", "account_blocked"],
] as const)("synthetische Fehlermatrix: %j", (value, kind, detail) => {
  const error = parse(value);
  expect(error.errorKind).toBe(kind);
  expect(error.errorDetail).toBe(detail);
});

test("Stop und angeforderte verlorene Session haben Vorrang vor Fehlerklassen", () => {
  for (const reason of ["print_timeout", "interrupted"] as const) {
    expect(parse({ ...syntheticBlock, reason, short_error: "Session not found: ziel" }, "ziel"))
      .toMatchObject({ stopReason: reason, errorKind: "other" });
  }
  expect(parse({ short_error: "Session not found: ziel" }, "ziel"))
    .toMatchObject({ errorKind: "context", sessionLost: true });
});

test("Rohdaten und bloßer Sperrtext verlassen die feste Diagnose nicht", () => {
  const secret = "synthetischer-geheimer-marker";
  const error = parse({ status: "PERMISSION_DENIED", short_error: `account_blocked ${secret}`, error_id: secret });
  expect(JSON.stringify(error)).not.toContain(secret);
  expect(error.errorDetail).toBe("permission_denied");
});

test("synthetisch: 0 AI Credits bei freiem Abo sind kein Quotenfehler", () => {
  expect(parseAgyError("AI Credits: 0; subscription remaining: 100%")).toBeUndefined();
  const error = parse({ credits: 0, subscription_remaining: 1, short_error: "0 AI Credits" });
  expect(error.errorKind).toBe("other");
  expect(error.errorDetail).toBeUndefined();
});
