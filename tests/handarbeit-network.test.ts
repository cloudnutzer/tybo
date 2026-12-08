import { describe, expect, test } from "bun:test";
import { isSafeAddress, pinnedOptions } from "../src/lib/handarbeit/page";
import { runIssues } from "../src/lib/handarbeit/run";
import { harness, htmlResponse, proof, STORE_URL, traderProof } from "./handarbeit-fixture";

const statusProof = (status: number, extra = "") => proof(`- url: ${STORE_URL}\n  status: ${status}${extra}`);
const absentProof = (extra = "") => proof(`- url: ${STORE_URL}\n  enthaelt_nicht: "Kaufen"\n  anker: "Mondgarten"${extra}`);

describe("Unzuverlässige Antworten ändern nichts", () => {
  test.each([429, 500, 503, 401, 403, 407])("HTTP %i ist ein Prüffehler, selbst wenn ausdrücklich erwartet", async status => {
    const h = harness(statusProof(status), { fetcher: async () => htmlResponse("nicht als Händler", status) });
    const [result] = await runIssues([h.issue()], h.deps, false);
    expect(result.category).toBe("Prüfung gescheitert");
    expect(h.writes).toEqual([]);
    expect(h.comments).toEqual([]);
    expect(h.notices).toEqual([]);
  });

  test("Netzfehler wird weder offen noch erledigt; Fehlerdetails bleiben geheim", async () => {
    const h = harness(traderProof, { fetcher: async () => { throw new Error("password=geheim"); } });
    const [result] = await runIssues([h.issue()], h.deps, false);
    expect(result.category).toBe("Prüfung gescheitert");
    expect(h.writes).toEqual([]);
    expect(h.comments).toEqual([]);
    expect(h.output.join("")).not.toContain("geheim");
  });

  test("Zeitlimit umfasst DNS, Header und den ganzen Antwortstrom", async () => {
    for (const stage of ["dns", "headers", "body"]) {
      const never = <T>() => new Promise<T>(() => {});
      const h = harness(traderProof, {
        timeoutMs: 15,
        resolve: stage === "dns" ? () => never<string[]>() : async () => ["93.184.216.34"],
        fetcher: stage === "headers" ? () => never<Response>() : async () => new Response(new ReadableStream({ pull: () => never<void>() })),
      });
      const [result] = await runIssues([h.issue()], h.deps, false);
      expect(result.category).toBe("Prüfung gescheitert");
      expect(result.evidence[0]).toContain("Zeitüberschreitung");
      expect(h.comments).toEqual([]);
    }
  });

  test("Größenlimit auch ohne Content-Length, kein Erfolg aus abgeschnittenem Text", async () => {
    for (const withLength of [true, false]) {
      const h = harness(traderProof, { maxBytes: 10, fetcher: async () => new Response("x".repeat(20), { headers: withLength ? { "Content-Length": "20" } : {} }) });
      const [result] = await runIssues([h.issue()], h.deps, false);
      expect(result.category).toBe("Prüfung gescheitert");
      expect(result.evidence[0]).toContain("Größengrenze");
      expect(h.writes).toEqual([]);
    }
  });

  test.each(["Captcha", "Verify you are human", "Before you continue", "Cookies akzeptieren", "Service unavailable", "Page not found"])("enthaelt_nicht bleibt auf Zwischenseite gescheitert: %s", async message => {
    const h = harness(absentProof(), { fetcher: async () => htmlResponse(`<h1>${message}</h1><p>Mondgarten</p>`) });
    const [result] = await runIssues([h.issue()], h.deps, false);
    expect(result.category).toBe("Prüfung gescheitert");
    expect(h.writes).toEqual([]);
  });

  test("Negativprüfung verlangt 200 und den Seitenanker; gültige Gegenproben", async () => {
    for (const [text, status, expected] of [
      ["Andere Seite", 200, "Prüfung gescheitert"], ["Mondgarten", 404, "Prüfung gescheitert"],
      ["Mondgarten Kaufen", 200, "offen"], ["Mondgarten kostenlos", 200, "erledigt"],
    ] as const) {
      const h = harness(absentProof(), { fetcher: async () => htmlResponse(text, status) });
      const [result] = await runIssues([h.issue()], h.deps, false);
      expect(result.category).toBe(expected);
    }
  });

  test("404 nur aus echter Antwort, Umleitung standardmäßig gesperrt", async () => {
    const h = harness(statusProof(404), { fetcher: async (_url, options) => {
      expect(options.redirect).toBe("manual");
      return new Response(null, { status: 302, headers: { Location: "/error" } });
    } });
    expect((await runIssues([h.issue()], h.deps, false))[0].category).toBe("Prüfung gescheitert");
    expect(h.writes).toEqual([]);
    const soft = harness(statusProof(404), { fetcher: async () => htmlResponse("<h1>Page not found</h1>") });
    expect((await runIssues([soft.issue()], soft.deps, false))[0].category).toBe("Prüfung gescheitert");
    expect(soft.comments).toEqual([]);
  });

  test("erlaubte Umleitung wird einzeln geprüft; Endstatus zählt und Schleife endet", async () => {
    let calls = 0;
    const h = harness(statusProof(404, "\n  umleitung: true"), { fetcher: async () => ++calls === 1
      ? new Response(null, { status: 302, headers: { Location: "/gone" } }) : htmlResponse("Gone", 404) });
    expect((await runIssues([h.issue()], h.deps, false))[0].category).toBe("erledigt");
    expect(calls).toBe(2);
    expect(h.comments[0]).toContain("https://store.example/gone");
    calls = 0;
    const loop = harness(statusProof(404, "\n  umleitung: true"), { fetcher: async () => {
      calls++;
      return new Response(null, { status: 302, headers: { Location: "/loop" } });
    } });
    expect((await runIssues([loop.issue()], loop.deps, false))[0].category).toBe("Prüfung gescheitert");
    expect(calls).toBe(4);
  });

  test.each(["/anderer-pfad", "https://other.example/de/app/mondgarten/id1234567890"])("Negativprüfung erlaubt auch ausdrücklich keinen Wechsel: %s", async location => {
    let calls = 0;
    const h = harness(absentProof("\n  umleitung: true"), { fetcher: async () => {
      calls++;
      return new Response(null, { status: 302, headers: { Location: location } });
    } });
    expect((await runIssues([h.issue()], h.deps, false))[0].category).toBe("Prüfung gescheitert");
    expect(calls).toBe(1);
  });
});

