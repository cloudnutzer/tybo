import { describe, expect, test } from "bun:test";
import { runIssues } from "../src/lib/handarbeit/run";
import { fixtureHtml, harness, htmlResponse, proof, STORE_URL, traderProof } from "./handarbeit-fixture";

describe("Handarbeitsprüfung mit festen Store-Seiten", () => {
  test("Nicht-Händler-Satz im sichtbaren HTML schließt, mit datiertem Beleg und einer Meldung", async () => {
    const h = harness();
    const [result] = await runIssues([h.issue()], h.deps, false);
    expect(result.category).toBe("erledigt");
    expect(h.writes).toEqual([{ state: "closed" }]);
    expect(h.comments).toHaveLength(1);
    expect(h.notices).toHaveLength(1);
    for (const fragment of [STORE_URL, "HTTP 200", "21.11.2026", "13:32", "Europe/Berlin", "hat sich nicht als Händler"]) {
      expect(h.comments[0]).toContain(fragment);
      expect(h.output[0]).toContain(fragment);
    }
    await runIssues([h.issue()], h.deps, false);
    expect(h.comments).toHaveLength(1);
    expect(h.notices).toHaveLength(1);
  });

  test("Händler-Satz lässt offen: das Wort Händler reicht nicht", async () => {
    const h = harness(traderProof, { fetcher: async () => htmlResponse(fixtureHtml("trader")) });
    const [result] = await runIssues([h.issue()], h.deps, false);
    expect(result.category).toBe("offen");
    expect(h.writes).toEqual([]);
    expect(h.comments).toEqual([]);
    expect(h.notices).toEqual([]);
  });

  test("echte China-404 hakt nur China ab, weitere Handarbeit hält das Issue offen", async () => {
    const body = '- [ ] China nicht mehr verfügbar\n- [ ] Am Gerät bestätigen\n' + proof('- url: https://store.example/cn/app/mondgarten/id1234567890\n  status: 404\n  punkt: "China nicht mehr verfügbar"');
    const h = harness(body, { fetcher: async () => htmlResponse("<h1>无法找到你所需的页面</h1>", 404) });
    const [result] = await runIssues([h.issue()], h.deps, false);
    expect(result.category).toBe("offen");
    expect(h.writes).toEqual([{ body: body.replace('- [ ] China', '- [x] China') }]);
    expect(h.comments[0]).toContain("HTTP 404");
    expect(h.comments[0]).toContain("无法找到你所需的页面");
    expect(h.comments).toHaveLength(1);
    await runIssues([h.issue()], h.deps, false);
    expect(h.writes).toHaveLength(1);
    expect(h.comments).toHaveLength(1);
    expect(h.notices).toHaveLength(1);
  });

  test("ohne Prüfzeilen keine Wirkung, im Probelauf selbst bei Beweis keine Schreibaufrufe", async () => {
    const empty = harness("- [ ] Handarbeit");
    const [result] = await runIssues([empty.issue()], empty.deps, false);
    expect(result.category).toBe("nicht maschinell prüfbar");
    expect(empty.calls).toEqual([]);
    expect(empty.writes).toEqual([]);
    const h = harness();
    h.deps.github.read = async () => { throw new Error("Auch frisches Lesen für eine Änderung darf hier nicht vorkommen"); };
    await runIssues([h.issue()], h.deps, true);
    expect(h.writes).toEqual([]);
    expect(h.comments).toEqual([]);
    expect(h.notices).toEqual([]);
  });

  test("frische Änderung des Issue-Textes verhindert überschreibendes Abhaken", async () => {
    const h = harness('- [ ] Status\n' + traderProof.replace('\n```\n', '\n  punkt: 1\n```\n'));
    h.deps.github.read = async () => ({ ...h.issue(), body: h.issue().body + '\nNeue Aufgabe' });
    const [result] = await runIssues([h.issue()], h.deps, false);
    expect(result.category).toBe("Prüfung gescheitert");
    expect(h.writes).toEqual([]);
    expect(h.comments).toEqual([]);
  });

  test("mehrere Prüfungen an einem Punkt müssen gemeinsam bestehen", async () => {
    const body = '- [ ] Status\n' + proof(`- url: ${STORE_URL}\n  status: 200\n  punkt: 1\n- url: https://store.example/zweite\n  status: 404\n  punkt: 1`);
    const h = harness(body);
    await runIssues([h.issue()], h.deps, false);
    expect(h.writes).toEqual([]);
    expect(h.comments).toEqual([]);
    expect(h.notices).toEqual([]);
  });

  test("ein Prüffehler unterdrückt auch den ansonsten bewiesenen Teil", async () => {
    const body = '- [ ] Eins\n- [ ] Zwei\n' + proof(`- url: ${STORE_URL}\n  status: 200\n  punkt: 1\n- url: https://store.example/kaputt\n  status: 404\n  punkt: 2`);
    const h = harness(body, { fetcher: async url => htmlResponse("Beleg", url.endsWith("kaputt") ? 503 : 200) });
    expect((await runIssues([h.issue()], h.deps, false))[0].category).toBe("Prüfung gescheitert");
    expect(h.writes).toEqual([]);
    expect(h.comments).toEqual([]);
  });

  test("mehrdeutiger Bezug scheitert vor dem Abruf und jeder Änderung", async () => {
    const h = harness('- [ ] Gleich\n- [ ] Gleich\n' + proof(`- url: ${STORE_URL}\n  status: 200\n  punkt: "Gleich"`));
    expect((await runIssues([h.issue()], h.deps, false))[0].category).toBe("Prüfung gescheitert");
    expect(h.calls).toEqual([]);
    expect(h.writes).toEqual([]);
  });

  test("zwei Änderungen ergeben einen notify-Aufruf; spätere GitHub-Störung verschluckt ihn nicht", async () => {
    const h = harness();
    h.deps.github.read = async issue => issue;
    await runIssues([h.issue(), { ...h.issue(), number: 2 }], h.deps, false);
    expect(h.notices).toHaveLength(1);
    expect(h.notices[0]).toContain("owner/repo#1");
    expect(h.notices[0]).toContain("owner/repo#2");
    const failing = harness();
    failing.deps.github.read = async issue => {
      if (issue.number === 2) throw new Error("GitHub offline");
      return issue;
    };
    await expect(runIssues([failing.issue(), { ...failing.issue(), number: 2 }], failing.deps, false)).rejects.toThrow("GitHub offline");
    expect(failing.notices).toHaveLength(1);
    expect(failing.notices[0]).toContain("owner/repo#1");
    expect(failing.notices[0]).not.toContain("owner/repo#2");
  });

  test("Belege maskieren Querywerte und bekannte Geheimnisse vor dem Kürzen", async () => {
    const marker = "privates-testgeheimnis-123";
    const body = proof(`- url: ${STORE_URL}?token=query-geheim\n  enthaelt: "Mondgarten"`);
    const h = harness(body, { fetcher: async () => htmlResponse(`<p>Mondgarten ${"a".repeat(175)} ${marker} query-geheim</p>`) });
    h.deps.secrets = [marker];
    const [result] = await runIssues([h.issue()], h.deps, false);
    expect(result.category).toBe("erledigt");
    for (const text of [...h.comments, ...h.output]) {
      expect(text).not.toContain("query-geheim");
      expect(text).not.toContain(marker.slice(0, 8));
      expect(text).toContain("?[verborgen]");
    }
    const excerpt = result.evidence[0].split(' | Text: „')[1].slice(0, -1);
    expect(excerpt.length).toBeLessThanOrEqual(200);
  });
});
