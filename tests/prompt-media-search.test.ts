/** Issue #819: echte Medien-Vorspänne, Suchquellen und Motoren als Attrappen. */
import { describe, expect, test } from "bun:test";
import type { Asset, Message } from "../src/lib/store/types";
import { buildMediaPrompt, prepareMedia, type MediaDeps, type MediaInput } from "../src/lib/media-turn";
import { processInBackground } from "../src/lib/process-background";
import { buildPromptContext, buildResumePrompt, type PromptSources } from "../src/lib/prompt-builder";
import { searchTextForPrompt } from "../src/lib/prompt-search-text";
import { fallbackContextFor } from "../src/lib/fallback/context";
import * as F from "./media-fixture";

const QUESTION = "How can I disable the sesrch photos from the files app";
const CHAT = "test-media-search";
const UPLOADS = "/home/alex/tybo/uploads";
const MEMORY = "Fakten: kurze Antworten. Ziele: mehr lesen.";
const KNOWLEDGE = "Vorrang: bestätigte Entscheidung.";
const DELTA = "Neuer Fakt seit Sessionbeginn.";
const OPTS = { chatId: CHAT, agentName: "general", topicId: 7, channel: "web" as const };

/** Kein Schreiben, Hochladen, Transkribieren oder Modellaufruf nach außen. */
async function media(kind: MediaInput["kind"], caption?: string, options: {
  asset?: boolean;
  transcript?: string;
  input?: Partial<MediaInput>;
} = {}) {
  const deps: MediaDeps = {
    mkdir: async () => undefined,
    writeFile: async () => undefined,
    unlink: async () => undefined,
    uploadAssetQuick: async () => options.asset === false ? null : { id: "asset-test" } as Asset,
    updateAssetDescription: async () => undefined,
    transcribeAudio: async () => options.transcript ?? "Gesprochene Frage",
    uploadsDir: UPLOADS,
    now: () => 1,
    uuid: () => "x",
    logError: () => undefined,
  };
  const bytes = kind === "video"
    ? new Uint8Array(await Bun.file(new URL("./fixtures/recordings/video-faststart.mp4", import.meta.url)).arrayBuffer())
    : { image: F.JPEG, document: F.PDF, audio: F.OGG_OPUS }[kind];
  return prepareMedia({
    kind, bytes, ext: "jpg", chatId: CHAT, caption, fileName: "plan.pdf",
    source: { channel: "web" }, ...options.input,
  }, deps);
}

async function backgroundPhoto(text?: string, asset = true): Promise<string> {
  const prompts: string[] = [];
  await processInBackground({ chatId: CHAT, threadId: 7, photoFileId: "photo-test", text }, {
    sessionKey: () => `topic:${CHAT}:7`,
    send: async () => undefined,
    typing: async () => undefined,
    downloadPhoto: async () => `${UPLOADS}/photo_1_x.jpg`,
    uploadAsset: async () => asset ? { id: "asset-test" } : null,
    callClaude: async prompt => { prompts.push(prompt); return "Antwort"; },
    finishAsset: (_id, response) => response,
    log: () => undefined,
  });
  expect(prompts).toHaveLength(1);
  return prompts[0];
}

function sources() {
  const queries: Record<"memory" | "knowledge" | "similar" | "followUp" | "followUpKnowledge", string[]> = {
    memory: [], knowledge: [], similar: [], followUp: [], followUpKnowledge: [],
  };
  const searches: unknown[][] = [];
  const hit: Message = { id: "old", chat_id: CHAT, role: "assistant", content: "Frühere passende Antwort." };
  const s: PromptSources = {
    topicPurposes: () => ({}),
    searchScope: () => "chat", ownChatIds: () => [], topicName: async () => undefined,
    agent: () => undefined, overrides: () => "", consultation: () => "",
    profile: async () => "Profil", core: async () => "Kern", claudeNotes: async () => "", agyRules: async () => "", buildFolder: () => "",
    memory: async query => { queries.memory.push(query); return { context: MEMORY, factIds: ["known"] }; },
    knowledge: async query => { queries.knowledge.push(query); return KNOWLEDGE; },
    followUpKnowledge: async query => {
      queries.followUpKnowledge.push(query);
      return [{ id: "k-found", category: "learning", title: "Gespeicherte Recherche", content: "Passendes Wissen." }];
    },
    openThreads: async () => [],
    recent: async () => [{ ...hit, id: "recent", content: "Jüngster Verlauf." }],
    recentIds: async () => ["recent"],
    similar: async (chat, query, limit, options) => {
      queries.similar.push(query);
      searches.push([chat, limit, options]);
      return [hit];
    },
    followUp: async (chat, query, limit, facts, options) => {
      queries.followUp.push(query);
      searches.push([chat, limit, options, facts]);
      return { messages: [hit], facts: [{ id: "found", type: "fact", content: "Passender Fakt." }] };
    },
    memorySince: async () => ({ context: DELTA, factIds: ["updated"] }),
    now: () => new Date("2026-11-24T12:00:00Z"), timeZone: () => "UTC",
  };
  return { s, queries, searches };
}

