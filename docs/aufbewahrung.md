# Was liegt wo, wie lange

Welche Inhalte an externe Dienste gehen und wie sich diese Wege abschalten
lassen, steht unter [Daten und Dienste](daten-und-dienste.md). Die folgenden
Fristen betreffen tybos Ablagen, nicht die Speicherung bei diesen Anbietern.

tybo löscht den Gesprächsverlauf und Uploads standardmäßig nicht nach Alter.
Unter **Einstellungen → Routinen → Aufbewahrung → Verlauf behalten** kannst
du „Unbegrenzt“, „12 Monate (365 Tage)“ oder „90 Tage“ wählen. Die Einstellung
steht in `config/settings.json`, zum Beispiel:

```json
{ "retention": { "history": "90d" } }
```

Die Werte sind `unlimited` (Standard), `365d` und `90d`. „12 Monate“ meint
feste 365 Tage, keinen Kalendermonat. Gelöscht wird nur, was **älter** als die
gewählte Frist ist; der genaue Stichtag selbst bleibt. Fakten und Ziele
bleiben immer. Fehlende, ungültige oder unlesbare Einstellungen geben keine
Löschung von Verlauf und Uploads frei.

## Wann die Frist wirkt

Die **freiwillige Wartung** führt die Löschung durch, planmäßig sonntags um
03:15 Uhr. Sie wird mit `tybo dienste wartung` eingerichtet; die allgemeine
Diensteinrichtung nimmt sie nicht mit. Die Einstellung allein startet keinen
Dienst. Eine gesetzte Frist ohne bestätigte aktive Wartung wird neben der
Einstellung und in der Nachtcheck-Zeile „Wartung“ als Warnung angezeigt.
Bis zum nächsten erfolgreichen Lauf können ältere Daten noch vorhanden sein;
eine ausgeschaltete oder fehlerhafte Wartung hält keine Löschfrist ein.

Vorher zeigt `tybo wartung --dry-run` die betroffenen Posten mit Anzahl und,
bei Dateien, belegtem Platz. Der Probelauf löscht und sendet nichts und
verändert den letzten Wartungsstand nicht. Ein echter Lauf meldet einmal
das Ergebnis und hält es in `data/wartung.json` fest. Für Datenbankzeilen
wird keine erfundene Dateigröße angegeben. Die Wartung läuft als eigener
Prozess, nicht im Bot oder im Web-Server.

**Schon der erste echte Wartungslauf nach diesem Update entfernt Outbox-Dateien
und vollständig beendete Job-Ordner älter als 90 Tage ohne Rückfrage**, auch
bei „Unbegrenzt“. Vorher `tybo wartung --dry-run` nutzen. Das Löschen ist
endgültig; diese Funktion erstellt keine Sicherung.

## Tabelle der Bestände

„Gewählte Frist“ bedeutet unbegrenzt, 365 oder 90 Tage. Pfade ohne `~/`
liegen im Projektordner. Andere Ordner und Verknüpfungen werden von den
neuen Aufbewahrungs-Posten nicht verfolgt.

