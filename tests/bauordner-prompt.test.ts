/**
 * Issue #1061 (Bauordner): der Abschnitt zum Bauordner im Prompt
 * (src/lib/prompt-builder.ts). Die Quelle buildFolder liefert den fertigen
 * Abschnitt. Im Prompt steht er nur, wenn drei Dinge zusammenkommen: Der Turn
 * gibt den Bauordner frei (Angabe buildFolder, aus TurnOptions.buildFolder),
 * der Motor ist Claude Code, und der Agent hat keine eigene Werkzeugliste. Im
 * frischen Prompt ist er dann die letzte Regel, im fortgesetzten steht er nur
 * mit bekanntem Agenten, beide Male direkt vor der Nachricht des Nutzers.
 * Turns ohne Freigabe (Konsultation, /board, Befehl, Telefon), andere Motoren,
 * Agenten mit Werkzeugliste und der Kontext der Ersatzmodelle bekommen ihn nie;
 * ohne Freigabe wird die Quelle gar nicht erst gefragt.
 *
 * Abnahmekriterium: Ohne Bauordner ändert sich nichts. Liefert die Quelle
 * nichts (oder wirft sie), ist der Prompt zeichengleich mit dem Prompt ganz
 * ohne diese Quelle. Ohne eigene Quelle gilt der Stand des Prozesses, im
 * Testlauf also „aus“; den Stand davor halten zusätzlich die festen
 * Prompt-Fassungen in tests/prompt-builder.test.ts fest.
 *
 * Alle Quellen sind Attrappen. Die Gegenproben mit dem Stand des Prozesses
 * schalten den Bauordner über die Umgebung ein: Home und Bauordner im
 * Temp-Ordner, Betrieb „nur Dateien“, so liest der Test keine
 * Claude-Einstellungen des Rechners.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { IMAGE_TAG_SECTION } from "../src/agents/prompt-parts";
import type { AgentConfig } from "../src/agents/types";
import {
  BUILD_FOLDER_COMMANDS,
  BUILD_FOLDER_ENABLED,
  BUILD_FOLDER_ENV_NAMES,
  BUILD_FOLDER_PATH,
  BUILD_FOLDER_STATE_DIR,
  buildFolderApplies,
  buildFolderPromptSection,
  currentBuildFolder,
} from "../src/lib/bauordner";
import type { EngineId } from "../src/lib/engines";
import {
  buildFolderPromptChanges,
  buildPromptContext,
  buildResumePrompt,
  type PromptContext,
  type PromptSources,
} from "../src/lib/prompt-builder";
import { isolateShellEnv } from "./shell-env";

const NOW = new Date("2026-12-09T12:05:00Z");
const ZONE = "Europe/Berlin";
const SECTION = "## BAUORDNER\nProbe";
const BREAK = "\n\n---\n\n";

// Echte Pfade: unter macOS ist der Temp-Ordner ein Symlink nach /private
const tempDir = (name: string) => realpathSync(mkdtempSync(join(tmpdir(), `tybo-bauordner-prompt-${name}-`)));
/** Bauordner und Home für die Gegenproben mit dem Stand des Prozesses */
const bau = tempDir("bau");
const heim = tempDir("heim");
// Der Unterordner ist das Zeichen, dass die Einrichtung den Bauordner angelegt hat
mkdirSync(join(bau, BUILD_FOLDER_STATE_DIR));
afterAll(() => {
  for (const dir of [bau, heim]) rmSync(dir, { recursive: true, force: true });
});

// Ohne diese Variablen ist der Bauordner im Prozess aus. Die Preload-Datei entfernt sie; ohne sie sorgt die Datei selbst dafür.
isolateShellEnv(Object.fromEntries(BUILD_FOLDER_ENV_NAMES.map(name => [name, undefined])));
// Ein laufender tybo vererbt seinen Projektordner (GO_PROJECT_ROOT) an Unterprozesse, und die Preload-Datei lässt ihn stehen.
// Der Stand des Bauordners schützte diesen Ordner sonst mit: kein Test soll am Ordner eines laufenden Bots hängen.
isolateShellEnv({ GO_PROJECT_ROOT: undefined });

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

