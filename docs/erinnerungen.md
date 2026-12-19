# Erinnerungen

tybo erinnert dich zu einem Zeitpunkt an etwas, einmal oder regelmäßig. Du
sagst es im Gespräch, tybo legt die Erinnerung an und schickt sie zur
fälligen Zeit in dasselbe Gespräch, in Telegram und in der WebUI, mit
Knöpfen zum Verschieben.

Erinnerungen laufen im Bot-Prozess und speichern in der Datenbank, die tybo
ohnehin nutzt (Supabase) oder ohne Datenbank in einer Datei unter `data/`.
Ein Cloud-Dienst oder eine zusätzliche Einrichtung ist nicht nötig.

## Erinnerung anlegen

Einfach schreiben, etwa:

- „Erinnere mich morgen um 9 an den Zahnarzt."
- „In 20 Minuten: Tee aus der Kanne nehmen."
- „Jeden Montag um 8 an den Wochenplan erinnern."

tybo setzt dafür in seiner Antwort den Tag `[REMIND: wann | Text]` für eine
einmalige Erinnerung oder `[REMIND: wann | Text | Regel]` für eine Serie.
Nach erfolgreicher Ablage steht sie in der Liste. In den Stellen dürfen
kein `|` und keine eckigen Klammern stehen. Zeitangaben gelten in deiner
Zeitzone (`USER_TIMEZONE` in `.env`, ohne Angabe UTC):

| Angabe | Bedeutung |
|---|---|
| `17:30`, `9 Uhr`, `5pm` | heute zu dieser Uhrzeit, sonst morgen |
| `in 2 Stunden`, `in 20 Minuten` | ab jetzt |
| `morgen 9 Uhr`, `Freitag 8:15`, `2026-10-20 18 Uhr` | Tag und Uhrzeit |
| `15.1.2027 9:00`, `15.01.2027 9 Uhr`, `am 15.1.2027 um 9:00` | deutsches Datum mit Jahr und Uhrzeit |
| `15. Januar 2027 9:00`, `15. Jan. 2027 9:00` | deutscher Monatsname oder Kurzform |
| `15.1. 9:00`, `15. Januar 9:00` | ohne Jahr: dieses Jahr, bei einem vergangenen Kalendertag nächstes Jahr |
| `15.1.2027`, `15.1.`, `15. Januar` | ohne Uhrzeit: an diesem Tag um 9 Uhr |
| `morgen`, `Freitag`, `in 3 Tagen` | an diesem Tag um 9 Uhr |

Heute zählt auch dann noch als dieses Jahr, wenn die genannte Uhrzeit schon
vorbei ist; die Erinnerung ist dann sofort fällig. Der Tag muss im gewählten
Jahr existieren: `29.2.` wird abgelehnt, wenn dieses oder gegebenenfalls das
nächste Jahr kein Schaltjahr ist. Dann ein passendes Jahr nennen, etwa
`29.2.2028 9:00`. Ungültige Tage wie `30.2.` oder `31.4.` bleiben unlesbar.

Jahre brauchen vier Ziffern, also `2027` statt `27`. Leerzeichen nach den
Punkten sind erlaubt (`15. 1. 2027`); ohne Jahr ist der letzte Punkt nötig
(`15.1.` statt `15.1`). Monatsnamen gehen von Januar bis Dezember, auch
Kurzformen mit oder ohne Punkt: `Jan.`, `Feb.`, `Mär.`/`Mrz.`, `Apr.`,
`Jun.`, `Jul.`, `Aug.`, `Sep.`/`Sept.`, `Okt.`, `Nov.`, `Dez.`; `Maerz`
gilt ebenfalls. Englische Monatsnamen und US-Schreibweisen wie `1/15/2027`
kommen nicht hinzu. Diese Datumsregeln gelten für Erinnerungen; Fristen von
Zielen behalten ihre bisherige Auswertung.

Die dritte Stelle nennt genau eine dieser vier Kurzformen:

- `daily`: täglich zur Uhrzeit des ersten Termins.
- `weekdays`: werktags, Montag bis Freitag, zur Uhrzeit des ersten Termins.
  Fiele der erste Termin auf Samstag oder Sonntag, beginnt die Serie am
  Montag. Feiertage zählen als Werktage.
