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
Jede Datei mit dem Muster `*-flow.test.*` erhält einen eigenen Ablaufbereich.
Höchstens vier Bereiche laufen gleichzeitig, begrenzt auf die verfügbaren
Prozessorkerne. Das gilt auch lokal und auf GitHub-gehosteten Runnern.
Alle Nutzer des PostgreSQL-Harness laufen zusammen, auch Ablauftests.
Der große Kern startet zuerst, danach die einzelnen Ablauftests, damit sie
nicht hinter den Sammelbereichen warten; die übrigen Bereiche folgen nach Dateizahl.
Jede Testdatei gehört genau einem Bereich, auch die Voice-Bridge; leere oder
fehlende Unterordner starten keinen Prozess. Die Ausgabe erscheint je Bereich
als zusammenhängender Block. Sobald ein Bereich scheitert, ist der Check rot.

Die frühere CI-Messung vom 22.11.2026 mit zwei Prozessen auf Linux x86_64
(8 Kerne, 16 Threads, Bun 1.3.10) ergab 11,65 Minuten als Median aus drei
Läufen auf demselben Runner. Vor den
zusätzlichen Typ- und Linter-Prüfungen waren es 11,3 Minuten, vor der
Aufteilung der Tests 24,6 Minuten. Laufzeiten hängen von Rechner und Last ab.
Die CI am Pull Request führt immer den vollen Check aus; er muss vor der
Übernahme grün sein. Größere Änderungen brauchen diesen vollständigen Nachweis.

Seit GR1-10 läuft daneben der Job `quick`: `check:quality` und die öffentlichen
Wächter `tests/web-function-length.test.ts`, `tests/package-scripts.test.ts`
und `tests/check-workflow.test.ts`,
ohne PostgreSQL. Er liefert frühes Feedback, ersetzt aber nie den vollen Job
`test`. Beide verwenden vollständige Git-Historie und den PR-Kopf für den
Vergleich der Funktionslängen. Zeitlimits: `quick` fünf, `test` 45 Minuten.

Nur bei einem Push auf `master` prüft `preflight` (zwei Minuten), ob derselbe
Tree bereits durch den jüngsten Lauf des Workflows `Check` am Kopf eines
zugehörigen, nach `master` übernommenen PRs belegt ist. Lauf und Job `test`
müssen `success` sein, einschließlich des Schritts `bun run check`.
Verglichen wird der PR-Kopf, nicht der synthetische PR-Merge-Commit; nach
gelöschtem Branch kommt er aus `refs/pull/<nummer>/head`. Der Nachweis nennt
Tree, Kopf und Lauf mit Versuch im Protokoll.
Dann wird der **Job** `test` übersprungen (`skipped`), nicht als leerer Erfolg
ausgegeben. Bei fehlendem PR (etwa einem Export-Commit), abweichendem Tree,
API-Fehler, fehlenden Rechten oder unvollständigen Daten läuft er vollständig.
PRs werden immer voll geprüft; ein ausdrücklicher Workflow-Abbruch stoppt
auch den vollen Job. Workflow-weit gilt `contents: read`; nur
`preflight` erhält zusätzlich `actions: read` und `pull-requests: read`.

Die Laufzeit nach einem Umbau wird am fertigen PR-Commit gemessen: erster
CI-Lauf plus zwei Wiederholungen mit `gh run rerun <laufnummer>`, jeweils
den Abschluss abwarten. `gh run view <laufnummer> --attempt <versuch> --json jobs`
liefert Beginn und Ende des Jobs `test`. Ziel sind drei grüne Läufe unter acht
Minuten mit gleichzeitigem `quick`; die Zeiten gehören in den PR.
`Voller Testlauf: N Dateien in M Bereichen` und die Bereichsprotokolle belegen
den Umfang, ohne Auswahl nach geänderten Pfaden.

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

## Abhängigkeiten ändern und prüfen

Ändere nur die für den Beitrag nötigen Pakete. `bun add` und `bun remove`
schreiben `package.json` und `bun.lock` gemeinsam; beide gehören in den
Commit. Verwende dafür die Bun-Version aus `.github/workflows/check.yml`
(derzeit 1.3.10). Keine automatische Freigabe von Installationsskripten über
`trustedDependencies` und keine Abhängigkeiten aus Git oder beliebigen URLs.

