// Hell/Dunkel in style.css (Issue #15): Die dunklen Werte stehen zweimal
// (gewählt „Dunkel" und System-Dunkel ohne Wahl „Hell"). Dieser Test sorgt
// dafür, dass beide Blöcke gleich bleiben und nichts dazwischen abweicht.
import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

const css = await readFile(resolve(import.meta.dir, "..", "src", "web", "public", "style.css"), "utf8");
const code = css.replace(/\/\*[\s\S]*?\*\//g, "");

/** Inhalt des Blocks, der an Position `open` (auf der „{") beginnt. */
function blockAt(source: string, open: number): string {
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    if (source[i] === "{") depth++;
    else if (source[i] === "}" && --depth === 0) return source.slice(open + 1, i);
  }
  throw new Error("Block nicht geschlossen");
}

/** Alle Blöcke mit genau diesem Selektor bzw. dieser At-Regel. */
function blocks(source: string, selector: string): string[] {
  const out: string[] = [];
  const pattern = new RegExp(`(?:^|[}\\s;])${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\{`, "g");
  for (const m of source.matchAll(pattern)) out.push(blockAt(source, m.index! + m[0].length - 1));
  return out;
}

/** Deklarationen als Liste "name: wert", Leerraum vereinheitlicht. */
function declarations(block: string): string[] {
  return block
    .split(";")
    .map(d => d.replace(/\s+/g, " ").trim())
    .filter(Boolean);
}

const asMap = (list: string[]) => Object.fromEntries(list.map(d => [d.slice(0, d.indexOf(":")).trim(), d.slice(d.indexOf(":") + 1).trim()]));

test("es gibt genau einen gewählten und einen System-Dunkel-Block, beide identisch", () => {
  const chosen = blocks(code, ':root[data-theme="dark"]');
  expect(chosen).toHaveLength(1);
  const media = blocks(code, "@media (prefers-color-scheme: dark)");
  expect(media).toHaveLength(1);
  const system = blocks(media[0], ':root:not([data-theme="light"])');
  expect(system).toHaveLength(1);
  // Im Media-Block steht nichts außer dieser einen Regel
  expect(media[0].replace(/:root:not\(\[data-theme="light"\]\)\s*\{[^}]*\}/, "").trim()).toBe("");

  const a = declarations(chosen[0]);
  const b = declarations(system[0]);
  expect(b).toEqual(a);
  expect(a.length).toBeGreaterThan(20);
});

test("dunkle Werte überschreiben nur vorhandene helle Variablen und setzen color-scheme dark", () => {
  const light = asMap(declarations(blocks(code, ":root")[0]));
  const dark = asMap(declarations(blocks(code, ':root[data-theme="dark"]')[0]));
  expect(light["color-scheme"]).toBe("light dark");
  expect(dark["color-scheme"]).toBe("dark");
  for (const name of Object.keys(dark)) {
    if (name === "color-scheme") continue;
    expect(name.startsWith("--")).toBe(true);
    expect(light[name]).toBeDefined();
    expect(dark[name]).not.toBe(light[name]);
  }
  // Jede Farbvariable des hellen Modus hat ein dunkles Gegenstück
  for (const [name, value] of Object.entries(light)) {
    if (/^(#|rgba?\()/.test(value) || name === "--shadow") expect(dark[name]).toBeDefined();
  }
});

test('Wahl „Hell" setzt color-scheme light und nimmt keine anderen Werte', () => {
  const chosen = blocks(code, ':root[data-theme="light"]');
  expect(chosen).toHaveLength(1);
  expect(declarations(chosen[0])).toEqual(["color-scheme: light"]);
});

test("keine weiteren Stellen fragen prefers-color-scheme ab (Paletten setzt theme.js, Issue #1055)", () => {
  expect(code.match(/prefers-color-scheme/g)).toHaveLength(1);
});

test("Gesprächstitel: der negative Rand sitzt an der Überschrift, der Knopf kürzt nur innerhalb ihrer Breite (Issue #592)", () => {
  const heading = asMap(declarations(blocks(code, ".chat-title")[0]));
  const conversation = blocks(code, ".chat-title:has(> .title-button)");
  expect(conversation).toHaveLength(1);
  expect(asMap(declarations(conversation[0]))["margin-left"]).toBe("-0.4rem");
  // Andere Seitenüberschriften tragen ebenfalls .chat-title und bleiben stehen.
  expect(heading.margin).toBe("0");
  expect(heading["margin-left"]).toBeUndefined();
  expect(heading["min-width"]).toBe("0");
  expect(heading.overflow).toBe("hidden");

  const button = asMap(declarations(blocks(code, ".title-button")[0]));
  expect(button.display).toBe("block");
  expect(button["max-width"]).toBe("100%");
  expect(button["margin-left"]).toBeUndefined();
  expect(button.padding).toBe("0.2rem 0.4rem");
  expect(button.overflow).toBe("hidden");
  expect(button["white-space"]).toBe("nowrap");
  expect(button["text-overflow"]).toBe("ellipsis");
});

test("Titelknopf: der gemeinsame Akzentring liegt vollständig innen (Issue #592)", () => {
  const focus = asMap(declarations(blocks(code, ":focus-visible")[0]));
  expect(focus.outline).toBe("2px solid var(--accent-text)");
  const button = blocks(code, ".title-button:focus-visible");
  expect(button).toHaveLength(1);
  expect(declarations(button[0])).toEqual(["outline-offset: -2px"]);
});

test("Umbenennen: kein leerer Platz vor dem Feld, Rahmen zählt zum Textabstand (Issue #592)", () => {
  const hidden = blocks(code, ".chat-title:has(> .title-button[hidden])");
  expect(hidden).toHaveLength(1);
  expect(declarations(hidden[0])).toEqual(["display: none"]);
  const input = asMap(declarations(blocks(code, ".title-input")[0]));
  expect(input["margin-left"]).toBe("-0.4rem");
  expect(input.padding).toBe("0.2rem calc(0.4rem - 1px)");
  expect(input.border).toBe("1px solid var(--line)");
});