/** Über die Umgebung eingeschaltet wie im Betrieb; „nur Dateien“ liest keine Claude-Einstellungen */
const enabled = (): Record<string, string | undefined> => ({
  HOME: heim, [BUILD_FOLDER_ENABLED]: "true", [BUILD_FOLDER_PATH]: bau, [BUILD_FOLDER_COMMANDS]: "aus",
});

const AGENTS: Record<string, AgentConfig> = {
  // darf alle Werkzeuge
  general: { name: "General", systemPrompt: "SYSTEM-GENERAL", model: "m" },
  // eigene Werkzeugliste: die soll eng bleiben
  recherche: { name: "Recherche", systemPrompt: "SYSTEM-RECHERCHE", model: "m", allowedTools: ["WebSearch", "Read"] },
  leer: { name: "Leer", systemPrompt: "SYSTEM-LEER", model: "m", allowedTools: [] },
};

/** Quellen-Attrappen wie vor dem Bauordner: ohne die Quelle buildFolder */
function baseSources(over: Partial<Omit<PromptSources, "buildFolder">> = {}): Omit<PromptSources, "buildFolder"> {
  return {
    topicPurposes: () => ({}),
    topicName: async () => undefined,
    searchScope: () => "chat",
    ownChatIds: () => [],
    agent: name => AGENTS[name],
    overrides: () => "",
    consultation: () => "",
    profile: async () => "Name: Alex",
    core: async () => "",
    memory: async () => "FACTS:\n- mag Tee",
    knowledge: async () => "- [howto] Drucker",
    followUpKnowledge: async () => [],
    claudeNotes: async () => "",
    agyRules: async () => "",
    openThreads: async () => [],
    recent: async () => [],
    recentIds: async () => [],
    similar: async () => [],
    followUp: async () => ({ messages: [], facts: [] }),
    memorySince: async () => "- [fact] wohnt in Leipzig",
    now: () => NOW,
    timeZone: () => ZONE,
    ...over,
  };
}

/** Vollständige Quellen mit dieser Quelle für den Bauordner */
const withFolder = (buildFolder: () => string, over: Partial<Omit<PromptSources, "buildFolder">> = {}): PromptSources => ({
  ...baseSources(over),
  buildFolder,
});

/** Quellen, die nichts liefern: leerer Abschnitt oder Fehler beim Lesen des Stands */
const SILENT: [string, () => string][] = [
  ["liefert nichts", () => ""],
  ["wirft", () => {
    throw new Error("Stand nicht lesbar");
  }],
];

const OTHER_ENGINES: (EngineId | undefined)[] = ["codex", "opencode", "agy", "api", undefined];
const ALL_ENGINES: (EngineId | undefined)[] = ["claude", ...OTHER_ENGINES];
const label = (engine: EngineId | undefined) => engine ?? "ohne Motor";

/** Turn ohne Freigabe des Bauordners, wie Konsultation, /board, Befehl oder Telefon ihn bauen */
const FRESH_PLAIN = { userMessage: "Frage", chatId: "100", agentName: "general" };
const RESUME_PLAIN = { userMessage: "Weiter", chatId: "100", agentName: "general" };
/** Turn, der den Bauordner freigibt (TurnOptions.buildFolder) */
const FRESH = { ...FRESH_PLAIN, buildFolder: true };
const RESUME = { ...RESUME_PLAIN, buildFolder: true };
/** Quelle, die den Abschnitt liefert und mitzählt, wie oft sie gefragt wurde */
function countingSource(): { source: () => string; asked: () => number } {
  let count = 0;
  return {
    source: () => {
      count++;
      return SECTION;
    },
    asked: () => count,
  };
}
const sections = (prompt: string) => prompt.split(BREAK);
/** Alle Texte, die der frische Prompt liefert */
const texts = (result: PromptContext) => [result.fullPrompt, result.apiSystem ?? "", result.apiPrompt ?? "", result.fallbackContext];
/** Der Prompt ohne Abschnitt, in den section direkt vor der Nachricht des Nutzers eingefügt ist */
function insertedBeforeMessage(prompt: string, section: string): string {
  const cut = prompt.lastIndexOf("## USER MESSAGE\n");
  return prompt.slice(0, cut) + section + BREAK + prompt.slice(cut);
}