- `weekly`: wöchentlich am Wochentag und zur Uhrzeit des ersten Termins.
  Deshalb muss „jeden Montag um 8“ als erster Termin `Montag 8:00` heißen.
- `every Nh`: alle n Stunden als echte Dauer, mit einer ganzen Zahl ab 1,
  etwa `every 2h`.

Beispiele für die Tags, die tybo erzeugt:

```text
[REMIND: morgen 7:30 | Tagesplan | daily]
[REMIND: 7:30 | Plan | weekdays]
[REMIND: Montag 8:00 | Wochenplan | weekly]
[REMIND: in 2 Stunden | Pause | every 2h]
```

`daily`, `weekdays` und `weekly` halten über eine Zeitumstellung die
Ortszeit. `every Nh` hält die Dauer, dadurch kann sich die Ortszeit ändern.
Deutsche Regeln wie `täglich` und vollständige Regeln wie
`weekly mon 08:00` sind im Tag nicht erlaubt. Eine unlesbare Zeit, eine
unlesbare Regel, ein fehlgeformter Tag oder eine nicht erreichbare Ablage
ergeben eine sichtbare Meldung im Gespräch und keinen Eintrag. Aus einer
unlesbaren Serie wird keine einmalige Erinnerung.

Der Motor `api` kann dieselbe Serie über `schedule_task` anlegen:
`when` nennt den ersten Termin, der optionale Parameter `recurrence` eine
der vier Kurzformen. Die Freigabefrage, das Ergebnis und
`list_scheduled_tasks` zeigen die Wiederholung.

Kommt die Bitte aus fremdem Inhalt (eine Webseite, eine Mail, eine
hochgeladene Datei), legt tybo die Erinnerung nicht direkt an, sondern
schlägt sie mit Knöpfen vor. Die Vorschau zeigt Termin und Wiederholung.
Relative Angaben wie „in 2 Stunden“ zählen ab dem Vorschlag, auch wenn du
später zustimmst. Unlesbare Angaben werden schon vor der Zustimmung gemeldet.

## Wann die Erinnerung kommt

Der Bot prüft alle 30 Sekunden, ob etwas fällig ist. **Eine Erinnerung kann
nur kommen, wenn der Bot läuft.** Ist der Rechner aus oder schläft er, kommt sie, sobald der Bot
wieder läuft, mit dem Hinweis „verspätet, fällig war …". Bei einer Serie
kommt danach der nächste reguläre Termin; verpasste Termine einer Serie
werden nicht nachgeholt.
Auch ein ausdrücklich vergangener erster Termin ist sofort fällig und kommt
einmal mit Verspätungshinweis; danach folgt der nächste reguläre Termin.

Kann tybo sicher keine Verbindung zu Telegram aufbauen, bleibt die
Erinnerung offen. Alle fünf Minuten versucht tybo es wieder, auch nach
einem längeren Netzausfall. Sobald der Versand gelingt, kommt die Erinnerung
mit „verspätet, fällig war …“. Solche Versuche ohne Verbindung verbrauchen
die Grenze von drei Ablehnungen nicht.

Bei einer verlorenen Antwort ist nicht sicher, ob die Erinnerung angekommen
ist. tybo wiederholt sie dann nicht, damit keine zweite Erinnerung mit
Verschiebe-Knöpfen entsteht. Stattdessen versucht der nächste Durchlauf eine
einmalige Nachmeldung, zum Beispiel:

```text
Die Erinnerung von 14:00 kam möglicherweise nicht an: Blumen gießen
(Fällig am 20.10.2026)
```

Die Nachmeldung hat keine Knöpfe. Ohne Verbindung wartet auch sie und wird
alle fünf Minuten erneut versucht. Bleibt ihr eigener Ausgang unklar,
endet sie ohne weitere Nachmeldung. Eine erfolgreiche Nachmeldung bestätigt
nicht, dass die ursprüngliche Erinnerung angekommen ist. Eine Zustellung
„genau einmal“ kann tybo bei verlorenen Antworten nicht garantieren.

Unter der eigentlichen Erinnerung stehen drei Knöpfe, in Telegram und im Browser:

- **Erledigt**: nichts weiter. Eine Serie läuft weiter.
- **in 1 Stunde**: noch einmal in einer Stunde.
- **morgen 9 Uhr**: noch einmal morgen früh.

