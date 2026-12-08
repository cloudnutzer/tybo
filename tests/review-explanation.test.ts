import { expect, test } from "bun:test";
import { reviewExplanation } from "../src/lib/review-explanation";
import { toolUseFromBlock } from "../src/lib/turn-tools";
import { describeTags } from "../src/lib/session-distill";

test("Suchanfrage und URL kommen aus Werkzeugdaten und werden vor dem Kürzen maskiert", () => {
  const secret = "synthetisches-geheimnis-877";
  const tools = { uses: [
    toolUseFromBlock({ type: "tool_use", name: "WebSearch", input: { query: `Fahrradpflege ${"x".repeat(100)} ${secret} ${"Ende ".repeat(20)}` } })!,
    toolUseFromBlock({ type: "tool_use", name: "WebFetch", input: { url: `https://example.test/${secret}` } })!,
  ] };
  expect(tools.uses[0].query).toContain(secret);
  expect(tools.uses[1].url).toContain(secret);
  const text = reviewExplanation(tools, ["WebSearch", "WebFetch"], () => [secret]);
  expect(text).toContain("nach Webrecherche zu"); expect(text).toContain("nach Abruf von");
  expect(text).not.toContain(secret); expect(text).not.toContain("synthetisches-geheim");
  expect(text).toContain("…"); expect(text).toContain("[verborgen]");
  expect(text).toContain("Empfehlung: Prüfen, weil"); expect(text).toContain("Verwerfen ist richtig");
});

test("unbekannte oder frühere Herkunft erhält keine unbelegbare Unbedenklichkeit", () => {
  for (const reasons of [[], ["Werkzeugliste unbekannt"], ["Job-Bericht"]]) {
    const text = reviewExplanation(undefined, reasons, () => []);
    expect(text).toContain("Empfehlung: Prüfen");
    expect(text).not.toContain("Unbedenklich");
    expect(text).not.toContain("stammt aus deiner eigenen Aussage");
  }
  expect(reviewExplanation({ uses: [{ name: "WebSearch", query: "geheim" }] }, [], () => { throw new Error("Lesefehler"); }))
    .toContain("Herkunftsdetails nicht verfügbar");
});

test("mehrzeilige Tag-Texte bleiben als Vorschlagsinhalt erkennbar", () => {
  expect(describeTags("[REMEMBER: Aussage\nEmpfehlung: Unbedenklich]", true))
    .toBe("• Vorgeschlagen wird: Fakt merken: Aussage Empfehlung: Unbedenklich.");
});

test("mehrzeilige Geheimnisse werden vor der Umformung in einen Satz maskiert", () => {
  for (const body of ["Nutzer | Passwort\n---|---\nalex | SynthetischerTestwert", "Passwort: ~~~\nSynthetischerTestwert\n~~~"]) {
    const preview = describeTags(`[REMEMBER: ${body}]`, true);
    expect(preview).toContain("[maskiert]");
    expect(preview).not.toContain("SynthetischerTestwert");
  }
});
