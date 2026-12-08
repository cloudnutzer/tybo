# Kurzbefehle und Siri: Vertrag für POST /api/ask

Stand: Issue #638. „Frag tybo“ und „Erinnerung anlegen“ verwenden einen
normalen Gesprächs-Turn mit kurzer HTTP-Wartezeit. Die Route legt weder
Gespräche noch besondere Rechte an. Anmeldung und Netzwege entsprechen
[Gerätetokens](geraetetokens.md), [APNs](apns.md) und dem
[nativen Fernzugang](fernzugang.md#aufrufe-der-iphone-app).

## Anfrage

```http
POST /api/ask
Authorization: Bearer <Gerätetoken>
Content-Type: application/json
```

```json
{"text":"Erinnere mich morgen um 9 Uhr an die Pflanzen","conversationId":"dm"}
```

| Feld | Vertrag |
| --- | --- |
| `text` | Pflicht, Text; äußere Leerzeichen werden entfernt. Leer, nur Leerraum und andere Datentypen ergeben 400. Die gemeinsame Nachrichtenprüfung erlaubt höchstens 200.000 Unicode-Zeichen; zusätzlich gilt die kleinere Body-Grenze unten. |
| `conversationId` | Optional, ohne Feld `dm`. Sonst ein vorhandenes `topic-N` oder eine bestehende Web-UUID. Leer, ungültig oder unbekannt ergibt 404. Keine Neuanlage. |

Andere Felder werden mit 400 abgelehnt, auch `approvalId`, `speech` oder
`noTelegram`. Slash-Text wie `/stop`, `/goal …` und ein einfaches `ja`
bleiben Inhalt für den Motor: keine Befehlsausführung und keine Antwort auf
eine wartende Rückfrage. Anhänge gehören nicht zu diesem Endpunkt.

Für den gesamten kodierten JSON-Body gelten **64 KiB = 65.536 Bytes**
(`MAX_BODY_BYTES`), sowohl mit Content-Length als auch beim Lesen des
Streams ohne Längenangabe. Zu groß ergibt 413. Diese kleine Grenze ist für
Kurzbefehle vorgesehen; längere Inhalte oder Dateien gehören in die
[Inbox](inbox.md).

Ein Gerätetoken braucht keinen `Origin`-Header. Auch mit fremdem `Origin`
gelten die vorhandenen Geräte-Regeln. Eine Cookie-Sitzung braucht einen
passenden `Origin`; fehlend oder fremd ergibt 403. Ohne Anmeldung gilt 401,
auch ohne `Origin`. Host-Prüfung, Cloudflare Access und Anmeldebremse bleiben
vorgeschaltet. Ein Geräte-Bearer ersetzt keinen Access-Nachweis und fällt
bei Widerruf nie auf ein zusätzliches Cookie zurück. Der vorhandene lokale
Terminal-Zugang bleibt möglich; es gibt keine neue Anmeldeart.

## Ergebnis

Wenn die gespeicherte Hauptantwort rechtzeitig vorliegt, kommt HTTP 200:

```json
{"status":"fertig","text":"Ich erinnere dich morgen um 9 Uhr.","speakable":"Ich erinnere dich morgen um 9 Uhr.","conversationId":"dm"}
```

`text` ist vollständiger Klartext ohne aktive Steuer-Tags und
Markdown-Formatierung. Überschriften, Listen und Tabellen werden Text,
Links und Bilder behalten ihre Beschriftung, Code behält seinen Inhalt.
Rohes HTML entfällt, Leerraum wird geglättet; wörtliche Satzzeichen in Code
bleiben erhalten. `speakable` kommt aus `toSpeakable()` und hat höchstens
2.000 Unicode-Zeichen. Code und Tabellen haben dort die bestehenden
Vorlesehinweise. Die gespeicherte Antwort im Verlauf behält ihr Markdown.

Die Antwort wird unmittelbar nach dem Speichern und **vor** dem
Antwort-Push übernommen. Nacharbeit durch `[INVOKE:]` wird nicht abgewartet
und ersetzt den Text im HTTP-Ergebnis nicht. Bis zu ihrem Abschluss bleibt
das Gespräch belegt. Eine übernommene Antwort löst weder Web Push noch APNs
als Antwort-Mitteilung aus, auch nicht auf anderen Geräten.

Läuft die Wartezeit zuerst ab, kommt HTTP 200:

```json
{"status":"läuft","conversationId":"dm"}
```

Der normale Turn läuft weiter und speichert seine Antwort im Verlauf.
Der vorhandene Antwort-Auslöser versendet Web Push und APNs entsprechend
den Einstellungen jedes Geräts. Es gelten weiterhin: Das Gespräch darf
nicht sichtbar offen sein, Antwort-Mitteilungen müssen eingeschaltet sein
und die letzte Antwort-Mitteilung für dasselbe Gerät und Gespräch muss
mindestens 30 Sekunden zurückliegen. „läuft“ garantiert deshalb keine
Mitteilung auf jedem Gerät. Die App kann den Verlauf desselben Gesprächs
öffnen; ein eigener Abfrage-Endpunkt gehört nicht zu diesem Vertrag.

Fehler, Turn-Abbruch oder eine leere Motorantwort innerhalb der Wartezeit
kommen unmittelbar als HTTP 200:

```json
{"status":"fehler","text":"Die Antwort ist fehlgeschlagen. Bitte versuche es erneut.","conversationId":"dm"}
```

`text` ist eine verständliche Fehlermeldung, kein stabiler Fehlercode.
Die App muss alle drei Statuswerte behandeln. Bei Fehlern nach „läuft“
entsteht keine Assistant-Antwort und **keine Antwort-Mitteilung**. Das
bisherige Fehlerereignis des Gesprächs bleibt erhalten; bei Web-Gesprächen
steht es auch dauerhaft im Verlauf, bei Direktchat und Topics nur live.
Es wird kein neuer Fehler-Push eingeführt.

## Zeitgrenze, Abbruch und Rückfragen

`WEB_ASK_TIMEOUT_MS` stellt die Wartezeit beim Start der WebUI ein:
Standard **20.000 ms**, mindestens 1 ms, höchstens **60.000 ms**. Ungültige,
leere, nicht endliche oder zu kleine Werte nehmen den Standard; größere
Werte werden begrenzt, Bruchteile abgerundet. Damit bleibt die Wartezeit
unter der bestehenden Ruhezeit des HTTP-Servers von 120 Sekunden. Die
Grenze ist kein Limit für die Laufzeit des Turns.

Übernahme und Ablauf entscheiden über dasselbe Flag und eine monotone Uhr.
Bei exakter Gleichheit mit der Zeitgrenze gewinnt immer **„läuft“**, auch
wenn der Timer noch nicht ausgeführt wurde. Uhr und Timer sind in Tests
injizierbar. Die Wartezeit beginnt unmittelbar vor Annahme durch den Hub;
vor der HTTP-Antwort wird dessen Speicherung der Frage abgewartet.

Bricht Siri oder der Client die HTTP-Anfrage ab, läuft ein schon
angenommener Turn weiter. Seine Antwort wird nicht für den HTTP-Rumpf
übernommen; der normale Mitteilungsweg bleibt erhalten. Ein schon vor
Annahme sichtbarer Abbruch startet nichts (intern 499). Bei geordnetem
Beenden beendet die Route ihre wartenden Anfragen mit 503 und übernimmt
keine spätere Antwort. Speicherung und normales Beenden des Turns richten
sich weiter nach dem vorhandenen Chat-Lebenszyklus. Ein während des Wartens
widerrufenes Token bekommt keinen Antwortinhalt.

Eine Rückfrage während des Turns kann dessen Wartezeit überschreiten.
Dann kommt „läuft“; die Rückfrage nutzt den bestehenden `choice`-Weg samt
APNs-Knöpfen. Über Siri werden keine Werkzeuge freigegeben. Eine weitere
`/api/ask`-Anfrage in dieses wartende Gespräch erhält 409 „besetzt“.

Die Route besitzt keine Idempotenz-Merkliste. Nach Verbindungsabbruch nicht
blind erneut senden: zuerst im Verlauf prüfen, ob die Frage angenommen
wurde. Wer dauerhafte Annahme und Wiederholungsschutz braucht, verwendet
die Inbox.

## Herkunft, Sperre und Telegram

Geräte- und Cookie-Anfragen behalten den Kanal `web` gemäß
[Entscheidung 0033](decisions/0033-geraetetokens.md). Als Herkunft steht
`via: "app"` an der Nutzernachricht, im Web-Verlauf und in den
Telegram-Verlaufsmetadaten. Die Verlaufs-API liefert dieses Feld; ein Client
kann es als „iPhone-App“ kennzeichnen. `MessageSource`, `ChoiceVia` und
`TurnOrigin` werden nicht erweitert. Terminal-Anmeldungen behalten ihre
bisherige Quelle `terminal` und dasselbe Metadatum.

Web-UUIDs verwenden den Web-Hub, `dm` und `topic-N` den Telegram-Hub.
Laufender Turn, wartende Rückfrage, Hub-Inbox und die gemeinsame
Ausführungssperre werden vor dem Start geprüft. Eine gemeinsame Vormerkung
hält auch während der Speicherung andere Turns zurück. Bei Belegung
kommt 409, ohne zweite Nutzernachricht, Turn oder stilles Einreihen.

Für **alle** `/api/ask`-Turns gilt `noTelegram: true`: Frage und Antwort
bleiben in der WebUI, werden aber nicht zusätzlich nach Telegram
gespiegelt, auch nicht in `dm` oder einem Topic. Das vermeidet zusätzliche
iPhone-Mitteilungen durch die Telegram-App. Rückfragen nutzen die WebUI
und APNs; die übrigen Wege (Browser, Inbox, Telegram) behalten ihr Verhalten.

## Fehlercodes

| HTTP | Ergebnis |
| --- | --- |
| 200 | `status: "fertig"`, `"läuft"` oder `"fehler"` wie oben |
| 400 | Ungültiges JSON, unzulässige Felder oder ungültiger/leerer Text; deutsches `error` |
| 401 | Nicht angemeldet oder widerrufen; `error` |
| 403 | Cookie ohne passenden Origin oder fehlender/ungültiger Access-Nachweis; `error` |
| 404 | Gespräch unbekannt; `error` |
| 405 | Andere Methode; `Allow: POST` |
| 409 | Belegt: exakt `{ "status": "besetzt" }` |
| 409 | Geschlossenes Topic: `{ "error": "…", "closed": true }`, kein `status: "besetzt"` |
| 413 | JSON-Body zu groß |
| 421 | Host-Prüfung fehlgeschlagen |
| 429 | Vorhandene Anmeldebremse; `Retry-After` beachten |
| 503 | Beenden oder Chat/Ablage nicht verfügbar; `error`, bei gescheiterter Annahme `status: "fehler"` mit `text` und `conversationId` |

Anfrage- und Antworttext sowie Tokens werden von der Route nicht
protokolliert; Diagnose enthält nur feste Zustandsangaben und Gesprächs-ID.

## Demo und automatischer Nachweis

`startDemoServer` akzeptiert `chatDelayMs` und `askTimeoutMs` für Tests.
In `web:dev` steuert ausschließlich der Schein-Motor
`WEB_DEV_CHAT_DELAY_MS`; bei gesetztem Wert entfallen seine zusätzlichen
Schrittpausen. Zusammen mit `WEB_ASK_TIMEOUT_MS` lassen sich schnelle und
langsame Antworten erzeugen. Ohne Einstellung bleibt seine bisherige Dauer.

Nur für lokale Entwicklung, mit eigenen temporären Beispieldaten:

```sh
WEB_DEV_DEMO=1 WEB_DEV_CHAT_DELAY_MS=1000 WEB_ASK_TIMEOUT_MS=100 WEB_ENABLED=true WEB_HOST=127.0.0.1 WEB_PORT=3199 WEB_PASSWORD=dev-passwort-123 bun run web:dev
```

Danach mit `pkill -f scripts/web-dev.ts` beenden. Ohne Demo-Seed besitzt
`web:dev` keinen Direktchat: Eine Anfrage ohne Ziel liefert dort 404 wie
bei der Inbox. Ein vorhandenes Topic oder eine Web-UUID funktioniert.

`tests/web-ask.test.ts` prüft HTTP-Anmeldung, Body-Grenzen, beide Demo-Dauern,
gespeicherten Verlauf, Push, Fehler, Abbruch, Beenden und beide
Ausführungsreihenfolgen exakt an der Zeitgrenze. Die Push-Tests stellen ein
unsichtbares Gespräch und eine freie 30-Sekunden-Sperre ausdrücklich her.
`tests/web-ask-adapters.test.ts` verwendet echte Turn-Adapter mit Attrappen
für Motor und Versand: gemeinsame Sperre, Herkunft und fehlende
Telegram-Spiegelung. Kein Test importiert oder startet `src/bot.ts`.
