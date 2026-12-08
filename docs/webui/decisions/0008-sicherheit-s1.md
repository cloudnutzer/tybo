# 0008 Sicherheit S1: Sicherheitsideen aus einer Durchsicht früherer Änderungen, an unseren Aufbau angepasst

Datum: 24.09.2026. Entschieden von: Maintainer.

Durchsicht von 37 früheren Änderungen aus der Zeit vom 2.6. bis 17.9.2026. Kein Zusammenführen (zu weit auseinander, Convex-lastig),
sondern drei Ideen, umgesetzt in unserem Ablauf:

1. **Link-Vorschau aus, Markdown-Bilder entschärft** auf allen Wegen, über die
   Modelltext nach Telegram geht. Sonst ruft der
   Vorschau-Dienst von Telegram eine vom Modell erzeugte Adresse auf, in der
   Daten versteckt sein können.
2. **Herkunft von Merk-Tags**: Hat ein Turn fremde Inhalte
   gelesen (Web, Mail, andere Lese-Werkzeuge), werden seine
   `[REMEMBER:]`/`[GOAL:]`/`[FORGET:]`/`[DONE:]`/`[CANCEL:]` nicht still
   übernommen, sondern wie beim Session-Review per Knopf vorgeschlagen.
3. **Schlüssel nur bei Bedarf, abgeschwächt**: Claude-
   Subprozesse erben nicht mehr alle Geheimnisse aus der Umgebung, sondern nur
   eine Freigabeliste. Netzzugang, Bash und Werkzeuge bleiben unverändert, weil
   die übliche Arbeitsweise (curl, Deploys, APIs) davon lebt. Ehrliche Grenze: Die
   `.env` bleibt lesbar; der Schutz hält vor allem die übliche Injection
   `env | curl …` ab.

## Nachtrag 05.11.2026: nur noch Inhalte aus dem Netz (Issue #525)

Entschieden von: Maintainer. Punkt 2 fragte zu oft nach, vor allem wegen
`gh` gegen die eigenen Repos. Seitdem gilt als fremd nur, was aus dem Netz
kommt: Web-Werkzeuge und Suche, Mail und andere lesende MCP-Werkzeuge,
`curl`, `wget` und Co., `gh` gegen fremde oder nicht erkennbare Repos sowie
hochgeladene Dateien und Fotos. Dateien auf diesem Rechner zählen nicht mehr,
auch außerhalb des Projekts, und `gh` gegen ein Repo der Konten aus
`TYBO_TRUSTED_GITHUB_OWNERS` (ohne Wert: keines) ebenfalls nicht. Im Zweifel
bleibt es ein Vorschlag; ein Befehl mit mehreren Teilen zählt als fremd,
sobald ein Teil fremd ist. Das Tor selbst bleibt unverändert, auch dass eine
unbekannte Werkzeugliste direkt angewendet wird.

## Nachtrag 19.11.2026: Herkunft je Gespräch und Quittung (Issue #580)

Entschieden von: Maintainer. Issue #580
ersetzt die Freigabe unbekannter Werkzeuglisten aus dem Nachtrag vom
05.11.2026: Unbekannt gilt als fremd. Lokale Dateien bleiben eigen.

Das Kennzeichen „fremd gesehen“ gilt je Gespräch, mit
`sessionKeyFor(chatId, topicId)` ohne Agent oder Motor. Seine eigene Ablage
`data/conversation-origin.json` ist unabhängig vom Resume-Modus und von
`data/sessions.json`. Jeder Turn erfasst die Herkunft, auch ohne Tags, bei
Uploads und Fotos, nach einem Zeitlimit und in der Ersatzkette. Motorwechsel
löschen das Kennzeichen nicht. `/new` oder der Session-Leerlauf beenden es;
die Session-Epoche schützt vor verspäteten Ergebnissen alter Turns. Fehler
beim Lesen geben kein direktes Schreiben frei. Der Session-Rückblick behält
eine Momentaufnahme und schreibt nach fremden Inhalten auch mit
`DISTILL_AUTO_APPLY=true` nicht direkt.

Die HTTP-Ersatzstufen melden ihre Werkzeugaufrufe einschließlich der bereits
ausgeführten Aufrufe einer gescheiterten Stufe. Bloße Werkzeugnamen gelten
als fremd, außer den eingebauten Ausgabewerkzeugen `telegram_send_document`
und `elevenlabs_tts`. `history_search` bleibt fremd, weil es Texte aus anderen
Gesprächen liefern kann. Die Claude-CLI-Ersatzstufe bleibt im Textformat;
ihre unbekannte Werkzeugliste führt damit bewusst zum Vorschlag.

