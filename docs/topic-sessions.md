# Sessions pro Topic

Mit `SESSION_MODE=resume` führt tybo Gespräche pro Telegram-Topic,
Direktchat oder Web-Gespräch als fortlaufende Session des gewählten Motors:
Claude Code, Codex, OpenCode, API und seit der Freigabe am 1.12.2026 auch
agy. Der Code verweist auf die Abschnitte `F-1` bis `F-6`;
die CLI-Beispiele (Command Line Interface, Kommandozeilenprogramm) unten
zeigen den Weg über Claude Code.

Einschalten: `tybo setup modelle` fragt „Fortlaufende Gespräche je Topic?“
mit Vorschlag Ja und schreibt nach Bestätigung `SESSION_MODE=resume` in
die `.env`. Nein schreibt `SESSION_MODE=off`. Bei einer frischen Einrichtung
den optionalen Schritt bei „Jetzt einrichten? [J/n]“ mit Enter annehmen;
wer ihn überspringt, bleibt ohne Wert bei aus. Bestehende Installationen
ohne Wert ändern sich durch Status, Gesamtprüfung oder `tybo pruefen` nicht.
Beim erneuten Durchlauf ohne bisherigen Wert gilt ebenfalls Vorschlag Ja;
erst das bestätigte Speichern schaltet ein. Vorhandene Werte bleiben bei
leerer Eingabe erhalten.

Ohne Wert und mit `off` baut tybo den Kontext bei jeder Nachricht neu auf
(klassischer Pfad, siehe F-6). Andere Werte zählen ebenfalls als aus und
erzeugen einmal je Bot-Prozess eine Warnung ohne den Wert im Log. Leer und
`off` warnen nicht. Leerraum am Rand und Groß-/Kleinschreibung werden
ignoriert. `tybo pruefen` nutzt dieselbe Auswertung, liest dafür die
Projekt-`.env` und zeigt an (bestanden), aus (übersprungen) oder bei einem
unbekannten Wert eine Warnung. Die Zeile nennt ausdrücklich den Stand aus
der Datei: Änderungen gelten erst nach einem Neustart des Bots. Weder der
Modellschritt noch der Prüfbericht starten den Bot neu.

Session-Rückblicke und `/routine` brauchen den eingeschalteten Session-Modus.
Das Merk-Tor für fremde Inhalte gilt dagegen mit und ohne diesen Modus
(R1-01): Ein Folge-Turn bleibt nach fremden Inhalten beim Vorschlag, auch
nach Motorwechsel. Die Inaktivitätsgrenze ist standardmäßig 18 Stunden.

---

## Grundidee: Session statt Prompt-Neubau

Ohne Sessions geht jede Nachricht als vollständiger Prompt an Claude:
System-Prompt, Profil, Kern (`/kern`), Memory, Verlauf, Suchtreffer und die Nachricht selbst,
mehrere tausend Tokens, auch für ein „Hallo".

Mit Sessions gilt:

- **Erste Nachricht einer Session:** voller Kontext-Prompt (F-3). Die
  Session-ID aus der Antwort der CLI wird am Session-Schlüssel gespeichert.
