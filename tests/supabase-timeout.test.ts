import { afterEach, expect, test } from "bun:test";
import { getStore } from "../src/lib/store";
import { getSupabase } from "../src/lib/supabase";
import { buildPromptContext, buildResumePrompt } from "../src/lib/prompt-builder";
import { readSupabaseContext, supabaseFetch, supabaseRequestTimeout, supabaseUnavailable, withSupabaseDeadline, withSupabaseRecovery, withSupabaseTurnBudget } from "../src/lib/supabase-request";
import { writeMessage } from "../src/lib/store/supabase/messages";
import { scheduleStoreFor } from "../src/lib/schedule/store";
import { useFakeSupabase } from "./supabase-fixture";

const cleanups: (() => void)[] = [];
afterEach(() => { while (cleanups.length) cleanups.pop()!(); delete process.env.TYBO_SUPABASE_TIMEOUT_MS; });
const fake = (options: Parameters<typeof useFakeSupabase>[0]) => {
  const f = useFakeSupabase(options); cleanups.push(f.restore); return f;
};
const message = { chat_id: "42", role: "user" as const, content: "Ein Test", metadata: { msgId: "test-1" } };
const never = () => new Promise<Response>(() => {});

test("Client bricht einen hängenden Transport ab, auch wenn der Abort ignoriert wird", async () => {
  process.env.TYBO_SUPABASE_TIMEOUT_MS = "40";
  const f = fake({ respond: never });
  const start = performance.now();
  const answer = await getSupabase()!.from("messages").select("id");
  expect(answer.error).not.toBeNull();
  expect(performance.now() - start).toBeLessThan(200);
  expect(f.requests[0].signal?.aborted).toBe(true);
});

for (const scope of [withSupabaseTurnBudget, withSupabaseDeadline]) {
  test(`${scope.name}: abgelaufene Frist ohne Anfrage ist keine Datenbankstörung`, async () => {
    process.env.TYBO_SUPABASE_TIMEOUT_MS = "100";
    const f = fake({});
    await scope(async () => {
      expect((await supabaseFetch("http://supabase.test/rest/v1/messages")).ok).toBe(true);
      await Bun.sleep(150);
      await expect(supabaseFetch("http://supabase.test/rest/v1/messages")).rejects.toMatchObject({ name: "TimeoutError" });
      expect(f.requests).toHaveLength(1);
      expect(supabaseUnavailable()).toBe(false);
    });
    expect((await supabaseFetch("http://supabase.test/rest/v1/messages")).ok).toBe(true);
    expect(f.requests).toHaveLength(2);
  });
}

test("Frist umfasst den Antwortkörper und erhält einen Abbruch des Aufrufers", async () => {
  process.env.TYBO_SUPABASE_TIMEOUT_MS = "40";
  const f = fake({ respond: () => new Response(new ReadableStream({ start() {} })) });
  await expect(supabaseFetch("http://supabase.test/rest/v1/messages")).rejects.toThrow();
  expect(f.requests[0].signal?.aborted).toBe(true);
  const controller = new AbortController(); controller.abort();
  await expect(withSupabaseRecovery(() => supabaseFetch("http://supabase.test/rest/v1/messages", { signal: controller.signal }))).rejects.toThrow();
});

test("Edge und Rückfall teilen die Frist; alle echten Prompt-Lesepfade warten danach nicht erneut", async () => {
  process.env.TYBO_SUPABASE_TIMEOUT_MS = "60";
  let available = true;
  const f = fake({ respond: request => {
    if (request.url.pathname.startsWith("/functions/")) available = false;
    // Nach dem Edge-Aufruf hängt auch die Nachprüfung, selbst bei positiver Restfrist.
    return available ? undefined : never();
  } });
  const start = performance.now();
  expect(await getStore().messages.save(message)).toBe(true);
  const options = { chatId: "42", userMessage: "Ein Test", agentName: "general" };
  // Nur lokale Profil-/Kernquellen ersetzen; Gedächtnis, Wissen, recent,
  // recentIds, Suche und Delta laufen durch ihre echten Supabase-Adapter.
  const local = { profile: async () => "", core: async () => "" };
  const prompt = await buildPromptContext(options, local);
  const resume = await buildResumePrompt({ ...options, sinceMs: 1 }, local);
  let engineStarted = 0;
  const engine = async () => { engineStarted = performance.now(); };
  await engine();
  expect(prompt.fullPrompt).toContain("Ein Test");
  expect(resume).toContain("Ein Test");
  expect(engineStarted - start).toBeLessThan(200);
  expect(f.requests.filter(r => r.url.pathname.startsWith("/functions/"))).toHaveLength(1);
  expect(f.requests.at(-1)!.signal?.aborted).toBe(true);
});

