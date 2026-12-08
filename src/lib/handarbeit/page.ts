import { lookup } from "node:dns/promises";
import { request, type RequestOptions } from "node:https";
import { BlockList, isIP } from "node:net";
import { Readable } from "node:stream";
import { Parser } from "htmlparser2";
import { isPublicAddress } from "../../setup/network";
import { checkUrl, type ManualCheck } from "./format";

export const PAGE_HEADERS = {
  "User-Agent": "tybo-handarbeit/1.0",
  "Accept-Language": "de-DE,de;q=0.9,en;q=0.5",
  Accept: "text/html, text/plain;q=0.9",
  "Accept-Encoding": "identity",
  "Cache-Control": "no-cache",
};
export type PageFetcher = (url: string, options: { redirect: "manual"; signal: AbortSignal; headers: typeof PAGE_HEADERS; address: string }) => Promise<Response>;
export interface PageDeps {
  fetcher: PageFetcher;
  resolve(host: string): Promise<string[]>;
  timeoutMs: number;
  maxBytes: number;
}
export class PageError extends Error {}

const reserved = new BlockList();
reserved.addSubnet("192.0.0.0", 24);
reserved.addSubnet("192.88.99.0", 24);
// Keine Tunnel- oder Übersetzungsadressen, die ein privates IPv4-Ziel enthalten können.
reserved.addSubnet("2001::", 23, "ipv6");
reserved.addSubnet("2002::", 16, "ipv6");

export function isSafeAddress(address: string): boolean {
  const family = isIP(address);
  return !!family && isPublicAddress(address) && !reserved.check(address, family === 4 ? "ipv4" : "ipv6");
}

/** Der TLS-Name bleibt der Host; die Verbindung nutzt nur die zuvor geprüfte IP. */
export function pinnedOptions(address: string): RequestOptions {
  const family = isIP(address);
  if (!isSafeAddress(address)) throw new PageError("Zieladresse ist nicht öffentlich.");
  return {
    agent: false,
    family,
    lookup: (_host, _options, callback) => callback(null, address, family),
  };
}

/** HTTPS ohne Proxy, Cookie-Speicher, automatische Umleitung oder zweite DNS-Auflösung. */
export const fetchPinned: PageFetcher = (url, options) => new Promise((resolve, reject) => {
  const req = request(url, { ...pinnedOptions(options.address), headers: options.headers, signal: options.signal }, incoming => {
    const headers = new Headers();
    for (const [key, value] of Object.entries(incoming.headers)) {
      if (value !== undefined) headers.set(key, Array.isArray(value) ? value.join(", ") : value);
    }
    const status = incoming.statusCode ?? 502;
    if ([204, 205, 304].includes(status)) {
      incoming.resume();
      resolve(new Response(null, { status, headers }));
    } else {
      // Node und Bun deklarieren unterschiedliche BYOB-Überladungen desselben Web-Streams.
      resolve(new Response(Readable.toWeb(incoming) as unknown as ReadableStream<Uint8Array>, { status, headers }));
    }
  });
  req.on("error", reject);
  req.end();
});

export const defaultPageDeps: PageDeps = {
  fetcher: fetchPinned,
  resolve: async host => (await lookup(host, { all: true })).map(entry => entry.address),
  timeoutMs: 15_000,
  maxBytes: 2 * 1024 * 1024,
};

export const normalizeText = (text: string): string => text.replace(/\u00ad/g, "").replace(/\s+/gu, " ").normalize("NFC").trim();
const removed = new Set(["head", "script", "style", "noscript", "template", "meta", "link"]);
const blocks = new Set(["address", "article", "aside", "blockquote", "br", "div", "dl", "dt", "dd", "fieldset", "footer", "form", "h1", "h2", "h3", "h4", "h5", "h6", "header", "hr", "li", "main", "nav", "ol", "p", "pre", "section", "table", "td", "th", "tr", "ul"]);

/** Serverseitig sichtbarer Text. Keine Skriptausführung und kein CSS-/Browser-Renderer. */
export function visibleText(html: string): string {
  const hidden: boolean[] = [];
  const text: string[] = [];
  const parser = new Parser({
    onopentag(name, attrs) {
      const hide = hidden.at(-1) === true || removed.has(name) || "hidden" in attrs || attrs["aria-hidden"] === "true"
        || /(?:display\s*:\s*none|visibility\s*:\s*hidden)/i.test(attrs.style ?? "");
      hidden.push(hide);
      if (!hide && blocks.has(name)) text.push(" ");
    },
    ontext(value) { if (!hidden.at(-1)) text.push(value); },
    onclosetag(name) {
      const hide = hidden.pop();
      if (!hide && blocks.has(name)) text.push(" ");
    },
  }, { decodeEntities: true });
  parser.end(html);
  return normalizeText(text.join(""));
}

function interstitial(html: string, text: string, status: number): boolean {
  return /captcha|verify (?:that )?you are human|checking your browser|access denied|zugriff verweigert|zustimmung erforderlich|consent required|before you continue|bevor du fortfährst|bevor sie fortfahren|cookies (?:akzeptieren|zulassen)|accept (?:all )?cookies|enable javascript|javascript (?:aktivieren|erforderlich)/i.test(text)
    || /(?:cf-chl-|cf-challenge|g-recaptcha|h-captcha)|<meta\b[^>]*http-equiv\s*=\s*["']?refresh/i.test(html)
    || (status === 200 && /page not found|seite (?:wurde )?nicht gefunden|service unavailable|temporarily unavailable|vorübergehend nicht verfügbar|无法找到你所需的页面/i.test(text));
}

async function bounded<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) throw new PageError("Zeitüberschreitung beim Abruf.");
  let abort: () => void = () => {};
  try {
    return await Promise.race([promise, new Promise<never>((_resolve, reject) => {
      abort = () => reject(new PageError("Zeitüberschreitung beim Abruf."));
      signal.addEventListener("abort", abort, { once: true });
    })]);
  } finally { signal.removeEventListener("abort", abort); }
}