describe("ohne Freigabe des Turns: nie ein Abschnitt, die Quelle wird nicht gefragt", () => {
  /** Angabe fehlt oder ist ausdrücklich false */
  const UNRELEASED: [string, { buildFolder?: boolean }][] = [
    ["ohne die Angabe buildFolder", {}],
    ["mit buildFolder: false", { buildFolder: false }],
  ];

  for (const [what, release] of UNRELEASED) {
    test(`frischer Prompt ${what}: kein Abschnitt, für keinen Motor und keinen Agenten`, async () => {
      const counted = countingSource();
      for (const engine of ALL_ENGINES) {
        for (const agentName of ["general", "leer", "recherche"]) {
          const opts = { ...FRESH_PLAIN, ...release, agentName, engine };
          const result = await buildPromptContext(opts, withFolder(counted.source));
          for (const text of texts(result)) expect(text).not.toContain("BAUORDNER");
          // zeichengleich mit dem Prompt ganz ohne diese Quelle
          expect(result).toStrictEqual(await buildPromptContext(opts, baseSources()));
        }
      }
      expect(counted.asked()).toBe(0);
    });

    test(`fortgesetzter Prompt ${what}: kein Abschnitt, für keinen Motor und keinen Agenten`, async () => {
      const counted = countingSource();
      for (const engine of ALL_ENGINES) {
        for (const agentName of ["general", "leer", "recherche", undefined]) {
          const opts = { userMessage: "Weiter", chatId: "100", ...release, engine, ...(agentName ? { agentName } : {}) };
          const prompt = await buildResumePrompt(opts, withFolder(counted.source));
          expect(prompt).not.toContain("BAUORDNER");
          expect(prompt).toBe(await buildResumePrompt(opts, baseSources()));
        }
      }
      expect(counted.asked()).toBe(0);
    });
  }

  test("derselbe Turn mit Freigabe bekommt den Abschnitt: der Unterschied ist genau dieser eine Abschnitt", async () => {
    const plain = await buildPromptContext({ ...FRESH_PLAIN, engine: "claude" }, withFolder(() => SECTION));
    const released = await buildPromptContext({ ...FRESH, engine: "claude" }, withFolder(() => SECTION));
    expect(plain.fullPrompt).not.toContain("BAUORDNER");
    expect(released.fullPrompt).toBe(insertedBeforeMessage(plain.fullPrompt, SECTION));

    const plainResume = await buildResumePrompt({ ...RESUME_PLAIN, engine: "claude" }, withFolder(() => SECTION));
    const releasedResume = await buildResumePrompt({ ...RESUME, engine: "claude" }, withFolder(() => SECTION));
    expect(plainResume).not.toContain("BAUORDNER");
    expect(releasedResume).toBe(insertedBeforeMessage(plainResume, SECTION));
  });
});

