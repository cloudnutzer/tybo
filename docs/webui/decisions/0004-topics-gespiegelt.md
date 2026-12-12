# 0004 Telegram-Topics in der WebUI, gespiegelt

Datum: 23.09.2026. Entschieden von: Maintainer (Variante A).

Die Seitenleiste zeigt die echten Telegram-Topics, nicht nur Web-Gespräche.
Ein Topic im Browser ist dieselbe Unterhaltung wie in Telegram:

- Verlauf kommt aus dem Nachrichtenspeicher (Supabase, `topic_id`), weil die
  Bot-API keinen Verlauf herausgibt. Namen aus `src/lib/topic-names.ts`.
- Schreiben nutzt den Session-Schlüssel `topic:<chatId>:<topicId>` und damit
  dieselbe Claude-Session wie Telegram; `runExecution` hält beide Kanäle in Reihe.
- Gespiegelt: Die Web-Nachricht postet der Haupt-Bot ins Topic als
  „Du (Web): …", die Antwort sendet der Agenten-Bot wie bei Telegram. So zeigen
  beide Seiten immer dasselbe Gespräch.

Verworfen: Variante B (Antwort nur im Browser). Dann fehlten in Telegram Teile
des Gesprächs.

Nachtrag 08.12.2026 (Issue #1049): Bisher verhinderte eine gescheiterte Kopie
den ganzen Turn („Nichts wurde verarbeitet“). Ein langes Transkript ging so
verloren und musste neu eingefügt werden, nur weil Telegram drosselte. Jetzt
wartet der Bot bei 429 einmal die genannte Zeit (höchstens 30 Sekunden) ab;
scheitert die Kopie dann noch, läuft der Turn trotzdem, mit Hinweis im Browser
und an der Antwort. In Telegram fehlt dann nur die eigene Nachricht. Die
Antwort im Browser ist wichtiger als eine lückenlose Kopie in Telegram. Bei
401 bleibt es bei Issue #562 (Turn ganz ohne Telegram).
