# Handarbeits-Issues prüfen

Ein offenes Issue mit dem eingestellten Label `handarbeit` kann seine
maschinell prüfbaren Bedingungen als Block `pruefung` enthalten. Das Format
ist bewusst eine kleine Teilmenge von YAML, ohne Aliase, Verschachtelung oder
ausführbare Ausdrücke. Ein Fehler macht das ganze Issue ungeprüft.

````markdown
- [ ] Händlerstatus umgestellt
- [ ] China nicht mehr verfügbar
- [ ] Freigabe am Gerät bestätigt

```pruefung
- url: https://store.example/de/app/mondgarten/id1234567890
  enthaelt: "hat sich nicht als Händler für diese App ausgewiesen"
  punkt: "Händlerstatus umgestellt"
- url: https://store.example/cn/app/mondgarten/id1234567890
  status: 404
  punkt: 2
```
````

Jede Prüfzeile beginnt mit `- url:`. Folgefelder haben genau zwei
Leerzeichen. Texte stehen in doppelten JSON-Anführungszeichen, einschließlich
der JSON-Maskierung für Anführungszeichen im Text. URLs dürfen auch ohne
Anführungszeichen stehen. Nur HTTPS auf Port 443, ohne Zugangsdaten oder
Fragment. Mehrere Blöcke und höchstens 50 Prüfzeilen sind erlaubt.

| Feld | Bedeutung |
|---|---|
| `enthaelt` | Dieser vollständige Text muss im sichtbaren Seitentext stehen. Groß- und Kleinschreibung zählt. |
| `enthaelt_nicht` | Dieser Text darf nicht vorkommen; `anker` ist zusätzlich Pflicht. |
| `status` | Erwarteter HTTP-Status als Zahl, etwa `404`. Fehler und Umleitungen sind nie allein ein Beleg. |
| `anker` | Zusätzlicher Text, der die richtige Zielseite belegt. |
| `punkt` | Exakter Text einer Checklisten-Zeile ohne `- [ ]`, oder ihre Nummer ab 1. |
| `umleitung` | Standard `false`. Nur ausdrücklich `true` erlaubt geprüfte HTTPS-Umleitungen. |

Genau eines von `enthaelt`, `enthaelt_nicht`, `status` ist nötig. Unbekannte
und doppelte Felder, leere oder nicht abgeschlossene Prüfblöcke sind Fehler.
Ein Bezug muss genau einen Punkt treffen. Nummern zählen alle Kästchen
außerhalb von Codeblöcken, auch bereits abgehakte. Bei mehrfach gleichem
Text eine Nummer verwenden. Beim Umordnen Nummern mitpflegen.

Textvergleiche entfernen `head`, `script`, `style`, `noscript`, `template`,
Metadaten und Kommentare. HTML-Entities werden dekodiert; geschützte
Leerzeichen, weiche Trennstriche, Leerraum und Unicode (NFC) normalisiert.
Clientseitig erzeugter Text zählt nicht. Der gesamte Satz muss passen;
„Händler“ allein unterscheidet den Händlerstatus nicht.

`enthaelt_nicht` verlangt Status 200, den Anker und dieselbe Zieladresse
(Host und Pfad), auch bei ausdrücklich erlaubten Umleitungen. Zustimmungs-,
Captcha- und Fehlerseiten, Netzwerkfehler, Zeitüberschreitungen, 429 und 5xx
beweisen nichts. Eine 404 muss die wirkliche HTTP-Antwort sein, niemals eine
Fehlerseite mit 200. Jede Umleitung wird einzeln geprüft.

Ein Issue ohne Prüfzeilen bleibt „nicht maschinell prüfbar“. Zum Schließen
müssen alle Prüfungen bestehen **und** alle übrigen Checklistenpunkte
erledigt sein. Ein Teilnachweis schließt also kein Issue mit verbleibender
Handarbeit. Mehrere Prüfungen desselben Punktes müssen alle bestehen.
Bereits abgehakte Punkte lösen keine weitere Änderung aus.

## Vor einer Auskunft: `bun run offen`

Bevor ein Agent dem Nutzer sagt, was bei ihm liegt, führt er `bun run offen`
aus. Der kurze Name steht für die aktuelle offene Handarbeit. Eine alte
Issue-Liste oder ein gespeicherter Fakt ersetzt diese Prüfung nicht.

Der Maintainer legt lokal `config/handarbeit.json` nach
`config/handarbeit.example.json` an: `repos` enthält die eigenen
`owner/repo`-Namen, `label` das gemeinsame Handarbeits-Label. Die echte Datei
steht in `.gitignore`. Ohne gültige Konfiguration gibt es keine Auskunft.
`gh` muss angemeldet sein und die Repos lesen dürfen. Alle Seiten der
Issue-Liste werden abgerufen. In öffentlichen Repos wertet tybo ausschließlich
Prüfzeilen von Autoren mit GitHub-Schreibrecht aus.

`bun run offen --config <datei>` wählt eine andere Datei; `--help` zeigt die
Hilfe. Der Befehl ist immer lesend, auch wenn alle Bedingungen erfüllt sind.
Je offenem Issue steht genau eine Kategorie mit aktuellem Nachweis:

- **erledigt:** alle Bedingungen belegt; das Issue wäre schließbar.
- **offen:** wenigstens eine Bedingung fehlt oder weitere Handarbeit bleibt.
- **nicht maschinell prüfbar:** kein Prüfblock vorhanden.
- **Prüfung gescheitert:** fehlerhaftes Format, fehlende Berechtigung oder
  unzuverlässige Antwort; daraus folgt keine Aussage über Erledigung.

Der Beleg nennt URL, HTTP-Status, Prüfzeit in `USER_TIMEZONE` (ohne Wert UTC)
und den gefundenen Textausschnitt, höchstens 200 Zeichen. Querywerte werden
maskiert, ebenso bekannte Geheimnisse; es werden keine Browser-Cookies oder
Zugangsdaten an Prüfseiten gesendet. Ausgaben fremder Seiten bleiben für
Merk-Tags fremder Inhalt. `offen` gehört daher nicht zu `OWN_BUN_SCRIPTS`.

Private, lokale, Link-Local- und reservierte IP-Adressen bleiben gesperrt,
einschließlich DNS-Antworten und jeder Umleitung. Der Verbindungsaufbau nutzt
die geprüfte IP mit dem ursprünglichen TLS-Namen. Je Prüfzeile gelten 15
Sekunden insgesamt, höchstens 2 MiB Antwort und drei erlaubte Umleitungen.
Es gibt keinen gespeicherten Ersatz für fehlende aktuelle Daten.

Fehlende/ungültige Konfiguration, ungültige Zeitzone und gescheiterte
GitHub-Aufrufe enden mit Exit 1 und einer Fehlerzeile auf stderr. Eine einzelne
URL-Prüfung darf scheitern: Sie erscheint beim Issue, der Gesamtlauf endet
trotzdem mit 0. Das verhindert tägliche Störungsmeldungen wegen schwankender
Store-Seiten.
