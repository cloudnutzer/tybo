import { afterEach, expect, test } from "bun:test";
import { getStore } from "../src/lib/store";
import { supabaseMessageReads } from "../src/lib/store/supabase/message-reads";
import { FILE_COLUMNS } from "../src/lib/store/supabase/message-files";
import { useFakeSupabase } from "./supabase-fixture";

let fake: ReturnType<typeof useFakeSupabase> | undefined;
afterEach(() => { fake?.restore(); fake = undefined; });

test("über 200 Dateien: genau eine schlanke Abfrage je Seite, Sitzung und stabiler Zeilencursor", async () => {
  const rows = Array.from({ length: 225 }, (_, i) => ({ id: String(225 - i), created_at: "2026-12-01T10:00:00.123456Z", role: "assistant",
    file: { id: crypto.randomUUID(), name: "Bericht.pdf", size: 12, mime: "application/pdf" }, display_only: true, msgId: i + 1 }));
  fake = useFakeSupabase({ respond: request => {
    const filters = request.url.searchParams.getAll("or");
    const before = filters[1]?.match(/id\.lt\.(\d+)/)?.[1];
    const selected = rows.filter(row => !before || Number(row.id) < Number(before));
    return Response.json(selected.slice(0, Number(request.url.searchParams.get("limit"))));
  } });
  const store = getStore();
  let before: { createdAt: string; id: string } | undefined;
  const ids: string[] = [];
  for (let page = 0; page < 5; page++) {
    const result = await store.messages.filePage("-100123", 42, { limit: 50, before });
    expect(fake.requests).toHaveLength(page + 1);
    const params = fake.requests.at(-1)!.url.searchParams;
    expect(params.get("select")).toBe(FILE_COLUMNS);
    expect(params.get("select")).not.toMatch(/content|embedding|filePath|originalFile|assetId/);
    expect(params.get("session_key")).toBe("eq.topic:-100123:42");
    expect(params.get("chat_id")).toBe("eq.-100123");
    expect(params.get("order")).toBe("created_at.desc,id.desc");
    expect(params.getAll("or")[0]).toContain("metadata->file.not.is.null");
    if (before) expect(params.getAll("or")[1]).toContain(`id.lt.${before.id}`);
    ids.push(...result.map(row => row.id));
    const last = result.at(-1)!;
    before = { createdAt: last.created_at, id: last.id };
  }
  expect(new Set(ids).size).toBe(225);
});

test("General liegt unter group, keine topic-1-Sitzung, Fehler und fehlender Client werfen", async () => {
  fake = useFakeSupabase();
  await getStore().messages.filePage("-100123", null, { limit: 50 });
  expect(fake.requests[0]!.url.searchParams.get("session_key")).toBe("eq.group:-100123");
  expect(() => supabaseMessageReads(() => null).filePage("42", null, { limit: 50 })).toThrow();
  fake.restore();
  fake = useFakeSupabase({ respond: () => Response.json({ code: "failed" }, { status: 400 }) });
  await expect(getStore().messages.filePage("42", null, { limit: 50 })).rejects.toThrow("Dateizeilen nicht lesbar");
});

test("Cursor kann keine PostgREST-Filter einschleusen", async () => {
  fake = useFakeSupabase();
  await expect(getStore().messages.filePage("42", null, { limit: 50, before: { createdAt: "2026-12-01T10:00:00Z", id: "1),role.eq.user" } })).rejects.toThrow();
  expect(fake.requests).toHaveLength(0);
});
