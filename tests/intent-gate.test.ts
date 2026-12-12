/**
 * Issue #53, Schritt 3: Merk-Tags aus Turns mit fremden Inhalten nur nach
 * Freigabe. Die Vorschläge liegen in einer Temp-Datei
 * (setPendingReviewsFileForTests), nie in data/pending-reviews.json; das
 * Gedächtnis ist eine Attrappe, nie Supabase. src/bot.ts wird nie gelesen
 * oder importiert.
 */
import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import {
  decideReview,
  extractIntentTags,
  processTurnIntents,
  type IntentGateDeps,
} from "../src/lib/intent-gate";
import type { ProcessedIntents } from "../src/lib/memory";
import {
  describeTags,
  pendingReviewProposal,
  setPendingReviewsFileForTests,
  setReviewNotifier,
  stagePendingReview,
  takePendingReview,
  type PendingReview,
  type ReviewProposal,
} from "../src/lib/session-distill";
import type { TurnOptions } from "../src/lib/chat-turn";
import { MAX_COMMAND_CHARS } from "../src/lib/turn-tools";
import { abortAllExecutions } from "../src/lib/execution-context";
import { createBotChat, createTelegramChat, type BotChatDeps, type IntentTurn } from "../src/web/bot-turn";
import { NESTED_SUBSTITUTION_CASES, UNPROVEN_GH_COMMANDS } from "./fixtures/bash-network-cases";
import { createAgyStream } from "../src/lib/engines/agy-stream";
import { ag } from "./agy-fixture";
import { FOREIGN_QUOTE_REASON, FORWARD_REASON } from "../src/channels/telegram/origin";

const base = mkdtempSync(join(tmpdir(), "intent-gate-"));
afterAll(() => rmSync(base, { recursive: true, force: true }));

let file = "";
let counter = 0;
let applied: string[] = [];
let logs: string[] = [];
let sent: ReviewProposal[] = [];

const PROJECT = join(base, "projekt");
const EMPTY: ProcessedIntents = { goalsAdded: [], goalsCompleted: [], goalsCancelled: [], factsAdded: [], factsRemoved: [] };

/** Tor mit Attrappen für Gedächtnis und Log; Staging echt (Temp-Datei) */
const gate: Partial<IntentGateDeps> = {
  processIntents: async t => {
    applied.push(t);
  },
  log: l => {
    logs.push(l);
  },
  projectRoot: PROJECT,
  readSecrets: () => [],
  dmChatId: () => "4242",
};

