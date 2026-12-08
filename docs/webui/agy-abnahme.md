# agy: technischer Abnahmestand

## Freigeschaltet am 1.12.2026

Entscheider: Maintainer. Anlass: geänderte Antigravity-Bedingungen und FAQ
vom 1.12.2026, Issue #930, Nachtrag in
[Entscheidung 0032](decisions/0032-motor-agy.md#nachtrag-1122026-freigabe-und-neue-bedingungen).

Seit diesem Tag gilt `AGY_RELEASE` mit `apiKey: true` und `account: true`.
Der Standardmotor bleibt Claude Code; agy läuft nur nach eigener Wahl
(`/motor agy`, WebUI). Für den Kontoweg gilt die persönliche Anmeldung in agy
als Bindungsverfahren; `AGY_ACCOUNT_UNPROVEN` entfällt. Der Erststart-Hinweis
ist angeschlossen, `tybo pruefen` prüft die Anmeldung mit `agy models`.

Nachweise der Freigabe:

| Nachweis | Art | Stand |
| --- | --- | --- |
| Kontostart nach Versionsprobe, Freigabe beider Arten, `/motor agy`, Standardmotor Claude | Automatischer Test | bestanden: `agy-freischaltung.test.ts`, `engine-contract-agy.test.ts`, `agy-start-gate.test.ts`, `commands-motor.test.ts` |
| Ohne Anmeldung: Meldung `not_signed_in`, Rückfall auf Ersatzstufe bzw. Claude Code, kein Absturz | Automatischer Test mit den Zeilen der echten Probe | bestanden: `agy-freischaltung.test.ts` |
| Kontingent, Sperre: nächste Stufe bzw. Claude Code; Zeitlimit ohne Ersatzlauf | Automatischer Test | bestanden: `agy-freischaltung.test.ts`, `agy-block.test.ts`, `agy-session.test.ts` |
| Erststart-Hinweis genau einmal je Bindung und Fassung | Automatischer Test | bestanden: `agy-freischaltung.test.ts`, `agy-notice.test.ts` |
| Nebenaufgaben wählen nie agy (#930) | Automatischer Test | bestanden: `agy-freischaltung.test.ts` |
| Prüfbericht: angemeldet, nicht angemeldet, maskierte Adresse, Abgleich, Modell im Konto | Automatischer Test mit ersetztem `agy models` | bestanden: `setup-agy-checks.test.ts` |
| agy 1.5.20: Hilfe, ohne Anmeldung, ungültiger Schlüssel, unbekannte Session | Maskierte echte CLI-Probe | bestanden, siehe [Probe vom 1.12.2026](agy-probe-2026-12-01.md) |
| agy 1.5.21: dieselben vier Proben, Selbst-Update abgeschaltet | Maskierte echte CLI-Probe | bestanden, siehe [Probe vom 1.12.2026](agy-probe-2026-12-01.md#selbst-update-und-wiederholung-mit-1521) |

Nach der ersten echten Anmeldung prüfen (ohne echte Anmeldung nicht belegbar):

- ein echter Kontolauf mit `/motor agy` und der einmalige Konto-Hinweis;
- Ausgabe von `agy models` nach der Anmeldung und ob die Adresse im
  Protokoll erkennbar ist („agy Kontoidentität“ im Prüfbericht);
- Kontokatalog: ob das Abo `gemini-4-neon` und die anderen Namen anbietet;
- `/usage`-Messung ohne Modell-Turn mit echtem Konto;
- Verhalten von `agy models` in einem Terminal mit Steuerterminal
  (die Probe lief ohne);
- Siebentage-Pilot beider Arten (Folgeauftrag B und C) mit Betriebsentscheidung.

## Vorabnahme vom 29.11.2026 (Stand vor der Freigabe)

Der folgende Teil beschreibt den Stand vom 29.11.2026 und bleibt als Beleg
erhalten. Er war ein vorbereitender Bau- und Regressionsnachweis, keine
Produktfreigabe; `AGY_RELEASE` stand damals auf `{ apiKey: false, account: false }`.
Der apiKey-Pilot mit sieben Tagen und Betriebsentscheidung (Folgeauftrag B)
sowie Kontobindung, Erststart-Hinweis, account-Abnahme und Pilot
(Folgeauftrag C) waren eigenständige Aufträge; Kontobindung und
Erststart-Hinweis sind mit der Freigabe erledigt, die Piloten bleiben offen.

## Nachweisarten und Grenzen

- **Automatischer Test:** Produktivcode mit ersetztem Prozess, Uhr, Umgebung
  und temporären Ablagen. Eine simulierte Anbieterantwort ist kein echter
  Schlüssel- oder Kontonachweis.
- **Maskierte echte CLI-Probe:** historische Schlüssel-Proben mit macOS und
  agy 1.5.18. Die Rohformate P03, P08 und P10 bis P14 liegen maskiert in
  `tests/fixtures/agy-*.jsonl`, bei Fehlern zusätzlich in `.stderr.txt`.
  Die Tests lesen nur diese Repo-Dateien. `agy-empty-success.jsonl`, die
  Kontoquoten und `account_blocked` sind ausdrücklich synthetisch.
- **Manueller Pilot:** noch nicht begonnen. Keine automatische Abnahme durch
  erfolgreiche Tests oder Übernahme des Codes.

Adapterstand: Commit `19ba575b`; produktive Bereitschaft: `1adcd366`;
erweiterter Adaptervertrag: `9d6ea8ac`; abschließender Produktcode,
Regression und Browserbilder: `7d97fffa`.
Die automatischen Tests simulieren exakt agy 1.5.18 unter macOS, einschließlich
negativer Versions- und Plattformfälle. Sie ersetzen die neue gezielte
Live-Integration auf dieser Plattform nicht.

## Aufrufvertrag

Der Standardadapter verwendet die in der Skill-Probe vom 29.11.2026 belegte
Form (siehe [Werkzeugnachweis](agy-mcp.md#gesonderte-live-probe)):

```text
agy --settings '{"modelProvider":"gemini","useG1Credits":false}'
    --model gemini-4-neon --effort medium
    [--add-dir <privater-temporärer-ordner>]
    --input-format stream-json --output-format stream-json
    --dangerously-skip-permissions --mode accept-edits
    --print-timeout <endliche-dauer> [--conversation <konkrete-kennung>]
stdin: {"event":"user","message":{"content":"<auftrag>"}}\n
```

`runAgy` rahmt den Prompt zentral als eine JSON-Nutzernachricht ein; Aufrufer
reichen Klartext ein. Jede Option erscheint genau einmal. `--conversation`
steht ausschließlich bei Fortsetzung im Aufruf; `--continue` wird nie benutzt.
Der Schlüssel steht nur in `GEMINI_API_KEY` des Modellprozesses, nicht in argv,
Prompt, temporärer MCP-Konfiguration oder Werkzeugkindern. Auf macOS umschließt
`caffeinate -i` den Lauf. Die Versionsprobe erhält nur PATH und HOME.

Ein erfolgreicher Turn braucht Exit 0, ein vollständiges erfolgreiches
`result` und nicht leeren Text. Ein durch Stop beendeter Nachlauf mit einem
anderen Exitcode wird als Abbruch gemeldet und erzeugt keinen Ersatzlauf.

## Zuordnung der vorhandenen Verträge

Alle Dateinamen in dieser Tabelle liegen unter `tests/`. Vorhandene
Schutztests werden wiederverwendet. Diese Zuordnung wurde vor den neuen
Integrationsfällen erstellt; ergänzt wurden die Verbindungen zum Standardadapter
und zur produktiven Bereitschaft, nicht eine zweite vollständige Testmatrix.

| Vertrag | Bestehende Nachweise | Ergänzung / Abnahmegrenze |
| --- | --- | --- |
| Neuer Turn, Resume, Teilfehler, leerer Erfolg | `engine-contract-agy.test.ts`, `agy-engine.test.ts`, `agy-stream.test.ts` | Gemeinsamen Vertrag mit `createDefaultAgyAdapter` ausführen; historische Rohformate durch denselben Adapter |
| Anmeldung, Schlüssel, Moduswechsel, Identität | `agy-auth.test.ts`, `agy-subprocess-env.test.ts`, `agy-start-gate.test.ts`, `agy-access.test.ts`, `agy-key-status.test.ts`, `agy-session.test.ts` | Produktive Schlüsselbereitschaft und Ablehnung; echte apiKey-Trennung trotz Kontoanmeldung offen/gesperrt |
| Modell, Effort, Auswahl | `agy-engine-check.test.ts`, `agy-models.test.ts`, `agy-availability.test.ts`, `agy-choice.test.ts`, `agy-settings.test.ts`, `web-agy-settings.test.ts` | Produktiver Status für Gespräch, Agent und Standard, ohne vorbereiteten Demo-Status |
| `/new`, Rückfragen, Destillat, `/routine`, Buchung | `agy-session.test.ts`, `agy-sidepath-accounting.test.ts`, `agy-sidepath-stop.test.ts`, `agy-budget-callers.test.ts` | Bestehende Aufrufer mit Standardadapter verbinden |
| Stop, Timeout, Prozessbaum, Cleanup | `agy-lifecycle.test.ts`, `agy-process-tree.test.ts`, `agy-mcp-process.test.ts`, `agy-budget.test.ts` | Standardadapter, echter lokaler MCP-Kindprozess, kein Modellnetz |
| Kosten, parallele Reservierung, Fehler, UTC-Tageswechsel | `agy-cost.test.ts`, `agy-budget.test.ts`, `agy-budget-ledger.test.ts`, `agy-budget-callers.test.ts`, `agy-budget-status.test.ts` | Kumulierte result-Nutzung darf neue DONE-Schritte nicht doppelt buchen |
| Kontingentgruppen, 95/80, Reset, Messausfall, Pausen | `agy-usage.test.ts`, `agy-usage-windows.test.ts`, `agy-switch-windows.test.ts`, `agy-usage-service.test.ts`, `agy-usage-runner.test.ts`, `agy-usage-hooks.test.ts`, `agy-credits.test.ts`, `agy-budget.test.ts` | Synthetischer Schutzvertrag; account-Produktabnahme offen/gesperrt |
| Dauerhafte Zugangssperre, Ersthinweis-Claim | `agy-block.test.ts`, `agy-notice.test.ts`, `fixtures/agy-access-probe.ts`, `fixtures/agy-notice-claim.ts` | Eigene Ablagen und frische Leser; tatsächliche Erststart-Zustellung bleibt C |
| Herkunft, MCP, Regeln, Notizen, Skills, Lücken | `agy-tool-sources.test.ts`, `agy-tool-views.test.ts`, `agy-mcp.test.ts`, `agy-mcp-env.test.ts`, `agy-mcp-process.test.ts`, `agy-rules.test.ts`, `agy-skills.test.ts`, `agy-skills-integration.test.ts`, `agy-skills-lifecycle.test.ts` | Standardadapter und Geheimnisgrenzen verbinden; keine Kontoanmeldung |

## Freigabenachweise (Stand 1.12.2026)

„offen/gesperrt“ in den Tabellen dieses Abschnitts und des nächsten
bezeichnet den Stand vom 29.11.2026; die Spalte „seit 1.12.2026“ nennt den
neuen Stand.

| Nachweis | apiKey | account | Nachweisart | seit 1.12.2026 |
| --- | --- | --- | --- | --- |
| Produktfreigabe und dokumentierte technische Abnahme | offen/gesperrt | offen/gesperrt | Entscheidung des Maintainers | erteilt für beide |
| Neue begrenzte Live-Probe mit Standardadapter, auch trotz gespeicherter Kontoanmeldung | offen/gesperrt | offen/gesperrt | ausdrücklich beauftragte echte CLI-Probe | lesende Probe 1.5.20 ohne Modell-Turn bestanden; echter Lauf nach der ersten echten Anmeldung prüfen |
| Verlässliche Kontoidentität und gesicherter Start ohne Loginversuch | nicht erforderlich für apiKey | offen/gesperrt | gesonderter Kontoauftrag C | Bindung durch eigene Anmeldung; Start ohne Anmeldung endet ohne Loginversuch (Probe b); Adresserkennung nach Anmeldung prüfen |
| Tatsächlicher Erststart-Hinweis, Kontokatalog, Abo-Messung ohne Modell-Turn | nicht erforderlich für apiKey | offen/gesperrt | gesonderter Kontoauftrag C | Hinweis angeschlossen und getestet; Katalog und Messung nach der ersten echten Anmeldung prüfen |
| Vollständiger Check und öffentliche Kandidatenprüfung auf endgültigem Freigabe-Commit | offen/gesperrt | offen/gesperrt | vollständiger automatischer Prüfablauf | CI auf dem Freigabe-Commit; kein Export (keine neue Version) |
| Siebentägiger Pilot mit Betriebsentscheidung | offen/gesperrt, Folgeauftrag B | offen/gesperrt, Folgeauftrag C | manueller Pilot | offen |
| Linux/Windows, eingeschränkte Rechte, agy in Jobs oder automatischen Routinen | nicht unterstützt | nicht unterstützt | bewusste Produktgrenze | unverändert |

Keine notwendige Start-, Identitäts- oder Budgetbedingung wird als
„nicht unterstützt“ ausgeblendet. 403 und `PERMISSION_DENIED` belegen keine
Kontosperre. Unbekannte Kontingente bleiben unbekannt; 0 Zusatzcredits bedeuten
kein erschöpftes Abo. Beide Anmeldearten bleiben im öffentlichen Code.

## Ergebnis je Vertrag und Anmeldeart

„Bestanden“ bezeichnet hier die jeweilige Nachweisart, keine pauschale
Produktfreigabe. Konto-Schutztests mit einem eingesetzten Testadapter
belegen weder echte Identität noch einen sicheren Kontostart.

| Vertrag | apiKey | account | Nachweisart und konkrete Verbindung |
| --- | --- | --- | --- |
| Standardadapter, argv, stdin, Stream, neuer Turn und Resume | bestanden | offen/gesperrt | Automatischer Test: `engine-contract-agy.test.ts` verwendet `createDefaultAgyAdapter`, einschließlich der historischen maskierten Rohformate |
| Direkte Startgrenzen und lokale Auswahl | bestanden | offen/gesperrt; Startverbot bestanden | Automatischer Test: `engine-contract-agy.test.ts`, `agy-engine-check.test.ts`, `agy-choice.test.ts`; apiKey-Auswahl für Gespräch/Agent/Standard, account startet auch nach apiKey-Testfreigabe keinen Prozess, auch keine Version |
| Schlüsselstatus und Budget vor Auswahl/Start | bestanden | nicht anwendbar auf Abo-Abrechnung; Produktabnahme offen/gesperrt | Automatischer Test: `engine-contract-agy.test.ts`, `agy-key-status.test.ts`, `agy-budget.test.ts`; gesetzt, bestätigt, abgelehnt, Wechsel und unlesbare Ablage; lesende Budgetprüfung ohne Reservierung |
| Kein Prompt/Schlüssel in argv oder Werkzeugkindern | bestanden | Filtervertrag bestanden, Live-Richtung offen/gesperrt | Automatischer Test: `engine-contract-agy.test.ts`, `agy-subprocess-env.test.ts`, `agy-mcp-process.test.ts`; Sentinel-Prüfung von `fake.command()`, `launch.env`, tatsächlicher Spawn-Umgebung und MCP-Datei |
| Trennung trotz gespeicherter Anmeldung | offen/gesperrt für neue Live-Probe | offen/gesperrt | Historische maskierte Schlüssel-Proben und automatische Filtertests ersetzen keine neue Abnahme mit dem Standardadapter; kein Tokenlesen |
| `/new`, Werkzeuge, Merk-Tags und kumulierte Resume-Kosten | bestanden | offen/gesperrt | Automatischer Test: `engine-contract-agy.test.ts`; eigene Merk-Tags werden übernommen, fremde Werkzeuginhalte vorgemerkt, P10/P08 buchen 0,0504852 + 0,01820475 = 0,06868995 USD genau einmal |
| MCP, Regeln/Notizen und Skills | bestanden als Adaptervertrag | offen/gesperrt | Automatischer Test: `agy-mcp.test.ts`, `agy-mcp-env.test.ts`, `agy-mcp-process.test.ts`, `agy-rules.test.ts`, `agy-skills-lifecycle.test.ts`, `agy-skills-integration.test.ts`; echte lokale Kindprozesse mit synthetischem Modell |
| Rückfragen, Destillat, `/routine`, einmalige Buchung | bestanden | synthetischer Schutzvertrag bestanden; Produktabnahme offen/gesperrt | Automatischer Test: `agy-sidepath-accounting.test.ts`, `agy-sidepath-stop.test.ts`, `agy-session.test.ts`; apiKey-Fälle verwenden denselben Standardadapter |
| Stop, Timeout, Kostenbremse, Prozessbaum, parallele Budgets | bestanden | synthetischer Schutzvertrag bestanden; Produktabnahme offen/gesperrt | Automatische Tests der obigen Matrix; Stop/Timeout/Kostenabbruch nach Start erzeugen keinen Ersatzlauf; Cleanup erst nach bestätigtem Gruppenende |
| Modellgruppen, 95/80-Regel, Reset, Messausfall, dauerhafte Zugangssperre | vorhandene Wechsel-/Fehlerverträge bestanden | synthetische Schutzverträge bestanden; echte Messung/Sperre offen/gesperrt | Automatische Tests aus M15-07/M15-08 und `agy-block.test.ts`; frische Leser und eigene Ablage, kein Neustart eines Bots |
| Identität, Bindungsverfahren, tatsächlicher Erststart-Hinweis | nicht erforderlich für Schlüsselmodus | seit 1.12.2026 bestanden als automatischer Test | Bindung durch eigene Anmeldung; Zustellung im Chat-Turn in `agy-freischaltung.test.ts`; Adresserkennung nach der ersten echten Anmeldung prüfen |
| Regression der bisherigen vier Motoren und gemeinsamen Aufrufer | bestanden | Schutzregression bestanden | Automatischer Test: `engine-contract-claude.test.ts`, `engine-contract-codex.test.ts`, `engine-contract-opencode.test.ts`, `engine-contract-api.test.ts` plus die benannten Auswahl-, Session-, Buchungs- und Oberflächentests |
| Browser 390/1280 Pixel, hell/dunkel | Demo bestanden | gesperrte Demo und synthetische Zustände bestanden; Produktabnahme offen/gesperrt | Automatische Browserprobe; Demo-Freigabe, Dollarrest, Kontingente und Zugangssperre sind synthetisch |
| Entfernte MCP-Server, Hooks, Plugins, Konto-Konnektoren | nicht unterstützt | nicht unterstützt | Bewusste Werkzeuggrenzen laut Entscheidung 0032; keine notwendige Startbedingung dadurch ersetzt |

## Lokal ausgeführte Prüfungen

Plattform der automatischen Prüfung: macOS arm64, Bun 1.4.4. Die Modell-CLI
wird dabei durch Prozesse mit dem Versionsvertrag 1.5.18 ersetzt. Historische
echte Proben bleiben mit ihrer damaligen Plattform/Version gekennzeichnet.
Eine echte agy-Modell-CLI wurde für diese Bauprüfung nicht gestartet.

`bun run typecheck` bestand nach jedem Bauschritt. Gezielte Tests verwenden
immer `bun test --timeout 30000 --preload ./tests/preload-env.ts` und konkrete
Dateien aus der Vertragsmatrix bzw. der Regressionsauswahl:

| Schritt | Ergebnis |
| --- | --- |
| Adapter und Startvertrag | 388 bestanden, 0 Fehler, 18 Dateien |
| Produktive Bereitschaft | 257 bestanden, 0 Fehler, 15 Dateien |
| Erweiterter Standardadapter-Vertrag | 442 bestanden, 0 Fehler, 18 Dateien |
| Abschließende gezielte Motor- und Aufruferregression | 3.204 bestanden, 0 Fehler, 112 Dateien |
| Ergänzende Web-Verträge | 115 bestanden, 0 Fehler, 6 Dateien |
| Doku und öffentlicher Umfang | 53 bestanden, 0 Fehler, 3 Dateien |
| Exportwerkzeug gegen synthetische temporäre Repositories | 64 bestanden, 0 Fehler, 1 Datei |

Die Prüfungen des Test-Typsystems und Linters bestanden ebenfalls
(`bun run typecheck:tests`, `bun run check:lint`). Die konkrete Dateiauswahl
und Befehlsausgaben gehören zum technischen Prüfprotokoll der Änderung.
Diese gezielten Läufe sind kein vollständiger CI- oder Kandidatenexportnachweis.

`bun run check:schnell --base webui` wurde ausgeführt und brach mit Exit 2
ab: Für die Browserbilder und zwei Integrations-/Browserskripte fehlt eine
sichere automatische Testzuordnung. Das ist kein bestandener Check. Die
konkreten gezielten Tests und Browserläufe oben sind davon getrennte Nachweise;
der vollständige Check bleibt der CI vorbehalten.

Die vorhandene Browserprobe läuft ausschließlich gegen eine isolierte Demo auf
Port 3199. Schlüsselansicht: `bun run scripts/web-browser-check.ts --agy --screenshots`.
Ergebnis: 60 Browserprüfungen bestanden. Kontoansicht: derselbe Befehl zusätzlich mit `--account`, gegen eine mit
`WEB_DEV_AGY_ACCOUNT=1` gestartete Demo, 88 Browserprüfungen bestanden.
Jeweils 390/1280 Pixel und hell/dunkel;
keine echten Schlüssel, Kontingente oder Konten. Anschließend wird der Server
mit `pkill -f scripts/web-dev.ts` beendet. Die Bilder belegen Darstellung und
Bedienbarkeit; produktive Bereitschaft wird zusätzlich im Adaptervertrag getestet.

## Abgleich gemeinsamer Motorpfade

Explizite Codex-/OpenCode-Verzweigungen und Tabellen mit Motorschlüsseln wurden
erneut geprüft. Registrierung, Labels, Status, Auswahl, Buchung und
Werkzeugansichten führen agy. Zwei Verbindungen wurden ergänzt: Der Health-Text
unterscheidet lokale Bereitschaft von Anbieterbestätigung; eine ausdrückliche
erneute Prüfung kann eine Ausfallpause bei lokal bereitem apiKey aufheben,
ohne einen Modelllauf auszulösen. Budgetfehler sperren bereits die Bereitschaft.

Bewusst getrennt bleiben motorspezifische CLI-Argumente, Providerkataloge und
Anmeldeverfahren. Die allgemeine Auswahlliste gibt agy nicht pauschal frei;
konfigurierte Auswahl und Browseroptionen prüfen die Freigabe der aktuellen
Anmeldeart. Jobs, automatische Routinen und andere nicht freigegebene
Hintergrundpfade erhalten keine agy-Unterstützung. Der Hauptmotor bleibt unverändert.
