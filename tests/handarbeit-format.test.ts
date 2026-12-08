import { describe, expect, test } from "bun:test";
import { parseChecks, tickChecklist } from "../src/lib/handarbeit/format";

const block = (text: string) => "```pruefung\n" + text + "\n```\n";
const row = '- url: https://store.example/de/app/mondgarten/id1234567890\n  enthaelt: "hat sich nicht als Händler für diese App ausgewiesen"';

describe("Prüfzeilenformat", () => {
  test("mehrere Zeilen, Blöcke und eindeutige Text- oder Nummernbezüge", () => {
    const body = '- [ ] Händlerstatus\n- [x] China\n' + block(row + '\n  punkt: "Händlerstatus"\n- url: https://store.example/cn/app/mondgarten/id1234567890\n  status: 404\n  punkt: 2')
      + block('- url: https://store.example/app\n  enthaelt_nicht: "Kaufen"\n  anker: "Mondgarten"\n  umleitung: true');
    const doc = parseChecks(body);
    expect(doc.checks).toHaveLength(3);
    expect(doc.checks[0]).toMatchObject({ point: 0, condition: { kind: "contains" } });
    expect(doc.checks[1]).toMatchObject({ point: 1, condition: { kind: "status", status: 404 } });
    expect(doc.checks[2]).toMatchObject({ anchor: "Mondgarten", allowRedirects: true });
    expect(tickChecklist(body, doc.checklist, [0, 1])).toBe(body.replace('- [ ] Händlerstatus', '- [x] Händlerstatus'));
  });

  test("fremde Codeblöcke sind keine Prüfungen oder Checklistenpunkte, CRLF bleibt erhalten", () => {
    const body = '````markdown\n' + block(row) + '- [ ] Beispiel\n````\n- [ ] Echt\n' + block(row + '\n  punkt: 1');
    const crlf = body.replaceAll('\n', '\r\n');
    const doc = parseChecks(crlf);
    expect(doc.checks).toHaveLength(1);
    expect(doc.checklist).toHaveLength(1);
    expect(tickChecklist(crlf, doc.checklist, [0])).toBe(crlf.replace('- [ ] Echt', '- [x] Echt'));
    expect(parseChecks('Kein Block\n- [ ] Handarbeit').checks).toEqual([]);
  });

  test.each([
    '', row + '\n  unbekannt: true', row + '\n  enthaelt: "doppelt"', row + '\n  status: 404',
    '- url: https://store.example/app', '- url: https://store.example/app\n  status: "404"',
    '- url: https://store.example/app\n  enthaelt_nicht: "fehlt"',
    row.replace('https:', 'http:'), row.replace('https://', 'https://name:pass@'),
    row.replace('enthaelt:', 'enthält:'), row.replace('  enthaelt:', ' enthaelt:'),
    row + '\n  punkt: 1', row + '\n  punkt: "fehlt"', row + '\n  umleitung: ja',
    row.replace('"hat sich nicht als Händler für diese App ausgewiesen"', 'unquoted'),
    row.replace('"hat sich nicht als Händler für diese App ausgewiesen"', '""'),
    row.replace('"hat sich nicht als Händler für diese App ausgewiesen"', '"\u00ad"'),
  ])("lehnt ungültigen Block ab (%#)", input => {
    expect(() => parseChecks(block(input))).toThrow();
  });

  test("mehrdeutige Bezüge, leere Folgeblöcke und unvollständige Blöcke sind Fehler", () => {
    expect(() => parseChecks('- [ ] A\n- [ ] A\n' + block(row + '\n  punkt: "A"'))).toThrow("mehrere");
    expect(() => parseChecks(block(row) + block(''))).toThrow("leer");
    expect(() => parseChecks('```pruefung\n' + row)).toThrow("abgeschlossener");
    expect(() => parseChecks(block(row).replace('```pruefung', '```pruefung yaml'))).toThrow();
  });
});
