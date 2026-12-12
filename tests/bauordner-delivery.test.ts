/**
 * Issue #1061 (Bauordner, Entscheidung 0035): Dateien aus dem Bauordner in den
 * Chat (src/lib/bauordner-delivery.ts). takeBuildFiles nimmt [DATEI: <pfad>]
 * aus der Antwort und prüft den Pfad, deliver schickt eine Kopie über die
 * Outbox in das Gespräch.
 *
 * Angenommen wird nur eine gewöhnliche, nicht leere Datei bis 50 MB, deren
 * echter Pfad im Bauordner liegt und nicht in dessen Unterordner .tybo,
 * höchstens fünf je Antwort. Ohne eingeschalteten Bauordner bleibt jede
 * Antwort zeichengleich.
 *
 * Was es im Bauordner nicht gibt, bekommt einen einzigen Satz: fehlend,
 * außerhalb, Symlink oder „..“ nach außen. Die Antwort verrät so nicht, ob
 * es eine Datei außerhalb gibt. Aus der Antwort verschwindet nur der Tag
 * (samt seiner Zeile, wenn sonst nichts darauf steht); der übrige Text bleibt
 * zeichengleich, auch Codeblöcke, Einrückungen und Leerraum am Zeilenende.
 *
 * Je Test frische Temp-Ordner: der Bauordner, ein Ordner daneben
 * („außerhalb“), die Ablage für die Kopien und ein Home für die Gegenprobe.
 * Stand des Bauordners, Versand und Log sind Attrappen; realpath und stat
 * bleiben echt, außer wo ein Test es sagt. Nichts geht an Telegram oder ins
 * Netz, src/bot.ts wird nie geladen.
 *
 * Die Gegenprobe nimmt statt der Attrappe den Stand des Prozesses und
 * schaltet den Bauordner dafür über die Umgebung ein: Home im Temp-Ordner,
 * Betrieb „nur Dateien“, so liest der Test keine Claude-Einstellungen des
 * Rechners. Versand, Ablage und Log bleiben auch dort Attrappen.
 *
 * Die benannte Pipe für den Austausch nach der Prüfung legt mkfifo an; der
 * Test dazu hat ein eigenes knappes Zeitlimit, damit ein Rückfall (deliver
 * wartet auf einen Schreiber) als Fehlschlag sichtbar wird und nicht als
 * Hänger.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  closeSync,
  constants,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, sep } from "node:path";
import { BRAND } from "../src/brand";
import {
  BUILD_FOLDER_COMMANDS,
  BUILD_FOLDER_ENABLED,
  BUILD_FOLDER_ENV_NAMES,
  BUILD_FOLDER_PATH,
  BUILD_FOLDER_STATE_DIR,
  buildFolderPromptSection,
  currentBuildFolder,
  type BuildFolderState,
} from "../src/lib/bauordner";
import { takeBuildFiles, type BuildFileDeps, type BuildFileTarget } from "../src/lib/bauordner-delivery";
import type { SendAndRecordInput } from "../src/lib/outbox";
import { isolateShellEnv } from "./shell-env";

// Ohne diese Variablen ist der Bauordner im Prozess aus. Die Preload-Datei entfernt sie; ohne sie sorgt die Datei selbst dafür.
isolateShellEnv(Object.fromEntries(BUILD_FOLDER_ENV_NAMES.map(name => [name, undefined])));
// Ein laufender tybo vererbt seinen Projektordner (GO_PROJECT_ROOT) an Unterprozesse, und die Preload-Datei lässt ihn stehen.
// Der Stand des Bauordners schützte diesen Ordner sonst mit: kein Test soll am Ordner eines laufenden Bots hängen.
isolateShellEnv({ GO_PROJECT_ROOT: undefined });

const GROUP = "-100777";
const DM = "4711";
/** Web-Direktchat und reines Web-Gespräch, wie isWebChatId sie erkennt */
const WEB_DM = "web";
const WEB = "web:0c1a2b3c-0000-4000-8000-000000000000";
const MB = 1024 * 1024;

type SendResult = Awaited<ReturnType<BuildFileDeps["send"]>>;
const OK: SendResult = { sent: true, recorded: true };
const FAILED: SendResult = { sent: false, recorded: false, error: { kind: "send", message: "Telegram 500" } };

/** Ein Aufruf der Versand-Attrappe; content ist der Inhalt der Kopie in diesem Augenblick */
interface Sent {
  input: SendAndRecordInput;
  content?: string;
}

/** Echter Pfad des Bauordners */
let bau = "";
/** Ordner daneben, gehört nicht zum Bauordner */
let aussen = "";
/** Ablage für die Kopien vor dem Versand (stagingDir) */
let ablage = "";
/** Home für die Gegenprobe mit dem Stand des Prozesses */
let heim = "";
let sends: Sent[] = [];
let logs: string[] = [];
/** Ergebnis der Versand-Attrappe; darf auch werfen */
let sendResult: (input: SendAndRecordInput) => SendResult = () => OK;

beforeEach(() => {
  // realpath: unter macOS ist der Temp-Ordner ein Symlink nach /private
  bau = realpathSync(mkdtempSync(join(tmpdir(), "tybo-bauordner-")));
  aussen = realpathSync(mkdtempSync(join(tmpdir(), "tybo-ausserhalb-")));
  ablage = realpathSync(mkdtempSync(join(tmpdir(), "tybo-ablage-")));
  heim = realpathSync(mkdtempSync(join(tmpdir(), "tybo-heim-")));
  // Der Unterordner ist das Zeichen, dass die Einrichtung den Bauordner angelegt hat
  mkdirSync(join(bau, BUILD_FOLDER_STATE_DIR));
  sends = [];
  logs = [];
  sendResult = () => OK;
});
afterEach(() => {
  for (const dir of [bau, aussen, ablage, heim]) rmSync(dir, { recursive: true, force: true });
});

/** Setzt Variablen für die Dauer von run und stellt danach den alten Zustand wieder her */
async function withEnv<T>(values: Record<string, string | undefined>, run: () => T | Promise<T>): Promise<T> {
  const saved = Object.keys(values).map(name => [name, process.env[name]] as const);
  const apply = (name: string, value: string | undefined) => {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  };
  try {
    for (const [name, value] of Object.entries(values)) apply(name, value);
    return await run();
  } finally {
    for (const [name, value] of saved) apply(name, value);
  }
}

/** Über die Umgebung eingeschaltet wie im Betrieb; „nur Dateien“ liest keine Claude-Einstellungen des Rechners */
const enabled = (): Record<string, string | undefined> => ({
  HOME: heim, [BUILD_FOLDER_ENABLED]: "true", [BUILD_FOLDER_PATH]: bau, [BUILD_FOLDER_COMMANDS]: "aus",
});

function state(over: Partial<BuildFolderState> = {}): BuildFolderState {
  return {
    enabled: true,
    active: true,
    problem: null,
    path: bau,
    alias: null,
    commands: "files",
    commandsOff: false,
    commandsReason: "",
    packages: false,
    platform: process.platform,
    ...over,
  };
}

/** Versand, Ablage und Log als Attrappen, ohne Stand */
function fakes(): Pick<BuildFileDeps, "send" | "stagingDir" | "log"> {
  return {
    send: async input => {
      sends.push({ input, ...(input.file ? { content: readFileSync(input.file, "utf8") } : {}) });
      return sendResult(input);
    },
    stagingDir: ablage,
    log: line => {
      logs.push(line);
    },
  };
}

/** Eingeschalteter Bauordner mit Attrappen; realpath und stat bleiben echt */
function deps(over: Partial<BuildFileDeps> = {}): Partial<BuildFileDeps> {
  return { state: () => state(), ...fakes(), ...over };
}

