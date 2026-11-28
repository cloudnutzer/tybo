# Häufige Fragen

Kurze Antworten auf das, was vor und nach der Einrichtung am häufigsten
gefragt wird. Wenn etwas nicht geht, hilft [Störungen beheben](troubleshooting.md).

---

## Was brauche ich, um tybo zu betreiben?

Einen Rechner, der möglichst immer an ist (Mac, Linux, Raspberry Pi 5 oder
ein Server), dazu Bun, Git und die Claude CLI. Telegram oder die WebUI im
Browser, mindestens eins von beiden. Für das Gedächtnis ein Supabase-Projekt,
in der Cloud oder auf diesem Rechner in Docker; ohne Datenbank liegen
Fakten und Ziele in `memory.json.sqlite`, Erinnerungen in
`data/reminders.json.sqlite`. Der Installer prüft Git und Bun,
alles Weitere fragt `tybo setup` Schritt für Schritt ab:
[einrichtung.md](einrichtung.md).

Für Claude Code mit Abo-Anmeldung brauchst du ein bezahltes Claude-Abo;
das kostenlose Claude-Konto reicht dafür nicht. Alternativ kannst du einen
API-Schlüssel verwenden oder Codex als Motor wählen ([Server-Anleitung](server.md)).
Quelle für Claude Code: [Voraussetzungen](https://code.claude.com/docs/en/quickstart)
und [Abo-Preise mit Funktionsvergleich](https://claude.com/pricing), geprüft
21.11.2026.

---

## Kann ich zuerst ohne Datenbank anfangen und später wechseln?

Ja. Nach `tybo setup datenbank` übernimmt der Bot beim nächsten Start mit
Supabase die lokalen Fakten, offenen Ziele und wartenden Erinnerungen.
Archivierte Fakten bleiben archiviert, verpasste Erinnerungen kommen mit
„verspätet“. Du bekommst eine Meldung mit den Anzahlen; Geheimnisse werden
ausgelassen und getrennt gezählt. Die Dateien bleiben als Kopie liegen.
Ein abgebrochener Lauf setzt beim nächsten Start fort, ohne bestätigte
Einträge doppelt anzulegen. `tybo pruefen` warnt bei aktivem Supabase, solange
noch lokale Einträge ausstehen.

Erledigte Ziele und Gesprächsverläufe werden nicht übernommen. Einen
Rückumzug oder einen laufenden Abgleich gibt es nicht. Mehr dazu:
[Von der lokalen Ablage zu Supabase](einrichtung.md#von-der-lokalen-ablage-zu-supabase).

---

## Was kostet das, und wie rechnet Claude Code ab?

tybo selbst kostet nichts. Die drei Kostenbereiche, Quellen geprüft am
21.11.2026:

- **Claude-Abo:** Mit Abo-Anmeldung (`CLAUDE_AUTH=subscription`) zählt
  `claude -p` gegen die Limits deines bezahlten Abos. Umfang und Grenzen:
  [Anthropic zur Abo-Anmeldung](https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan),
  aktuelle [Abo-Preise](https://claude.com/pricing). Das ist kein festes
  Dollarbudget für tybo. Das kostenlose Claude-Konto reicht für diesen Weg nicht.
- **API-Schlüssel:** `CLAUDE_AUTH=apiKey` mit `ANTHROPIC_API_KEY` rechnet nach
  Verbrauch ab, ebenso der Motor `api`. Maßgeblich ist die
  [API-Preisliste von Anthropic](https://platform.claude.com/docs/en/about-claude/pricing).
  Die [API-Guthaben berechtigter Pläne](https://support.claude.com/en/articles/17154008-monthly-api-credits-for-max-ultra-and-team-plans)
  betreffen einen API-Schlüssel aus der verknüpften Console-Organisation,
  nicht die Anmeldung mit `CLAUDE_AUTH=subscription`.
- **Optional:** Supabase, OpenRouter für Ersatzmodelle, semantische Suche
  über einen Embedding-Anbieter und ElevenLabs können zusätzliche Kosten
  verursachen, abhängig vom gewählten Anbieter und Tarif. Diese Kosten sind
  nicht durch das Claude-Abo abgedeckt. Lokale Suche und lokale Stimmen
  brauchen keinen dieser Cloud-Zugänge ([Erweiterungen](erweiterungen.md)).

`CLAUDE_AUTH` in der `.env` wählt den Anmeldeweg von Claude Code:

| Weg | Abrechnung | Passt für |
|---|---|---|
| `subscription` | über dein Claude-Abo | den eigenen Rechner, an dem du angemeldet bist |
| `apiKey` | nach Verbrauch mit `ANTHROPIC_API_KEY` | Betrieb mit eigener API-Abrechnung |

Ohne Wert nimmt tybo `apiKey`, wenn ein Schlüssel gesetzt ist, sonst das Abo.
Im Abo summiert `/credit` die rechnerischen Kostenmeldungen der Claude-Läufe,
keine Abbuchungen vom Abo. `/plan` zeigt eine selbst gesetzte Obergrenze
(`CREDIT_CEILING_USD`) oder den Stand beim ersten Limit-Fehler. Dieser gelernte
Stand gilt nur für den Zählerzyklus und belegt kein Monatslimit von Anthropic.
Ohne eigene oder gelernte Obergrenze gibt es keine Warnung. Der Zähler schützt
nicht vor den Limits des Abos; deren Fenster zeigen `/motor` und Einstellungen
→ Status, soweit gemessen. `CREDIT_RESET_DAY` setzt nur den eigenen Zähler
zurück. Das Tagesbudget `DAILY_API_BUDGET` ist davon getrennt und gilt für
Aufrufe mit Reservierung, etwa Ersatzmodelle und Telefonhörer.

---

## Warum antwortet Claude Code nicht oder nur ein Ersatzmodell?

Prüfe in den Einstellungen den Reiter „Status“, im Gespräch `/motor` oder
im Terminal `tybo pruefen`. Anmeldung, fehlendes Programm und Nutzungslimit
brauchen unterschiedliche Schritte; bloßes Warten behebt keine fehlende
Anmeldung. Ursachenmeldungen, Logbeispiele und Abhilfe stehen unter
[Claude Code antwortet nicht](troubleshooting.md#claude-code-antwortet-nicht).

---

## Muss mein Rechner dafür immer laufen?

tybo antwortet nur, solange der Bot läuft. Auf einem Mac, der schläft, kommen
Nachrichten erst nach dem Aufwachen an; eine verpasste Erinnerung kommt dann
als verspätet markiert. Wer tybo rund um die Uhr will, hat drei Wege:

- einen Rechner, der durchläuft, etwa einen Raspberry Pi (nächste Frage);
- einen Server, der durchläuft: wie zu Hause per Polling, ohne öffentliche
  Adresse, oder im Profil `server`, bei dem Telegram jede Nachricht per
  Webhook zustellt (braucht eine öffentliche `https`-Adresse);
- den Hybrid-Betrieb: Der Server nimmt alles an und reicht es an deinen
  Rechner weiter, solange der wach ist, sonst antwortet er selbst.

Server, auch ohne Claude-Konto: [server.md](server.md). Webhook und Hybrid:
[telegram-webhook.md](telegram-webhook.md) und
[erweiterungen.md](erweiterungen.md#server-und-hybrid).

---

## Geht tybo ohne Claude-Konto?

Ja, mit Codex als Motor (ChatGPT-Anmeldung über `codex login`). Chat,
Sessions (mit `SESSION_MODE=resume`), Merk-Tags und Ersatzmodelle gehen wie
mit Claude Code;
Hintergrund-Jobs gibt es dann nicht, und die Nebenaufgaben (Richter von
`/goal`, offene Fäden, Check-in und weitere) laufen nur mit einem eigenen
Nebenmodell über OpenRouter oder Ollama. Einrichten und die ganze Tabelle:
[server.md](server.md).

---

## Wie schalte ich fortlaufende Gespräche ein?

`tybo setup modelle` fragt „Fortlaufende Gespräche je Topic?“ mit Vorschlag
Ja. Enter übernehmen und „Speichern?“ bestätigen schreibt
`SESSION_MODE=resume` in die `.env`. Nein schreibt `SESSION_MODE=off`.
Bei einer frischen Einrichtung auch „Jetzt einrichten? [J/n]“ dieses
optionalen Schritts mit Enter bestätigen. Wer ihn überspringt, bleibt ohne
Wert bei Session-Modus aus. Eine bestehende Installation ohne Wert bleibt
unverändert, bis du den Schritt durchläufst und speicherst.

Die Wahl gilt nach einem Neustart des Bots, für Claude Code, Codex, OpenCode
und API. Mit Session-Modus schicken Folgenachrichten nur einen schlanken
Prompt, `/new` beginnt frisch, `/routine` nutzt den Gesprächskontext und
am Ende längerer Sessions sind Merk-Vorschläge möglich. Ohne Session-Modus
wird der Kontext bei jeder Nachricht neu aufgebaut.

`tybo pruefen` zeigt den Stand aus der Projekt-`.env` und ändert nichts.
Ein unbekannter Wert zählt als aus, mit einmaliger Warnung je Bot-Prozess
ohne den Wert im Log. Leer und `off` warnen nicht. Mehr:
[Sessions pro Topic](topic-sessions.md).

---

## Läuft tybo auf einem Raspberry Pi rund um die Uhr?

Ja, auf einem Raspberry Pi 5 mit dem 64-Bit-Raspberry-Pi-OS. Empfohlen sind
8 GB Arbeitsspeicher; mit 4 GB geht es, dann laufen weniger Aufträge
gleichzeitig. tybo läuft dort wie auf dem eigenen Rechner, mit dem Abo oder
einem Schlüssel, startet als systemd-Benutzerdienst und braucht wenig Strom.
Programme und MCP-Server, die es nur auf dem Mac gibt, fehlen dort.
Anleitung Schritt für Schritt: [raspberry-pi.md](raspberry-pi.md).

---

## Geht es ohne Telegram?

Ja. Ohne `TELEGRAM_BOT_TOKEN` und `TELEGRAM_USER_ID` läuft tybo nur mit der
WebUI im Browser: Antworten, Meldungen, Rückfragen und Erinnerungen kommen
dann dort an, auf dem Handy als Push. Von unterwegs erreichst du die WebUI
über Tailscale oder einen Cloudflare Tunnel (`tybo setup zugang`). Dazu gibt
es den Chat im Terminal mit `tybo`. Telegram lässt sich später mit
`tybo setup telegram` dazunehmen.

---

## Was passiert mit meinen Daten?

Welche Inhalte wann an welchen Dienst gehen und wie du den jeweiligen Weg
abschaltest, steht in [Daten und Dienste](daten-und-dienste.md). Die Übersicht
berücksichtigt auch Ersatzmotoren, Suche, Sprache, Werkzeuge und Fernzugang.
Lokal gespeichertes Gedächtnis bedeutet nicht, dass kein Inhalt den Rechner
verlässt. Ablagen und Löschregeln erklärt [Was liegt wo, wie lange](aufbewahrung.md).

Fallen Hauptmotor und Ersatzmotoren aus, greifen die Ersatzmodelle.
Reihenfolge: Kimi K3, Claude-CLI, OpenRouter-Modell, Ollama.
Kimi K3 ist standardmäßig an: Modell `moonshotai/kimi-k3` über OpenRouter,
bevorzugter Unteranbieter Fireworks. OpenRouter darf davon abweichen.
Nur mit `OPENROUTER_API_KEY` und ohne „Nur offline“ gehen Nachricht,
Gedächtnis und Verlauf an diese Stufe. Unter Einstellungen → Modelle →
Fallback kannst du „Kimi K3 als erste Ersatzstufe“ ausschalten.
Die Einrichtung nennt sie beim OpenRouter-Schlüssel und fragt nach Ja oder Nein.
Das OpenRouter-Modell der dritten Stufe und das lokale Ollama-Modell wählst
du separat. Ohne OpenRouter-Schlüssel entfallen die erste und dritte Stufe;
„Nur offline“ lässt in dieser Ersatzkette nur Ollama zu.

---

## Wie sichere oder exportiere ich meine Daten?

`tybo datenbank sichern` exportiert auch Supabase in der Cloud und auf einem
eigenen Server. Im kostenlosen Tarif sichert Supabase die Datenbank nicht
automatisch. Der Export enthält die Tabellen ohne Suchvektoren, Bilder aus
dem Storage und eine begrenzte, geprüfte Auswahl aus `config/` und `data/`.
Beim lokalen Supabase bleiben SQL-Dump und Bildarchiv erhalten.

Die `.env` ist nie enthalten und muss getrennt gesichert werden. Dateien mit
Werten aus der `.env` werden ausgelassen; die Liste steht in `sicherung.txt`.
Outbox, Jobs, Uploads, Anmeldungen und lokale SQLite-Speicher gehören nicht
dazu. Der Ordner ist auch der lesbare Datenexport, keine vollständige
Rechnersicherung.

Für eine wöchentliche Sicherung gibt es `tybo dienste datenbank-sicherung`.
Ziel und Fristen stehen in `config/sicherung.json`, standardmäßig 14 Tage
für vollständige und 7 Tage für unvollständige Sicherungen. Der jüngste
vollständige Stand bleibt immer. Zurückspielen ist Handarbeit mit
Datenbankkenntnissen. [Anleitung, Grenzen und Tarifbeleg](einrichtung.md#sicherung-und-export).

---

## Löscht „Gespräch löschen“ auch das Gedächtnis?

„Löschen“ entfernt beim Web-Gespräch den lokalen Verlauf, Anhänge und die
Session. Beim Topic verschwinden das Topic samt Nachrichten in Telegram
sowie Zuordnung, Name und Session in tybo. Mit Supabase bleibt bei diesem
Weg der Nachrichtenverlauf in der Datenbank; die Rückfrage sagt das wörtlich.

Mit **„Samt Verlauf im Gedächtnis löschen“** entfernst du zusätzlich den
Nachrichtenverlauf dieses Gesprächs samt Suchvektoren, Abschnitten und
Neuindizierung. Danach findet die Suche diese Nachrichten auch in anderen
Topics derselben Gruppe nicht mehr. Fakten und Ziele aus dem Gespräch,
Wissenseinträge, gespeicherte Bilder, offene Fäden, Rückfragen, Dateien von
Meldungen und Job-Logs bleiben bei beiden Wegen bestehen. Ohne Supabase
gibt es weder den zweiten Knopf noch den Hinweis auf bleibenden
Datenbankverlauf. Direktchat und General sind nicht löschbar.

Bei einem Datenbankfehler bleibt das Gespräch sichtbar und zeigt den Fehler.
Scheitert nach der Verlaufslöschung Telegram, steht dort „Verlauf gelöscht,
Topic besteht noch.“ Teilweise entfernte Daten werden nicht zurückgeholt.

## Welchen Eintrag ändern /forget, /done und /cancel?

`/forget <Text>` löscht einen gespeicherten Fakt endgültig. `/done <Text>`
markiert ein offenes Ziel als erledigt, `/cancel <Text>` streicht es. Der
Suchtext braucht mindestens drei Zeichen; sonst bittet tybo um einen
genaueren Text und ändert nichts.

Genau ein Treffer wird sofort geändert. Bei mehreren Treffern fragt tybo
mit Knöpfen nach, im Terminal mit einer nummerierten Auswahl. Zum Beispiel
löscht `/forget Auto` nichts, solange sowohl „Ich fahre ein altes Auto“ als
auch „Rechnungen automatisch an Steuerberater“ passen. Erst deine Auswahl
bestimmt den Eintrag. „Keins davon“ lässt alles stehen. Bei mehr als zehn
Treffern erscheinen die ältesten zehn mit Hinweis. Ist die Auswahl nicht
zustellbar oder gibt es keinen Treffer, sagt tybo das und ändert nichts.

Die Bestätigung nennt den betroffenen Text. Geheimnisse aus alten Einträgen
werden maskiert, Texte über 3.500 Zeichen mit `…` gekürzt. Das Verhalten ist
in Telegram, WebUI und Terminal sowie mit Supabase und lokaler Ablage gleich.
Ein Papierkorb oder „Rückgängig“ gehört zu `/forget` nicht.

## Wie entferne ich falsches Wissen oder leere die Datenbank?

Mit `/wissen` siehst du aktive Einträge und ihre Kennungen. Schreibe
`/wissen loeschen <Kennung>` mit der vollständigen Kennung und bestätige
„Löschen“. Der Eintrag und seine ersetzten Vorgänger verschwinden aus
Wissensliste, Suche und neuem Kontext. Nachrichten, Fakten, Ziele, Bilder
und lokale Ablagen bleiben. Bereits ausgegebene Inhalte und laufende Sessions
werden nicht nachträglich bereinigt; `/new` beginnt eine frische Session.

Für die eingerichtete Supabase-Datenbank gibt es im Terminal
`tybo daten loeschen`. Es zählt vorab `messages` samt `message_chunks`,
`memory`, `knowledge`, `assets` und `embedding_reindex_queue` sowie die
Dateien im privaten Speicherordner. Erst die exakte Eingabe
`DATEN LOESCHEN` löscht diesen Umfang. Ohne interaktives Terminal passiert
nichts. `.env`, `config/`, lokale Web-Gespräche samt Anhängen und Sessions,
Telegram-Nachrichten, Erinnerungen, offene Fäden, Rückfragen, Meldungsdateien,
Job-Logs, Sicherungen und andere Tabellen bleiben. Ohne Supabase wird auch
das Gedächtnis in Dateien nicht geleert. Währenddessen keine neuen Gespräche
oder Jobs starten; bei laufendem Bot können sonst neue Daten entstehen.
Die Seitenleiste kann bis zum nächsten regulären Neustart alte Zeiten zeigen.
Schritte und Grenzen: [Daten löschen](user-guide.md#daten-löschen).

---

## Gilt die Freigabe per Knopf für jeden Motor?

Freigabe per Knopf gilt für Werkzeuge, die tybo selbst ausführt
(Ersatzmodelle, Motor API, Sprach-Brücke). Claude Code, Codex und OpenCode
arbeiten mit den Rechten, die du ihnen gibst. Dieselbe Grenze gilt im
Telefonhörer.

Codex hat als Vorgabe „Voller Zugriff“ (`full`), ohne Sandbox; OpenCode
bestätigt mit `auto` jede Rückfrage selbst, auch außerhalb des Projekts.
Was die OpenCode-Konfiguration mit `deny` verbietet, bleibt verboten.
Bei Claude Code gelten im Chat die Einstellungen der Claude CLI.
`tybo pruefen` zeigt die Rechte im Chat und warnt bei diesen weitreichenden
Stufen, sobald der Motor als Standard, Ersatzstufe oder je Agent eingestellt
ist. Hintergrund-Jobs haben eigene Werkzeugrechte. Stufen, Einstellungen
und Grenzen: [Was tybo auf deinem Rechner darf](einrichtung.md#was-tybo-auf-deinem-rechner-darf).

---

## Kann ich statt Claude ein anderes Modell nehmen?

Ja, auf zwei Ebenen. Der Motor, der eine Antwort schreibt, ist wählbar:
Claude Code (Standard), Codex, OpenCode oder die Anthropic API, als Standard
unter Einstellungen, Modelle, Motor, je Agent in dessen Formular oder je
Gespräch mit `/motor codex` (entsprechend `claude`, `opencode`, `api`). Es gilt
der Vorrang Gespräch, Agent, Standard. `/motor standard` entfernt nur die
Gesprächswahl; dann gilt der Motor des Agenten, sonst der Standard. Der Befehl wählt einen Motor,
kein Modell. Mit Ersatzstufen springt bei einem Limit oder Ausfall die nächste
freie Stufe ein; danach bleiben Ersatzmodelle mit eingeschränktem
Werkzeugumfang, etwa über OpenRouter oder Ollama (`tybo setup modelle`).
`/motor` erklärt die aktuelle Wahl, `/motor werkzeuge` zeigt Bestand und
Lücken. `/motor auto an` und `/motor auto aus` steuern den Wechsel an der
Prozentschwelle; Einspringen bei Fehlern bleibt aktiv. `/motor pruefen` misst
neu und bewertet Sperren, erzwingt aber keine Freigabe bei einem frischen
hohen Stand. Einrichtung und Rückkehr:
[Ersatzstufen und Automatik](erweiterungen.md#ersatzstufen-und-automatik).
Was bei Codex und OpenCode einzurichten ist, steht in
[Störungen beheben](troubleshooting.md#codex-als-motor).

---

## Kann ein Ersatzmodell etwas merken oder mich später erinnern?

Verlass dich dafür nicht auf eine freundliche Zusage. Ersatzmodelle sollen
ausdrücklich sagen, dass sie nichts merken und keine Erinnerung anlegen
können, und dich bitten, den Auftrag später zu wiederholen. Sie kennen die
Kurzrolle des gewählten Agenten und den bisherigen Gesprächskontext.

Bei klaren Aufträgen wie „merk dir das“ oder „erinnere mich um 17 Uhr“ steht
vor „(Antwort über ...)“ zusätzlich: **„Hinweis: Das Ersatzmodell hat nichts
gespeichert.“** Wiederhole den Auftrag, sobald wieder ein Motor antwortet.
Der Hinweis bleibt im Verlauf, damit der nächste Motor ihn ebenfalls sieht.
Eine Frage wie „was hast du dir gemerkt?“ bekommt diesen Zusatz nicht.

Schreibt ein Ersatzmodell trotzdem eine Speicheranweisung, gilt das normale
Merk-Tor. Dann entfällt der Zusatz: Entscheidend sind die gesonderte
Quittung, ein noch zu bestätigender Vorschlag oder eine Fehlermeldung.
Das Fehlen des Zusatzes allein bestätigt keine Speicherung, denn auch die
Erkennung der Formulierungen hat Grenzen. Im Browser verwenden Ersatzmodelle
die Web-Formatierung, in Telegram dessen Regeln.

---

## Wie bekomme ich Updates?

Mit demselben Befehl wie bei der Installation:
`curl -fsSL https://tybo.ai/install | sh`. Er holt den neuen Stand in den
vorhandenen Ordner, lässt `.env`, `config/` und `data/` in Ruhe und ändert
nichts, wenn du Dateien im Ordner selbst geändert hast. Bringt das Update
neue Tabellen mit (der Installer sagt es am Ende), vorher `tybo setup
datenbank` ausführen; in der Cloud braucht das ein frisches Zugangstoken,
Supabase auf diesem Rechner holt es beim nächsten `tybo datenbank start`
selbst nach. Danach den Bot neu starten, in der WebUI mit „Neustart
anfordern“. Vergessen ist nicht schlimm: Der Bot prüft beim Start, ob
Migrationen fehlen, und meldet sich dann einmal; `tybo pruefen` zeigt es in
der Zeile „Schema“. Was sich geändert hat, steht in
[CHANGELOG.md](../CHANGELOG.md).

---

## Mehr

- [Einrichtung](einrichtung.md)
- [Erweiterungen](erweiterungen.md)
- [Störungen beheben](troubleshooting.md)
- [Architektur](architecture.md)