Die Bash-Prüfung ergänzt eine geschlossene Liste: `osascript`, Interpreter
für Python, Node, Bun, Deno, Ruby und Perl sowie ausgeführte oder eingelesene
Shell-Skripte gelten als fremd, einschließlich Inline-Code und Paketbefehlen.
Das umfasst auch `bunx <paket>`, `npx <paket>`, `npm run <skript>` und `npm exec`.
Lokale Dateibefehle wie `find . -name x`, `rg TODO .` und `git add .` bleiben
eigen; `.` und `source` zählen nur an Programmposition als Skriptaufruf.
Reine Hilfe- und Versionsabfragen bleiben eigen. Feste Shell- und
`eval`-Aufrufe werden weiter rekursiv geprüft. Die eigenen Befehle
`bun run notify`, `bun run job`, `bun run nachschlagen` und `bun run check`
bleiben eigen, wenn keine fremden Teile oder unklaren Shell-Zustände
hinzukommen. Die eigenen Skripte werden dabei als vertrauenswürdig
vorausgesetzt. Die ausführbaren Fälle stehen in
`tests/fixtures/bash-network-cases.ts`; beliebige Programme werden nicht
statisch auf Netzzugriffe geprüft.

Alle sieben Merk-Tag-Arten bekommen bei direkter Übernahme eine gesammelte
Quittung je Turn, nach der Antwort in Telegram, WebUI und Terminal. Der
vorhandene Meldungsweg über `setMemoryFailureNotice` und die Outbox hält sie
als `display_only` aus dem Gesprächskontext. Texte werden gekürzt und
Geheimnisse maskiert. Bei `FORGET`, `DONE` und `CANCEL` steht der Suchtext.
Vorschläge und Rückfragen bekommen keine Quittung; Telefonate nutzen ihre
vorhandene Zusammenfassung ohne zweite Meldung.

Vorschläge nennen das Gesprächskennzeichen und `/new` als Ende. Diese
Herkunftsprüfung verfolgt nicht jedes Textstück: Nach einem neuen Gespräch
oder Leerlauf können ältere Verlaufstexte, Suchtreffer anderer Gespräche
und Destillate im Prompt stehen. Sie ist kein vollständiger Schutz vor
Prompt-Injection.

## Nachtrag 29.11.2026: weniger Merk-Vorschläge (Issue #877)

Entschieden von: Maintainer.

`memoryReview.trustedGithubOwners` in `config/settings.json` überschreibt
`TYBO_TRUSTED_GITHUB_OWNERS`, auch als leere Liste. Ohne beide Angaben gilt
kein Konto als eigen. Die Liste enthält Kontonamen, keine Muster.
Bei `gh` ohne `-R` gilt der Arbeitsordner als Nachweis, wenn alle möglichen
Git-Remotes zu demselben freigegebenen GitHub-Konto gehören. Unbekannte
Optionen, Änderungen des Arbeitsordners in einer Befehlskette und andere
GitHub-Hosts bleiben fremd. Die bekannten Repo-Unterbefehle umfassen auch
Bearbeiten, Schließen, PR-Erstellung und Workflow-Läufe.

Skriptinhalte werden weiterhin nicht analysiert. Die feste Liste eigener
Projektbefehle ergänzt Typprüfung und Qualitätsprüfungen aus `package.json`.
Sie gilt nur im Projektordner. `bun run job log` gibt möglicherweise fremde
Ausgaben wieder und gilt deshalb als fremd; nur Start, Liste, Stop und
Fortsetzen sind feste eigene Job-Befehle. Beliebige Skripte bleiben fremd.

Nur Vorschläge aus dem Intent-Gate werden bis zur täglichen Sammelfrage
zurückgehalten. Session-Rückblicke und Routine-Angebote behalten ihren
Zustellweg. Enthält ein Vorschlag eine gültige Erinnerung, kommt er insgesamt
sofort; der Zeitpunkt wird wie bisher beim Ablegen fixiert. Bereits gestellte
Einzelfragen erscheinen nicht noch einmal in der Sammlung.

Der Bot stellt die Sammelfrage zur Einstellung `memoryReview.dailyAt`
(Standard 19:00 in `USER_TIMEZONE`, sonst UTC), nie die Sprach-Brücke.
Tagesgrenze je Gespräch und Mitgliedschaft stehen unter Prozesssperre in
`data/pending-reviews.json.batches.json`. Verpasste Fragen werden nachgeholt;
ein Nachholen verbraucht die Frage des aktuellen Tages. Ohne Vorschläge gibt
es keine Frage. Die Frist ist der früheste Ablauf ihrer Einträge.
Entscheidungen entnehmen jeden Vorschlag einmal und verwenden dessen Gespräch.
Teilfehler werden gemeldet. Nach einem unklaren Versand verhindert die bereits
angelegte Rückfrage im Register eine zweite Frage; es gibt keinen blinden
erneuten Versand.

Herkunft und Empfehlung stammen nur aus Werkzeugdaten, nicht aus den
Merk-Texten. Suchanfragen, URLs und Herkunftsgründe werden vor der Ausgabe
maskiert und gekürzt. Ohne belegbare Herkunft einer konkreten Aussage lautet
die Empfehlung „Prüfen“. Eine Zusicherung „aus deiner eigenen Aussage“ wird
nicht abgeleitet. Das Gesprächskennzeichen bleibt bis `/new` oder Leerlauf.
