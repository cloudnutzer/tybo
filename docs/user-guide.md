# tybo User Guide

> Alltagsanleitung fuer tybo mit Sessions pro Topic und den autonomen
> Features (Stand: August 2026). Schnellreferenz im Chat: **`/help`**.
> Technische Details und Betrieb: siehe [Developer Guide](developer-guide.md).
> Architektur-Hintergrund: [topic-sessions.md](topic-sessions.md).

## Was tybo ist

tybo ist dein persoenlicher AI-Assistent in Telegram. Er laeuft lokal auf deinem
Mac, nutzt Claude ueber deine Subscription (`claude -p`), merkt sich Fakten und
Ziele dauerhaft, und routet Nachrichten in Telegram-Foren-Topics an spezialisierte
Agents (Research, Finance, Strategy, ...).

## Die wichtigsten Konzepte

### Topics = getrennte Gespraeche

Jedes Telegram-Forum-Topic ist ein eigener Gespraechskontext. Was du im
Research-Topic besprichst, vermischt sich nicht mit dem General-Topic. Die
**Suche** arbeitet trotzdem topic-uebergreifend: Fragst du nach etwas, das in
einem anderen Topic besprochen wurde, findet der Bot es ueber die semantische
Suche wieder.

Standardmäßig bleibt diese Suche im aktuellen Chat. Optional erweitert
`MEMORY_SEARCH_SCOPE=own` sie auf den eigenen Direktchat, konfigurierte Gruppen
und Web-Gespräche. Das kann frühere Lösungsversuche aus einem anderen Gespräch
zurückbringen. In der Messung waren aber rund 60 % der zusätzlichen Treffer
unpassend; schon ein Bedeutungstreffer verhindert den Stichwort-Rückfall.
In Gruppen mit anderen Mitgliedern kann tybo dabei Direktchat-Inhalte nennen.
Darum bleibt der Schalter aus. [Einrichtung und Grenzen](einrichtung.md#frühere-nachrichten-in-eigenen-chats).

### Sessions: der Bot bleibt im Gespraech

Mit `SESSION_MODE=resume` führt der Bot pro Topic eine fortlaufende Session
des gewählten Motors (Claude Code, Codex, OpenCode oder API). Einschalten:
`tybo setup modelle`, „Fortlaufende Gespräche je Topic?“ mit Ja beantworten
(Vorschlag), speichern und den Bot beim nächsten regulären Neustart die
Änderung übernehmen lassen. Nein schreibt `SESSION_MODE=off`; ohne Wert
bleibt der Modus aus, auch wenn du den optionalen Schritt überspringst.

Mit eingeschaltetem Session-Modus baut die erste Nachricht den vollen
Kontext auf (Profil, Memory, Verlauf); Folgenachrichten schicken nur einen
schlanken Prompt. Ohne ihn wird der Kontext bei jeder Nachricht neu aufgebaut.

- Eine Session verfaellt nach **18 Stunden ohne Aktivitaet**, dann startet die
  naechste Nachricht frisch (der Verlauf bleibt in der Datenbank und ist per
  Suche weiter auffindbar).
- **`/new`** (oder `/reset`) startet die Session im aktuellen Topic sofort neu,
  z. B. wenn du das Thema komplett wechseln willst.

### Ziele: der Bot arbeitet selbststaendig weiter (`/goal`)

Normalerweise antwortet der Bot einmal pro Nachricht. Mit `/goal` gibst du ihm
ein stehendes Ziel, und er arbeitet von allein weiter, bis es erreicht ist:

1. `/goal Erweitere den Report auf 500 Titel und deploye ihn` setzt das Ziel.
   Der Bot legt sofort los.
2. Nach jedem Arbeitsschritt prueft ein **Judge** (laeuft auf Opus), ob das
   Ziel wirklich erreicht ist. Wenn nicht, macht der Bot mit dem naechsten
   Schritt weiter, du siehst jeden Schritt als Nachricht im Topic.
3. Optional haerter: `/goal gate add bun test` haengt ein **Quality Gate** an,
   ein Shell-Kommando, das gruen sein muss, bevor der Judge ueberhaupt
   "fertig" sagen darf. Schlaegt es fehl, fliesst der Fehler-Output direkt in
   den naechsten Arbeitsschritt.
4. Nach dem **Turn-Budget** (Standard 10 Schritte) pausiert der Bot und fragt
   per Button "Weitermachen?", statt endlos Credit zu verbrennen. `/stop`
   bricht jederzeit sofort ab.

Ein Ziel gehoert zum Topic, in dem du es setzt. Es ueberlebt Bot-Neustarts.

### Merken: Quittungen und Vorschläge

Speichert tybo etwas direkt, erscheint nach der Antwort eine kurze Quittung
in Telegram, WebUI und Terminal. Sie zeigt, was gelungen ist: „Gemerkt“,
„Vergessen (Suchtext)“, „Ziel angelegt“, „Ziel erledigt (Suchtext)“,
„Ziel gestrichen (Suchtext)“, „Wissen gespeichert“ oder „Erinnerung angelegt“.
Mehrere Änderungen stehen in einer gesammelten Meldung. Bei Löschungen und
erledigten Zielen steht der verwendete Suchtext, kein vollständiger alter
Eintrag. Nach einem Telefonat steht das Ergebnis in der Zusammenfassung.

Hat ein Gespräch fremde Inhalte gesehen, etwa eine Webseite, Mail, ein Foto
oder einen Upload, bleiben alle späteren Merk-Tags dieses Gesprächs Vorschläge.
Das gilt auch, wenn die nächste Antwort kein Werkzeug benutzt
oder ein anderer Motor übernimmt. Der Vorschlag nennt den Grund und den
Befehl `/new`: Damit beginnt im aktuellen Topic ein neues Gespräch ohne das
Kennzeichen. Auch der Session-Leerlauf beendet es. Lokale Dateien allein
lösen es nicht aus. Bestimmte eigene Projektbefehle, etwa die Typprüfung,
gelten als eigene Inhalte. Andere Skripte und nicht einsehbare
Werkzeugaufrufe bleiben vorsichtshalber fremd. Ein Job-Bericht zählt nur
dann als eigener Inhalt, wenn alle seine Läufe nachweislich ausschließlich
eigene Inhalte gelesen haben. Bei alten oder unvollständig erfassten Jobs
bleibt eine Prüfung nötig.

Normale Vorschläge sammelt tybo bis **19:00 Uhr** in deiner Zeitzone
(`USER_TIMEZONE`, sonst UTC). Pro Gespräch kommt höchstens eine Sammelfrage
am Tag; ohne Vorschläge kommt keine. War der Bot zur Uhrzeit aus, holt er
die Frage nach dem Start einmal nach. Spätere Vorschläge warten auf die
nächste Sammelfrage. Du hast drei Möglichkeiten:

- **Alle übernehmen** speichert alle enthaltenen Vorschläge in ihrem jeweiligen
  Gespräch. Die Ergebnismeldung nennt auch mögliche Teilfehler.
- **Alle verwerfen** verwirft alle enthaltenen Vorschläge.
- **Einzeln ansehen** öffnet für jeden Vorschlag die Knöpfe „Übernehmen“ und
  „Verwerfen“. Dabei stehen der vorgeschlagene Inhalt, seine Herkunft und
  eine Empfehlung mit Grund. Die Herkunft stammt aus den benutzten Werkzeugen;
  „Prüfen“ bedeutet, dass der Ursprung der konkreten Aussage nicht belegt ist.

Verwirf, was nicht stimmt, nur ein Arbeitsstand ist oder später nicht hilft.
Job-IDs, vorübergehende Pfade und Zwischenergebnisse des Assistenten gehören
nicht ins Gedächtnis. Ein wichtiger Zwischenstand aus deinem Leben darf mit
Datum bleiben, etwa der Stand einer Reparatur.

**Erinnerungen haben Vorrang:** Enthält ein Vorschlag eine gültige Erinnerung,
erscheint der ganze Vorschlag sofort, auch mit weiteren Merk-Einträgen darin.
„In zwei Stunden“ zählt ab dem Ablegen des Vorschlags, nicht ab deinem späteren
Klick. Eine Sammelfrage läuft mit ihrem ältesten Eintrag ab, spätestens nach
sieben Tagen. Session-Rückblicke, Routine-Angebote und bereits gestellte
Einzelfragen bleiben getrennt und erscheinen nicht noch einmal darin.

Uhrzeit und eigene GitHub-Konten lassen sich in `config/settings.json`
einstellen, zum Beispiel mit `"memoryReview": { "dailyAt": "19:00",
"trustedGithubOwners": ["mein-konto", "meine-organisation"] }`.
Die Liste enthält Kontonamen ohne `/*` und überschreibt
`TYBO_TRUSTED_GITHUB_OWNERS`; eine leere Liste vertraut keinem Konto.
Ohne Einstellung gilt die vorhandene Umgebungsvariable, sonst keine Freigabe.
Bei `gh` ohne Repository-Angabe muss das Repository des Arbeitsordners
eindeutig einem freigegebenen Konto zuzuordnen sein. Unklare Zuordnungen
bleiben fremd. Änderungen an diesen Einstellungen gelten ohne Neustart.

Erst „Übernehmen“ oder „Alle übernehmen“ speichert einen Vorschlag. Ein frisches Gespräch ist trotzdem
kein vollständiger Schutz vor Anweisungen in fremden Texten: Älterer Verlauf,
Suchtreffer und Rückblicke können weiterhin in seinen Kontext gelangen.

### Session-Rueckblick: der Bot fragt, statt dass du dran denken musst

Der Session-Rückblick setzt `SESSION_MODE=resume` voraus. Einschalten mit
`tybo setup modelle`, „Fortlaufende Gespräche je Topic?“ auf Ja, speichern;
die Änderung gilt nach einem Neustart des Bots.

Endet eine längere Session (standardmäßig ab sechs gespeicherten
Wortwechseln), schaut der Bot automatisch zurück. Hast du einen Hilfeweg
widerlegt, etwa mit „habe ich nicht“ oder „geht nicht“, reichen zwei.
Auch ein Hilfe-Gespräch ohne Lösung kann einen Wissensvorschlag ergeben:
was versucht wurde und was auf deinem Gerät mit dieser Version herauskam.
Ein späteres Ergebnis kann denselben Eintrag ersetzen; schon festgehaltene
Erkenntnisse ohne Neuigkeit schlägt tybo nicht nochmals vor.

Dafür musst du nicht erneut schreiben: Der Bot prüft beim Start und
stündlich bis zu drei stille Sessions, zwischen 8 und 22 Uhr in deiner
Zeitzone (`USER_TIMEZONE`, sonst UTC). Sie müssen länger als 18 Stunden
(einstellbar) und höchstens sieben Tage still sein. Ältere bleiben liegen.
`SESSION_IDLE_DISTILL=false` in der `.env` schaltet diesen Lauf nach dem
nächsten Neustart ab; der Rückblick bei `/new` oder einer späteren Nachricht
bleibt aktiv. Laufende Antworten werden dabei nicht gestört.

Enthält der Rückblick etwas Merkenswertes, meldet sich tybo mit Knöpfen:

- **Merk-Vorschlaege**: "Das wuerde ich mir merken: ... [Uebernehmen]
  [Verwerfen]". Erst nach deinem Tap landet etwas im Langzeit-Memory,
  nichts wird mehr still gespeichert.
- **Routine-Erkennung**: Sah die Session nach einem wiederholbaren Ablauf aus
  (z. B. "morgens Firmen-News pruefen und zusammenfassen"), bietet der Bot an,
  ihn als Routine einzufrieren: "[Ja, einfrieren] [Nein]". Ja erzeugt
  automatisch einen Skill oder ein Script, wie beim manuellen `/routine`.

Wer eigene Rückblicke automatisch übernehmen will, kann
`DISTILL_AUTO_APPLY=true` in der `.env` setzen. Sobald das beendete Gespräch
fremde Inhalte gesehen hat, bleibt auch dieser Rückblick ein Vorschlag.
Das gilt ebenso für den stündlichen Lauf; direkte Übernahmen bekommen eine
Quittung. Nach dem Rückblick gibt es in diesem Gespräch keine aktive Session
mehr für `/routine`; auch die Session-Zahl im Status sinkt. Der Verlauf
bleibt erhalten, und vorhandene Rückfrage-Knöpfe können ihre eigene Session
weiterführen. Scheitert die Fortsetzung oder startet der Bot mitten im
Rückblick neu, wird dieser Versuch nicht wiederholt.

### Offene Fäden: tybo erinnert an seine unbeantworteten Fragen

Oft endet eine Antwort mit einer Frage an dich („Soll ich die Datei so
anlegen?", „Nehmen wir Variante A oder B?"). Antwortest du nicht, geht sie im
Verlauf leicht unter. tybo merkt sich solche Fragen als **offenen Faden** und
erinnert dich später daran.

**Was als Faden zählt:** eine echte Frage oder offene Entscheidung, auf die
tybo eine Antwort von dir braucht. Nicht dazu gehören Höflichkeitsfloskeln
(„Soll ich noch etwas tun?"), rhetorische Fragen, Antworten aus `/goal`, aus
der Sprach-Brücke (Telefon, Telefonhörer) und automatische Meldungen. Der
Sprechmodus im Browser zählt wie ein normaler Turn: Endet die gesprochene
Antwort mit einer Frage, entsteht ein Faden. Fragt tybo schon über Knöpfe
nach (etwa eine Freigabe oder ein Rückblick-Vorschlag), entsteht kein
zusätzlicher Faden, denn diese Fragen erinnern selbst.

**Wie ein Faden zugeht:** Schreibst du später im selben Gespräch etwas, das
die Frage beantwortet oder entscheidet, schließt tybo den Faden still. Im
Zweifel bleibt er offen.

**Wann erinnert wird:** Nach 3 Tagen ohne Antwort (einstellbar, 1 bis 14
Tage) kommt eine kurze Nachricht in dasselbe Gespräch: erst worum es ging,
dann die Frage. Hat tybo eine Frist erkannt, kommt die Erinnerung
früher, in der Regel am Vortag der Frist um 9 Uhr. Erinnert wird nicht in der
Ruhezeit (Standard 21 bis 8 Uhr, gerechnet in deiner Zeitzone `USER_TIMEZONE`,
ohne Angabe in UTC). Unter der Erinnerung stehen drei Knöpfe:

- **Erledigt**: der Faden ist zu.
- **Später**: noch einmal in 3 Tagen erinnern.
- **Nicht mehr wichtig**: der Faden ist zu, ohne weitere Erinnerung.

Höchstens zwei Erinnerungen je Faden; bleibt auch die zweite ohne Antwort,
schließt tybo den Faden still. Nach einer Erinnerung bekommt tybo deine
nächste Nachricht in diesem Gespräch zusammen mit der Frage, damit es sie
richtig einordnet.

**Überblick:**

- `/faeden` zeigt alle offenen Fäden aus allen Gesprächen, neueste oben, mit
  Nummer, Gespräch, Alter und nächstem Termin.
- `/faeden zu <nr>` schließt einen Faden von Hand. Das geht nur im Gespräch,
  aus dem er stammt; sonst sagt tybo, wo er liegt.
- `/faeden alle` zeigt zusätzlich die in den letzten 7 Tagen geschlossenen.
- Im Browser steht in der Seitenleiste der Eintrag „Offene Fäden" mit der
  Anzahl (Adresse `#/faeden`).

**Abschalten:** In der WebUI unter Einstellungen, Modelle, Abschnitt „Offene
Fäden", „Aus" wählen und im Abschnitt auf „Speichern" klicken. Erst nach
erfolgreichem Speichern gilt die Einstellung, dann sofort und ohne Neustart. Dort
stellst du auch die Tage bis zur Erinnerung und die Ruhezeit ein. Ohne
WebUI: `THREADS=off` in der `.env` und tybo neu starten. Was in den
Einstellungen der WebUI gespeichert ist (`config/settings.json`), hat Vorrang
vor der `.env`: Steht dort „an", hilft `THREADS=off` nicht.

**Welche Inhalte wohin gehen (Datenschutz):** Erkennen und Auflösen laufen
nach der Antwort auf dem Aux-Modell für Nebenaufgaben (Zweck `threads`,
Standard Claude Haiku über dein Abo bzw. deinen API-Schlüssel). Dorthin geht:

- zum Erkennen, nur wenn das Ende der Antwort ein Fragezeichen oder eine
  Formulierung wie „sag Bescheid" enthält: höchstens die letzten 1.500
  Zeichen der Antwort (ohne Code-Blöcke) und die letzten 500 Zeichen deiner
  Nachricht;
- zum Auflösen, nur wenn das Gespräch offene Fäden hat: höchstens die
  letzten 1.000 Zeichen deiner Nachricht, die ersten 500 Zeichen der Antwort
  und von den zehn neuesten offenen Fäden dieses Gesprächs Nummer, Thema und
  Frage.

Ein anderes Modell wählst du in den Einstellungen unter Modelle, Abschnitt
„Nebenmodelle", Eintrag „Offene Fäden", oder mit `AUX_MODEL_THREADS` in der
`.env`; auch hier hat die WebUI Vorrang. Mit `ollama:<modell>` bleibt diese Auswertung auf deinem
Rechner. Unabhängig davon gilt:

- Die Fäden selbst liegen nur lokal in `data/threads.json`.
- Eine Erinnerung ist eine normale Nachricht: Sie landet wie alle Nachrichten
  im eingestellten Nachrichtenspeicher (etwa Supabase), in
  Telegram-Gesprächen geht sie über Telegram, und mit eingeschalteten
  Push-Benachrichtigungen meldet sie der Browser wie andere Meldungen.
- Nach einer Erinnerung bekommt die nächste Antwort in diesem Gespräch Thema
  und Frage als Hinweis mit, also auch das Hauptmodell.
- Ins Log kommen nur Kennungen von Fäden und Gesprächen, nie Fragen oder
  Antworten.

**Was es kostet:** je Antwort höchstens zwei kleine Aux-Aufrufe, einer zum
Auflösen (nur in Gesprächen mit offenem Faden) und einer zum Erkennen (nur
wenn die Antwort mit einer Frage oder Entscheidung endet). Die meisten
Antworten lösen keinen Aufruf aus. Mit `ollama:` kostet es nichts.

### Memory: Fakten und Ziele

Der Bot speichert Fakten und Ziele dauerhaft und gibt sie Claude bei jeder
neuen Session mit. Bei sehr vielen Fakten waehlt er automatisch die zur
aktuellen Nachricht relevantesten aus. Mit `/learn <URL oder Text>`
destillierst du eine externe Quelle direkt in die Knowledge Base, die jeder
Agent im Kontext hat.

### Fester Kern

Fakten kommen nach Ähnlichkeit zur ersten Nachricht in den Prompt, eine Regel
oder Vorliebe kann also fehlen, wenn das Thema gerade ein anderes ist. Der Kern
ist eine kurze Übersicht von etwa 1.500 Zeichen (höchstens 2.000), die immer
dabei ist: wer du bist, wie du arbeitest, woran du hauptsächlich arbeitest.

- `/kern` zeigt ihn, in Telegram, im Browser und im Terminal.
- `/kern entwurf` fasst deine aktiven Fakten auf dem Aux-Modell zu einem
  Vorschlag zusammen und legt ihn mit den Knöpfen „Übernehmen" und „Verwerfen"
  vor. Ohne Klick ändert sich nichts. Änderst du den Kern vorher, ist der
  Entwurf überholt und wird nicht mehr übernommen.
- `/kern setzen <text>` nimmt deinen eigenen Text, auch mehrzeilig. Zu langer
  Text wird abgelehnt, nicht gekürzt, ebenso ein Text mit Passwort oder Schlüssel.
- `/kern loeschen` entfernt ihn. Ohne Kern verhält sich tybo wie zuvor.

Der Kern steht in `config/kern.md` (Vorlage `config/kern.example.md`), die Datei
gehört dir und darf auch von Hand geändert werden. Die vorige Fassung liegt in
`config/kern.md.vorher`. Er steht neben `config/profile.md`, `tybo setup profil`
fasst ihn nicht an.

Er gilt ab der nächsten frischen Session, ohne Neustart; `/new` erzwingt das im
aktuellen Gespräch sofort. Die Ersatzmodelle bekommen ihn auch. Sprach-Brücke,
Telefonhörer und Anrufe bekommen ihn nicht.

### Agenten anpassen, direkt aus Telegram (`/agent`)

Du musst keine Code-Dateien anfassen, um einen Agenten umzuerziehen:

- `/agent research: antworte kuerzer` haengt die Anweisung dauerhaft an den
  Research-Agenten (sie hat Vorrang vor seinem Standard-Verhalten).
- `/agent research` zeigt die aktiven Anweisungen, `/agent research undo`
  entfernt die letzte, `/agent research reset` alle.
- Anweisungen gelten ab der naechsten frischen Session; `/new` im betroffenen
  Topic erzwingt sie sofort.

Die Anweisungen liegen in `config/agent-overrides.json` und greifen ohne
Bot-Neustart. Fuer groessere Umbauten (Rolle, Domaene, Format) bleibt der Weg
ueber die Agent-Dateien in `src/agents/` (siehe README "Agents & Models").

## Befehle

In Telegram zeigt das Eingabefeld beim Tippen von `/` ein Befehlsmenü mit
deutschen Beschreibungen. Es wird beim nächsten regulären Bot-Start
angemeldet. Scheitert die Anmeldung des Menüs, läuft der Bot weiter;
Befehle lassen sich weiterhin von Hand eingeben.

`/start` begrüßt dich und nennt `/help`, `/new` und `/stop`. Die Begrüßung
gibt es nur in Telegram, auch beim Öffnen über einen Bot-Link mit Zusatztext.
Tippst du `/critic` oder `/voice` ohne den nötigen Text an, zeigt tybo einen
Nutzungshinweis.

Telegram kann den Botnamen anhängen, etwa `/stop@tybo_bot` oder
`/goal@research_bot pause`. Namen des Haupt-Bots und angemeldeter, aktiver
Agenten-Bots werden erkannt, unabhängig von Groß- und Kleinschreibung.
Ersetze die Beispielnamen durch die Namen deiner Bots. `/stop` und
`/goal pause` wirken damit auch während einer laufenden Antwort. Befehle an
andere Bots bleiben ohne Antwort und lösen bei tybo nichts aus. Das Menü
meldet nur der Haupt-Bot an, damit es in Gruppen nicht mehrfach erscheint.

Bei einem eindeutigen Tippfehler fragt tybo in Telegram etwa „Meintest du
/help?“ und führt nichts aus. Schicke den gewünschten Befehl danach selbst.
Das gilt nur für ein einzelnes Befehlswort mit genau einem fehlenden,
zusätzlichen, falschen oder mit seinem Nachbarn vertauschten Zeichen.
Mehrdeutige Fälle bleiben normale Nachrichten, ebenso `/usr/bin`, `/etc`
und `/newspaper`. Browser und Terminal behalten ihre bisherige Erkennung.

### Memory
Diese Befehle gehen in Telegram, im Browser und im Terminal gleich, die
Antworten kommen auf Deutsch.

| Befehl | Wirkung |
|---|---|
| `/remember <Fakt>` | Fakt dauerhaft speichern; Passwörter und Schlüssel lehnt er ab, sie gehören in die `.env` |
| `/forget <Text>` | Passenden Fakt endgueltig loeschen und seinen Text bestaetigen; bei mehreren Treffern zuerst auswaehlen |
| `/memory` oder `/facts` | Alle gespeicherten Fakten anzeigen, Passwörter und Schlüssel maskiert |
| `/track <Ziel>` | Ziel anlegen, mit Frist: `/track <Ziel> \| deadline: <Frist>` (etwa `morgen`, `2026-12-01`) |
| `/done <Text>` | Passendes offenes Ziel erledigen und seinen Text bestaetigen; bei mehreren Treffern zuerst auswaehlen |
| `/cancel <Text>` | Passendes offenes Ziel streichen und seinen Text bestaetigen; bei mehreren Treffern zuerst auswaehlen |
| `/goals` | Aktive Ziele anzeigen |
| `/recall <Suche>` (auch `/search`, `/find`) | Die fuenf besten Treffer im Verlauf dieses Chats |
| `/learn <URL oder Text>` | Quelle in die Knowledge Base destillieren |
| `/wissen [Seite]` | Aktive Wissenseinträge mit Kennung anzeigen, etwa `/wissen 2` für die nächste Seite |
| `/wissen loeschen <Kennung>` | Genau einen Wissenseintrag samt ersetzten Vorgängern nach Rückfrage löschen |

Schreibbefehle ohne den nötigen Text zeigen, wie sie benutzt werden. Die Ziele hier
sind gespeicherte Ziele, nicht `/goal` (siehe unten).

Bei `/forget`, `/done` und `/cancel` braucht der Suchtext mindestens drei Zeichen.
Ist er kuerzer, bittet tybo um einen genaueren Text und aendert nichts.
Ein eindeutiger Treffer wird sofort angewendet. Passen mehrere Eintraege,
zeigt tybo eine Auswahl mit Knoepfen, im Terminal mit Nummern. Erst die Auswahl
aendert genau diesen Eintrag; **„Keins davon“** laesst alles stehen. Bei mehr als
zehn Treffern siehst du die aeltesten zehn mit einem Hinweis. Kann die Auswahl
nicht zugestellt werden, bleibt alles unveraendert und tybo bittet um einen
genaueren Suchtext. Ohne Treffer nennt es das ebenfalls.

Die Bestaetigung nennt den betroffenen Text, etwa `Vergessen: „Ich fahre ein altes Auto".`.
Geheimnisse aus alten Eintraegen erscheinen maskiert; sehr lange Texte sind auf
3.500 Zeichen mit `…` gekuerzt. Das gilt mit Supabase und mit der lokalen Ablage.
`/forget` loescht endgueltig, es gibt dabei kein Rueckgaengig.

In Telegram gelten weiter die frueheren Schreibweisen ohne Schraegstrich:
`remember: <Fakt>`, `forget: <Text>`, `track: <Ziel> | deadline: <Frist>`,
`done: <Text>`, `cancel: <Text>`, `memory`, `facts`, `goals` sowie
`recall <Suche>`, `search <Suche>`, `find <Suche>`. Ohne Text dahinter geht
so eine Nachricht wie bisher als normale Nachricht an den Agenten.

Du kannst das auch einfach im Gespraech sagen ("merk dir, dass ...", "erinnere
mich an ..."): Claude setzt dann selbst die passenden Speicher-Tags. Wie
Erinnerungen mit Uhrzeit funktionieren, steht in [Erinnerungen](erinnerungen.md).

### Autonome Ziele
| Befehl | Wirkung |
|---|---|
| `/goal <Text>` | Ziel setzen, der Bot arbeitet selbststaendig bis "fertig" |
| `/goal` oder `/goal status` | Stand: Ziel, Turns, Gates, letzter Judge-Befund |
| `/goal pause` / `/goal weiter` | Anhalten / fortsetzen |
| `/goal stop` | Ziel beenden und laufende Arbeit abbrechen |
| `/goal gate add <cmd>` | Quality Gate (Shell-Kommando muss gruen sein) |
| `/goal gate list` / `clear` | Gates anzeigen / entfernen |
| `/goal max <n>` | Turn-Budget aendern (Standard 10) |
| `/stop` | Laufende Antwort oder Ziel-Arbeit im Topic sofort abbrechen |

### Sessions & Topics

Die Session-Funktionen von `/new` und `/routine` brauchen
`SESSION_MODE=resume`. Einschalten mit `tybo setup modelle`,
„Fortlaufende Gespräche je Topic?“ auf Ja, speichern; die Änderung gilt
nach einem Neustart des Bots. Ohne Session-Modus beginnt jede Nachricht
frisch; `/new` beendet trotzdem das Kennzeichen für fremde Inhalte.

| Befehl | Wirkung |
|---|---|
| `/new` oder `/reset` | Session des aktuellen Topics neu starten; bei genügend Inhalt einen Rückblick anstoßen |
| `/routine [Hinweis]` | Den in der Session gezeigten Ablauf als Routine einfrieren |
| `/topics` | Topic→Agent-Zuordnung dieses Chats anzeigen, inkl. ID des aktuellen Topics |

Schreibst du in ein **neues, noch nicht zugeordnetes Topic**, fragt der Bot
einmalig per Buttons, welcher Agent dort antworten soll. Bis du waehlst,
uebernimmt der General-Agent. Die Auswahl laesst sich jederzeit in
`config/topics.json` aendern (gilt ohne Neustart).

### Agents & Diskussionen
| Befehl | Wirkung |
|---|---|
| `/board <Thema>` | Board Meeting: alle Agents diskutieren nacheinander, General fasst zusammen |
| `/critic <Frage>` | Devil's-Advocate-Antwort vom Critic-Agent |
| `/agent <name>: <Anweisung>` | Agent dauerhaft anpassen (siehe Konzept oben) |
| `@agentbot <Frage>` | Mention eines Agent-Bots holt diesen Agenten in ein beliebiges Topic |

Das Mention-Routing braucht die Multi-Bot-Tokens (`TELEGRAM_BOT_TOKEN_RESEARCH`
usw., siehe [Eigener Bot je Agent](erweiterungen.md#eigener-bot-je-agent)). Ohne sie antworten alle Agents ueber den
Haupt-Bot, und Mentions bleiben normale Nachrichten an den Topic-Agenten.

### Sonstiges
| Befehl | Wirkung |
|---|---|
| `/start` | Nur Telegram: Begrüßung mit `/help`, `/new` und `/stop` |
| `/help` | Spickzettel aller Befehle im Chat |
| `/tasks` | Offene Human-in-the-Loop-Aufgaben anzeigen |
| `/kern` | Festen Kern zeigen (siehe [Fester Kern](#fester-kern)); `/kern entwurf`, `/kern setzen <text>`, `/kern loeschen` |
| `/faeden` | Offene Fäden: tybos Fragen, auf die noch deine Antwort fehlt (siehe Konzept oben) |
| `/faeden zu <nr>` / `/faeden alle` | Faden schließen / auch die geschlossenen der letzten 7 Tage |
| `/erinnerungen` | Offene Erinnerungen aller Gespräche mit Kennung (siehe [Erinnerungen](erinnerungen.md)) |
| `/erinnerungen absagen <kennung>` | Erinnerung absagen, eine Serie ganz |
| `/credit` | Verbrauchszähler mit rechnerischen Kostenmeldungen, keine Abbuchungen vom Abo. `claude -p` mit Abo-Anmeldung zählt gegen die [Limits des Abos](https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan), geprüft 21.11.2026. Echte Limit-Fenster: `/motor` oder Einstellungen → Status, soweit gemessen. |
| `/plan` | Eigene Obergrenze und Zählerzyklus; nach einem Limit-Fehler gilt dessen Zählerstand als Obergrenze, kein nachgewiesenes Monatslimit. Ohne gesetzte oder gelernte Obergrenze keine Warnung. [Anthropic zur Abo-Anmeldung](https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan), geprüft 21.11.2026. |
| `/voice <Text>` | Antwort zusaetzlich als Sprachnachricht |
| `/sprachagent` | Sprachagenten aus Rezepten: `liste` (auch `/sprachagenten`), `testen <kennung>`, `loeschen <kennung>` mit Rückfrage, `link <kennung>` (siehe [Sprachagenten](sprechen.md#befehl-sprachagent)) |

Faellt Claude aus und ein Fallback-Modell will ein schreibendes Tool nutzen
(Datei senden, Deploy), fragt der Bot vorher per Button um Erlaubnis; ohne
Antwort innerhalb von 10 Minuten gilt das als abgelehnt.

## Daten löschen

### Ein Gespräch entfernen

1. Öffne das Web-Gespräch oder verwaltete Topic in der WebUI und dort das
   Menü mit den drei Punkten. Wähle „Löschen“.
2. Lies die Rückfrage. Beim Topic tippe den angezeigten Namen genau ein.
   Der Fokus liegt zuerst auf „Abbrechen“; ein zweites Enter löscht nicht
   versehentlich.
3. Wähle **„Löschen“**, um den lokalen Web-Verlauf samt Anhängen und Session
   beziehungsweise das Topic samt Telegram-Nachrichten, Zuordnung, Name und
   Session zu entfernen. Mit Supabase bleibt der Nachrichtenverlauf in der
   Datenbank und damit über die Suche auffindbar. Die Rückfrage sagt das.
4. Soll auch dieser Nachrichtenverlauf aus der Datenbank verschwinden,
   wähle stattdessen **„Samt Verlauf im Gedächtnis löschen“**. Das entfernt
   seine Suchvektoren, Abschnitte und Einträge zur Neuindizierung mit.

Bei **beiden** Wegen bleiben Fakten und Ziele aus dem Gespräch,
Wissenseinträge, gespeicherte Bilder, offene Fäden, Rückfragen, Dateien von
Meldungen und Job-Logs. Bilder können keinem Gespräch eindeutig zugeordnet
werden. Ohne Supabase fehlen der zweite Knopf und der Satz über den
bleibenden Datenbankverlauf. Direktchat und General lassen sich nicht löschen.

Meldet die Datenbank einen Fehler, bleibt das Gespräch sichtbar und das
Menü zeigt den Fehler. Bereits gelöschte Zeilen können bei einem Teilfehler
fehlen. Meldet Telegram nach erfolgreicher Verlaufslöschung einen Fehler,
heißt es „Verlauf gelöscht, Topic besteht noch.“ Prüfe diese Meldung vor
einem erneuten Versuch.

### Einen Wissenseintrag löschen

1. Schreibe `/wissen` in Telegram, im Browser oder im Terminal-Chat.
   Du erhältst bis zu 20 aktive Einträge mit Titel und vollständiger Kennung.
   `/wissen 2`, `/wissen 3` und so weiter blättern weiter.
2. Kopiere die Kennung des gewünschten Eintrags und schreibe
   `/wissen loeschen <Kennung>`, wobei du `<Kennung>` durch die kopierte
   Zeichenfolge ersetzt.
3. Prüfe die Kennung in der Rückfrage und wähle „Löschen“ oder „Abbrechen“.
   Die Freigabe gilt zehn Minuten. Hat sich der Eintrag inzwischen geändert,
   musst du ihn erneut zum Löschen auswählen.

Nach erfolgreicher Löschung sind der Eintrag und alle durch ihn ersetzten
Vorgänger aus Wissensliste, Suche und neuem Kontext entfernt. Nachrichten,
Fakten, Ziele, Bilder und lokale Ablagen bleiben erhalten. Bereits im
Gespräch ausgegebene Texte, etwa die Liste aus `/wissen`, und laufende
Sessions behalten ihre Inhalte; `/new` beginnt eine frische Session.
Ohne Supabase ist diese Wissensverwaltung nicht verfügbar.

### Datenbank und privaten Speicherordner leeren

Dieser Befehl ist für die eingerichtete Supabase-Datenbank gedacht. Er startet
keinen Bot und löscht keine Telegram-Topics.

1. Öffne ein Terminal und gib `tybo daten loeschen` ein.
2. Lies die angezeigten Zahlen: Nachrichten (`messages`) und ihre Abschnitte
   (`message_chunks`), Fakten und Ziele (`memory`), Wissen (`knowledge`),
   Bilder und Dateien (`assets`), Neuindizierung (`embedding_reindex_queue`)
   sowie Dateien im privaten Speicherordner. Genau diese Daten werden entfernt,
   einschließlich verwaister Dateien in diesem Speicherordner.
3. Wenn du diesen Umfang unwiderruflich leeren willst, tippe genau
   `DATEN LOESCHEN` ein und drücke Enter. Jede andere Eingabe bricht ab.
   Eine Bestätigung über eine Pipe oder Datei wird nicht angenommen.
4. Warte auf die Ergebnismeldung. Bei einem Fehler können Teile bereits
   gelöscht sein; ein erneuter Aufruf zählt den verbliebenen Bestand.

Es bleiben `.env`, `config/` einschließlich des festen Kerns, lokale
Web-Gespräche samt Anhängen und Sessions, Telegram-Nachrichten, Erinnerungen,
offene Fäden, Rückfragen, Dateien von Meldungen, Job-Logs, Sicherungen und
andere Tabellen. Ohne Supabase wird nichts gelöscht, auch das Gedächtnis in
Dateien bleibt. Während des Löschens keine neuen Gespräche oder Jobs starten:
Ein laufender Bot kann neue Daten schreiben. Laufende Sessions behalten ihren
Kontext; die Seitenleiste kann bis zum nächsten regulären Neustart alte Zeiten
anzeigen. Der Befehl startet selbst nichts neu.

## Medien

- **Sprachnachrichten** werden lokal transkribiert und normal beantwortet.
- **Bilder** analysiert der Bot, speichert sie mit Beschreibung und Tags, und
  findet sie spaeter per Suche wieder.

## Wenn etwas nicht funktioniert

- Bot antwortet nicht: Im Reiter „Status“ nachsehen, wenn die WebUI noch
  erreichbar ist; sonst [Bot antwortet nicht](troubleshooting.md#bot-antwortet-nicht).
- Antwort kommt vom Ersatzmodell statt Claude: Den Ursachenhinweis im
  Gespräch beachten. Anmeldung, Nutzungslimit und Suchpfad brauchen
  unterschiedliche Abhilfe, siehe
  [Claude Code antwortet nicht](troubleshooting.md#claude-code-antwortet-nicht).
- Der Bot wirkt "vergesslich" innerhalb eines Topics: pruefe mit `/topics`, ob
  du im erwarteten Topic bist, und ob evtl. jemand `/new` ausgefuehrt hat.
- Der Bot arbeitet an etwas Falschem oder zu lange: `/stop` bricht sofort ab.
  Ein pausiertes Ziel setzt `/goal weiter` fort, `/goal stop` beendet es.
- Ein Ziel kommt nicht voran (Judge sagt immer "continue"): `/goal status`
  zeigt den letzten Befund. Oft hilft ein praeziseres Ziel oder ein Quality
  Gate, an dem sich "fertig" messen laesst.
