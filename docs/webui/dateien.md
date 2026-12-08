# Dateien im Gespräch

Issue #927 ergänzt die Dateikarten um eine Liste pro Gespräch. Oben öffnet
**Dateien** mit Anzahl die Liste, unter 40rem als Dateisymbol mit Zahl.
Neue Dateien stehen zuerst. Jeder Eintrag zeigt Name, Art mit Symbol,
Größe, Datum und den bekannten Absender. Eigene Anhänge heißen **Du**,
Meldungen verwenden dieselbe Quellenbeschriftung wie im Verlauf.

**Alle**, **Dokumente**, **Bilder**, **Audio und Video** und **Von mir
hochgeladen** filtern die Dateien. Die Suche prüft den Dateinamen ohne
Beachtung der Großschreibung. Beide wirken auf den ganzen Bestand des
Gesprächs, auch wenn erst eine Seite sichtbar ist. **Weitere Dateien laden**
ergänzt die nächste Seite. Ein leerer Bestand, eine erfolglose Suche und
ein Lesefehler haben unterschiedliche Rückmeldungen; bei Fehlern gibt es
**Erneut laden**.

Name und Öffnen/Herunterladen nutzen die vorhandene Dateikarte. Damit gelten
auch der Bildbetrachter, der HTML-Betrachter in der iPhone-App und der
iPhone-Teilen-Dialog aus dem [App-Vertrag](iphone-app.md). Ist die Ablage weg,
bleibt der Eintrag gemäß [Entscheidung 0028](decisions/0028-aufbewahrung.md)
mit `expired: true` und **Datei abgelaufen**, ohne
Download und Vorschau.

**Im Verlauf zeigen** schließt die Liste und sucht dieselbe Nachrichten-ID
wie der Verlauf. Für Telegram werden höchstens 20 ältere Seiten geladen.
Das Ziel wird sichtbar, bekommt den Tastaturfokus und einen Akzentrahmen.
Ein Gesprächswechsel beendet die Suche. Bei fehlender Nachricht,
Lesefehler oder erreichter Seitengrenze erklärt ein Hinweis den Zustand.

## Quellen und Grenzen

- Outbox-Dateien stammen ausschließlich aus Nur-Anzeige-Meldungen:
  `metadata.display_only` mit `metadata.file`, geprüft mit `pickNotice`
  und `pickNoticeFile`. Download: `/api/files/<id>`.
- Eigene Web-Uploads stammen aus `metadata.attachments` einer
  Nutzernachricht, geprüft mit `pickApiAttachments`. Das gilt auch für
  Web-Uploads in Telegram-Topics. Download:
  `/api/conversations/<id>/attachments/<uploadId>`.
- UUID-Gespräche werden aus dem JSONL des `ConversationStore` abgeleitet,
  Telegram aus Supabase über `session_key`. General verwendet
  `group:<chatId>` und `topicId: null`.
- Mehrfach geteilte Ablage-IDs erscheinen je Quelle einmal, mit der jüngsten
  Nachricht als Sprungziel. Interne `metadata.job_report`-Zeilen sind wie
  im Verlauf ausgeschlossen.
- Lokale Pfade, `filePath`, `originalFile` und `assetId` sind keine
  API-Felder. Temporäre Telegram-Fotos, Dokumente, Sprachdateien und Videos
  ohne auslieferbaren Anhang erscheinen nicht. Pfade im Nachrichtentext
  begründen ebenfalls keinen Eintrag.
- Ein Job-Titel lässt sich aus vorhandenen Datei-Metadaten nicht zuverlässig
  ableiten. Es bleibt bei der Quellenbeschriftung der Meldung. Es gibt
  keine neue Speicherung und keine gesprächsübergreifende Ansicht.
- `/dateien` in Telegram ist ein Folgeauftrag für die gemeinsame
  Befehlsschicht gemäß Entscheidung 0013. Basisadresse und Anmeldung für
  Links aus Telegram müssen dort geklärt werden.

## Schnittstelle und Aufwand

`GET /api/conversations/<id>/files` liegt hinter derselben zentralen
Anmeldung wie der Verlauf, einschließlich Geräte-Bearer. Ohne Anmeldung
antwortet sie mit 401, für unbekannte oder gelöschte Gespräche mit 404,
bei Lesefehlern mit 503. Eine fremde Gesprächsdatei erscheint nicht.