describe("Prüfadressen können das eigene Netz nicht erreichen", () => {
  test.each(["127.0.0.1", "0.0.0.0", "10.0.0.1", "172.16.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "192.0.0.1", "::1", "::", "fe80::1", "fc00::1", "::ffff:127.0.0.1", "2002:7f00:1::"])("sperrt %s auch nach DNS-Auflösung", async address => {
    const h = harness(traderProof, { resolve: async () => [address] });
    expect(isSafeAddress(address)).toBe(false);
    expect((await runIssues([h.issue()], h.deps, false))[0].category).toBe("Prüfung gescheitert");
    expect(h.calls).toEqual([]);
  });

  test("öffentliche und private DNS-Antwort gemischt bleibt gesperrt", async () => {
    const h = harness(traderProof, { resolve: async () => ["93.184.216.34", "127.0.0.1"] });
    expect((await runIssues([h.issue()], h.deps, false))[0].category).toBe("Prüfung gescheitert");
    expect(h.calls).toEqual([]);
  });

  test("direkte IP, abgekürztes IPv4 und Umleitung ins private Netz bleiben gesperrt", async () => {
    for (const url of ["https://127.1/", "https://[::1]/", "https://0x7f000001/"]) {
      const h = harness(proof(`- url: ${url}\n  status: 404`));
      expect((await runIssues([h.issue()], h.deps, false))[0].category).toBe("Prüfung gescheitert");
      expect(h.calls).toEqual([]);
    }
    let calls = 0;
    const h = harness(statusProof(404, "\n  umleitung: true"), { fetcher: async () => {
      calls++;
      return new Response(null, { status: 302, headers: { Location: "https://127.0.0.1/" } });
    } });
    expect((await runIssues([h.issue()], h.deps, false))[0].category).toBe("Prüfung gescheitert");
    expect(calls).toBe(1);
  });

  test("Verbindungsaufbau nutzt geprüfte IP statt erneuter DNS-Auflösung", () => {
    const options = pinnedOptions("93.184.216.34");
    expect(options.agent).toBe(false);
    expect(options.family).toBe(4);
    const values: unknown[] = [];
    options.lookup!("store.example", {}, (...args: unknown[]) => { values.push(...args); });
    expect(values).toEqual([null, "93.184.216.34", 4]);
    expect(() => pinnedOptions("127.0.0.1")).toThrow();
  });
});