describe("frischer Prompt (buildPromptContext), Turn mit Freigabe", () => {
  test("Claude Code und Agent ohne Werkzeugliste: der Abschnitt steht als letzte Regel direkt vor USER MESSAGE", async () => {
    const counted = countingSource();
    const result = await buildPromptContext({ ...FRESH, engine: "claude" }, withFolder(counted.source));
    const parts = sections(result.fullPrompt);
    expect(parts.at(-1)).toBe("## USER MESSAGE\nFrage");
    expect(parts.at(-2)).toBe(SECTION);
    // nach den übrigen Regeln
    expect(parts.at(-3)).toBe(IMAGE_TAG_SECTION);
    expect(result.fullPrompt.split("## BAUORDNER")).toHaveLength(2);
    // Ersatzmodelle haben keinen Bauordner: ihr Kontext bleibt ohne den Abschnitt
    expect(result.fallbackContext).not.toContain("BAUORDNER");
    expect(result.apiPrompt).not.toContain("BAUORDNER");
    expect(counted.asked()).toBe(1);
  });

  test("mit Abschnitt ändert sich am Prompt nur dieser eine Abschnitt", async () => {
    const without = await buildPromptContext({ ...FRESH, engine: "claude" }, baseSources());
    const result = await buildPromptContext({ ...FRESH, engine: "claude" }, withFolder(() => SECTION));
    expect(result.fullPrompt).toBe(insertedBeforeMessage(without.fullPrompt, SECTION));
    expect(result.apiPrompt).toBe(without.apiPrompt);
    expect(result.fallbackContext).toBe(without.fallbackContext);
  });

  test("auch mit allen übrigen Abschnitten (Topic-Zweck, Treffer) bleibt er direkt vor USER MESSAGE", async () => {
    const sources = withFolder(() => SECTION, {
      topicPurposes: () => ({ "7": "Gartenplaner", "8": "Werkstatt" }),
      similar: async () => [{ chat_id: "-100555", role: "user", content: "Ökostrom ist wichtig", created_at: "2026-11-30T09:00:00Z" }],
    });
    const result = await buildPromptContext({ ...FRESH, chatId: "-100555", topicId: 7, engine: "claude" }, sources);
    expect(result.fullPrompt).toContain("Gartenplaner");
    expect(result.fullPrompt).toContain("Ökostrom ist wichtig");
    expect(sections(result.fullPrompt).slice(-2)).toEqual([SECTION, "## USER MESSAGE\nFrage"]);
  });

  for (const engine of OTHER_ENGINES) {
    test(`${label(engine)} trotz Freigabe: kein Abschnitt, die Quelle wird nicht gefragt`, async () => {
      const counted = countingSource();
      const result = await buildPromptContext({ ...FRESH, engine }, withFolder(counted.source));
      for (const text of texts(result)) expect(text).not.toContain("BAUORDNER");
      expect(result).toStrictEqual(await buildPromptContext({ ...FRESH, engine }, baseSources()));
      expect(counted.asked()).toBe(0);
    });
  }

  test("ganz ohne Angabe eines Motors: kein Abschnitt", async () => {
    const result = await buildPromptContext(FRESH, withFolder(() => SECTION));
    for (const text of texts(result)) expect(text).not.toContain("BAUORDNER");
  });

  test("Agent mit eigener Werkzeugliste trotz Freigabe: kein Abschnitt, die Quelle wird nicht gefragt", async () => {
    const counted = countingSource();
    const opts = { ...FRESH, agentName: "recherche", engine: "claude" as const };
    const result = await buildPromptContext(opts, withFolder(counted.source));
    expect(result.fullPrompt).toContain("SYSTEM-RECHERCHE");
    for (const text of texts(result)) expect(text).not.toContain("BAUORDNER");
    expect(result).toStrictEqual(await buildPromptContext(opts, baseSources()));
    expect(counted.asked()).toBe(0);
  });

  test("unbekannter Agent (die Quelle kennt ihn nicht): kein Abschnitt", async () => {
    const result = await buildPromptContext({ ...FRESH, agentName: "gibt-es-nicht", engine: "claude" }, withFolder(() => SECTION));
    for (const text of texts(result)) expect(text).not.toContain("BAUORDNER");
  });

  test("Abschnitt und Rechte am Aufruf gehen zusammen: eine leere Werkzeugliste zählt wie keine (buildFolderApplies)", async () => {
    for (const agentName of ["general", "leer", "recherche"]) {
      const result = await buildPromptContext({ ...FRESH, agentName, engine: "claude" }, withFolder(() => SECTION));
      const rights = buildFolderApplies({ cwd: process.cwd(), allowedTools: AGENTS[agentName].allowedTools });
      expect(result.fullPrompt.includes(SECTION)).toBe(rights);
    }
    expect(buildFolderApplies({ cwd: process.cwd(), allowedTools: [] })).toBe(true);
    expect(buildFolderApplies({ cwd: process.cwd(), allowedTools: ["Read"] })).toBe(false);
  });

  for (const [what, source] of SILENT) {
    test(`die Quelle ${what}: kein Abschnitt, der Prompt ist zeichengleich mit dem ohne diese Quelle`, async () => {
      for (const engine of ALL_ENGINES) {
        for (const agentName of ["general", "recherche"]) {
          const opts = { ...FRESH, agentName, engine };
          const result = await buildPromptContext(opts, withFolder(source));
          for (const text of texts(result)) expect(text).not.toContain("BAUORDNER");
          // kein leerer Abschnitt, kein zusätzlicher Trenner
          expect(sections(result.fullPrompt).every(part => part.trim() !== "")).toBe(true);
          expect(result).toStrictEqual(await buildPromptContext(opts, baseSources()));
        }
      }
    });
  }
});