Nach dem Entfernen eines Pakets prüfe auch dessen transitive Abhängigkeiten,
Overrides und Patches. `bun why <paket>` zeigt die verbliebenen Importwege
im Abhängigkeitsbaum. Entferne verwaiste Overrides, Patchdateien und
`patchedDependencies` sowie Tests, die nur den entfallenen Patch belegen.
Ein noch benötigter Sicherheits-Override bleibt bestehen. Tests für die
Produktfunktion bleiben erhalten, auch wenn ihre Hilfsbibliothek entfällt.

Das Deno-Lockfile führt die Paketliste ebenfalls. Schreibe es mit der
CI-Version von Deno (derzeit 2.9.5) neu und prüfe anschließend die feste Fassung:

```sh
deno check --lock=supabase/deno.lock supabase/functions/embed-knowledge/index.ts supabase/functions/search-memory/index.ts supabase/functions/store-telegram-message/index.ts
deno check --frozen --lock=supabase/deno.lock supabase/functions/embed-knowledge/index.ts supabase/functions/search-memory/index.ts supabase/functions/store-telegram-message/index.ts
bun audit --json --no-env-file
```

Nenne Audit-Funde und ihre Behandlung im PR. Ein Audit mit Funden hat einen
Fehler-Exit-Code; maßgeblich sind die Kennungen und Schweregrade der JSON-Ausgabe.
Führe die betroffenen Tests aus. Der vollständige CI-Lauf muss vor der Übernahme
grün sein. Belege zusätzlich in einer frischen Kopie des Beitrags mit `git clone`
und `git checkout <commit>` die Befehle `bun install --frozen-lockfile` und den
Deno-Aufruf mit `--frozen` von oben. Starte dafür keinen Bot und kopiere keine
`.env` oder Betriebsdaten. Halte Befehle und Ergebnisse im PR fest.

### Nachtcheck und Liste bekannter Funde

