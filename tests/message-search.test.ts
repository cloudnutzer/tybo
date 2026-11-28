/** Thematische Wörter und Gewichtung des Text-Rückfalls, ohne Netz (Issue #576). */
import { expect, test } from "bun:test";
import { searchTerms } from "../supabase/functions/_shared/knowledge-terms";
import { rankMessageTextHits } from "../supabase/functions/_shared/message-search";
import { factTerms } from "../src/lib/store/fact-search";

test("Füllwörter belegen keine der zwölf Stellen, wann zählt nicht als Thema", () => {
  const filler = "Kannst du mir bitte nochmal sagen wann ".repeat(20);
  expect(searchTerms(`${filler}war der Termin mit Müller?`)).toEqual(["Termin", "Müller"]);
  expect(searchTerms("Termin termin TERMIN Mu\u0308ller Müller")).toEqual(["Termin", "Müller"]);
  expect(searchTerms("VPN? PIN")).toEqual([]);
  expect(searchTerms("Alpha Bravo Charlie Delta Echo Foxtrot Golf Hotel India Juliet Kilo Lima Mike")).toHaveLength(12);
});

test("sind bleibt in Nachrichten- und Faktensuche ein Stoppwort, unabhängig von der Schreibweise", () => {
  for (const terms of [searchTerms, factTerms]) {
    expect(terms("sind Sind SIND")).toEqual([]);
    expect(terms("Sind das Termine?")).toEqual(["Termine"]);
  }
  const rows = [{ id: 1, content: "Wir sind bereit" }, { id: 2, content: "Termine am Montag" }];
  expect(rankMessageTextHits(rows, "Sind das Termine?", 5, { minTerms: 2 }).map(r => r.id)).toEqual([2]);
});

test("zuerst Zahl gemeinsamer Wörter, dann Alter, jede Zeile einmal und höchstens fünf", () => {
  const rows = [
    { id: 2, content: "Termin", created_at: "2026-11-19" },
    { id: "1", content: "Termin mit Müller", created_at: "2026-01-01" },
    { id: 3, content: "Müller kommt zum Termin", created_at: "2026-02-01" },
    { id: 1, content: "Termin mit Müller", created_at: "2026-01-01" },
    { id: 4, content: "Kannst du bitte nochmal sagen wann", created_at: "2026-11-20" },
  ];
  expect(rankMessageTextHits(rows, "Wann war der Termin mit Müller?", 5).map(r => r.id)).toEqual([3, "1", 2]);
  expect(rankMessageTextHits(rows, "Wann war der Termin mit Müller?", 5, { minTerms: 2 }).map(r => r.id)).toEqual([3, "1"]);
  expect(rankMessageTextHits(rows, "Termin Müller", 5, { minTerms: 2, excludeIds: ["1", "3"] })).toEqual([]);
});
