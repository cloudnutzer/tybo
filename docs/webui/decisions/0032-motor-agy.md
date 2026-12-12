# 0032 Motor agy: Gemini-Schlüssel oder ausdrücklich gewähltes Google-Konto

Datum: 28.11.2026. Status: angenommen, Nachtrag 1.12.2026. Entschieden von:
Maintainer (Aufnahme der Kontoanmeldung, Kontotyp und öffentlicher Umfang am
28.11.2026; Freigabe beider Anmeldearten am 1.12.2026; die übrigen offenen
Punkte nach den Empfehlungen des Plans), Umsetzungsdetails Plan-Session.

Die Proben, Binary-Auszüge und Codefundstellen liegen beim Maintainer und
nicht im Repo. Was der Bau davon braucht (Ereignisformate, Fehlerfälle,
Rechenproben), liegt maskiert unter `tests/fixtures/` im Repo.
Geprüft wurde die Google Antigravity CLI (Command Line Interface,
Kommandozeilenprogramm) in Version 1.5.18 unter macOS.

## Nachtrag 1.12.2026: Freigabe und neue Bedingungen

Google hat am 1.12.2026 Ziffer 6 der
[Antigravity-Bedingungen](https://antigravity.google/terms) und die
[FAQ](https://antigravity.google/docs/faq/) geändert (am selben Tag an beiden
Seiten gelesen). Erlaubt ist ausdrücklich, die unveränderte agy-Laufzeit über
ihre unterstützten Schnittstellen zu betreiben, darunter das kopflose `agy -p`
aus einem anderen Harness, auch als Werkzeug oder Subagent. Verboten bleiben
Anmelde-Tokens (OAuth) direkt in fremder Software, das Verändern oder Umgehen
der Laufzeit, agy als reines Modell-Proxy für eine fremde Agenten-Schleife oder
als Inferenz-Backend sowie das Teilen, Bündeln oder Weiterverkaufen eines
Abos. Ein Verstoß kann den Antigravity-Zugang sperren, mit Einspruchsweg, ohne
Folgen für das übrige Google-Konto. tybo startet das unveränderte `agy -p` und
lässt agy ganze Turns mit eigenem Werkzeugkreislauf bearbeiten; das ist der
erlaubte Weg.

Entscheidungen und Stand (Issue #930, M15-20):

- **Freigabe:** `AGY_RELEASE` ist `{ apiKey: true, account: true }`. Der
  Standardmotor bleibt Claude Code; agy läuft nur nach eigener Wahl
  (`/motor agy`, WebUI als Standard, Agent oder Ersatzstufe). `/motor agy` ist
  wählbar, sobald die Anmeldeart gültig ist.
- **Bindungsverfahren für `account` (Maintainer, 1.12.2026):** Die Anmeldung
  richtet der Nutzer selbst ein, im Terminal mit `agy` und im Browser. Das
  gilt als dokumentierte manuelle Bindung im Sinne des Abschnitts
  „Kontoidentität“ unten. `AGY_ACCOUNT_UNPROVEN` entfällt; der Kontostart ist
  ohne automatischen Identitätsnachweis offen. Eine erkannte Abweichung von
  `AGY_ACCOUNT_EMAIL` sperrt weiterhin.
- **Anmeldeprüfung:** `tybo pruefen` ruft im Kontomodus
  `agy --log-file <eigene Datei> models` auf, ohne Modell-Turn und nur mit
  `PATH` und `HOME`. Exit 0 heißt angemeldet, „Please sign in“ heißt nicht
  angemeldet, alles andere unklar. Die Adresse stammt, falls vorhanden, aus
  der eigenen Protokolldatei dieses Aufrufs, wird nur maskiert angezeigt und
  danach gelöscht. tybo liest keine Tokens und nicht den Speicher von agy.
  Ob agy die Adresse nach einer Anmeldung tatsächlich protokolliert, ist erst
  nach der ersten echten Anmeldung belegt.
- **Fehlende Anmeldung im Lauf:** `agy -p` endet nach der Probe ohne Browser
  mit Exit 1 und „authentication required“. tybo meldet
  „agy nicht angemeldet: im Terminal `agy` starten und im Browser anmelden.“
  (`not_signed_in`) und lässt die nächste Stufe antworten.
- **Rückfall:** Mit Ersatzstufen gilt die Wechselregel aus 0027. Ohne
  Ersatzstufen springt Claude Code jetzt bei allen agy-Fehlern ein, nicht nur
  bei fehlender Anmeldung oder Installation, sondern auch bei Kontingent,
  Drosselung, Dienstfehler und Sperre, höchstens einmal je Turn. Stop,
  Zeitlimit und Kostenabbruch lösen weiterhin keinen Ersatzlauf aus, damit
  ausgeführte Werkzeuge nicht wiederholt werden.
- **Erststart-Hinweis:** angeschlossen. Nach der ersten Antwort von agy im
  Kontomodus erscheint der Hinweis einmal je Kontobindung und Hinweisfassung
  (`2026-12-01-v2`), über Neustarts hinweg. Der Text nennt die neuen
  Bedingungen: nur für den eigenen tybo, Abo nicht teilen, Sperre nur des
  Antigravity-Zugangs. Setup-Bestätigung und „agy Konto-Hinweis“ im
  Prüfbericht nutzen dieselbe Fassung.
- **Versionen:** freigegeben sind 1.5.18, 1.5.20 und 1.5.21 unter macOS, auch für
  den Kontomodus mit Versionsprobe. 1.5.20 wurde am 1.12.2026 lesend geprüft
  ([Probe](../agy-probe-2026-12-01.md)): Hilfe mit allen genutzten Optionen,
  Fehlerformat bei ungültigem Schlüssel wie P14, ohne Anmeldung Exit 1 ohne
  Browser, unbekannte Session neu als `error: conversation "<id>" not found`
  mit `result` ohne `init`, was tybo als verlorene Session ohne Werkzeuglauf
  wertet. 1.5.19 bleibt ungeprüft und gesperrt. Während dieser Probe hat sich
  agy beim Start selbst auf 1.5.21 aktualisiert; „kein automatisches
  agy-Update“ galt also nur für tybo, nicht für agy. Seitdem startet tybo
  jeden agy-Aufruf (Version, Anmeldeprüfung, Turn, Messung) mit
  `AGY_CLI_DISABLE_AUTO_UPDATE=1`. 1.5.21 lieferte in denselben vier Proben
  dieselben Formate und ist ebenfalls freigegeben. Ein Update, das der Nutzer
  selbst auslöst (etwa beim Anmelden im Terminal), kann agy trotzdem auf einen
  ungeprüften Stand bringen; dann meldet tybo die Version und antwortet mit
  dem nächsten Motor.
  Nachtrag 5.12.2026 (M16-01): Ein Start ohne Sperre hob agy am 4.12.2026
  auf 1.5.24. Dieselben vier Proben lieferten dieselben Formate
  ([Probe](../agy-probe-2026-12-01.md#nachtrag-1524-vom-5122026)); 1.5.24 ist
  freigegeben, 1.5.22 und 1.5.23 bleiben ungeprüft und gesperrt.
  Nachtrag 5.12.2026, später am Tag: agy hob sich erneut selbst, auf 1.5.25.
  Dieselben vier Proben und der echte Prüferlauf lieferten dieselben Formate
  ([Probe](../agy-probe-2026-12-01.md#nachtrag-1525-vom-5122026)); 1.5.25 ist
  freigegeben.
  Nachtrag 9.12.2026 (Issue #1058): Die Sperre war wirkungslos. agy erkennt
  `AGY_CLI_DISABLE_AUTO_UPDATE` nur mit dem Wert `true`, tybo setzte `1`.
  So hob sich agy am 8.12. auf 1.5.26 und am 9.12. auf 1.5.27, jeweils bei
  der Kontingentmessung nach einem Neustart des Bots. tybo setzt seitdem
  `true`. 1.5.27 hat dieselben vier Proben und den echten Prüfer- und
  Eskalationslauf bestanden
  ([Probe](../agy-probe-2026-12-01.md#nachtrag-1527-vom-9122026-update-sperre))
  und ist freigegeben; 1.5.26 bleibt ungeprüft und gesperrt.
- **Kontokatalog:** dieselben Modellnamen und Effort-Stufen wie beim
  Schlüssel, ohne Preisgrenze. Ob das Abo das gewählte Modell enthält, zeigt
  „agy Modell im Konto“ im Prüfbericht nach der Anmeldung.
- **Nebenaufgaben:** agy dient nur als Motor für ganze Turns. Richter von
  `/goal`, Destillat-Modell, offene Fäden, Zusammenfassungen und andere
  Nebenaufgaben über `src/lib/aux-model.ts` wählen nie agy; das sichert
  `tests/agy-freischaltung.test.ts`.
- **Offen nach der ersten Anmeldung:** echter Kontolauf, Ausgabe von
  `agy models` und Adresserkennung, Kontokatalog, `/usage`-Messung, Verhalten
  von `agy models` in einem Terminal mit Steuerterminal und der Pilot. Siehe
  [Abnahme](../agy-abnahme.md).

## Gebauter Stand am 29.11.2026 (überholt am 1.12.2026)

Überholt (1.12.2026): Die Sperre bis M15-20 und die Grenze bei
`AGY_ACCOUNT_UNPROVEN` gelten nicht mehr, siehe Nachtrag oben.

Die Entscheidung beschreibt das Ziel, keine produktive Abnahme. Beide
Anmeldearten sind gesperrt bis M15-20 (`AGY_RELEASE`: `apiKey: false`,
`account: false`); agy ist noch nicht auswählbar. Der Produktivadapter ist in
der Standard-Laufzeit eingesetzt; direkte und indirekte Starts prüfen
macOS/1.5.18, Anmeldung, Freigabe, Modell/Effort, Vollzugriff und Budget.
Der Prüfbericht zeigt getrennt Bestand und gesperrte Startbereitschaft.
Kosten-, Session- und Stop-Verträge unten gelten für den Betrieb nach einer
gesonderten Freigabe; die vorhandenen Tests nutzen kontrollierte Ersatzprozesse.

Die [Abnahme](../agy-abnahme.md) unterscheidet automatische Verträge,
historische maskierte CLI-Proben und den noch offenen Pilot. M15-20 umfasst
Auftrag A: Produktivadapter, Bereitschaft, Regression und Freigabe nur apiKey.
Der abschließende Freigabe-Commit setzt ausschließlich `apiKey` auf `true`,
erst nach dokumentierter technischer Abnahme durch den Maintainer und einer
ausdrücklich beauftragten begrenzten Live-Probe mit diesem Adapter. Vollständige
CI und Kandidatenexport müssen auch für diesen endgültigen Commit bestehen.
Bis dahin ändern kontrollierte Testfreigaben die Produktwerte nicht.

Auftrag B ist der getrennte siebentägige apiKey-Pilot mit ausdrücklicher
Pilotfreigabe und manueller Betriebsentscheidung. Auftrag C umfasst erst nach
gesonderter Entscheidung zum Identitätsverfahren Kontobindung, tatsächlichen
Erststart-Hinweis, account-Abnahme und einen eigenen Pilot. Beide bleiben offen.
Die Übernahme von A startet keinen Pilot und ändert keinen Hauptmotor.

Der Kontoweg endet ohne freigegebenes Bindungsverfahren bei
`AGY_ACCOUNT_UNPROVEN`, sofern nicht schon ein anderer Zugangsfehler vorliegt.
„Kontoidentität nicht automatisch geprüft“ bleibt auch bei manueller
Sichtprüfung richtig. Abo-Kontingente sind nicht prüfbar; `/usage`-Messung
und `scoped:`-Fenster sind die Vorgabe, noch kein sichtbarer Abo-Stand.
Setup-Bestätigung und Konto-Hinweis je Prüfbericht sind gebaut. Der
Erststart-Hinweis ist noch nicht angeschlossen; die Sperrmeldung mit
Quellenlinks aus dem Motorwechsel ist kein Ersatz dafür.

M15-13 bis M15-17 liefern Bestandsanzeige, Auswahlgrenzen, Setup und
Oberfläche. Die Werkzeugrechte bleiben auf `full` begrenzt. Der Browser
erlaubt nach Freigabe nur Modell/Effort, keine neuen Budget-, Rechte- oder
MCP-Felder (Model Context Protocol, Anbindung fremder Werkzeuge).
Ein echter agy-Sperrcode ist unbekannt: `account_blocked` stammt
bisher ausschließlich aus einem synthetischen Testvertrag. 403 und
`PERMISSION_DENIED` werden als verweigerter Zugriff behandelt, ohne
behauptete Kontosperre.

## Beschlossener Umfang

- Anlass: Ein fünfter Motor mit vollem Werkzeugumfang und eigener
  Abrechnung macht tybo unabhängiger von den Limits der bisherigen Motoren.
  agy ist die Command Line Interface (CLI), also das Kommandozeilenprogramm,
  von Google Antigravity. In den Proben funktionierten Antworten,
  Fortschrittsereignisse, Werkzeugaufrufe, fortgesetzte Gespräche und ein
  eigener Gemini-Schlüssel. Diese Entscheidung baut auf 0018 (Motor-
  Schnittstelle) und 0027 (Motorwechsel und Werkzeug-Gleichstand) auf.
- Motor: `agy` wird die fünfte Umsetzung der Motor-Schnittstelle. Ein
  Prozess je Turn, Prompt über die Standardeingabe, Ereignisstrom als
  NDJSON (Newline Delimited JSON, ein Datenobjekt je Zeile; JSON bedeutet
  JavaScript Object Notation) mit `init`, `step_update` und `result`
  ([Headless-Betrieb](https://antigravity.google/docs/cli/headless/),
  [CLI-Referenz](https://antigravity.google/docs/cli/reference/)). Der
  globale Standardmotor bleibt bei der Einführung unverändert.
- Anmeldearten: Die neue tybo-Variable `AGY_AUTH` wählt `apiKey` oder
  `account`.
  - `apiKey` ist Standard und Empfehlung. Ohne Wert gilt `apiKey`, aber nur
    bei vorhandenem, nicht leerem und nicht als Platzhalter erkanntem
    `GEMINI_API_KEY`; sonst startet agy nicht.
  - `account` gilt nur ausdrücklich per `AGY_AUTH=account` und wird nie
    abgeleitet.
  - Ein unbekannter Wert verhindert den Start, ohne den Wert zu
    protokollieren. Anders als das tolerante Vorbild `CLAUDE_AUTH` darf ein
    Tippfehler keine Abrechnungsart auswählen.
  - In keiner Richtung gibt es einen stillen Wechsel: Ein fehlender oder
    abgewiesener Schlüssel ist ein Anmeldefehler und nie ein Anlass für die
    Kontoanmeldung, eine fehlende Kontoanmeldung nie ein Anlass für den
    Schlüssel.
- `apiKey` erzwingt nach allen übrigen Einstellungen
  `modelProvider: "gemini"` und gibt nur den Modellschlüssel in der
  gefilterten Prozessumgebung weiter. Nur Schlüssel plus dieser Anbieter
  wählen laut [Installationsdoku](https://antigravity.google/docs/install/#using-a-gemini-api-key)
  den direkten Gemini-Pfad; ein Schlüssel allein tut das nicht. API heißt
  Application Programming Interface, hier die Programmierschnittstelle von
  Gemini mit Abrechnung nach Verbrauch.
- `account` erzwingt `modelProvider: ""`, den laut
  [Settings](https://antigravity.google/docs/settings/) leeren Standardwert,
  setzt `useG1Credits: false` und entfernt `GEMINI_API_KEY`, auch bei
  allgemeinen Umgebungsfreigaben oder Werkzeugreferenzen. Dass diese
  Laufwerte eine global gespeicherte Schlüsselkonfiguration wirksam
  überschreiben, ist im Bau nachzuweisen; sonst startet der Lauf nicht.
  Fehlende oder falsche Kontoanmeldung ist ein Fehler, kein Anlass für einen
  automatischen Login.
- Beide Modi entfernen alternative Anmelde- und Endpunktumschalter (etwa
  `AGY_ADC_AUTH`, `GOOGLE_GEMINI_BASE_URL`). tybo liest und erneuert keine
  Anmelde-Tokens, öffnet keinen Browser-Login und schreibt keine globalen
  agy-Einstellungen; die Regel aus 0027 gegen das Lesen von Motor-Tokens
  gilt unverändert. Die beim Start aufgelöste Anmeldeart gilt für den
  ganzen Lauf und seine Buchung. Ein Wechsel der Anmeldeart oder
  Kontobindung verwirft Bereitschaft, Modellkatalog, Messwerte und
  Session-Zuordnung; laufende Aufrufe behalten ihre ursprüngliche
  Zuordnung.
- Konto: Vorgesehen ist ein persönliches Google-Konto
  mit Google AI Pro oder Ultra. Konkrete Adresse und persönliche
  Risikoübernahme bleiben privat. Ein Workspace-Konto scheidet
  aus: Workspace mit Gemini-Funktionen enthält laut
  [Google](https://antigravity.google/docs/workspace/) kein
  Antigravity-Abo, und Pro und Ultra setzen ein persönliches Konto voraus.
  Gemini Enterprise ist ein eigener Zugang mit eigenem Vertrag
  ([Enterprise](https://antigravity.google/docs/enterprise/)) und nicht Teil
  dieser Entscheidung. Dort gibt es Lizenzplätze mit Kontingenten und
  Mehrverbrauch sowie verbrauchsabhängige Varianten; eine geschäftliche
  Anmeldung belegt keine reine Abo-Abrechnung. Die Einleitung der
  [Bedingungen](https://antigravity.google/terms) verweist für die dort
  genannten Unternehmenszugänge auf den Administratorvertrag.
- Risiko, Überholt (1.12.2026), siehe Nachtrag: Die [FAQ](https://antigravity.google/docs/faq/) nannte das
  Einbetten von agy in fremde Anwendungen unter Verbraucher-Abos bis
  30.11.2026 nicht unterstützt. Ziffer 6 der
  [Antigravity-Bedingungen](https://antigravity.google/terms) bezeichnete
  den Zugriff durch fremde Software als Vertragsbruch und nannte die
  mögliche Sperre von Antigravity- und/oder Gemini-CLI-Konten. Die
  öffentliche Entscheidung des Maintainers umfasst beide Modi; die
  persönliche Risikoübernahme bleibt privat. Ob dieser Wrapper zulässig
  ist, bleibt ungeklärt. Das ist keine Freigabe durch Google, keine Produktzusage an andere Nutzer und
  keine Aussage, dass zwingend alle Google-Dienste gesperrt würden.
- Öffentlicher Umfang (Maintainer, 28.11.2026): Beide Modi kommen in den
  öffentlichen Code. `apiKey` bleibt Standard und Empfehlung. Überholt
  (1.12.2026), siehe Nachtrag: Die Warntexte stehen seit 1.12.2026 in Fassung 2
  nach den neuen Bedingungen, und der Erststart-Hinweis ist angeschlossen.
  Bis dahin galt: `account`
  verlangt im Setup eine bestätigte Warnung zu Vertragsbruch und
  Sperrrisiko mit Links auf FAQ und Bedingungen. Vorgesehen ist die Warnung
  außerdem einmal beim ersten Konto-Start (je lokaler Kontobindung und
  Hinweisfassung, auch über Neustarts und parallele Starts hinweg), genau
  einmal je `tybo pruefen`-Bericht und in der Doku. Die Erststart-Anzeige
  ist vor der Freigabe in M15-20 noch anzuschließen. Chat-Nachrichten und
  Hintergrundmessungen wiederholen sie nicht. Eine Exportvariante, die
  `account` aus dem öffentlichen Stand herausnimmt, gibt es deshalb nicht.
- Kontoidentität: agy hält Anmeldungen im System-Schlüsselbund
  ([Installationsdoku](https://antigravity.google/docs/install/), Abschnitt
  „Local silent keyring sign-in“); im Binary ist zusätzlich ein Rückfall auf
  Dateispeicherung erkennbar, ein Pfad ist nicht belegt. Die
  [Statuszeile](https://antigravity.google/docs/cli/statusline/) zeigt
  `email` und optional `plan_tier` ohne Modellantwort. Ein garantiert
  anmeldungsfreier Identitätsbefehl für den kopflosen Betrieb ist bisher
  nicht nachgewiesen. `AGY_ACCOUNT` wählt laut Binary Werkzeugkonten
  (etwa GitHub), nicht das Google-Konto des Modells.
  - Neu ist der lokale Sollwert `AGY_ACCOUNT_EMAIL`. tybo vergleicht ihn
    nur und wählt damit kein Konto. Ohne verlässlichen Istwert meldet tybo
    „Kontoidentität nicht automatisch geprüft“, nie eine Übereinstimmung.
  - Empfehlung für den Pilot: eigener Betriebssystembenutzer mit eigenem
    Schlüsselbund, nur dieses Konto, Adresse und Abo sichtbar abgleichen.
    Das ist eine betriebliche Absicherung, kein technischer
    Identitätsbeweis. Ein anderer `~/.gemini`-Ordner allein trennt den
    Schlüsselbund nicht. Ein Community-Plugin für einen anderen Agenten
    startet agy je Lauf in einem privaten temporären Home-Ordner mit
    verlinkter Anmeldung; der Bau vergleicht diesen Ansatz mit dem eigenen
    Betriebssystembenutzer.
  - Unbeaufsichtigter Betrieb mit `account` braucht entweder den
    nachgewiesenen Vergleich vor dem Modellstart oder eine gesonderte
    Entscheidung des Maintainers für die dokumentierte manuelle Bindung.
    Bis dahin bleibt die Konto-Freigabe offen; der Schlüsselweg ist davon
    getrennt abnehmbar.
- Ausblick (Quellenabgleich 29.11.2026): Die in der Planung genannte
  Ankündigung für den 2.12.2026 ließ sich in den offiziellen Quellen nicht
  bestätigen. Sie ist keine Zusage und kein Freigabetermin. Maßgeblich
  bleiben [FAQ](https://antigravity.google/docs/faq/) und
  [Bedingungen](https://antigravity.google/terms).
- Modell: Startmodell Gemini 4 Neon mit Effort `medium`, ausdrücklich
  gesetzt. Modellkatalog und zulässige Effort-Stufen werden je Anmeldeart
  getrennt geführt; laut [Settings](https://antigravity.google/docs/settings/)
  (customModelsConfig) unterscheiden sich Schlüssel- und Kontokatalog. Ein
  nicht verfügbares Modell wird vor dem Start abgelehnt statt still durch
  agys Standardmodell ersetzt. Weitere Gemini-Modelle erst mit eigenen
  Preisen und Vertragstests.
- Motorvertrag: Chat, Werkzeuge, Merk-Tags, `/stop`, Sessions und die
  Kanäle Telegram, Browser und Terminal behalten den allgemeinen Vertrag
  aus 0018. Erfolg heißt Exit 0, vollständiges `result` und nicht leerer
  Text; leere Erfolge und Fehler nach Teiltext sind Fehler. Sessions laufen
  nur mit konkreter Kennung (`--conversation`), nie mit `--continue`, und
  gehören zusätzlich zu Anmeldeart und Kontobindung. Stop, Zeitlimit und
  Kostenabbruch nach dem Start beenden den ganzen Prozessbaum und lösen
  keinen Ersatzlauf aus.
- Rolle im Motorwechsel: zuerst ein Pilotgespräch und agy als letzte
  freigegebene Ersatzstufe in `engine.backups`; nach sieben Tagen bewertet
  der Maintainer Antworten, Abbrüche, Werkzeuglücken und Kosten bzw.
  Kontingentverbrauch und entscheidet über eine Rolle als Hauptmotor. Die
  Liste der zulässigen Ersatzmotoren aus 0027 erweitert sich damit um
  `agy`. Die Anmeldeart ist keine eigene Stufe und wird nie je Agent oder
  Stufe automatisch gewechselt; es gibt keine Konto-Rotation.
- Kosten nur bei `apiKey`: tybo berechnet Neon-Kosten aus den neuen
  Modellschritten des Laufs (bei Resume meldet `result` kumuliert) zu den
  Listenpreisen aus Googles
  [Ankündigung](https://blog.google/innovation-and-ai/models-and-research/gemini-models/introducing-gemini-4-neon/)
  (am 28.11.2026: 3 US-Dollar je Million Eingabe-Tokens, 0,15 Dollar
  Cache-Eingabe, 15 Dollar Ausgabe). Das ist eine Listenpreis-Schätzung,
  keine Rechnung von Google; Kosten externer Werkzeuge und Dienste sind
  davon getrennt. Für Hydrogen, Carbon und Argon gibt es keine Preisfreigabe.
  Die Budgetgrenzen stehen in `engine.agy.budget.dailyUsd` und
  `engine.agy.budget.runUsd` in `config/settings.json`. Vor jedem Start reserviert tybo
  atomar Budget und bucht auch Fehlversuche. Vorgaben: 5 US-Dollar je Tag
  und 0,50 US-Dollar je Lauf für agy, zusätzlich das globale
  `DAILY_API_BUDGET` je UTC-Tag (Coordinated Universal Time, koordinierte
  Weltzeit), Ablage über `BUDGET_DB_PATH`, sonst `data/api-budget.sqlite`.
  Empfehlung für den Betrieb mit agy: das globale
  Tagesbudget auf 8 US-Dollar anheben, weil der Standard von 5 Dollar sonst
  mit den agy-Läufen zusammenfällt; tybo ändert den Wert nicht selbst. Im
  eigenen Projekt bei Google AI Studio empfiehlt sich ein monatliches
  Projektlimit von 150 Dollar; es greift laut
  [Google](https://aistudio.google.com/docs/billing#project-spend-caps) mit
  rund zehn Minuten Verzögerung. Der Betrag ist eine eigene Empfehlung,
  kein Anbieterstandard; lange Agentenläufe können Mehrkosten verursachen.
  Nach einem Kostenabbruch gibt es keinen Ersatzlauf.
- Kontingente nur bei `account`: Für ein persönliches Pro- oder Ultra-Abo
  gibt es keine Tokenrechnung. Tokens bleiben Messwerte, `costUsd` bleibt
  leer mit Kennzeichnung `subscription`, Dollarbudgets und
  `DAILY_API_BUDGET` gelten für diesen Lauf nicht; bezahlte Ersatzmotoren
  behalten ihre eigenen Budgets. Messquelle ist `/usage` (Alias `/quota`)
  als reiner Messlauf ohne Modell-Turn, `/credits` eine getrennte
  Guthabenanzeige ([Usage](https://antigravity.google/docs/cli/commands/usage/),
  [Credits](https://antigravity.google/docs/cli/credits/)). Das Abo kennt
  Modellgruppen mit eigenem Wochen- und Fünfstundenfenster; dafür bekommt
  die Ablage aus 0027 eine neue Fensterkennung `scoped:<gruppe>:<minuten>`,
  damit mehrere Fünfstundenfenster nicht in `session` zusammenfallen.
  Zusatzguthaben (AI Credits) bleiben pro Lauf mit `useG1Credits: false`
  aus; 0 Credits bei verfügbarem Abo-Kontingent sind kein Limit. Kein automatischer Kauf.
- Kontosperre: Eine belegte Sperre ist ein dauerhafter Zugangsfehler der
  Kontobindung, kein Quotenfenster. tybo meldet den Grund einmal, macht agy
  für diese Bindung unbereit und lässt die Ersatzkette im selben Turn
  weiterlaufen. Keine Wiederholung auf demselben Konto, keine automatischen
  Nachmessungen während der Sperre. Ablaufende M14-Pausen, „Automatik aus“
  und eine erfolglose Prüfung heben sie nicht auf; das tut nur eine bewusste
  Prüfung mit positivem Zugangsnachweis oder eine neu eingerichtete
  Bindung. Ein HTTP-Status 403 allein beweist keine Sperre.
- Werkzeug-Gleichstand nach 0027: freigegebene lokale MCP-Server (Model
  Context Protocol, die Anbindung fremder Werkzeuge) je Lauf über einen
  privaten Zusatzordner mit `.agents/mcp_config.json` und `--add-dir`
  ([MCP](https://antigravity.google/docs/mcp/)), Regeln aus `AGENTS.md`
  und `GEMINI.md` ([Regeln](https://antigravity.google/docs/rules/)),
  maskierte Notizen und geprüfte Skills
  ([Skills](https://antigravity.google/docs/skills/)). Geheimnisse stehen
  nie in Konfigurationsdateien. Entfernte Server mit ungeklärter
  Geheimnisübergabe fehlen sichtbar mit Grund. Die Kontoanmeldung gibt
  keine Konto-Konnektoren, Plugins oder fremden Hooks frei. Der Pilot läuft
  bewusst mit „Voller Zugriff“; eingeschränkte Rechte brauchen einen
  eigenen Nachweis ([Berechtigungen](https://antigravity.google/docs/permissions/),
  [Sandbox](https://antigravity.google/docs/sandbox/)).
- Nebenpfade: Destillat, `/routine` und Rückfragen, die schon am Motor des
  Gesprächs hängen, übernehmen Anmeldeart und Kosten- bzw. Kontingentregel
  des Laufs.
- Nicht umgestellt: automatische Routinen, Check-in, Morgenbriefing,
  Hintergrund-Jobs und die Bau-Pipeline. Jobs mit `--engine agy` brauchen
  einen eigenen Job-Vertrag (Stop, Wiederanlauf, Rückfragen, Kosten) und
  sind nicht Teil von M15. Für die Pipeline müssten Worker und Prüfer
  nachweislich aus verschiedenen Modellfamilien kommen.
- Plattform: zuerst der geprüfte CLI-Stand 1.5.18 unter macOS; Linux und
  Windows erst nach eigenem Nachweis. Kein automatisches agy-Update. Ein
  Versionswechsel verlangt neue Start-, Stream-, Abbruch- und
  Anmeldetests.
- Einführung: erst Startvertrag und Identitätsgrenze, dann Messwerte,
  Kosten und Werkzeuge, danach Setup und Auswahl. Die Auswahl wird je
  Anmeldeart erst nach der Abnahme (M15-20) freigeschaltet; ein
  abgenommener Schlüsselmodus kann vor dem Kontomodus eingeführt werden.
- Rücknahme: agy aus Standard, Agenten und Ersatzstufen entfernen und
  laufende Arbeit über den Stop-Pfad beenden. Keine Google-Anmeldung löschen
  oder wechseln. Alte Sessions werden bei anderer Anmeldeart nicht
  wiederverwendet; der Verlauf bleibt nach den Übergaberegeln aus 0027.
- Bewusst nicht gebaut: automatischer Login, Lesen oder Erneuern von
  Anmelde-Tokens, undokumentierte Google-Endpunkte, Konto-Rotation,
  stiller Wechsel zwischen Schlüssel und Konto, Kauf von AI Credits,
  Dollarprognose aus Abo-Prozenten, globale agy-Konfiguration durch tybo.