describe("fortgesetzter Prompt (buildResumePrompt), Turn mit Freigabe", () => {
  test("Claude Code mit agentName: der Abschnitt steht direkt vor USER MESSAGE", async () => {
    const counted = countingSource();
    const prompt = await buildResumePrompt({ ...RESUME, engine: "claude" }, withFolder(counted.source));
    expect(sections(prompt).slice(-2)).toEqual([SECTION, "## USER MESSAGE\nWeiter"]);
    expect(prompt.split("## BAUORDNER")).toHaveLength(2);
    expect(counted.asked()).toBe(1);
  });

  test("eine leere Werkzeugliste zählt wie keine: der Abschnitt steht da", async () => {
    const prompt = await buildResumePrompt({ ...RESUME, agentName: "leer", engine: "claude" }, withFolder(() => SECTION));
    expect(sections(prompt).slice(-2)).toEqual([SECTION, "## USER MESSAGE\nWeiter"]);
  });

  test("mit Abschnitt ändert sich am Prompt nur dieser eine Abschnitt", async () => {
    const without = await buildResumePrompt({ ...RESUME, engine: "claude" }, baseSources());
    const prompt = await buildResumePrompt({ ...RESUME, engine: "claude" }, withFolder(() => SECTION));
    expect(prompt).toBe(insertedBeforeMessage(without, SECTION));
  });

  test("auch mit allen übrigen Abschnitten (Merk-Einträge, Treffer, Topic-Zweck) bleibt er direkt vor USER MESSAGE", async () => {
    const sources = withFolder(() => SECTION, {
      topicPurposes: () => ({ "7": "Gartenplaner", "8": "Werkstatt" }),
      followUp: async () => ({
        messages: [{ chat_id: "-100555", role: "user", content: "Ökostrom ist wichtig", created_at: "2026-11-30T09:00:00Z" }],
        facts: [],
      }),
    });
    const prompt = await buildResumePrompt({
      ...RESUME, chatId: "-100555", topicId: 7, engine: "claude", sinceMs: NOW.getTime() - 3_600_000,
    }, sources);
    expect(prompt).toContain("wohnt in Leipzig");
    expect(prompt).toContain("Ökostrom ist wichtig");
    expect(prompt).toContain("Gartenplaner");
    expect(sections(prompt).slice(-2)).toEqual([SECTION, "## USER MESSAGE\nWeiter"]);
  });

  test("ohne agentName trotz Freigabe: kein Abschnitt, auch für Claude Code", async () => {
    const counted = countingSource();
    const opts = { userMessage: "Weiter", chatId: "100", engine: "claude" as const, buildFolder: true };
    const prompt = await buildResumePrompt(opts, withFolder(counted.source));
    expect(prompt).not.toContain("BAUORDNER");
    expect(prompt).toBe(await buildResumePrompt(opts, baseSources()));
    expect(counted.asked()).toBe(0);
  });

  for (const engine of OTHER_ENGINES) {
    test(`${label(engine)} trotz Freigabe: kein Abschnitt, die Quelle wird nicht gefragt`, async () => {
      const counted = countingSource();
      const prompt = await buildResumePrompt({ ...RESUME, engine }, withFolder(counted.source));
      expect(prompt).not.toContain("BAUORDNER");
      expect(prompt).toBe(await buildResumePrompt({ ...RESUME, engine }, baseSources()));
      expect(counted.asked()).toBe(0);
    });
  }

  test("ganz ohne Angabe eines Motors: kein Abschnitt", async () => {
    expect(await buildResumePrompt(RESUME, withFolder(() => SECTION))).not.toContain("BAUORDNER");
  });

  test("Agent mit eigener Werkzeugliste oder unbekannter Agent trotz Freigabe: kein Abschnitt, die Quelle wird nicht gefragt", async () => {
    const counted = countingSource();
    for (const agentName of ["recherche", "gibt-es-nicht"]) {
      const opts = { ...RESUME, agentName, engine: "claude" as const };
      const prompt = await buildResumePrompt(opts, withFolder(counted.source));
      expect(prompt).not.toContain("BAUORDNER");
      expect(prompt).toBe(await buildResumePrompt(opts, baseSources()));
    }
    expect(counted.asked()).toBe(0);
  });

  for (const [what, source] of SILENT) {
    test(`die Quelle ${what}: kein Abschnitt, der Prompt ist zeichengleich mit dem ohne diese Quelle`, async () => {
      for (const engine of ALL_ENGINES) {
        for (const agentName of ["general", "recherche", undefined]) {
          const opts = { userMessage: "Weiter", chatId: "100", buildFolder: true, engine, ...(agentName ? { agentName } : {}) };
          const prompt = await buildResumePrompt(opts, withFolder(source));
          expect(prompt).not.toContain("BAUORDNER");
          expect(sections(prompt).every(part => part.trim() !== "")).toBe(true);
          expect(prompt).toBe(await buildResumePrompt(opts, baseSources()));
        }
      }
    });
  }
});