/** Datei anlegen (ohne Angabe im Bauordner), liefert ihren Pfad */
function file(name: string, content: string | Buffer = "<h1>Hallo</h1>", base = bau): string {
  const path = join(base, name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
  return path;
}

const tag = (path: string) => `[DATEI: ${path}]`;
/** Satz zu einer abgelehnten Datei: nur der Dateiname, nie der Pfad */
const notSent = (name: string, why: string) => `Datei „${name}“ nicht gesendet: ${why}.`;
/** Ein Satz für alles, was es im Bauordner nicht gibt: fehlend, außerhalb, Symlink oder „..“ nach außen */
const NOT_IN_FOLDER = "im Bauordner gibt es diese Datei nicht";
const INTERNAL = `sie gehört zu den internen Dateien von ${BRAND.name}`;
const NOT_A_FILE = "das ist keine Datei, sondern ein Ordner oder etwas anderes";
const EMPTY = "die Datei ist leer";
const RELATIVE = "der Pfad ist nicht absolut";
const NO_PATH = "der Pfad fehlt";
const TOO_BIG = "die Datei ist größer als 50 MB";

const fileSends = () => sends.filter(s => s.input.file !== undefined);
const textSends = () => sends.filter(s => s.input.text !== undefined);

/**
 * Der Tag ist weg und hat keine Lücke hinterlassen. Leerraum am Zeilenende,
 * der schon vor dem Tag stand, bleibt: der übrige Text ist zeichengleich.
 */
function expectNoGap(reply: string): void {
  expect(reply).not.toContain("[DATEI");
  expect(reply).not.toMatch(/\n{3,}/);
  expect(reply).toBe(reply.trim());
}

/** Hinweis nach gescheitertem Versand: reiner Text im selben Gespräch, mit Dateinamen und ohne Pfad */
function expectHint(input: SendAndRecordInput, names: string[], place: { chatId: string; topicId?: number }): void {
  expect(input).toEqual({ ...place, source: "bauordner", text: expect.any(String), format: "plain" });
  const text = input.text ?? "";
  for (const name of names) expect(text).toContain(`„${name}“`);
  expect(text).toContain(names.length === 1 ? "liegt weiter im Bauordner" : "liegen weiter im Bauordner");
  expect(text).not.toContain(bau);
}

describe("Bauordner aus oder nicht aktiv: die Antwort bleibt zeichengleich", () => {
  const cases: [string, Partial<BuildFolderState>][] = [
    ["ausgeschaltet", { enabled: false, active: false, path: null }],
    ["eingeschaltet, aber ungültig", { active: false, problem: "Der Ordner ist nicht eingerichtet.", path: null }],
    ["nicht aktiv trotz Pfad", { active: false }],
    ["aktiv ohne Pfad", { path: null }],
  ];
  for (const [label, over] of cases) {
    test(`${label}: Tag bleibt stehen, nichts geprüft, nichts gesendet`, async () => {
      const path = file("seite.html");
      const reply = `Fertig.  \n\n\n\n${tag(path)}\n`;
      let checks = 0;
      const built = takeBuildFiles(reply, deps({
        state: () => state(over),
        realpath: p => {
          checks++;
          return realpathSync(p);
        },
        stat: p => {
          checks++;
          return statSync(p);
        },
      }));
      expect(built.reply).toBe(reply);
      expect(built.files).toEqual([]);
      expect(checks).toBe(0);
      await built.deliver({ chatId: GROUP, topicId: 7 });
      expect(sends).toEqual([]);
      expect(readdirSync(ablage)).toEqual([]);
    });
  }

  test("Stand nicht lesbar (state wirft): unverändert, nichts gesendet", async () => {
    const reply = `Fertig.\n\n${tag(file("seite.html"))}`;
    const built = takeBuildFiles(reply, deps({
      state: () => {
        throw new Error("Stand nicht lesbar");
      },
    }));
    expect(built.reply).toBe(reply);
    expect(built.files).toEqual([]);
    await built.deliver({ chatId: DM });
    expect(sends).toEqual([]);
  });

  test("ohne hereingereichten Stand gilt der des Prozesses: im Testlauf aus", async () => {
    expect(process.env[BUILD_FOLDER_ENABLED]).toBeUndefined();
    const reply = `Fertig.\n\n${tag(file("seite.html"))}`;
    const built = takeBuildFiles(reply, fakes());
    expect(built.reply).toBe(reply);
    expect(built.files).toEqual([]);
    await built.deliver({ chatId: DM });
    expect(sends).toEqual([]);

    // ganz ohne zweite Angabe, wie die Einhängepunkte im Betrieb aufrufen
    const plain = takeBuildFiles(reply);
    expect(plain.reply).toBe(reply);
    expect(plain.files).toEqual([]);
    // auch nicht, wenn alles andere für einen eingerichteten Bauordner spricht
    await withEnv({ ...enabled(), [BUILD_FOLDER_ENABLED]: "false" }, () => {
      expect(takeBuildFiles(reply, fakes()).reply).toBe(reply);
    });
  });

  test("Gegenprobe: ist der Bauordner im Prozess eingeschaltet, nimmt derselbe Aufruf den Tag heraus und die Datei geht raus", async () => {
    const path = file("seite.html", "<h1>Hallo</h1>");
    const reply = `Fertig.\n\n${tag(path)}`;
    await withEnv(enabled(), async () => {
      expect(currentBuildFolder()).toMatchObject({ active: true, path: bau });
      // Stand aus der Umgebung; nur Versand, Ablage und Log sind Attrappen
      const built = takeBuildFiles(reply, fakes());
      expect(built.reply).toBe("Fertig.");
      expect(built.files).toEqual([path]);
      await built.deliver({ chatId: GROUP, topicId: 7 });
    });
    expect(sends.map(s => s.input)).toEqual([{ chatId: GROUP, topicId: 7, source: "bauordner", file: expect.any(String), fileName: "seite.html" }]);
    expect(sends[0].content).toBe("<h1>Hallo</h1>");
    expect(readdirSync(ablage)).toEqual([]);
  });
});

describe("Antwort ohne wirksamen Tag bleibt zeichengleich", () => {
  test("ohne Tag: auch Leerzeilen und Leerraum am Zeilenende bleiben, der Stand wird nicht gelesen", async () => {
    const reply = "Erste Zeile.  \n\n\n\nZweite Zeile.\t\n";
    let asked = 0;
    const built = takeBuildFiles(reply, deps({
      state: () => {
        asked++;
        return state();
      },
    }));
    expect(built.reply).toBe(reply);
    expect(built.files).toEqual([]);
    expect(asked).toBe(0);
    await built.deliver({ chatId: DM });
    expect(sends).toEqual([]);
  });

  // Wie bei den Merk-Tags (findActiveTags): Code, Zitate, Tabellen und Anführungszeichen erwähnen nur
  const mentioned: [string, (t: string) => string][] = [
    ["im Codeblock", t => `Beispiel:\n\n\`\`\`\n${t}\n\`\`\`\n\nSo sieht der Tag aus.`],
    ["im eingerückten Codeblock", t => `Beispiel:\n\n    ${t}\n\nSo sieht der Tag aus.`],
    ["im Inline-Code", t => `Schreibe \`${t}\` in deine Antwort.`],
    ["im Zitat", t => `Aus der Anleitung:\n\n> ${t}\n\nMehr steht dort nicht.`],
    ["in geraden Anführungszeichen", t => `Schreibe "${t}" in deine Antwort.`],
    ["in deutschen Anführungszeichen", t => `Schreibe „${t}“ in deine Antwort.`],
    ["in einer Tabelle", t => `| Datei | Tag |\n|---|---|\n| Seite | ${t} |`],
  ];
  for (const [label, wrap] of mentioned) {
    test(`Tag ${label} zählt nicht`, async () => {
      const reply = wrap(tag(file("seite.html")));
      const built = takeBuildFiles(reply, deps());
      expect(built.reply).toBe(reply);
      expect(built.files).toEqual([]);
      await built.deliver({ chatId: DM });
      expect(sends).toEqual([]);
    });
  }

  for (const spelling of ["[datei: PFAD]", "[Datei: PFAD]", "[DATEI PFAD]"]) {
    test(`andere Schreibweise ${spelling}: kein Tag`, () => {
      const reply = `Fertig. ${spelling.replace("PFAD", file("seite.html"))}`;
      const built = takeBuildFiles(reply, deps());
      expect(built.reply).toBe(reply);
      expect(built.files).toEqual([]);
    });
  }

  test("erwähnter und wirksamer Tag in einer Antwort: nur der wirksame zählt, der erwähnte bleibt stehen", () => {
    const path = file("seite.html");
    const built = takeBuildFiles(`So sieht der Tag aus: \`[DATEI: /pfad/zur/datei]\`\n\n${tag(path)}`, deps());
    expect(built.reply).toBe("So sieht der Tag aus: `[DATEI: /pfad/zur/datei]`");
    expect(built.files).toEqual([path]);
  });
});

describe("gültige Datei im Bauordner", () => {
  test("der Tag verschwindet ohne Lücke, files nennt den echten Pfad", () => {
    const path = file("seite.html");
    const built = takeBuildFiles(`Die Seite ist fertig.\n\n${tag(path)}\n\nSag Bescheid, wenn etwas fehlt.`, deps());
    expect(built.reply).toBe("Die Seite ist fertig.\n\nSag Bescheid, wenn etwas fehlt.");
    expect(built.files).toEqual([path]);
    expectNoGap(built.reply);
  });

  const placements: [string, (t: string) => string, string][] = [
    ["eigene Zeile am Ende", t => `Die Seite ist fertig.\n\n${t}\n`, "Die Seite ist fertig."],
    ["am Ende der letzten Zeile", t => `Die Seite ist fertig. ${t}`, "Die Seite ist fertig."],
    ["eigene Zeile am Anfang", t => `${t}\n\nDas ist die Seite.`, "Das ist die Seite."],
    ["eigene Zeile mit Leerraum zwischen zwei Absätzen", t => `Oben.\n\n  ${t}  \n\nUnten.`, "Oben.\n\nUnten."],
    // Nur der Tag und der Leerraum hinter ihm: was vor ihm auf der Zeile steht, bleibt zeichengleich
    ["am Zeilenende mit Leerraum davor und danach", t => `Oben.   ${t}   \nUnten.`, "Oben.   \nUnten."],
    ["ohne Leerzeichen nach dem Doppelpunkt", t => `Fertig.\n${t.replace("[DATEI: ", "[DATEI:")}`, "Fertig."],
    ["mit Leerraum um den Pfad", t => `Fertig.\n${t.replace("[DATEI: ", "[DATEI:   ").replace("]", "  ]")}`, "Fertig."],
  ];
  for (const [label, wrap, expected] of placements) {
    test(`Tag ${label}: sauber entfernt`, () => {
      const path = file("seite.html");
      const built = takeBuildFiles(wrap(tag(path)), deps());
      expect(built.reply).toBe(expected);
      expect(built.files).toEqual([path]);
      expectNoGap(built.reply);
    });
  }

  const wrapped: [string, string, string][] = [
    ["Backticks", "`", "`"],
    ["geraden Anführungszeichen", '"', '"'],
    ["einfachen Anführungszeichen", "'", "'"],
    ["deutschen Anführungszeichen", "„", "“"],
    ["typografischen Anführungszeichen", "“", "”"],
  ];
  for (const [label, open, close] of wrapped) {
    test(`Pfad im Tag in ${label}: angenommen`, () => {
      const path = file("seite.html");
      const built = takeBuildFiles(`Fertig.\n\n[DATEI: ${open}${path}${close}]`, deps());
      expect(built.reply).toBe("Fertig.");
      expect(built.files).toEqual([path]);
    });
  }

  test("Pfad über einen Symlink auf den Bauordner: angenommen, files nennt den echten Pfad", () => {
    const path = file("seite.html");
    symlinkSync(bau, join(aussen, "zum-bau"));
    const built = takeBuildFiles(tag(join(aussen, "zum-bau", "seite.html")), deps());
    expect(built.files).toEqual([path]);
  });

  test("Symlink im Bauordner auf eine Datei im Bauordner: zählt mit seinem Ziel", async () => {
    const path = file(join("projekt", "index.html"));
    symlinkSync(path, join(bau, "neueste.html"));
    const built = takeBuildFiles(tag(join(bau, "neueste.html")), deps());
    expect(built.files).toEqual([path]);
    await built.deliver({ chatId: DM });
    expect(sends.map(s => s.input.fileName)).toEqual(["index.html"]);
  });

  test("Pfad mit .., der im Bauordner bleibt: angenommen", () => {
    const path = file("seite.html");
    mkdirSync(join(bau, "projekt"));
    const built = takeBuildFiles(tag(`${bau}${sep}projekt${sep}..${sep}seite.html`), deps());
    expect(built.files).toEqual([path]);
  });

  test("Ordner mit ähnlichem Namen wie .tybo ist ein gewöhnlicher Ordner", () => {
    const path = file(join(`${BUILD_FOLDER_STATE_DIR}-entwurf`, "seite.html"));
    expect(takeBuildFiles(tag(path), deps()).files).toEqual([path]);
  });
});

describe("Klammern im Pfad: Klammerpaare gehören zum Pfad, der Tag endet an der ersten Schlussklammer ohne Partner", () => {
  test("Klammerpaar im Dateinamen (bild[1].png): der ganze Pfad zählt, die Datei kommt mit ihrem Namen an", async () => {
    const path = file("bild[1].png", "PNG-Daten");
    const built = takeBuildFiles(`Fertig.\n\n${tag(path)}`, deps());
    expect(built.reply).toBe("Fertig.");
    expect(built.files).toEqual([path]);
    await built.deliver({ chatId: GROUP, topicId: 7 });
    expect(sends.map(s => s.input)).toEqual([{ chatId: GROUP, topicId: 7, source: "bauordner", file: expect.any(String), fileName: "bild[1].png" }]);
    expect(sends[0].content).toBe("PNG-Daten");
    expect(readdirSync(ablage)).toEqual([]);
  });

  const bracketed: [string, string][] = [
    ["mehrere Klammerpaare und Leerzeichen im Namen", "entwurf [2] kopie[3].txt"],
    ["Klammerpaar im Ordnernamen", join("projekt[alt]", "index.html")],
    ["leeres Klammerpaar", "liste[].txt"],
  ];
  for (const [label, name] of bracketed) {
    test(`${label}: angenommen, allein auf der Zeile und mitten im Satz`, () => {
      const path = file(name);
      const alone = takeBuildFiles(`Fertig.\n\n${tag(path)}\n\nMehr dazu morgen.`, deps());
      expect(alone.reply).toBe("Fertig.\n\nMehr dazu morgen.");
      expect(alone.files).toEqual([path]);
      const inline = takeBuildFiles(`Die Datei ${tag(path)} ist fertig.`, deps());
      expect(inline.reply).toBe("Die Datei ist fertig.");
      expect(inline.files).toEqual([path]);
    });
  }

  test("abgelehnte Datei mit Klammern im Namen: der Satz dazu enthält keine eckige Klammer und keinen Pfad", () => {
    const built = takeBuildFiles(`Fertig.\n\n${tag(join(bau, "fehlt[9].png"))}`, deps());
    expect(built.files).toEqual([]);
    expect(built.reply).toStartWith("Fertig.\n\nDatei „fehlt");
    expect(built.reply).toEndWith(`“ nicht gesendet: ${NOT_IN_FOLDER}.`);
    expect(built.reply).not.toMatch(/[[\]]/);
    expect(built.reply).not.toContain(bau);
  });

  test("Schlussklammer ohne Partner beendet den Tag: was danach kommt, bleibt als Text stehen", () => {
    const path = file("seite.html");
    const built = takeBuildFiles(`Fertig. ${tag(path)} und mehr]`, deps());
    expect(built.reply).toBe("Fertig. und mehr]");
    expect(built.files).toEqual([path]);
  });

  test("Schlussklammer ohne Partner im Dateinamen (liste]neu.html): der Tag endet davor, gemeint ist der Pfad bis dorthin", () => {
    file("liste]neu.html");
    const reply = `Fertig.\n\n[DATEI: ${join(bau, "liste]neu.html")}]`;
    const built = takeBuildFiles(reply, deps());
    expect(built.files).toEqual([]);
    expect(built.reply).toBe(`Fertig.\n\nneu.html]\n\n${notSent("liste", NOT_IN_FOLDER)}`);

    // Gibt es eine Datei mit dem Namen bis zur Klammer, ist sie gemeint
    const short = file("liste", "kurz");
    const again = takeBuildFiles(reply, deps());
    expect(again.files).toEqual([short]);
    expect(again.reply).toBe("Fertig.\n\nneu.html]");
  });

  test("Tag über zwei Zeilen ist kein Tag: die Antwort bleibt zeichengleich", () => {
    file("seite.html");
    for (const lineEnd of ["\n", "\r\n"]) {
      const reply = `Fertig.\n\n[DATEI: ${bau}${sep}${lineEnd}seite.html]`;
      const built = takeBuildFiles(reply, deps());
      expect(built.reply).toBe(reply);
      expect(built.files).toEqual([]);
    }
  });
});

describe("deliver: Kopie über die Outbox in das Gespräch", () => {
  test("ein Aufruf mit Chat, Topic, Absender und Dateiname; die Kopie liegt in der Ablage und ist danach weg", async () => {
    const path = file("seite.html", "<h1>Hallo Welt</h1>");
    const built = takeBuildFiles(`Fertig.\n\n${tag(path)}`, deps());
    // takeBuildFiles sendet noch nichts
    expect(sends).toEqual([]);
    await built.deliver({ chatId: GROUP, topicId: 7 });

    expect(sends).toHaveLength(1);
    const { input, content } = sends[0];
    expect(input).toEqual({ chatId: GROUP, topicId: 7, source: "bauordner", file: expect.any(String), fileName: "seite.html" });
    const copy = input.file ?? "";
    // Eine Kopie in einem eigenen Unterordner der Ablage, nicht die Datei im Bauordner
    expect(copy).not.toBe(path);
    expect(copy.startsWith(ablage + sep)).toBe(true);
    expect(copy.startsWith(bau + sep)).toBe(false);
    expect(basename(copy)).toBe("seite.html");
    expect(dirname(dirname(copy))).toBe(ablage);
    expect(content).toBe("<h1>Hallo Welt</h1>");
    // Nach dem Versand ist die Kopie samt Unterordner weg, das Original bleibt
    expect(existsSync(copy)).toBe(false);
    expect(readdirSync(ablage)).toEqual([]);
    expect(readFileSync(path, "utf8")).toBe("<h1>Hallo Welt</h1>");
    expect(logs).toEqual([]);
  });

  test("ohne Topic: kein topicId im Aufruf", async () => {
    const built = takeBuildFiles(tag(file("seite.html")), deps());
    await built.deliver({ chatId: DM });
    expect(sends).toHaveLength(1);
    expect(sends[0].input.chatId).toBe(DM);
    expect("topicId" in sends[0].input).toBe(false);
  });

  test("Kopie ist bytegleich, auch binär und über mehrere Lesestücke", async () => {
    const bytes = Buffer.from(Array.from({ length: 300_000 }, (_, i) => (i * 31 + 7) % 256));
    const path = file("bild.bin", bytes);
    const copies: Buffer[] = [];
    const built = takeBuildFiles(tag(path), deps({
      send: async input => {
        copies.push(readFileSync(input.file ?? ""));
        return OK;
      },
    }));
    await built.deliver({ chatId: DM });
    expect(copies).toHaveLength(1);
    expect(copies[0].equals(bytes)).toBe(true);
    expect(readdirSync(ablage)).toEqual([]);
  });

  test("mehrere Dateien: je ein Aufruf in der Reihenfolge der Tags, je eigene Kopie", async () => {
    const a = file(join("eins", "index.html"), "<p>eins</p>");
    const b = file(join("zwei", "index.html"), "<p>zwei</p>");
    const built = takeBuildFiles(`Zwei Seiten.\n\n${tag(a)}\n${tag(b)}`, deps());
    expect(built.reply).toBe("Zwei Seiten.");
    expect(built.files).toEqual([a, b]);
    await built.deliver({ chatId: GROUP, topicId: 7 });
    expect(sends.map(s => s.input.fileName)).toEqual(["index.html", "index.html"]);
    expect(sends.map(s => s.content)).toEqual(["<p>eins</p>", "<p>zwei</p>"]);
    expect(sends[0].input.file).not.toBe(sends[1].input.file);
    expect(readdirSync(ablage)).toEqual([]);
  });

  test("Ablage fehlt noch: wird angelegt", async () => {
    const staging = join(ablage, "noch", "nicht-da");
    const built = takeBuildFiles(tag(file("seite.html")), deps({ stagingDir: staging }));
    await built.deliver({ chatId: DM });
    expect(sends).toHaveLength(1);
    expect((sends[0].input.file ?? "").startsWith(staging + sep)).toBe(true);
    expect(readdirSync(staging)).toEqual([]);
  });

  const telegramTargets: [string, BuildFileTarget][] = [
    ["Direktchat", { chatId: DM, noTelegram: true }],
    ["Topic", { chatId: GROUP, topicId: 7, noTelegram: { conversationId: "topic-7" } }],
  ];
  for (const [label, target] of telegramTargets) {
    test(`Turn ohne Telegram im Telegram-Gespräch (${label}): nichts gesendet, eine Log-Zeile`, async () => {
      const built = takeBuildFiles(`Fertig.\n\n${tag(file("seite.html"))}`, deps());
      expect(built.reply).toBe("Fertig.");
      await built.deliver(target);
      expect(sends).toEqual([]);
      expect(logs).toHaveLength(1);
      // Ins Log kommt weder Pfad noch Dateiname
      expect(logs[0]).not.toContain(bau);
      expect(logs[0]).not.toContain("seite.html");
      expect(readdirSync(ablage)).toEqual([]);
    });
  }

  for (const chatId of [WEB_DM, WEB]) {
    test(`Turn ohne Telegram im Web-Gespräch (${chatId}): gesendet`, async () => {
      const built = takeBuildFiles(tag(file("seite.html")), deps());
      await built.deliver({ chatId, noTelegram: true });
      expect(sends.map(s => s.input)).toEqual([{ chatId, source: "bauordner", file: expect.any(String), fileName: "seite.html" }]);
      expect(logs).toEqual([]);
    });
  }

  const failures: [string, SendResult][] = [
    ["Telegram scheitert (kind send)", FAILED],
    ["Eingabe abgelehnt (kind invalid)", { sent: false, recorded: false, error: { kind: "invalid", message: "Datei abgelehnt" } }],
    ["Festhalten scheitert (kind record)", { sent: false, recorded: false, error: { kind: "record", message: "Ablage voll" } }],
    ["festgehalten, aber mit Fehler", { sent: false, recorded: true, error: { kind: "record", message: "Ablage voll" } }],
    ["weder gesendet noch festgehalten, ohne Fehlerangabe", { sent: false, recorded: false }],
  ];
  for (const [label, result] of failures) {
    test(`${label}: deliver wirft nicht, danach genau ein Hinweis als Text`, async () => {
      const path = file("seite.html");
      sendResult = input => (input.file ? result : OK);
      const built = takeBuildFiles(`Fertig.\n\n${tag(path)}`, deps());
      await built.deliver({ chatId: GROUP, topicId: 7 });
      expect(fileSends()).toHaveLength(1);
      expect(sends).toHaveLength(2);
      expectHint(sends[1].input, ["seite.html"], { chatId: GROUP, topicId: 7 });
      // Die Kopie ist auch nach dem Fehlschlag weg, die Datei liegt weiter im Bauordner
      expect(readdirSync(ablage)).toEqual([]);
      expect(existsSync(path)).toBe(true);
      // Ins Log kommt weder Pfad noch Dateiname
      expect(logs).toHaveLength(1);
      expect(logs[0]).not.toContain(bau);
      expect(logs[0]).not.toContain("seite.html");
    });
  }

  test("send wirft: deliver wirft nicht, danach genau ein Hinweis als Text", async () => {
    sendResult = input => {
      if (input.file) throw new Error("Netz weg");
      return OK;
    };
    const built = takeBuildFiles(tag(file("seite.html")), deps());
    await built.deliver({ chatId: DM });
    expect(fileSends()).toHaveLength(1);
    expect(sends).toHaveLength(2);
    expectHint(sends[1].input, ["seite.html"], { chatId: DM });
    expect(readdirSync(ablage)).toEqual([]);
  });

  test("auch der Hinweis scheitert: deliver wirft trotzdem nicht", async () => {
    sendResult = () => {
      throw new Error("Netz weg");
    };
    const built = takeBuildFiles(tag(file("seite.html")), deps());
    await built.deliver({ chatId: DM });
    expect(sends).toHaveLength(2);
    expect(logs).toHaveLength(2);
    for (const line of logs) {
      expect(line).not.toContain(bau);
      expect(line).not.toContain("seite.html");
    }
  });

  test("Web-Ziel: festgehalten (sent false, recorded true) zählt als angekommen, kein Hinweis", async () => {
    sendResult = () => ({ sent: false, recorded: true });
    const built = takeBuildFiles(tag(file("seite.html")), deps());
    await built.deliver({ chatId: WEB });
    expect(sends).toHaveLength(1);
    expect(textSends()).toEqual([]);
    expect(logs).toEqual([]);
  });

  test("Telegram hat angenommen, nur das Festhalten scheiterte (sent true, recorded false): angekommen, kein Hinweis", async () => {
    sendResult = () => ({ sent: true, recorded: false });
    const built = takeBuildFiles(tag(file("seite.html")), deps());
    await built.deliver({ chatId: GROUP, topicId: 7 });
    expect(sends).toHaveLength(1);
    expect(textSends()).toEqual([]);
  });

  test("zwei Dateien, die erste scheitert: die zweite kommt an, der Hinweis nennt nur die gescheiterte", async () => {
    const a = file("eins.html");
    const b = file("zwei.html");
    sendResult = input => (input.fileName === "eins.html" ? FAILED : OK);
    const built = takeBuildFiles(`${tag(a)}\n${tag(b)}`, deps());
    await built.deliver({ chatId: DM });
    expect(sends.map(s => s.input.fileName ?? "hinweis")).toEqual(["eins.html", "zwei.html", "hinweis"]);
    expectHint(sends[2].input, ["eins.html"], { chatId: DM });
    expect(sends[2].input.text).not.toContain("zwei.html");
  });

  test("zwei Dateien scheitern: ein Hinweis nennt beide", async () => {
    const a = file("eins.html");
    const b = file("zwei.html");
    sendResult = input => (input.file ? FAILED : OK);
    const built = takeBuildFiles(`${tag(a)}\n${tag(b)}`, deps());
    await built.deliver({ chatId: GROUP, topicId: 7 });
    expect(sends.map(s => s.input.fileName ?? "hinweis")).toEqual(["eins.html", "zwei.html", "hinweis"]);
    expectHint(sends[2].input, ["eins.html", "zwei.html"], { chatId: GROUP, topicId: 7 });
  });
});

describe("abgelehnte Pfade: nicht gesendet, im Text nur der Dateiname", () => {
  /** Eine abgelehnte Datei hinter einem Satz: der Satz dazu folgt, nichts geht raus, der Pfad steht nirgends */
  async function expectRejected(path: string, name: string, why: string, over: Partial<BuildFileDeps> = {}): Promise<void> {
    const built = takeBuildFiles(`Hier ist sie.\n\n${tag(path)}`, deps(over));
    expect(built.reply).toBe(`Hier ist sie.\n\n${notSent(name, why)}`);
    expect(built.files).toEqual([]);
    // Nur der Dateiname: weder der volle Pfad noch der Ordner darüber
    if (path !== name) expect(built.reply).not.toContain(path);
    if (isAbsolute(path)) expect(built.reply).not.toContain(dirname(path));
    await built.deliver({ chatId: GROUP, topicId: 7 });
    expect(sends).toEqual([]);
    expect(readdirSync(ablage)).toEqual([]);
  }

  test("Datei im Ordner daneben", async () => {
    const path = file("fremd.txt", "nicht für den Chat", aussen);
    await expectRejected(path, "fremd.txt", NOT_IN_FOLDER);
    expect(takeBuildFiles(tag(path), deps()).reply).not.toContain(aussen);
  });

  for (const [path, name] of [["/etc/hosts", "hosts"], ["/Users/demo/.ssh/id_rsa", "id_rsa"], ["/home/demo/geheim.txt", "geheim.txt"]]) {
    test(`erfundener Pfad außerhalb (${path}), auch wenn es die Datei gäbe`, async () => {
      // realpath und stat als Attrappe: der Pfad zählt, als läge dort eine gewöhnliche Datei
      await expectRejected(path, name, NOT_IN_FOLDER, { realpath: p => p, stat: () => ({ isFile: () => true, size: 10 }) });
    });
  }

  test("Ordner daneben mit gleichem Namensanfang (<bauordner>-daneben)", async () => {
    const sibling = `${bau}-daneben`;
    try {
      await expectRejected(file("seite.html", "fremd", sibling), "seite.html", NOT_IN_FOLDER);
    } finally {
      rmSync(sibling, { recursive: true, force: true });
    }
  });

  test("der Bauordner selbst", async () => {
    await expectRejected(bau, basename(bau), NOT_IN_FOLDER);
  });

  test("Symlink im Bauordner auf eine Datei außerhalb: abgelehnt wie außerhalb", async () => {
    const outside = file("fremd.txt", "nicht für den Chat", aussen);
    const link = join(bau, "harmlos.html");
    symlinkSync(outside, link);
    await expectRejected(link, "harmlos.html", NOT_IN_FOLDER);
  });

  test("Symlink-Ordner im Bauordner, der nach außen zeigt", async () => {
    file("fremd.txt", "nicht für den Chat", aussen);
    symlinkSync(aussen, join(bau, "ordner"));
    await expectRejected(join(bau, "ordner", "fremd.txt"), "fremd.txt", NOT_IN_FOLDER);
  });

  test("Pfad mit .., der aus dem Bauordner hinausführt", async () => {
    file("fremd.txt", "nicht für den Chat", aussen);
    // Von Hand zusammengesetzt: join würde die Punkte schon auflösen
    const path = `${bau}${sep}..${sep}${basename(aussen)}${sep}fremd.txt`;
    expect(existsSync(path)).toBe(true);
    await expectRejected(path, "fremd.txt", NOT_IN_FOLDER);
  });

  test("Datei im Unterordner .tybo: interne Datei", async () => {
    await expectRejected(file(join(BUILD_FOLDER_STATE_DIR, "home", "notiz.txt"), "intern"), "notiz.txt", INTERNAL);
  });

  test("Symlink im Bauordner auf eine Datei in .tybo: interne Datei", async () => {
    const internal = file(join(BUILD_FOLDER_STATE_DIR, "home", "notiz.txt"), "intern");
    const link = join(bau, "harmlos.txt");
    symlinkSync(internal, link);
    await expectRejected(link, "harmlos.txt", INTERNAL);
  });

  test("der Unterordner .tybo selbst: interne Datei", () => {
    const built = takeBuildFiles(tag(join(bau, BUILD_FOLDER_STATE_DIR)), deps());
    expect(built.files).toEqual([]);
    expect(built.reply).toEndWith(`nicht gesendet: ${INTERNAL}.`);
  });

  test("Unterordner .tybo in Großbuchstaben geschrieben: nie gesendet, auch wo das Dateisystem Groß und Klein gleichsetzt", async () => {
    file(join(BUILD_FOLDER_STATE_DIR, "home", "notiz.txt"), "intern");
    const path = join(bau, BUILD_FOLDER_STATE_DIR.toUpperCase(), "home", "notiz.txt");
    // Setzt das Dateisystem beide Schreibweisen gleich (macOS), ist es dieselbe interne Datei; sonst gibt es den Pfad nicht
    await expectRejected(path, "notiz.txt", existsSync(path) ? INTERNAL : NOT_IN_FOLDER);
  });

  test("Ordner statt Datei", async () => {
    mkdirSync(join(bau, "projekt"));
    await expectRejected(join(bau, "projekt"), "projekt", NOT_A_FILE);
  });

  test("leere Datei", async () => {
    await expectRejected(file("leer.txt", ""), "leer.txt", EMPTY);
  });

  // Schon die Prüfung öffnet nichts: an einer Pipe ohne Schreiber bliebe ein lesendes Öffnen sonst hängen
  test("benannte Pipe (FIFO) im Bauordner: keine Datei, die Prüfung wartet nicht auf einen Schreiber", async () => {
    const path = join(bau, "rohr");
    expect(Bun.spawnSync(["mkfifo", path]).exitCode).toBe(0);
    await expectRejected(path, "rohr", NOT_A_FILE);
  }, 5000);

  test("fehlende Datei", async () => {
    await expectRejected(join(bau, "fehlt.html"), "fehlt.html", NOT_IN_FOLDER);
  });

  test("fehlender Ordner über der Datei", async () => {
    await expectRejected(join(bau, "gibt-es-nicht", "seite.html"), "seite.html", NOT_IN_FOLDER);
  });

  test("Symlink im Bauordner, dessen Ziel es nicht gibt", async () => {
    const link = join(bau, "ins-leere.html");
    symlinkSync(join(bau, "gibt-es-nicht.html"), link);
    await expectRejected(link, "ins-leere.html", NOT_IN_FOLDER);
  });

  test("Datei verschwindet zwischen realpath und stat (stat wirft)", async () => {
    await expectRejected(file("seite.html"), "seite.html", NOT_IN_FOLDER, {
      stat: () => {
        throw new Error("weg");
      },
    });
  });

  for (const path of ["seite.html", "./seite.html", "projekt/seite.html", "~/seite.html"]) {
    test(`relativer Pfad (${path})`, async () => {
      file("seite.html");
      await expectRejected(path, "seite.html", RELATIVE);
    });
  }

  test("zu große Datei (stat meldet mehr als 50 MB); genau 50 MB gehen noch", async () => {
    const path = file("gross.bin", "x");
    const sized = (size: number): Partial<BuildFileDeps> => ({ stat: () => ({ isFile: () => true, size }) });
    await expectRejected(path, "gross.bin", TOO_BIG, sized(50 * MB + 1));
    expect(takeBuildFiles(tag(path), deps(sized(50 * MB))).files).toEqual([path]);
  });

  test("Tag ohne Pfad: nichts gesendet, im Satz steht „ohne Namen“ und „der Pfad fehlt“", async () => {
    // auch wenn nur Leerraum oder leere Anführungszeichen im Tag stehen
    for (const empty of ["[DATEI:]", "[DATEI: ]", "[DATEI:\t ]", '[DATEI: ""]']) {
      const built = takeBuildFiles(`Fertig. ${empty}`, deps());
      expect(built.files).toEqual([]);
      expect(built.reply).toBe(`Fertig.\n\n${notSent("ohne Namen", NO_PATH)}`);
      await built.deliver({ chatId: DM });
    }
    expect(sends).toEqual([]);
  });
});

describe("kein Hinweis darauf, was außerhalb liegt: „fehlt“ und „liegt woanders“ ergeben denselben Satz", () => {
  const NAME = "notiz.txt";
  const reply = (path: string) => `Hier ist sie.\n\n${tag(path)}`;
  const SAME = `Hier ist sie.\n\n${notSent(NAME, NOT_IN_FOLDER)}`;

  test("gleicher Dateiname in zehn Lagen: im Bauordner fehlend, außerhalb vorhanden, fehlend, Ordner oder leer, über Symlink und über „..“", () => {
    const outside = file(NAME, "GEHEIM", aussen);
    mkdirSync(join(aussen, "als-ordner", NAME), { recursive: true });
    const emptyOutside = file(join("leer", NAME), "", aussen);
    mkdirSync(join(bau, "a"));
    mkdirSync(join(bau, "b"));
    symlinkSync(outside, join(bau, "a", NAME));
    symlinkSync(join(aussen, "gibt-es-nicht", NAME), join(bau, "b", NAME));
    symlinkSync(aussen, join(bau, "ordner"));
    // Von Hand zusammengesetzt: join würde die Punkte schon auflösen
    const up = `${bau}${sep}..${sep}${basename(aussen)}`;
    const places: [string, string][] = [
      ["fehlt im Bauordner", join(bau, NAME)],
      ["liegt außerhalb", outside],
      ["fehlt außerhalb", join(aussen, "gibt-es-nicht", NAME)],
      ["Ordner außerhalb", join(aussen, "als-ordner", NAME)],
      ["leere Datei außerhalb", emptyOutside],
      ["Symlink im Bauordner auf die Datei außerhalb", join(bau, "a", NAME)],
      ["Symlink im Bauordner auf eine fehlende Datei außerhalb", join(bau, "b", NAME)],
      ["Symlink-Ordner im Bauordner nach außen", join(bau, "ordner", NAME)],
      ["„..“ nach außen auf die vorhandene Datei", `${up}${sep}${NAME}`],
      ["„..“ nach außen auf eine fehlende Datei", `${up}${sep}gibt-es-nicht${sep}${NAME}`],
    ];
    for (const [label, path] of places) {
      const built = takeBuildFiles(reply(path), deps());
      // label steht nur für die Fehlermeldung dabei
      expect([label, built.reply]).toEqual([label, SAME]);
      expect(built.files).toEqual([]);
      expect(built.reply).not.toContain("GEHEIM");
    }
  });

  test("für einen Pfad außerhalb wird nicht nach Art oder Größe gefragt: stat bleibt ungefragt", () => {
    const outside = file(NAME, "GEHEIM", aussen);
    mkdirSync(join(aussen, "als-ordner", NAME), { recursive: true });
    let stats = 0;
    for (const path of [outside, join(aussen, "als-ordner", NAME), join(aussen, "gibt-es-nicht", NAME)]) {
      const built = takeBuildFiles(reply(path), deps({
        stat: p => {
          stats++;
          return statSync(p);
        },
      }));
      expect(built.reply).toBe(SAME);
    }
    expect(stats).toBe(0);
  });

  for (const path of ["/etc/hosts", "/Users/demo/.ssh/id_rsa"]) {
    test(`erfundener Pfad außerhalb (${path}): dieselbe Antwort, ob es die Datei gibt oder nicht`, () => {
      // realpath als Attrappe: einmal liegt dort eine gewöhnliche Datei, einmal gibt es den Pfad nicht
      const there = takeBuildFiles(reply(path), deps({ realpath: p => p, stat: () => ({ isFile: () => true, size: 10 }) }));
      const gone = takeBuildFiles(reply(path), deps({
        realpath: () => {
          throw new Error("ENOENT");
        },
      }));
      expect(there.reply).toBe(`Hier ist sie.\n\n${notSent(basename(path), NOT_IN_FOLDER)}`);
      expect(gone.reply).toBe(there.reply);
      expect(there.files).toEqual([]);
      expect(gone.files).toEqual([]);
    });
  }

  test("relativer Pfad: das Dateisystem wird gar nicht gefragt", () => {
    file(NAME, "GEHEIM", aussen);
    let asked = 0;
    for (const path of [`..${sep}${basename(aussen)}${sep}${NAME}`, `~${sep}${NAME}`, NAME]) {
      const built = takeBuildFiles(reply(path), deps({
        realpath: p => {
          asked++;
          return realpathSync(p);
        },
        stat: p => {
          asked++;
          return statSync(p);
        },
      }));
      expect(built.reply).toBe(`Hier ist sie.\n\n${notSent(NAME, RELATIVE)}`);
      expect(built.files).toEqual([]);
    }
    expect(asked).toBe(0);
  });
});

describe("mehrere Tags in einer Antwort", () => {
  test("dieselbe Datei zweimal, auch in anderer Schreibweise: einmal in files, einmal gesendet", async () => {
    const path = file("seite.html");
    mkdirSync(join(bau, "projekt"));
    const other = `${bau}${sep}projekt${sep}..${sep}seite.html`;
    const built = takeBuildFiles(`Fertig.\n\n${tag(path)}\n${tag(path)}\n${tag(other)}`, deps());
    expect(built.reply).toBe("Fertig.");
    expect(built.files).toEqual([path]);
    await built.deliver({ chatId: DM });
    expect(fileSends()).toHaveLength(1);
    expect(sends).toHaveLength(1);
  });

  test("sieben gültige Dateien: fünf in files, der Satz nennt 2 weitere", async () => {
    const paths = Array.from({ length: 7 }, (_, i) => file(`seite-${i + 1}.html`, `<p>${i + 1}</p>`));
    const built = takeBuildFiles(`Alles gebaut.\n\n${paths.map(tag).join("\n")}`, deps());
    expect(built.files).toEqual(paths.slice(0, 5));
    expect(built.reply).toBe("Alles gebaut.\n\n2 weitere Dateien nicht gesendet: höchstens 5 je Antwort.");
    await built.deliver({ chatId: DM });
    expect(sends.map(s => s.input.fileName)).toEqual(["seite-1.html", "seite-2.html", "seite-3.html", "seite-4.html", "seite-5.html"]);
    expect(sends.map(s => s.content)).toEqual(["<p>1</p>", "<p>2</p>", "<p>3</p>", "<p>4</p>", "<p>5</p>"]);
  });

  test("sechs gültige Dateien: der Satz nennt eine weitere", () => {
    const paths = Array.from({ length: 6 }, (_, i) => file(`seite-${i + 1}.html`));
    const built = takeBuildFiles(`Alles gebaut.\n\n${paths.map(tag).join("\n")}`, deps());
    expect(built.files).toEqual(paths.slice(0, 5));
    expect(built.reply).toBe("Alles gebaut.\n\nEine weitere Datei nicht gesendet: höchstens 5 je Antwort.");
  });

  test("genau fünf gültige Dateien: alle in files, kein Satz", () => {
    const paths = Array.from({ length: 5 }, (_, i) => file(`seite-${i + 1}.html`));
    const built = takeBuildFiles(`Alles gebaut.\n\n${paths.map(tag).join("\n")}`, deps());
    expect(built.files).toEqual(paths);
    expect(built.reply).toBe("Alles gebaut.");
  });

  test("abgelehnte und doppelte Dateien zählen nicht gegen die Grenze", () => {
    const paths = Array.from({ length: 5 }, (_, i) => file(`seite-${i + 1}.html`));
    const outside = file("fremd.txt", "nicht für den Chat", aussen);
    const built = takeBuildFiles(`Alles gebaut.\n\n${[outside, paths[0], ...paths].map(tag).join("\n")}`, deps());
    expect(built.files).toEqual(paths);
    expect(built.reply).toBe(`Alles gebaut.\n\n${notSent("fremd.txt", NOT_IN_FOLDER)}`);
  });

  test("gültige und abgelehnte gemischt: Sätze in der Reihenfolge der Tags, der Satz zur Grenze zuletzt", () => {
    const paths = Array.from({ length: 6 }, (_, i) => file(`seite-${i + 1}.html`));
    const outside = file("fremd.txt", "nicht für den Chat", aussen);
    const tags = [join(bau, "fehlt.html"), ...paths.slice(0, 3), outside, ...paths.slice(3)].map(tag).join("\n");
    const built = takeBuildFiles(`Alles gebaut.\n\n${tags}`, deps());
    expect(built.files).toEqual(paths.slice(0, 5));
    expect(built.reply).toBe([
      "Alles gebaut.",
      notSent("fehlt.html", NOT_IN_FOLDER),
      notSent("fremd.txt", NOT_IN_FOLDER),
      "Eine weitere Datei nicht gesendet: höchstens 5 je Antwort.",
    ].join("\n\n"));
    expect(built.reply).not.toContain(aussen);
    expect(built.reply).not.toContain(bau);
  });
});

describe("Sätze zu abgelehnten Dateien: höchstens fünf je Antwort, der Rest wird gezählt", () => {
  const missingNames = (count: number) => Array.from({ length: count }, (_, i) => `fehlt-${i + 1}.html`);
  const missingTags = (names: string[]) => names.map(name => tag(join(bau, name))).join("\n");

  test("genau fünf abgelehnte Dateien: fünf Sätze, kein Sammelsatz", () => {
    const names = missingNames(5);
    const built = takeBuildFiles(`Alles gebaut.\n\n${missingTags(names)}`, deps());
    expect(built.files).toEqual([]);
    expect(built.reply).toBe(["Alles gebaut.", ...names.map(name => notSent(name, NOT_IN_FOLDER))].join("\n\n"));
  });

  test("sechs abgelehnte Dateien: fünf Sätze, dann „Eine weitere Datei ebenfalls nicht gesendet.“", () => {
    const names = missingNames(6);
    const built = takeBuildFiles(`Alles gebaut.\n\n${missingTags(names)}`, deps());
    expect(built.files).toEqual([]);
    expect(built.reply).toBe([
      "Alles gebaut.",
      ...names.slice(0, 5).map(name => notSent(name, NOT_IN_FOLDER)),
      "Eine weitere Datei ebenfalls nicht gesendet.",
    ].join("\n\n"));
    // Die sechste wird nur gezählt, nicht genannt
    expect(built.reply).not.toContain("fehlt-6.html");
  });

  test("acht abgelehnte Dateien aus verschiedenen Gründen: die ersten fünf Sätze in der Reihenfolge der Tags, dann „3 weitere Dateien ebenfalls nicht gesendet.“", async () => {
    const outside = file("fremd.txt", "nicht für den Chat", aussen);
    const internal = file(join(BUILD_FOLDER_STATE_DIR, "home", "notiz.txt"), "intern");
    mkdirSync(join(bau, "projekt"));
    const empty = file("leer.txt", "");
    const tags = [
      "[DATEI: entwurf.html]",
      tag(join(bau, "fehlt.html")),
      tag(outside),
      tag(internal),
      tag(join(bau, "projekt")),
      tag(empty),
      "[DATEI:]",
      tag(join(bau, "fehlt-auch.html")),
    ].join("\n");
    const built = takeBuildFiles(`Alles gebaut.\n\n${tags}`, deps());
    expect(built.files).toEqual([]);
    expect(built.reply).toBe([
      "Alles gebaut.",
      notSent("entwurf.html", RELATIVE),
      notSent("fehlt.html", NOT_IN_FOLDER),
      notSent("fremd.txt", NOT_IN_FOLDER),
      notSent("notiz.txt", INTERNAL),
      notSent("projekt", NOT_A_FILE),
      "3 weitere Dateien ebenfalls nicht gesendet.",
    ].join("\n\n"));
    for (const name of ["leer.txt", "ohne Namen", "fehlt-auch.html"]) expect(built.reply).not.toContain(name);
    expect(built.reply).not.toContain(bau);
    expect(built.reply).not.toContain(aussen);
    await built.deliver({ chatId: DM });
    expect(sends).toEqual([]);
  });

  test("Antwort nur aus sieben abgelehnten Tags: fünf Sätze und der Sammelsatz, keine Einleitung", () => {
    const names = missingNames(7);
    const built = takeBuildFiles(missingTags(names), deps());
    expect(built.files).toEqual([]);
    expect(built.reply).toBe([
      ...names.slice(0, 5).map(name => notSent(name, NOT_IN_FOLDER)),
      "2 weitere Dateien ebenfalls nicht gesendet.",
    ].join("\n\n"));
  });

  test("beide Grenzen in einer Antwort: fünf Sätze, der Sammelsatz, zuletzt der Satz zur Höchstzahl der Dateien", async () => {
    const valid = Array.from({ length: 6 }, (_, i) => file(`seite-${i + 1}.html`, `<p>${i + 1}</p>`));
    const names = missingNames(7);
    // abwechselnd abgelehnt und gültig, die siebte abgelehnte zum Schluss
    const tags = names.flatMap((name, i) => [tag(join(bau, name)), ...(valid[i] ? [tag(valid[i])] : [])]).join("\n");
    const built = takeBuildFiles(`Alles gebaut.\n\n${tags}`, deps());
    expect(built.files).toEqual(valid.slice(0, 5));
    expect(built.reply).toBe([
      "Alles gebaut.",
      ...names.slice(0, 5).map(name => notSent(name, NOT_IN_FOLDER)),
      "2 weitere Dateien ebenfalls nicht gesendet.",
      "Eine weitere Datei nicht gesendet: höchstens 5 je Antwort.",
    ].join("\n\n"));
    await built.deliver({ chatId: DM });
    expect(sends.map(s => s.input.fileName)).toEqual(["seite-1.html", "seite-2.html", "seite-3.html", "seite-4.html", "seite-5.html"]);
  });
});

describe("Antwort besteht nur aus Tags: nie leer", () => {
  test("eine gültige Datei: „Hier ist die Datei.“", () => {
    const path = file("seite.html");
    for (const reply of [tag(path), `\n  ${tag(path)}  \n`]) {
      const built = takeBuildFiles(reply, deps());
      expect(built.reply).toBe("Hier ist die Datei.");
      expect(built.files).toEqual([path]);
    }
  });

  test("zwei gültige Dateien: „Hier sind die Dateien.“", () => {
    const a = file("eins.html");
    const b = file("zwei.html");
    const built = takeBuildFiles(`${tag(a)}\n${tag(b)}`, deps());
    expect(built.reply).toBe("Hier sind die Dateien.");
    expect(built.files).toEqual([a, b]);
  });

  test("zwei gültige Dateien auf einer Zeile und als Aufzählung: „Hier sind die Dateien.“", () => {
    const a = file("eins.html");
    const b = file("zwei.html");
    for (const reply of [`${tag(a)} ${tag(b)}`, `- ${tag(a)}\n- ${tag(b)}\n`, `1. ${tag(a)}\r\n2. ${tag(b)}\r\n`]) {
      const built = takeBuildFiles(reply, deps());
      expect(built.reply).toBe("Hier sind die Dateien.");
      expect(built.files).toEqual([a, b]);
    }
  });

  test("nur abgelehnte Dateien: die Antwort besteht aus den Sätzen dazu", () => {
    const outside = file("fremd.txt", "nicht für den Chat", aussen);
    const built = takeBuildFiles(`${tag(outside)}\n${tag(join(bau, "fehlt.html"))}`, deps());
    expect(built.reply).toBe(`${notSent("fremd.txt", NOT_IN_FOLDER)}\n\n${notSent("fehlt.html", NOT_IN_FOLDER)}`);
    expect(built.files).toEqual([]);
  });

  test("eine gültig, eine abgelehnt: Einleitung und Satz", () => {
    const path = file("seite.html");
    const built = takeBuildFiles(`${tag(path)}\n${tag(join(bau, "fehlt.html"))}`, deps());
    expect(built.reply).toBe(`Hier ist die Datei.\n\n${notSent("fehlt.html", NOT_IN_FOLDER)}`);
    expect(built.files).toEqual([path]);
  });
});

describe("Austausch zwischen Prüfung und Versand: nichts von außerhalb geht raus", () => {
  const SECRET = "GEHEIM-AUSSERHALB";

  /** Nach dem Austausch: kein Aufruf mit Datei, nur der Hinweis; nirgends eine Kopie des fremden Inhalts */
  function expectOnlyHint(name: string): void {
    expect(fileSends()).toEqual([]);
    expect(sends).toHaveLength(1);
    expectHint(sends[0].input, [name], { chatId: GROUP, topicId: 7 });
    expect(sends.some(s => s.content === SECRET)).toBe(false);
    expect(readdirSync(ablage)).toEqual([]);
  }

  test("geprüfte Datei durch einen Symlink auf eine Datei außerhalb ersetzt", async () => {
    const path = file("seite.html");
    const outside = file("fremd.txt", SECRET, aussen);
    const built = takeBuildFiles(`Fertig.\n\n${tag(path)}`, deps());
    expect(built.files).toEqual([path]);

    rmSync(path);
    symlinkSync(outside, path);
    await built.deliver({ chatId: GROUP, topicId: 7 });
    expectOnlyHint("seite.html");
    expect(readFileSync(outside, "utf8")).toBe(SECRET);
  });

  test("geprüfte Datei gelöscht", async () => {
    const path = file("seite.html");
    const built = takeBuildFiles(`Fertig.\n\n${tag(path)}`, deps());
    expect(built.files).toEqual([path]);

    rmSync(path);
    await built.deliver({ chatId: GROUP, topicId: 7 });
    expectOnlyHint("seite.html");
  });

  test("Ordner über der Datei durch einen Symlink nach außen ersetzt (dort liegt eine gleichnamige Datei)", async () => {
    const path = file(join("projekt", "index.html"));
    file(join("projekt", "index.html"), SECRET, aussen);
    const built = takeBuildFiles(`Fertig.\n\n${tag(path)}`, deps());
    expect(built.files).toEqual([path]);

    rmSync(join(bau, "projekt"), { recursive: true });
    symlinkSync(join(aussen, "projekt"), join(bau, "projekt"));
    // Derselbe Pfad führt jetzt nach außen
    expect(readFileSync(path, "utf8")).toBe(SECRET);
    await built.deliver({ chatId: GROUP, topicId: 7 });
    expectOnlyHint("index.html");
  });

  const swaps: [string, (path: string) => void][] = [
    ["durch einen Ordner ersetzt", path => {
      rmSync(path);
      mkdirSync(path);
    }],
    ["inzwischen leer", path => writeFileSync(path, "")],
  ];
  for (const [label, swap] of swaps) {
    test(`geprüfte Datei ${label}`, async () => {
      const path = file("seite.html");
      const built = takeBuildFiles(`Fertig.\n\n${tag(path)}`, deps());
      expect(built.files).toEqual([path]);

      swap(path);
      await built.deliver({ chatId: GROUP, topicId: 7 });
      expectOnlyHint("seite.html");
    });
  }

  test("Symlink nach außen statt der Datei: derselbe Hinweis und dieselbe Log-Zeile, ob es das Ziel gibt oder nicht", async () => {
    const hints: (string | undefined)[] = [];
    for (const target of [file("fremd.txt", SECRET, aussen), join(aussen, "gibt-es-nicht.txt")]) {
      sends = [];
      const path = file("seite.html");
      const built = takeBuildFiles(`Fertig.\n\n${tag(path)}`, deps());
      expect(built.files).toEqual([path]);

      rmSync(path);
      symlinkSync(target, path);
      await built.deliver({ chatId: GROUP, topicId: 7 });
      expectOnlyHint("seite.html");
      hints.push(sends[0].input.text);
      rmSync(path);
    }
    expect(hints[1]).toBe(hints[0]);
    expect(logs).toHaveLength(2);
    expect(logs[1]).toBe(logs[0]);
  });

  // stageFile öffnet mit O_NONBLOCK: An einer benannten Pipe ohne Schreiber kehrt das Öffnen sofort
  // zurück, die Pipe gilt als geänderte Datei. Ohne den Schalter wartete open auf einen Schreiber und
  // deliver kehrte nie zurück. Die zwei Sekunden und das eigene Zeitlimit machen einen Rückfall zum
  // Fehlschlag statt zum Hänger.
  test("geprüfte Datei durch eine benannte Pipe (FIFO) ersetzt: deliver hängt nicht, nur der Hinweis", async () => {
    const path = file("seite.html");
    const built = takeBuildFiles(`Fertig.\n\n${tag(path)}`, deps());
    expect(built.files).toEqual([path]);
    rmSync(path);
    expect(Bun.spawnSync(["mkfifo", path]).exitCode).toBe(0);

    const delivery = built.deliver({ chatId: GROUP, topicId: 7 }).then(() => "fertig" as const);
    const outcome = await Promise.race([delivery, Bun.sleep(2000).then(() => "hängt" as const)]);
    if (outcome === "hängt") {
      // Einen Schreiber öffnen, damit das wartende open zurückkommt und der Test nichts offen lässt
      closeSync(openSync(path, constants.O_WRONLY | constants.O_NONBLOCK));
      await delivery;
    }
    expect(outcome).toBe("fertig");
    expectOnlyHint("seite.html");
    // Die Pipe ist nicht gelesen und nicht entfernt worden
    expect(statSync(path).isFIFO()).toBe(true);
  }, 10_000);

  test("zwei geprüfte Dateien, die erste wird zur Pipe: die zweite kommt trotzdem an", async () => {
    const a = file("eins.html", "<p>eins</p>");
    const b = file("zwei.html", "<p>zwei</p>");
    const built = takeBuildFiles(`Fertig.\n\n${tag(a)}\n${tag(b)}`, deps());
    expect(built.files).toEqual([a, b]);
    rmSync(a);
    expect(Bun.spawnSync(["mkfifo", a]).exitCode).toBe(0);

    const delivery = built.deliver({ chatId: GROUP, topicId: 7 }).then(() => "fertig" as const);
    const outcome = await Promise.race([delivery, Bun.sleep(2000).then(() => "hängt" as const)]);
    if (outcome === "hängt") {
      closeSync(openSync(a, constants.O_WRONLY | constants.O_NONBLOCK));
      await delivery;
    }
    expect(outcome).toBe("fertig");
    expect(sends.map(s => s.input.fileName ?? "hinweis")).toEqual(["zwei.html", "hinweis"]);
    expect(sends[0].content).toBe("<p>zwei</p>");
    expectHint(sends[1].input, ["eins.html"], { chatId: GROUP, topicId: 7 });
    expect(readdirSync(ablage)).toEqual([]);
  }, 10_000);
});

describe("Rest der Antwort: zeichengleich bis auf den Tag", () => {
  // Zwei Leerzeilen zwischen den Funktionen, Einrückung mit Leerzeichen und Tabulator, Leerraum am Zeilenende
  const CODE = "```python\ndef eins():\n    return 1   \n\n\ndef zwei():\n\treturn 2\t\n    \n```";

  test("ein Codeblock in derselben Antwort bleibt zeichengleich", () => {
    const path = file("seite.html");
    const built = takeBuildFiles(`So sieht es aus:\n\n${CODE}\n\n${tag(path)}`, deps());
    expect(built.reply).toBe(`So sieht es aus:\n\n${CODE}`);
    expect(built.files).toEqual([path]);
  });

  test("Tag zwischen Text und Codeblock: seine Zeile und eine der beiden Leerzeilen gehen, alles Übrige bleibt", () => {
    const path = file("seite.html");
    // Drei Leerzeilen und Leerraum am Zeilenende an anderer Stelle bleiben stehen
    const rest = `${CODE}\n\nDanach mehr.   \n\n\n\nEnde.\t\nLetzte Zeile.`;
    const built = takeBuildFiles(`Erst die Datei:\n\n${tag(path)}\n\n${rest}`, deps());
    expect(built.reply).toBe(`Erst die Datei:\n\n${rest}`);
    expect(built.files).toEqual([path]);
  });

  test("eingerückter Code, Tabelle und Zitat neben dem Tag bleiben, wie sie sind", () => {
    const path = file("seite.html");
    const before = "Vorweg.\n\n    eingerückt als Code   \n\n| A | B |\n|---|---|\n| 1 | 2 |  \n\n> Zitat  \n> zweite Zeile";
    const after = "Schluss.  \nLetzte Zeile.";
    const built = takeBuildFiles(`${before}\n\n${tag(path)}\n\n${after}`, deps());
    expect(built.reply).toBe(`${before}\n\n${after}`);
    expect(built.files).toEqual([path]);
  });

  test("der erwähnte Tag im Codeblock bleibt samt Leerraum stehen, nur der wirksame geht", () => {
    const path = file("seite.html");
    const mention = "```\n[DATEI: /Users/demo/beispiel.html]   \n```";
    const built = takeBuildFiles(`So schreibst du ihn:\n\n${mention}\n\n${tag(path)}\n`, deps());
    expect(built.reply).toBe(`So schreibst du ihn:\n\n${mention}`);
    expect(built.files).toEqual([path]);
  });

  const blankLines: [string, (t: string) => string, string][] = [
    ["ohne Leerzeilen", t => `Oben.\n${t}\nUnten.`, "Oben.\nUnten."],
    ["Leerzeile nur davor", t => `Oben.\n\n${t}\nUnten.`, "Oben.\n\nUnten."],
    ["Leerzeile nur danach", t => `Oben.\n${t}\n\nUnten.`, "Oben.\n\nUnten."],
    ["Leerzeile davor und danach: eine davon geht mit", t => `Oben.\n\n${t}\n\nUnten.`, "Oben.\n\nUnten."],
    ["je zwei Leerzeilen davor und danach: genau eine geht mit", t => `Oben.\n\n\n${t}\n\n\nUnten.`, "Oben.\n\n\n\nUnten."],
  ];
  for (const [label, wrap, expected] of blankLines) {
    test(`Tag allein auf seiner Zeile, ${label}`, () => {
      const path = file("seite.html");
      const built = takeBuildFiles(wrap(tag(path)), deps());
      expect(built.reply).toBe(expected);
      expect(built.files).toEqual([path]);
    });
  }

  test("Aufzählung, deren Punkte nur aus einem Tag bestehen: die Zeilen gehen samt Aufzählungszeichen (-, *, +, 1., 2))", () => {
    const paths = ["eins.html", "zwei.html", "drei.html", "vier.html", "fuenf.html"].map(name => file(name));
    const [a, b, c, d, e] = paths.map(tag);
    const built = takeBuildFiles(`Gebaut habe ich:\n- ${a}\n* ${b}\n+ ${c}\n1. ${d}\n2) ${e}\n\nViel Spaß.`, deps());
    expect(built.reply).toBe("Gebaut habe ich:\n\nViel Spaß.");
    expect(built.files).toEqual(paths);
  });

  test("Tag als ein Punkt unter anderen: nur dieser Punkt geht, auch eingerückt", () => {
    const path = file("seite.html");
    const flat = takeBuildFiles(`Gebaut:\n- Startseite\n- ${tag(path)}\n- Impressum`, deps());
    expect(flat.reply).toBe("Gebaut:\n- Startseite\n- Impressum");
    expect(flat.files).toEqual([path]);
    const nested = takeBuildFiles(`- Seiten\n  - ${tag(path)}\n  - Impressum\n- Bilder`, deps());
    expect(nested.reply).toBe("- Seiten\n  - Impressum\n- Bilder");
    expect(nested.files).toEqual([path]);
  });

  test("Punkt mit Text und Tag: nur der Tag geht, Aufzählungszeichen und Text bleiben", () => {
    const path = file("seite.html");
    const behind = takeBuildFiles(`Gebaut:\n- Startseite: ${tag(path)}\n- Impressum`, deps());
    expect(behind.reply).toBe("Gebaut:\n- Startseite: \n- Impressum");
    expect(behind.files).toEqual([path]);
    const ahead = takeBuildFiles(`Gebaut:\n- ${tag(path)} ist die Startseite\n- Impressum`, deps());
    expect(ahead.reply).toBe("Gebaut:\n- ist die Startseite\n- Impressum");
    expect(ahead.files).toEqual([path]);
  });

  const inline: [string, (t: string) => string, string][] = [
    ["zwischen zwei Wörtern: von zwei Leerzeichen bleibt eins", t => `Die Datei ${t} ist fertig.`, "Die Datei ist fertig."],
    ["vor einem Satzzeichen: das Leerzeichen davor bleibt", t => `Die Datei ${t}, wie besprochen.`, "Die Datei , wie besprochen."],
    ["ohne Leerraum davor und danach", t => `Siehe${t}hier.`, "Siehehier."],
    ["am Zeilenanfang vor Text: das Leerzeichen danach bleibt", t => `Oben.\n${t} ist die Seite.`, "Oben.\n ist die Seite."],
    ["zwischen zwei Tabulatoren: einer bleibt", t => `Links\t${t}\tRechts`, "Links\tRechts"],
    ["mit mehreren Leerzeichen davor und danach: die davor bleiben", t => `Links   ${t}   Rechts`, "Links   Rechts"],
  ];
  for (const [label, wrap, expected] of inline) {
    test(`Tag mitten im Text, ${label}`, () => {
      const path = file("seite.html");
      const built = takeBuildFiles(wrap(tag(path)), deps());
      expect(built.reply).toBe(expected);
      expect(built.files).toEqual([path]);
    });
  }

  test("zwei Tags in einem Satz: beide gehen, der Satz bleibt", () => {
    const a = file("eins.html");
    const b = file("zwei.html");
    const built = takeBuildFiles(`Erst ${tag(a)} dann ${tag(b)} fertig.`, deps());
    expect(built.reply).toBe("Erst dann fertig.");
    expect(built.files).toEqual([a, b]);
  });

  test("Windows-Zeilenenden (\\r\\n) bleiben, wo sie sind", () => {
    const path = file("seite.html");
    const cases: [string, string, string][] = [
      ["eigene Zeile zwischen zwei Absätzen", `Fertig.\r\n\r\n${tag(path)}\r\n\r\nMehr dazu morgen.\r\n`, "Fertig.\r\n\r\nMehr dazu morgen."],
      ["eigene Zeile ohne Leerzeilen", `Oben.\r\n${tag(path)}\r\nUnten.`, "Oben.\r\nUnten."],
      ["mitten im Satz", `Die Datei ${tag(path)} liegt bereit.\r\nMehr dazu morgen.\r\n`, "Die Datei liegt bereit.\r\nMehr dazu morgen."],
      ["am Zeilenende", `Fertig. ${tag(path)}\r\nMehr dazu morgen.`, "Fertig. \r\nMehr dazu morgen."],
      ["Punkt einer Aufzählung", `Gebaut:\r\n- Startseite\r\n- ${tag(path)}\r\n- Impressum\r\n`, "Gebaut:\r\n- Startseite\r\n- Impressum"],
    ];
    for (const [label, reply, expected] of cases) {
      const built = takeBuildFiles(reply, deps());
      // label steht nur für die Fehlermeldung dabei
      expect([label, built.reply]).toEqual([label, expected]);
      expect(built.files).toEqual([path]);
    }
  });

  test("Codeblock mit Windows-Zeilenenden bleibt zeichengleich, der erwähnte Tag darin bleibt stehen", () => {
    const path = file("seite.html");
    const code = "```\r\nzeile 1  \r\n\r\n\r\n  [DATEI: /Users/demo/beispiel.html]\t\r\n```";
    const built = takeBuildFiles(`Beispiel:\r\n\r\n${code}\r\n\r\n${tag(path)}\r\n`, deps());
    expect(built.reply).toBe(`Beispiel:\r\n\r\n${code}`);
    expect(built.files).toEqual([path]);
  });

  test("am Ende gehen Leerzeilen am Anfang und Leerraum am Ende; die Einrückung der ersten Zeile und das Innere bleiben", () => {
    const path = file("seite.html");
    const built = takeBuildFiles(`\n \t\n   Oben.   \n\nMitte.\t\n\n${tag(path)}\n\n\n`, deps());
    expect(built.reply).toBe("   Oben.   \n\nMitte.");
    expect(built.files).toEqual([path]);
  });

  test("ein eingerückter Codeblock ganz am Anfang behält seine Einrückung", () => {
    const path = file("seite.html");
    const built = takeBuildFiles(`    npm install\n    npm run build\n\n${tag(path)}`, deps());
    expect(built.reply).toBe("    npm install\n    npm run build");
    expect(built.files).toEqual([path]);
  });

  test("dieselbe abgelehnte Datei mehrfach genannt: ein Satz, und sie zählt einmal", () => {
    const outside = "/Users/demo/woanders/geheim.txt";
    const built = takeBuildFiles(`Hier.\n${tag(outside)}\n${tag(outside)}\n${tag(outside)}`, deps());
    expect(built.files).toEqual([]);
    expect(built.reply).toBe("Hier.\n\nDatei „geheim.txt“ nicht gesendet: im Bauordner gibt es diese Datei nicht.");
    // Sechs verschiedene abgelehnte Dateien, eine davon doppelt: fünf Sätze und genau eine weitere
    const many = [1, 2, 3, 4, 5, 6, 6].map(n => tag(`/Users/demo/woanders/x${n}.txt`)).join("\n");
    const lines = takeBuildFiles(`Hier.\n${many}`, deps()).reply.split("\n\n");
    expect(lines).toHaveLength(7);
    expect(lines.at(-1)).toBe("Eine weitere Datei ebenfalls nicht gesendet.");
  });
});

describe("Abschnitt im Prompt und Zustellung passen zusammen", () => {
  test("die Schreibweise aus dem Abschnitt wird erkannt, die Höchstzahl stimmt", () => {
    const path = file("seite.html");
    const section = buildFolderPromptSection(state());
    const example = /`(\[[A-Z]+: <absoluter Pfad>\])`/.exec(section)?.[1] ?? "";
    expect(example).not.toBe("");
    const built = takeBuildFiles(`Fertig.\n\n${example.replace("<absoluter Pfad>", path)}`, deps());
    expect(built.reply).toBe("Fertig.");
    expect(built.files).toEqual([path]);
    expect(section).toContain("(höchstens 5)");
  });
});
