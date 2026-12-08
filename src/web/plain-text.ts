/** Vollständiger Antworttext für native Clients, ohne Markdown-Formatierung. */
import { Parser } from "htmlparser2";
import { Marked } from "marked";
import { stripControlTags } from "./markdown";

const markdown = new Marked({
  gfm: true,
  async: false,
  renderer: {
    html: () => "",
    image({ tokens }) { return this.parser.parseInline(tokens); },
  },
});
const SEPARATORS = new Set(["p", "div", "br", "hr", "li", "blockquote", "pre", "h1", "h2", "h3", "h4", "h5", "h6", "tr", "td", "th"]);

/** Code und Tabelleninhalt bleiben erhalten; Satzzeichen sind weiterhin Inhalt. */
export function toPlainText(source: string): string {
  const parts: string[] = [];
  const separate = (name: string) => { if (SEPARATORS.has(name)) parts.push(" "); };
  const parser = new Parser({
    ontext: text => { parts.push(text); },
    onopentag: separate,
    onclosetag: separate,
  }, { decodeEntities: true });
  // Das Zwischen-HTML wird nur im Speicher gelesen, nie ausgeliefert oder ausgeführt.
  parser.end(markdown.parse(stripControlTags(source), { async: false }));
  return parts.join("").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
}