describe("ohne eigene Quelle gilt der Stand des Prozesses", () => {
  test("Bauordner aus (Testlauf): kein Abschnitt trotz Freigabe, frisch und fortgesetzt", async () => {
    expect(process.env[BUILD_FOLDER_ENABLED]).toBeUndefined();
    const fresh = await buildPromptContext({ ...FRESH, engine: "claude" }, baseSources());
    for (const text of texts(fresh)) expect(text).not.toContain("BAUORDNER");
    expect(await buildResumePrompt({ ...RESUME, engine: "claude" }, baseSources())).not.toContain("BAUORDNER");
    // ob der Turn freigibt, ändert bei ausgeschaltetem Bauordner nichts
    expect(fresh).toStrictEqual(await buildPromptContext({ ...FRESH_PLAIN, engine: "claude" }, baseSources()));
    expect(await buildResumePrompt({ ...RESUME, engine: "claude" }, baseSources()))
      .toBe(await buildResumePrompt({ ...RESUME_PLAIN, engine: "claude" }, baseSources()));
  });

  test("Gegenprobe: eingeschaltet und freigegeben steht der echte Abschnitt im Prompt, mit Pfad und Tag, nur für Claude Code", async () => {
    const off = await buildPromptContext({ ...FRESH, engine: "claude" }, baseSources());
    const offResume = await buildResumePrompt({ ...RESUME, engine: "claude" }, baseSources());
    await withEnv(enabled(), async () => {
      const section = buildFolderPromptSection(currentBuildFolder());
      expect(section).toStartWith("## BAUORDNER\n");
      expect(section).toContain(bau);
      expect(section).toContain("`[DATEI: <absoluter Pfad>]`");

      const fresh = await buildPromptContext({ ...FRESH, engine: "claude" }, baseSources());
      expect(fresh.fullPrompt).toBe(insertedBeforeMessage(off.fullPrompt, section));
      expect(fresh.fallbackContext).toBe(off.fallbackContext);
      expect(await buildResumePrompt({ ...RESUME, engine: "claude" }, baseSources())).toBe(insertedBeforeMessage(offResume, section));

      // andere Motoren und Agenten mit Werkzeugliste auch dann nicht
      expect((await buildPromptContext({ ...FRESH, engine: "codex" }, baseSources())).fullPrompt).not.toContain("BAUORDNER");
      expect((await buildPromptContext({ ...FRESH, agentName: "recherche", engine: "claude" }, baseSources())).fullPrompt).not.toContain("BAUORDNER");
      expect(await buildResumePrompt({ userMessage: "Weiter", chatId: "100", engine: "claude", buildFolder: true }, baseSources())).not.toContain("BAUORDNER");
    });
  });

  test("Gegenprobe: eingeschaltet, aber vom Turn nicht freigegeben, bleibt der Prompt wie bei ausgeschaltetem Bauordner", async () => {
    const off = await buildPromptContext({ ...FRESH_PLAIN, engine: "claude" }, baseSources());
    const offResume = await buildResumePrompt({ ...RESUME_PLAIN, engine: "claude" }, baseSources());
    await withEnv(enabled(), async () => {
      expect(currentBuildFolder()).toMatchObject({ active: true, path: bau });
      for (const release of [{}, { buildFolder: false }]) {
        const fresh = await buildPromptContext({ ...FRESH_PLAIN, ...release, engine: "claude" }, baseSources());
        for (const text of texts(fresh)) expect(text).not.toContain("BAUORDNER");
        expect(fresh).toStrictEqual(off);
        expect(await buildResumePrompt({ ...RESUME_PLAIN, ...release, engine: "claude" }, baseSources())).toBe(offResume);
      }
    });
  });
});