/** Jeder Erzeuger wird an allen fünf Suchaufrufen und allen drei Prompts geprüft. */
async function verify(prompt: string, expected: string) {
  expect(searchTextForPrompt(prompt)).toBe(expected);
  const { s, queries, searches } = sources();
  const fresh = await buildPromptContext({ ...OPTS, userMessage: prompt, engine: "api" }, s);
  let shown: string[] = [];
  const resume = await buildResumePrompt({ ...OPTS, userMessage: prompt, sinceMs: 1,
    shownFactIds: ["known"], onFactsShown: ids => { shown = ids; },
  }, s);
  expect(queries.memory).toEqual([expected]);
  expect(queries.knowledge).toEqual([expected]);
  expect(queries.similar).toEqual(expected.trim() ? [expected] : []);
  expect(queries.followUp).toEqual(expected.trim() ? [expected] : []);
  expect(queries.followUpKnowledge).toEqual(expected.trim() ? [expected] : []);
  for (const output of [fresh.fullPrompt, fresh.apiPrompt!, resume]) {
    expect(output).toEndWith(`## USER MESSAGE\n${prompt}`);
  }
  for (const output of [fresh.fullPrompt, fresh.apiPrompt!, fresh.fallbackContext]) {
    expect(output).toContain("## MEMORY");
    expect(output).toContain(MEMORY);
    expect(output).toContain(KNOWLEDGE);
    expect(output).toContain("Jüngster Verlauf.");
  }
  expect(resume).toContain(`## MEMORY UPDATES\nFacts and goals added since this session began:\n${DELTA}`);
  if (!expected.trim()) {
    expect(searches).toEqual([]);
    expect(shown).toEqual(["known", "updated"]);
    expect(resume).not.toContain("## RELEVANT FACTS");
    expect(resume).not.toContain("## RELEVANT KNOWLEDGE");
    for (const output of [fresh.fullPrompt, fresh.apiPrompt!, fresh.fallbackContext, resume]) {
      expect(output).not.toContain("## SEMANTIC SEARCH RESULTS");
    }
  } else {
    expect(searches).toEqual([
      [CHAT, 5, { excludeIds: ["recent"], minTerms: 2 }],
      [CHAT, 5, { excludeIds: ["recent"], minTerms: 2 }, { limit: 10, excludeIds: ["known"] }],
    ]);
    expect(shown).toEqual(["known", "updated", "found"]);
    expect(resume).toContain("## RELEVANT FACTS");
    expect(resume).toContain("## RELEVANT KNOWLEDGE");
    expect(fresh.fullPrompt).toContain("## SEMANTIC SEARCH RESULTS");
  }
}

describe("Medien-Suchtext aus echten Erzeugern", () => {
  for (const asset of [true, false]) {
    test(`#818: prepareMedia sucht nur mit der Frage, Asset ${asset}`, async () => {
      const prepared = await media("image", QUESTION, { asset });
      expect(prepared.prompt).toContain(`${UPLOADS}/photo_1_x.jpg`);
      await verify(prepared.prompt, QUESTION);
    });
    test(`#818: processInBackground sucht nur mit der Frage, Asset ${asset}`, async () => {
      await verify(await backgroundPhoto(QUESTION, asset), QUESTION);
    });
    test(`Bild ohne Text: prepareMedia sucht nicht, MEMORY bleibt, Asset ${asset}`, async () => {
      await verify((await media("image", undefined, { asset })).prompt, "");
    });
    test(`Bild ohne Text: processInBackground sucht nicht, Asset ${asset}`, async () => {
      await verify(await backgroundPhoto(undefined, asset), "");
    });
  }

  test("#818: buildMediaPrompt mit zwei Web-Bildern entfernt Pfade und ASSET_DESC-Hinweis", async () => {
    const prepared = [await media("image"), await media("image", undefined, { asset: false })];
    const prompt = buildMediaPrompt(prepared, QUESTION);
    expect(prompt).toContain("[Image 1 of 2 attached:");
    expect(prompt).toContain("[Image 2 of 2 attached:");
    expect(prompt).toContain("There are 2 images.");
    await verify(prompt, QUESTION);
  });

  test("buildMediaPrompt mit nur einem Bild nutzt dessen unveränderten Prompt", async () => {
    const prepared = await media("image", QUESTION);
    await verify(buildMediaPrompt([prepared], QUESTION), QUESTION);
  });

  test("mehrere Bilder ohne Text: auch der Sammel-Platzhalter wird nicht gesucht", async () => {
    await verify(buildMediaPrompt([await media("image"), await media("image")], ""), "");
  });

  for (const kind of ["document", "video"] as const) {
    test(`${kind}: Nutzertext ohne User-says-Etikett`, async () => {
      await verify((await media(kind, QUESTION, { input: { durationSec: 12 } })).prompt, QUESTION);
    });
    test(`${kind} ohne Text: Platzhalter wird nicht gesucht`, async () => {
      await verify((await media(kind, undefined, { input: { durationSec: 12 } })).prompt, "");
    });
    test(`${kind}: User says am Anfang der Bildunterschrift bleibt Nutzertext`, async () => {
      const text = "User says: Diesen Text bitte erklären.";
      await verify((await media(kind, text)).prompt, text);
    });
  }

  test("Dokument ohne Dateinamen: auch der erzeugte Standardname wird nicht gesucht", async () => {
    const prepared = await media("document", undefined, { input: { fileName: undefined, source: { channel: "telegram" } } });
    await verify(prepared.prompt, "");
  });

  for (const caption of [undefined, "Bitte mit Beispielen."]) {
    test(`Sprachnachricht: Transkript bleibt, Web-Bildunterschrift ${caption ? "kommt dazu" : "fehlt"}`, async () => {
      const transcript = "Gesprochene Frage.\nZweite Zeile.\n\nNoch ein Absatz.";
      const prepared = await media("audio", caption, { transcript });
      await verify(prepared.prompt, [transcript, caption].filter(Boolean).join("\n\n"));
    });
  }

  test("gemischte Web-Anhänge: Transkripte plus Text, keine Pfade oder Hinweise", async () => {
    const prepared = [await media("audio", undefined, { transcript: "Erstes Transkript" }),
      await media("document"), await media("image"), await media("video"),
      await media("audio", undefined, { transcript: "Zweites Transkript" }), await media("image")];
    await verify(buildMediaPrompt(prepared, QUESTION), `Erstes Transkript\n\nZweites Transkript\n\n${QUESTION}`);
    await verify(buildMediaPrompt(prepared, ""), "Erstes Transkript\n\nZweites Transkript");
  });

  test("Dokument und Video ohne Text: keine Suche mit Pfaden oder Sammel-Platzhalter", async () => {
    await verify(buildMediaPrompt([await media("document"), await media("video")], ""), "");
  });

  test("Bild mit leerem oder bloßem Leerraumtext sucht nicht", async () => {
    for (const caption of ["", "  \n\t  "]) {
      await verify((await media("image", caption)).prompt, "");
      await verify(await backgroundPhoto(caption), "");
    }
  });
});

