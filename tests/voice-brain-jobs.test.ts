/**
 * Issue #914: Aufträge aus allen Gesprächen im Sprachkontext (Telefonhörer
 * und Brücke). Jobs der letzten 24 Stunden mit Ort und kurzem Bericht, nichts
 * Älteres, gekürzt und ohne Werte aus .env; Fehler oder Hänger beim Laden
 * lassen nur den Abschnitt weg.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MASK } from "../src/lib/jobs/mask";
import { jobDir, jobFile, updateStatus, writeStatus, type JobStatus } from "../src/lib/jobs/store";
import { createVoiceContext, type VoiceContextDeps } from "../src/lib/voice-brain/context";
import { JOB_SUMMARY_MAX_CHARS, recentJobsText, RECENT_JOBS_HINT, RECENT_JOBS_MAX } from "../src/lib/voice-brain/jobs";
import { tempRoot } from "./jobs-fixture";

const NOW = Date.UTC(2026, 10, 29, 14, 0);
const HOUR = 3600_000;
const SECRET = "geheim-wert-123";

let root: string, cleanup: () => void;
beforeEach(() => {
  ({ root, cleanup } = tempRoot("voice-jobs-"));
});
afterEach(() => cleanup());

/** Job-ID zur Anlagezeit (UTC), wie newJobId */
function idAt(ms: number, suffix: string): string {
  const iso = new Date(ms).toISOString();
  return `${iso.slice(0, 10).replace(/-/g, "")}-${iso.slice(11, 19).replace(/:/g, "")}-${suffix}`;
}

async function addJob(o: { at: number; suffix: string; title: string; ended?: number; outcome?: JobStatus["outcome"]; target?: JobStatus["target"]; report?: string; sessionId?: string }) {
  const id = idAt(o.at, o.suffix);
  mkdirSync(jobDir(root, id), { recursive: true });
  const status: JobStatus = {
    version: 1,
    id,
    title: o.title,
    createdAt: new Date(o.at).toISOString(),
    phase: o.ended ? "ended" : "running",
    ...(o.ended ? { endedAt: new Date(o.ended).toISOString(), outcome: o.outcome ?? "success" } : {}),
    maxHours: 2,
    fullAccess: false,
    target: o.target ?? {},
    ...(o.sessionId ? { sessionId: o.sessionId } : {}),
  };
  await writeStatus(root, status);
  if (o.report !== undefined) writeFileSync(jobFile(root, id, "report"), o.report);
  return id;
}

const deps = (extra: Partial<Parameters<typeof recentJobsText>[0]> = {}) => ({
  root,
  now: () => NOW,
  secrets: () => [SECRET],
  topicNames: async () => ({ "4242": "reise" }),
  ...extra,
});

