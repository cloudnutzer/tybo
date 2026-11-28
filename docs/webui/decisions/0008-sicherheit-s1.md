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