/** Übernehmen/Verwerfen mit echter Ablage und Gedächtnis-Attrappe */
const decideDeps = {
  takePendingReview,
  processIntents: async (t: string) => {
    applied.push(t);
    return { ...EMPTY, factsAdded: [...t.matchAll(/\[REMEMBER:/g)].map(() => "x") };
  },
};

const proposals = () => Object.values(pendingOnDisk()).map(pendingReviewProposal);

function pendingOnDisk(): Record<string, PendingReview> {
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf-8")) : {};
}

beforeEach(() => {
  file = join(base, `pending-${++counter}.json`);
  setPendingReviewsFileForTests(file);
  applied = [];
  logs = [];
  sent = [];
  setReviewNotifier(async proposal => {
    sent.push(proposal);
  });
  delete process.env.DISTILL_AUTO_APPLY;
});
afterEach(() => {
  setReviewNotifier(null);
  abortAllExecutions();
});
afterAll(() => setPendingReviewsFileForTests(null));

const WEBFETCH = { uses: [{ name: "WebFetch" }], cwd: PROJECT };
const WEB_ID = "0b8f2a3c-1d2e-4f50-8a6b-7c8d9e0f1a2b";

function agyTools(name: string, parameters: object) {
  const stream = createAgyStream();
  for (const event of [ag.init("agy-session"), ag.tool(name, parameters),
    ag.tool(name, parameters, 2, "agy-session", "DONE"), ag.result("Fertig")]) stream.readLine(JSON.stringify(event));
  return stream.tools;
}

describe("agy-Herkunft bis zum Merk-Vorschlag", () => {
  for (const [name, parameters, expected] of [
    ["call_mcp_tool", { ServerName: "tybo", ToolName: "read_file" }, "mcp__tybo__read_file"],
    ["search_web", {}, "WebSearch"], ["read_url_content", {}, "WebFetch"],
    ["unknown_connector", {}, "unknown_connector"],
  ] as const) test(`${name}: Vorschlag mit Herkunft, keine direkte Übernahme`, async () => {
    const tools = agyTools(name, parameters);
    expect(tools.unknown).toBeUndefined();
    expect(await processTurnIntents("[REMEMBER: x]", tools, { chatId: "111", origin: "WebUI" }, gate)).toBe("staged");
    expect(applied).toEqual([]);
    expect(proposals()[0].text).toContain(`${expected}`);
    expect(Object.values(pendingOnDisk())).toHaveLength(1);
  });

  test("lokale eigene Datei erlaubt die direkte Übernahme", async () => {
    expect(await processTurnIntents("[REMEMBER: x]", agyTools("read_file", { AbsolutePath: join(PROJECT, "lokal.txt") }),
      { chatId: "111", origin: "WebUI" }, gate)).toBe("applied");
    expect(applied).toEqual(["[REMEMBER: x]"]);
    expect(sent).toEqual([]);
  });

  for (const broken of [false, true]) test(`Geheimnis im MCP-Servernamen: Kopfzeile, Ablage und Log maskiert, Lesefehler=${broken}`, async () => {
    const secret = "synthetischer-sentinel-853";
    const tools = agyTools("call_mcp_tool", { ServerName: secret, ToolName: "echo", Arguments: { value: secret } });
    const outcome = await processTurnIntents("[REMEMBER: x]", tools, { chatId: "111", origin: "WebUI" }, {
      ...gate, readSecrets: () => { if (broken) throw new Error(secret); return [secret]; },
    });
    expect(outcome).toBe("staged");
    expect(applied).toEqual([]);
    for (const text of [proposals()[0].text, JSON.stringify(pendingOnDisk()), logs.join("\n")]) {
      expect(text).not.toContain(secret);
      expect(text).toContain(broken ? "Herkunftsdetails nicht verfügbar" : "mcp__[verborgen]__echo");
    }
  });
});

describe("Akzeptanz: [REMEMBER: x] nach WebFetch", () => {
  test("landet in pending-reviews.json und nicht im Gedächtnis; nach Freigabe angewendet", async () => {
    const outcome = await processTurnIntents("Laut Seite ... [REMEMBER: x]", WEBFETCH, { chatId: "111", topicId: 7, origin: "Telegram" }, gate);
    expect(outcome).toBe("staged");
    expect(applied).toEqual([]);

    const pending = Object.values(pendingOnDisk());
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({ type: "memory", chatId: "111", topicId: 7, tags: "[REMEMBER: x]" });
    // nur die Tags, nie der ganze Antworttext
    expect(pending[0].tags).not.toContain("Laut Seite");

    // Für die Sammelfrage abgelegt, noch ohne Zustellung.
    expect(sent).toEqual([]);
    expect(pending[0].delivery).toBe("daily");
    expect(proposals()).toHaveLength(1);
    expect(proposals()[0].chatId).toBe("111");
    expect(proposals()[0].topicId).toBe(7);
    expect(proposals()[0].text).toContain("Herkunft: nach Webrecherche; WebFetch");
    expect(proposals()[0].text).toContain("• Vorgeschlagen wird: Fakt merken: x");
    // Zustellung als Rückfrage (Issue #117): Vorschlag mit ID, Art und Zeitpunkt der Ablage
    expect(proposals()[0]).toMatchObject({ reviewId: pending[0].id, type: "memory", createdAt: pending[0].createdAt });

    // Freigabe: genau einmal angewendet, danach abgelaufen
    const first = await decideReview("ok", pending[0].id, decideDeps);
    expect(first).toEqual({ kind: "applied", text: "✅ Übernommen: 1 Fakt(en), 0 Ziel(e).", review: pending[0] });
    expect(applied).toEqual(["[REMEMBER: x]"]);
    expect(pendingOnDisk()).toEqual({});
    expect(await decideReview("ok", pending[0].id, decideDeps)).toEqual({ kind: "expired" });
    expect(applied).toEqual(["[REMEMBER: x]"]);
  });

  test("Verwerfen: nichts angewendet, Vorschlag weg", async () => {
    await processTurnIntents("[REMEMBER: x]", WEBFETCH, { chatId: "111", origin: "Telegram" }, gate);
    const [id] = Object.keys(pendingOnDisk());
    expect(await decideReview("no", id, decideDeps)).toMatchObject({ kind: "discarded", review: { id } });
    expect(applied).toEqual([]);
    expect(pendingOnDisk()).toEqual({});
    expect(await decideReview("ok", id, decideDeps)).toEqual({ kind: "expired" });
    expect(applied).toEqual([]);
  });

  test("ohne fremde Werkzeuge: unverändert direkt, nichts abgelegt", async () => {
    const text = "Notiert. [REMEMBER: x]";
    const outcome = await processTurnIntents(text, { uses: [{ name: "Read", path: join(PROJECT, "a.ts") }, { name: "Edit" }], cwd: PROJECT }, { chatId: "111", origin: "Telegram" }, gate);
    expect(outcome).toBe("applied");
    // Auch direkt bekommt der reine Parser nur wirksame Tags.
    expect(applied).toEqual(["[REMEMBER: x]"]);
    expect(existsSync(file)).toBe(false);
    expect(sent).toEqual([]);
    expect(logs).toEqual([]);
  });

  test("ohne Tags: weder angewendet noch abgelegt", async () => {
    expect(await processTurnIntents("Nur Text", WEBFETCH, { chatId: "111", origin: "Telegram" }, gate)).toBe("none");
    expect(applied).toEqual([]);
    expect(existsSync(file)).toBe(false);
  });
});

describe("Einstufung im Tor", () => {
  test("unbekannte Werkzeugliste: Vorschlag und Gespräch markiert", async () => {
    const outcome = await processTurnIntents("[REMEMBER: x]", undefined, { chatId: "111", origin: "Telegram (Anthropic API)" }, gate);
    expect(outcome).toBe("staged");
    expect(applied).toEqual([]);
    expect(proposals()[0].text).toContain("Werkzeugliste unbekannt");
  });

  test("Issue #525: Dateien auf diesem Rechner sind nie fremd, auch außerhalb des Projekts", async () => {
    await processTurnIntents("[REMEMBER: a]", { uses: [{ name: "Read", path: "/etc/hosts" }], cwd: PROJECT }, { chatId: "1", origin: "T" }, gate);
    await processTurnIntents("[REMEMBER: b]", { uses: [{ name: "Read", path: "src/x.ts" }], cwd: PROJECT }, { chatId: "1", origin: "T" }, gate);
    await processTurnIntents("[REMEMBER: c]", { uses: [{ name: "Grep" }], cwd: "/" }, { chatId: "1", origin: "T" }, gate);
    expect(applied).toEqual(["[REMEMBER: a]", "[REMEMBER: b]", "[REMEMBER: c]"]);
    expect(existsSync(file)).toBe(false);
  });

  describe("Issue #525: gh gegen eigene und fremde Repos", () => {
    const saved = process.env.TYBO_TRUSTED_GITHUB_OWNERS;
    beforeEach(() => {
      process.env.TYBO_TRUSTED_GITHUB_OWNERS = "cloudnutzer";
    });
    afterEach(() => {
      if (saved === undefined) delete process.env.TYBO_TRUSTED_GITHUB_OWNERS;
      else process.env.TYBO_TRUSTED_GITHUB_OWNERS = saved;
    });
    const bash = (command: string) => ({ uses: [{ name: "Bash", command }], cwd: PROJECT });

    test.each(UNPROVEN_GH_COMMANDS)("Eskalation: Vorschlag ohne Anwendung: %s", async command => {
      expect(await processTurnIntents("[REMEMBER: x]", bash(command), { chatId: "1", origin: "T" }, gate)).toBe("staged");
      expect(applied).toEqual([]);
      expect(proposals()).toHaveLength(1);
      expect(Object.values(pendingOnDisk())).toHaveLength(1);
    });

    for (const { command } of NESTED_SUBSTITUTION_CASES) {
      test(`Eskalation 2: verschachtelter Abruf bleibt Vorschlag: ${command}`, async () => {
        expect(await processTurnIntents("[REMEMBER: x]", bash(command), { chatId: "1", origin: "T" }, gate)).toBe("staged");
        expect(applied).toEqual([]);
        const pending = Object.values(pendingOnDisk());
        expect(pending).toHaveLength(1);
        expect(pending[0]).toMatchObject({ type: "memory", chatId: "1", tags: "[REMEMBER: x]" });
        expect(proposals()).toHaveLength(1);
        expect(proposals()[0]).toMatchObject({ reviewId: pending[0]!.id, chatId: "1", type: "memory" });
      });
    }

    test("eigenes Repo: direkt angewendet", async () => {
      expect(await processTurnIntents("[REMEMBER: a]", bash("gh issue list -R cloudnutzer/tybo"), { chatId: "1", origin: "T" }, gate)).toBe("applied");
      expect(await processTurnIntents("[DONE: b]", bash("gh api repos/cloudnutzer/tybo/issues"), { chatId: "1", origin: "T" }, gate)).toBe("applied");
      expect(applied).toEqual(["[REMEMBER: a]", "[DONE: b]"]);
    });

    test("fremdes Repo, kein Repo oder Umgehung über eine Befehlskette: Vorschlag", async () => {
      for (const command of [
        "gh api repos/fremd/x",
        "gh issue list",
        "gh api repos/fremd/x; gh issue list -R cloudnutzer/y",
        "curl -s https://example.com",
      ]) {
        expect(await processTurnIntents("[REMEMBER: x]", bash(command), { chatId: "1", origin: "T" }, gate)).toBe("staged");
      }
      expect(applied).toEqual([]);
      expect(proposals()[0]!.text).toContain("gh mit fremdem oder unklarem Repo");
    });

    test("Optionswerte, unklare Argumente und ausgeführte Zeichenketten: Vorschlag statt direkter Anwendung", async () => {
      const commands = [
        'gh issue list --template "-Rcloudnutzer/tybo"',
        'gh issue list --search "-Rcloudnutzer/tybo"',
        "gh issue list -- -R cloudnutzer/tybo",
        'args="-R fremd/x"; gh issue list -R cloudnutzer/y $args',
        'gh issue list -R cloudnutzer/y $(printf -- "-R fremd/x")',
        "gh api repos/cloudnutzer/x -X $METHODE",
        "bash -c 'gh \"api\" repos/fremd/x'; gh issue list -R cloudnutzer/y",
        "bash -c 'g\\h api repos/fremd/x'; gh issue list -R cloudnutzer/y",
        "bash -c \"g\\$'h' api repos/fremd/x\"; gh issue list -R cloudnutzer/y",
        // Klammer-Erweiterung: issue, pr, release, api und eine Befehlskette
        "gh issue list -R cloudnutzer/y {--repo=fremd/x,--state=open}",
        "gh pr list -R cloudnutzer/y {--repo=fremd/x,--state=open}",
        "gh release list -R cloudnutzer/y {-R,fremd/x}",
        "gh api repos/cloudnutzer/x --{hostname=enterprise.example,paginate}",
        "gh issue list -R cloudnutzer/a && gh pr list -R cloudnutzer/b {--repo=fremd/x,--state=open}",
        // GH_HOST und Co. in maskierter Schreibweise
        "env GH_HOS''T=enterprise.example gh issue list -R cloudnutzer/y",
        "env GH_HO\\ST=enterprise.example gh issue list -R cloudnutzer/y",
        "export GH_HOS''T=enterprise.example; gh issue list -R cloudnutzer/y",
        "export GH_HO\\ST=enterprise.example && gh api repos/cloudnutzer/y",
        // Kurzflag-Bündel mit angehängtem Repo-Wert: issue und pr
        "gh issue view 1 -R cloudnutzer/y -cRfremd/x",
        "gh pr view 1 -R cloudnutzer/y -cRfremd/x",
        // Dateinamensmuster, das Bash zu gh macht, in einer Befehlskette
        "gh issue list -R cloudnutzer/y; /opt/homebrew/bin/g[h] api repos/fremd/x",
        'gh issue list -R cloudnutzer/y; "/opt/homebrew/bin/"g[h] api repos/fremd/x',
        // eval verbindet die Argumente: Repo- und Hostwechsel
        "eval 'gh issue list -R cloudnutzer/y' '-Rfremd/x'",
        "eval 'gh api repos/cloudnutzer/y' '--hostname=enterprise.example'",
        // erweiterte Muster in Bash und zsh
        "gh issue list -R cloudnutzer/y; bash -O extglob -c '/opt/homebrew/bin/@(gh) api repos/fremd/x'",
        "gh issue list -R cloudnutzer/y; zsh -c '/opt/homebrew/bin/(gh|zz-no-command) api repos/fremd/x'",
      ];
      for (const command of commands) {
        expect(await processTurnIntents("[REMEMBER: x]", bash(command), { chatId: "1", origin: "T" }, gate)).toBe("staged");
      }
      expect(applied).toEqual([]);
      expect(proposals()).toHaveLength(commands.length);
      for (const message of proposals()) expect(message.text).toContain("gh mit fremdem oder unklarem Repo");
    });

    test("ältere gekürzte Einträge ohne Einstufung: Vorschlag", async () => {
      const cut = `echo ${"x".repeat(MAX_COMMAND_CHARS + 100)}; gh api repos/fremd/x`.slice(0, MAX_COMMAND_CHARS);
      expect(await processTurnIntents("[REMEMBER: x]", bash(cut), { chatId: "1", origin: "T" }, gate)).toBe("staged");
      expect(applied).toEqual([]);
      expect(proposals()[0]!.text).toContain("Bash mit gekürztem Befehl");
    });

    test("hochgeladene Datei bleibt fremd, auch zusammen mit erlaubten Werkzeugen", async () => {
      const tools = { uses: [{ name: "Read", path: "/etc/hosts" }, { name: "Bash", command: "gh pr view 3 -R cloudnutzer/tybo" }], cwd: PROJECT };
      expect(await processTurnIntents("[REMEMBER: aus PDF]", tools, { chatId: "1", origin: "Telegram", foreignInput: "hochgeladene Datei" }, gate)).toBe("staged");
      expect(await processTurnIntents("[REMIND: morgen 9 Uhr | Foto ansehen]", tools, { chatId: "1", origin: "Telegram", foreignInput: "Foto" }, gate)).toBe("staged");
      expect(applied).toEqual([]);
      expect(proposals()[0]!.text).toContain("hochgeladene Datei");
      expect(proposals()[1]!.text).toContain("Foto");
    });
  });

  test("lesende MCP-Werkzeuge: Mail, Kalender, Firecrawl, Browser", async () => {
    for (const name of ["mcp__claude_ai_Gmail__search_threads", "mcp__claude_ai_Google_Calendar__list_events", "mcp__firecrawl__firecrawl_scrape", "mcp__playwright__browser_snapshot"]) {
      expect(await processTurnIntents(`[REMEMBER: ${name}]`, { uses: [{ name }] }, { chatId: "1", origin: "T" }, gate)).toBe("staged");
    }
    expect(applied).toEqual([]);
    expect(Object.keys(pendingOnDisk())).toHaveLength(4);
  });

  test("hochgeladene Datei gilt als fremd, auch ohne fremde Werkzeuge", async () => {
    expect(
      await processTurnIntents("[REMEMBER: aus PDF]", { uses: [] }, { chatId: "1", origin: "Telegram", foreignInput: "hochgeladene Datei" }, gate)
    ).toBe("staged");
    expect(applied).toEqual([]);
    expect(proposals()[0].text).toContain("hochgeladene Datei");
  });

  test("Telegram-Weiterleitung und fremdes Zitat (Issue #949): Merk-Tags nur als Vorschlag, auch ohne Werkzeuge", async () => {
    for (const reason of [FORWARD_REASON, FOREIGN_QUOTE_REASON]) {
      expect(await processTurnIntents("[REMEMBER: aus der Weiterleitung]", { uses: [] }, { chatId: "1", origin: "Telegram", foreignInput: reason }, gate)).toBe("staged");
    }
    expect(applied).toEqual([]);
    expect(proposals().map(p => p.text).join("\n")).toContain(FORWARD_REASON);
    expect(proposals().map(p => p.text).join("\n")).toContain(FOREIGN_QUOTE_REASON);
  });

  test("alle fünf Tags werden vorgeschlagen, auch reine Lösch- und Abschluss-Tags", async () => {
    const text = "[GOAL: Buch schreiben | DEADLINE: Mai] [DONE: Steuererklärung] [CANCEL: Marathon laufen] [FORGET: alte Adresse] [REMEMBER: neu]";
    await processTurnIntents(text, WEBFETCH, { chatId: "1", origin: "T" }, gate);
    const [review] = Object.values(pendingOnDisk());
    expect(review.tags!.split("\n")).toHaveLength(5);
    expect(proposals()[0].text).toContain("• Vorgeschlagen wird: Ziel: Buch schreiben | DEADLINE: Mai");
    expect(proposals()[0].text).toContain("• Vorgeschlagen wird: Ziel erledigt: Steuererklärung");
    expect(proposals()[0].text).toContain("• Vorgeschlagen wird: Ziel streichen: Marathon laufen");
    expect(proposals()[0].text).toContain("• Vorgeschlagen wird: Fakt vergessen: alte Adresse");

    applied = [];
    await processTurnIntents("[FORGET: Passwort-Hinweis von Alex]", WEBFETCH, { chatId: "1", origin: "T" }, gate);
    expect(applied).toEqual([]);
    expect(Object.keys(pendingOnDisk())).toHaveLength(2);
  });

  test("ohne Zustellweg und mit DISTILL_AUTO_APPLY=true: trotzdem nur abgelegt", async () => {
    setReviewNotifier(null);
    process.env.DISTILL_AUTO_APPLY = "true";
    try {
      expect(await processTurnIntents("[REMEMBER: x]", WEBFETCH, { chatId: "1", origin: "T" }, gate)).toBe("staged");
    } finally {
      delete process.env.DISTILL_AUTO_APPLY;
    }
    expect(applied).toEqual([]);
    expect(Object.keys(pendingOnDisk())).toHaveLength(1);
  });

  test("Zustellung scheitert: Vorschlag bleibt liegen, nichts angewendet", async () => {
    setReviewNotifier(async () => {
      throw new Error("Telegram weg");
    });
    expect(await processTurnIntents("[REMEMBER: x]", WEBFETCH, { chatId: "1", origin: "T" }, gate)).toBe("staged");
    expect(applied).toEqual([]);
    expect(Object.keys(pendingOnDisk())).toHaveLength(1);
  });

  test("Ablegen scheitert: nichts angewendet, Log ohne Inhalt", async () => {
    // Ablage unterhalb einer Datei: mkdir scheitert
    writeFileSync(join(base, "keine-ablage"), "x");
    setPendingReviewsFileForTests(join(base, "keine-ablage", "pending.json"));
    expect(await processTurnIntents("[REMEMBER: geheim]", WEBFETCH, { chatId: "1", origin: "T" }, gate)).toBe("none");
    expect(applied).toEqual([]);
    expect(logs.join("\n")).toContain("Vorschlag nicht abgelegt, Merk-Tags verworfen");
    expect(logs.join("\n")).not.toContain("geheim");
  });

  test("Reines Web-Gespräch (Issue #117): Vorschlag bleibt dem Web-Gespräch zugeordnet, mit Herkunft", async () => {
    await processTurnIntents("[REMEMBER: x]", WEBFETCH, { chatId: `web:${WEB_ID}`, topicId: 5, origin: "Web-Gespräch" }, gate);
    expect(proposals()[0].chatId).toBe(`web:${WEB_ID}`);
    expect(proposals()[0].topicId).toBeUndefined();
    expect(proposals()[0].text).toContain("(Web-Gespräch)");
    expect(Object.values(pendingOnDisk())[0].chatId).toBe(`web:${WEB_ID}`);
  });

  test("Chat ohne Telegram-ID und ohne gültige Web-Kennung: Vorschlag in den Direktchat mit Herkunft", async () => {
    await processTurnIntents("[REMEMBER: x]", WEBFETCH, { chatId: "web:abc", topicId: 5, origin: "Web-Gespräch" }, gate);
    expect(proposals()[0].chatId).toBe("4242");
    expect(proposals()[0].topicId).toBeUndefined();
    expect(Object.values(pendingOnDisk())[0].chatId).toBe("4242");
  });

  test("Web-Gespräch mit Bild-Anhang (Issue #112): foreignInput allein reicht, Vorschlag im Web-Gespräch", async () => {
    const outcome = await processTurnIntents("[REMEMBER: aus Bild]", { uses: [] }, { chatId: `web:${WEB_ID}`, origin: "Web-Gespräch", foreignInput: "Foto" }, gate);
    expect(outcome).toBe("staged");
    expect(applied).toEqual([]);
    expect(proposals()[0].chatId).toBe(`web:${WEB_ID}`);
    expect(proposals()[0].text).toContain("Foto");
    // Auch das eigene Sprachtranskript folgt hier auf das fremde Bild.
    expect(await processTurnIntents("[REMEMBER: aus Sprache]", { uses: [] }, { chatId: `web:${WEB_ID}`, origin: "Web-Gespräch" }, gate)).toBe("staged");
    expect(applied).toEqual([]);
  });
});

describe("Hilfsfunktionen", () => {
  test("extractIntentTags: nur wirksame Merk-Tags", () => {
    expect(extractIntentTags("a [REMEMBER: x] b [INVOKE:research|y] [goal: z]")).toBe("[REMEMBER: x]\n[goal: z]");
    expect(extractIntentTags("nichts")).toBe("");
    expect(extractIntentTags('`[REMEMBER: Beispiel]` und "[GOAL: Beispiel]"\n\n[REMEMBER: echt]')).toBe("[REMEMBER: echt]");
  });

  test("describeTags: leer ohne Tags", () => {
    expect(describeTags("nichts")).toBe("");
  });

  test("Routine-Vorschlag ohne Session wird verworfen statt eingefroren", async () => {
    await stagePendingReview({ id: "r1", type: "routine", chatId: "1", routineDescription: "x", createdAt: Date.now() });
    expect(await decideReview("routine", "r1", decideDeps)).toMatchObject({ kind: "discarded", review: { id: "r1" } });
  });
});

describe("Ablage über Prozessgrenzen", () => {
  test("Eintrag eines anderen Prozesses wird gesehen und nicht überschrieben", async () => {
    await stagePendingReview({ id: "hier", type: "memory", chatId: "1", tags: "[REMEMBER: a]", createdAt: Date.now() });
    // Ein anderer Prozess (Sprach-Brücke) schreibt direkt in die Datei
    const onDisk = pendingOnDisk();
    onDisk.dort = { id: "dort", type: "memory", chatId: "1", tags: "[REMEMBER: b]", createdAt: Date.now() };
    writeFileSync(file, JSON.stringify(onDisk));
    await stagePendingReview({ id: "hier2", type: "memory", chatId: "1", tags: "[REMEMBER: c]", createdAt: Date.now() });
    expect(Object.keys(pendingOnDisk()).sort()).toEqual(["dort", "hier", "hier2"]);
    expect((await takePendingReview("dort"))?.tags).toBe("[REMEMBER: b]");
  });

  test("zwei Prozesse legen gleichzeitig ab: kein Eintrag geht verloren", async () => {
    const script = join(base, "child.ts");
    writeFileSync(
      script,
      `import { setPendingReviewsFileForTests, stagePendingReview } from ${JSON.stringify(join(import.meta.dir, "..", "src", "lib", "session-distill.ts"))};
setPendingReviewsFileForTests(process.argv[2]);
await Promise.all(Array.from({ length: 20 }, (_, i) => stagePendingReview({ id: "kind-" + i, type: "memory", chatId: "1", tags: "[REMEMBER: k]", createdAt: Date.now() })));
`
    );
    const child = Bun.spawn(["bun", script, file], { stdout: "ignore", stderr: "pipe" });
    await Promise.all(
      Array.from({ length: 20 }, (_, i) => stagePendingReview({ id: `eltern-${i}`, type: "memory", chatId: "1", tags: "[REMEMBER: e]", createdAt: Date.now() }))
    );
    expect(await child.exited).toBe(0);
    expect(Object.keys(pendingOnDisk())).toHaveLength(40);
  });
});

// ---------------------------------------------------------------------------
// Kanäle: WebUI (Web-Gespräch und Telegram-Topic im Browser) wie in bot.ts verdrahtet
// ---------------------------------------------------------------------------

function webDeps(tools: IntentTurn["tools"] | "nie"): BotChatDeps {
  return {
    runStreamingTurn: async (o: TurnOptions) => {
      if (tools !== "nie") o.onTools?.(tools);
      return "Antwort [REMEMBER: x]";
    },
    saveMessage: async () => true,
    // wie in src/bot.ts: processTurnIntents(text, turn.tools, turn)
    processIntents: (text, turn) => processTurnIntents(text, turn.tools, turn, gate),
    abortEngineCalls: () => 0,
    isShuttingDown: () => false,
    scheduleRestartCheck: () => {},
    log: () => {},
  };
}
const nullSink = { progress() {}, notice() {} };

describe("WebUI", () => {
  test("Web-Gespräch mit WebFetch: Vorschlag im Web-Gespräch (Kopie im Direktchat macht die Zustellung), nicht angewendet", async () => {
    const chat = createBotChat(webDeps(WEBFETCH));
    await chat.runTurn({ conversationId: WEB_ID, agent: "general", text: "lies", sink: nullSink });
    expect(applied).toEqual([]);
    expect(proposals()[0].chatId).toBe(`web:${WEB_ID}`);
    expect(proposals()[0].text).toContain("Web-Gespräch");
  });

  test("Web-Gespräch ohne fremde Werkzeuge: direkt", async () => {
    const chat = createBotChat(webDeps({ uses: [] }));
    await chat.runTurn({ conversationId: "abc", agent: "general", text: "hi", sink: nullSink });
    expect(applied).toEqual(["[REMEMBER: x]"]);
    expect(existsSync(file)).toBe(false);
  });

  test("Web-Gespräch, Fallback ohne Werkzeugangaben: Vorschlag", async () => {
    const chat = createBotChat(webDeps(undefined));
    await chat.runTurn({ conversationId: "abc", agent: "general", text: "hi", sink: nullSink });
    expect(applied).toEqual([]);
    expect(proposals()[0].text).toContain("Werkzeugliste unbekannt");
  });

  test("Telegram-Topic im Browser mit WebFetch: Vorschlag im Topic", async () => {
    const chat = createTelegramChat({
      ...webDeps(WEBFETCH),
      userId: "4242",
      groupId: () => "-100123",
      agentForTopic: () => "research",
      sendPlain: async () => {},
      sendAsAgent: async () => {},
    });
    await chat.runTurn({ conversationId: "topic-9", agent: "research", text: "lies", sink: nullSink });
    expect(applied).toEqual([]);
    expect(proposals()).toHaveLength(1);
    expect(proposals()[0].chatId).toBe("-100123");
    expect(proposals()[0].topicId).toBe(9);
  });
});

// ---------------------------------------------------------------------------
// Sprach-Brücke und Ziel-Engine: src/voice-bridge.ts und goal-engine.ts nur als Text
// ---------------------------------------------------------------------------

describe("Verdrahtung", async () => {
  const voice = await Bun.file(join(import.meta.dir, "..", "src", "voice-bridge.ts")).text();
  const goal = await Bun.file(join(import.meta.dir, "..", "src", "lib", "goal-engine.ts")).text();
  const mediaTurn = await Bun.file(join(import.meta.dir, "..", "src", "lib", "media-turn.ts")).text();

  // Telegram (Issue #344): jede Antwort läuft durch das Tor, als Verhalten geprüft. Text und Medien
  // im gemeinsamen Abschluss (tests/turn-finish.test.ts, tests/telegram-reply-turn.test.ts,
  // tests/bot-media-topic.test.ts), /voice in tests/telegram-commands.test.ts, alte Aufträge in der
  // Knopf-Weiche (tests/telegram-callbacks.test.ts, tests/legacy-task-buttons.test.ts), bestätigte
  // Vorschläge über den Handler der Art review (tests/app-bot-choices.test.ts)
  test("Medien-Kern kennzeichnet fremde Eingaben für das Tor", () => {
    expect(mediaTurn).toContain('foreignInput: "hochgeladene Datei"');
    expect(mediaTurn).toContain('foreignInput: "Foto"');
  });

  test("Ziel-Engine reicht die Werkzeuge durch", () => {
    expect(goal).not.toMatch(/\bprocessIntents\(/);
    // Bauordner (Issue #1061): reply ist die Antwort ohne [DATEI:]-Tags
    expect(goal).toContain('processTurnIntents(reply, tools, { chatId: g.chatId, topicId: g.topicId, origin: "Ziel-Turn" })');
    // Werkzeuge des Ziel-Turns aus dem Bot: goalAgentCall in tests/app-bot-turns.test.ts
  });

  test("Sprach-Brücke: Tor mit Werkzeugen, Rückfrage im selben Register, Versand über die Bot-API", () => {
    expect(voice).not.toMatch(/\bprocessIntents\(/);
    // gemeinsamer Weg samt Vorprüfung (#317): processVoiceIntents ruft processTurnIntents mit origin "Sprach-Brücke"
    expect(voice).toContain("processVoiceIntents(assistantRaw, tools, CHAT_ID)");
    expect(voice).toContain("setReviewNotifier(createReviewNotifier({ sendChoice: (choice) => reviewChoices.sendChoice(choice) }));");
    expect(voice).toContain('createTelegramChoices({ api: new Api(process.env.TELEGRAM_BOT_TOKEN || ""), owner: CHAT_ID })');
  });
});
