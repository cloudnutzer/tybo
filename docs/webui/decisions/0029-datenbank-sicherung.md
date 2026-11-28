# 0029 Datenbank-Sicherung und Export ohne .env

Datum: 20.11.2026. Entschieden von: Maintainer, Entscheidung vom 10.11.2026
und Freigabe in Issue #611.

`tybo datenbank sichern` unterstützt Supabase in der Cloud und auf einem
eigenen Server über REST. Der lokale SQL-Dump bleibt einschließlich seiner
Vektoren erhalten. Beide Wege nehmen eine gefilterte Auswahl aus `config/`
und `data/` mit. Die `.env` fehlt vollständig; Verschlüsselung wird nicht
gebaut. Die Schlussmeldung erinnert an ihre getrennte Sicherung.

Die Präzisierung des Prüfers gilt: Das Geheimniskriterium betrifft Terminal,
Routine-Meldung und kopierte lokale Dateien, nicht die exportierten
Tabelleninhalte. Als Geheimnisse gelten alle nichtleeren Werte von Variablen,
deren Name `isSecretName` erkennt (auch aus der übergebenen Umgebung).
Andere `.env`-Werte zählen ab 16 Zeichen; `USER_NAME`, `USER_TIMEZONE` und
`BOT_NAME` bleiben unabhängig von ihrer Länge Profilangaben. Wahrheitswerte
und kurze Zahlen wie `true`, `off`, `3100`, `3` oder `5` werden daher nur bei
einem Geheimnisnamen gefiltert. Frühere Werte doppelter Zeilen und
JSON-maskierte Schreibweisen der Geheimnisse bleiben geschützt. So bleiben
Profil, Web-Gespräche, Pfade und Zeilenzahlen erhalten; Markerwerte belegen
weiterhin den Schutz vor Geheimnissen. Das präzisiert Kriterium 4 gemäß der
Prüfung vor dem Bau und der Nachprüfung in PR #752.
Eine lokale Datei mit einem solchen Geheimnis in Inhalt oder Name wird
vollständig ausgelassen und mit gegebenenfalls maskiertem Namen genannt.
Dieselbe Regel gilt für die Maskierung in Ausgabe, Routine-Meldung und
`sicherung.txt`. Für `data/` gilt eine Positivliste. Insbesondere keine Sicherungskopien, Anmeldedaten,
Dienstsicherungen, Sperren, Outbox, Jobs, Uploads oder SQLite-Dateien.

Der REST-Export liest die 14 Tabellen über ihre Primärschlüssel, mit einem
bestätigten Zwischenstand je Tabelle. `sicherung.txt` bleibt das einzige
Zeichen eines abgeschlossenen Laufs. Vektoren werden bei REST ausgelassen,
um Übertragungsvolumen zu sparen; Texte und Modellkennung bleiben erhalten.
REST kann keinen gemeinsamen Datenbank-Schnappschuss herstellen. Beim Start
vorhandene und bis zum Lesen erhaltene Zeilen erscheinen genau einmal; neue
dürfen enthalten sein oder fehlen. Vor dem Lesen gelöschte Zeilen sind nicht
mehr abrufbar. Diese Grenze wird ausdrücklich dokumentiert.

Die neue Aufbewahrungsregel ergänzt Entscheidung 0028: Nach einer
erfolgreichen Sicherung werden ausschließlich eigene Sicherungsordner dieser
Installation aufgeräumt, standardmäßig nach 14 Tagen, unvollständige nach
7 Tagen. Aktueller und jüngster vollständiger Stand bleiben. Alte Dumps ohne
Herkunftsmarkierung und fremde Dateien werden nie entfernt. Die Einstellungen
stehen in `config/sicherung.json`; die Verlauf-Frist bleibt unabhängig.

Die freiwillige Routine kommt aus dem Dienstkatalog, nur ausdrücklich
einzurichten, samstags 04:15 über den bestehenden Wrapper. Erfolg geht über
die Outbox, Fehler meldet der Wrapper. Automatisches Zurückspielen, Löschen
der Quelldaten und die außerhalb des Repos liegende Seite tybo.ai sind
nicht Teil dieses Baus.

Umfang, Wiederherstellung von Hand und Ausnahmen:
[Sicherung und Export](../../einrichtung.md#sicherung-und-export).