describe("buildFolderPromptChanges: passt der gebaute Prompt noch zum Motor?", () => {
  test("true genau dann, wenn genau einer der beiden Motoren Claude Code ist und es einen Abschnitt gibt", () => {
    for (const built of ALL_ENGINES) {
      for (const next of ALL_ENGINES) {
        const oneIsClaude = [built, next].filter(engine => engine === "claude").length === 1;
        expect(buildFolderPromptChanges(built, next, () => SECTION)).toBe(oneIsClaude);
        // ohne Abschnitt (Bauordner aus) ändert ein Motorwechsel nichts
        expect(buildFolderPromptChanges(built, next, () => "")).toBe(false);
      }
    }
  });

  test("ausdrücklich: Wechsel von und zu Claude Code, kein Wechsel, Wechsel unter anderen Motoren", () => {
    const read = () => SECTION;
    expect(buildFolderPromptChanges("claude", "codex", read)).toBe(true);
    expect(buildFolderPromptChanges("codex", "claude", read)).toBe(true);
    expect(buildFolderPromptChanges("claude", undefined, read)).toBe(true);
    expect(buildFolderPromptChanges(undefined, "claude", read)).toBe(true);
    expect(buildFolderPromptChanges("claude", "claude", read)).toBe(false);
    expect(buildFolderPromptChanges("codex", "agy", read)).toBe(false);
    expect(buildFolderPromptChanges("api", "api", read)).toBe(false);
    expect(buildFolderPromptChanges(undefined, undefined, read)).toBe(false);
  });

  test("ohne dritte Angabe gilt der Stand des Prozesses: im Testlauf aus, eingeschaltet true", async () => {
    expect(process.env[BUILD_FOLDER_ENABLED]).toBeUndefined();
    expect(buildFolderPromptChanges("claude", "codex")).toBe(false);
    expect(buildFolderPromptChanges("codex", "claude")).toBe(false);
    await withEnv(enabled(), () => {
      expect(buildFolderPromptChanges("claude", "codex")).toBe(true);
      expect(buildFolderPromptChanges("codex", "claude")).toBe(true);
      expect(buildFolderPromptChanges("claude", "claude")).toBe(false);
      expect(buildFolderPromptChanges("codex", "agy")).toBe(false);
    });
  });
});
