# Inbox für Teilen-Menü und Kurzbefehl

`POST /api/inbox` nimmt Text, einen Link und bis zu fünf Dateien gemeinsam
an. HTTP 202 bestätigt die dauerhafte Annahme, unabhängig von einem freien
Gespräch, Telegram, Medienanalyse oder Modellantwort. Die native Oberfläche
entsteht im App-Repo. Das Android-Teilen-Ziel `/teilen` bleibt unverändert.

Der Zugang erfolgt mit [Gerätetoken](geraetetokens.md), Browser-Cookie oder
dem echt lokalen Terminal-Schlüssel. Geräte verwenden den Kanal `web`,
Terminal-Nachrichten tragen zusätzlich `via: terminal`. Host, Herkunft,
Widerruf und [Cloudflare Access](fernzugang.md#aufrufe-der-iphone-app)
werden vor jeder Anfrage geprüft, auch vor einer Wiederholung. Ein gültiger
Geräte-Bearer braucht keinen Origin, das Browser-Cookie einen passenden.

## Anfrage

`Content-Type: multipart/form-data; boundary=…`. Die vier Textfelder dürfen
jeweils höchstens einmal vorkommen. Unbekannte Felder sind Fehler; `files`
muss Dateien enthalten, die anderen Felder müssen Text enthalten.

| Feld | Bedeutung |
| --- | --- |
| `text` | Optional, ohne Angabe leer; außen getrimmt. |
| `url` | Optional, außen getrimmt; leer oder absolute HTTP-/HTTPS-Adresse, höchstens 2.048 Unicode-Zeichen. tybo ruft sie bei der Annahme nicht ab. |
| `conversationId` | Ohne Feld immer `dm`, mit und ohne Telegram. Sonst ein vorhandenes `topic-N` oder eine bestehende Web-UUID. Leer und unbekannt ergeben 404. Keine automatische Neuanlage. |
| `fileOnly` | Fehlend, `0`, `false`: normal bearbeiten. `1`, `true`: nur ablegen. Andere Werte, auch leer oder großgeschrieben, sind Fehler. |
| `files` | Wiederholbar, null bis fünf Dateien in Multipart-Reihenfolge. Keine anderen Dateifeldnamen. |

Text und URL werden in dieser Reihenfolge mit genau einem Leerabsatz
verbunden, leere Teile entfallen. Zusammen höchstens 200.000 Unicode-Zeichen.
Ohne Text, URL und Datei ist die Anfrage leer und ergibt 400. Text wie
`/stop`, `/goal …`, `/b64 …` oder `ja` bleibt Inhalt. Er führt keinen Befehl
aus und beantwortet keine Rückfrage. `approvalId` ist kein Inbox-Feld.

Ein `Idempotency-Key` ist Pflicht: UUID in kanonischer Schreibweise
(`xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx`), ohne Klammern oder URN. Groß- und
Kleinschreibung sind gleichwertig. Pro neuem Teilvorgang einen neuen Schlüssel
verwenden, denselben Schlüssel ausschließlich für dessen Wiederholung.

Beispiel mit einem bereits vorhandenen Gerätetoken in einer Shell-Variablen
und einem frischen Schlüssel aus `uuidgen`:

```sh
VORGANG=$(uuidgen)
curl --request POST "$TYBO_URL/api/inbox" \
  --header "Authorization: Bearer $DEVICE_TOKEN" \
  --header "Idempotency-Key: $VORGANG" \
  --form-string 'text=Bitte später ansehen' \
  --form-string 'url=https://example.com/bericht' \
  --form-string 'conversationId=dm' \
  --form-string 'fileOnly=true' \
  --form 'files=@bericht.pdf;type=application/pdf'
```

Über Cloudflare braucht die Anfrage zusätzlich den dort dokumentierten
Access-Nachweis. Tokens gehören weder in Logs noch ins Journal.

## Größen und Dateien

**95 MiB = 99.614.720 Bytes für den vollständigen kodierten Body**, mit allen
Feldwerten und Multipart-Kopfzeilen. Die App muss die fertige Kodierung
prüfen. tybo prüft zuerst Content-Length, danach immer den Stream, auch ohne
oder mit zu kleiner Längenangabe. Erst danach läuft der Multipart-Parser.
Nicht benötigte Bodies werden vollständig verworfen. Beim Parsen können die
Daten zeitweise doppelt im Speicher liegen; keine Base64-Kopie und keine
Medienanalyse im Annahmepfad.

Die Grenze liegt unter den 100.000.000 Bytes des bisherigen Cloudflare-
Upload-Pfads. Erreicht die Anfrage tybo, kommt JSON-413. Eine schon am Proxy
abgewiesene Anfrage kann stattdessen dessen Fehlerseite liefern.

| Grenze | Bytes |
| --- | ---: |
| Bild oder Dokument | 20.971.520 |
| Sprachdatei | 26.214.400 |
| Gesamter Multipart-Body | 99.614.720 |
| Dateien je Nachricht | 5 |
| Offene Uploads je Gespräch, einschließlich Oberfläche | 20 |
| Offene Inbox-Arbeit je Gespräch / insgesamt | 20 / 100 |

Arten, Inhaltsprüfung und erlaubte Endungen sind dieselben wie beim
Einzelupload. Dem MIME-Typ des Clients wird nicht vertraut. Leere Datei:
400; unerlaubte Art: 415; zu große Datei: 413. Der bestehende Video-Pfad wird
nicht erweitert. Ein Video mit exakt 95 MiB passt wegen des Multipart-
Overheads nicht in die Inbox.

Dateinamen werden ohne Pfad, Steuer- und Formatzeichen, in NFC und auf
höchstens 120 Zeichen bereinigt. Diese Namen gelten auch für die Typprüfung.
`filename` ist der dekodierte Multipart-Name, Prozentzeichen bleiben Inhalt;
`filename*` unterstützt UTF-8 nach dem erweiterten Parameterformat und hat
Vorrang. Ungültige UTF-8-/Prozentkodierung dort ergibt 400. Geht beim Kürzen
die nötige Dokumentendung verloren, ergibt die Inhaltsprüfung 415.

Vor Annahme werden bei jedem Fehler ausschließlich die neu angelegten
Upload-IDs dieser Anfrage entfernt, auch nach einem Claim. Schon angenommene
Dateien bleiben bei Fehler, Stopp und Neustart an ihrer Nachricht. Die
bestehende Aufbewahrung für gesendete Anhänge gilt weiter; fehlende Dateien
erscheinen als abgelaufen.

## Antwort, Sichtbarkeit und Reihenfolge

```json
{"conversationId":"dm","messageId":"web-6ae7ee34-078c-48d7-9ab3-4246e05542bb","queued":false}
```

Erfolg ist immer **202**. `queued` beschreibt den Annahmezeitpunkt, keinen
aktuellen Bearbeitungsstatus. Bei normalen Nachrichten wartet der Turn,
bei `fileOnly` wartet nur die Veröffentlichung. Eine Wiederholung liefert
auch später exakt den ursprünglichen Wert.

Normale Nachrichten werden bei Annahme dauerhaft gespeichert und sofort per
SSE veröffentlicht, auch bei belegtem Gespräch und bei Web-UUIDs. Der
spätere Turn verwendet dieselbe ID und dieselben Anhänge. Spiegelung,
Medienverarbeitung, Merk-Tor, Rückfragen und Fäden bleiben wie bei Web-
Nachrichten erhalten. Ohne Telegram und bei Web-UUIDs wird nichts gespiegelt.

Pro Gespräch laufen Inbox-Einträge nach ihrer dauerhaft vergebenen
Annahmefolge. Der laufende Turn einschließlich Nacharbeit und offener
Rückfrage endet zuerst. **Überholen ist erlaubt, solange der nächste
Inbox-Eintrag noch keine Ausführung reserviert hat:** Eine reguläre Browser-
oder Telegram-Nachricht kann dann vor ihm starten. Die Reihenfolge der
Inbox-Einträge untereinander ändert sich nicht. Ab Reservierung gilt dieselbe
Sperre wie für Telegram. Telefonhörer und Job-Berichte behalten ihre Wege.

Wartende normale Inbox-Einträge stehen bereits im sichtbaren Verlauf, werden
aber erst am eigenen Turn-Platz ins Modellgedächtnis übertragen. So gelangen
spätere Aufträge nicht in den Kontext eines früheren Inbox-Turns.

`fileOnly` erzeugt keinen Turn, keine Transkription, Medienanalyse, Merk-Tags
oder Faden-Auswertung. Bei freiem Gespräch ist die Ablage sofort sichtbar.
Bei Belegung kommt sofort 202 mit `queued: true`, die Nutzerblase und SSE
folgen erst am FIFO-Platz unter der vorherigen Antwort. Die Eingangszeit
bleibt im Journal; im sichtbaren Verlauf zählt die Veröffentlichungszeit,
bei Zeitgleichheit mindestens eine Millisekunde nach dem vorherigen Eintrag.

Reine Ablage spiegelt Text und Dateien zum Veröffentlichungszeitpunkt über
den bestehenden Telegram-Spiegelweg. Fehler oder unklare Zustellung ergeben
einen dauerhaften Nur-Anzeige-Hinweis mit Nachrichten-ID. Eine HTTP-
Wiederholung spiegelt nichts erneut. Notiz und Dateinamen bleiben lesbar,
der Dateiinhalt wird später **nicht automatisch** als Medieneingabe
übernommen. Zur Analyse die Datei bewusst mit `fileOnly=false` neu einreichen.

## Journal und Wiederholung

`data/web-inbox.sqlite`, einschließlich WAL/SHM mit Modus 0600, hält feste
IDs, Anhangsmetadaten, Quelle, Eingangs- und Veröffentlichungszeit, Folge,
Bearbeitungsstand und HTTP-Ergebnis. Vorläufige Upload-IDs werden vor dem
Dateischreiben zugeordnet. Annahme und Erfolgsantwort werden in einer
SQLite-Transaktion verbindlich. Nach diesem Punkt ändern Folgefehler den
HTTP-Erfolg nicht mehr.

Die Merkliste gilt je `(auth.session, Idempotency-Key)`. Cookie, Gerät und
Terminal sind unterschiedliche Anmeldungen. Vor dem Lesen des Bodys wird
nachgesehen oder reserviert. Parallele Wiederholungen verwerfen ihren Body
und warten nur auf die erste Annahme. Fertige Treffer geben Status und
JSON-Body unverändert zurück, auch bei geändertem Inhalt.

202 sowie endgültige Inbox-Fehler 400 bei gültigem Schlüssel, 404, 413 und
415 bleiben **24 Stunden ab Abschluss** gemerkt. Treffer verlängern die
Frist nicht. Nach Korrektur eines gemerkten Eingabefehlers braucht der Client
einen neuen Schlüssel. 401/403, 409/429 und alle 5xx werden nicht gemerkt.
Die Grenze beträgt **10.000 Einträge einschließlich Reservierungen**.
Nur abgelaufene fertige Ergebnisse werden entfernt; volle Merkliste: 503
vor Verarbeitung. Nach 24 Stunden ist ein Schlüssel wieder neu.

Nachrichten, Dateien und offene Arbeit bleiben unabhängig von diesem Cache.
Für `dm` und Topics ist das Journal auch ohne Supabase lesbarer Verlauf.
Mit Supabase bleibt die lokale Sicherung erhalten. Der Nachtrag erfolgt
seriell je msgId, nur nach eindeutig negativer Existenzprüfung; eine unklare
Antwort wird später geprüft. Ein Erfolg der allgemeinen Nachrichtenschlange
zählt dafür nicht als Bestätigung. Web-UUIDs übernehmen dieselbe ID in den
Dateiverlauf, wiederholtes Übertragen hängt keine zweite Zeile an.

Lokale und entfernte Nachrichten werden nach ID zusammengeführt und nach
`(createdAt, id)` geordnet. Telegram-Verlaufsseiten verwenden
`before=<createdAt>|<id>`; alte reine Zeitcursor bleiben zulässig und schließen
den gesamten gleichen Zeitpunkt aus. Der Browser ergänzt deshalb die ID des
ältesten Eintrags, damit beim Nachladen keine zeitgleichen Nachrichten an der
Seitengrenze verloren gehen. Der Zeitanteil bleibt einschließlich seiner
Mikrosekunden unverändert. Nachgeladene Zeilen stehen auch bei gleichem
Zeitpunkt vor den bereits angezeigten, damit der nächste Cursor weitergeht.
Zeitgleiche entfernte Zeilen werden
vollständig gelesen, bevor die Seite geschnitten wird. `fileOnly` verwendet
seine Veröffentlichungszeit. Web-Dateiverläufe behalten bei gleichen Zeiten
ihre bisherige Einfügereihenfolge.

Beim geordneten Beenden und nach einem Absturz werden wartende oder bereits
begonnene Modellläufe nicht automatisch wiederholt. Genau ein dauerhafter
Unterbrechungshinweis je Nachricht erklärt die erneute Beauftragung.
Noch unsichtbare `fileOnly`-Einträge werden beim Wiederanlauf einmalig ohne
Turn veröffentlicht. Ein bereits begonnener, unbestätigter Telegram-Versand
wird nur gemeldet. Löschen eines Gesprächs oder Löschen/Schließen eines Topics
entfernt dessen lokale Inbox und offene Arbeit; der Wiederanlauf legt kein
Gespräch neu an. Ein Neustart-Eingang (`closeIntake`) lehnt wie Shutdown neue
Annahmen mit 503 ab.

## Fehlercodes

Fehler sind JSON mit verständlichem deutschem `error`. Geschlossene Topics
tragen zusätzlich `closed: true`. Vorgeschaltete Kontrollen haben Vorrang:
ohne Anmeldung und ohne passende Herkunft kann bereits 403 entstehen.

| Status | Grund |
| --- | --- |
| 400 | Ungültige/leere Eingabe, mehr als fünf Dateien, fehlender/ungültiger Schlüssel, beschädigtes Multipart oder fehlende Boundary |
| 401 | Nicht angemeldet, abgelaufen oder widerrufen; Body wird verworfen |
| 403 | Fremder Origin, fehlender/ungültiger Access-Nachweis |
| 404 | Unbekanntes, leeres oder ungültiges Ziel |
| 405 | Andere Methode, mit `Allow: POST` |
| 409 | Geschlossenes Topic oder 20 offene Uploads überschritten |
| 413 | Einzeldatei oder ganzer Body zu groß |
| 415 | Kein Multipart oder unerlaubte Dateiart |
| 503 | Chat-/Inbox-Port fehlt, Ablage/Claim vor Annahme fehlgeschlagen, Warteschlange/Merkliste voll oder Eingang geschlossen |

Die vorgeschaltete Anmeldebremse kann weiterhin 429 liefern. Host-Prüfung
und sonstige zentrale Zugangskontrollen bleiben unverändert.

## Nachweis im Entwicklungsbetrieb

Tests: `web-inbox`, `web-inbox-store`, `web-inbox-service` und die betroffenen
Chat-, Turn-, Upload-, Verlaufs- und Lebenszyklustests. Kein Import oder Start
von `src/bot.ts` und kein echter Dienst nötig.

Ohne Beispieldaten hat `web:dev` weiterhin nur General und keinen Direktchat.
Eine Inbox-Anfrage ohne Ziel oder mit `conversationId=dm` ergibt dort 404;
`topic-1` oder ein selbst angelegtes Gespräch ist ein gültiges Ziel. Die Demo
mit Seed enthält wie bisher `dm`. Ihre Quelle behält bei zeitgleichen Zeilen
die Einfügereihenfolge, auch beim Nachladen über die ID des ältesten Eintrags.

Die HTTP-Rauchprobe läuft gegen einen im Vordergrund gestarteten
Entwicklungsserver:

```sh
WEB_HOST=127.0.0.1 WEB_DEV_DEMO=1 WEB_ENABLED=true WEB_PORT=3199 WEB_PASSWORD=dev-passwort-123 bun run web:dev
```

In einem zweiten Terminal `bun --no-env-file scripts/web-inbox-check.ts`,
danach `pkill -f scripts/web-dev.ts`. Die Probe prüft 202 vor der verzögerten
Antwort, Wiederholung, eine Nutzerblase, Dateiname und identischen Download.
Dies ist ausschließlich ein Entwicklungsnachweis, keine Bedienanweisung
für die echte Installation nach Übernahme in master.
