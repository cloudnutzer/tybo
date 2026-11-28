/** Struktur der Symbolnavigation; Maße und Zugänglichkeitsbaum prüft Chrome. */
import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { parseDocument } from "htmlparser2";
import { selectAll as queryAll, selectOne as queryOne } from "css-select";
import { textContent } from "domutils";
import type { AnyNode, Element } from "domhandler";

const selectAll = queryAll<AnyNode, Element>;
const selectOne = queryOne<AnyNode, Element>;
const doc = parseDocument(await readFile(new URL("../src/web/public/index.html", import.meta.url), "utf8"));

test("Fuß: fünf ursprüngliche Ziele in Tabfolge, benannte Symbole und Desktop-Tooltips", () => {
  const targets = selectAll(".sidebar-tools > button, .sidebar-tools > a", doc);
  expect(targets.map(n => n.attribs.id)).toEqual(["open-threads", "open-jobs", "open-pipelines", "open-voice-agents", "open-settings"]);
  const labels = ["Offene Fäden", "Jobs", "Pipelines", "Sprachagenten", "Einstellungen"];
  for (const [i, node] of targets.entries()) {
    expect(node.attribs.title).toBe(labels[i]);
    expect(textContent(selectOne(".visually-hidden", node)!)).toBe(labels[i]);
    expect(selectOne('svg[aria-hidden="true"]', node)).not.toBeNull();
    expect(node.attribs.tabindex).toBeUndefined();
  }
  expect(targets[3].attribs.href).toBe("/sprachagenten");
  expect(targets[3].attribs["aria-current"]).toBeUndefined();
  expect(selectAll(".sidebar-foot #theme-switch, .sidebar-foot #logout", doc)).toHaveLength(0);
});

test("Zähler sind getrennt vom Namen beschrieben; fehlende Daten beginnen verborgen", () => {
  for (const name of ["threads", "jobs", "pipelines"]) {
    const target = selectOne("#open-" + name, doc)!;
    const label = selectOne("#" + target.attribs["aria-labelledby"], doc)!;
    const count = selectOne("#" + target.attribs["aria-describedby"], doc)!;
    expect(textContent(label)).toBe(target.attribs.title);
    expect(count.attribs.id).toBe(name + "-count");
    expect(count.parent).toBe(target);
    expect(count.attribs.hidden).toBe("");
    if (name === "jobs") expect(target.attribs.hidden).toBeUndefined();
    else expect(target.attribs.hidden).toBe("");
  }
});

test("Suche vor Stift, Agentenwahl darunter; Leerzustand behält seinen Textknopf", () => {
  const row = selectOne(".sidebar-search-row", doc)!;
  expect(selectAll("input, button", row).map(n => n.attribs.id)).toEqual(["conversation-filter", "new-chat"]);
  const button = selectOne("#new-chat", row)!;
  expect(button.attribs["aria-label"]).toBe("Neues Gespräch");
  expect(button.attribs.title).toBe("Neues Gespräch");
  expect(button.attribs["aria-controls"]).toBe("agent-picker");
  expect(selectOne(".sidebar-search-row + #agent-picker", doc)).not.toBeNull();
  const empty = selectOne("#empty-new", doc)!;
  expect(textContent(empty)).toContain("Neues Gespräch");
  expect(empty.attribs.class).not.toContain("sidebar-new-chat");
});