| Bestand | Wo | Wie lange / Regel |
|---|---|---|
| Gespeicherte Nachrichten | Datenbank `messages` | Gewählte Frist nach `created_at`. Nur ältere Zeilen werden gelöscht. |
| Abschnitte und Suchvektoren dieser Nachrichten | `message_chunks`, Vektoren an Nachrichten; zugehörige `embedding_reindex_queue` | Gehen zusammen mit der Nachricht. Die Warteschlange wird vor dem Löschen geprüft bereinigt, Abschnitte über den Fremdschlüssel. |
| Fakten und Ziele | `memory`, beim Datei-Adapter der lokale Gedächtnisspeicher | Bleiben, unabhängig von der Frist. |
| Abgeschlossene einmalige Aufgaben | `scheduled_tasks` | Gewählte Frist nach `updated_at`, nur `done`, `failed`, `cancelled`, ohne Wiederholung. `pending`, `running` und wiederkehrende Aufgaben bleiben. |
| Erinnerungen ohne Datenbank | `data/reminders.json`, transaktionaler Speicher `data/reminders.json.sqlite` | Dieselbe Regel nach `updatedAt`; auch die alte JSON-Importkopie wird bereinigt. |
| Arbeitskopien empfangener Medien | `uploads/`, einschließlich `uploads/web/<Gespräch>/` | Gewählte Frist nach Änderungszeit der Datei. Nur gewöhnliche Dateien, keine Verknüpfungen oder Hardlinks. Leere Ordner können bleiben. |
| Gesendete Web-Anhänge | `data/uploads/<Gespräch>/<ID>/` | Gewählte Frist nach `createdAt` in `meta.json`, nur Zustand `sent`. |
| Noch nicht gesendete Web-Anhänge | Derselbe Upload-Ordner, Zustand `pending` | Nicht Teil der Wartung. Der Bot räumt ungesendete, nicht reservierte Uploads nach 24 Stunden auf. |
| Versendete Dateien | `data/outbox/<ID>/` | Fest 90 Tage nach Änderungszeit des Ordners, unabhängig von der Einstellung. Der Verlaufseintrag bleibt, solange dessen eigene Frist es erlaubt. |
| Hintergrund-Jobs | `data/jobs/<ID>/` | Fest 90 Tage nach `endedAt`, nur `phase: ended`, Meldung `sent` oder `failed`, ohne offene Beendigung oder Rücklieferung. Unter `status.lock`; laufende und wartende Jobs bleiben. |
| Unklare Job-Ordner | Dieselbe Job-Ablage | Ohne lesbaren Status, bei fremdem oder unklarem `workDir` oder belegter Sperre bleiben sie. `data/jobs/start.lock` bleibt. |
| Lokale Web-Gespräche | `data/web/<uuid>.jsonl`, `data/web/conversations.json` | Bleiben. Die Wartung kürzt diese Dateien nicht, weil der laufende Bot im anderen Prozess gleichzeitig schreiben kann. |
| Push-Abonnements | `data/web/push-subscriptions.json` | Bleiben; keine Dateiablage und nicht Teil der Frist. |
| Mediendaten und ihre Beschreibungen | Datenbank `assets` samt Dateien im privaten Storage-Bucket | Bleiben. Das Löschen einer Upload-Arbeitskopie entfernt nicht das ursprüngliche Asset. |
| Wissen | Datenbank `knowledge` | Bleibt. |
| Datenbank-Logs, asynchrone Aufgaben, Anruftranskripte | `logs`, `async_tasks`, `call_transcripts` in der Datenbank | Bleiben; keine neue Ablaufregel. |
| Lokale Dienst-Logs | `logs/` im Projekt | Bestehende Rotation und Wartung, siehe unten; unabhängig von „Verlauf behalten“. |
| Vollständige Datenbank-Sicherungen | Ziel aus `config/sicherung.json`, standardmäßig `data/backups/supabase-<Datum>` | Standardmäßig 14 Tage, Aufräumen nach erfolgreichem `tybo datenbank sichern`. Nur eigene Herkunftsmarkierungen; aktueller und jüngster vollständiger Stand bleiben immer. |
| Unvollständige REST-Sicherungen | Dasselbe Ziel, ohne `sicherung.txt` | Standardmäßig 7 Tage, eigene Einstellung `unvollstaendigTage`. Aufräumen nur nach erfolgreicher Sicherung und wenn ein vollständiger eigener Stand existiert. Bis dahin fortsetzbar. |
| Ältere Dumps ohne Herkunft, `.env`- und Agentensicherungen | Etwa `data/backups/env-*`, `agents-*` | Von der neuen Sicherungsfrist nicht erfasst; ebenso fremde Dateien und Verknüpfungen. |
| Sitzungszuordnungen, offene Fäden, Rückfragen | `data/sessions.json`, `data/threads.json`, `data/choices.json` und zugehörige lokale Speicherdateien | Bleiben unter ihren bisherigen Regeln; keine neue Frist. |
| Lokal vorgemerkte Nachrichten | Lokale Nachrichtenwarteschlange | Bleiben; werden weiter zugestellt und nicht von der Aufbewahrung angefasst. |
| Sitzungsdateien der Claude CLI | Außerhalb des Projekts unter `~/.claude/projects/` | Bleiben. Auch Sitzungen anderer Kommandozeilenprogramme fallen nicht unter diese Frist. |
| Nachrichten und Dateien in Telegram | Telegram selbst | Bleiben. Die Wartung löscht keine Telegram-Nachrichten. |

