/** Struktur der Symbolnavigation; Maße und Zugänglichkeitsbaum prüft Chrome. */
import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { parseDocument } from "htmlparser2";
import { findAll, findOne, nextElementSibling, textContent } from "domutils";
import type { AnyNode } from "domhandler";

const doc = parseDocument(await readFile(new URL("../src/web/public/index.html", import.meta.url), "utf8"));

function byClass(name: string, nodes: AnyNode[] = doc.children) {
  return findOne(node => (node.attribs.class ?? "").split(/\s+/).includes(name), nodes);
}

function byId(id: string, nodes: AnyNode[] = doc.children) {
  return findOne(node => node.attribs.id === id, nodes);
}

test("Fuß: fünf ursprüngliche Ziele in Tabfolge, benannte Symbole und Desktop-Tooltips", () => {
  const tools = byClass("sidebar-tools")!;
  const targets = findAll(node => node.parent === tools && ["button", "a"].includes(node.name), tools.children);
  expect(targets.map(n => n.attribs.id)).toEqual(["open-threads", "open-jobs", "open-pipelines", "open-voice-agents", "open-settings"]);
  const labels = ["Offene Fäden", "Jobs", "Pipelines", "Sprachagenten", "Einstellungen"];
  for (const [i, node] of targets.entries()) {
    expect(node.attribs.title).toBe(labels[i]);
    expect(textContent(byClass("visually-hidden", node.children)!)).toBe(labels[i]);
    expect(findOne(child => child.name === "svg" && child.attribs["aria-hidden"] === "true", node.children)).not.toBeNull();
    expect(node.attribs.tabindex).toBeUndefined();
  }
  expect(targets[3].attribs.href).toBe("/sprachagenten");
  expect(targets[3].attribs["aria-current"]).toBeUndefined();
  expect(findAll(node => ["theme-switch", "logout"].includes(node.attribs.id), byClass("sidebar-foot")!.children)).toHaveLength(0);
});

test("Zähler sind getrennt vom Namen beschrieben; fehlende Daten beginnen verborgen", () => {
  for (const name of ["threads", "jobs", "pipelines"]) {
    const target = byId("open-" + name)!;
    const label = byId(target.attribs["aria-labelledby"])!;
    const count = byId(target.attribs["aria-describedby"])!;
    expect(textContent(label)).toBe(target.attribs.title);
    expect(count.attribs.id).toBe(name + "-count");
    expect(count.parent).toBe(target);
    expect(count.attribs.hidden).toBe("");
    if (name === "jobs") expect(target.attribs.hidden).toBeUndefined();
    else expect(target.attribs.hidden).toBe("");
  }
});

test("Suche vor Stift, Agentenwahl darunter; Leerzustand behält seinen Textknopf", () => {
  const row = byClass("sidebar-search-row")!;
  expect(findAll(node => ["input", "button"].includes(node.name), row.children).map(n => n.attribs.id)).toEqual(["conversation-filter", "conversation-filter-clear", "new-chat"]);
  const clear = byId("conversation-filter-clear", row.children)!;
  expect(clear.attribs.type).toBe("button");
  expect(clear.attribs["aria-label"]).toBe("Suche leeren");
  expect(clear.attribs.hidden).toBe("");
  const button = byId("new-chat", row.children)!;
  expect(button.attribs["aria-label"]).toBe("Neues Gespräch");
  expect(button.attribs.title).toBe("Neues Gespräch");
  expect(button.attribs["aria-controls"]).toBe("agent-picker");
  expect(nextElementSibling(row)?.attribs.id).toBe("agent-picker");
  const empty = byId("empty-new")!;
  expect(textContent(empty)).toContain("Neues Gespräch");
  expect(empty.attribs.class).not.toContain("sidebar-new-chat");
});