Bei einer Serie legen „in 1 Stunde“ und „morgen 9 Uhr“ nur einen einmaligen
Zusatztermin an; die Serie bleibt, wie sie ist.

Ohne Telegram kommen Erinnerungen ins jeweilige Gespräch der WebUI.
Erinnerungen aus Denkaufträgen des Telefonhörers bleiben in der WebUI,
auch wenn das Gespräch ein Telegram-Topic ist.

## Übersicht und Absagen

**`/erinnerungen`** zeigt alle offenen Erinnerungen aller Gespräche, nach
Fälligkeit, in Telegram, im Browser und im Terminal (`tybo`) gleich:

```
Offene Erinnerungen (2):

• 20.10. 14:30 · Zahnarzt anrufen
   Kennung 3f2a9c1e · Direktchat

• 21.10. 08:05 · Tabletten
   Kennung 9b07d4a2 · Topic Gesundheit · täglich 08:05

Absagen: /erinnerungen absagen <kennung>

Unbestätigte Zustellungen:
Höchstens 5 Einträge mit neuem Stand in den letzten 7 Tagen. Eine Nachmeldung bestätigt nicht die ursprüngliche Zustellung.

• Die Erinnerung von 14:00 kam möglicherweise nicht an: Blumen gießen
(Fällig am 20.10.2026)
   Direktchat · Stand 20.10. 14:01
   Nachmeldung zugestellt; ursprüngliche Zustellung bleibt unbestätigt.

• Unterlagen mitnehmen
   Topic Reisen · Stand 20.10. 13:00
   Nach drei Ablehnungen nicht zugestellt. Es gibt keinen weiteren Versuch.
```

„Unbestätigte Zustellungen“ steht nur da, wenn solche Einträge vorhanden
sind, auch wenn es keine offenen Erinnerungen mehr gibt. Gezeigt werden
höchstens fünf Vorfälle mit einer Änderung in den letzten sieben Tagen,
die neuesten zuerst. Dazu gehören ein abgebrochener Versand und drei
endgültige Ablehnungen. Die eigene Nachmeldung hält einen Vorfall auch dann
sichtbar, wenn eine Serie schon mit dem nächsten Termin weitergelaufen ist.

**`/erinnerungen absagen <kennung>`** sagt eine Erinnerung ab, aus jedem
Gespräch. Eine Serie endet damit ganz. Wird die Erinnerung genau in dem
Moment verschickt, sagt tybo das und sagt nichts ab; eine Serie lässt sich
gleich danach absagen. Ein Knopf an einer früher verschickten Erinnerung
meldet nach der Absage nur noch, dass es sie nicht mehr gibt.

In der **WebUI** steht dieselbe Liste unter Einstellungen, Reiter
„Erinnerungen", mit einem Knopf „Absagen" je offenem Eintrag (mit Rückfrage).
Unbestätigte Zustellungen stehen darunter in einem eigenen Abschnitt ohne
Knöpfe. Sie zählen nicht zu den offenen Erinnerungen.

## Wo die Erinnerungen liegen

- Mit Supabase in der Tabelle `scheduled_tasks` (Migration
  `db/migrations/20261017_scheduled_tasks.sql` und
  `20261018_scheduled_tasks_lease.sql`; `tybo setup datenbank` spielt sie ein).
- Ohne Datenbank in `data/reminders.json.sqlite` (der Pfad heißt
  `data/reminders.json`, geschrieben wird über SQLite, damit gleichzeitige
  Änderungen nicht verloren gehen).

Wechselst du später von der Datei zu Supabase, übernimmt der Bot beim
nächsten Start alle wartenden Einträge mit ihrer bisherigen Kennung,
Fälligkeit, Wiederholungsregel und dem Merker für Nachmeldungen. Das gilt
für Erinnerungen und geplante Aufträge. Ein nach einem Abbruch als laufend
markierter Eintrag wird ebenfalls übernommen, wenn sein Versand noch nicht
begonnen hatte. Bei bereits begonnenem Versand bleibt er in der lokalen
Kopie: Der Ausgang ist unbekannt, daher wird nichts erneut verschickt.

