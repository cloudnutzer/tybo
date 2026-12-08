import { describe, expect, test } from "bun:test";
import { visibleText } from "../src/lib/handarbeit/page";
import { runIssues } from "../src/lib/handarbeit/run";
import { harness, htmlResponse, proof, STORE_SENTENCE, STORE_URL, traderProof } from "./handarbeit-fixture";

describe("Nur sichtbarer Seitentext belegt den Zustand", () => {
  test.each([
    `<script type="application/ld+json">{"description":"${STORE_SENTENCE}"}</script>`,
    `<meta property="og:description" content="${STORE_SENTENCE}">`,
    `<meta name="description" content="${STORE_SENTENCE}">`,
    `<script type="application/json">{"data":"${STORE_SENTENCE}"}</script>`,
    `<script>const text = "${STORE_SENTENCE}";</script>`,
    `<style>.label::after { content: "${STORE_SENTENCE}"; }</style>`,
    `<noscript><p>${STORE_SENTENCE}</p></noscript>`,
    `<template><article>${STORE_SENTENCE}</article></template>`,
    `<head><title>${STORE_SENTENCE}</title></head>`,
    `<!-- ${STORE_SENTENCE} -->`,
    `<section hidden>${STORE_SENTENCE}</section>`,
    `<span aria-hidden="true">${STORE_SENTENCE}</span>`,
    `<span style="display: none">${STORE_SENTENCE}</span>`,
    `<div style="visibility: hidden"><p>${STORE_SENTENCE}</p></div>`,
    `<a title="${STORE_SENTENCE}">Informationen</a>`,
  ])("nicht sichtbarer Treffer schließt kein Issue (%#)", async hidden => {
    const h = harness(traderProof, { fetcher: async () => htmlResponse(`<html>${hidden}<body><h1>Mondgarten</h1><p>Händlerstatus unbekannt.</p></body></html>`) });
    const [result] = await runIssues([h.issue()], h.deps, false);
    expect(result.category).toBe("offen");
    expect(h.writes).toEqual([]);
    expect(h.comments).toEqual([]);
    expect(result.evidence[0]).toContain("nicht gefunden");
  });

  test("Entities, NBSP, weiche Trennstriche, Zeilen und NFC sind gleichwertig", async () => {
    const text = '<p>hat sich&nbsp;nicht als <b>H&#228;nd&shy;ler</b> fu\u0308r\n diese App ausgewiesen</p>';
    expect(visibleText(text)).toBe(STORE_SENTENCE);
    const h = harness(traderProof, { fetcher: async () => htmlResponse(text) });
    await runIssues([h.issue()], h.deps, false);
    expect(h.writes).toEqual([{ state: "closed" }]);
  });

  test.each([["enthaelt", "erledigt"], ["enthaelt_nicht", "offen"]] as const)("Klartext behält sichtbare Tag-Zeichenfolgen bei %s", async (field, category) => {
    const body = proof(`- url: ${STORE_URL}\n  ${field}: "${STORE_SENTENCE}"\n  anker: "Mondgarten"`);
    const h = harness(body, { fetcher: async () => new Response(`Mondgarten <script>${STORE_SENTENCE}</script>`, { headers: { "Content-Type": "text/plain; charset=utf-8" } }) });
    const [result] = await runIssues([h.issue()], h.deps, false);
    expect(result.category).toBe(category);
    expect(h.comments).toHaveLength(category === "erledigt" ? 1 : 0);
  });

  test("entfernte Teilbäume und Kommentare stören folgende sichtbare Absätze nicht", () => {
    expect(visibleText('<head><meta name="x" content="falsch"><script>falsch</script></head><body><template><p>falsch</p></template><!-- falsch --><h1>Mondgarten</h1><p>H&auml;ndler</p><p>Privat</p></body>'))
      .toBe("Mondgarten Händler Privat");
  });
});
