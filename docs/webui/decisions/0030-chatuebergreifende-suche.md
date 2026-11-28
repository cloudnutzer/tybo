# 0030 Chatübergreifende Suche: als Schalter, Standard aus

Datum: 25.11.2026. Entschieden von: Plan-Session (vorsichtigere Wahl nach der Messung, Option A aus der Eskalation im Pull Request #827); der Maintainer bestätigt bei der Übernahme.

Quellen: Entscheidung in #821,
Messung und Eskalation in PR #827,
Bau in #829.

## Entscheidung

Die Suche nach früheren Nachrichten für den Prompt kann über alle eigenen
Chats laufen, aber nur auf Wunsch:

- Schalter `MEMORY_SEARCH_SCOPE`. `own` sucht über alle eigenen Chats des
  Besitzers (Direktchat, Gruppen aus `config/topics.json`, Web-Gespräche).
  `chat` ist der Standard und gilt auch ohne Wert: Die Suche bleibt wie
  bisher beim aktuellen Chat.
- Schwellen (0,5 für Nachrichten, 0,35 für Abschnitte) und höchstens 5
  Treffer bleiben unverändert, auch mit `own`.
- Keine eigene Schwelle und keine Obergrenze für Treffer aus anderen Chats.
- Die Menge der eigenen Chats bestimmt `src/lib/own-chats.ts` (Teil 1,
  #821). Den Schalter und die Suche selbst baut Teil 2 (#829).

## Warum

Das ursprüngliche #821 verlangte zugleich „Standard an“ und „bei überwiegend
unpassenden Treffern anhalten“. Die Messung hat den Halt ausgelöst. Nach den
Arbeitsregeln gilt bei Widerspruch die vorsichtigere Wahl.

Die Messung in PR #827 (30 Fragen aus dem Direktchat, nur lesend, Schwellen
unverändert):

- 44 von 71 zusätzlichen Gruppentreffern sind unpassend (62 %). Bei 19 von
  30 Fragen überwiegen die unpassenden Neuzugänge.
- Der Ausgangsfall aus #818, aus dem #821 entstand, wäre gelöst: Die passenden Beiträge aus
  der Gruppe werden bei den späteren Fragen im Direktchat gefunden.
- Schon ein einziger Bedeutungstreffer aus einem anderen Chat verhindert den
  Stichwort-Rückfall im eigenen Chat. In einem Fall ersetzte ein unpassender
  Gruppentreffer fünf Treffer aus dem Direktchat.

Eine höhere Schwelle nur für andere Chats trennt nicht. Die
Ähnlichkeitswerte überlappen fast ganz (brauchbar 0,507 bis 0,785, unpassend
0,386 bis 0,863; der höchste Wert gehört zu einem unpassenden Treffer):

| Schwelle für andere Chats | brauchbar | unpassend | Anteil unpassend | Treffer des Ausgangsfalls |
|---|---:|---:|---:|---:|
| 0,50 (heute) | 27 | 42 | 61 % | 4 von 4 |
| 0,55 | 23 | 31 | 57 % | 1 von 4 |
| 0,60 | 13 | 11 | 46 % | 0 |
| 0,70 | 6 | 3 | 33 % | 0 |

Die vier Treffer des Ausgangsfalls liegen bei 0,507 bis 0,563 und fallen bei
jeder höheren Schwelle zuerst weg. Eine Obergrenze je Suche ändert den Anteil
nicht (mit höchstens einem, zwei oder drei Treffern aus anderen Chats 64 %,
62 % und 65 % unpassend).

Mit Standard aus bekommt niemand ungefragt die unpassenden Treffer. Wer den
Ausgangsfall lösen will, schaltet `own` ein und nimmt die Zahlen in Kauf.

## Verworfen

- **Eigene Schwelle mit Obergrenze für andere Chats:** Die Messung deckt
  keine Werte. Jede Schwelle, die den Anteil spürbar senkt, verliert den
  Ausgangsfall ganz und gut die Hälfte der brauchbaren Treffer.
- **Vorhaben verwerfen:** Der Ausgangsfall bliebe ohne Lösung, obwohl die
  Suche ihn findet. Die gemeinsame Liste der eigenen Chats aus Teil 1 nutzt
  das Nachschlagen ohnehin.
- **Standard an:** widerspricht dem Ergebnis der Messung.

## Offen

- Ob der Schalter in der Installation des Maintainers eingeschaltet wird,
  entscheidet der Maintainer bei der Übernahme von Teil 2 nach `master`, mit
  der Messung vor Augen.
- Nicht gemessen ist, wie viele der bisherigen Treffer aus dem eigenen Chat
  passen. Ob Treffer aus anderen Chats schlechter sind als die gewohnten,
  sagt die Messung nicht.

Die Wahl ist umkehrbar: Der Standard ist eine Zeile, und Schwelle oder
Obergrenze lassen sich mit einer neuen Messung später ergänzen.
