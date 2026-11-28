# 0031 Wissensbasis bei Folgenachrichten: eigene Bedeutungsschwelle 0,5

Datum: 25.11.2026. Entschieden von: Plan-Session (Option A aus der Eskalation im Pull Request #830, Schwelle als technische Stellgröße innerhalb des vom Maintainer bestellten Pakets); der Maintainer bestätigt bei der Übernahme.

Quellen: Entscheidung in #822,
Vorabmessung und Eskalation in PR #830,
Ausgangspunkt #818.
Die aktualisierten Messzahlen und der Bauumfang stehen in
#822.

## Entscheidung

- Folgenachrichten fragen die Wissensbasis nur nach Bedeutung ab, mit eigener
  Schwelle 0,5 (`FOLLOW_UP_KNOWLEDGE_THRESHOLD`). Keine Vorrang-Kategorien,
  keine Suchwörter und kein Textrückfall.
- Höchstens zwei Einträge je Folgenachricht, jeder höchstens einmal je
  Session. Auch Einträge aus dem frischen Prompt zählen mit.
- Eigener Abschnitt `RELEVANT KNOWLEDGE` mit dem Hinweis
  „not shown earlier in this session“, damit Mitschnitte ihn vom
  `KNOWLEDGE BASE` neuer Sessions unterscheiden.
- Neue Sessions und das Nachschlagen behalten 0,7 und ihre bisherige Auswahl.
- Ohne Nutzertext kein Embedding und kein Abruf; ohne Suchvektor oder
  passenden neuen Eintrag kein Abschnitt. Eine Störung kostet keine Antwort.

## Warum

Der Maintainer hat das Paket für besseres Wiederfinden bestellt. Das Issue
verlangte ursprünglich zugleich den Eintrag aus #818 im Prompt und eine
unveränderte Schwelle 0,7. Diese Grenze beruhte auf der Annahme, dass der
Eintrag bei 0,7 nach Bedeutung gefunden werde. Die Vorabmessung widerlegt das:
Der bisherige Erfolg war ein Texttreffer. Eine unveränderte Umsetzung bliebe
wirkungslos. Die Schwelle ist eine technische Stellgröße innerhalb des
bestellten Pakets, als Konstante umkehrbar; bestätigt wird sie bei der Übernahme.

Gemessen wurden 240 Folgenachrichten aus 46 Sessions über 14 vollständige
Tage, 11. bis 24.11.2026, nur lesend. Fünf Nachrichten haben keinen Suchtext;
235 benötigen ein Embedding und einen Wissensabruf. Bei 0,7 gibt es keinen
einzigen Bedeutungstreffer. Der höchste Wert ist 0,683, der Median 0,373.
Der Ausgangsfall erreicht 0,5436, mit Tippfehler 0,5299.

Nach Session-Merkliste und mit höchstens zwei Einträgen stünde im Prompt:

| Schwelle | Nachrichten mit Eintrag | Einträge | passend | am Rand | unpassend | Fall aus #818 |
|---|---:|---:|---:|---:|---:|---|
| 0,45 | 35 (14,6 %) | 48 | 16 | 10 | 22 | gefunden |
| 0,50 | 18 (7,5 %) | 25 | 14 | 6 | 5 | gefunden |
| 0,55 | 12 (5,0 %) | 15 | 8 | 5 | 2 | nicht gefunden |
| 0,60 | 6 (2,5 %) | 6 | 5 | 0 | 1 | nicht gefunden |
| 0,70 | 0 | 0 | 0 | 0 | 0 | nicht gefunden |

Bei 0,5 stammen alle fünf unpassenden Einträge von automatisch erzeugten
Nachrichten (Weckrufen und Job-Berichten), jedes Mal derselbe Eintrag. Auf
getippte Nachrichten entfallen 13 Einträge: neun passend, vier am Rand, keiner
unpassend. Der Textrückfall würde dagegen bei 40 % der Folgenachrichten
Inhalt ergänzen und bleibt ausgeschlossen.

Die zusätzlichen Kosten bei 0,5: je nichtleerer Folgenachricht ein Embedding
beim Anbieter aus dem Bot und eine Wissens-RPC, rund 17 von jeder Art je Tag,
etwa 8.000 zusätzliche Promptzeichen in 14 Tagen. Die vorhandene
Anbieterkennungsprüfung nutzt weiterhin ihren Cache; sie ist keine weitere
Wissensabfrage je Nachricht.

Die alten Haltekriterien sind erledigt: 7,5 % liegen unter der Grenze von
20 %, und der Eintrag aus #818 wird gefunden. Der Bau wiederholt keine
Messung gegen die Live-Datenbank und hält nicht wegen der Schwelle an.
PR #830 ist ohne Merge geschlossen und bleibt als Beleg stehen.

## Umsetzung und Grenzen

`knowledge_context` kann die Abfrage ohne Migration ausführen:
`p_per_category: 0`, `p_per_term: 0`, `p_terms: []`, `p_matches: 5`,
`match_threshold: 0.5`. Der Bot filtert danach die bekannten IDs und kürzt auf
zwei; sonst könnten schon gezeigte Treffer weitere passende Einträge
blockieren. Der Rückfall über Tabellen liest weder Vorrang noch Text.
Keine Vektoren oder ganzen Tabellen werden abgerufen. `knowledgeLine`
bleibt auf 200 Inhaltszeichen begrenzt; laut Messbericht liegt die Kernaussage
des Ausgangseintrags darin.

`searchTextForPrompt` entfernt Medien-Vorspänne wie bei Suche und Fakten.
Embedding und anschließende Wissens-RPC laufen parallel zu `followUp`, über
`databaseContext` und `orEmpty` mit Störungszustand und Turn-Frist.
`shownKnowledgeIds` wird über `finalizeClaudeSession` und `recordSessionTurn`
erst nach gelungenem Lauf gespeichert. Aufrufer ohne Liste behalten den
alten Stand derselben Session. Ein Neuaufbau übernimmt nur die IDs des neuen
vollen Prompts; ein Abbruch oder Zeitlimit ergänzt keine neuen IDs.

## Offen

- Automatische Nachrichten ziehen bei 0,5 gelegentlich einen unpassenden
  Eintrag an (5 von 25). Eine Ausnahme dafür und die übrigen Suchschwellen
  sind Folgefragen in #831,
  kein Teil dieses Baus.
- Ein von der Session selbst per `[KNOWLEDGE:]` angelegter Eintrag steht
  noch nicht auf ihrer Merkliste und kommt bei der nächsten passenden
  Folgenachricht einmal dazu.
- Die Merkliste enthält nur IDs. Ein per Upsert geänderter Eintrag mit
  derselben ID erscheint in der laufenden Session nicht erneut.
- Die Messung legt den heutigen Bestand an frühere Nachrichten: Neun der
  14 passenden Paare betreffen Einträge, die es zum damaligen Zeitpunkt noch
  nicht gab. Sie belegt Wiederfinden, keine historische Rettung dieser Turns.

Rohdaten, Messskripte und Nachrichtentexte bleiben außerhalb des Repos.