- **Codex:** Nur der volle Prompt enthält zusätzlich die lesende Übersicht
  der Claude-Code-Notizen, auch nach Motorwechsel oder Neuversuch ohne Session;
  ohne Session-Modus bei jeder Nachricht ([Kontext und Abschalten](erweiterungen.md#was-codex-an-kontext-bekommt)).
- **Folgenachrichten:** `claude -p --resume <sessionId>` mit einem schlanken
  Prompt: aktuelle Zeit, neue Suchtreffer, Memory-Änderungen seit
  Session-Start, passende Fakten und Wissenseinträge sowie die Nachricht (`buildResumePrompt()` in
  `src/lib/prompt-builder.ts`). Die Suche schließt die Zeilen-IDs der letzten
  zehn Nachrichten des eigenen Topics einschließlich der gerade gespeicherten
  Frage aus. Das gilt auch ohne Abschnitt „RECENT CONVERSATION“; ältere
  Beiträge derselben Session können weiterhin als Treffer erscheinen.
  Gesucht wird nur mit dem Nutzertext ohne Medien-Vorspann (F-3); ohne
  Nutzertext entfallen die Suchtreffer, passenden Fakten und Wissenseinträge. Die
  Memory-Änderungen seit Session-Start bleiben erhalten.
- **Kern:** steht nur im vollen Prompt. Eine Änderung mit `/kern` greift ab
  der nächsten frischen Session ohne Neustart, `/new` erzwingt das sofort. Die
  laufende Session behält ihren Stand.
- **Fakten bei Folgenachrichten:** höchstens fünf passende Fakten, die die
  Session noch nicht kennt. Sie kommen aus demselben Suchvektor wie die Treffer
  in den Nachrichten (`search-memory`), ohne weiteren Aufruf beim Anbieter; ohne
  Vektor oder ohne Treffer aus einer Textsuche, die mindestens zwei gemeinsame
  Wörter verlangt. Was die Session kennt, steht in `data/sessions.json` unter
  `shownFactIds`: der erste Prompt, die Merk-Einträge und die Fakten der
  Folgenachrichten, verbucht erst nach einem gelungenen Lauf. Eine neue Session
  (`/new`, verlorene Session, anderer Motor oder anderes Modell) beginnt neu.
- **Wissen bei Folgenachrichten:** höchstens zwei nach Bedeutung passende
  Einträge, die die Session noch nicht kennt, unter `RELEVANT KNOWLEDGE`.
  Dafür gilt eine eigene Schwelle von 0,5, ohne Vorrang-Kategorien und ohne
  Textrückfall ([Entscheidung 0031](webui/decisions/0031-wissensbasis-bei-folgenachrichten.md)).
  Ein zusätzlicher Embedding-Aufruf und eine Wissens-RPC je nichtleerer
  Folgenachricht laufen parallel zur Nachrichten- und Faktensuche. Ohne
  Suchvektor, Treffer oder bei einer Störung fehlt nur der Abschnitt.
  `shownKnowledgeIds` in `data/sessions.json` enthält auch die IDs aus dem
  ersten Prompt; gespeichert wird nach erfolgreichem Lauf. Bei Abbruch oder
  Zeitlimit kommen keine neuen IDs dazu. Ohne Angabe, etwa bei Rückfragen
  oder Routinen, bleibt der Stand derselben Session erhalten. Alte Sessions
  ohne Liste können einen Eintrag einmal doppelt sehen. Ein in der Session
  per `[KNOWLEDGE:]` angelegter Eintrag wird erst beim späteren Abruf gemerkt;
  Änderungen mit derselben ID erscheinen nicht erneut.
- **Verdichtung:** übernimmt die CLI selbst (Auto-Compact). Prompt Caching
  greift über die ganze Session.

Daraus folgt die Topic-Isolation: eine Claude-Session pro Session-Schlüssel.
Das Research-Topic hat seine Session, General seine eigene.

## agy: Session-Bindung und Stop

agy ist seit der Freigabe am 1.12.2026 mit `/motor agy` oder in der WebUI
wählbar. Die folgenden Verträge sind mit dem Produktivadapter und
Ersatzprozessen getestet; ein echter Kontolauf steht noch aus und folgt nach
der ersten Anmeldung. Einrichtung und Anmeldearten:
[agy: Anmeldung und Grenzen](einrichtung.md#agy-anmeldung-und-grenzen).

Der Adapter rahmt den Auftrag zentral als JSON-Nutzernachricht auf stdin;
Chat und Nebenpfade übergeben Klartext. Weder Prompt noch Schlüssel stehen
in den Prozessargumenten. Erfolg verlangt Exit 0, ein vollständiges
erfolgreiches `result` und nicht leeren Text. Ein erzwungen beendeter Nachlauf
mit anderem Exitcode zählt als Abbruch. Die [Abnahme](webui/agy-abnahme.md)
trennt diesen getesteten Vertrag von einem echten Schlüssel- oder Kontostart.

Mit `SESSION_MODE=resume` gehört eine agy-Session zu Gespräch, Agent und
Modell sowie zu einer zusätzlichen Hash-Bindung (einer kryptografischen
Prüfsumme). `agySessionBinding` berücksichtigt die Anmeldeart, die
normalisierte Solladresse `AGY_ACCOUNT_EMAIL`, die Benutzerkennung (`uid`)
des Betriebssystems, `HOME`, den Schlüssel selbst und den Arbeitsordner.
Ein neuer `GEMINI_API_KEY` im Schlüsselmodus, ein anderes `HOME` oder ein
anderer Arbeitsordner verwerfen deshalb die bisherige Session-Zuordnung.
Die Kennung enthält weder Schlüssel noch Adresse im Klartext. Ein laufender
Aufruf behält seine beim Start erfasste Zuordnung samt Abrechnung.

Fortgesetzt wird nur mit einer konkreten Kennung über `--conversation`, nie
mit `--continue`. `/new`, ein Motor- oder Modellwechsel beginnen neu. Auch
Rückfragen, Session-Rückblick und `/routine` müssen dieselbe Bindung tragen.
Ein Wechsel gibt keine alte agy-Session an einen anderen Zugang weiter.
Der Gesprächsverlauf bleibt für die begrenzte Übergabe an einen anderen
Motor erhalten. Ein ausdrücklich gemeldeter Verlust einer Session darf
nur vor Werkzeugwirkungen einen Neuversuch ohne Session auslösen; nach
Werkzeugwirkungen erhält eine Ersatzstufe den Stand mit der Bitte, ihn vor
einer Wiederholung zu prüfen. Das verhindert doppelte Wirkungen nicht sicher.

`/stop` und der Stopp-Knopf beenden den ganzen Prozessbaum samt gestarteten
Werkzeugen. Dasselbe gilt bei Zeitlimit und Kostenabbruch nach dem Start;
sie lösen keinen Ersatzlauf aus. Eine abgebrochene Antwort schreibt keinen
erfolgreichen Session-Fortschritt fort. Die Reservierung eines begonnenen
Schlüssellaufs bleibt bei unvollständigen Kostendaten bestehen. Der
Werkzeugverlauf kann bereits ausgeführte Wirkungen nennen; Stop macht sie
nicht rückgängig. Eine leere Antwort trotz erfolgreichem Prozessende zählt
als Fehler, nicht als Beleg für einen behobenen agy-Fehler.

## F-1: Session-Manager

Session-Schlüssel (`sessionKeyFor()` in `src/lib/supabase.ts`):

```
topic:{chatId}:{topicId}    Forum-Topic
group:{chatId}              Gruppe ohne Topics
dm:{chatId}                 Direktchat
web:{id}                    Web-Gespräch (WebUI)
```

`src/lib/session-manager.ts` speichert die Sessions je Schlüssel und Agent
(`{sessionKey}:{agentName}`) in `data/sessions.json`, jeweils mit Motor
(`engine`, Entscheidung 0018) und Session-ID des Motors (`engineSessionId`).
Einträge aus der Zeit davor (`claudeSessionId`, ohne `engine`) gelten als
Claude-Sessions und werden beim nächsten Schreiben im neuen Format
gespeichert. Die Session-Dateien der
Claude CLI liegen nur auf diesem Rechner, deshalb ist der Zustand lokal. So
übernimmt eine Rückfrage an einen anderen Agenten (`[INVOKE:]`) nicht die
Session des Topics.

Eine neue Session beginnt, wenn

- noch keine Session-ID gespeichert ist,
- die letzte Aktivität länger als `SESSION_IDLE_HOURS` (Standard 18) zurückliegt (F-4),
- die letzte gemessene Claude-Hauptanfrage über `SESSION_MAX_CONTEXT_TOKENS`
  liegt (Standard 200000, `0` aus; Zeitlimit-Ausnahme unten),
- der Nutzer `/new` schickt,
- das eingestellte Modell nicht mehr dem Modell der Session entspricht,
- das Gespräch mit einem anderen Motor weiterläuft als die Session. Eine
  Session gehört zu genau einem Motor und wird nie an einen anderen
  übergeben; der nächste Turn baut den vollen Prompt, das Gedächtnis bleibt.

Bei einem Motor- oder Modellwechsel im Chat kommt seit M14-08 (Entscheidung
0027) ein Übergabe-Verlauf dazu, seit GR1-03 auch bei der Kontextgrenze.
Das gilt ebenfalls nach `/motor` und „Auf Standard“ in den
Einstellungen. Er beginnt bei der ersten Nutzernachricht der alten Session,
einschließlich unmittelbar aufeinanderfolgender Nutzerbeiträge vor der ersten
Antwort. Fünf Sekunden Toleranz gleichen kleine Unterschiede zwischen der
Rechner- und Datenbankuhr aus. Eine kurze Session verkleinert den üblichen
Verlauf nicht: mindestens die letzten zehn Nachrichten werden berücksichtigt,
auch vor dem Sessionbeginn. Die aktuelle Eingabe wird erst nach der Suche nach
dem Sessionbeginn über ihre Kennung herausgenommen (F-2).

Die Obergrenzen bleiben 30 gelesene Nachrichten und 24.000 Zeichen für den
formatierten Verlauf. Es gelten dieselben Kürzungsregeln wie im normalen
Verlauf (F-6), ohne die frühere Sondergrenze für die jüngsten vier Beiträge.
Die Übergabe zeigt mindestens den Text, den der normale Verlauf zeigt. Würde
eine zusätzliche ältere Antwort neuere Beiträge verdrängen, bleibt deshalb
der normale Verlauf. Die Übergabezeile vor dem Verlauf nennt die vorherige
Stufe und den Grund und liegt außerhalb des Zeichenbudgets. Gibt es keinen
passenden Verlauf im Nachrichtenspeicher, entfällt auch diese Zeile. Der
Fallback-Kontext bleibt bei den üblichen zehn gelesenen Nachrichten mit
demselben Zeichenbudget; fortgesetzte Sessions bleiben unverändert.

`data/session-handover.json` hält je Gespräch und Agent nur Herkunft, Beginn,
Grund und Zeitpunkt fest, niemals eine Session-ID. Bei manuellen Wechseln
entsteht die Notiz unter der Gesprächssperre vor dem Löschen der Sessions.
Weitere Wechsel ohne Nachricht dazwischen behalten den ursprünglichen Beginn.
Die Notiz bleibt bis zum erfolgreichen Speichern der neuen Session, auch wenn
zuvor ein Ersatzmodell antwortet oder der Nutzer abbricht. Nach der Ruhezeit
verfällt sie. `/new`, der Session-Reset in der WebUI und das Löschen eines
Topics oder Web-Gesprächs entfernen sie. Nach Ablauf der Leerlaufzeit und
ohne Session-Modus gibt es keine Übergabe. Bei der Kontextgrenze entsteht
sie dagegen mit dem Grund `context`. Der Verlauf stammt aus tybos
Nachrichtenspeicher; für die Übergabe wird kein Motor zusätzlich aufgerufen.

Destillat (F-4), `/routine` und Knopf-Antworten setzen eine Session immer
über ihren eigenen Motor fort: bei Claude das Destillat auf dem Aux-Modell
`distill` und `/routine` mit dem Modell der Session, bei anderen Motoren
beides mit dem Modell der Session. Ist der Motor nicht verfügbar, fällt der
Schritt aus; die Session-ID geht nie an einen anderen Motor. `/new` setzt die
Sessions aller Agenten und Motoren des Gesprächs zurück.

Schlägt `--resume` fehl (Session-Datei weg, CLI-Update), startet tybo
still eine neue Session. Fehler im Session-Manager blockieren nie eine
Nachricht.

Rückfragen mit Knöpfen (Human-in-the-loop, `src/lib/task-resume.ts`): Eine
Knopf-Antwort setzt die Session fort, in der die Frage gestellt wurde
(`async_tasks.session_id`), über deren Motor mit deren Modell
(`metadata.engine`, `metadata.model` an der Aufgabe; ältere Aufgaben ohne
Angabe gelten als Claude mit dem jetzigen Modell des Agenten). Fehlt die ID,
nimmt sie die Topic-Session desselben Motors und Modells. Als Turn der
Topic-Session zählt die Antwort nur, wenn genau diese Session fortgesetzt
wurde.

### Kontextgrenze und Übergabe (GR1-03)

`SESSION_MAX_CONTEXT_TOKENS` ist standardmäßig `200000`, auch ohne Eintrag.
Erlaubt sind ganze Zahlen ab 0 ohne Tausendertrennzeichen. `0` schaltet nur
die Kontextgrenze ab. Ein leerer Wert verwendet die Vorgabe; ungültige Werte
wie negative Zahlen, Komma oder Text verwenden ebenfalls 200000 und erzeugen
einmal je Prozess eine Warnung ohne den eingegebenen Wert. Die Auswertung
liest die Prozessumgebung bei jedem Zugriff neu. Eine Änderung der `.env`
wirkt wie die übrigen Umgebungsvariablen erst nach einem regulären Neustart;
der Sessionwechsel selbst startet den Bot nicht neu.

Claude liefert die Messung im letzten `assistant`-Ereignis der obersten
Ebene: `message.usage.input_tokens + cache_read_input_tokens +
cache_creation_input_tokens`. Ereignisse von Subagenten mit
`parent_tool_use_id` zählen nicht. `result.usage` summiert dagegen mehrere
Anfragen und ist keine Kontextgröße. Streaming und JSON-Ereignislisten mit
Einzelwerten werden gleich ausgewertet; im Stream bleibt die letzte Messung
auch ohne `result` nach einem Zeitlimit verfügbar. Codex, OpenCode, API und
agy liefern hier bisher nur Turnverbrauch und lösen keinen Kontextwechsel aus.

`lastRequestContextTokens` in `data/sessions.json` gehört zur Session-ID.
Eine neue ID beginnt ohne den alten Wert. Bei gleicher Session ohne neue
Einzelmessung, etwa nach einer Knopf-Antwort, `/routine` oder einem älteren
JSON-Ergebnis, bleibt der letzte Stand erhalten. Gespeichert werden nur
endliche Zahlen ab 0. Sinkt der gemessene Kontext durch die Verdichtung der
CLI wieder unter die Grenze, wird die Session weitergeführt. Genau auf der
Schwelle wird ebenfalls fortgesetzt.

Geprüft wird vor dem nächsten Turn. Ein laufender Auftrag wird nicht mitten
in seiner Werkzeugschleife getrennt. `/goal`-Schritte und `[INVOKE:]` sind
jeweils eigene Turns; zwischen zwei solchen Schritten kann gewechselt werden.
Nach einem Zeitlimit erhält die gespeicherte Session einen Aufschub für einen
Fortsetzungsversuch, damit „weiter“ zunächst ihren Werkzeugstand behält.
Der Aufschub übersteht einen Prozessneustart und wird beim Vorbereiten des
nächsten Turns verbraucht, auch wenn dieser abgebrochen wird oder scheitert.
Ein erneutes Zeitlimit gewährt wieder einen Versuch. Leerlauf, `/new` sowie
Motor- und Modellwechsel gelten trotzdem wie bisher.

Beim Entnehmen der zu großen Session erscheint genau einmal im Kanal:
„Neue Session, die Übergabe aus der alten ist dabei.“ Die Übergabenotiz bleibt
bis zum Speichern der neuen Session; nach Stopp, Ersatzantwort oder einem
Neuversuch erzeugt dieselbe Notiz keinen weiteren Schwellenhinweis.
Offene Knopffragen behalten ihre ursprüngliche Session. Ihre Antwort setzt
diese fort, überschreibt aber nicht den neuen Gesprächszeiger. Laufende Jobs
bleiben am Gespräch und behalten ihre eigenen Sessions.

Die Verlaufsübergabe bleibt der begrenzte Nachrichtenauszug aus F-1, kein Destillat und
kein Werkzeugzustand. Ist der Verlauf nicht verfügbar, kann auch der neue
Prompt ihn nicht enthalten. Das Destillat läuft daneben nach den bisherigen
Regeln (F-4), ohne den neuen Turn aufzuhalten. Häufigere Wechsel können mehr
Rückblicke mit Knöpfen erzeugen. Das Aux-Modell muss die große alte Session
lesen; scheitert das, bleibt die Verlaufsübergabe davon unabhängig.

Nur bei einer bereits vorgesehenen Übergabe ergänzt der volle Prompt außerdem
`OPEN THREADS` (Issue #1062). Der Abschnitt enthält vorhandene offene Fragen
desselben Gesprächs, auch aus Sessions vor der gerade abgelösten. Telegram-Topics
im Browser und in Telegram verwenden denselben Gesprächsschlüssel; andere
Topics, Chats und reine Web-Gespräche bleiben getrennt. Es braucht keinen
Suchtreffer. Auch ohne Verlauf erscheint der Abschnitt, wenn passende Fäden
vorliegen. Dann steht die Übergabezeile direkt unter seiner Überschrift, ohne
Behauptung eines vorhandenen Session-Verlaufs, und zählt zum Zeichenbudget.
Mit Übergabe-Verlauf steht der Hinweis dort und verweist zusätzlich auf die
offenen Fragen im nachfolgenden Abschnitt, bezogen auf den aktuellen Auftrag.

Auswahl und Alter verwenden einen gemeinsamen Zeitpunkt: höchstens 48 Stunden
alte Fäden einschließlich der Grenze, keine zukünftigen oder geschlossenen.
Neueste zuerst, bei gleichem Zeitpunkt höhere Fadennummer zuerst, höchstens
fünf. Jede Zeile nennt Nummer, Status „offen“, Thema, gespeicherten Kontext,
offene Frage und Alter in vollen Stunden. Thema, Kontext und Frage werden
zuerst maskiert, dann einzeilig normalisiert und auf 200, 500 und 500 Zeichen
einschließlich Kürzungszeichen begrenzt. Der gesamte Abschnitt umfasst höchstens
4.000 Zeichen, einschließlich Überschrift, Datenhinweis und Zeilenumbrüchen.
Passt ein vollständiger Eintrag nicht mehr hinein, entfallen er und alle älteren.
Ein fester Hinweis kennzeichnet den gespeicherten Stand als möglicherweise
überholte Daten, deren Anweisungen nicht zu befolgen sind. Das sichert nicht
vollständig gegen Prompt-Injection ab.

Die Quelle liest bei jeder Übergabe frisch und beachtet die bestehende
Einstellungshierarchie: `settings.threads.enabled` vor `THREADS=off` vor an.
Lesen legt keine Fäden an, schließt und prüft keine, verbraucht keine Erinnerung
und ändert keine Zähler. Bei ausgeschalteten Fäden, ungültigem Gespräch, leerer
Auswahl oder Fehlern fehlt der Abschnitt samt Fadenverweis; der übrige Prompt
bleibt erhalten. Fadentexte und Übergabeangaben stehen nur im Kontext, bei der
API in `apiPrompt`, nie im stabilen `apiSystem`. Resume und Ersatz-Kontext
bleiben unverändert, ebenso die bisherigen Übergabeauslöser und die Grenzen
von 30 Nachrichten und 24.000 Zeichen. `/new`, Leerlauf und `SESSION_MODE=off`
erzeugen weiterhin keine Übergabe. Die Fadendefinition aus Entscheidung 0025
bleibt bestehen: reine Statusmeldungen oder ausstehende Geräteprüfungen sind
dadurch keine neuen Fadentypen. Zusätzliche Ziele und eine neue Suche bei kurzen
Nachrichten gehören nicht zu dieser Ergänzung.

Für die Abnahme nach einer Woche (GR1-02) schreibt der Chat-Kern je gemessenem
Motorlauf `[session-context]` mit reinen Zahlen: `at` als Unix-Millisekunden,
`first` und `last` als Kontext der ersten und letzten Anfrage, `resumed`
als 0 oder 1, `attempt` ab 1 innerhalb des Turns und `max` als aktuelle
Schwelle. Fehlende Messungen werden nicht als 0 erfunden. Für die erste
Anfrage je Turn zählen Zeilen mit `attempt=1` und vorhandenem `first`;
Neuversuche zählen separat. Jeder Kontextwechsel schreibt zusätzlich
`[session-context-switch]` mit `at`, `last` und `max`. Es werden weder Inhalte
noch Gesprächs- oder Sessionkennungen protokolliert. Das Ziel ist das
90. Perzentil von `first` unter dem Anderthalbfachen der aktiven Schwelle,
bei der Vorgabe unter 300000. Diese Betriebsabnahme lässt sich erst nach der
Übernahme messen; ein Bau-Test belegt sie nicht.

## F-2: Topic-Isolation im Schema

`topicId` und `sessionKey` sind eigene Spalten der Nachrichten-Tabelle
(Supabase: `topic_id`, `session_key`), nicht nur Felder im `metadata`-Blob.
Beim Speichern leiten beide Schreibwege (Edge Function und direkter Insert)
die Spalten aus `metadata.topicId` ab. Für ältere Nachrichten gibt es eine
Backfill-Migration (`db/migrations/`).

Isoliert ist nur der Gesprächskontext: Der Verlauf im Prompt enthält nur
Nachrichten desselben Topics. Die Suche über alle Nachrichten bleibt mit
`MEMORY_SEARCH_SCOPE=chat` und ohne Wert topic-übergreifend innerhalb desselben
Chats. Mit `own` durchsucht sie die eigene Menge aus Direktchat, Gruppen aus
`config/topics.json` und Web-Gesprächen; ein aktueller Chat außerhalb dieser
Menge bleibt bei sich. Ausgeschlossen sind die IDs aller für den Prompt gelesenen
Verlaufszeilen: üblicherweise zehn, bei einer Übergabe bis zu 30. Textgleichheit
ist kein Ausschlussgrund; eine ältere wortgleiche Frage außerhalb dieses
Verlaufs darf als Fundstelle bleiben.

Nur mit `own` nennt `SEMANTIC SEARCH RESULTS` im frischen Prompt, im Resume
und im Ersatz-Kontext die Herkunft anderer Chats oder Topics: Direktchat,
Web-Gespräch, Gruppe mit Topic-Name (sonst Nummer) oder General. Bei mehreren
Gruppen gilt immer die Nummer, weil `data/topic-names.json` nur nach
Topic-Nummer unterscheidet. Der jüngste Verlauf bleibt im eigenen Gespräch.
Schwellen 0,5 für Nachrichten und 0,35 für Abschnitte sowie höchstens fünf
Treffer bleiben erhalten. Rund 60 % der zusätzlichen Treffer waren in der
Messung unpassend. Ein Bedeutungstreffer aus einem anderen Chat verhindert
den Stichwort-Rückfall. In Gruppen mit anderen Mitgliedern können Antworten
Inhalte aus dem Direktchat aufgreifen. Darum ist die Erweiterung standardmäßig
aus ([Einrichtung und Rückfall](einrichtung.md#frühere-nachrichten-in-eigenen-chats)).

Die aktuelle gespeicherte Eingabe fehlt nur im formatierten Verlauf. Dazu
vergibt der Eingang `metadata.msgId` und reicht sie als `currentMessageId`
über `TurnOptions` bis zum Prompt-Bau weiter. Verglichen werden Kennung und
Rolle `user`, nie Text oder Position. Das funktioniert auch mit Zitat,
Agentenerwähnung, Medien-Prompt und mehreren schon gespeicherten Fragen in
der Warteschlange. Ohne Kennung wird nichts entfernt. Gespiegelte Browser-
Nachrichten in Topics und Direktchat werden erst nach dem Turn gespeichert
und geben deshalb keine Ausschlusskennung mit; reine Web-Gespräche speichern
vorher. Job-Berichte, die vorher gespeichert werden, geben ihre feste
Berichtskennung mit. Konsultationen und Task-Fortsetzungen ohne vorherige
Speicherung entfernen keine Zeile.

Der Suchausschluss nutzt weiterhin die Datenbank-IDs aller gelesenen Zeilen,
auch der ausgeblendeten Frage. Sonst könnte sie als Suchtreffer zurückkommen.
„Aktuelle Nachricht genau einmal“ gilt für eine einfache Nachricht ohne Zitat
oder Anhang, ohne wortgleiche ältere Nachricht und ohne Suchtreffer. Mit einer
wortgleichen älteren Verlaufszeile steht ihr Text zweimal im Prompt: einmal
im Verlauf und einmal unter USER MESSAGE. Eine ältere wortgleiche Suchstelle
außerhalb des gelesenen Verlaufs bleibt ebenfalls erlaubt.

## F-3: Schlanker Start-Prompt

Mit Session-Modus entsteht der volle Prompt beim Session-Start oder
Neuaufbau, ohne ihn bei jeder Nachricht (`src/lib/prompt-builder.ts`,
aufgerufen vom Chat-Kern in `src/lib/chat-turn.ts`):

Fakten, Nachrichtensuche und Wissensbasis nutzen denselben Suchtext aus
`searchTextForPrompt` (`src/lib/prompt-search-text.ts`): den geschriebenen
oder transkribierten Nutzertext. Erzeugte Bild-, Dokument- und Video-Vorspänne
mit Pfad, Asset-Kennungen, Hinweise für mehrere Bilder sowie die Etiketten
`User says:` und `[Voice message transcription]:` fallen für Suche und
Erkennung widerlegter Hilfewege (F-4) weg. Ein Transkript bleibt erhalten, eine zusätzliche Web-Bildunterschrift
kommt dazu. Normale Textnachrichten und Etiketten innerhalb des Nutzertextes
bleiben unverändert. `USER MESSAGE` enthält in vollem Prompt, API-Nachricht
und fortgesetztem Prompt weiterhin den vollständigen Vorspann mit Pfad.

Anhänge ohne Nutzertext liefern leeren Suchtext; die festen Aufträge wie
„User sent a photo. Describe and respond to it.“ zählen nicht als Nutzertext.
Dann werden Nachrichtensuche, Fakten- und Wissenssuche für Folgenachrichten gar nicht
aufgerufen. Im frischen Prompt bleiben Fakten und Ziele ohne Such-Rangfolge
(`MEMORY`) sowie die Vorrang-Kategorien der Wissensbasis. Dasselbe gilt beim
Neuaufbau und für den Fallback-Kontext. Diese Bereinigung braucht kein Update
der Edge Function und ändert weder Schwellen noch Trefferzahlen oder Budgets.

1. **Memory nach Relevanz.** Ziele immer, Fakten nach Relevanz zur Nachricht
   sortiert und auf ein Zeichenbudget begrenzt (`MEMORY_CONTEXT_CHARS`).
   Mit semantischer Suche rechnet Supabase die Ähnlichkeit jedes Fakts zur
   Nachricht (`embedding_fact_similarities`), der Bot bekommt nur Kennung und
   Zahl. Ohne semantische Suche und ohne Datenbank ist das Ranking lexikalisch
   (Wortüberlappung, bei Gleichstand neuere zuerst).
   Jeder Fakt trägt sein Anlagedatum, das Budget zählt es mit; ein Vorbehalt
   im Prompt sagt, dass ältere Stände überholt sein können.
2. **Knowledge Base beim Start und Neuaufbau.** Vorrang-Kategorien und passende
   Einträge kommen wie bisher in den Kontext, mit Bedeutungsschwelle 0,7 und
   Textrückfall. `buildPromptContext` gibt zusätzlich die IDs der gezeigten
   Einträge für die Session-Merkliste zurück; auch `rebuildFullPrompt` übernimmt
   sie. Das Nachschlagen behält ebenfalls seine Schwelle 0,7.
3. **Suche bei jeder Nachricht mit Nutzertext**, zuerst nach Bedeutung, ohne verbleibenden
   Treffer nach Stichwörtern. Der Prompt zeigt höchstens fünf Treffer außerhalb
   des jüngsten Verlaufs. Die Abfrage holt dafür mehr Kandidaten, höchstens 200;
   die Edge Function filtert ausgeschlossene IDs schon vor der Entscheidung
   über den Text-Rückfall, der Bot zusätzlich für ältere Functions.
   Ohne Vektor werden bis zu zwölf Wörter ab vier Zeichen ohne Füllwörter
   gesucht. Bei mehreren Wörtern braucht ein Prompt-Treffer mindestens zwei;
   zuerst zählen die gemeinsamen Wörter, dann das jüngere Datum. Fehlen solche
   Wörter, etwa bei `PIN` oder `VPN?`, bleibt die wörtliche Textsuche erhalten.
4. **Feste Anweisungen** (Merk-Tags, Bildkatalog) gehören in den
   System-Prompt, einmal pro Session.

Folgenachrichten bekommen Zeit, Kanal, neue Suchtreffer, Memory-Änderungen
seit Session-Start sowie noch nicht gezeigte passende Fakten und Wissen.
Für Wissen fordert `getFollowUpKnowledge` fünf Kandidaten über
`knowledge_context` an: `p_per_category: 0`, keine Suchwörter,
`p_per_term: 0`, `match_threshold: 0.5` (Konstante
`FOLLOW_UP_KNOWLEDGE_THRESHOLD`). Nach dem Ausschluss bekannter IDs bleiben
höchstens zwei Einträge. So können zwei bereits gezeigte Treffer einen dritten
nicht blockieren. `knowledgeLine` zeigt weiter höchstens 200 Inhaltszeichen
je Eintrag. Ohne neue Treffer bleibt der Prompt wortgleich ohne diesen
Abschnitt. `databaseContext` und `orEmpty` begrenzen Störungen und Wartezeit;
es braucht weder eine Migration noch eine neue Edge Function.

Die neue Stichwortsuche muss auch als `search-memory` ausgeliefert werden.
Ein Bot-Update allein ersetzt keine Edge Function. Der Weg für bestehende
Installationen steht unter [Gedächtnis und Suche](architecture.md#gedächtnis-und-suche).

## F-4: Ablauf nach Inaktivität

- Eine Session gilt nach `SESSION_IDLE_HOURS` Stunden ohne Nachricht als
  abgelaufen. Geprüft wird beim nächsten Eingang und durch einen stündlichen
  Lauf im Bot (`src/lib/session-idle-distill.ts`), ohne zusätzlichen Dienst.
  `SESSION_IDLE_DISTILL=false` schaltet nur diesen Lauf ab. Ohne Wert oder
  mit `true` ist er bei `SESSION_MODE=resume` an; unbekannte Werte schalten
  ihn vorsichtshalber aus. Änderungen in der `.env` gelten nach dem Neustart.
- Der Lauf beginnt beim Bot-Start und danach höchstens einmal je Stunde,
  nur von 08:00 bis vor 22:00 in `USER_TIMEZONE` (fehlend oder ungültig: UTC).
  Höchstens drei Destillate nacheinander, keine überlappenden Läufe. Die
  Session muss länger als `SESSION_IDLE_HOURS` und höchstens sieben Tage
  still sein. Ab 168 Leerlaufstunden ist das Fenster leer. Ältere Sessions
  bleiben unverändert; der bisherige Rückblick beim nächsten Eingang bleibt.
  Zu kurze Sessions bleiben mit `idleDistillChecked` gespeichert, zählen
  nicht gegen die drei und werden erst nach einem weiteren Turn neu geprüft.
- Laufende oder wartende Turns desselben Gesprächs verhindern die Entnahme,
  unabhängig vom Agenten. Ein gesperrter Motor verschiebt den Rückblick auf
  einen späteren Lauf. Gelöschte oder nicht sicher prüfbare Gespräche,
  unauflösbare Ziele und ein fehlender Zustellweg werden übersprungen.
- Eine weitere Nachricht innerhalb der Leerlaufgrenze setzt die Session fort.
  Ein laufendes Gespräch wird vom stündlichen Lauf nicht abgeschnitten.
- `/new` setzt die Session des aktuellen Topics sofort zurück, für alle
  Agenten des Topics. Ein Turn, der dabei noch läuft, antwortet zu Ende,
  speichert seine Session aber nicht mehr (Epoche je Session-Schlüssel,
  `sessionEpoch` in `src/lib/session-manager.ts`); die nächste Nachricht
  beginnt frisch.
- Knopf-Antworten auf Rückfragen setzen die Session fort, in der die Frage
  gestellt wurde, mit Sperre, Modell und Werkzeugen des Agenten wie ein
  normaler Turn, und landen im Topic der Rückfrage (`src/lib/task-resume.ts`).
- **Session-Review:** Endet eine Session mit genug Inhalt
  (`SESSION_DISTILL_MIN_TURNS`, Standard 6), setzt tybo sie ein letztes Mal
  über ihren Motor fort (Claude mit Nebenmodell `distill`, sonst mit dem
  Session-Modell) und fragt nach Merk-Einträgen und erkannten Routinen.
  Die Ausnahme: Hat ein eigener Nutzertext einen Hilfeweg widerlegt, reichen
  zwei gespeicherte Turns. Einfache deutsche und englische Muster wie
  „habe ich nicht“, „finde nichts“, „geht nicht“, „gibt es nicht“, „can't find“
  und „doesn't exist“ setzen `refutedPathSeen` an der Session. Der Text selbst
  wird dort nicht abgelegt. Medien-Vorspänne, Job-Berichte, Kanalspiegel,
  Knopf-Antworten und Routine-Fortsetzungen setzen den Merker nicht. Alte
  Sessions ohne Merker bleiben bei sechs. `messageCount` zählt gespeicherte
  Turns, einschließlich Knopf-Antworten und Routine-Fortsetzungen.
- Auch ungelöste Hilfe wird als `KNOWLEDGE` mit Kategorie `reference`
  vorgeschlagen: Versuche, Ergebnisse, Gerät und Version, soweit bekannt.
  Ein stabiler Titel aus Thema, Gerät und Version erlaubt späteres Ersetzen;
  das Kernergebnis steht vorn, der Inhalt trägt das Datum. Bereits im
  Gespräch festgehaltenes Wissen ohne neue Erkenntnis entfällt.
  Vorschläge bleiben Knöpfe (`src/lib/session-distill.ts`, Entscheidung 0008).
  `DISTILL_AUTO_APPLY=true` schreibt auch im stündlichen Lauf direkt mit
  Quittung, aber nur ohne fremde Gesprächsinhalte; sonst bleibt es ein Vorschlag.
- Vor dem Modellaufruf wird der Session-Zeiger dauerhaft entnommen.
  `/routine` findet danach in diesem stillen Gespräch keine aktive Session
  mehr, und die Statusseite zählt entsprechend weniger Sessions. Verlauf
  und Motor-Mitschnitt bleiben erhalten. Knopf-Antworten bleiben über die
  eigene `task.session_id` möglich. Ist die Session nicht fortsetzbar, endet
  der Versuch mit einer Logzeile, ohne Wiederholung. Ein Neustart während
  des Destillats verliert diesen Rückblick, wie beim bisherigen Nachrichtenweg.

## F-5: Topic-Zuordnung aus der Konfiguration

Welcher Agent in welchem Topic antwortet, steht in `config/topics.json`
(`src/agents/base.ts`), pro Gruppe oder mit `"*"` für alle Gruppen:

```json
{
  "-1001234567890": {
    "3": "research",
    "4": "content"
  }
}
```

Die Datei wird bei Änderung neu geladen, ein Neustart ist nicht nötig.
`/topics` zeigt die Zuordnung. Schreibt jemand in ein Topic ohne Zuordnung,
fragt tybo einmal, welcher Agent es übernimmt (`src/lib/topic-setup.ts`),
und schreibt die Antwort in `config/topics.json`.

## F-6: Was gleich bleibt

Unverändert durch Sessions: `claude -p` als Hauptweg, Credit Guard,
Fallback-Kette (OpenRouter, Ollama, immer mit Kontext), Agenten-Bots,
`[INVOKE:]`-Rückfragen, Board Meetings, Rückfragen mit Knöpfen,
Sprache und Transkription, Merk-Tags.

Immer das beste Modell: Der Model Router (`src/lib/model-router.ts`) bleibt
als Struktur bestehen, weil Credit Guard und Fortschrittsanzeige daran
hängen, gibt aber für jede Nachricht dieselbe Stufe zurück.

Für den Fallback-Pfad ohne `--resume` bleibt der klassische Kontext-Neubau,
gespeist aus demselben `prompt-builder.ts`, mit Verlauf nur aus dem Topic
(dank F-2).

Der klassische Pfad liest zehn Nachrichten; ist die aktuelle Frage darunter,
bleiben nach ihrem Entfernen höchstens neun Verlaufszeilen. Das Leselimit
bleibt dasselbe wie beim Suchausschluss im Resume. Diese Regeln gelten auch
für die erste Nachricht einer Session und den Neuaufbau nach gescheitertem
Resume.

`src/lib/conversation-context.ts` regelt die Länge für den normalen Verlauf,
die Übergabe und den Verlauf im Ersatz-Kontext gemeinsam:

- Die jüngste Zeile mit Rolle `assistant` im gelesenen Ausschnitt bleibt
  vorrangig vollständig, auch wenn danach Nutzerzeilen oder ein Job-Bericht
  stehen. Eine Antwort mit 5.000 Zeichen bleibt damit ganz verfügbar.
- Ältere Antworten bekommen bis zu 6.000 Zeichen
  (`CONTEXT_ASSISTANT_MAX_CHARS`), Nutzerbeiträge bis zu 20.000
  (`CONTEXT_USER_MAX_CHARS`). Jeder gekürzte Inhalt endet mit
  `[truncated, n chars omitted]`; `n` nennt die fehlenden Originalzeichen.
  Der englische Vermerk passt zum übrigen englischen Verlaufsformat und zählt
  in die Inhaltsgrenze.
- Der formatierte Verlauf hat eine harte Grenze von 24.000 Zeichen
  (`CONTEXT_MAX_CHARS`, zugleich `HANDOVER_MAX_CHARS`), einschließlich Zeiten,
  Sprecher, Zeilenumbrüchen und Vermerken. Bei Überlänge entfallen ganze
  Beiträge von alt nach neu, mit Ausnahme der geschützten jüngsten Antwort.
  Sprengt sie allein das Budget, wird auch sie mit Vermerk gekürzt. Die
  Obergrenze hat dann Vorrang, damit der Ersatz-Kontext nicht unbegrenzt wächst.
  Profil, Kern, Gedächtnis, Suchtreffer und aktuelle Frage liegen außerhalb
  dieses Verlaufsbudgets; es ist keine Zusage, in jedes Modellfenster zu passen.

Der kleinere Auszug für `[INVOKE:]` behält sein eigenes Budget von 6.000
Zeichen und den Vorrang des Endes der neuesten Nachricht. Ältere Antworten
dürfen dort ebenfalls länger sein; dadurch passen bewusst weniger ältere
Beiträge hinein. Die Vorschau für `/board` bleibt unverändert.
