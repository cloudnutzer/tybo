# Zu tybo beitragen

Fehlermeldungen, Wünsche und Pull Requests sind willkommen. Sicherheitslücken
melde bitte über den privaten Weg in [SECURITY.md](SECURITY.md).

## Fehler und Wünsche

Suche zuerst in den [bestehenden Issues](https://github.com/cloudnutzer/tybo/issues),
ob das Thema schon gemeldet wurde. Für ein neues Issue gibt es die Vorlagen
[Fehler](.github/ISSUE_TEMPLATE/fehler.md) und
[Wunsch](.github/ISSUE_TEMPLATE/wunsch.md).

Bei einem Fehler hilft die Ausgabe von `tybo pruefen`. Sieh sie vor dem
Einfügen auf private Angaben durch, insbesondere Pfade mit Benutzername
und Hostnamen. Füge nie Werte aus der `.env`, Passwörter, Schlüssel oder
Logs mit Tokens ein. Dasselbe gilt für Bilder und andere Anhänge.

## Wie ein Beitrag veröffentlicht wird

Das öffentliche Repo erhält je Version genau einen Commit aus der privaten
Werkstatt, in die der Maintainer angenommene Beiträge zuerst übernimmt.
Mit dem nächsten Export erscheint dein Beitrag samt Nennung im
[CHANGELOG.md](CHANGELOG.md); der öffentliche Commit trägt den Autor des
Exports, die Nennung der Beitragenden steht nur im Changelog.
Danach schließt der Maintainer den öffentlichen Pull Request, den GitHub
deshalb als geschlossen und nicht als gemergt anzeigt.

## Einen Pull Request vorbereiten

1. Forke das Repo und lege für deine Änderung einen eigenen Branch an.
2. Halte den Beitrag auf ein Thema begrenzt. Beschreibe das Problem und das
   Verhalten nach der Änderung; bei geändertem Verhalten gehören passende
   Tests dazu.
3. Prüfe die Änderung wie unten beschrieben und nenne die ausgeführten
   Befehle mit Ergebnis im Pull Request.
4. Öffne den Pull Request gegen `master` im öffentlichen Repo und verlinke
   ein zugehöriges Issue, falls vorhanden. Der Maintainer prüft den Beitrag
   und kann um Anpassungen bitten.

Arbeitsumgebung, Aufbau und weitere Prüfmöglichkeiten stehen im
[Developer Guide](docs/developer-guide.md). Starte oder importiere beim
Entwickeln nie `src/bot.ts`, solange auf demselben Rechner ein Bot mit
demselben Telegram-Token läuft.

## Lokal prüfen und CI

`bun run check:schnell` führt die Typprüfung und die betroffenen Tests aus.
Die Auswahl folgt Importketten, einschließlich des Test-Preloads. Für Dateien,
die Tests per Pfad lesen (etwa JavaScript, CSS, HTML, Markdown und Skripte),
werden auch Dateinamen in Tests und ihren Hilfsdateien berücksichtigt.
SQL-Änderungen wählen zusätzlich die PostgreSQL-Tests aus.

„Geändert“ heißt: Unterschied zum gemeinsamen Vorgänger von `HEAD` und dem
Basis-Branch, dazu Änderungen im Index und Arbeitsordner sowie neue, nicht
ignorierte Dateien. Standardbasis ist `webui`, sonst `master` oder `main`,
jeweils lokal oder als vorhandener Remote-Branch. Die Basis lässt sich wählen:

```sh
bun run check:schnell --base master
bun run check:schnell --base master --list
```

`--list` zeigt nur die Auswahl und führt keine Prüfung aus. Ohne Änderungen,
bei Dateien ohne sichere Zuordnung oder mehr als 40 ausgewählten Testdateien
bricht die Schnellprüfung mit einem Hinweis auf `bun run check` ab.
Das gilt insbesondere für zentrale Module, Paketdateien und den Test-Preload.
Nach drei Minuten einschließlich Auswahl und Typprüfung werden die eigenen
Prüfprozesse beendet; für deren Beendigung bleibt eine weitere Sekunde.
Ein solcher Abbruch ist kein bestandener Check.

Messung vom 22.11.2026 mit Bun 1.4.4 auf macOS arm64, jeweils eine geänderte
Datei und `--base HEAD` in einem separaten Checkout:

| Referenzdatei | Typprüfung | Gesamtdauer | Ergebnis |
|---|---:|---:|---|
| `src/web/demo-voice-sdk.ts` | 28,48 s | 48,05 s | 198 Tests aus 12 Dateien |
| `src/web/public/theme.js` | 38,15 s | 66,84 s | 111 Tests aus 8 Dateien |

`bun run check` bleibt der volle Nachweis: Typprüfung, Linter und alle Tests, verteilt
auf Kern, Web, Setup, PostgreSQL und vorhandene zusätzliche Test-Unterordner.
Höchstens zwei Bereiche laufen gleichzeitig, auf einem einzelnen verfügbaren
Prozessorkern nur einer. Alle Nutzer des PostgreSQL-Harness laufen zusammen.
Jede Testdatei gehört genau einem Bereich, auch die Voice-Bridge; leere oder
fehlende Unterordner starten keinen Prozess. Die Ausgabe erscheint je Bereich
als zusammenhängender Block. Sobald ein Bereich scheitert, ist der Check rot.

Die CI-Messung auf Linux x86_64 (8 Kerne, 16 Threads, Bun 1.3.10) ergibt
11,65 Minuten als Median aus drei Läufen auf demselben Runner. Vor den
zusätzlichen Typ- und Linter-Prüfungen waren es 11,3 Minuten, vor der
Aufteilung der Tests 24,6 Minuten. Laufzeiten hängen von Rechner und Last ab.
Die CI am Pull Request führt immer den vollen Check aus; er muss vor der
Übernahme grün sein. Größere Änderungen brauchen diesen vollständigen Nachweis.

Einzelne Tests lassen sich gezielt prüfen:

```sh
bun run typecheck
bun test --timeout 30000 --preload ./tests/preload-env.ts tests/<datei>.test.ts
```

Ersetze den Platzhalter durch die betroffenen Testdateien. Das Preload entfernt
Betriebsvariablen und setzt Testzustand zurück; jeder Bereich verwendet dieselben
Timeout- und Preload-Schalter. Typprüfung und betroffene Tests müssen vor dem
Commit grün sein. Der Deploy verwendet nur Typprüfung und `bun run test:rauch`
mit Web-Konfiguration und Server-Routen, ohne Netz, `.env` oder Bot-Start.

## Sprache

Sicherheitsmeldungen, Issues, Commit-Nachrichten und Pull Requests dürfen
auf Deutsch oder Englisch sein. Halte Beschreibungen kurz und konkret.
Kommentare und Oberflächentexte sind auf Deutsch, Code-Bezeichner auf
Englisch. Folge bei Dokumentationsänderungen der Sprache der jeweiligen
Datei.

## Lizenz

Beiträge stehen wie tybo unter der [MIT-Lizenz](LICENSE).