| Parameter | Bedeutung |
| --- | --- |
| `filter` | `all` (Standard), `document`, `image`, `media`, `uploaded` |
| `q` | Dateiname, höchstens 120 Zeichen, mit dem Filter kombinierbar |
| `before` | Unverändert übernommener `nextCursor`, URL-kodiert |
| `count=1` | Frische Gesamtzahl mit Ablage-Schlüsseln für den Live-Zähler |
| `fresh=1` | Metadatenstand erneut lesen, etwa nach einem Live-Ereignis |

Die Listenantwort enthält `total`, `matched`, `files` und `nextCursor`.
Ein Eintrag enthält `key`, `rowId`, `messageId`, `createdAt`, `kind`,
`uploaded`, optional `source` und das geprüfte `file` mit Download-Adresse.
`messageId` verwendet `messageDisplayId`, sonst `db-<id>`; bei JSONL ist
es die vorhandene Nachrichten-ID.

Der Cursor besteht aus `createdAt|rowId`. Eine Seite umfasst bis zu 50
Nachrichtenzeilen, also bei mehreren Anhängen mehr als 50 Dateien. Nach
Filterung und Entdoppelung werden alle Dateien derselben Zeile zusammen
ausgegeben. Zeitstempel einschließlich Mikrosekunden und Datenbank-ID
bestimmen die stabile Reihenfolge.

Der Server liest nur die erforderlichen Datei-Metadaten, keine Texte oder
Vektoren. Supabase liefert höchstens 500 Zeilen pro Abfrage, mit genau einer
Abfrage pro solcher Leseseite. Es gibt keine Datenbankabfrage pro Datei.
Verfügbarkeit prüft die bestehende Nachrichtendekoration auf der Festplatte
für die ausgegebene Listenseite.

Eine reine Zeilenzählung ohne Daten wäre für Mehrfachanhänge, ungültige
Metadaten und doppelte Ablage-IDs ungenau. Deshalb verwendet die genaue
Anzahl denselben begrenzten Metadatenstand wie Filter und Suche. Er bleibt
höchstens 30 Sekunden für bis zu 16 Gespräche im Arbeitsspeicher. Bei mehr
als 10.000 Dateizeilen bricht das Lesen mit 503 ab, statt eine unvollständige
Liste als vollständig auszugeben. Es entsteht kein dauerhafter JSON-Index
und keine Datenbankmigration.

Beim Gesprächswechsel wird die Anzahl einmal geladen. Im laufenden
Gespräch erhöhen neue Ablage-IDs aus Live-Ereignissen den Zähler ohne
erneute Abfrage; Textmeldungen und wiederholte IDs erhöhen ihn nicht.
Die geöffnete Liste bietet bei neuen Dateien ein erneutes Laden an.
Es gibt kein Polling der Dateiliste oder ihrer Anzahl.

## Nachweise

`tests/web-conversation-files.test.ts` prüft Ableitung und Feldgrenzen.
`tests/messages-file-page.test.ts` belegt bei 225 Einträgen eine Abfrage je
Store-Seite, Projektion, Sitzung und Cursor.
`tests/web-conversation-file-routes.test.ts` prüft Anmeldung einschließlich
Gerätetoken, Gesprächstrennung, 404/503, Seiten über 207 Dateien,
Mehrfachanhänge, Entdoppelung, gelöschte Dateien und Filter jenseits der
ersten Seite. `tests/web-file-navigation.test.ts` prüft Nachladen,
Hervorhebung, 20-Seiten-Grenze, fehlende Ziele und Gesprächswechsel.

Das Demo-Topic **Dateiablage** enthält 222 Dateien, darunter abgelaufene
Dateien, Web-Uploads und eine Nachricht mit zwei Anhängen. Der Browser-Check
prüft Live-Zähler, Dateisuche, Nachladen, Upload-Downloads, Fehler und
Wiederholung, 44-px-Trefferflächen und einen Verlaufssprung über vier ältere
Seiten. Ausführen:

```bash
bun run scripts/web-browser-check.ts --nur dateien --screenshots
```

Der Durchlauf startet eigene temporäre Demo-Server ohne Bot. Am 1.12.2026
lag die erste Listenseite nach dem Zählabruf bei 55 bis 56 ms. Diese Messung
betrifft die Demo mit 222 Einträgen, keine Aussage zur Netzlatenz einer
echten Supabase-Installation.

Die Bildschirmfotos für Liste, Medien und hervorgehobenes Sprungziel bei
390 und 1280 px, jeweils hell und dunkel, stehen im zugehörigen Pull Request.

„Duo außen“ ist keine definierte Breite dieses Auftrags. Hier gelten feste
390 und 1280 px; die getrennten Duo-Regeln gehören zu #887.