async function readLimited(response: Response, deps: PageDeps, signal: AbortSignal): Promise<string> {
  if (Number(response.headers.get("content-length")) > deps.maxBytes) throw new PageError("Antwort überschreitet die Größengrenze.");
  const encoding = response.headers.get("content-encoding");
  if (encoding && encoding !== "identity") throw new PageError("Unerwartet komprimierte Antwort.");
  const reader = response.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const next = await bounded(reader.read(), signal);
      if (next.done) break;
      bytes += next.value.byteLength;
      if (bytes > deps.maxBytes) throw new PageError("Antwort überschreitet die Größengrenze.");
      chunks.push(next.value);
    }
    return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
  } finally { await reader.cancel().catch(() => {}); }
}

export interface PageResult {
  outcome: "passed" | "open" | "failed";
  url: string;
  status?: number;
  detail: string;
  excerpt: string;
}

export async function checkPage(check: ManualCheck, deps: PageDeps = defaultPageDeps): Promise<PageResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), deps.timeoutMs);
  let current = checkUrl(check.url);
  let status: number | undefined;
  let response: Response | undefined;
  try {
    for (let hop = 0; ; hop++) {
      const host = current.hostname.replace(/^\[|\]$/g, "");
      const addresses = isIP(host) ? [host] : await bounded(deps.resolve(host), controller.signal);
      if (!addresses.length || addresses.some(address => !isSafeAddress(address))) throw new PageError("Zieladresse ist nicht öffentlich.");
      response = await bounded(deps.fetcher(current.href, {
        redirect: "manual", signal: controller.signal, headers: PAGE_HEADERS, address: addresses[0],
      }), controller.signal);
      status = response.status;
      if (response.redirected || (response.url && response.url !== current.href)) throw new PageError("Abruf hat eine ungeprüfte Umleitung ausgeführt.");
      if (status < 300 || status >= 400) break;
      if (!check.allowRedirects) throw new PageError("Umleitung nicht ausdrücklich erlaubt.");
      if (hop >= 3) throw new PageError("Zu viele Umleitungen.");
      const location = response.headers.get("location");
      if (!location) throw new PageError("Umleitung ohne Zieladresse.");
      const next = checkUrl(new URL(location, current).href);
      const original = new URL(check.url);
      if (check.condition.kind === "absent" && (next.host !== original.host || next.pathname !== original.pathname)) {
        throw new PageError("enthaelt_nicht erlaubt keinen Wechsel von Host oder Pfad.");
      }
      await response.body?.cancel();
      response = undefined;
      current = next;
    }
    if (status === 429 || status >= 500 || [401, 403, 407].includes(status)) throw new PageError(`HTTP ${status}: Zielseite nicht verlässlich prüfbar.`);
    const html = await readLimited(response, deps, controller.signal);
    const contentType = response.headers.get("content-type") ?? "";
    // Bei text/plain sind auch Zeichenfolgen wie <script> tatsächlich sichtbarer Text.
    const text = /^text\/plain(?:;|$)/i.test(contentType) ? normalizeText(html) : visibleText(html);
    if (interstitial(html, text, status)) throw new PageError("Captcha-, Zustimmungs- oder Fehlerseite erkannt.");
    const condition = check.condition;
    if (condition.kind !== "status" || check.anchor) {
      if (status !== 200) throw new PageError("Textprüfung braucht eine vollständige Antwort mit HTTP 200.");
      if (!/^(text\/html|application\/xhtml\+xml|text\/plain)(?:;|$)/i.test(contentType)) {
        throw new PageError("Textprüfung braucht eine HTML- oder Textseite.");
      }
    }
    if (check.anchor && !text.includes(normalizeText(check.anchor))) throw new PageError("Ankertext für die Zielseite fehlt.");
    const wanted = condition.kind === "status" ? "" : normalizeText(condition.text);
    const found = wanted ? text.indexOf(wanted) : -1;
    const passed = condition.kind === "status" ? status === condition.status : condition.kind === "contains" ? found >= 0 : found < 0;
    const detail = condition.kind === "status" ? `Erwartet: HTTP ${condition.status}.`
      : condition.kind === "absent" ? `Text ${found < 0 ? "fehlt" : "gefunden"}: „${wanted}“. Anker: „${normalizeText(check.anchor!)}“.`
        : `Text ${found >= 0 ? "gefunden" : "nicht gefunden"}: „${wanted}“.`;
    const start = found >= 0 ? Math.max(0, found - 40) : check.anchor ? Math.max(0, text.indexOf(normalizeText(check.anchor)) - 40) : 0;
    // Kürzen erst bei der Ausgabe, nach dem Maskieren.
    return { outcome: passed ? "passed" : "open", url: current.href, status, detail, excerpt: text.slice(start) };
  } catch (error) {
    return { outcome: "failed", url: current.href, status, detail: error instanceof PageError ? error.message : "Netzwerk-, DNS- oder Antwortfehler beim Abruf.", excerpt: "" };
  } finally {
    clearTimeout(timer);
    controller.abort();
    if (response?.body && !response.body.locked) await response.body.cancel().catch(() => {});
  }
}
