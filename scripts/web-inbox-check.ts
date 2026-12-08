/** HTTP-Rauchprobe gegen web:dev im lokalen Demo-Modus auf Port 3199. Kein Bot-Import. */
const origin = "http://127.0.0.1:3199";
const key = crypto.randomUUID();
const form = new FormData();
form.set("text", "Inbox-Rauchprobe");
form.set("fileOnly", "true");
form.append("files", new Blob(["Dateiinhalt"]), "Prüfung.txt");
const headers = { origin, "idempotency-key": key };
const started = performance.now();
const first = await fetch(`${origin}/api/inbox`, { method: "POST", headers, body: form });
const duration = performance.now() - started;
const accepted = await first.json();
if (first.status !== 202) throw new Error(`Annahme: HTTP ${first.status}`);
const repeat = await fetch(`${origin}/api/inbox`, { method: "POST", headers, body: "Anderer Body" });
if (repeat.status !== 202 || JSON.stringify(await repeat.json()) !== JSON.stringify(accepted))
  throw new Error("Wiederholung abweichend");
const history = await (await fetch(`${origin}/api/conversations/dm/messages`)).json();
const matches = history.messages.filter((m: { id: string }) => m.id === accepted.messageId);
if (matches.length !== 1 || matches[0].attachments[0].name !== "Prüfung.txt")
  throw new Error("Verlauf oder Dateiname abweichend");
const download = await fetch(origin + matches[0].attachments[0].url);
if (download.status !== 200 || (await download.text()) !== "Dateiinhalt") throw new Error("Download abweichend");
console.log(
  `fileOnly: HTTP 202 in ${duration.toFixed(1)} ms; Wiederholung identisch; eine Nutzerblase; UTF-8-Dateiname; Download HTTP 200, Bytes identisch`,
);
const normal = new FormData();
normal.set("text", "/stop bleibt Inhalt");
const before = performance.now();
const result = await fetch(`${origin}/api/inbox`, {
  method: "POST",
  headers: { origin, "idempotency-key": crypto.randomUUID() },
  body: normal,
});
const elapsed = performance.now() - before;
if (result.status !== 202 || elapsed >= 2000) throw new Error("Annahme wartet auf die verzögerte Demo-Antwort");
console.log(`Normaler Turn: HTTP 202 in ${elapsed.toFixed(1)} ms vor der verzögerten Antwort der Attrappe`);
export {};