Jeder bestätigte Eintrag wird sofort lokal vermerkt. Erst wenn kein Eintrag
gescheitert ist, kommt die Abschlussmarkierung mit Datum; die Dateien
bleiben liegen. Wiederholte Starts legen dieselbe Kennung nicht nochmals
an und ändern keine schon in Supabase vorhandene Erinnerung. Verpasstes
kommt nach der Übernahme mit „verspätet“. Die Abschlussmeldung nennt nur
Anzahlen. Einrichtung und Prüfbericht zeigen noch ausstehende lokale
Einträge an ([Einrichtung](einrichtung.md#von-der-lokalen-ablage-zu-supabase)).

Abgesagte und einmalig verschickte Einträge bleiben in der Ablage stehen,
die offene Liste zeigt sie nicht mehr. Eine laufende Serie zeigt den nächsten
Termin. Unbestätigte Zustellungen bleiben im eigenen Abschnitt wie oben
beschrieben. Für die Nachmeldungen ist keine neue Datenbankmigration nötig.

## Alte Erinnerungen übernehmen

Wer vorher ein eigenes Skript mit einer Datei `config/reminders.json`
benutzt hat (ein Array mit `id`, `date`, `time`, `message`, `sent` und
optional `sent_at`), übernimmt deren offene Einträge einmal:

1. Das alte Skript bzw. seinen Dienst zuerst anhalten und warten, bis ein
   laufender Durchlauf fertig ist. Sonst schicken beide.
2. Im Projektordner:

   ```bash
   tybo erinnerungen importieren
   ```

   Eine andere Datei geht mit `tybo erinnerungen importieren <datei>`
   (relativ zum Projektordner).

Übernommen werden nur Einträge mit `sent: false` und ohne `sent_at`. Datum
und Uhrzeit gelten in `USER_TIMEZONE`, ohne Uhrzeit um 9 Uhr. Ziel ist der
Direktchat. Was schon vorbei ist, kommt kurz nach dem nächsten Start des
Bots mit Verspätungshinweis. Einträge mit unlesbarem Datum, unlesbarer
Uhrzeit oder ohne Text nennt der Befehl mit Position und übernimmt sie
nicht.

Jeder Eintrag wird nur einmal übernommen: Der Befehl lässt sich gefahrlos
wiederholen, auch nach einem Abbruch; schon übernommene, inzwischen
abgesagte oder verschickte Einträge kommen nicht wieder.

## Wenn etwas nicht funktioniert

- **Erinnerung kam nicht:** Läuft der Bot (`tybo` meldet sonst „kein Bot")?
  Steht sie in `/erinnerungen` noch offen, wartet sie möglicherweise auf
  eine Verbindung. Nach deren Rückkehr kann es bis zum nächsten Versuch
  fünf Minuten dauern. Sie kommt dann mit Verspätungshinweis.
- **„Unbestätigte Zustellungen“:** Bei einer Zeitüberschreitung, einer
  fehlerhaften Antwort von Telegram oder einem Absturz während des Versands
  kann tybo den Empfang nicht sicher feststellen. Es gibt eine Nachmeldung
  statt einer zweiten Erinnerung. Auch ein Abbruch der Anfrage zählt im
  Zweifel dazu, weil nicht erkennbar ist, ob sie schon abgesendet war.
- **„Nach drei Ablehnungen nicht zugestellt“:** Telegram hat den Versand
  dreimal abgelehnt. Prüfe, ob der Bot in Telegram blockiert wurde oder das
  Zielgespräch noch existiert. Nach Beheben der Ursache kannst du eine neue
  Erinnerung anlegen; die fehlgeschlagene wird nicht weiter versucht.
- **„Wird gerade zugestellt“ bleibt stehen:** Ein Versand oder seine Ablage
  hängt. Nach Ablauf der Übernahmefrist von zwei Minuten prüft der Planer
  den Eintrag erneut. Ohne begonnenen Versand wird nachgeholt. Nach
  begonnenem Versand kommt bei unbekanntem Ausgang eine Nachmeldung. Weiß
  der noch laufende Prozess, dass keine Verbindung zustande kam, gibt er den
  Eintrag zum Nachholen frei, auch wenn zwischenzeitlich die Datenbank ausfiel.
- **Falsche Uhrzeit:** `USER_TIMEZONE` in `.env` prüfen (etwa
  `Europe/Berlin`); ohne Angabe rechnet tybo in UTC.
- **Mit Supabase „nicht angelegt":** Die Migrationen oben fehlen. `tybo setup
  datenbank` erneut ausführen.