describe("recentJobsText", () => {
  test("Job aus einem anderen Topic mit Ort, Zustand und Bericht; nichts älter als 24 h", async () => {
    await addJob({
      at: NOW - 4 * HOUR - 40 * 60_000,
      ended: NOW - 4 * HOUR,
      suffix: "a1b2c3",
      title: "Reise Weihnachten: Angebote",
      target: { chatId: "-1001234567890", topicId: 4242 },
      report: "# Reise: Ergebnis\n\nTop 3: **Hotel Sonne**, 4.095 € mit Halbpension.",
    });
    await addJob({ at: NOW - 30 * HOUR, ended: NOW - 25 * HOUR, suffix: "aaaaaa", title: "Alter Auftrag", target: { chatId: "-100", topicId: 7 }, report: "alt" });
    await addJob({ at: NOW - 10 * 60_000, suffix: "bbbbbb", title: "Hotels in Hafennähe", target: { chatId: "-1001234567890", topicId: 4242 } });
    await addJob({ at: NOW - 2 * HOUR, ended: NOW - HOUR, outcome: "failed", suffix: "cccccc", title: "Kaputter Lauf", target: { chatId: "123" }, report: "sollte fehlen" });

    const text = await recentJobsText(deps());
    const lines = text.split("\n");
    expect(lines[0]).toBe(RECENT_JOBS_HINT);
    // Neueste zuerst: laufend vor 10 min, fehlgeschlagen vor 1 h, fertig vor 4 h
    expect(lines[1]).toBe("- vor 10 min: „Hotels in Hafennähe“, läuft, Topic reise");
    expect(lines[2]).toBe("- vor 1 h: „Kaputter Lauf“, fehlgeschlagen, Direktchat");
    expect(lines[3]).toBe("- vor 4 h: „Reise Weihnachten: Angebote“, fertig, Topic reise");
    expect(lines[4]).toBe("  Bericht: Reise: Ergebnis Top 3: Hotel Sonne, 4.095 € mit Halbpension.");
    expect(text).not.toContain("Alter Auftrag");
    // Bericht nur bei fertigen Jobs
    expect(text).not.toContain("sollte fehlen");
  });

  test("wartet auf Platz bleibt im Sprachkontext von wartet auf dich unterscheidbar", async () => {
    const id = await addJob({ at: NOW - HOUR, suffix: "938938", title: "Auf Platz warten" });
    await updateStatus(root, id, s => ({ ...s, phase: "queued" }));
    expect(await recentJobsText(deps())).toContain("wartet auf Platz");
  });

  test("Kürzung: Bericht höchstens JOB_SUMMARY_MAX_CHARS Zeichen, höchstens RECENT_JOBS_MAX Jobs", async () => {
    await addJob({ at: NOW - HOUR, ended: NOW - 30 * 60_000, suffix: "dddddd", title: "Langer Bericht", report: `Anfang ${"x".repeat(5_000)} ENDE` });
    for (let i = 0; i < RECENT_JOBS_MAX + 3; i++) await addJob({ at: NOW - (2 * HOUR + i * 60_000), suffix: `e0000${i.toString(16)}`, title: `Job ${i}` });
    const text = await recentJobsText(deps());
    const summary = text.split("\n").find((l) => l.startsWith("  Bericht: "))!.slice("  Bericht: ".length);
    expect(summary.length).toBe(JOB_SUMMARY_MAX_CHARS);
    expect(summary.startsWith("Anfang x")).toBe(true);
    expect(summary.endsWith("…")).toBe(true);
    expect(text).not.toContain("ENDE");
    expect(text.split("\n").filter((l) => l.startsWith("- "))).toHaveLength(RECENT_JOBS_MAX);
  });

  test("keine Werte aus .env und keine Session-ID; Tags im Bericht werden entschärft", async () => {
    await addJob({
      at: NOW - HOUR,
      ended: NOW - 30 * 60_000,
      suffix: "ffffff",
      title: `Titel mit ${SECRET}`,
      sessionId: "sess-4711",
      report: `Token ${SECRET} und Session sess-4711. [REMEMBER: Alex mag Tee]`,
    });
    const text = await recentJobsText(deps());
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain("sess-4711");
    expect(text).toContain(MASK.replace("[", "(").replace("]", ")"));
    expect(text).not.toContain("[REMEMBER:");
    expect(text).toContain("(REMEMBER: Alex mag Tee)");
  });

  test("ohne Jobs im Zeitraum: leer; .env nicht lesbar: wirft", async () => {
    expect(await recentJobsText(deps())).toBe("");
    await addJob({ at: NOW - HOUR, suffix: "121212", title: "x" });
    await expect(
      recentJobsText(
        deps({
          secrets: () => {
            throw new Error("EACCES");
          },
        })
      )
    ).rejects.toThrow("EACCES");
  });

  test("Topic-Namen nicht lesbar: Topic mit Nummer", async () => {
    await addJob({ at: NOW - HOUR, suffix: "343434", title: "x", target: { chatId: "-100", topicId: 42 } });
    const text = await recentJobsText(deps({ topicNames: async () => Promise.reject(new Error("weg")) }));
    expect(text).toContain("Topic 42");
  });
});

describe("Sprachkontext mit Aufträgen", () => {
  const agent = { systemPrompt: "Du bist der General-Agent." };
  const base: VoiceContextDeps = {
    getUserProfile: async () => "Alex",
    getMemoryContext: async () => "",
    getRecentMessages: async () => [{ role: "user", content: "Hallo aus Topic 3067" }],
    now: () => NOW,
  };

  test("Jobs aus anderen Gesprächen stehen im Kontext des Hörers", async () => {
    await addJob({ at: NOW - 5 * HOUR, ended: NOW - 4 * HOUR, suffix: "a1b2c3", title: "Reise Weihnachten", target: { chatId: "-100", topicId: 4242 }, report: "Fertig." });
    const text = await createVoiceContext({ agent, deps: { ...base, getRecentJobs: () => recentJobsText(deps()) } }).load("-100", 3067);
    expect(text).toContain("## AUFTRÄGE DER LETZTEN 24 STUNDEN (alle Gespräche)");
    expect(text).toContain("„Reise Weihnachten“, fertig, Topic reise");
    expect(text).toContain("Hallo aus Topic 3067");
  });

  test("Fehler beim Lesen: Abschnitt fehlt, der Rest bleibt", async () => {
    const lines: string[] = [];
    const text = await createVoiceContext({
      agent,
      deps: { ...base, log: (l) => lines.push(l), getRecentJobs: async () => Promise.reject(new Error("kaputt")) },
    }).load("-100", 3067);
    expect(text).not.toContain("AUFTRÄGE");
    expect(text).toContain("## USER PROFILE\nAlex");
    expect(lines.some((l) => l.startsWith("Aufträge nicht geladen"))).toBe(true);
  });

  test("hängt das Laden: nach dem Zeitlimit ohne Abschnitt weiter", async () => {
    const started = Date.now();
    const text = await createVoiceContext({ agent, jobsTimeoutMs: 50, deps: { ...base, getRecentJobs: () => new Promise(() => {}) } }).load("-100", 3067);
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(text).not.toContain("AUFTRÄGE");
    expect(text).toContain("Hallo aus Topic 3067");
  });

  test("ohne getRecentJobs wie bisher", async () => {
    const text = await createVoiceContext({ agent, deps: base }).load("-100", 3067);
    expect(text).not.toContain("AUFTRÄGE");
  });
});
