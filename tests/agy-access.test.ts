import { createAgyStream } from "../src/lib/engines/agy-stream";
import { expect, test } from "bun:test";
import { AGY_IDENTITY_MISMATCH, agyAccountAccess, agyIdentityStatus, type AgyManualAccountBinding } from "../src/lib/engines/agy-access";
import { AgyAuthError, agyIdentityHash } from "../src/lib/engines/agy-auth";
import { captureAgyStartContext, createAgyEngine } from "../src/lib/engines/agy";
import { installAgyFake } from "./agy-fixture";

const bindingId = "a".repeat(64);
const identityHash = agyIdentityHash("pilot@example.test")!;
const manual: AgyManualAccountBinding = {
  bindingId, identityHash, procedureId: "synthetisches-testverfahren-v1", dedicatedOsUser: true, dedicatedKeyring: true,
  accountKind: "personal", planTier: "pro", payment: "subscription",
};
const evidence = { expectedIdentityHash: identityHash, manualBinding: manual, approvedProcedure: manual.procedureId };

test("ohne festgelegte manuelle Bindung bleibt der Zahlweg ungeklärt, auch mit behauptetem Pro-Abo", () => {
  for (const proof of [undefined, manual, { ...manual, planTier: "ultra" as const }]) {
    expect(agyAccountAccess(bindingId, { manualBinding: proof, expectedIdentityHash: identityHash })).toEqual({ payment: "unknown", identity: "unknown", ready: false });
  }
});

for (const planTier of ["pro", "ultra"] as const) test(`persönliches ${planTier} wird nur mit festgelegter Bindung als Abo erkannt`, () => {
  expect(agyAccountAccess(bindingId, { ...evidence, manualBinding: { ...manual, planTier } }))
    .toEqual({ payment: `personal-${planTier}`, identity: "manual", billing: "subscription", ready: false });
});

for (const accountKind of ["workspace", "enterprise", "cloud"] as const) test(`${accountKind} wird nicht zum persönlichen Abo`, () => {
  expect(agyAccountAccess(bindingId, { ...evidence, manualBinding: { ...manual, accountKind } }))
    .toEqual({ payment: "business-cloud", identity: "manual", ready: false });
});

for (const payment of ["usage", "unknown"] as const) test(`Zahlweg ${payment} gibt keine Abrechnung ohne Tokenkosten frei`, () => {
  expect(agyAccountAccess(bindingId, { ...evidence, manualBinding: { ...manual, payment } }))
    .toEqual({ payment, identity: "manual", ready: false });
});

test("fremde Bindung, unbekanntes Verfahren oder gemeinsam genutzter Benutzer/Schlüsselbund reichen nicht", () => {
  for (const proof of [
    { ...manual, bindingId: "b".repeat(64) }, { ...manual, procedureId: "anderes-verfahren" },
    { ...manual, dedicatedOsUser: false }, { ...manual, dedicatedKeyring: false },
    { ...manual, accountKind: "unknown" as const }, { ...manual, planTier: "unknown" as const },
  ]) expect(agyAccountAccess(bindingId, { ...evidence, manualBinding: proof })).toMatchObject({ payment: "unknown", ready: false });
});

for (const method of ["automatic", "manual", "unverified"] as const) {
  test(`${method}: fehlende Werte ergeben niemals Übereinstimmung`, () => {
    for (const [expected, actual] of [[undefined, undefined], [identityHash, undefined], [undefined, identityHash], ["", ""], ["falsch", "falsch"]]) {
      expect(agyIdentityStatus(expected, actual, method)).toBe("unknown");
    }
    expect(agyIdentityStatus(identityHash, identityHash, method)).toBe(method === "unverified" ? "unknown" : method);
    expect(agyIdentityStatus(identityHash, agyIdentityHash("other@example.test"), method)).toBe("mismatch");
  });
}

test("fehlender Istwert einer Prüfung fällt nicht still auf einen älteren manuellen Nachweis zurück", () => {
  const access = agyAccountAccess(bindingId, { ...evidence, observation: { method: "automatic" } });
  expect(access).toEqual({ payment: "unknown", identity: "unknown", ready: false });
  expect(agyAccountAccess(bindingId, { ...evidence, expectedIdentityHash: undefined }).identity).toBe("unknown");
});

test("abweichende Identität überschreibt den manuellen Nachweis und blockiert vor Spawn", async () => {
  const env = Object.freeze({ AGY_AUTH: "account", HOME: "/fake/home", AGY_ACCOUNT_EMAIL: "pilot@example.test" });
  const fake = installAgyFake({ env });
  try {
    fake.runtime.release = { apiKey: true, account: true };
    fake.runtime.adapter = {
      prepare: (request, source) => {
        const context = captureAgyStartContext(request, source);
        const access = agyAccountAccess(context.auth.bindingId, {
          ...evidence, manualBinding: { ...manual, bindingId: context.auth.bindingId },
          expectedIdentityHash: context.auth.expectedIdentityHash,
          observation: { identityHash: agyIdentityHash("other@example.test"), method: "automatic" },
        });
        expect(access).toEqual({ payment: "unknown", identity: "mismatch", ready: false });
        // Eine Abweichung ist ein eigener Zugangsfehler, kein Anlass für einen Login.
        throw new AgyAuthError(AGY_IDENTITY_MISMATCH);
      },
      createStream: createAgyStream,
    };
    const result = await createAgyEngine().run({ prompt: "Test", cwd: "/fake/project", streaming: false, timeoutMs: 1000 });
    expect(result).toMatchObject({ isError: true, errorKind: "auth", text: AGY_IDENTITY_MISMATCH });
    // Seit der Freigabe läuft auch im Kontomodus vorher die Versionsprobe, aber kein Modellprozess.
    expect(fake.modelSpawns).toHaveLength(0);
    expect(JSON.stringify(result).includes(env.AGY_ACCOUNT_EMAIL)).toBe(false);
  } finally { fake.restore(); }
});

test("automatisch geprüft ist ein eigener Zustand der reinen Statusfunktion", () => {
  const access = agyAccountAccess(bindingId, { ...evidence, observation: { identityHash, method: "automatic" } });
  expect(access).toMatchObject({ identity: "automatic", billing: "subscription", ready: false });
  expect(Object.isFrozen(access)).toBe(true);
});
