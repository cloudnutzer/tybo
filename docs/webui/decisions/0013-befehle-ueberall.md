# 0013 Slash-Befehle in Browser und Terminal wie in Telegram

Datum: 24.09.2026. Entschieden von: Maintainer.

- Alle Slash-Befehle aus Telegram gehen auch im Browser und im Terminal, nicht
  nur `/goal` und `/board`. Dafür gibt es eine gemeinsame Befehls-Schicht, die
  Telegram, Web und Terminal gleich behandelt, statt jeden Befehl je Kanal neu
  zu bauen.
- Ausgewertet wird auf dem Server: Eine Nachricht aus Browser oder Terminal,
  die mit einem bekannten Befehl beginnt, wird als Befehl ausgeführt. Rein
  lokale Befehle der Oberflächen (`/b64` im Browser, `/wechsel`, `/quit` im
  Terminal) bleiben beim Client.
- In Telegram gespiegelt wie gewohnt: „Du (Web): /board …", danach die
  Beiträge der Agenten.
- Reihenfolge: M5 nach M7 Terminal-Chat.

## Nachtrag 10.11.2026: Ziele in Web-Gesprächen (Issue #609)

Entschieden von: Maintainer.

`/goal` gilt auch für reine Web-Gespräche unter `web:<uuid>`, mit oder ohne
Telegram. Ziel-Antworten stehen im eigenen Web-Verlauf; Statusmeldungen und
Budget-Fragen kommen über die Outbox in dieses Gespräch. Karte, Knöpfe, Gates
und Judge arbeiten wie im Direktchat und in Topics. Web-Ziele senden nichts
an Telegram. Das Löschen eines Gesprächs beendet sein Ziel und bricht laufende
Aufrufe ab. Ein Session-Reset während der Ziel-Arbeit wird abgelehnt.