Nach einem Umzug der Outbox mit `cp` ohne `-p` kann die Änderungszeit des
Ordners neu sein: Dann beginnt seine 90-Tage-Frist erneut. Ein Anhang kann
etwas älter als seine Nachricht sein, weil er vor dem Senden hochgeladen
wurde. Ist eine Datei inzwischen entfernt, zeigt die WebUI im Verlauf
**„Datei abgelaufen“** statt Download, Vorschau oder Abspielknopf, sowohl
für Outbox-Dateien als auch Web-Anhänge.

Topics ohne jüngere Nachrichten zeigen nach dem Löschen einen leeren
Verlauf und keine letzte Aktivität; ein noch zwischengespeicherter Stand
kann bis zur nächsten Aktualisierung sichtbar bleiben. Die Sitzung des
Kommandozeilenprogramms kann den Inhalt trotzdem weiter kennen. Die Frist
ist deshalb keine vollständige Löschung aller Gesprächskopien.

## Bestehende Log-Regeln und Platzwarnung

Die Sicherungsfrist ist eine eigene Regel aus Issue #611 und unabhängig von
der Wartung sowie von „Verlauf behalten“. Ziel, `behaltenTage` und
`unvollstaendigTage` stehen in `config/sicherung.json`; ohne erfolgreiche
Sicherung wird auch nichts gelöscht. Das gilt schon beim ersten manuellen
oder geplanten Lauf, aber nur für eindeutig eigene Sicherungen dieser
Installation. Der Inhalt eines gelöschten Gesprächs kann bis dahin noch in
einer Sicherung liegen. Die `.env` ist nicht Bestandteil dieses Exports.
[Sicherung und Export](einrichtung.md#sicherung-und-export).

Die Log-Rotation erfasst die Familien `telegram-relay`, `whatsapp-gateway`
und `voice-bridge`, jeweils einschließlich `.error.log`. Über **10 MB** wird
gepackt und die offene Datei gekürzt; gepackte Dateien verschwinden nach
**14 Tagen**. Die Wartung erfasst zusätzlich gewöhnliche `*.log` direkt
unter `logs/`: standardmäßig über **50 MB** sichern die letzten **5 MB** in
`<name>.log.1` und kürzen die aktive Datei. Die nächste Sicherung ersetzt
die vorige. Diese Grenzen stehen in `config/wartung.json`, nicht in der
Verlaufseinstellung. Andere Logs bekommen durch dieses Issue keine Frist.

Die Nachtcheck-Zeile **„Datenablagen“** nennt den belegten Platz von `data/`,
`logs/` und `uploads/`, einzeln und zusammen. Sie warnt ab **2 GB zusammen**
(hier 2 × 1024³ Bytes, also 2 GiB). Verknüpfungen werden nicht verfolgt;
bei unlesbaren oder verweigerten Ordnern erscheint ebenfalls eine Warnung.
Die Messung umfasst lokalen Dateisystemplatz, nicht die externe Datenbank
oder den Storage-Bucket. Die bisherige Zeile „Plattenplatz“ überwacht
zusätzlich den freien Platz auf dem Datenträger.

Mehr zur [Wartung](routinen.md#wartung) und zu
[Hintergrund-Jobs](hintergrund-jobs.md).