Der Nachtcheck startet `bun audit --json --no-env-file` mit derselben
Bun-Programmdatei wie der Dienst, im Projektordner und mit 60 Sekunden
Netzfrist. Geprüft werden Laufzeit- und Entwicklungsabhängigkeiten aus
`bun.lock`. Paketnamen und Versionen gehen dabei an die Paket-Registry;
der Audit installiert oder verändert nichts
([Bun-Audit-Dokumentation](https://bun.com/docs/pm/cli/audit)).

Ab Stufe `high` (hoch), einschließlich `critical`, steht die Zeile
„Abhängigkeiten“ auf ⚠️. Ein neuer Fund nennt Paket, konkrete Lockfile-Version
und GHSA-Kennung, ersatzweise die numerische Kennung als `npm:<nummer>`.
Der Hinweis für Nutzer lautet „tybo aktualisieren“. Gemeldete Kombinationen
stehen in `data/health-check-state.json` unter `auditReported`; alte
State-Dateien ohne dieses Feld bleiben lesbar.

In folgenden Nächten bleibt ⚠️ mit der Anzahl offener Funde, ohne erneute
Einzelmeldung. Nur ein erfolgreicher Audit ohne hohe oder kritische Funde
wird ✅. Verschwundene Funde werden aus dem Meldestand entfernt; tauchen sie
später wieder auf oder betrifft die Kennung eine andere Version, werden sie
erneut gemeldet. Der Zustand wird erst nach Zustellung des Berichts gespeichert.
`--no-send` und gescheiterte Zustellungen verbrauchen keine Meldung. Scheitert
das Speichern nach der Zustellung, kann die nächste Nacht die Details wiederholen.

Die versionierte [Liste bekannter Funde](dependency-audit-exceptions.json)
liegt neben dem Lockfile und gehört auch zum öffentlichen Export. Sie ist
anfangs leer: Ein Fund wird nicht automatisch als akzeptiert eingetragen.
Eine befristete Ausnahme braucht die Bewertung des Maintainers, genau diese
vier Felder und eine konkrete Begründung; folgendes Beispiel enthält Platzhalter:

```json
[
  {
    "id": "GHSA-xxxx-xxxx-xxxx",
    "package": "beispielpaket",
    "reason": "Konkrete Bewertung der betroffenen Funktion und der Übergangslösung",
    "expires": "2027-01-31"
  }
]
```

Kennung und Paket müssen zusammen passen. Das ISO-Datum `YYYY-MM-DD` gilt
einschließlich dieses UTC-Tages. Ab dem Folgetag gilt der Fund wieder als neu,
auch wenn er vor der Ausnahme bereits gemeldet war. Solange die Begründung gilt,
wird der Fund separat gezählt und nicht einzeln wiederholt; die Zeile bleibt
vorsichtshalber ⚠️. Entferne erledigte Einträge bei der nächsten Paketpflege.
Fehlende oder ungültige Ausnahmelisten, unlesbares oder unpassendes Audit-JSON,
Netzfehler und Zeitlimits ergeben ⚠️, nie einen Abbruch des Nachtchecks oder ein
stilles ✅. Die Format- und Ablauftests stehen in
`tests/health-dependency-audit.test.ts` und brauchen kein Netz.

### Actions und Container-Images aktualisieren

Alle fremden `uses:` in `.github/workflows/` müssen auf einen 40-stelligen
Commit-SHA zeigen, mit dem zugehörigen Versionstag als Kommentar. Lokale
Actions unter `./` sind ausgenommen. Dienst-Images brauchen einen
`@sha256:`-Digest mit 64 Hex-Zeichen. Der öffentliche Wächter
`tests/check-workflow.test.ts` prüft das in allen `.yml`- und `.yaml`-Dateien,
auch im schnellen CI-Job.

Diese Pins aktualisieren sich nicht automatisch. Prüfe neue Releases und
Sicherheitshinweise regelmäßig und hebe die Referenzen in einem eigenen PR an.
Ermittle die SHA am gewünschten Versionstag, zum Beispiel:

```sh
git ls-remote https://github.com/actions/checkout.git 'refs/tags/v4.4.0' 'refs/tags/v4.4.0^{}'
git ls-remote https://github.com/oven-sh/setup-bun.git 'refs/tags/v2.2.0' 'refs/tags/v2.2.0^{}'
git ls-remote https://github.com/denoland/setup-deno.git 'refs/tags/v2.0.5' 'refs/tags/v2.0.5^{}'
docker buildx imagetools inspect pgvector/pgvector:pg17
```

Bei annotierten Tags zählt die aufgelöste Commit-SHA aus der Zeile mit `^{}`,
nicht die SHA des Tag-Objekts. Beim Image zählt der oberste Digest des
Multi-Arch-Index, nicht der Digest eines einzelnen Plattform-Images. Prüfe,
dass der Index die benötigten Architekturen enthält (Linux AMD64 und ARM64).
Trage die Referenzen samt Versionskommentar ein und dokumentiere die
Ermittlung im PR. Der Wächter prüft das Format; er ersetzt weder die
Herkunftsprüfung noch den vollständigen CI-Lauf mit dem neuen Image.

## agy-Verträge und getrennte Freigabe

Neue Integrationsfälle verwenden `createDefaultAgyAdapter()` und reichen die
benötigte Testfreigabe ausdrücklich über die ersetzte Laufzeit ein. Nur Prozess,
Uhr, Umgebung und Ablagen werden ersetzt; ein eigener Testadapter belegt den
Produktivpfad nicht. Benötigte Rohereignisse liegen maskiert unter `tests/fixtures/`
und sind als echte Probe oder synthetischer Fall gekennzeichnet.

Prüfe argv, stdin und die tatsächlich gestartete Umgebung mit synthetischen
Sentinel-Werten: Prompt nur als zentral gerahmte stdin-Nachricht, Schlüssel nur
in `GEMINI_API_KEY` des Modellprozesses, keine Weitergabe an Werkzeugkinder.
Direkte Starts müssen macOS und exakt agy 1.5.18 prüfen. Die Statusprüfung führt
keine kostenpflichtige Modellprobe aus.

Die Freigabe erfolgt getrennt je Anmeldeart. Automatische Tests, Demo-Bilder und
historische CLI-Proben ersetzen weder die dokumentierte technische Abnahme
durch den Maintainer noch den ausdrücklich beauftragten begrenzten Live-Lauf.
`apiKey` erhält erst danach einen eigenen Freigabe-Commit mit vollständiger CI
und öffentlicher Kandidatenprüfung. `account` bleibt bis zum eigenen Bau- und
Abnahmeauftrag gesperrt. Siehe [Abnahmebericht](docs/webui/agy-abnahme.md).

## Sprache

Sicherheitsmeldungen, Issues, Commit-Nachrichten und Pull Requests dürfen
auf Deutsch oder Englisch sein. Halte Beschreibungen kurz und konkret.
Kommentare und Oberflächentexte sind auf Deutsch, Code-Bezeichner auf
Englisch. Folge bei Dokumentationsänderungen der Sprache der jeweiligen
Datei.

## Lizenz

Beiträge stehen wie tybo unter der [MIT-Lizenz](LICENSE).