describe("Nutzertext bleibt erhalten", () => {
  const literal = "Bitte erkläre User says: und [Image attached: als Text.\n\n(asset: Beispiel)\nUser says: nächste Zeile";
  for (const text of [QUESTION, "  Frage mit Leerraum.  ", literal,
    "User says: Das habe ich selbst geschrieben.", "[Image attached: /home/alex/beispiel.jpg]",
    "User sent a photo. Describe and respond to it.", "User sent a document: plan.pdf",
    "User sent a video. Analyze it and respond.", "User sent 2 attachments. Describe and respond to them.",
  ]) {
    test(`ohne Anhang unverändert: ${text.split("\n")[0]}`, async () => {
      await verify(text, text);
    });
  }
  test("Etiketten und Platzhalter innerhalb einer Bildunterschrift bleiben", async () => {
    const caption = `${literal}\n\nUser sent a photo. Describe and respond to it.`;
    await verify((await media("image", caption)).prompt, caption);
    await verify(buildMediaPrompt([await media("image"), await media("document")], caption), caption);
  });
  test("Bildunterschrift beginnt selbst mit User says: nur das erzeugte Etikett fällt weg", async () => {
    const caption = "User says: wörtlich.\n[Image attached: ebenfalls wörtlich]";
    await verify((await media("image", caption)).prompt, caption);
    await verify(await backgroundPhoto(caption), caption);
  });
  test("Dokumenttext mit anderem Dateinamen ist kein Platzhalter", async () => {
    await verify((await media("document", "User sent a document: anderer-name.pdf")).prompt, "User sent a document: anderer-name.pdf");
  });
  for (const kind of ["document", "video"] as const) {
    test(`${kind}: Bildvorspann als wörtlicher Nutzertext bleibt erhalten`, async () => {
      for (const caption of ["[Image attached: /home/alex/beispiel.jpg]", "[Image 1 of 2 attached: /home/alex/beispiel.jpg]"]) {
        await verify((await media(kind, caption)).prompt, caption);
      }
    });
  }
  test("Transkript mit Etiketten auf derselben Zeile bleibt", async () => {
    const transcript = "User says: ist Englisch. [Image attached: ist ein Vorspann.";
    await verify((await media("audio", undefined, { transcript })).prompt, transcript);
  });
  test("Fallback-Kontext nutzt denselben Suchtext auch ohne eigenen Motor-Prompt", async () => {
    const { s, queries } = sources();
    const prompt = (await media("image", QUESTION)).prompt;
    const context = await fallbackContextFor({ chatId: CHAT, message: prompt }, opts => buildPromptContext(opts, s));
    expect(queries).toEqual({ memory: [QUESTION], knowledge: [QUESTION], similar: [QUESTION], followUp: [], followUpKnowledge: [] });
    expect(context).toContain(MEMORY);
    expect(context).toContain("## SEMANTIC SEARCH RESULTS");
  });
});