test("vor dem Direkt-Insert erkannt: alte Function hat gespeichert, ihre Antwort ging verloren", async () => {
  let saved = false;
  const f = fake({
    rows: () => saved ? [{ ...message, id: 1 }] : [],
    edgeResponse: () => { saved = true; throw new TypeError("Antwort verloren"); },
  });
  expect(await writeMessage(message, getSupabase()!)).toBe(true);
  expect(f.requests.filter(r => r.method === "POST" && r.url.pathname === "/rest/v1/messages")).toHaveLength(0);
});

test("404 ist keine Datenbankstörung, Direkt-Insert bleibt nutzbar", async () => {
  const f = fake({ edgeResponse: () => new Response(null, { status: 404 }) });
  expect(await writeMessage(message, getSupabase()!)).toBe(true);
  expect(await writeMessage({ ...message, metadata: { msgId: "zweite" } }, getSupabase()!)).toBe(true);
  expect(f.requests.filter(r => r.method === "POST" && r.url.pathname === "/rest/v1/messages")).toHaveLength(2);
});

test("23505 beim Direkt-Insert gilt nur mit vorhandener Kennung im Chat als Erfolg", async () => {
  let inserted = false;
  fake({ rows: () => inserted ? [{ ...message, id: 1 }] : [], respond: request => {
    if (request.method === "POST" && request.url.pathname === "/rest/v1/messages") {
      inserted = true;
      return Response.json({ code: "23505", message: "Kennung schon gespeichert" }, { status: 409 });
    }
  } });
  expect(await writeMessage(message, getSupabase()!)).toBe(true);
});

test("eigener Erinnerungsclient begrenzt sein Warten ebenfalls", async () => {
  process.env.TYBO_SUPABASE_TIMEOUT_MS = "30";
  const f = fake({ respond: never });
  const schedule = scheduleStoreFor({ SUPABASE_URL: "http://supabase.test", SUPABASE_SERVICE_ROLE_KEY: "test-key" }, "/tmp");
  await schedule.list();
  expect(f.requests[0].signal?.aborted).toBe(true);
});

test("Dateien, Löschen und Import haben eigene Fristen; Gesamtfrist begrenzt mehrere Aufrufe", async () => {
  expect(supabaseRequestTimeout("http://supabase.test/storage/v1/object", "POST")).toBe(120_000);
  expect(supabaseRequestTimeout("http://supabase.test/rest/v1/messages", "DELETE")).toBe(60_000);
  fake({ respond: async () => { await Bun.sleep(25); return Response.json([]); } });
  await expect(withSupabaseDeadline(async () => {
    await supabaseFetch("http://supabase.test/rest/v1/messages");
    await supabaseFetch("http://supabase.test/rest/v1/messages");
  }, 35)).rejects.toThrow();
});

test("hängende Embedding-Vorstufe bekommt nur die verbleibende Turn-Frist", async () => {
  process.env.TYBO_SUPABASE_TIMEOUT_MS = "100";
  fake({ respond: async () => { await Bun.sleep(70); return Response.json([]); } });
  const start = performance.now();
  await withSupabaseTurnBudget(async () => {
    await supabaseFetch("http://supabase.test/rest/v1/messages");
    expect(await readSupabaseContext(() => new Promise<string>(() => {}), "leer")).toBe("leer");
  });
  expect(performance.now() - start).toBeLessThan(155);
});

for (const throws of [false, true]) {
  test(`verschachtelter Turn beendet das Budget auch ohne Motor: Fehler=${throws}`, async () => {
    process.env.TYBO_SUPABASE_TIMEOUT_MS = "100";
    fake({});
    await withSupabaseTurnBudget(async () => {
      await supabaseFetch("http://supabase.test/rest/v1/messages");
      const turn = withSupabaseTurnBudget(async () => {
        if (throws) throw new Error("Vorbereitung abgebrochen");
        return "fertig";
      });
      if (throws) await expect(turn).rejects.toThrow("Vorbereitung abgebrochen");
      else expect(await turn).toBe("fertig");
      await Bun.sleep(150);
      expect((await supabaseFetch("http://supabase.test/rest/v1/messages")).ok).toBe(true);
    });
  });
}
