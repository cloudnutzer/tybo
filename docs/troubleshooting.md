# Störungen beheben

Hier steht, was zu tun ist, wenn tybo nicht tut, was es soll. Gesucht wird
nach dem, was du siehst: eine Meldung, eine fehlende Antwort, ein Gedächtnis,
das leer wirkt. Jeder Abschnitt nennt zuerst das Zeichen, dann wie du
nachsiehst, was hilft und woran du merkst, dass es wieder geht.

Einen Überblick über die ganze Einrichtung gibt `tybo pruefen`. Der Bericht
zeigt je Teil, ob er in Ordnung ist, und endet mit einem Exit-Code ungleich 0,
wenn etwas fehlt. Wer `bun link` nicht ausgeführt hat, nimmt im Projektordner
`bun run setup:verify`.

Die Befehle unten laufen im Projektordner (Standard `~/tybo`), wenn nichts
anderes dabeisteht. Werte aus der `.env` gehören in keine Nachricht und in
kein Forum; wo ein Befehl einen Schlüssel braucht, liest er ihn selbst aus der
Datei.

---

## Installation

### Installation mit einem Befehl

Meldungen von `curl -fsSL https://tybo.ai/install | sh` und was hilft. Jede
Meldung des Installers beginnt mit `tybo:`. Ein `…` steht für einen Ordner
oder Programmnamen, der auf jedem Rechner anders aussieht. Vor dem Holen von
tybo kann der Installer nach deinem Ja Bun installieren oder mit `bun upgrade`
aktualisieren; der offizielle Bun-Installer schreibt Bun dabei in deine
Shell-Startdatei. Scheitert später etwas, bleibt das so. Nach der Abhilfe
denselben Befehl einfach noch einmal ausführen, er findet das vorhandene Bun
und macht dort weiter. Anleitung: [einrichtung.md](einrichtung.md#schnellweg-ein-befehl).

#### macOS: Entwicklerwerkzeuge fehlen oder Git startet nicht

**Meldung:** `tybo: Git fehlt. Es öffnet sich gleich ein Fenster von macOS: auf Installieren klicken, warten, dann diesen Befehl erneut ausführen. Öffnet sich kein Fenster: xcode-select --install`

**Abhilfe:** Auf einem frischen Mac ist `git` zunächst nur ein Platzhalter.
Der Installer ruft `git --version` auf; ohne Entwicklerwerkzeuge kann macOS
dabei ein Installationsfenster öffnen. Dort auf „Installieren“ klicken,
warten und den Installer erneut ausführen. Erscheint kein Fenster, etwa
über SSH, `xcode-select --install` ausführen. Bei beschädigten oder noch
nicht freigeschalteten Werkzeugen zuerst die Meldung von `git --version`
beheben; ein vorhandener Pfad aus `xcode-select -p` reicht nicht.

Fehlt `git` ganz im Suchpfad, erscheint stattdessen:

**Meldung:** `tybo: Git fehlt. Installieren mit: xcode-select --install, danach diesen Befehl erneut ausführen.`

**Danach:** `git --version` zeigt eine Version ohne Fehler. Bis dahin lädt
der Installer weder Bun noch tybo und legt keinen Zielordner an. Auch ein
Update bricht vor der Prüfung des vorhandenen Klons ab und verändert ihn
nicht.

#### `tybo: command not found` nach der Installation

**Symptom:** `tybo: command not found` (bash) bzw. `zsh: command not found: tybo`.
Das sagt die Shell, nicht der Installer.

**Meldung**, eine von zwei:

- `tybo: …/bin ist in diesem Terminal noch nicht im PATH. In ~/.bashrc steht schon ein Eintrag dafür: …` (danach als Rückfall die zwei Zeilen)
- `tybo: …/bin ist nicht im PATH, der Befehl tybo wird sonst nicht gefunden.`

**Abhilfe:** `bun link` legt den Befehl `tybo` in `~/.bun/bin` ab, und dieser
Ordner fehlt im `PATH` der offenen Sitzung.

- Erste Meldung: Die genannte Startdatei enthält schon einen Eintrag, meist
  vom Bun-Installer. Ein neues Terminal bzw. eine neue SSH-Sitzung öffnen oder
  die Datei neu einlesen, etwa `source ~/.bashrc`. Der Installer liest
  `~/.zshrc` (zsh) bzw. `~/.bashrc` und `~/.bash_profile` (bash) nur, er führt
  sie nicht aus. `if`-Zweige, Funktionen und spätere Zuweisungen wertet er
  nicht vollständig aus; deshalb verspricht die Meldung nicht, dass der
  Eintrag wirkt. Erst wenn `tybo` danach noch fehlt, die zwei Rückfall-Zeilen
  aus der Ausgabe eintragen.
- Zweite Meldung: Die zwei Zeilen, die der Installer darunter ausgibt, in
  `~/.zshrc` (zsh, macOS) bzw. `~/.bashrc` (bash, Linux) eintragen und ein
  neues Terminal öffnen.

Bis dahin geht im Projektordner `bun run setup` statt `tybo setup`.

**Danach:** `tybo help` zeigt die Unterbefehle.

#### Ohne lauffähige Claude CLI hält der Installer vor dem Assistenten an

**Meldung:** `tybo: tybo ist installiert. Die Einrichtung wurde noch nicht gestartet.`

**Meldung:** `tybo: Erst die Claude CLI installieren und anmelden: …, danach ~/.local/bin/claude starten.`

**Meldung:** `tybo: Danach: cd … && tybo setup`

**Abhilfe:** Bei einer neuen Installation mit Terminal prüft der Installer vor
dem Assistenten und vor der Browser-Frage `claude --version` im PATH, sonst
`~/.local/bin/claude`. Ohne erfolgreiche Versionsausgabe hält er an, auch wenn
eine vorhandene CLI scheitert oder hängt. Die Installation ist abgeschlossen
(Exit-Code 0). Die Anleitung steht nach den Hinweisen zu Bun und Node.js;
der Fortsetzungsbefehl ist die letzte Zeile.

Für Claude Code `curl -fsSL https://claude.ai/install.sh | bash` ausführen,
danach `~/.local/bin/claude` starten und mit `/login` anmelden. Die letzte
Zeile der Installer-Ausgabe kopieren und ausführen, im Standardordner ist das
`cd ~/tybo && tybo setup`. Der Installer prüft nur die Version; die Anmeldung
prüft `tybo setup voraussetzungen` im Terminal.

**Anderer Motor:** Die Rückfrage
`Einrichtung trotzdem mit einem anderen Motor starten? [j/N]` ausdrücklich
mit `j` bestätigen (Standard Nein, auch bei leerer Eingabe oder Dateiende).
`--yes` bestätigt nur Bun und beantwortet diese Frage nicht. Alternativ mit
`--no-setup` installieren und später `tybo setup` starten. Im Schritt
„Modelle und Fallback“ einen anderen Motor wählen, etwa Codex. Der Installer
installiert Claude weiterhin nicht. Updates, `--no-setup` und Läufe ohne
Terminal starten keinen Assistenten und bekommen diese Rückfrage nicht.

#### Claude CLI liegt in ~/.local/bin, ist aber nicht im PATH

**Meldung:** `Claude CLI liegt in ~/.local/bin, das ist noch nicht im PATH.`
(vom Installer oder von `tybo setup voraussetzungen`)

**Abhilfe:** Der Claude-Installer (`curl -fsSL https://claude.ai/install.sh | bash`)
legt `claude` in `~/.local/bin` ab. `tybo setup voraussetzungen` bietet bei
einer lauffähigen Datei an: „Claude liegt in ~/.local/bin. Diesen Pfad
verwenden? [J/n]“. Mit **J** oder Enter übernimmt tybo den absoluten Pfad in
`CLAUDE_PATH`; im Einrichtungsassistenten im Browser auf **Pfad verwenden**
klicken. Ohne Zustimmung bleibt der Schritt offen. Steht `CLAUDE_PATH`
bereits in der `.env`, wird nur dieser geprüft und nichts überschrieben.
Eine defekte Datei wird nicht angeboten. Bei einem anderen Motor als Claude
Code entfällt das Angebot, weil Claude dann keine Pflicht ist.

Für den kurzen Befehl `claude` im Terminal ist der Suchpfad weiterhin nötig.
Unter Linux zuerst eine neue Sitzung öffnen: Debian und Raspberry Pi OS
nehmen den Ordner häufig erst bei der nächsten Anmeldung auf. Hilft das nicht,
die passende Zeile ins Terminal kopieren und ausführen:

zsh (etwa auf macOS):
```sh
echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.zshrc && source ~/.zshrc
```
bash unter Linux oder WSL:
```sh
echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.bashrc && source ~/.bashrc
```
bash unter macOS:
```sh
echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.bash_profile && source ~/.bash_profile
```

**Danach:** Die Pfadübernahme genügt für tybo. Zur Anmeldung ohne Änderung
am Suchpfad `~/.local/bin/claude` starten und darin `/login` eingeben. Die
Browser-Einrichtung prüft die Anmeldung nicht. Nach Ausführen der Shell-Zeile
geht auch `claude --version`. Ein schon laufender Bot nutzt `CLAUDE_PATH`
erst beim nächsten Start; die Übernahme löst keinen Neustart aus. Der
Installer ändert selbst keine Shell-Startdateien.

#### Lokale Änderungen, nichts geändert

**Meldung:** `tybo: lokale Änderungen in …, nichts geändert. Anzeigen mit: cd … && git status; eigene Änderungen sichern (etwa mit git stash) und diesen Befehl erneut ausführen.`

**Abhilfe:** Beim Aktualisieren sind im Zielordner Dateien geändert, die Git
verwaltet. Der Installer überschreibt sie nicht. `git status` zeigt, welche
es sind. Sichern oder mit `git restore <datei>` verwerfen, dann den Befehl
erneut ausführen. `.env`, `config/profile.md` und nach dem einmaligen Umstieg
auch `config/mcp-servers.json` verwaltet Git nicht; sie lösen die Meldung
dann nicht aus.

Zwei verwandte Meldungen, gleiche Abhilfe nach einem Blick auf `git status`
und `git log`:

**Meldung:** `tybo: … weicht vom Stand auf origin/… ab (eigene Commits), nichts geändert.`

**Meldung:** `tybo: … steht auf Branch …, nicht auf …, nichts geändert.`

**Danach:** Der Befehl läuft durch und meldet den neuen Stand.

#### Eigene MCP-Datei beim Update

**Meldung:** `tybo: config/mcp-servers.json enthält eigene Einträge. Sie bleibt erhalten und gehört ab jetzt dir.`

Kein Fehler. Früher war die MCP-Datei versioniert. Der Installer erhält eine
eigene Fassung bytegleich und aktualisiert trotzdem, sowohl beim normalen
Update als auch bei neu aufgebauter Historie. Der neue Stand muss die Datei
aus Git entfernen und ignorieren. Die Meldung kommt nur bei diesem Umstieg,
beim nächsten Update nicht mehr. Eine unveränderte mitgelieferte Datei entfällt;
an ihre Stelle tritt der inhaltsgleiche eingebaute Standard.

Die Ausnahme gilt nur, wenn diese gewöhnliche Datei die einzige getrackte
Änderung ist und noch nicht mit `git add` vorgemerkt wurde. Weitere Änderungen,
vorgemerkte Fassungen, Löschungen und symbolische Links bleiben Abbruchgründe.
Solche Änderungen erst gesondert sichern und bereinigen. Scheitern die
Vorprüfungen, bleibt die Datei unangetastet. Scheitert das Auspacken, legt
der Installer die Nutzerfassung zurück. Falls das Zurückkopieren selbst
scheitert, nennt er den Pfad der erhaltenen Sicherung.

Wer mit `git pull --ff-only` aktualisiert, bekommt bei einer geänderten alten
Datei weiterhin den Git-Fehler. Die Datei zuerst außerhalb des Projektordners
wegkopieren, dann `git restore -- config/mcp-servers.json`, den Pull ausführen
und die Datei zurückkopieren. Das gilt für eine ungestagte Änderung; vorgemerkte
Fassungen vorher gesondert sichern und bereinigen. Bei neu aufgebauter Historie
den Installer nutzen. Eigene Einträge und das Abschalten des Standards:
[MCP-Server](erweiterungen.md#mcp-server).

#### Historie neu aufgebaut

Mit tybo 2.16.0 wurde die Historie des öffentlichen Repos neu aufgebaut: Es
beginnt mit einem einzigen Commit „tybo 2.16.0“ ohne Vorgänger, die alten
Versionen 2.12.0 bis 2.15.x sind dort nicht mehr. Ein älterer Klon hat mit
dem neuen Stand keinen gemeinsamen Vorfahren mehr, ein einfaches Vorspulen
(`git pull --ff-only`) geht deshalb einmal nicht. Der Installer erkennt das.

**Meldung:** `tybo: die Historie von tybo wurde neu aufgebaut. Setze … auf den neuen Stand; .env, config/, data/, logs/ und models/ bleiben.`

Kein Fehler. Der Klon hatte keine eigenen Commits und keine lokalen Änderungen
außer gegebenenfalls der oben beschriebenen MCP-Datei. Der Installer stellt
ihn auf den neuen Stand. Dateien, die Git nicht verwaltet
(`.env`, eigene Dateien in `config/`, `data/`, `logs/`, `models/`), bleiben
unverändert. Danach wie bei jedem Update einmal neu starten; den Befehl nennt
der Installer am Ende.

**Meldung:** `tybo: die Historie von tybo wurde neu aufgebaut, und … enthält eigene Commits auf der alten Historie, nichts geändert. Eigene Commits erst sichern, etwa mit: cd … && git branch meine-sicherung; danach: git reset --hard origin/… und diesen Befehl erneut ausführen.`

**Abhilfe:** Im Klon liegen Commits, die nie aus dem öffentlichen Repo kamen.
Der Installer überschreibt sie nicht. Mit `git branch meine-sicherung` bleiben
sie unter diesem Namen erhalten, `git reset --hard origin/master` stellt
`master` auf den neuen Stand, danach läuft der Installer normal durch. Eigene
Änderungen später gezielt übernehmen, etwa mit
`git cherry-pick <commit>` aus `meine-sicherung`.

**Meldung:** `tybo: die Historie von tybo wurde neu aufgebaut, aber der neue Stand würde Dateien in … überschreiben, die Git dort nicht verwaltet:…. Nichts geändert; diese Dateien wegsichern und diesen Befehl erneut ausführen.`

**Abhilfe:** Der neue Stand bringt Dateien mit, die im Ordner schon als eigene,
nicht verwaltete Dateien liegen. Die genannten Dateien an einen anderen Ort
verschieben, den Befehl erneut ausführen und danach vergleichen, was davon
noch gebraucht wird.

**Von Hand statt mit dem Installer:** erst eigene Änderungen sichern, dann
`git fetch origin && git reset --hard origin/master` und
`bun install --frozen-lockfile`. `.env`, `config/` und `data/` bleiben dabei.

**Danach:** Der Installer meldet „Aktualisiert auf …“, spätere Updates laufen
wieder per Vorspulen.

#### Gehört nicht zu tybo

**Meldung:** `tybo: … gehört nicht zu tybo, nichts geändert. Einen anderen Ordner wählen: --dir <pfad>`

**Abhilfe:** Den Zielordner (Standard `~/tybo`) gibt es schon, aber er ist
kein Klon von tybo: eine Datei, ein Ordner mit anderem Inhalt, ein Ordner
innerhalb eines anderen Git-Repos oder ein Klon eines fremden Repos. Der
Installer lässt ihn in Ruhe. Einen anderen Ordner angeben:

```bash
curl -fsSL https://tybo.ai/install | sh -s -- --dir ~/apps/tybo
```

Für spätere Updates immer denselben Ordner nennen wie bei der ersten
Installation.

#### Kein Terminal: Einrichtung startet nicht

**Meldung:** `tybo: tybo ist installiert. Weiter mit: cd … && tybo setup`

**Meldung:** `tybo: Oder im Browser: cd … && tybo setup --web`

**Abhilfe:** Ohne Terminal für Rückfragen (`ssh` ohne `-t`, ein Skript, eine
CI) installiert der Installer, startet den Assistenten aber nicht. Die
Einrichtung danach in einem normalen Terminal mit einem der beiden Befehle
aus der Meldung starten: `tybo setup` für das Terminal oder `tybo setup --web`
für den Browser. Mit `--no-setup` erscheinen dieselben Hinweise. `--yes`
bestätigt nur die Installation bzw. Aktualisierung von Bun, nicht die
Browser-Auswahl.

Mit Terminal fragt der Installer auf einem lokalen Mac oder unter Linux
mit grafischer Sitzung: `Einrichtung im Browser öffnen? [J/n]`. Adresse
und Einmal-Code stehen danach im Terminal; öffne die Adresse selbst im
Browser. Per SSH und unter Linux ohne grafische Sitzung startet direkt
die Einrichtung im Terminal. Der Browser-Weg über SSH braucht einen
[SSH-Tunnel](einrichtung.md#der-weg-im-browser).

Scheitert die Einrichtung oder wird sie abgebrochen, steht dort:

**Meldung:** `tybo: Einrichtung nicht abgeschlossen. Später weiter mit: cd … && tybo setup`

Das gilt auch, wenn der Browser-Assistent wegen eines laufenden Bots oder
eines belegten Ports 3100 nicht starten kann. Die Hinweise zu Bun und Claude
folgen trotzdem. Mit dem Terminal-Befehl aus der Meldung später fortsetzen.
Bei Strg+C kann die Shell auch den Installer beenden; dann können diese
abschließenden Hinweise fehlen.

Fehlt zusätzlich Bun, kann der Installer ohne Terminal nicht nachfragen:

**Meldung:** `tybo: Bun fehlt oder ist zu alt, und ohne Terminal kann ich nicht fragen.`

Dann Bun selbst installieren (`curl -fsSL https://bun.sh/install | bash`)
oder den Installer mit `--yes` aufrufen (`… | sh -s -- --yes`).

**Danach:** `tybo setup --liste` zeigt die Schritte und welche noch offen sind.

#### Linux ohne `unzip`

**Meldung:** `tybo: … fehlt, der Bun-Installer braucht bash, curl und unzip.`

**Abhilfe:** Der offizielle Bun-Installer braucht `unzip`, das auf schlanken
Linux-Systemen oft fehlt. Nachinstallieren, etwa `sudo apt install unzip`
(Debian, Ubuntu) oder `sudo dnf install unzip` (Fedora), dann den Befehl
erneut ausführen.

#### Klonen fehlgeschlagen: Netz oder Git

**Meldung:** `tybo: git clone ist fehlgeschlagen. Internetverbindung und Git prüfen (git --version), dann erneut versuchen.`

**Abhilfe:** Sowohl eine gestörte Internetverbindung als auch ein nicht
lauffähiges Git können das Klonen verhindern. Zuerst `git --version`
ausführen. Scheitert das auf macOS, die
[Entwicklerwerkzeuge prüfen](#macos-entwicklerwerkzeuge-fehlen-oder-git-startet-nicht).
Funktioniert Git, die Internetverbindung und gegebenenfalls den Proxy wie
im nächsten Abschnitt prüfen. Anschließend den Installer erneut ausführen.

#### Firmen-Proxy oder gesperrter Download

**Symptom:** `curl` meldet einen Fehler, bevor der Installer etwas ausgibt,
oder diese Meldung erscheint:

**Meldung:** `tybo: Bun-Installer ließ sich nicht laden (…). Internetverbindung prüfen und erneut versuchen.`

**Abhilfe:** Der Installer umgeht keinen Proxy. Braucht dein Netz einen, die
Adresse bei der IT erfragen und vorher setzen, `curl` und `git` lesen sie
beide: etwa `export HTTPS_PROXY=http://proxy.example:8080`. Wer das Skript
vor dem Ausführen lesen will, lädt es erst herunter und startet es nur, wenn
der Download geklappt hat:

```bash
curl -fsSL https://tybo.ai/install -o install.sh
less install.sh
sh install.sh
```

Optionen kommen direkt dahinter, etwa `sh install.sh --dir ~/apps/tybo`. Lässt
sich gar nichts laden, bleibt der Weg von Hand in
[einrichtung.md](einrichtung.md#von-hand-einrichten).

#### Großer Ordner `~/.cache/puppeteer` nach einer älteren Installation

**Symptom:** Auf Festplatte, SD-Karte oder SSD wird es eng, und
`du -sh ~/.cache/puppeteer` zeigt mehrere hundert MB (auf dem Raspberry Pi
etwa 652 MB).

**Abhilfe:** Ältere tybo-Versionen hatten Puppeteer als Abhängigkeit, und
`bun install` lud dabei einen Chrome-Browser in diesen Ordner. tybo braucht
ihn nicht; auf dem Raspberry Pi ist es sogar ein x86-64-Programm, das dort gar
nicht startet. Neue Installationen und Updates laden ihn nicht mehr, ein
vorhandener Ordner bleibt aber liegen. Er ist ein gemeinsamer
Zwischenspeicher: Nutzt ein anderes Programm auf dem Rechner Puppeteer, nicht
löschen. Sonst:

```bash
rm -rf ~/.cache/puppeteer
```

### `bun` wird nach der Installation nicht gefunden

**Symptom:** Direkt nach dem Installieren von Bun meldet `bun install`
„command not found“.

**Nachsehen:** `ls ~/.bun/bin/bun` zeigt, ob Bun da ist. Ist die Datei da,
fehlt nur der Ordner im `PATH` des Terminals, in dem du installiert hast.

**Abhilfe:** Der Bun-Installer trägt sich in der Regel selbst in `~/.zshrc`,
`~/.bashrc` oder `~/.bash_profile` ein. Ein neues Terminal bzw. eine neue
SSH-Sitzung öffnen oder die Datei mit `source` neu einlesen. Fehlt der
Eintrag, diese Zeile in die Datei schreiben:

```bash
export PATH="$HOME/.bun/bin:$PATH"
```

**Danach:** `bun --version` antwortet mit einer Versionsnummer.

### Supabase-Schlüssel sehen anders aus als erwartet

**Symptom:** Im Supabase-Dashboard stehen Schlüssel, die mit `sb_secret_`
oder `sb_publishable_` beginnen statt mit `eyJ`, oder Claude Code zweifelt
beim Einrichten am Format.

**Abhilfe:** Supabase hat die Schlüssel umbenannt. Der Secret key
(`sb_secret_…`) ersetzt den früheren `service_role`-Schlüssel, der
Publishable key (`sb_publishable_…`) den früheren `anon`. tybo nimmt beide
Generationen in denselben Variablen: `SUPABASE_SERVICE_ROLE_KEY` bekommt den
Secret key oder `service_role`, `SUPABASE_ANON_KEY` den Publishable key oder
`anon`. Einfach eintragen, was das Dashboard zeigt; Claude Code darf man
sagen, dass das Format stimmt. Einen `sb_publishable_…` im Feld für den
schreibenden Schlüssel lehnt `tybo setup datenbank` ab, weil er nicht
schreiben darf.

Mit einem `sb_secret_…` müssen die Edge Functions mit `--no-verify-jwt`
deployt sein, siehe [Semantische Suche fällt still auf Textsuche zurück](#semantische-suche-fällt-still-auf-textsuche-zurück).

**Danach:** Der Verbindungstest von `tybo setup datenbank` meldet Lesen und
Schreiben als erfolgreich.

### macOS meldet neue Hintergrundobjekte

**Symptom:** Nach `tybo setup autostart` oder `tybo dienste` zeigt macOS eine
Mitteilung, dass Software im Hintergrund laufen kann. Als Herkunft steht
dort der Entwickler von Bun, nicht tybo.

**Abhilfe:** Das ist erwartet. Die Dienste von tybo laufen mit Bun, und macOS
nennt den Unterzeichner des Programms. Erlauben, sonst starten die Dienste
nicht nach Plan. Ändern lässt es sich später unter Systemeinstellungen,
Allgemein, Anmeldeobjekte.

**Danach:** `tybo pruefen` meldet die Dienste als eingerichtet.

### Claude Code fragt beim Einrichten um Erlaubnis

**Symptom:** Wer tybo mit Claude Code einrichtet, wird vor Befehlen und
Dateiänderungen gefragt.

**Abhilfe:** Das ist so gewollt: Claude Code fragt, bevor es Befehle ausführt
oder Dateien ändert. Jede Aktion einzeln bestätigen oder „für diese Sitzung
erlauben“ wählen.

---

## Start und Kanäle

### Startmeldung „Telegram nicht eingerichtet: nur WebUI"

**Was es heißt:** In der `.env` stehen weder `TELEGRAM_BOT_TOKEN` noch
`TELEGRAM_USER_ID`, die WebUI ist eingerichtet. Dann läuft tybo mit Absicht
ohne Telegram (Entscheidung 0021): kein Abruf bei Telegram, keine
Agenten-Bots, Antworten, Meldungen und Rückfragen nur im Browser und per
Push. Die Startübersicht zeigt `Telegram: nicht eingerichtet (nur WebUI)`.

**Telegram dazunehmen:** `tybo setup telegram`, danach tybo neu starten (in
der WebUI: Neustart anfordern). Reste wie `TELEGRAM_GROUP_ID` oder
`TELEGRAM_BOT_TOKEN_<AGENT>` stören ohne Telegram nicht; `tybo pruefen` führt
sie als übersprungen.

**Danach:** Die Startübersicht nennt Telegram als eingerichtet, und eine
Nachricht an den Bot bekommt eine Antwort.

### Startmeldung „Telegram halb eingerichtet"

**Symptom:** tybo startet nicht normal, sondern im Einrichtungsmodus. Im Log
steht etwa `Einrichtungsmodus: Telegram halb eingerichtet:
TELEGRAM_BOT_TOKEN ist gesetzt, TELEGRAM_USER_ID fehlt. Beide Werte setzen
oder beide entfernen.`

**Ursache:** Nur einer der beiden Telegram-Werte steht in der `.env`, oder
einer ist noch der Platzhalter aus `.env.example`, oder die Nutzer-ID ist
keine Zahl. Auch mit gültiger WebUI zählt das als Fehler: Ein Tippfehler soll
nicht unbemerkt zu einem Bot ohne Telegram führen.

**Abhilfe:** Beide Werte setzen (`tybo setup telegram`) oder beide aus der
`.env` löschen, wenn du nur die WebUI nutzt. Nach „Fertig“ im
Einrichtungsmodus starten launchd, systemd bzw. PM2 den Bot neu.

**Danach:** `tybo pruefen` zeigt unter „Channels“ keinen Fehler mehr, und
der Bot startet normal.

### Bot antwortet nicht

**Symptom:** Eine Nachricht in Telegram oder im Browser bleibt ohne Antwort,
auch ohne „tippt…“.

**Mac neu gestartet, niemand angemeldet:** Der Mac zeigt nach einem Neustart
den Anmelde- oder Entsperrbildschirm. Der Dienst gehört zu deinem Benutzerkonto
und läuft erst nach dessen Anmeldung. Melde dich am Bildschirm des Macs oder
per erreichbarer Bildschirmfreigabe in dem Konto an, unter dem tybo eingerichtet
ist. Mit FileVault zuerst den Mac entsperren. Danach startet launchd den Bot.
Automatische Anmeldung ist mit FileVault nicht verfügbar und ohne FileVault
eine Abwägung beim Schutz deiner Daten, siehe
[Autostart auf dem Mac](einrichtung.md#autostart-auf-dem-mac).

**Zuerst:** im Terminal, im Ordner von tybo,

```bash
tybo pruefen
```

Der Bericht sagt in einem Durchgang, ob der Dienst läuft (Abschnitt
„Dienste“), ob der Standard-Motor installiert und angemeldet ist, und zwar mit
dem `PATH`, mit dem der Dienst startet (Abschnitt „Motor“), und ob Telegram
und die Datenbank antworten. Jede Zeile mit ✗ nennt die Abhilfe; der
Exit-Code ist dann 1. Der Bericht ruft kein Modell auf und schickt nichts.

Der Nachtcheck (täglich 03:30, unter Linux als systemd-Timer oder unter
PM2) meldet einen stehenden Bot von selbst: Im Bericht stehen dann
`❌ Bot-Prozess` (Dienst steht oder fehlt) und `❌ Bot antwortet` (der
Health-Port antwortet nicht). Siehe
[Nachtcheck meldet: Bot steht](#nachtcheck-meldet-bot-steht).

Lässt sich die WebUI im Browser noch öffnen, zeigt der Reiter „Status“
dasselbe für den laufenden Bot: die Motoren mit ihrem echten Stand (auch, ob
Claude Code angemeldet ist) und den Telegram-Eingang. Die WebUI läuft im
Bot-Prozess; ist sie nicht erreichbar, läuft meist der Bot nicht, dann hilft
nur `tybo pruefen`.

Bleibt danach etwas unklar, **der Reihe nach von Hand:**

1. **Läuft der Dienst?**

   Unter macOS diese Prüfung nach der Anmeldung im Terminal am Bildschirm
   oder per Bildschirmfreigabe ausführen.

   ```bash
   launchctl list | grep ai.tybo.telegram-relay     # macOS
   systemctl --user status tybo-telegram-relay      # Linux mit systemd
   pm2 status                                       # Linux mit PM2
   ```

   Unter macOS steht eine Zeile wie `1234  0  ai.tybo.telegram-relay`. Ein `-`
   statt der Zahl vorn heißt: eingerichtet, läuft aber nicht, auch wenn die
   Zahl in der Mitte 0 ist (`tybo pruefen` meldet das als Fehler, siehe
   [Bot-Dienst startet nicht (macOS)](#bot-dienst-startet-nicht-macos)).
   Fehlt die Zeile auch nach dieser Anmeldung, ist der Dienst nicht geladen; dann
   `tybo setup autostart`.

2. **Was steht im Log?**

   ```bash
   tail -n 50 logs/telegram-relay.log
   tail -n 50 logs/telegram-relay.error.log
   ```

   Gesucht sind fehlende Werte, Verbindungsfehler und Abstürze. Kommt die
   Antwort von einem Ersatzmodell oder gar nicht, scheitert meist die Claude
   CLI selbst (Anmeldung, Abo-Limit, `PATH`); siehe
   [Claude Code antwortet nicht](#claude-code-antwortet-nicht).
   Im Reiter „Status“ der Einstellungen kannst du Installation und Anmeldung prüfen.

3. **Gilt der Bot-Token noch, stimmt die Nutzer-ID?** `tybo setup telegram`
   prüft den Token bei Telegram und schickt eine Testnachricht. Nachrichten
   von anderen Nutzer-IDs als `TELEGRAM_USER_ID` übergeht der Bot ohne
   Antwort; eine falsche ID sieht deshalb aus wie ein toter Bot.

4. **Hält ein anderer Prozess die Sperre?** Die Datei `bot.lock` im
   Projektordner nennt den Bot, der gerade läuft: Prozessnummer und
   Startzeit, etwa `{"pid":1234,"started":"Thu Nov 12 20:17:33 2026"}` (die
   Zeit in UTC). Lehnt ein Start ab, weil die Sperre belegt ist, steht vor
   dem Ende eine Zeile im Fehler-Log (`logs/telegram-relay.error.log`, unter
   PM2 `logs/telegram-relay.log`):

   ```text
   Start abgelehnt: bot.lock gehört Prozess 1234 (bun /pfad/src/bot.ts …), gestartet 2026-11-12 20:17:33 UTC.
   ```

   Nachweislich verwaist ist eine Sperre, wenn ihr Prozess nicht mehr lebt
   oder unter der Nummer ein Prozess mit anderer Startzeit läuft, etwa nach
   einem Stromausfall, wenn das System die Nummern neu vergeben hat. Solche
   Sperren ersetzt der nächste Start selbst. Eine Sperre aus einer älteren
   Version enthält nur die Prozessnummer; sie gilt als verwaist, wenn der
   Prozess nachweislich kein `src/bot.ts` aus diesem Ordner ausführt.

   Im Zweifel startet kein zweiter Bot. Das steht dann so in der Zeile:

   - „Ob er ein Bot aus diesem Ordner ist, ließ sich nicht prüfen“: Befehl
     oder Arbeitsordner des Prozesses ließen sich nicht abfragen, etwa weil er
     einem anderen Benutzer gehört. Oder die Befehlszeile lässt offen, welche
     Datei gemeint ist: `ps` zeigt die Argumente ohne Anführungszeichen, und
     bei `bun run src/bot.ts` aus einem anderen Ordner könnte auch
     `run src/bot.ts` der Pfad gewesen sein.
   - „bot.lock ist unlesbar oder beschädigt“: Die Datei lässt sich nicht
     lesen (etwa fehlende Rechte), oder ihr Inhalt passt zu keinem Format.
   - „wird gerade von einem anderen Start übernommen“: Zwei Starts kamen
     gleichzeitig, der andere hat gewonnen.

   Nachsehen mit derselben Sprache und Zeitzone, mit der die Sperre ihre
   Startzeit schreibt (`LC_ALL=C`, `TZ=UTC`); ohne sie zeigt `ps` die Zeit in
   Ortszeit oder anderer Sprache, und ein Vergleich mit der Sperre täuscht:

   ```bash
   cat bot.lock
   LC_ALL=C TZ=UTC ps -ww -p <prozessnummer> -o pid,lstart,command   # Prozessnummer aus der Sperre
   ```

   Zeigt `ps` einen Bot (`src/bot.ts`) mit derselben Startzeit, läuft schon
   einer: siehe [Zwei Bots laufen gleichzeitig](#zwei-bots-laufen-gleichzeitig).
   Die Sperre nicht von Hand löschen, solange dieser Prozess lebt.

   Löschen hilft nur bei den Zweifelsfällen oben, und nur mit Nachweis, dass
   kein Bot aus diesem Ordner läuft. Dafür jeden Prozess mit `src/bot.ts`
   einzeln prüfen:

   ```bash
   pwd -P                                                     # dieser Ordner ohne Symlinks
   LC_ALL=C TZ=UTC ps -ww -axo pid,lstart,command | grep '[s]rc/bot.ts'
   lsof -a -p <prozessnummer> -d cwd -Fn                     # Arbeitsordner (macOS)
   readlink /proc/<prozessnummer>/cwd                        # Arbeitsordner (Linux)
   ```

   Ein Prozess stammt nur dann nachweislich aus einem anderen Ordner, wenn
   sein Pfad zu `src/bot.ts` dorthin zeigt: bei einem absoluten Pfad (etwa
   `bun /anderer/ordner/src/bot.ts`) der Pfad selbst, bei einem relativen
   (etwa `bun run src/bot.ts`) der Arbeitsordner des Prozesses, jeweils mit
   aufgelösten Symlinks (`realpath <pfad>`) verglichen mit `pwd -P`. Die
   `grep`-Liste allein beweist nichts. Scheitert eine Abfrage (keine Ausgabe,
   „Permission denied“, Prozess eines anderen Benutzers) oder ist die
   Befehlszeile leer, ist das ebenfalls kein Nachweis: dann nicht löschen,
   sondern erst klären, was der Prozess ist.

   **Unter PM2** braucht der Bot die Frist `--kill-timeout 10000`, sonst
   beendet PM2 ihn nach 1,6 Sekunden hart, bevor er die Sperre freigibt.
   Neue Einträge von `tybo dienste` und `tybo setup autostart` haben sie,
   `deploy.sh` setzt sie beim nächsten Deploy. Ein schon gespeicherter
   Eintrag ändert sich nicht von selbst, auch nicht durch `tybo setup
   autostart`. Ihn einmal in einem Terminal neu anlegen (der Bot startet
   dabei neu):

   ```bash
   tybo dienste telegram-relay                      # entfernt den Eintrag, legt ihn mit Frist neu an, pm2 save
   ```

**Danach:** Eine Testnachricht bekommt eine Antwort, und im Log steht der
Eingang der Nachricht.

### Zwei Bots laufen gleichzeitig

**Symptom:** Antworten kommen doppelt, abwechselnd von verschiedenen Ständen,
oder Telegram-Nachrichten verschwinden scheinbar. Im Log steht:

```text
Telegram: Ein anderer Bot nutzt denselben Token (409). Telegram-Eingang pausiert, nächster Versuch in <n> Sekunden.
```

Dieselbe Meldung steht einmal je Fehlerserie im Direktchat der WebUI, im
Reiter „Status“ unter „Telegram-Eingang“ und in `tybo pruefen` als Fehler
(Exit-Code 1).

**Was tybo dann tut:** Nur der Telegram-Eingang pausiert. Der Prozess läuft
weiter, also auch WebUI, Erinnerungen, Hintergrund-Jobs und Ziele. tybo
versucht es nach 15 Sekunden erneut, dann mit doppelter Pause bis höchstens
10 Minuten. Beim Polling ruft tybo nie `deleteWebhook`, auch nicht beim
ersten Start, und verdrängt den anderen Bot nie, auch keinen Server im
Webhook-Betrieb (Profil `server`). Ein noch eingetragener Webhook ergibt
deshalb ebenfalls 409; wer bewusst vom Webhook zurück zum Polling wechselt,
löscht ihn von Hand ([Zurück zum Polling](telegram-webhook.md#zurück-zum-polling)).
Senden geht weiter, Antworten aus dem Browser kommen in Telegram an. Sobald Telegram wieder Nachrichten liefert, steht im Log
„Telegram-Eingang läuft wieder.“, die Pause beginnt von vorn und der Status
zeigt „läuft“.

Lehnt Telegram den Token ab, steht im Log
„Telegram lehnt den Token ab (401). Telegram-Eingang aus, bis der Token
stimmt.“ Dann gibt es keinen neuen Versuch. Der laufende Bot übernimmt eine
geänderte `.env` nicht von selbst: Token in der `.env` korrigieren, danach
tybo bewusst neu starten (Knopf im Reiter „Status“ oder
`bun run restart:request "Token geändert"`). Bis dahin bleibt der Browser
nutzbar: Nachrichten im Direktchat und in den Topics verarbeitet tybo wie
sonst, nur ohne Telegram. Antwort und Freigaben stehen dann nur
in der WebUI, und der offene Browser zeigt den Hinweis „Telegram lehnt den
Token ab (401). Nachricht und Antwort stehen nur hier in der WebUI.“

**Ursache:** Zwei Prozesse holen mit demselben Bot-Token Nachrichten ab: ein
zweiter Rechner, ein zweiter Ordner, ein von Hand gestarteter Bot neben dem
Dienst oder ein Dienst unter launchd und PM2 zugleich. Auf demselben Rechner
im selben Ordner verhindert `bot.lock` das; über Ordner und Rechner hinweg
nicht.

**Nachsehen:**

Für jeden laufenden Bot zwei Dinge feststellen: welcher Manager ihn startet
und aus welchem Ordner er läuft.

```bash
ps aux | grep '[s]rc/bot.ts'                       # alle Bots mit Prozessnummer
lsof -a -d cwd -p <prozessnummer>                  # Ordner eines Bots
launchctl list | grep ai.tybo.telegram-relay       # macOS: launchd
plutil -extract WorkingDirectory raw ~/Library/LaunchAgents/ai.tybo.telegram-relay.plist
systemctl --user status tybo-telegram-relay.service    # Linux: systemd
systemctl --user cat tybo-telegram-relay.service | grep WorkingDirectory
pm2 describe tybo-telegram-relay | grep -E 'exec cwd|script args'   # PM2
```

Ein Bot, den keiner der drei Manager nennt, wurde von Hand gestartet. Auf
anderen Rechnern mit derselben `.env` ebenso nachsehen.

**Abhilfe:** Erst festlegen, welcher Bot bleibt (Rechner und Ordner). Dann nur
den überzähligen Bot-Dienst bei seinem Manager stilllegen, nicht mit `kill`
(der Dienst startet ihn sonst gleich wieder):

- launchd: `launchctl unload ~/Library/LaunchAgents/ai.tybo.telegram-relay.plist`,
  danach die Datei aus `~/Library/LaunchAgents` herausschieben, sonst lädt
  launchd sie bei der nächsten Anmeldung wieder.
- systemd: `systemctl --user disable --now tybo-telegram-relay.service`.
- PM2: `pm2 delete tybo-telegram-relay`, danach `pm2 save`, damit
  `pm2 resurrect` ihn nicht zurückholt (bleibt die Liste leer, verlangt PM2
  `pm2 save --force`).
- Von Hand im Terminal gestartet: dort Strg+C.

Auf einem zweiten Rechner gilt dasselbe. Nicht zum Abstellen eines einzelnen
Bots taugt `tybo deinstallieren`: Es entfernt alle tybo-Dienste des Benutzers
auf diesem Rechner, unter macOS jede `ai.tybo.*`-Plist, auch mit `TYBO_ROOT`.
Das träfe auch den Bot, der bleiben soll, samt Routinen und Morgenbriefing.
Der Befehl passt nur, wenn auf dem Rechner gar nichts von tybo mehr laufen
soll.

**Danach:** `ps` zeigt einen Bot, und jede Nachricht bekommt genau eine
Antwort.

### „Kopie nach Telegram fehlgeschlagen“

**Symptom:** Eine Nachricht aus der WebUI oder dem Terminal in den Direktchat
oder ein Topic zeigt „Kopie nach Telegram fehlgeschlagen, die Nachricht steht
nur hier“ (bzw. „nur teilweise angekommen“), unter der Antwort steht derselbe
Hinweis. In Telegram fehlt „Du (Web): …“ ganz oder ab einem Teil, die Antwort
des Agenten steht dort trotzdem.

**Ursache:** Telegram hat die Kopie der Nachricht nicht angenommen. Häufig
ist es die Drosselung in Gruppen (rund 20 Nachrichten je Minute): Ein langes
Transkript geht in bis zu acht Teilen raus, mehrere davon kurz nacheinander
überschreiten die Grenze. Bei 429 wartet der Bot einmal die von Telegram
genannte Zeit (höchstens 30 Sekunden) ab und sendet weiter; scheitert es
danach, gibt er auf. Seit Issue #1049 läuft der Turn trotzdem: Die Nachricht
ist gespeichert, die Antwort kommt in WebUI und Telegram, Freigaben und
Rückfragen gehen wie sonst auch über Telegram. Nichts muss neu geschickt
werden. Nur bei 401 (Token abgelehnt) läuft der Turn ganz ohne Telegram
(„Telegram lehnt den Token ab“).

**Nachsehen:** Im Log steht Fehlercode und Beschreibung von Telegram, nie der
Nachrichtentext:

```bash
grep "Spiegeln nach Telegram\|Telegram drosselt die Kopie" logs/telegram-relay.log | tail -5
```

`Error 429: Too Many Requests: retry after 35` heißt Drosselung mit längerer
Wartezeit als 30 Sekunden, `Error 400: Bad Request: …` eine Ablehnung des
Inhalts. Hält die Drosselung an, sendet in dieser Gruppe gerade etwas
anderes viel (Routinen, Jobs, Meldungen).

---

## WebUI: Handy verloren oder alle Geräte abmelden

**Symptom:** Ein altes oder verlorenes Gerät soll keinen Zugang mehr zur
WebUI haben. Ein Passwortwechsel allein hat den noch laufenden Bot bisher
nicht erreicht.

**Handy verloren oder Zugang in fremden Händen:** Der
[Gesamtablauf in der Handy-Anleitung](handy-app.md#handy-verloren-oder-zugang-in-fremden-händen)
ordnet WebUI-Abmeldung, Push-Abos, Tailscale oder Cloudflare Access,
Telegram-Sitzung und bei möglichem Fremdzugriff das Anhalten und den
Schlüsseltausch. Die folgenden Hinweise betreffen nur WebUI-Sitzungen.

**Abhilfe:** In der WebUI **Einstellungen → Status → Angemeldete Geräte →
Alle Geräte abmelden** öffnen und bestätigen. Unter **Dieses Gerät** bleibt
**Angemeldet bleiben** vorausgewählt; **Auch dieses Gerät abmelden** beendet
zusätzlich die eigene Sitzung. Alternativ auf dem Rechner mit tybo:

```bash
tybo web abmelden
```

Das beendet alle Browser-Sitzungen, auch bei laufendem Bot. Der lokale
Terminal-Zugang bleibt gültig. Meldet der Befehl einen Fehler, ist die
Abmeldung nicht bestätigt: Er verändert bei laufendem Bot die Sitzungsdatei
nicht direkt. Den gemeldeten Fehler beheben und erneut versuchen. Ist der
Bot angehalten, leert der Befehl die Datei selbst.

**Passwortwechsel:** `WEB_PASSWORD` in der `.env` ändern. Erst beim nächsten
Start der WebUI werden das neue Passwort und der Widerruf alter Sitzungen
wirksam. Für eine sofortige Abmeldung den Knopf oder Befehl nehmen. Beim
ersten Update von einer Fassung ohne Passwort-Fingerabdruck bleiben alte
Sitzungen einmal erhalten, auch wenn gleichzeitig das Passwort geändert
wurde. Dann ausdrücklich alle Geräte abmelden. Nach einem Rückfall auf
eine ältere Fassung kann derselbe Übergang erneut nötig sein.

**Benachrichtigungen:** Ein verlorenes Gerät zusätzlich unter
**Einstellungen → Benachrichtigungen → Andere Geräte** entfernen. Die
Push-Abos sind unabhängig von der WebUI-Anmeldung und enden durch die
Abmeldung nicht.

**Notweg für ältere Fassungen ohne Knopf und Befehl:** Den Bot mit dem
zur Installation gehörenden Dienstmanager vollständig anhalten (bei einem
Start von Hand im Terminal mit Strg+C). Erst danach im Installationsordner
die Datei `data/web-sessions.json` löschen und den Bot wieder starten.
Die Datei bei laufendem Bot zu löschen reicht nicht: Er hält Sitzungen im
Speicher und kann sie wieder in die Datei schreiben.

**Danach:** Abgemeldete Browser zeigen die Anmeldeseite, ihre offenen
Verbindungen und Telefonhörer-Gespräche sind beendet. Nur die ausdrücklich
behaltene eigene Sitzung bleibt angemeldet. Einzelheiten und der sichere
Aufruf für die Entwicklungsumgebung stehen unter
[Passwort ändern und Geräte abmelden](webui/README.md#passwort-ändern-und-geräte-abmelden).

---

## Antworten und Zeitlimits

### Claude Code antwortet nicht

**Symptom:** tybo meldet einen Ausfall von Claude Code. Danach antwortet ein
Ersatzmotor oder Ersatzmodell, oder es kommt nur die feste Meldung, dass der
Hauptmotor ausgefallen ist und auch die Ersatzmodelle nicht geantwortet haben.

**Zuerst prüfen:** In der WebUI die Einstellungen öffnen und den Reiter
„Status“ wählen, im Gespräch `/motor` senden oder im Terminal `tybo pruefen`
ausführen. „Status“ und `tybo pruefen` prüfen Installation und Anmeldung;
ein erreichtes Nutzungslimit belegen sie nicht. Dafür zählt der gescheiterte
Lauf: tybo nennt den erkannten Grund im Gespräch.

- **Nicht angemeldet:** Im Terminal auf dem Rechner, auf dem tybo läuft,
  als derselbe Benutzer `claude` starten, bei übernommener lokaler Datei ohne
  PATH-Eintrag `~/.local/bin/claude`. In Claude Code `/login` eingeben
  und die Anmeldung abschließen. `/login` gehört in Claude Code, nicht in
  den Chat mit tybo. Danach die Nachricht an tybo erneut senden.
- **Eigener API-Schlüssel fehlt:** Bei `CLAUDE_AUTH=apiKey` ohne
  `ANTHROPIC_API_KEY` startet kein Claude-Prozess. Die Meldung nennt genau
  diese Einstellung: den Schlüssel in der `.env` eintragen oder bewusst auf
  `CLAUDE_AUTH=subscription` wechseln, anschließend tybo neu starten.
  `/login` allein behebt den fehlenden Schlüssel nicht. Für den Betrieb
  ohne Bildschirm siehe [Claude Code auf dem Server](#claude-code-antwortet-auf-dem-server-nicht).
- **Nutzungslimit erreicht:** Die Fehlerarten `usage_limit` und `quota`
  bezeichnen ein erkanntes Limit beziehungsweise erschöpftes Kontingent.
  Ist die Rücksetzzeit bekannt, steht sie in der Gesprächsmeldung. Bis zur
  Rücksetzung warten oder mit `tybo setup modelle` ein Ersatzmodell oder
  Ersatzstufen einrichten. Ohne bekannte Zeit verspricht tybo keine Dauer.
  Eine vorübergehende Überlast oder Drosselung ist kein Nachweis eines
  ausgeschöpften Abos.
- **Nicht gefunden:** Installation und Suchpfad des Dienstes prüfen.
  Die Schritte stehen unter
  [Claude Code ist nicht installiert oder nicht im Suchpfad](#claude-code-ist-nicht-installiert-oder-nicht-im-suchpfad).

Ohne Ersatzstufen kommt der Ursachenhinweis einmal je Gespräch und Motor,
bis ein Claude-Lauf wieder gelingt. Ein Wechsel des Fehlergrunds allein
löst keinen neuen Hinweis aus; nach einem Neustart beginnt der Merker neu.
Mit Ersatzstufen übernimmt die nächste freie Stufe im selben Turn. Die
erkannte Ursache steht dann im vorhandenen Wechselhinweis vor der Antwort,
ohne zusätzliche Ursachenmeldung.

**Im Log nachsehen:** Je fehlgeschlagenem Claude-Aufruf im Chat steht eine
Zeile mit dem Anfang `[ClaudeFailure]` in `logs/telegram-relay.error.log`,
unter PM2 in `logs/telegram-relay.log`. Sie bleibt auch dann erhalten, wenn
ein Ersatzmotor anschließend erfolgreich antwortet. Beispiele:

```text
[ClaudeFailure] errorKind=auth textLength=35 message="Invalid API key · Please run /login"
[ClaudeFailure] errorKind=usage_limit textLength=28 message="You've hit your weekly limit"
[ClaudeFailure] errorKind=quota textLength=28 message="You're out of usage credits"
```

`errorKind` nennt die erkannte Fehlerart, bei unklarer Ursache `unknown`;
`textLength` ist die Länge der CLI-Ausgabe. `message` enthält nur einen
bekannten Diagnoseanfang, nach Maskierung auf höchstens 120 Zeichen gekürzt.
Angehängte Texte werden nicht übernommen. Werte aus der `.env` und geheim
benannten Umgebungsvariablen werden maskiert. Ist die Geheimnisquelle nicht
lesbar oder der Text nicht als Diagnose erkennbar, fehlt `message` ganz.
Das gilt auch für Fehler mit Modelltext statt einer CLI-Diagnose.

**Danach:** Die nächste erfolgreiche Antwort kommt wieder von Claude Code.
Eine vorhandene Session bleibt ohne Motorwechsel erhalten. Für echte
Zeitüberschreitungen gilt weiterhin [Lange Läufe und Zeitlimit](#lange-läufe-und-zeitlimit).

### Antwort ist langsam

Wo die Zeit bleibt, steht je Antwort an zwei Stellen: als Zeile `[timing]` in
`logs/telegram-relay.log` und als `metadata.timing` an der gespeicherten
Antwort (Supabase-Tabelle `messages`). Beide enthalten nur Namen und
Millisekunden, keine Inhalte. Die Logzeile kommt nach dem Senden und nennt
zusätzlich `ms.save` und `ms.send`; sie entsteht auch bei Abbruch
(`outcome=aborted`) und Fehler (`outcome=failed`). Erfasst werden getippte
Nachrichten aus Telegram und alle Nachrichten aus der WebUI; Fotos und
Dateien aus Telegram sowie Knöpfe noch nicht.

```sh
grep '\[timing\]' logs/telegram-relay.log | tail -20
```

Alle Werte zählen ab der Annahme der Nachricht:

| Wert | Bedeutung |
|---|---|
| `total` | Annahme bis zum Abzug der Werte |
| `queue` | Warten auf eine laufende Antwort im selben Gespräch |
| `at.turnStart` | Chat-Kern beginnt (nach Faden-Hinweis und Warteschlange) |
| `at.channelStarted` | Statusnachricht bzw. Zustand „arbeitet“ gesendet; Ziel unter 1 s |
| `at.contextReady` | Prompt fertig: Verlauf, Suche, Gedächtnis, Wissensbasis |
| `at.engineCall`, `at.processStart` | Motor aufgerufen, Claude CLI gestartet |
| `at.firstEvent`, `at.firstTool`, `at.firstText` | erstes Lebenszeichen der CLI, erstes Werkzeug, erster Text |
| `at.engineEnd`, `at.replyReady` | Motor fertig, Antwort steht fest |
| `ms.mirror`, `ms.threadHint`, `ms.session` | Spiegeln nach Telegram, Faden-Hinweis, Session holen |
| `ms.context` | Prompt-Bau gesamt; darin `ms.history`, `ms.search`, `ms.memory`, `ms.knowledge`, `ms.profile`, `ms.embedding` |
| `load1`, `freeMb`, `swapMb` | Load der letzten Minute, freier Arbeitsspeicher, belegter Swap beim Annehmen |

Die Quellen im Prompt-Bau laufen parallel, ihre Summe ist deshalb größer als
`ms.context`. `ms.embedding` zählt alle Embeddings eines Turns zusammen.
`ms.send` ist in reinen Web-Gesprächen nahe 0, dort geht nichts nach
Telegram. Konsultationen über `[INVOKE:]`, `/goal`, Merk-Tags und die
Fäden-Erkennung nach der Antwort zählen nicht mit.
Liegt `at.processStart` weit hinter `at.contextReady`, wartet der Turn auf
den Prozessstart; ist `at.firstEvent` spät, lädt Claude Code noch seine
MCP-Server. Hoher `load1` bei wenig `freeMb` zeigt einen ausgelasteten
Rechner. Den Swap liest der Bot höchstens einmal je Minute (unter macOS mit
`sysctl`), er fehlt deshalb in der ersten Zeile nach dem Start.

### Lange Läufe und Zeitlimit

**Symptom:** Lange „tippt…“, zwischendurch „⏳ Läuft seit … Minuten“, am Ende
eine Antwort, die mit „⏱ Zeitlimit: …“ beginnt und die zuletzt aufgerufenen
Schritte aufzählt.

**Grenzen:** Eine Antwort aus Telegram oder dem Browser läuft gestreamt und
hat zwei Grenzen (`src/lib/turn-limits.ts`):

- **Leerlauf, Standard 15 Minuten.** Jede Zeile, die die CLI ausgibt, zählt
  als Lebenszeichen: Text, Werkzeug-Ergebnisse, Ereignisse von
  Hilfs-Agenten, Zwischenstände beim Schreiben und Nachdenken. Während ein
  Werkzeug läuft, meldet sich die CLI alle 30 Sekunden. Kommt 15 Minuten gar
  nichts, gilt der Lauf als hängend: „⏱ Zeitlimit: seit 15 Minuten keine
  Aktivität“.
- **Obergrenze, Standard 90 Minuten.** Beendet auch einen Lauf, der noch
  arbeitet: „⏱ Zeitlimit: Obergrenze von 90 Minuten erreicht“.

„⏳ Läuft seit …“ erscheint nach 20 Minuten und dann alle 20 Minuten. `/stop`
(im Browser der Stopp-Knopf) bricht sofort ab. Aufrufe ohne Fortschritt, die
erst am Ende Text liefern, kennen keinen Leerlauf und enden nach 30 Minuten.

**Nachsehen:** Beim Abbruch schreibt der Bot Art, Laufzeit und Phase ins Log,
dazu `Claude streaming timeout/idle, kein Fallback`. Die Phase steht als ein
Satz auch in der Meldung und sagt, wo es hing:

- `wartet auf API seit …`: die Anfrage an Anthropic kam nicht zurück.
- `Modell generiert …`: die Antwort lief an und blieb mitten im Schreiben
  stehen.
- `Werkzeug <Name> läuft seit …`: ein Werkzeug oder Hilfs-Agent kam nicht
  zurück, etwa eine Suche über sehr große Dateien.
- `CLI-Start seit …`: Hooks oder MCP-Server beim Start der CLI.
- `Nachricht fertig seit …, kein result`: die Antwort war da, die CLI schloss
  nicht ab, oft wegen eines Hooks (siehe
  [Antwort handelt von etwas anderem](#antwort-handelt-von-etwas-anderem)).

**Was der Bot nach dem Zeitlimit tut:** nichts neu starten. Ein zweiter
Anlauf finge den Auftrag in frischer Session von vorn an und könnte Commits,
Issues oder Nachrichten doppelt erzeugen. Die Antwort ist stattdessen ein
fester Bericht ohne Modell, in Telegram und Browser gleich: Art des Abbruchs
mit Laufzeit, die letzten acht aufgerufenen Werkzeuge (Befehle und Pfade
gekürzt; ob sie fertig wurden, ist offen) und der letzte Zwischentext. Werte
aus der `.env` erscheinen dort als `[verborgen]`; ist die `.env` nicht
lesbar, nennt der Bericht nur Werkzeugnamen. Merk-Tags wie `[REMEMBER:]` im
Bericht lösen nichts aus.

**Abhilfe:**

- Mit `SESSION_MODE=resume` steht am Ende „Schreib **weiter** …“: Die
  Antwort `weiter` setzt genau die abgebrochene Session fort, `/new` beginnt
  neu. Ohne Session-Modus, ohne gemeldete Session-ID oder wenn
  `data/sessions.json` nicht schreibbar war, bittet der Bericht, erst den
  Stand zu prüfen und den Auftrag dann noch einmal zu schicken.
- Andere Grenzen in der `.env`, in ganzen Minuten von 1 bis 1440, wirksam
  nach einem Neustart von tybo:

  ```bash
  TYBO_CLAUDE_IDLE_MIN=15
  TYBO_CLAUDE_MAX_MIN=90
  ```

  Ein ungültiger Wert wie `15m` oder `0` gilt als nicht gesetzt; das Log
  meldet `[chat-turn] TYBO_CLAUDE_IDLE_MIN ungültig …`, ohne den Wert zu
  zeigen.
- Aufträge, die länger brauchen als die Obergrenze, gehören in einen
  Hintergrund-Job ([hintergrund-jobs.md](hintergrund-jobs.md)).

**Wenn gar keine Antwort kommt oder nur die eines Ersatzmodells:** Dann ist
die CLI möglicherweise an Anmeldung, Nutzungslimit oder Suchpfad gescheitert.
Prüfe Installation und Anmeldung im Reiter „Status“. Die Ursachenmeldungen,
die Logzeilen mit `[ClaudeFailure]` und die nächsten Schritte stehen unter
[Claude Code antwortet nicht](#claude-code-antwortet-nicht).

**Danach:** Die nächste Antwort kommt von Claude, ohne Hinweis auf ein
Ersatzmodell, und ohne Zeitlimit-Bericht.

### Job endet ohne Bericht („Ich warte auf das Ergebnis")

**Symptom:** Ein Hintergrund-Job meldet „Job ohne Bericht“, und die letzte
Zeile im Job-Log klingt nach Weiterarbeit, etwa „der Testlauf läuft im
Hintergrund“ oder „ich melde mich, sobald das Ergebnis da ist“. Danach kommt
nichts mehr; Änderungen bleiben uncommittet, ein Build fehlt.

**Ursache:** Jobs und Antworten laufen als `claude -p`. Dieser Prozess endet,
sobald Claude seinen Turn abschließt, und nimmt Befehle im Hintergrund mit.
Ein Ergebnis, auf das Claude „wartet“, kommt dann nie an.

**Was tybo dagegen tut:**

- Jeder Claude-Subprozess bekommt `CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1`
  (`src/lib/subprocess-env.ts`): Ein Befehl kann nicht mehr in den
  Hintergrund wechseln, über seinem Zeitlimit endet er mit „Command timed
  out“. Ein eigener Wert in der Umgebung des Bots geht vor, `=0` schaltet die
  Sperre ab.
- Werkzeuge, die nur warten (`Monitor`, `ScheduleWakeup`, `CronCreate`), sind
  in Antworten und Jobs gesperrt.
- In Jobs darf ein einzelner Befehl bis 60 Minuten im Vordergrund laufen, in
  Antworten 10 Minuten.
- „Job ohne Bericht“ sagt ausdrücklich, dass nichts mehr nachkommt, und
  nennt Prozesse aus dem Job, die noch laufen (Prozessnummer und Befehl; tybo
  beendet sie nicht).

**Nachsehen:**

```bash
bun run job log <id> | tail -20
cat data/jobs/<id>/status.json      # outcome, notice.state, leftovers
grep "Meldung zugestellt" data/jobs/<id>/watcher.log
```

**Abhilfe:** Den Job mit demselben Auftrag neu starten. Läuft der alte noch
(`bun run job list`), lehnt `job start` einen gleichen Titel oder Auftrag ab
(Exit 2); bewusst doppelt nur mit `--allow-duplicate`. Mehr:
[hintergrund-jobs.md](hintergrund-jobs.md).

**Danach:** Der neue Job endet mit einem Bericht, und `status.json` zeigt ein
`outcome`.

### Hintergrund-Job: „wartet auf Platz, Position n“

**Symptom:** Der Auftrag hat eine Job-ID, startet aber noch keinen Motor.
In `/jobs` und der Browser-Ansicht „Jobs“ steht „wartet auf Platz“ mit Position.

**Ursache:** Standardmäßig laufen höchstens zwei Hintergrund-Jobs pro
Projektordner (`TYBO_JOBS_MAX=2`). Zusätzlich teilen Aufträge mit
`--platz simulator` einen rechnerweiten Platz mit lokalen Pipeline-Prüfschritten,
Nachweisen und UX-Aufnahmen. Auch ein solcher Prüfschritt ohne Simulator kann
den Platz halten. Der erste wartende Simulator-Job hält die normale Schlange
auf; Jobs dahinter ziehen nicht vorbei. Eine offene Job-Rückfrage heißt dagegen
„wartet auf dich“ und belegt keinen Job-Platz.

**Abhilfe:**

- Warten: Der losgelöste Wächter startet selbst, sobald Platz frei ist. Dafür
  muss der Bot nicht laufen. Die Wartezeit verbraucht kein Arbeitszeitbudget.
  Den angenommenen Auftrag nicht noch einmal starten.
- `/jobs` zeigt die Reihenfolge. Der Browser zählt im Kopf offene Rückfragen,
  sonst laufende und platzwartende Jobs zusammen. Die Platz-Warteschlange ist
  keine Fehlermeldung und braucht keine Antwort.
- Einen nicht mehr benötigten wartenden Job in der Browser-Ansicht „Jobs“ mit
  „Stoppen“, dann „Job stoppen“ entfernen, oder `tybo job stop <id>` verwenden.
  Er startet danach nicht mehr. Vor dem ersten Motorstart abgebrochene Jobs
  bei Bedarf neu beauftragen; Fortsetzen ist dann nicht möglich.
- Nur für ausdrücklich dringende neue Aufträge `--sofort` verwenden. Der
  Schalter überspringt die Job-Grenze und steht in der Startmeldung. Er hebt
  den Simulator-Platz nicht auf; danach müssen normale Jobs länger warten.
- `TYBO_JOBS_MAX` ist eine ganze Zahl ab 1, unabhängig von `MAX_AGENT_PROCESSES`.
  Ein unbrauchbarer, nicht leerer Wert erzeugt eine Log-Zeile und verwendet 2.
  Bestehende Wächter behalten ihren Wert. Für einen einheitlichen Wechsel
  zunächst alle Jobs einschließlich Warteschlange abschließen oder stoppen,
  dann die Einstellung ändern und den Bot neu starten.

Tote Wächter werden bei der nächsten Platzvergabe und beim Bot-Start erkannt.
Ein noch lebender Motor wird sicher beendet, bevor sein Platz frei wird.
Unklare Prozessidentitäten bleiben vorsichtshalber belegt. Ein lebender
platzwartender Wächter übersteht die Start-Schonfrist; unter systemd braucht
er zum Überleben des Bot-Neustarts `KillMode=process`.

Bei „Prüfsperre ohne lesbaren Besitzer“ oder einem Fehler nach fünf Stunden
Warten startet kein ungeschützter Prüflauf. Die gemeinsame Datei liegt unter
`~/.local/state/tybo-pipeline/check.lock`, außer `PIPELINE_CHECK_LOCK_FILE`
legt für alle Teilnehmer einen anderen Pfad fest. Eine belegte Datei nicht
blind löschen: Auch ein verwaister Motor oder dessen Prozessgruppe kann noch
leben. Erst Halter und Job-Abschluss prüfen. `PIPELINE_CHECK_LOCK=off` bietet
keinen Schutz und verhindert den Start ausdrücklich markierter Simulator-Jobs.
Alle beteiligten Pipelines brauchen die neue Version; alte Versionen können
die Sperre nach fünf Stunden noch übergehen. Details und Grenzen:
[Hintergrund-Jobs](hintergrund-jobs.md#betrieb-der-warteschlange).

### Antwort wartet: „Warte auf einen freien Platz"

**Symptom:** Im Chat steht „⏳ Warte auf einen freien Platz, gerade laufen 3
andere Aufträge (…)“, die Tippen-Anzeige läuft weiter.

**Ursache:** tybo arbeitet mehrere Gespräche parallel, aber nur bis zu einer
Zahl gleichzeitiger Aufträge. Ohne `MAX_AGENT_PROCESSES` richtet sie sich
nach dem Arbeitsspeicher (`src/lib/agent-capacity.ts`, gerechnet in GiB wie
bei `free -g`): unter 3 GiB ein Platz, unter 6 GiB zwei, sonst drei. Ein
Raspberry Pi mit 4 GB meldet etwa 3,8 GiB und bekommt zwei Plätze, ein Mac
oder Server mit 8 GB und mehr drei.

Mitgezählt werden Antworten aus Telegram und Browser, Rückfragen an andere
Agenten und die Prüfungen eines `/goal`. Wer zuerst kommt, ist zuerst dran;
Vorrang für einzelne Gespräche gibt es nicht. Im selben Gespräch läuft je
Agent ohnehin nur eine Antwort nach der anderen. Wartet eine Antwort länger
als 3 Sekunden, sagt tybo das einmal: in Telegram als Nachricht, im Browser
als Hinweis über der Antwort. In Klammern stehen die Gespräche, die gerade
laufen. Der Hinweis landet nicht im Gedächtnis.

**Nachsehen:** Welche Grenze gilt, steht einmal beim Start im Log, etwa
`[agents] Gleichzeitige Aufträge: 2, 3,8 GiB Arbeitsspeicher` oder
`… 5, MAX_AGENT_PROCESSES`.

**Abhilfe:**

- Warten. Ist eine der genannten Antworten fertig, geht es los.
- `/stop` (im Browser der Stopp-Knopf) im wartenden Gespräch nimmt die
  Antwort sofort aus der Schlange. Sie endet mit „⏹️ Abgebrochen.“ und läuft
  nie mehr. Ausnahme: das erste `/stop` in einer `/board`-Sitzung beendet sie
  erst nach dem laufenden Beitrag.
- Mehr Plätze: `MAX_AGENT_PROCESSES=4` in der `.env`, dann tybo neu starten;
  der Wert wird nur beim Start gelesen. Ein gesetzter Wert gilt immer, auch
  über der Vorgabe nach Arbeitsspeicher. Gültig ist eine ganze Zahl ab 1; ist
  der Wert leer oder ungültig (Text, 0, negativ, Kommazahl), gilt die
  Vorgabe, und das Log sagt „MAX_AGENT_PROCESSES ungültig“. Jeder Platz mehr
  ist ein Claude-Prozess mehr: einige hundert MB Speicher, mit Werkzeugen und
  MCP-Servern mehr, und schnellerer Verbrauch des Abos bzw. höhere
  API-Kosten. Gezählt werden nur Aufträge von tybo, nicht andere Programme.

**Danach:** Der Hinweis verschwindet, und die Antwort kommt mit dem
gewohnten Fortschritt.

<a id="reply-replaced-by-abgebrochen-after-a-code-change-self-restart"></a>

### Antwort nach einer Code-Änderung durch „Abgebrochen.“ ersetzt

**Symptom:** Du bittest tybo, seinen eigenen Code zu ändern. Ein paar Minuten
später steht im Chat nur „⏹️ Abgebrochen.“ oder „⚠️ Der Bot wurde waehrend
der Verarbeitung beendet (Neustart oder Stop), …“; die Erklärung kommt nie.
Im Log steht ein `SIGTERM` und danach ein neuer Start.

**Ursache:** Der Claude-Prozess, der deine Nachricht bearbeitet hat, hat den
Bot selbst neu gestartet (`launchctl kickstart`, `kill`), um die Änderung zu
laden. Beim Beenden fallen alle laufenden Claude-Prozesse, auch der, der dir
gerade antworten wollte. Der Dienst startet den Bot danach mit dem neuen Code
wieder; die Änderung ist also aktiv, nur die Antwort ist weg.

**Abhilfe:** Einen Neustart anfordern statt ihn zu erzwingen. So steht es
auch in den Regeln für den laufenden Bot (`CLAUDE.md`):

```bash
bun run restart:request "Tabellen-Fix aktivieren"   # legt data/restart-requested an
```

Der Bot sieht nach jeder zugestellten Antwort und alle 30 Sekunden im
Leerlauf nach der Markierung. Er beendet sich erst, wenn keine Antwort und
kein Claude-Prozess mehr läuft, meldet vorher „🔄 Neustart mit neuem Code“ und
überlässt den Start launchd, systemd oder PM2. Unter systemd gilt der Bot nur
als überwacht, wenn er als Benutzerdienst `tybo-telegram-relay` mit
`Restart=always` läuft und systemd seine Prozessnummer als Hauptprozess
führt. Läuft er ohne Dienst (etwa mit `nohup`), bleibt er an, löscht die
Markierung und bittet um einen Neustart von Hand.

Neustart von Hand, nur aus einem eigenen Terminal, nie aus einer Antwort des
Bots heraus:

```bash
launchctl kickstart -k gui/$(id -u)/ai.tybo.telegram-relay  # macOS
systemctl --user restart tybo-telegram-relay                 # Linux mit systemd
pm2 restart tybo-telegram-relay                              # PM2
```

**Danach:** Nach der Antwort kommt „🔄 Neustart mit neuem Code“, kurz darauf
ist tybo wieder da.

<a id="bot-answers-about-something-else-hook-continuation"></a>

### Antwort handelt von etwas anderem

**Symptom:** Du fragst etwas, und die Antwort dreht sich um eine frühere
Aufgabe aus demselben Gespräch: Design-Korrekturen, ein Deploy, „was der Hook
eigentlich meinte“. Manchmal ändert tybo dabei Dateien, um die du nicht
gebeten hast. Das Fehler-Log sieht unauffällig aus.

**Ursache:** Ein `Stop`-Hook von Claude Code (etwa ein Design-Prüfer in
`.claude/settings.local.json`) liefert `additionalContext`, sobald Claude
fertig ist. Claude arbeitet dann weiter und schreibt eine zweite
Schlussantwort. Mit `SESSION_MODE=resume` lebt eine Session stundenlang und
berührt viele Dateien; solche Hooks melden dann bei jeder Frage alte
Befunde.

**Nachsehen:** Die Session-ID des Gesprächs steht in `data/sessions.json`. In
`~/.claude/projects/<projektordner>/<session-id>.jsonl` zwischen zwei
Textantworten nach Einträgen `hook_additional_context` suchen. Gibt der Bot
mehrere Schlussantworten auf einmal weiter, steht im Fehler-Log
`[Claude streaming] … fertige Turns in einem Aufruf (Hook?), alle weitergegeben`.

**Abhilfe:** Jeder Subprozess von tybo trägt `TYBO_SUBPROCESS=1`
(`src/lib/subprocess-env.ts`), und Hooks erben die Umgebung. Jeden Hook, der
Text ins Gespräch zurückgeben kann, damit abschalten:

```json
"command": "[ -n \"$TYBO_SUBPROCESS\" ] || node pfad/zu/deinem-stop-hook.mjs"
```

`PostToolUse`-Hooks, die nur über die gerade bearbeitete Datei berichten,
dürfen bleiben; sie laufen innerhalb der Antwort. Der gestreamte Weg reicht
ohnehin alle Schlussantworten eines Aufrufs weiter statt nur der letzten, der
Weg ohne Streaming tut das nicht. Der Schalter am Hook ist deshalb die
eigentliche Abhilfe.

**Danach:** Die Antwort bezieht sich auf die Frage, und die Session-Datei
enthält keine neuen `hook_additional_context`-Einträge.

### Eigenes Skript kann die JSON-Ausgabe von Claude nicht lesen

**Symptom:** Ein eigenes Skript ruft `claude -p … --output-format json` auf
und scheitert beim Einlesen, oder das Feld `result` enthält JSON in einem
Codeblock mit drei Backticks statt reinem JSON.

**Ursache:** `--output-format json` liefert ein gültiges JSON-Objekt (mit
`--verbose` eine Liste von Ereignissen); die Antwort des Modells steht als
Text in `result`. Bittet das Skript das Modell selbst um JSON, darf das Modell
den Text in einen Codeblock packen.

**Abhilfe:** Erst die äußere Ausgabe einlesen, dann aus `result` einen
umschließenden Codeblock entfernen und den Rest einlesen. Schlägt das fehl,
den Text als Text behandeln. tybo selbst macht es so: Ist die Ausgabe kein
JSON, nimmt `src/lib/claude.ts` sie als Text und prüft sie nur auf bekannte
Fehlermuster.

---

## Datenbank

### Verbindung zu Supabase scheitert

**Symptom:** Gespräche fehlen im Verlauf, Fakten und Ziele bleiben nicht
gespeichert, oder `tybo pruefen` meldet Fehler bei Supabase.

**Nachsehen:**

```bash
tybo setup datenbank        # zeigt die Werte als „gesetzt“ und testet Lesen und Schreiben
tybo pruefen
```

**Häufige Ursachen und Abhilfe:**

- **Projekt pausiert (Supabase in der Cloud).** Im
  [Dashboard von Supabase](https://supabase.com/dashboard) die Organisation
  und das Projekt öffnen. Ist es pausiert, „Restore project“ bzw.
  „Resume project“ wählen und warten, bis es wieder bereit ist. Danach
  `tybo pruefen` erneut ausführen. tybo setzt das Projekt nicht selbst fort.
  HTTP `540` bedeutet laut [Supabase](https://supabase.com/kb/troubleshooting/http-status-codes#540-project-paused)
  „Projekt pausiert“. Bei anderen 5xx-Antworten oder einer
  Zeitüberschreitung ist eine Pause nur eine mögliche Ursache; auch eine
  Störung oder Überlastung bei Supabase kommt infrage. Ist das Projekt
  aktiv, die [Statusseite von Supabase](https://status.supabase.com) prüfen
  und später erneut versuchen. Für Supabase auf diesem Rechner oder einem
  eigenen Server gibt es diesen Dashboard-Schritt nicht.
- `SUPABASE_URL` ohne `https://`. `http://` nimmt tybo nur für Supabase auf
  diesem Rechner an (`127.0.0.1` oder `localhost`).
- In der `.env` steht noch ein Platzhalter aus `.env.example`.
- Falscher Schlüssel: `SUPABASE_SERVICE_ROLE_KEY` braucht den Secret key
  (`sb_secret_…`) oder `service_role`, nicht den Publishable key oder
  `anon`. Nur der schreibende Schlüssel kommt an den Zeilenschutz (RLS)
  vorbei.
- Tabellen fehlen (`messages`, `memory`, `logs`, `call_transcripts` und
  weitere). Der Cloud-Weg von `tybo setup datenbank` legt das Schema an. Von
  Hand: im Dashboard **SQL Editor** alle Dateien aus der
  [SQL-Liste](einrichtung.md#sql-dateien-in-reihenfolge) in der angegebenen
  Reihenfolge ausführen, einschließlich der Migrationen. Bei einer bestehenden
  Datenbank ab der ersten fehlenden Datei alle späteren ausführen. Das
  Grundschema allein genügt nicht. Zum Schluss das Schema wie dort beschrieben
  neu laden; bei fehlenden Rechten siehe „Supabase meldet permission denied“.
- Netz: Erreicht der Rechner Supabase überhaupt?

  ```bash
  set -a; . ./.env; set +a
  curl -s -o /dev/null -w "%{http_code}\n" "$SUPABASE_URL/rest/v1/" -H "apikey: $SUPABASE_SERVICE_ROLE_KEY"
  ```

  `401`, `403` und `404` zeigen: Die HTTP-Schnittstelle antwortet; Schlüssel,
  Rechte oder den angefragten Pfad prüfen. Dieser Befehl fragt `/rest/v1/`
  ab, nicht die Tabelle `messages`; ein `404` belegt hier keine fehlende
  Tabelle. `540` heißt bei Supabase in der Cloud „Projekt pausiert“, andere
  `5xx` können auf eine Pause, eine Störung oder Überlastung bei Supabase
  hinweisen. `000` heißt, dass keine HTTP-Antwort ankam: Netz, DNS, Proxy und
  Adresse prüfen. Eine Zeitüberschreitung allein beweist keine falsche
  Adresse. Bei einem eigenen Server dessen Erreichbarkeit und Auslastung
  prüfen.

In `tybo pruefen` wird eine fertig eingetragene Cloud-Datenbank oder eine
selbst eingetragene Datenbank bei einem Verbindungsfehler zur Warnung unter
„Einrichtung / Datenbank“. Sie verweist auf „Datenbank / Verbindung“, wo
der Fehler und die Abhilfe stehen. Die gespeicherte Einrichtung bleibt
erhalten.

**Danach:** `tybo pruefen` zeigt die Verbindung wieder als bestanden. Der
Verbindungstest in `tybo setup datenbank` meldet Lesen und
Schreiben, und eine neue Nachricht steht im Verlauf. Bei „Zugangsdaten selbst
eintragen“ prüft er vor jedem Schreiben das Schema und scheitert bei
fehlenden Migrationen mit dem ersten Dateinamen. Erst danach testet er das
Anlegen und Löschen einer Gedächtniszeile und einer Nachricht mit
Gesprächsschlüssel. Scheitert das Aufräumen, nennt die Meldung die Testzeile
in `messages` oder den Rest in `embedding_reindex_queue`; diese im
Tabelleneditor anhand der genannten Kennung entfernen und erneut testen.

### Nach einem Update: „Der Datenbank fehlen … Migrationen“

**Symptom:** Nach einem Update meldet tybo beim Start in Telegram oder der
WebUI „Der Datenbank fehlen … Migrationen: …“, oder `tybo pruefen` zeigt
`✗ Schema: Nachholen mit tybo setup datenbank. Es fehlt …`. Erinnerungen,
Abschnitte langer Nachrichten oder die Suche gehen dann nicht.

**Ursache:** Das Update hat neuen Code geholt, aber die neuen Dateien aus
`db/migrations/` sind noch nicht in der Datenbank. Die Schemaprobe vergleicht
je Datei ein Merkmal über die REST-Schnittstelle
([einrichtung.md](einrichtung.md#schemaprobe)).

**Abhilfe:**

- Supabase in der Cloud: `tybo setup datenbank` mit einem frischen
  Zugangstoken (`sbp_…`). Der Ablauf spielt nur ein, was noch fehlt.
- Supabase auf diesem Rechner: `tybo datenbank start`. Läuft Supabase schon,
  spielt der Befehl die fehlenden Dateien ein und ändert sonst nichts.
  Scheitert eine Datei, endet er mit Exit 1 und nennt sie; die Meldung von
  Postgres zeigt der SQL-Editor in Studio (`tybo datenbank start --studio`).
- Eigene Zugangsdaten: ab der ersten fehlenden Datei **alle späteren
  Dateien**, auch bereits eingespielte, im SQL-Editor ausführen. Maßgeblich
  ist die [vollständige SQL-Liste](einrichtung.md#sql-dateien-in-reihenfolge),
  nicht nur die Auswahl in der Meldung. Eine ältere Datei allein kann neuere
  Funktionen zurücksetzen. `db/schema.sql` allein nie auf eine bestehende
  Datenbank anwenden; die ganze Folge in Reihenfolge ist wiederholbar.
  Danach `notify pgrst, 'reload schema';` im SQL-Editor ausführen und den
  Verbindungstest wiederholen. Beim Weg „Zugangsdaten selbst eintragen“
  führt `tybo setup datenbank` selbst keine SQL-Datei aus.

Vorher den Bilder-Ordner in **Storage** prüfen:
`20260909_security_knowledge.sql` stellt einen öffentlichen Ordner
`tybo-assets` privat, im SQL-Editor ohne Rückfrage. Seine öffentlichen
Bildlinks sind danach nicht mehr erreichbar. Der lokale automatische Ablauf
bricht bei einem öffentlichen Ordner vorher ab.

Danach den Bot neu starten (`bun run restart:request "Schema"` bzw. in der
WebUI „Neustart anfordern“).

**„Schema: nicht prüfbar“:** Die Probe bekam keine verwertbare Antwort
(Netzfehler, Zeitüberschreitung, abgelehnter Schlüssel, fehlende Rechte). Das
heißt nicht, dass etwas fehlt. Erst die Zeile „Verbindung“ und den Schlüssel
prüfen (oben); mit dem öffentlichen statt dem Server-Schlüssel bleibt die
Probe immer „nicht prüfbar“.
Auch der Verbindungstest für selbst eingetragene Zugangsdaten meldet das nur
als Hinweis, ohne eine fehlende Datei zu behaupten. Nach Beheben der Ursache
erneut testen; erfolgreiche Schreibproben allein belegen kein vollständiges
Schema.

**Danach:** `tybo pruefen` zeigt `✓ Schema: alle Migrationen eingespielt`,
und beim nächsten Start kommt keine Meldung mehr.

### Supabase meldet „permission denied“

**Symptom:** Der Verbindungstest von `tybo setup datenbank` meldet
„Supabase verweigert dem Schlüssel das Recht, … (permission denied for
sequence memory_id_seq)“ oder ähnlich, oder im Log steht
`permission denied for table …` (Fehlercode `42501`), obwohl der Secret- bzw.
`service_role`-Schlüssel eingetragen ist.

**Ursache:** Supabase gibt Tabellen und Zähler im Schema `public` nicht mehr
von selbst für die REST-Schnittstelle frei (neue Projekte seit dem
30.05.2026, bestehende ab dem 30.10.2026). Ohne ausdrückliches `GRANT` darf
auch `service_role` nichts. Ältere Fassungen von `db/schema.sql` vergaben
diese Rechte nicht; vor allem die Zähler `messages_id_seq`, `memory_id_seq`,
`logs_id_seq` und `call_transcripts_id_seq` blieben gesperrt, und neue Zeilen
scheiterten.

**Abhilfe:**

- Supabase in der Cloud: `tybo setup datenbank` noch einmal ausführen. Fehlt
  die Migration `20261021_base_grants.sql`, spielt der Ablauf sie ein.
- Sonst: im Dashboard **SQL Editor** den Inhalt von
  `db/migrations/20261021_base_grants.sql` ausführen. Die Datei vergibt nur
  Rechte, ändert keine Daten und darf mehrfach laufen. `db/schema.sql` allein
  dafür nicht neu einspielen; das setzt Policies und Suchfunktionen zurück.

Bleibt die Meldung, stimmt der Schlüssel nicht (siehe oben). Mehr:
[einrichtung.md](einrichtung.md#rechte-der-tabellen).

**Danach:** Die Schreibprobe in `tybo setup datenbank` gelingt, und das Log
zeigt keine `42501` mehr.

### Lokales Supabase startet nicht

Gilt für „Supabase auf diesem Rechner“ (`tybo setup datenbank`, in Docker).
Die Supabase-CLI kommt über Bun in genau der Version, die tybo nutzt
(`bunx --bun supabase@2.118.0`; ohne `--bun` verlangt ihr Starter Node).

**Nachsehen:**

```bash
docker info --format '{{.ServerVersion}}'            # läuft Docker?
bunx --bun supabase@2.118.0 status --workdir .        # läuft Supabase?
docker ps --filter label=com.supabase.cli.project=tybo --format '{{.Names}}  {{.Ports}}'   # nur 127.0.0.1:544xx?
docker network inspect supabase_network_tybo --format '{{json .Options}}'                # host_binding_ipv4 127.0.0.1?
```

| Meldung oder Zeichen | Ursache und Abhilfe |
|---|---|
| „Docker fehlt. …“ | Es gibt keinen Befehl `docker`. Auf dem Mac OrbStack, Docker Desktop oder Colima installieren (`brew install colima docker`, dann `colima start`), unter Linux die Docker Engine. tybo installiert Docker nie selbst. |
| „Docker läuft nicht: …“ | Docker Desktop bzw. OrbStack öffnen oder `colima start`. Zeigt `docker context ls` auf einen anderen Docker: `docker context use <name>`. |
| „… keine Berechtigung …“ | Linux: `sudo usermod -aG docker $USER`, dann ab- und wieder anmelden. |
| „Die Supabase-CLI ließ sich nicht laden. …“ | Beim ersten Mal lädt Bun die CLI aus npm (rund 130 MB). Internet prüfen; `bunx --bun supabase@2.118.0 --version` zeigt den eigentlichen Fehler. Node.js ist nicht nötig. |
| „… ein Port im Bereich 54420 bis 54429 belegt …“ | Ein anderes Programm oder ein altes Supabase hält einen Port von tybo. `docker ps` zeigt den Container; ein fremdes Supabase-Projekt in dessen Ordner mit `supabase stop` anhalten. Die Ports stehen in `supabase/config.toml`. |
| „… Speicherplatz für die Docker-Images fehlt …“ | `docker system prune` löscht ungenutzte Images und Container, die Volumes von tybo bleiben. Bei Docker Desktop unter Settings, Resources die virtuelle Festplatte vergrößern. |
| „Supabase ist nach 20 Minuten noch nicht gestartet. …“ | Der erste Start lädt mehrere GB. Noch einmal versuchen; geladene Images bleiben. |
| „Supabase war nicht nur auf diesem Rechner erreichbar …“ | Ein Port hing nicht an `127.0.0.1` oder war aus dem Heimnetz erreichbar. Die Docker-Einstellung `"ip"` in `daemon.json` hilft hier nicht, sie gilt nur für das Netz `bridge`. Supabase läuft im Netz `supabase_network_tybo`, das der Assistent mit `com.docker.network.bridge.host_binding_ipv4=127.0.0.1` anlegt. Fehlt die Option (zweiter Befehl oben): `bunx --bun supabase@2.118.0 stop --workdir .`, `docker network rm supabase_network_tybo`, neu einrichten. |
| „Das Docker-Netz supabase_network_tybo gibt es schon, aber ohne Bindung an 127.0.0.1 …“ | Wie eine Zeile darüber: anhalten, Netz entfernen, neu einrichten; der Assistent legt es richtig an. |
| „Achtung: Supabase-Dienste laufen womöglich noch …“ | Der Schutz-Stopp ist gescheitert. Sofort `bunx --bun supabase@2.118.0 stop --workdir .`; zeigt `docker ps --filter label=com.supabase.cli.project=tybo` danach noch Container, diese mit `docker stop <name>` anhalten. |
| Nach einem Neustart des Rechners antwortet die Datenbank nicht | Siehe „Nach Neustart kein Gedächtnis“ unten. Kurz: Docker starten, dann `tybo datenbank start`. |
| Der Rechner wird sehr langsam | Unter 8 GB Arbeitsspeicher, oder die Docker-VM bekommt zu wenig. Bei Docker Desktop unter Settings, Resources mehr zuteilen, bei Colima `colima start --memory 6`. |

**Daten:** Sie liegen in den Docker-Volumes `supabase_<dienst>_tybo`.
`supabase stop` hält an und behält sie. `supabase stop --no-backup` und
`docker volume rm` **löschen** Gespräche, Gedächtnis und Bilder; beides nur,
wenn du wirklich von vorn anfangen willst. `project_id` in
`supabase/config.toml` nicht ändern: Eine andere ID bedeutet neue, leere
Volumes.

**Danach:** `tybo datenbank status` meldet, dass Supabase läuft.

### Nach Neustart kein Gedächtnis

Gilt für Supabase auf diesem Rechner.

**Symptom:** Nach einem Neustart oder nach dem Aufwachen des Rechners weiß
tybo nichts mehr von früheren Gesprächen, oder `tybo setup` meldet bei der
Datenbank „antwortet aber nicht“. Meist sind die Daten nicht weg, Docker oder
Supabase laufen nur noch nicht.

**Nachsehen:**

```bash
tybo datenbank status        # läuft es? fehlt die Edge Runtime?
tail -20 logs/supabase.log   # was der Autostart beim Anmelden gemacht hat
```

| Zeichen | Ursache und Abhilfe |
|---|---|
| „läuft nicht (Docker läuft nicht)“ | Docker startet nicht beim Anmelden. Docker Desktop: Settings, General, „Start Docker Desktop when you sign in to your computer“. OrbStack: „Start at login“. Colima: `brew services start colima`. Linux: `sudo systemctl enable docker`. Dann `tybo datenbank start`. |
| „läuft nicht“, Docker läuft | Der Autostart von Supabase fehlt oder ist gescheitert. `tybo setup autostart` richtet `ai.tybo.supabase` bzw. `tybo-supabase` ein; `tybo pruefen` zeigt ihn unter „supabase (Autostart)“. Sofort: `tybo datenbank start`. |
| „Edge Runtime fehlt“ | Nach einem Neustart üblich, die Edge Runtime hat keine Neustart-Regel. `tybo datenbank start` startet Supabase einmal vollständig neu. |
| In `logs/supabase.log`: „Docker läuft nach 5 Minuten noch nicht“ | Docker kam beim Anmelden zu spät. Den Start beim Anmelden einschalten (erste Zeile) und `tybo datenbank start` aufrufen. |
| `tybo pruefen` meldet „Letzter Aufruf fehlgeschlagen“ (Mac) bzw. „Letzter Start fehlgeschlagen“ (PM2, auch wenn `tybo-supabase` `online` ist) | Der Grund steht in `logs/supabase.log`; die Meldungen dort sind dieselben wie unter „Lokales Supabase startet nicht“. |
| „läuft“, tybo erinnert sich trotzdem nicht | Zeigt `SUPABASE_URL` in der `.env` auf `http://127.0.0.1:54421`? Mit `tybo setup datenbank` prüfen. Wurden die Volumes gelöscht (etwa mit `supabase stop --no-backup`), hilft nur die letzte Sicherung: [einrichtung.md](einrichtung.md), „Supabase lokal im Alltag“, Wiederherstellen. |

Nachrichten, die ankamen, während Supabase stand, beantwortet tybo ohne
verfügbares Datenbankgedächtnis. Er merkt sie lokal vor und trägt sie nach,
sobald die Datenbank wieder erreichbar ist. Die Grenzen stehen im folgenden
Abschnitt.

**Danach:** `tybo datenbank status` meldet „läuft“, und tybo kennt frühere
Gespräche wieder.

### Datenbank-Sicherung scheitert oder ist unvollständig

`tybo datenbank sichern` funktioniert für Cloud, eigenen Server und lokales
Supabase. Es greift nie auf eine alte Sicherung zurück, wenn die Datenbank
nicht antwortet. Ein fehlgeschlagener Lauf endet mit Exit 1 und einer
Fehlerzeile; die Routine meldet den Fehler über ihren Wrapper.

| Meldung oder Beobachtung | Abhilfe |
|---|---|
| `SUPABASE_URL fehlt` oder `SUPABASE_SERVICE_ROLE_KEY fehlt` | `tybo setup datenbank` für die gewählte Datenbank abschließen. Keine Schlüssel in einen Chat oder Fehlerbericht kopieren. |
| Tabelle nicht lesbar, HTTP 401 oder 403 | Schlüssel und Tabellenrechte über die Einrichtung prüfen. Ein öffentlicher Schlüssel genügt nicht. |
| Tabelle nicht lesbar, HTTP 404 | Datenbankschema mit der aktuellen tybo-Fassung abgleichen; keine fehlende Tabelle als leer behandeln. |
| Verbindung oder Schreibrechte prüfen | Internet, Erreichbarkeit des Supabase-Projekts, freien Platz und Schreibrecht im Ziel prüfen. Danach erneut starten oder den REST-Export fortsetzen. |
| Ordner ohne `sicherung.txt` | Kein vollständiger Stand. Bei REST: `tybo datenbank sichern --fortsetzen <Sicherungsordner>`. Lokale Dumps werden nach Abbruch gelöscht und neu begonnen. |
| Zwischenstand gehört zu anderer Installation, Datenbank oder Programmfassung | Mit `tybo datenbank sichern` neu beginnen. Zwischenstände und Herkunftsdatei nicht von Hand umschreiben. |
| `config/sicherung.json` ungültig | Mit `config/sicherung.example.json` vergleichen: nur `ziel`, `behaltenTage`, `unvollstaendigTage`, Fristen als ganze Tage von 1 bis 3650. |
| Sicherung läuft bereits | Lauf abwarten. Eine Sperre eines noch lebenden Prozesses wird nie entfernt; nach einem abgestürzten Prozess kann der nächste Lauf die veraltete Sperre selbst übernehmen. |
| Fehlend (404) im Inhaltsverzeichnis | Das Bild wurde vor dem Download gelöscht. Der übrige Export ist vorhanden; dieses Bild fehlt. |
| Lokale Datei ausgelassen | `sicherung.txt` nennt den Grund: etwa `.env`-Wert, Größenlimit, Verknüpfung oder während des Lesens verändert. Betroffene Einstellungen getrennt sichern. |
| Sicherung vollständig, Erfolgsmeldung nicht zugestellt | Der Sicherungsordner bleibt gültig. Zustellung an WebUI oder Telegram prüfen. |
| Alte Sicherungen bleiben | Erst nach einem erfolgreichen Lauf wird aufgeräumt. Aktueller und jüngster vollständiger Stand, fremde Ordner und alte Dumps ohne `herkunft.json` bleiben immer. |

Protokolle der Routine: `logs/datenbank-sicherung.log` und
`logs/datenbank-sicherung.error.log`; Übersicht unter Einstellungen →
Routinen oder `/routinen datenbank-sicherung`. Bei vielen Bildern ein Ziel
außerhalb von `data/` wählen. Die `.env` ist nicht enthalten und muss getrennt
gesichert werden. [Vollständige Anleitung](einrichtung.md#sicherung-und-export).

### Datenbank vorübergehend nicht erreichbar

**Symptom:** tybo meldet einmal: „Die Datenbank ist gerade nicht erreichbar.
Ich antworte weiter und merke Nachrichten lokal zum Nachtragen vor. Neue
Fakten, Ziele und Erinnerungen kann ich vorerst nicht speichern.“

**Was weiterläuft:** Nachrichten und sichtbare Meldungen bleiben in einer
lokalen SQLite-Warteschlange. Sie bekommen beim Eingang eine feste Kennung
und einen Zeitpunkt. In der geöffneten WebUI erscheinen sie sofort nach
dem Vormerken, auch gespiegelte Telegram-Nachrichten. Beim Nachtragen
entsteht kein zweites Live-Ereignis. Fakten, Ziele und Erinnerungen werden
nicht vorgemerkt. Bei gescheiterten Merk-Tags steht weiterhin die Meldung
„Teilweise übernommen“ im Gespräch.

Der Bot versucht beim Start und danach alle 30 Sekunden, die Warteschlange
abzuarbeiten, auch ohne neue Nachricht. Er beginnt beim ältesten Eintrag
und nutzt die Edge Function, damit nach Möglichkeit Embeddings entstehen.
Ist die Warteschlange leer, meldet er einmal die Wiederkehr. Der
Störungszustand übersteht einen Neustart. Die Meldungen stehen auch ohne
Telegram in der WebUI. Für Telegram wird ein Versandversuch vorab verbucht:
Ein Absturz genau in diesem Moment kann die Telegram-Meldung auslassen;
eine unklare Zustellung wird nicht erneut und womöglich doppelt gesendet.

**Fristen:** Gewöhnliche Datenbank- und Edge-Aufrufe warten höchstens zehn
Sekunden. Das Speichern vor dem Turn hat eine eigene Frist. Sobald der Turn
die Session-Sperre und einen freien Platz hat, teilen die Kontextleser bis
zum Motorstart eine Frist ab ihrem ersten Datenbankzugriff, einschließlich
der Gedächtnissuche. Wartezeit und vorherige Medienvorbereitung zählen nicht
mit. Ein abgelaufenes Budget ohne gesendete Anfrage gilt nicht als
Datenbankstörung. Bei bekannter Störung werden Nachrichten sofort vorgemerkt
und Datenbankleser antworten leer. Dateiübertragungen und Importe haben je Aufruf 120 Sekunden,
Löschaufrufe 60 Sekunden. Diese Grenzen lassen dem Motor seine eigene Laufzeit.

**Grenzen und Einstellungen:** In der `.env` sind folgende positive ganze
Zahlen möglich; nach einer Änderung tybo regulär neu starten.

| Einstellung | Standard | Bedeutung |
|---|---|---|
| `TYBO_SUPABASE_TIMEOUT_MS` | `10000` | Gewöhnliche Datenbankfrist in Millisekunden |
| `TYBO_MESSAGE_RETRY_MS` | `30000` | Abstand der Nachträge in Millisekunden |
| `TYBO_MESSAGE_QUEUE_MAX` | `500` | Höchstzahl vorgemerkter Einträge einschließlich Meldungen |
| `TYBO_MESSAGE_QUEUE_BYTES` | `20971520` | Höchstsumme der gespeicherten Nachrichteninhalte samt Metadaten in Bytes |

Bei Überfüllung fallen die ältesten Einträge heraus. Im Log steht dann
`[Nachrichten] Warteschlange voll`, ohne Gesprächsinhalte. Ein einzelner
Eintrag über der Bytegrenze wird abgewiesen. Die Grenze ist keine Garantie,
dass eine beliebig lange Störung verlustfrei bleibt. SQLite braucht
zusätzlich Platz für Tabellen und Verwaltung.

Die Datei `data/message-retry.sqlite` enthält Klartext und ist nur für den
Besitzer lesbar und schreibbar (0600). Mit `TYBO_MESSAGE_QUEUE_PATH` lässt
sich ein anderer absoluter Pfad wählen; Bot und Sprach-Brücke müssen
dieselbe Datei verwenden. Ein Prozess trägt nach, alle dürfen einreihen.
Gespräch löschen und `tybo daten loeschen` entfernen auch wartende Einträge,
damit diese beim nächsten Versuch nicht wieder auftauchen.

**Dubletten:** Vor jedem erneuten Schreiben prüft tybo die Kennung im Chat,
auch wenn die Function gespeichert hat und ihre Antwort verlorenging.
Die Migration `20261119_message_identity.sql` schützt zusätzlich atomar
gegen gleichzeitige Schreiber. Einspielen wie unter
[Neue Migrationen nach einem Update](einrichtung.md#schnellweg-ein-befehl) und in der
[SQL-Liste](einrichtung.md#sql-dateien-in-reihenfolge) beschrieben.

### Semantische Suche fällt still auf Textsuche zurück

**Symptom:** tybo speichert Nachrichten und findet frühere Gespräche, aber
nur bei wörtlichen Treffern. Wissenseinträge bekommen kein Embedding.

**Warum:** Speichern und Suchen gehen zuerst
über die Edge Functions `store-telegram-message` und `search-memory`.
Antworten diese nicht mit Erfolg, versucht tybo nach der Dublettenprüfung
direkt ohne Embedding zu speichern bzw. sucht nur nach Text. Fehlt eine
Function (HTTP 404), ist dieser Rückfall normal und zählt nicht als
Datenbankstörung. Andere Embedding-Probleme werden höchstens einmal pro
Stunde im Gespräch gemeldet. Während einer Datenbankstörung unterbleibt
diese zusätzliche Warnung; dann gilt die Meldung zum lokalen Nachtragen.

**Häufige Ursachen:**

- Die Edge Functions sind nicht deployt, oder in Supabase fehlt das Secret
  `OPENAI_API_KEY` bzw. bei `EMBEDDING_PROVIDER=gemini` das Secret
  `GEMINI_API_KEY`. Dann wird gespeichert, aber ohne Embedding.
- Der eingestellte Anbieter passt nicht zu dem, den die Datenbank festhält
  (Tabelle `embedding_settings`): etwa `EMBEDDING_PROVIDER=gemini` in der
  `.env`, die Datenbank kennt aber OpenAI, oder Bot und Functions sind
  verschieden eingestellt. Dann entsteht mit Absicht kein Embedding, damit
  keine unvergleichbaren Werte gemischt werden. Beim Start steht im Log
  `[embedding] ACHTUNG: …`, und `tybo pruefen` meldet es. Nachsehen:
  `select * from embedding_settings;` im SQL Editor. Den Anbieter wirklich
  wechseln: `tybo setup suche`, dann „Alles neu berechnen“.
- Eine Neuberechnung nach einem Anbieterwechsel läuft noch oder wurde
  unterbrochen. So lange sucht tybo mit Absicht nur nach Text. Stand:
  `tybo suche status`. Steht sie still, macht `tybo suche neu-berechnen` beim
  letzten Stapel weiter (Ausgabe im Hintergrund: `logs/embedding-reindex.log`).
  Danach tybo neu starten (WebUI: Neustart anfordern), damit der Bot die neue
  `.env` liest.
- Ein Begriff steht in einer langen Nachricht weit hinten (nach Zeichen
  8.000) und wird nicht gefunden: dafür gibt es die Abschnitte
  (`message_chunks`, Migration `20261015_message_chunks.sql`). Fehlt die
  Migration, sucht tybo nur in den ersten 8.000 Zeichen. Stand mit
  `tybo suche status`, offene Abschnitte rechnet `tybo suche abschnitte` nach.
- Ollama auf diesem Rechner: Die Functions laufen in Docker und erreichen
  `localhost:11434` nicht. In `supabase/functions/.env` muss
  `OLLAMA_URL=http://host.docker.internal:11434` stehen (das schreibt
  `tybo setup suche`). Unter Linux muss Ollama dafür auf mehr als 127.0.0.1
  hören (`OLLAMA_HOST=0.0.0.0`).
- In der `.env` steht ein neuer Schlüssel (`sb_secret_…`), die Functions
  wurden aber ohne `--no-verify-jwt` deployt. Dann prüft Supabase vorab ein
  JWT, der neue Schlüssel ist keins, und die Anfrage endet mit 401.
- Deployt ist eine ältere Fassung der Functions, die nur
  `Authorization: Bearer <service_role>` kennt. Mit `sb_secret_…` schickt
  tybo den Schlüssel nur im Kopf `apikey`.
- In `SUPABASE_SERVICE_ROLE_KEY` steht der Publishable- oder `anon`-Schlüssel.
  Die Functions lassen nur Secret- bzw. `service_role`-Schlüssel durch.

**Nachsehen:** Im Projektordner; der Schlüssel kommt aus der `.env` und wird
nicht angezeigt:

```bash
set -a; . ./.env; set +a
curl -s -o /dev/null -w "%{http_code}\n" -X POST "$SUPABASE_URL/functions/v1/search-memory" \
  -H "apikey: $SUPABASE_SERVICE_ROLE_KEY" \
  -H 'Content-Type: application/json' \
  -d '{"chat_id":"0","query":"test"}'
```

Mit einem alten `service_role`-Schlüssel zusätzlich
`-H "Authorization: Bearer $SUPABASE_SERVICE_ROLE_KEY"` mitgeben.

| Antwort | Bedeutung |
|---|---|
| `200` | Die Function antwortet. |
| `401` | Schlüssel falsch, oder `verify_jwt` ist noch an. |
| `404` | Die Function ist nicht deployt. |
| `503` | Der Function fehlen ihre eigenen Schlüssel (`SUPABASE_SECRET_KEYS` bzw. `SUPABASE_SERVICE_ROLE_KEY` in ihrer Umgebung). |

**Abhilfe:** Die Functions aus `supabase/functions/` neu deployen, jede mit
`--no-verify-jwt`. Den Schlüssel prüft jede Function selbst
(`supabase/functions/_shared/auth.ts`), und `supabase/config.toml` setzt
`verify_jwt = false` für alle drei:

```bash
supabase functions deploy store-telegram-message --no-verify-jwt
supabase functions deploy search-memory --no-verify-jwt
supabase functions deploy embed-knowledge --no-verify-jwt
```

Alte `service_role`-Schlüssel funktionieren danach weiter.

**Danach:** Der Prüfbefehl oben liefert `200`, und eine Suche nach einem
sinngleichen, aber anders formulierten Satz findet das frühere Gespräch.

---

## Dienste, Sprache und Werkzeuge

### Bot-Dienst startet nicht (macOS)

**Symptom:** `launchctl list | grep ai.tybo.telegram-relay` zeigt keine Zeile,
oder vorn steht dauerhaft `-` und in der Mitte ein Exit-Code ungleich 0. Der
Bot antwortet nicht, obwohl `tybo setup autostart` durchlief.

**Nachsehen:**

```bash
launchctl list | grep ai.tybo                                       # alle Dienste von tybo
plutil -lint ~/Library/LaunchAgents/ai.tybo.telegram-relay.plist    # Datei lesbar?
plutil -extract ProgramArguments xml1 -o - ~/Library/LaunchAgents/ai.tybo.telegram-relay.plist
tail -n 50 logs/telegram-relay.error.log
```

Die Plist erzeugt tybo aus seinem Dienstkatalog (`src/lib/services/catalog.ts`):
der erste Eintrag in `ProgramArguments` ist der absolute Pfad zu Bun, dazu
`WorkingDirectory` mit dem Projektordner und ein eigener `PATH`. Die beiden
Logdateien stehen unter `StandardOutPath` und `StandardErrorPath`.

| Zeichen | Ursache und Abhilfe |
|---|---|
| `plutil` meldet einen Fehler | Die Datei wurde von Hand geändert. `tybo dienste telegram-relay` schreibt sie neu und lädt sie. |
| Pfad zu Bun oder Projektordner gibt es nicht mehr | Bun wurde verschoben oder der Ordner umbenannt. Im richtigen Ordner `tybo dienste telegram-relay` ausführen. |
| Fehler-Log nennt eine fehlende Variable oder eine ungültige `.env` | Den Wert in der `.env` korrigieren, dann `tybo pruefen`. launchd startet den Bot von selbst neu (`KeepAlive`). |
| Bot läuft, antwortet aber nur über Ersatzmodelle | Die Claude CLI fehlt im `PATH` der Plist, meist weil sie nach dem Einrichten installiert oder verschoben wurde. `tybo dienste telegram-relay` schreibt den `PATH` mit dem jetzigen Ordner der CLI neu. |
| Zeile fehlt ganz | Der Dienst ist nicht geladen. `tybo dienste telegram-relay` lädt ihn. |

`tybo dienste` lässt unveränderte, schon geladene Dienste in Ruhe und lädt nur
neu, was sich geändert hat oder fehlt. Wer die Ereignisse von launchd selbst
sehen will: `log show --last 10m --predicate 'process == "launchd"' | grep ai.tybo`.

**Danach:** `launchctl list | grep ai.tybo.telegram-relay` zeigt vorn eine
Prozessnummer, und eine Testnachricht bekommt eine Antwort.

---

### systemd-Dienst startet nicht (Linux, Raspberry Pi)

Gilt für den Bot als systemd-Benutzerdienst `tybo-telegram-relay`, den
`tybo setup autostart` unter Linux mit systemd einrichtet. Alle Befehle als
dein Benutzer ausführen, nie mit `sudo`: `systemctl --user` braucht die
eigene Anmeldesitzung (`XDG_RUNTIME_DIR`), unter `sudo` fehlt sie.

**Symptom:** Der Bot antwortet nicht, `tybo pruefen` meldet den Dienst als
gestoppt oder „antwortet nicht (systemctl --user)“.

**Nachsehen:**

```bash
systemctl --user status tybo-telegram-relay
tail -n 50 logs/telegram-relay.error.log
loginctl show-user "$USER" -p Linger        # Linger=yes: startet auch ohne Anmeldung
```

| Zeichen | Ursache und Abhilfe |
|---|---|
| „Failed to connect to bus“ | `tybo setup` lief über `sudo`, `su` oder ohne Anmeldesitzung. Als normaler Benutzer per SSH oder am Gerät anmelden und erneut ausführen. |
| Bot läuft erst, wenn du dich anmeldest | Linger ist aus. Einmal `sudo loginctl enable-linger "$USER"`, dann `tybo setup autostart`; der Schritt prüft es. |
| Antworten nur über Ersatzmodelle, dazu einmal je Gespräch „Claude Code ist auf diesem Rechner nicht installiert oder nicht im Suchpfad des Dienstes“ | Der Dienst findet die Claude CLI nicht ([mehr](#claude-code-ist-nicht-installiert-oder-nicht-im-suchpfad)). Die Unit-Datei setzt ihren `PATH` beim Anlegen. Wurde die CLI danach installiert oder verschoben, den Dienst neu anlegen (Befehle unten). Fehlt Bun, startet der Dienst gar nicht. |
| `status` zeigt ständige Neustarts | `Restart=always` startet den Bot nach jedem Ende neu, auch nach einem Fehler in der `.env`. Der Grund steht im Fehler-Log. Anhalten bis zur Korrektur: `systemctl --user stop tybo-telegram-relay`. |
| `tybo-telegram-relay` steht zusätzlich in `pm2 list` oder in `~/.pm2/dump.pm2` | Zwei Bots holen dieselben Nachrichten. Einen entfernen, siehe [Zwei Bots laufen gleichzeitig](#zwei-bots-laufen-gleichzeitig). `tybo setup autostart` legt nie einen zweiten an. |

Dienst neu anlegen, nachdem sich Pfade geändert haben:

```bash
systemctl --user disable --now tybo-telegram-relay
rm ~/.config/systemd/user/tybo-telegram-relay.service
tybo setup autostart
```

**Danach:** `systemctl --user status tybo-telegram-relay` zeigt
`active (running)`, und eine Testnachricht bekommt eine Antwort.

---

### Dienste unter PM2 fehlen nach einem Neustart

Gilt, wenn der Bot (`tybo-telegram-relay`) oder Supabase (`tybo-supabase`)
unter PM2 laufen, also unter Linux ohne systemd-Benutzerdienst oder auf
einem Server.

**Symptom:** Nach einem Neustart des Rechners zeigt `pm2 list` nichts oder
den Bot als `stopped`.

**Nachsehen:** `pm2 list` und `pm2 startup`. Meldet `pm2 startup` eine Zeile
zum Ausführen, ist PM2 selbst noch nicht als Systemdienst eingetragen.

**Abhilfe:** Die Zeile, die `pm2 startup` ausgibt, einmal ausführen (meist mit
`sudo`). Die Liste der Dienste speichern `tybo setup` und `tybo dienste`
selbst mit `pm2 save`; fehlt der Bot darin, `tybo dienste telegram-relay`.
Nur die Dienste von tybo anfassen, nie alle PM2-Prozesse auf einmal: Auf
einem Server laufen dort oft auch fremde Programme.

**Danach:** Nach dem nächsten Neustart zeigt `pm2 list` den Bot als `online`.
Mehr: [erweiterungen.md](erweiterungen.md#linux-dienste-nach-neustart).

---

### Check-in oder Morgenbriefing kommen nicht

**Symptom:** Zur eingestellten Zeit kommt keine Nachricht, auch keine
Fehlermeldung.

**Nachsehen:** Erst klären, ob der Dienst überhaupt eingerichtet ist und lief.

```bash
launchctl list | grep -E 'ai.tybo.(smart-checkin|morning-briefing)'   # macOS
systemctl --user list-timers 'tybo-*'                                 # Linux mit systemd
crontab -l | grep '# tybo-'                                           # Linux ohne systemd
tail -n 30 logs/smart-checkin.log logs/morning-briefing.log
```

Unter Linux mit systemd laufen beide als Benutzer-Timer `tybo-smart-checkin`
und `tybo-morning-briefing`, ohne systemd als Zeilen in der crontab. Die
Zeilen enthalten den vollen Pfad zu Bun und einen eigenen `PATH`, weil cron
sonst weder Bun noch die Claude CLI findet.

**Abhilfe:**

- Kein Dienst zu sehen: `tybo dienste` richtet beide ein, die Zeiten kommen
  aus den Einstellungen von tybo.
- Dienst da, aber kein Lauf im Log: Der Rechner schlief zur fälligen Zeit,
  auf dem Mac war nach einem Neustart niemand angemeldet oder unter Linux
  ohne Linger lief keine Sitzung. Auf dem Mac im Benutzerkonto von tybo am
  Bildschirm oder per erreichbarer Bildschirmfreigabe anmelden, mit FileVault
  zuerst den Mac entsperren. Siehe [Autostart auf dem Mac](einrichtung.md#autostart-auf-dem-mac)
  und den Abschnitt zu systemd oben.
- Lauf im Log, aber keine Nachricht: Der Check-in entscheidet selbst, ob es
  etwas zu sagen gibt; ein Lauf ohne Nachricht ist kein Fehler. Von Hand
  probieren: `bun run checkin` bzw. `bun run briefing`.
- Fehler im Log: siehe [Routine meldet Fehler](#routine-meldet-fehler).

Auch ein Lauf von Hand hält die Regeln ein und kann ohne Nachricht mit Exit 0
enden. Die Ausgabe nennt dann den Grund, beim Briefing etwa
`[briefing] skipped (window)`:

| Grund | Bedeutung |
|---|---|
| `window` | außerhalb des Zeitfensters, beim Briefing Standard 09:00 bis 12:00 |
| `quiet` | in der Ruhezeit, Standard 21:00 bis 08:00 |
| `quiet` beim Briefing-Beginn | der Dienst startet nur am Fensterbeginn; liegt dieser in der Ruhezeit, kommt an diesem Tag kein Briefing. Ruhezeit spätestens am Briefing-Beginn enden lassen |
| `done-today` | heute schon zugestellt; das Briefing kommt höchstens einmal je Tag |
| `snoozed` | gerade schlummern gelegt |
| `gap` | Check-in: der letzte liegt weniger als 90 Minuten zurück |
| `disabled` | die Art ist ausgeschaltet |

Zeitfenster und Ruhezeit stehen im Block `proactive` von
`config/settings.json` und in der WebUI unter Einstellungen → Routinen →
„Briefing und Check-in“. Ein [vollständiges Beispiel mit Briefing um 07:30](erweiterungen.md#check-in-und-morgenbriefing)
erklärt auch die festen Check-in-Startzeiten, die gezielte Einrichtung mit
`tybo dienste morning-briefing` bzw. `tybo dienste smart-checkin` und den
Vorrang einer alten `config/schedule.json`.
Nur den Inhalt prüfen, ohne Regeln und ohne Versand:
`bun run briefing --dry-run` zeigt den Text, sendet nichts und merkt sich
nichts.

**Danach:** `bun run briefing --dry-run` zeigt ein Briefing mit allen
eingerichteten Quellen. Im Zeitfenster und noch ohne Briefing an diesem Tag
endet `bun run briefing` mit `[briefing] sent`, und das Briefing steht im
Chat.

---

### Routine meldet Fehler

**Symptom:** Im Direktchat oder in der WebUI steht
`⚠️ Routine <name> fehlgeschlagen (Exit <code>, <dauer>)` oder
`⏰ Routine <name> ist nicht gelaufen (fällig <zeit>)`.

**Nachsehen:**

1. **Die Fehlerzeile lesen.** Die zweite Zeile der Meldung ist die letzte
   Zeile, die die Routine auf stderr geschrieben hat (sonst die letzte Zeile
   der Ausgabe). Oft steht dort schon die Ursache, etwa „Quelldaten fehlen:
   …“ bei einer Routine, die die Regel „keine alten Daten“ einhält.
2. **Das Log öffnen.** Die Meldung nennt den Pfad aus der Plist
   (`StandardErrorPath`, sonst `StandardOutPath`), etwa
   `tail -n 50 logs/health-check.error.log`.
3. **Den Verlauf ansehen.** `/routinen <name>` zeigt die letzten 20 Läufe mit
   Zeit, Dauer, Exit-Code und den letzten Zeilen der Ausgabe. So siehst du,
   seit wann sie scheitert.

**Beispiel: anderer Interpreter nach einem Update.** Eine Routine ruft
`python3` auf. Nach einem Homebrew-Update zeigt `python3` im `PATH` des
Dienstes auf ein anderes Python, dem ein Modul fehlt; die Fehlerzeile lautet
dann etwa `ModuleNotFoundError: No module named '…'`. Im Terminal geht alles,
weil dort ein anderer `PATH` gilt. Welches Python der Dienst sieht:

```bash
plutil -extract EnvironmentVariables.PATH raw ~/Library/LaunchAgents/<label>.plist
PATH="<ausgegebener PATH>" which python3
PATH="<ausgegebener PATH>" python3 --version
```

Abhilfe: in der Plist den absoluten Pfad zum gewünschten Interpreter in
`ProgramArguments` eintragen oder den `PATH` in `EnvironmentVariables`
passend ordnen und den Dienst neu laden.

**„Nicht gelaufen“, obwohl der Rechner an war:** `/routinen` zeigt, ob die
Routine geladen und aktiv ist. Eine Routine mit festem Termin gilt erst
2 Stunden nach dem Termin als ausgeblieben, eine mit Intervall nach dreimal
dem Intervall plus 10 Minuten; nach einem Bot-Start oder Schlaf des Rechners
beginnen die Fristen neu. Die Meldungen ganz abschalten: `ROUTINE_ALERTS=off`
in der `.env`.

**Danach:** Unter der Meldung „▶️ Jetzt testen“ drücken. Gelingt der Lauf,
kommt `✅ Routine <name> läuft wieder`. Bis dahin kommt zu derselben
Fehlerserie keine zweite Meldung. Mehr: [routinen.md](routinen.md).

---

### Nachtcheck meldet: Bot steht

**Symptom:** Im Bericht des Nachtchecks steht `❌ Bot-Prozess` und/oder
`❌ Bot antwortet`.

**Was die Zeilen heißen:**

- `❌ Bot-Prozess: kein Dienst für den Bot …`: weder systemd noch PM2 (unter
  macOS launchd) kennt den Bot. Abhilfe: `tybo setup autostart`.
- `❌ Bot-Prozess: systemd-Dienst tybo-telegram-relay.service läuft nicht
  (failed/failed, letzter Exit 1)` bzw. `PM2-Prozess tybo-telegram-relay läuft
  nicht (Status errored)`: der Dienst ist eingerichtet, steht aber. Nachsehen
  mit `systemctl --user status tybo-telegram-relay` bzw.
  `pm2 logs tybo-telegram-relay --lines 50` und
  `tail -n 50 logs/telegram-relay.error.log`.
- `⚠️ Bot-Prozess: nicht prüfbar …`: `systemctl --user` antwortete nicht
  oder PM2 lieferte keine lesbare Liste. Das heißt nicht, dass der Bot
  steht; die Zeile „Bot antwortet“ sagt es.
- `❌ Bot antwortet: Port 3000: keine Verbindung, der Bot läuft nicht`: auf
  `127.0.0.1:<HEALTH_PORT>` lauscht nichts. Läuft laut „Bot-Prozess“ ein
  Prozess, hängt er beim Start; das Fehler-Log nennt meist den Grund.
- `❌ Bot antwortet: … keine Antwort nach 5 s`: der Bot hängt.
- `❌ Bot antwortet: … nicht der Health-Server von tybo`: auf dem Port
  antwortet ein anderes Programm. `HEALTH_PORT` in der `.env` auf einen
  freien Port setzen.

**Abhilfe:** Den Dienst im Terminal neu starten (nicht aus einem Gespräch
mit tybo heraus, siehe „Regeln im Betrieb“ in `CLAUDE.md`), unter systemd mit
`systemctl --user restart tybo-telegram-relay`, unter PM2 mit
`pm2 restart tybo-telegram-relay`, unter macOS siehe
[Bot-Dienst startet nicht (macOS)](#bot-dienst-startet-nicht-macos).
Startet er sofort wieder nicht, steht der Grund im Fehler-Log.

**Ohne Telegram:** Der Bericht liegt dann nur in der WebUI, und die läuft im
Bot-Prozess. Du siehst ihn erst, wenn der Bot wieder läuft.

**Kommt gar kein Bericht:** `/routinen health-check` bzw.
`systemctl --user list-timers 'tybo-health-check*'` zeigt, ob der Timer
aktiv ist; einrichten mit `tybo dienste health-check`. Die Uhrzeit gilt in
der Zeitzone aus `USER_TIMEZONE`.

**Danach:** `bun run health -- --no-send` zeigt beide Zeilen mit ✅.

---

### Routine fehlt in der Übersicht

**Symptom:** `/routinen`, `tybo routinen` oder der Reiter „Routinen“ in der
WebUI zeigt einen Dienst nicht, der auf dem Rechner zeitgesteuert läuft.

**Nachsehen und Abhilfe:**

1. **Label.** Von selbst erscheinen nur Dienste mit Label `ai.tybo.*`:
   `plutil -extract Label raw ~/Library/LaunchAgents/<datei>.plist`.
2. **`config/routines.json`.** Dienste mit anderem Label erscheinen nur, wenn
   ihr genaues Label unter `labels` oder ihr Anfang unter `prefixes` steht
   (Vorlage `config/routines.example.json`). Ist die Datei kein gültiges
   JSON, gilt sie als leer, und die Übersicht zeigt dazu eine Hinweiszeile.
3. **Ort der Plist.** Gezählt werden nur Plists in `~/Library/LaunchAgents`.
   Dienste unter `/Library/LaunchDaemons` oder `/Library/LaunchAgents` und
   cron-Zeilen erfasst die Übersicht nicht.
4. **Linux.** Gezählt werden die Einheiten `tybo-*.timer` und
   `tybo-*.service` in `~/.config/systemd/user` und die PM2-Prozesse
   `tybo-*`. Fremde Namen (etwa noch `go-*`) erscheinen nicht;
   `tybo dienste` richtet die Timer unter dem richtigen Namen neu ein.
   Steht „Status unbekannt“ mit dem Hinweis „systemctl --user antwortet
   nicht“, läuft die Übersicht ohne Anmeldesitzung (etwa über `sudo`); der
   Bot selbst sieht die Timer, wenn er als Benutzerdienst läuft.

Steht die Routine da, aber mit „kein Verlauf (nicht eingebunden)“, fehlt ihr
nur der Wrapper. `tybo routinen einbinden <label>` schaltet den Verlauf ein.

**Danach:** `/routinen` zeigt die Routine, nach dem nächsten Lauf mit Verlauf.

---

### tybo erinnert an eine längst erledigte Frage

**Symptom:** Eine Erinnerung an einen offenen Faden kommt, obwohl die Frage
längst beantwortet ist.

**Abhilfe:** Unter der Erinnerung „Erledigt“ oder „Nicht mehr wichtig“
drücken, im Browser geht das auch in der Ansicht „Offene Fäden“. Oder im
Gespräch, aus dem der Faden stammt, `/faeden zu <nr>` senden (die Nummer
zeigt `/faeden`). In einem anderen Gespräch geht das nicht; tybo sagt dann,
wo der Faden liegt.

**Nachsehen, woran es lag:** Von selbst geschlossen wird ein Faden auf zwei
Wegen. Kommt die Antwort im selben Gespräch, erkennt das Nebenmodell für den
Zweck `threads` sie gleich nach dem Turn („beantwortet“). Vor jeder
Erinnerung prüft es außerdem, was seit dem Anlegen passiert ist: Nachrichten
aus allen Gesprächen, neu gespeicherte Fakten, erreichte Ziele und beendete
Hintergrund-Jobs. Dazu sucht es mit dem Text der Frage in Fakten und
Nachrichten seit dem Anlegen, damit eine Entscheidung von vor Tagen nicht
hinter neueren Einträgen verschwindet. Zeigen sie, dass die Sache erledigt oder überholt ist,
schließt tybo den Faden still („anderswo erledigt“, sichtbar mit
`/faeden alle`). Im Zweifel und bei jedem Fehler bleibt er offen und die
Erinnerung kommt. Ohne Datenbank sieht die Prüfung nur Web-Gespräche, keine
Telegram-Nachrichten. Das Nebenmodell steht in der WebUI unter
Einstellungen, Modelle, „Nebenmodelle“, Eintrag „Offene Fäden“, sonst in
`AUX_MODEL_THREADS` (Standard Claude Haiku). Ist es nicht erreichbar, steht im
Log:

```bash
grep "\[threads\] kein Auflösen\|keine Prüfung vor der Erinnerung" logs/telegram-relay.log | tail -n 5
```

Ein kleines lokales Modell (`ollama:`) erkennt Antworten schlechter als
Haiku. Das Log nennt nur Kennungen, nie Fragen oder Antworten.

**Danach:** `/faeden` führt den Faden nicht mehr auf, und es kommt keine
Erinnerung mehr dazu.

---

### Fäden werden nie angelegt

**Symptom:** `/faeden` zeigt immer „Keine offenen Fäden.“, obwohl tybo Fragen
stellt, die du nicht beantwortest.

**Nachsehen und Abhilfe:**

1. **Eingeschaltet?** Sagt `/faeden` „Offene Fäden sind ausgeschaltet“, in
   der WebUI unter Einstellungen, Modelle, Abschnitt „Offene Fäden“ auf „An“
   stellen und „Speichern“ klicken. Das gilt sofort, ohne Neustart. Ein
   gespeicherter Wert dort hat Vorrang vor `THREADS` in der `.env`; ohne ihn
   schaltet `THREADS=off` ab.
2. **Zählt die Frage?** Fäden entstehen nur aus Antworten in Telegram oder im
   Browser, die mit einem Fragezeichen oder einer Bitte wie „sag Bescheid“
   enden (Code-Blöcke zählen nicht). Floskeln wie „Soll ich noch etwas
   tun?“, Statuslisten offener Punkte, Rückfragen zu tybos eigenem
   Gedächtnis („Soll ich mir das merken?“) und Fragen zu etwas, das tybo im
   selben Turn schon erledigt hat, übergeht das Nebenmodell absichtlich. Antworten aus `/goal`, der
   Sprach-Brücke (Telefon, Telefonhörer), automatische Meldungen und Fragen
   mit Knöpfen legen nie Fäden an. Der Sprechmodus im Browser ist ein
   normaler Turn und legt Fäden an wie getippte Nachrichten.
3. **Nebenmodell erreichbar?**

   ```bash
   grep "\[threads\]" logs/telegram-relay.log | tail -n 20
   ```

   `keine Erkennung für Gespräch … (fehler)` oder `(zeitüberschreitung)`: das
   Modell antwortet nicht; prüfen, ob es läuft (bei `ollama:` etwa
   `ollama list`), oder ein anderes wählen. `(ungültige Antwort)`: das Modell
   liefert kein brauchbares JSON, ein größeres hilft.

**Danach:** Im Log steht `Faden … angelegt`, und `/faeden` zeigt ihn.

---

### Sprachnachrichten und Vorlesen

**Symptom:** tybo antwortet auf eine Sprachnachricht mit einer Rückfrage, als
hätte er nichts gehört; im Verlauf steht statt deiner Worte
`[Voice transcription unavailable - …]` oder `[Transcription failed]`. Oder
`/voice` und Sprachantworten bleiben stumm, es kommt nur Text.

**Nachsehen:**

```bash
tybo pruefen                                         # Zeilen zum Hören und zur Stimme
grep "\[Sprache\]" logs/telegram-relay.log | tail -n 20
```

Hören und Sprechen laufen über eine Kette von Anbietern
(`src/lib/speech/`). Was gilt, steht in der WebUI unter Einstellungen,
„Sprechen“; ohne Eintrag dort gelten `SPEECH_STT` und `SPEECH_TTS` aus der
`.env`, beide Standard `auto`. Das Log nennt je Versuch Anbieter, Ergebnis und
Dauer, nie den Inhalt, etwa `[Sprache] Hören parakeet: Fehler (…)` oder
`[Sprache] Sprechen gemini nicht verfügbar: …`.

| Zeichen | Ursache und Abhilfe |
|---|---|
| `no transcription provider configured` | Kein Anbieter fürs Hören eingerichtet. Lokal und ohne Schlüssel: `tybo setup sprache`, Weg Parakeet. Sonst `GEMINI_API_KEY` oder `ELEVENLABS_API_KEY` in der `.env`. |
| `… not available` | Ein Anbieter ist fest gewählt, aber nicht bereit. Im Log steht der Grund; entweder einrichten oder in den Einstellungen auf „auto“ stellen. |
| `[Transcription failed]` | Der Anbieter hat einen Fehler gemeldet. Bei Gemini oder ElevenLabs prüfen, ob der Schlüssel noch gilt (`tybo pruefen` zeigt, ob er gesetzt ist); bei Parakeet `tybo setup sprache` noch einmal ausführen, er prüft nur, wenn alles da ist. |
| `/voice` antwortet mit Text | Kein Server-Anbieter fürs Sprechen bereit. Telegram braucht eine Stimme auf dem Server (Pocket TTS, Piper, Gemini, ElevenLabs, Qwen3-TTS); die Browser-Stimme spricht nur in der WebUI. Steht `SPEECH_TTS` auf `browser` oder `auto`, nimmt Telegram den ersten bereiten Server-Anbieter; ist keiner eingerichtet, bleibt es bei Text. Ist ein Anbieter fest gewählt, nennt das Log den Grund (`[Sprache] Sprechen … nicht verfügbar: …`). |
| Stimme eingerichtet, trotzdem keine Sprachnachricht | Lokale Stimmen liefern WAV, Telegram spielt nur Ogg/Opus ab. Dafür braucht tybo `ffmpeg` (`brew install ffmpeg` bzw. `sudo apt install ffmpeg`). Ohne `ffmpeg` bleibt es bei Text. |
| Qwen3-TTS liest in falscher Sprache | `LOCAL_TTS_LANG` nimmt Kürzel (`de`) und Namen (`german`); tybo gibt dem Modell immer den Namen weiter. Unbekannte Werte zählen als `auto`. |

Sprachnachrichten größer als 20 MB kann ein Telegram-Bot nicht laden; tybo
sagt das dann in der Antwort.

**Danach:** Eine kurze Sprachnachricht erscheint im Verlauf als Text, und
`/voice` schickt eine Sprachnachricht.

---

### Sprechmodus: lokale Stimme (Pocket TTS, Piper)

**Symptom:** Der Reiter „Sprechen“ zeigt Pocket TTS oder Piper als „nicht
verfügbar“, im Sprechmodus steht „Vorlesen fehlgeschlagen. Die Antwort steht
im Verlauf.“, oder der erste Satz kommt erst nach mehreren Sekunden.

**Nachsehen:** `tybo pruefen` nennt „Pocket TTS (lokale Stimme)“ bzw. „Piper
(lokale Stimme)“, wenn das Vorlesen darauf steht; der Bericht startet dabei
keinen Prozess. Im Log steht nur `[Sprache] Sprechen pocket: Fehler (…)` mit
Art und Dauer, nie der Text.

**Nicht verfügbar:** Eine lokale Stimme gilt erst als eingerichtet, wenn
`tybo setup sprache` die Probe bestanden und `models/speech/pocket.ok.json`
(bzw. `piper.ok.json`) geschrieben hat. Den Schritt noch einmal ausführen; ist
alles da, lädt er nichts, sondern prüft nur. Steht `POCKET_TTS_VOICE` in der
`.env`, muss es eine freigegebene Stimme sein (heute `juergen`). Stimmen aus
dem Ordner „expresso“ sind nicht für kommerzielle Nutzung freigegeben; tybo
lehnt sie immer ab, auch je Anfrage (HTTP 400).

**Installation scheitert:**

- `python3 fehlt` oder falsche Version: Pocket TTS braucht Python 3.10 bis
  3.14, Piper ab 3.9.
- „Python-Umgebung ließ sich nicht anlegen“ unter Debian, Ubuntu oder
  Raspberry Pi OS: `sudo apt install python3-venv`, dann noch einmal.
- pip bricht ab (Netz, Zeitlimit): Die halbe Umgebung wird gelöscht, der
  nächste Lauf nimmt schon geladene Pakete aus dem pip-Cache.
- Modell-Download abgebrochen: Vollständig ist das Modell erst mit
  `models/speech/pocket/model.ok`. Fehlt die Datei, setzt der nächste Lauf
  den Download fort, auch wenn `models/speech/pocket/hf/` schon da ist.
- Unter Linux holt pip PyTorch aus dem CPU-Index
  (`https://download.pytorch.org/whl/cpu`). Ist diese Adresse gesperrt,
  scheitert die Installation; ohne den Index kämen rund 3 GB CUDA-Pakete.

**Vorlesen fehlgeschlagen:** Der Bot startet Pocket TTS beim ersten Vorlesen
ohne Netz (`HF_HUB_OFFLINE=1`) über `src/lib/speech/pocket_guard.py`. Dieser
Wächter nimmt auf 127.0.0.1 nur Anfragen mit dem Token des laufenden Starts
an, mit Host `127.0.0.1:<port>`, ohne Origin und nur mit dem Feld `text`; die
Stimme steht beim Start fest. Ein eigener `curl` auf den Port bekommt deshalb
401 oder 421, das ist kein Fehler. Die Regeln prüft
`bun run scripts/pocket-guard-check.ts` (braucht nur `python3`, kein Modell,
kein Netz). Fehlt eine Modelldatei, etwa weil `models/speech/pocket/hf/`
gelöscht wurde, scheitert der Start; dann `tybo setup sprache`. Startet der
Prozess zweimal hintereinander nicht, versucht es der nächste Satz erneut.

**Erster Satz langsam:** Normal. Die Stimme läuft als eigener Prozess, den
tybo beim ersten Vorlesen startet und nach 10 Minuten Ruhe beendet. Der erste
Satz danach wartet, bis das Modell geladen ist (auf einem aktuellen Mac rund
2 Sekunden, unter Last länger). Messwerte: [sprechen.md](sprechen.md),
Abschnitt „Wie lange es dauert“.

**Zu langsam auf dem Raspberry Pi:** `tybo setup sprache` misst den
Echtzeitfaktor. Liegt er über 1, schlägt der Schritt Piper vor und richtet es
nach einem Ja gleich ein.

**Danach:** Der Reiter „Sprechen“ zeigt die Stimme als verfügbar, und im
Sprechmodus wird die Antwort vorgelesen.

---

### Telefonhörer

**Symptom:** Neben „Sprechen“ fehlt der Knopf „Telefonhörer“, das Mikrofon
bleibt aus, das Gespräch bricht nach kurzer Zeit ab, oder Antworten kommen
deutlich später als nach zwei bis drei Sekunden.

**Nachsehen:** Unter Einstellungen, Sprechen, Telefonhörer steht, was fehlt,
mit dem nächsten Schritt. `tybo pruefen` meldet „Telefonhörer“, sobald ein Weg
bereit ist.

| Zeichen | Ursache und Abhilfe |
|---|---|
| Kein Knopf, „kein lokaler Erkenner“ | `tybo setup sprache`, Weg „Sprechmodus lokal“. |
| Kein Knopf, „kein Modellweg“ | `tybo setup sprache`, Weg „Telefonhörer“. Braucht `VOICE_ANTHROPIC_API_KEY`, ein angemeldetes Claude Code, `OPENROUTER_API_KEY` oder ein laufendes Ollama. |
| Kein Knopf, „kein sicherer Zugang“ | `tybo setup zugang`. Über `http://<IP>:3100` aus dem Heimnetz gibt der Browser das Mikrofon nie frei, nur über HTTPS oder `localhost`. |
| Mikrofon verweigert | In den Website-Einstellungen des Browsers für die tybo-Adresse das Mikrofon erlauben. |
| Verbindung bricht ab, im Log `Telefonhörer: aufgelegt (verbindung)` | Der Telefonhörer spricht über einen WebSocket unter `/api/call`; tybo pingt alle 25 Sekunden. Tailscale Serve und Cloudflare Tunnel mit Cloudflare Access brauchen keine weitere Einstellung. Ein eigener Reverse-Proxy vor der WebUI ist nicht unterstützt, siehe [Zugang von unterwegs](webui/fernzugang.md#eigener-reverse-proxy-nicht-unterstützt). |
| `Misdirected Request` (421) oder `Fremder Origin` (403) hinter eigenem Proxy | Ein eigener Reverse-Proxy vor der WebUI ist nicht unterstützt: Host mit WebUI-Port und HTTP-Origin passen nicht zur öffentlichen HTTPS-Adresse. Host und Origin nicht umschreiben; stattdessen Tailscale Serve oder Cloudflare Tunnel mit Cloudflare Access nutzen, siehe [Zugang von unterwegs](webui/fernzugang.md#eigener-reverse-proxy-nicht-unterstützt). |
| Stumm in beide Richtungen: keine Begrüßung, nichts erkannt, im Log nur `bereit` und `aufgelegt` | Meist hält das iPhone den Ton der Seite an (Audio-Sitzung, Mikrofon-Frage). Der Hörer setzt ihn fort, baut die Aufnahme einmal neu auf und zeigt sonst „Ich höre dich nicht: Mikrofon prüfen“; ein Tipp auf die Ansicht baut neu auf. Im Log steht je Gespräch `Telefonhörer: Diagnose (…)` mit Zustand des Tons (`context`, `clock`, `blocks`, `channels`, `track`, `greeting`, `env`); Felder: [Protokoll](webui/telefonhoerer-protokoll.md#diagnose-diag). |
| Antworten spät | Die Probe im Reiter „Sprechen“ misst den eingestellten Weg. Über 4 Sekunden („zäh“) lohnt ein anderer; der API-Schlüssel ist am gleichmäßigsten. |
| Gespräch fehlt im Verlauf | Äußerungen und Antworten erscheinen sofort; läuft dort gerade ein Denkauftrag, erst nach dessen Ende. |

Der Telefonhörer zählt zum Tagesbudget für API-Aufrufe, siehe
[Tagesbudget erreicht](#tagesbudget-erreicht). Wartezeiten und Grenzen:
[sprechen.md](sprechen.md), Abschnitt „Telefonhörer“.

**Danach:** Der Knopf ist da, und auf eine gesprochene Frage kommt nach zwei
bis drei Sekunden die Antwort.

---

### MCP-Werkzeuge fehlen in einer Antwort

**Symptom:** Im eigenen Claude Code gibt es ein Werkzeug (Kalender, Notion,
…), in einer Antwort von tybo nicht. Oder es fehlt nur, wenn ein Ersatzmodell
antwortet.

**Nachsehen:** Wer antwortet gerade? Claude Code nutzt eine gesetzte eigene
Chat-Liste, sonst seine bisherige MCP-Konfiguration. OpenCode liest seine
eigenen Dateien. Codex bekommt zusätzlich die übertragbaren Server
von tybo, aber nur mit vollem Zugriff. Die Ersatzmodelle bekommen die Server
von tybo über einen eigenen Weg.

| Wer antwortet | Woher die Server kommen |
|---|---|
| Claude Code, Chat | Falls gesetzt: nur `mcpServers` aus `config/claude-chat.json`, auch als leere Liste. Ohne diese Angabe: bisherige Claude-Quellen, etwa `~/.claude.json` (global oder Projekt-Eintrag), `.mcp.json`, Plugins und Konnektoren. |
| Claude Code, Hilfsaufruf ohne Resume | Keine MCP-Server, sofern die CLI alle schlanken Schalter unterstützt. Sonst bisheriger Start mit einmaligem Loghinweis. |
| Claude Code, Resume-Destillat und Hintergrund-Jobs | Bisherige Claude-Quellen; die eigene Chat-Liste wird nicht übernommen. |
| Codex | eigene Codex-Dateien; mit vollem Zugriff zusätzlich die optionale `config/mcp-servers.json` (ohne Datei: eingebautes `firecrawl`), `MCP_CONFIG_PATH`, der Projekt-Eintrag in `~/.claude.json`, freigegebene `.mcp.json` und globale Claude-Server |
| agy | Bisherige übertragbare lokale Claude-Quellen nach Freigabe und Laufplan; `config/claude-chat.json` wird nicht übernommen. |
| OpenCode | eigene Dateien, siehe den Abschnitt zum Motor unten |
| Ersatzmodelle | die optionale `config/mcp-servers.json` (ohne Datei: eingebautes `firecrawl`), dann `MCP_CONFIG_PATH`, dann `~/.claude.json` (lokale Server dort nur, wenn sie mit Bun laufen) |

**Abhilfe:**

- Bei eigener Chat-Liste zuerst `config/claude-chat.json` prüfen. `{}` unter
  `mcpServers` schaltet MCP absichtlich aus; eine ungültige Datei ebenfalls,
  mit `[Claude MCP]` im Log. Format und Beispiele:
  [MCP-Server](erweiterungen.md#mcp-server).
- Nur im Projekt eines anderen Ordners eingetragen: den Server global oder
  für den Projektordner von tybo eintragen. Orte, Beispiel und Prüfung:
  [Für Claude Code (Normalfall)](erweiterungen.md#für-claude-code-normalfall).
- Server braucht einen Schlüssel: Er erreicht den Subprozess nur, wenn die
  MCP-Konfiguration ihn als `${NAME}` nennt oder
  `TYBO_SUBPROCESS_ENV_ALLOW` ihn freigibt, mit den Ausnahmen unter
  [Subprozess vermisst eine Variable](#subprozess-vermisst-eine-variable).
  Bei Codex auch als Wert in `env` oder einer HTTP-Kopfzeile des mitgegebenen
  Servers, siehe dort.
- Für die Ersatzmodelle: `bun run test:tools` zeigt, welche Werkzeuge sie
  bekommen. Der Bot liest die Liste nur beim Start; nach einer Änderung neu
  starten (WebUI: Neustart anfordern).

Bei Codex die Zeile `[Codex] MCP-Server: …` ansehen: „mitgegeben“ sind
Server von tybo, „in Codex selbst“ sind eigene Server mit Vorrang,
„übersprungen“ nennt den Grund. Die Zeile enthält keine Adressen oder Werte.

| Grund im Log | Bedeutung und Abhilfe |
|---|---|
| `disabled`, `user_skip` | Übergabe unter `engine.codex.mcp.enabled` abgeschaltet oder Name in `skip`; gewünschte Einstellung prüfen. |
| `sandbox` | Chat läuft mit „Projekt schreiben“ oder „Nur lesen“. MCP würde diese Grenze umgehen und bleibt deshalb aus. |
| `codex_config_unreadable` | Eine Codex-Konfigurationsdatei ist nicht lesbar oder fehlerhaft. Dateirechte und TOML berichtigen; bis dahin gibt tybo keine Server mit. |
| `claude_disabled`, `not_approved` | Server in Claude abgeschaltet oder `.mcp.json` dort noch nicht freigegeben. Zuerst die gewünschte Freigabe in Claude klären. |
| `unsupported_source`, `transport` | Quelle wird nicht unterstützt (etwa Claude-Einstellungen statt MCP-Konfiguration) oder Server nutzt SSE. Unterstützte Quelle bzw. HTTP oder stdio verwenden. |
| `invalid_name`, `invalid_value` | Name oder Eintrag ist ungültig; Format der MCP-Datei prüfen. |
| `secret_in_command`, `secret_in_url` | Befehl, Argumente oder Adresse enthalten einen Schlüssel oder Platzhalter. Zugangsdaten in `env` oder HTTP-Kopfzeilen legen. |
| `placeholder_unresolved` | Ein Platzhalter lässt sich nicht auflösen. Benötigten Schlüssel einrichten. |
| `reserved_env` | Der Server versucht eine geschützte Variable oder einen geschützten Wert zu übernehmen. Der Schutz lässt sich über einen MCP-Eintrag nicht aufheben. |
| `env_conflict` | Eine Variable ist bereits anders belegt oder zwei HTTP-Kopfzeilen erzeugen denselben Variablennamen. Widersprüchliche Belegungen berichtigen. |
| `auth_unknown` | HTTP-Server aus Claude ohne bekannte Zugangsdaten. Nur wenn er wirklich offen ist, seinen Namen in `engine.codex.mcp.public` eintragen. Eine Claude-Browseranmeldung wird nicht übertragen. |

Bei „MCP-Plan fehlgeschlagen“ antwortet Codex ohne die Server von tybo weiter;
die Meldung enthält absichtlich keine Quelldaten. Die MCP-Dateien werden je
Lauf neu gelesen, auch beim Fortsetzen. Ein nicht startbarer Server muss die
Antwort nicht verhindern; ein langsam startender Server kann aber jede
Antwort verzögern und das Leerlauf-Zeitlimit erreichen.

Für Codex-Jobs gibt es Server nur mit `--full-access`, unabhängig von der
Chat-Einstellung. Ohne diesen Schalter sind auch eigene Codex-Server
abgeschaltet. Pipeline-Worker bekommen keine Server von tybo.

**Danach:** Eine Frage, die das Werkzeug braucht, wird mit ihm beantwortet.
Mehr: [erweiterungen.md](erweiterungen.md#mcp-server).

Mit eigener Claude-Chat-Liste können `/motor werkzeuge`, `tybo pruefen` und
„Status“ weiterhin einen größeren Claude-Bestand anzeigen. Diese Anzeigen
und die Übertragung zu Codex/agy berücksichtigen die neue Liste noch nicht.
Eine Listenänderung setzt keine laufende Session zurück: Frühere
Werkzeugaufrufe bleiben sichtbar; der nächste Turn kann den Cache neu füllen.

### Hilfsaufrufe starten weiterhin viele MCP-Server

Hilfsaufrufe ohne Resume (Fäden, Judge, Review, Kern-Entwurf, Check-in und
weitere Nebenaufgaben) starten mit `--safe-mode --strict-mcp-config
--tools "" --disable-slash-commands --setting-sources ""
--no-session-persistence`. Claude Code 2.1.333 kennt diese Schalter.
Anmeldung und Aux-Ziel bleiben dieselben; `--bare` wäre wegen seiner
anderen Anmeldebedingungen kein Ersatz.

Steht `[Claude Aux] Schlanker Modus nicht verfügbar` im Log, konnte
`claude --help` nicht erfolgreich geprüft werden oder nennt nicht alle
Schalter. tybo nutzt für diesen Prozess den bisherigen Start, damit
Nebenaufgaben weiterlaufen. Nach Aktualisierung bzw. Behebung des CLI-Starts
tybo über die WebUI neu starten lassen. Ein Destillat mit `--resume` behält
bewusst den vollen bisherigen Start, weil der Verlauf Werkzeugaufrufe enthält.

Die reale Kontextmessung mit `--output-format json` scheiterte beim Bau an
abgelaufener OAuth-Anmeldung. Die dabei gemeldete Token-Summe 0 bestätigt
keinen kleinen Kontext. Befehl, CLI-Version und noch offener Nachweis:
[Schlanke Claude-Hilfsaufrufe](webui/claude-subprozesse.md).

---

### Der Motor hat gewechselt

**Woran erkennbar:** `/motor` nennt den Motor dieses Gesprächs, den Grund,
die Reihenfolge und die Stände. In der WebUI zeigt die Pille im Chat den
antwortenden Motor oder „Kein Motor frei“; ihr Menü erklärt die Wahl.
Einstellungen, „Modelle“, „Motor“ zeigt die allgemeine Reihenfolge. Unter
„Status“ steht je Motor „Werkzeuge“ mit Bestand und Lücken.

**Warum:** Mit eingestellten Ersatzstufen nimmt tybo beim Start einer
Nachricht die erste freie und bereite Stufe. Ein Limit oder Ausfall während
des Versuchs kann die nächste Stufe noch für dieselbe Nachricht aufrufen.
Höchstens drei Stufen werden versucht, danach die Ersatzmodelle mit
eingeschränktem Werkzeugumfang. Eine fertige oder laufende Antwort wird
nicht nachträglich umgeschaltet. `/stop` und ein Zeitlimit starten keinen
Ersatzversuch. Ein von Hand mit `/motor` gewählter Motor steht als Wunsch
vorn, seine Sperre gilt trotzdem.

**„Gesperrt bis“ und „pausiert bis“:** Ersteres nennt einen bekannten Reset,
Letzteres eine Pause ohne bekannten Reset oder nach einem Ausfall. Mehrere
Fenster können dieselbe Stufe sperren; erst wenn keines mehr trifft, ist sie
frei. Die drei Ursachen stehen in `data/engine-switch.json`:

| Ursache | Was sperrt und was wieder freigibt |
|---|---|
| `threshold` | Messung ab der Schwelle, Standard 95 %. Das Fenster bleibt bis zum Reset gesperrt, ohne Reset 60 Minuten ab Messung. Eine jüngere Messung unter der Rückkehrschwelle, Standard 80 %, hebt es auf. `/motor auto aus` hebt nur diese Sperren sofort auf. |
| `limit` | Ein echter Limit-Fehler sperrt das belegte Fenster bis zum Reset. Ohne belegtes Fenster pausiert die Claude-Modellfamilie, bei anderen Motoren der Motor, zunächst 60 Minuten, bei Wiederholung doppelt bis 6 Stunden. Eine jüngere niedrige Messung löst nur eine Fenstersperre, keine Familienpause. |
| `outage` | Ein Ausfall pausiert den ganzen Motor 10 Minuten, bei Wiederholung doppelt bis 60 Minuten. Niedrige Prozentwerte oder Automatik aus heben das nicht auf. |

Jede Sperre endet durch Ablauf. `/motor pruefen` oder „Jetzt messen“ messen
zuerst neu: Eine frische Messung bei oder über der Rückkehrschwelle hält die
Fenstersperre fest, darunter wird sie frei. Ohne frische Messung wird die
Sperre freigegeben; dann entscheidet der nächste Lauf. Ausfallsperren werden
bei dieser Prüfung nur bei bestätigter Bereitschaft aufgehoben. Eine Prüfung
setzt die Fehlerzähler nicht zurück, das tut ein erfolgreicher Lauf.

**Zurückwechseln:** Es gilt der Vorrang Gespräch, Agent, Standard.
`/motor standard` entfernt nur die Gesprächswahl. Ein unter Einstellungen,
„Agenten“ gesetzter Motor bleibt Wunschmotor, sonst gilt der Standard.
Ist der Wunschmotor gesperrt oder nicht bereit, antwortet die nächste freie
Stufe der allgemeinen Reihenfolge. Ein Motorwechsel beginnt eine neue
Session mit Verlaufsübergabe. Automatik ausschalten lässt Limit- und
Ausfallsperren bestehen. Die Schwelle auf 95 zurückzustellen gibt 96 % nicht
frei: Für eine frühere Rückkehr muss der jüngere echte Wert unter
`engine.auto.returnBelow` liegen. Messungen von Claude Code können eine
Sperre von selbst früher lösen, siehe
[Teil-Limits und Messung während einer Sperre](#claude-code-teil-limits-und-messung-während-einer-sperre).

**Meldungen:** Die folgenden Beispiele verwenden Platzhalter für Motor,
Fenster und Zeit. Sie kommen einmal je Wechsel der allgemeinen Reihenfolge
über den Meldeweg in Direktchat und WebUI. Bei Änderungen durch `limits set`
bemerkt der Wächter die Sperre in der Regel nach rund 15 Sekunden, auch ohne
Nachricht im Gespräch. Bei gescheiterter Zustellung versucht tybo es nach
1, 5 und 15 Minuten erneut. Nach drei erfolglosen Wiederholungen oder sechs
Stunden wird die Meldung verworfen; im Log steht ein Hinweis.

| Anlass | Wortlaut |
|---|---|
| Schwelle erreicht | „Motorwechsel: Claude Code steht bei 96 % (Woche, alle Modelle). Ab der nächsten Nachricht antwortet Codex. Zurück geht es von selbst nach dem Reset am … Uhr. Stand und Wahl: /motor“ |
| Limit-Fehler | „Motorwechsel: Claude Code hat das Limit erreicht (Woche, alle Modelle). Ab sofort antwortet Codex. Zurück geht es von selbst ab … Uhr. Stand und Wahl: /motor“ |
| Rückkehr nach Schwelle oder Limit | „Motorwechsel: Claude Code ist wieder frei. Ab der nächsten Nachricht antwortet wieder Claude Code.“ |
| Ausfall | „Claude Code antwortet gerade nicht (Fehler beim letzten Lauf). Codex springt ein.“ Bei belegter fehlender Installation oder Anmeldung steht stattdessen „nicht installiert“ oder „nicht angemeldet“. Höchstens einmal je Motor und Stunde; die Rückkehr nach einem Ausfall wird hier nicht gemeldet. |
| Keine Stufe frei | „Alle Motoren sind am Limit oder nicht bereit. Bis … Uhr antworten Ersatzmodelle mit eingeschränktem Werkzeugumfang.“ Ohne bekannte Freigabezeit: „Es antworten Ersatzmodelle mit eingeschränktem Werkzeugumfang.“ |

Ohne bekannte Reset-Zeit lautet der letzte Zeitsatz bei Schwelle und Limit
„Ich versuche es um … Uhr wieder.“ Im betroffenen Gespräch steht vor der
ersten Ersatzantwort einmal „Hier antwortet jetzt Codex statt Claude Code
(Limit erreicht).“, beim Ausfall entsprechend „(Ausfall).“. Beim Rückwechsel
steht „Hier antwortet wieder Claude Code.“ Mit übergebenem Verlauf folgt
„Der Verlauf ist übergeben.“ Ein Wechsel von Hand braucht diese
Automatikmeldung nicht; der Befehl bestätigt die Wahl selbst.

**Keine Stufe frei:** Nur bei einer nichtleeren Ersatzliste und ausschließlich
gesperrten oder nicht bereiten Stufen startet kein Motor. Einmal im Gespräch
steht „Gerade ist kein Motor frei (Limit erreicht oder nicht bereit). Es
antwortet ein Ersatzmodell mit eingeschränktem Werkzeugumfang. Frühestens
wieder frei: … Uhr.“ Der letzte Satz entfällt ohne bekannte Zeit. Die
Fallback-Kette überspringt gesperrtes Claude Code. Die Antwort trägt etwa
„(Antwort über openrouter)“; auch diese Ersatzmodelle haben MCP-Werkzeuge und
eingebaute Werkzeuge. Scheitern sie alle, folgt eine feste Antwort mit der
frühesten bekannten Freigabe. Ohne zwischenzeitliche Rückkehr eines Motors
erscheinen Hinweis und Meldung bei der zweiten Nachricht nicht erneut.
Alle Ersatzstufen zu entfernen führt nicht in diesen Zustand, sondern
schaltet die Wechselregel ab.

**Merken und Erinnern beim Ersatzmodell:** Vor „(Antwort über ...)“ steht bei
einem erkannten Speicherauftrag ohne aktiven Merk-Tag zusätzlich „Hinweis:
Das Ersatzmodell hat nichts gespeichert.“ Den Auftrag später wiederholen,
sobald ein Motor antwortet. Dieser Hinweis kann bei jedem solchen Auftrag
erscheinen, unabhängig von der einmaligen Meldung zum Motorwechsel. Gibt das
Modell dennoch einen Merk-Tag aus, entfällt die Zeile und das bestehende
Merk-Tor entscheidet; die Quittung, der Vorschlag oder die Fehlermeldung
sind dann maßgeblich. [Mehr dazu in den häufigen Fragen](faq.md#kann-ein-ersatzmodell-etwas-merken-oder-mich-später-erinnern).

**Schon ausgeführte Arbeit:** Ein abgebrochener Versuch kann eine Datei
bereits gesendet oder einen Eintrag angelegt haben. Der Ersatzmotor bekommt
eine Bitte zur Prüfung samt höchstens 20 bisherigen Werkzeugaufrufen je
Versuch, jeweils maskiert und auf 80 Zeichen begrenzt. Bei unlesbarer
Geheimnisquelle stehen nur Werkzeugnamen darin. Das mindert doppelte
Wirkungen, verhindert sie aber nicht. Vor erneutem Senden oder Anlegen den
vorhandenen Stand prüfen. Bei fehlenden Werkzeugen weiter unter
[Der Ersatzmotor kennt ein Werkzeug nicht](#der-ersatzmotor-kennt-ein-werkzeug-nicht).

### Claude Code: Teil-Limits und Messung während einer Sperre

Das Claude-Abo kann neben der Woche für alle Modelle ein eigenes Wochenlimit
für eine Modellfamilie führen, etwa Fable. Diese Teil-Limits liest tybo aus
dem Verbrauchsbericht von Claude Code (`/usage`, strukturiertes Feld
`usage_report`). Dabei läuft kein Modell, und es entstehen keine Modellkosten.
Die Werte liegen mit Quelle `report` in `data/engine-usage.json`; `/motor`
zeigt ihren Stand und ihr Alter. Mit `CLAUDE_AUTH=apiKey` entfällt diese
Abo-Messung.

Nach einem Streaming-Chat-Lauf übernimmt tybo die verwertbaren Fenster aus
`rateLimit.windows`, ohne dafür einen zweiten Prozess zu starten. Status und
Rücksetzzeit ohne Prozentwert sind keine Messung und lassen den alten Stand
stehen. Je Fenster gewinnt die jüngste Messzeit, unabhängig von der Quelle.
Die Entscheidung nach dem Turn erhält die Fenster aller Claude-Läufe direkt,
auch bei einem neuen Versuch mit frischer Session; sie wartet nicht auf die
Dateisperre der Ablage. JSON-Läufe liefern keine solchen Fenster.

Nach einem Chat-Lauf und nach einer Knopf-Fortsetzung fordert tybo im
Hintergrund einen Bericht an, wenn der letzte bekannte Bericht und der
letzte Versuch **mehr als 60 Minuten** alt sind. Ohne bekannten Bericht ist
die erste Messung fällig. Maßgeblich ist Quelle `report`, nicht ein frischer
Wert aus dem Strom oder aus einem eigenen Skript: Sonst bliebe das im Strom
fehlende Teil-Limit im laufenden Chat unbemerkt. Ein einmal gelesener Bericht
behält seine Frist im Arbeitsspeicher, auch wenn der Strom seine Fenster in
der Datei überschreibt. Nach einem Neustart ohne verbliebenen Bericht misst
tybo vorsichtshalber erneut.

Liegt mindestens ein noch nicht zurückgesetztes Fenster **über** der
Rückkehrschwelle (`engine.auto.returnBelow`, Standard Schwelle minus 15,
also 80 % bei 95 %), gilt weiter ein Mindestabstand von **mehr als zehn
Minuten**. Das gilt je Fenster, auch für Teil-Limits und Quelle `extern`;
genau an der Grenze bleibt es bei 60 Minuten. Ein gescheiterter Versuch,
auch ein Zeitlimit, startet den jeweiligen Abstand neu. Mehrere Turns
teilen denselben Nachlauf; ein laufender Messprozess wird nicht verdoppelt.

Während einer noch geltenden Limit- oder Schwellen-Sperre prüft ein
Zeitgeber alle fünf Minuten, ob der letzte Bericht und der letzte Versuch
mindestens 30 Minuten zurückliegen. Ohne solche Sperre gibt es keine
Messung im Leerlauf. `/motor pruefen` und „Jetzt messen“ fordern sofort einen
Bericht an. Eine frische Messung unter der Rückkehrschwelle kann die
Fenstersperre schon vor der angekündigten Reset-Zeit aufheben; eine
Familienpause ohne belegtes Fenster bleibt beim Hintergrundmessen bestehen.

Der Bericht ist laut Dokumentation experimentell und kann seine Form ändern.
Bleibt er aus, meldet das Log „[Motor] Messlauf Claude Code ohne Ergebnis“
mit einem festen Grund. Alte Messwerte und Fehlerzähler bleiben erhalten.
Zwischen zwei Berichten kann ein Teil-Limit bis zu 60 Minuten unbemerkt
steigen, bei ausbleibenden oder gescheiterten Messungen auch länger. Ohne
verwertbaren Stand kann tybo dessen Schwelle nicht erkennen; bei einem
Limit-Fehler springt die nächste freie Stufe noch im selben Turn ein. Eine
bestehende Sperre endet dann mit ihrer Reset-Zeit oder wird durch die Prüfung von Hand neu
bewertet. Bei `/motor pruefen` bedeutet „der alte Stand bleibt“ nur, dass
keine neuen Messwerte vorliegen: Sperren ohne frische Messung werden dabei
trotzdem aufgehoben, und der nächste Lauf entscheidet. tybo liest dafür kein
Anmelde-Token und fragt keinen Endpunkt außerhalb von Claude Code ab.

### Der Ersatzmotor kennt ein Werkzeug nicht

Nach einem Motorwechsel fehlt ein MCP-Server, Skill oder eine Notiz, die
Claude Code verwenden konnte.

1. Im betroffenen Chat `/motor` schreiben. Unter den verfügbaren Motoren
   stehen die Anzahl der Werkzeuge und die bekannten Lücken.
2. `/motor werkzeuge` schreiben. Den Namen suchen: „von tybo“ bezeichnet die
   Weitergabe, „im Motor“ einen eigenen Eintrag. Fehlende Werkzeuge und
   Hinweise nennen den Grund. Ein HTTP-Server ohne Zugangsdaten braucht
   möglicherweise eine eigene OAuth-Anmeldung in Codex. Nur nachweislich
   öffentliche Server gehören in `engine.codex.mcp.public`.
3. Im eigenen Terminal `tybo pruefen` ausführen. „Werkzeuge Codex“ prüft
   zusätzlich, ob vorgesehene Server und Skill-Links bei Codex ankommen.
   „Nicht angekommen“ ist eine Warnung. „Nicht geprüft“ heißt, dass die
   Prüfung nicht möglich war, und behauptet keine fehlenden Werkzeuge.

Fehlt ein Link von tybo, wird er beim nächsten Bot-Start oder vor einer
neuen Codex-Session wiederhergestellt. Fremde Links und eigene
Motor-Konfigurationen ändert tybo nicht. Die Prüfung repariert nichts.
Unlesbarer Bestand und eine unbekannte Plugin-Zahl werden ausdrücklich
genannt. Bei langen Chat-Ausgaben stehen für Skills nur Zahlen.

MCP-Weitergabe gilt nur bei vollem Zugriff im Chat und in Jobs mit
`--full-access`; eingeschränkte Jobs und Pipeline-Worker erhalten diese
Server nicht. Claude-Konnektoren, Claude-Plugins und Hooks lassen sich nicht
automatisch mitnehmen. Gründe, manuelle Abhilfen und die Unterschiede der
eingebauten Werkzeuge stehen unter
[Werkzeuge im Ersatzmotor](erweiterungen.md#werkzeuge-im-ersatzmotor).

### Subprozess vermisst eine Variable

**Symptom:** Was im eigenen Terminal geht, scheitert in einer Antwort von
tybo: ein `curl` oder Deploy meldet ein fehlendes Token, `gh` will eine
Anmeldung, ein Skript sagt `X_API_KEY is not set`.

**Ursache:** Subprozesse der Motoren erben nicht alle Geheimnisse des Bots.
`src/lib/subprocess-env.ts` entfernt Variablen, deren Name nach Geheimnis
aussieht (`*_TOKEN`, `*_KEY`, `*_SECRET`, `*PASSWORD*`, `*_PASS`,
`SUPABASE_*`, `TELEGRAM_*`), bevor Claude Code, Codex oder OpenCode starten.
Das bremst den typischen Angriff „Umgebung auslesen und verschicken“.
Netzzugang, Bash und Werkzeuge bleiben gleich, die `.env` bleibt lesbar.

Ohne Zutun durch kommen:

- bei Claude `ANTHROPIC_API_KEY`, allein nach `CLAUDE_AUTH`: bei `apiKey` ja,
  bei `subscription` nie, auch nicht über Freigabeliste oder MCP-Verweis;
- Variablen, die die MCP-Konfiguration des Motors als `${NAME}`,
  `${NAME:-vorgabe}` oder `$NAME` nennt, für Claude in `mcpServers` von
  `~/.claude.json`, `.mcp.json`,
  `.claude/settings.json`, `.claude/settings.local.json` oder
  `~/.claude/settings.json` (Hooks und Rechte-Regeln zählen nicht).

Mit einer strikten Chat-Liste zählen für Claude ausschließlich die Verweise
aus `mcpServers` in `config/claude-chat.json`. Die alten Konto- und
Projektdateien geben dann keine zusätzlichen Variablen frei. Mit leerer
Liste, auch bei schlanken Hilfsaufrufen, gibt es keine MCP-Freigaben.
Die ausdrückliche Freigabeliste `TYBO_SUBPROCESS_ENV_ALLOW` und die festen
Anmelde- und Sperrregeln bleiben davon unabhängig. Die einmalige Logzeile
beschreibt den Chat-Fall, auch wenn vorher ein Hilfsaufruf gestartet ist.

Für einen mitgegebenen Codex-MCP-Server nimmt tybo zusätzlich die erlaubten
Werte aus dessen `env` und HTTP-Kopfzeilen in die Prozessumgebung auf. Der
Plan gibt für stdio nur die Namen über `env_vars` weiter. HTTP-Kopfzeilen
bekommen eigene `TYBO_MCP_`-Variablen und Verweise über
`bearer_token_env_var` bzw. `env_http_headers`. Diese Namen legt ausschließlich
der Plan an; ein `env`-Eintrag des Servers darf sie nicht selbst setzen.

Das gilt nur mit vollem Zugriff, bei Jobs nur mit `--full-access`. Ein
Konflikt mit der Basis-Umgebung oder eine geschützte Variable überspringt
den Server, siehe Gründe oben. In Codex kann auch ein Shell-Befehl des
Modells die mitgegebenen Werte lesen, weil sie in dessen Umgebung liegen.

Immer entfernt werden `WEB_PASSWORD`, `WEB_PUSH_PRIVATE_KEY`, `CLAUDECODE`
und geerbte Werte von `TYBO_CHAT_ID`, `TYBO_TOPIC_ID` und
`TYBO_CONVERSATION_ID`; gesetzt wird immer `TYBO_SUBPROCESS=1`.

**Nachsehen:** Beim Start nennt der Bot einmal die Namen (nie die Werte):

```bash
grep "\[subprocess-env\]" logs/telegram-relay.log | tail -n 3
```

**Abhilfe:** Die Variable in der `.env` mit Namen freigeben, mehrere mit
Komma, dann tybo neu starten (WebUI: Neustart anfordern):

```bash
TYBO_SUBPROCESS_ENV_ALLOW=GH_TOKEN,CLOUDFLARE_API_TOKEN
```

Nur freigeben, was der Subprozess wirklich braucht: Ein freigegebener Wert
ist für den ganzen Prozess sichtbar, nicht nur für ein Werkzeug.

Das vollständige [Claude-Code-Beispiel](erweiterungen.md#für-claude-code-normalfall)
zeigt beide Wege zum Schlüssel und die Prüfung im Chat. Zur Sonderregel für
`ANTHROPIC_API_KEY` siehe [Anmeldung von Claude Code](../CLAUDE.md#anmeldung-von-claude-code).

**Danach:** Die Startzeile führt den Namen nicht mehr unter den entfernten
Variablen, und der Befehl in der Antwort läuft durch.

---

### Codex als Motor

Codex lädt Claude-Hooks und Claude-Skills nicht selbst. Die übertragbaren
MCP-Server aus der Claude-Konfiguration gibt tybo ihm mit vollem Zugriff je
Lauf mit, siehe [MCP-Werkzeuge fehlen](#mcp-werkzeuge-fehlen-in-einer-antwort).
Eigene Codex-Server gehen bei gleichem Namen vor. tybo schreibt nichts in
die Codex-Konfiguration; eigene Server richtest du dort weiterhin selbst ein.
Claude-Skills macht tybo über Links im Projekt sichtbar, siehe
[Skills für Codex](erweiterungen.md#skills-für-codex). Neue Sessions bekommen
außerdem die gekürzte, maskierte Übersicht der Claude-Projektnotizen als
Kontext. Anmeldungen eigener Server, nicht übertragbare Konnektoren und
Erweiterungen bleiben Handarbeit. Bestand, Lücken und Abhilfe:
[Werkzeuge im Ersatzmotor](erweiterungen.md#werkzeuge-im-ersatzmotor).

**Stand der Limits:** Nach einem regulär beendeten Chat-Lauf über Codex,
auch bei einem Limit-Fehler, liest tybo das letzte brauchbare `token_count`
aus der Sitzungsdatei unter `CODEX_HOME/sessions` (ohne `CODEX_HOME` unter
`~/.codex/sessions`). Woche und Fünf-Stunden-Fenster erkennt tybo an ihrer
Dauer. Stand, Reset und Messzeit stehen mit Quelle `session-file` in
`data/engine-usage.json`; `/motor` zeigt etwa „Woche, alle Modelle: NN %, Reset
<Tag Uhrzeit>, gerade gemessen“. Die Messzeit kommt aus der gelesenen Zeile,
deshalb bleibt eine jüngere Messung aus einer anderen Quelle erhalten.
Fehlen Datei oder passende Werte, hat sich das nicht zugesicherte Dateiformat
geändert oder dauert das Lesen länger als zwei Sekunden, bleibt der bisherige
Stand unverändert; ohne bisherigen Wert bleibt er unbekannt. Dazu erscheint
nur beim ersten Mal je Bot-Prozess eine Logzeile. Bei `/stop`, Prozess-Zeitlimit
oder gescheiterter Prompt-Übergabe wird nicht nachgemessen. Die Suche reicht
vom heutigen Tagesordner bis sieben Tage zurück, jeweils nach Ortszeit.
Ältere fortgesetzte Gespräche können nach einem Bot-Neustart deshalb ohne
Messung bleiben; `/new` in diesem Gespräch beginnt eine neue Sitzung.
Jobs und Pipeline-Worker auf Codex verbrauchen dasselbe Limit, aktualisieren
diesen Stand aber nicht: tybo erfährt davon erst beim nächsten Chat-Lauf.

**Symptom:** „Codex ist nicht angemeldet“, „Codex ist nicht installiert“,
oder Codex antwortet ohne Werkzeuge, Skills oder Projektwissen.

**Nachsehen:** `codex --version` und `codex login status` (Exit 0 heißt
angemeldet). Dasselbe prüft tybo mit `checkEngine("codex")`
(`src/lib/engines/check.ts`, je 5 Sekunden Zeitlimit, Ergebnis eine Minute
gemerkt). `tybo pruefen` prüft dasselbe im Abschnitt „Motor“ mit dem `PATH`
aus der Dienstdatei des Bots; liegt Codex nur im `PATH` deiner Shell, ist die
Zeile dort ein Fehler. Die Rechte-Stufe steht beim ersten Aufruf im Log:
`[Codex] Rechte-Stufe: …`.

**Abhilfe:**

- **Anmeldung:** einmal `codex login` (ChatGPT-Konto im Browser, ohne Browser
  `codex login --device-auth`). Nicht installiert: Codex installieren oder
  den Pfad mit `CODEX_PATH` in der `.env` setzen. Eine Anmeldung per
  Schlüssel (`OPENAI_API_KEY`, `CODEX_API_KEY`) rechnet zu API-Preisen ab und
  erreicht Codex nur über `TYBO_SUBPROCESS_ENV_ALLOW`.
- **Projektwissen:** tybo startet Codex mit
  `-c project_doc_fallback_filenames=["CLAUDE.md"]` und
  `-c project_doc_max_bytes=65536`; Codex liest also dieselbe `CLAUDE.md` wie
  Claude Code. Eine `AGENTS.md` oder `AGENTS.override.md` im Projekt hat
  Vorrang, eine globale `~/.codex/AGENTS.md` kommt dazu.
- **Rechte:** `engine.codex.sandbox` in `config/settings.json`, bei jedem
  Aufruf neu gelesen. Nachfragen gibt es nie (`approval_policy="never"`),
  es sitzt niemand am Terminal.

  | Wert | Bedeutung |
  |---|---|
  | `full` (Standard) | alles erlaubt, ohne Sandbox |
  | `workspace-write` | schreiben im Projektordner, mit Netz |
  | `read-only` | nur lesen |

- **Eigene MCP-Server:** in `~/.codex/config.toml` (oder `$CODEX_HOME/config.toml`):

  ```toml
  [mcp_servers.notion]
  command = "bunx"
  args = ["notion-mcp"]
  env_vars = ["NOTION_TOKEN"]
  startup_timeout_sec = 60
  ```

  Geheime Variablen erreichen Codex, wenn ein Eintrag unter `[mcp_servers.*]`
  sie nennt: in `env_vars`, als `${NAME}` in `env`, in
  `bearer_token_env_var` oder als Wert von `env_http_headers`. Eine
  `.codex/config.toml` im Projekt zählt dafür nicht. `OPENAI_API_KEY`,
  `CODEX_API_KEY` und die Telegram-Tokens kommen nur über die Freigabeliste
  durch, `WEB_PASSWORD` nie. Codex wartet 10 Sekunden auf den Start eines
  Servers; braucht er länger (etwa `bunx` beim ersten Mal),
  `startup_timeout_sec` erhöhen.
- **Skills:** tybo verlinkt die unmittelbaren Skills aus `.claude/skills/`
  im Projekt und `~/.claude/skills/` unter `.agents/skills/`. Die Anleitung
  bleibt an einer Stelle. Nach Änderungen `/new` in einem Codex-Gespräch
  senden. `engine.codex.skills` darf nicht `false` sein; die `SKILL.md`
  braucht einen lesbaren Kopf mit Beschreibung. Eigene Einträge unter
  `.agents/skills/` und gleichnamige Skills in der Codex-Konfiguration gehen
  vor. Ist `.agents` oder `.agents/skills` selbst ein Link oder eine Datei,
  ändert tybo dort nichts und meldet es im Log. Nach Verlust von
  `data/codex-skill-links.json` bleiben vorhandene Links fremd, auch beim
  Abschalten. Hintergründe und Grenzen:
  [Skills für Codex](erweiterungen.md#skills-für-codex).

**Danach:** `/motor codex` in einem Gespräch, und die nächste Antwort kommt
von Codex mit den erwarteten Werkzeugen.

---

### OpenCode als Motor

tybo unterstützt OpenCode 1 (npm-Paket `opencode-ai`, Aufruf
`opencode run --format json`). OpenCode 2 (`@opencode/cli`) erkennt tybo und
lehnt es ab, bis es eigens eingeplant ist. tybo schreibt nichts in die
OpenCode-Konfiguration und meldet nicht selbst an.

**Symptom:** Eine der Meldungen aus der Tabelle unten, oder OpenCode antwortet
ohne Werkzeuge.

**Nachsehen:**

```bash
opencode --version        # muss mit 1. beginnen
opencode auth list        # mindestens eine Anmeldung
opencode models openrouter
```

tybo prüft dasselbe mit `checkEngine("opencode")` (je 5 Sekunden Zeitlimit,
Ergebnis eine Minute gemerkt). Die Rechte stehen beim ersten Aufruf im Log:
`[OpenCode] Rechte: …`.

| Meldung | Abhilfe |
|---|---|
| „OpenCode ist nicht installiert“ | `npm i -g opencode-ai@1` oder `OPENCODE_PATH` in der `.env` setzen |
| „OpenCode 2 wird noch nicht unterstützt“ | `npm i -g opencode-ai@1` |
| „OpenCode ist nicht angemeldet“ | `opencode auth login -p openrouter` |
| „OpenCode-Anmeldung nicht prüfbar“ | `opencode auth list` im Terminal ausführen und die Ausgabe ansehen |

Eine gespeicherte Anmeldung heißt nicht, dass der Schlüssel gilt. Lehnt der
Anbieter ihn ab, antwortet Claude Code mit einem Hinweis, und tybo prüft beim
nächsten Mal neu.

**Anmeldung und Anbieter:** Empfohlen ist OpenRouter
(`opencode auth login -p openrouter`). Der Schlüssel liegt danach bei
OpenCode in `~/.local/share/opencode/auth.json`. Möglich sind auch die
ChatGPT-Anmeldung, GitHub Copilot, OpenCode Zen oder ein API-Schlüssel.
Claude Pro und Max sind in OpenCode nicht erlaubt, Anthropic geht dort nur
mit Schlüssel.

**Schlüssel aus der Umgebung:** Anbieter-Schlüssel wie
`OPENROUTER_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`,
`OPENCODE_API_KEY`, `GEMINI_API_KEY`, `GOOGLE_GENERATIVE_AI_API_KEY`,
`XAI_API_KEY`, `GROQ_API_KEY`, `MISTRAL_API_KEY` und `DEEPSEEK_API_KEY`
erreichen OpenCode nur über `TYBO_SUBPROCESS_ENV_ALLOW`. Viele davon nutzt
tybo selbst (Ersatzmodelle, Embeddings, Hören); ohne Freigabe zahlt also nie
versehentlich tybos Schlüssel für OpenCode. Ein freigegebener Schlüssel
zählt in der Prüfung als Anmeldung; gezählt werden nur diese zehn Namen.

Dasselbe gilt für Zugangsdaten aller anderen Anbieter, die OpenCode kennt,
etwa `CLOUDFLARE_API_TOKEN`, `AWS_ACCESS_KEY_ID` oder `HF_TOKEN`. Die Liste
kommt aus models.dev (Stand in `src/lib/engines/opencode-provider-env.ts`),
aus OpenCodes Zwischenspeicher `~/.cache/opencode/models.json` und aus eigenen
Anbietern unter `"provider"` in allen Konfigurationsdateien, die OpenCode
liest: `opencode.json(c)` im Projekt, in übergeordneten Ordnern und deren
`.opencode`-Ordnern, `~/.opencode/`, `~/.config/opencode/` (auch
`config.json`), `OPENCODE_CONFIG`, `OPENCODE_CONFIG_DIR`,
`OPENCODE_CONFIG_CONTENT` und die systemweiten Orte
(`/Library/Application Support/opencode/` unter macOS, `/etc/opencode/` unter
Linux). Was ein eigener Anbieter als Zugangsdatum nennt (`"env": [...]` oder
`{env:NAME}` in `apiKey`, `headers.Authorization` und ähnlichen Feldern),
braucht immer die Freigabe, egal wie es heißt. Reine Einstellungen wie
`AWS_REGION` bleiben erhalten. Was ein Plugin selbst liest, per MDM verwaltete
Einstellungen und entfernte Organisations-Konfigurationen sieht tybo nicht;
dort gilt die Namensregel aus Entscheidung 0008.

**Projektwissen:** OpenCode sucht vom Projektordner aufwärts eine
`AGENTS.md`, sonst die `CLAUDE.md`, und liest global
`~/.config/opencode/AGENTS.md`, sonst `~/.claude/CLAUDE.md`. tybo startet
OpenCode im Projektordner (`--dir`, `PWD`) und setzt dafür nichts.
`OPENCODE_DISABLE_CLAUDE_CODE` oder `OPENCODE_DISABLE_CLAUDE_CODE_PROMPT`, von
dir gesetzt, schalten das Lesen der `CLAUDE.md` ab.

**Auswählen:** als Standard mit `TYBO_ENGINE=opencode` oder in den
Einstellungen (Reiter Modelle, Abschnitt Motor), für ein Gespräch mit
`/motor opencode`. Im Abschnitt OpenCode stehen Modell, Variante und Rechte
(`engine.opencode` in `config/settings.json`). Die Modell-Liste kommt aus
`opencode models` (10 Sekunden Zeitlimit, 10 Minuten gemerkt),
OpenRouter-Modelle vorn. Scheitert der Abruf, steht der Grund unter dem Feld,
und das Modell lässt sich frei eingeben (`<anbieter>/<modell>`). Ein leeres
Modell heißt: OpenCode nimmt sein eigenes. Die Variante (`--variant`, der
Effort von OpenCode) hängt vom Anbieter ab: 1 bis 20 Zeichen aus
Kleinbuchstaben, Ziffern und Bindestrich, etwa `high` oder `thinking-8k`.
tybo übergibt sie als ein Argument `--variant=<wert>`.

**Rechte:** `engine.opencode.permission` in `config/settings.json`, bei jedem
Aufruf neu gelesen.

| Wert | Bedeutung |
|---|---|
| `auto` (Standard) | mit `--auto`: jede Frage (`ask`) wird bestätigt, auch für Dateien außerhalb des Projekts; Regeln mit `deny` aus der OpenCode-Konfiguration gelten weiter |
| `ask-deny` | ohne `--auto`: jede Frage wird abgelehnt, erlaubt ist nur, was die OpenCode-Konfiguration mit `allow` freigibt |

Eigene Regeln stehen in `opencode.json` unter `"permission"`
([Permissions](https://opencode.ai/docs/permissions/)); tybo setzt dort und
in `OPENCODE_PERMISSION` nichts.

**MCP-Server:** in `~/.config/opencode/opencode.json` (oder `.jsonc`, bei
gesetztem `XDG_CONFIG_HOME` dort) oder im Projekt in `opencode.json(c)`:

```json
{
  "mcp": {
    "notion": {
      "type": "local",
      "command": ["bunx", "notion-mcp"],
      "environment": { "NOTION_TOKEN": "{env:NOTION_TOKEN}" }
    }
  }
}
```

Geheime Variablen erreichen OpenCode, wenn ein Eintrag unter `"mcp"` sie als
`{env:NAME}` nennt (in `environment`, `command`, `headers` oder `url`), und nur
aus diesen beiden Dateien. Anbieter-Zugangsdaten und alle `TELEGRAM_*`-Werte
kommen nur über die Freigabeliste durch, `WEB_PASSWORD` nie.

**Skills:** OpenCode liest `.opencode/skills/`, `~/.config/opencode/skills/`,
`.claude/skills/`, `~/.claude/skills/`, `.agents/skills/` und
`~/.agents/skills/`, Claude-Skills also mit.

**Fortschritt:** OpenCode meldet ein Werkzeug erst, wenn es fertig ist; die
Anzeige kommt deshalb etwas später als bei Claude und Codex.

**Danach:** `/motor opencode` in einem Gespräch, und die nächste Antwort kommt
von OpenCode.

---

### agy: Anmeldung, Budget und Startgrenzen

Stand 1.12.2026: agy ist mit `apiKey` und `account` als Motor freigegeben
und wird nur dort genutzt, wo man ihn selbst wählt (`/motor agy`, WebUI).
Der Prüfbericht `tybo pruefen` trennt Installation, Anmeldung, Zugang,
Werkzeuge und Startbereitschaft. Für einen fehlenden Dienst-Suchpfad gibt es
`TYBO_AGY_PATH`; geprüft sind die Stände 1.5.18, 1.5.20, 1.5.21, 1.5.24, 1.5.25 und 1.5.27 des
Kommandozeilenprogramms (Command Line Interface, CLI) unter macOS. Kein
automatisches agy-Update.

Der Standardadapter ist gebaut. „agy: Produktivadapter fehlt. Es wurde kein
Prozess gestartet.“ bezeichnet einen tatsächlich fehlenden Adapter. Sonst
nennt die Prüfung den konkreten Grund wie fehlende Anmeldung,
Schlüsselablehnung, Budgetfehler oder falsche Version. „Lokal startbereit“ ist
keine neue Anbieterprüfung: „Gültigkeit nicht geprüft“ bleibt bis zu einer
erfolgreichen Modellantwort sichtbar. Die Bestätigung gehört zum letzten
erfolgreichen Lauf und wird durch eine lesende Statusprüfung nicht erneuert.
Eine Ablehnung sperrt weitere Starts mit demselben Zugang. Sie wird nicht
durch erneutes Prüfen oder einen verspäteten parallelen Erfolg aufgehoben.
Siehe [Abnahmestand](webui/agy-abnahme.md).

Die folgende Tabelle verwendet die festen Meldungen aus tybo. Fehler aus
Modellläufen sind mit Ersatzprozessen getestet, „nicht angemeldet“ und die
unbekannte Session zusätzlich mit echten Proben (1.12.2026). Bei jedem
dieser Fehler antwortet im selben Turn die nächste Motorstufe, ohne
Ersatzstufen Claude Code; nur Stop, Zeitlimit und Kostenabbruch lösen keinen
Ersatzlauf aus. Die Anmeldeart wird bei Fehlern nicht gewechselt; tybo führt
keine automatische Anmeldung aus.

| Fall | Wörtliche Meldung | Einordnung und Abhilfe |
|---|---|---|
| Schlüssel fehlt (`AGY_API_KEY_MISSING`) | agy: GEMINI_API_KEY fehlt, ist leer oder ein Platzhalter. Kein Wechsel zur Kontoanmeldung. | Den vorgesehenen Schlüssel im Schritt Suche oder Sprache eintragen. Die Freigabesperre bleibt. |
| Ungültige Einstellung (`AGY_AUTH_INVALID`) | agy: AGY_AUTH ist ungültig. Erlaubt sind apiKey und account; der Start bleibt gesperrt. | Tippfehler im bewusst gewählten Wert korrigieren. |
| Schlüssel abgewiesen (`key_invalid`) | agy: Der Gemini-Schlüssel wurde abgewiesen. | Schlüssel prüfen und bei Bedarf im Schritt Suche oder Sprache ersetzen. |
| Letzter Schlüsselstatus (`AGY_KEY_REJECTED`) | agy: GEMINI_API_KEY gesetzt, zuletzt abgelehnt. Schlüssel im Schritt Suche oder Sprache ersetzen; kein Wechsel zur Kontoanmeldung. | „Gesetzt“ beweist keine Gültigkeit. Der Status gehört zum jeweiligen Schlüssel. |
| Schlüsselstatus unlesbar (`AGY_KEY_STATUS_UNREADABLE`) | agy: GEMINI_API_KEY gesetzt; letzter Schlüsselstatus nicht sicher lesbar. data/agy-key-status prüfen, Gültigkeit nicht geprüft. | Die lokale Ablage und ihre Leserechte prüfen lassen; daraus keine erfolgreiche Prüfung ableiten. |
| Nicht angemeldet (`not_signed_in`) | agy nicht angemeldet: im Terminal `agy` starten und im Browser anmelden. | Kommt beim ersten Lauf ohne Anmeldung und im Prüfbericht unter „agy Anmeldung“. Im Terminal `agy` starten, im Browser mit dem Google-Konto anmelden, danach `tybo pruefen`. Bis dahin antwortet die nächste Stufe, ohne Ersatzstufen Claude Code. |
| Version nicht geprüft | agy: nicht unterstützte Version 1.5.22; geprüft sind ausschließlich 1.5.18, 1.5.20, 1.5.21, 1.5.24, 1.5.25 und 1.5.27 unter macOS. | Beispiel mit 1.5.22. agy auf einen geprüften Stand bringen oder auf eine Freigabe der neuen Version warten; tybo aktualisiert agy nicht. |
| Solladresse fehlt | AGY_ACCOUNT_EMAIL fehlt. Ohne Solladresse zeigt tybo pruefen das angemeldete Konto nur an; die Solladresse wählt kein Konto. | Optional `AGY_ACCOUNT_EMAIL` setzen, damit der Bericht das angemeldete Konto abgleicht. |
| Identität ohne Anmeldeprüfung | Kontoidentität ohne Anmeldeprüfung nicht bekannt. tybo pruefen fragt agy nach der Anmeldung. | `tybo pruefen` ausführen; der Befund „agy Kontoidentität“ zeigt das Konto maskiert. |
| Adresse nicht erkennbar | Angemeldet; die Adresse war nicht erkennbar. Im Terminal mit agy und /usage selbst nachsehen. | Warnung, kein Fehler. Ob agy die Adresse im Protokoll nennt, ist erst nach einer echten Anmeldung belegt. |
| Anderes Konto angemeldet | Angemeldet ist e…@example.com, AGY_ACCOUNT_EMAIL nennt ein anderes Konto. Im Terminal agy starten und mit dem richtigen Konto neu anmelden. | Beispieladresse. Entweder in agy das richtige Konto anmelden oder den Sollwert korrigieren. |
| Abweichende Identität (`AGY_IDENTITY_MISMATCH`) | agy: Die festgestellte Kontoidentität weicht vom lokalen Sollwert ab. Kontostart gesperrt. | Sollwert und belegten Istwert getrennt klären. Nicht durch Änderung des Sollwerts eine ungeprüfte Identität passend machen. |
| Anmeldung abgelaufen oder abgewiesen (`login_expired`) | agy: Die Anmeldung ist abgelaufen oder wurde abgewiesen. | Im Terminal `agy` starten und neu anmelden, danach `tybo pruefen`. |
| Kontingent erschöpft (`quota_exhausted`) | agy: Das Kontingent ist aufgebraucht. | Die nächste Stufe antwortet. Den Stand zeigt agy im Terminal mit `/usage`. Ohne bekannte Rücksetzung nennt tybo keinen erfundenen Termin. |
| Zu viele Anfragen (`rate_limit`) | agy: Zu viele Anfragen; ein erschöpftes Tageskontingent ist damit nicht nachgewiesen. | Anfragepause, ausdrücklich kein Nachweis für ein erschöpftes Kontingent. Bei einem bloßen Status 429 lautet die Meldung „agy: Zu viele Anfragen.“ |
| Zugriff verweigert (`permission_denied`) | agy: Der Zugriff wurde verweigert; eine Kontosperre ist damit nicht nachgewiesen. | HTTP 403 (Hypertext Transfer Protocol, Webübertragungsprotokoll) oder `PERMISSION_DENIED` belegen keine Kontosperre. Zugangsrechte separat klären. |
| Konto-Zugang gesperrt (`account_blocked`) | agy: Der Konto-Zugang ist gesperrt. agy wird für diese Bindung übersprungen. | Bisher nur synthetischer Testvertrag, kein bekannter echter agy-Sperrcode. tybo erkennt damit keine belegten echten Google-Sperren. Im Testvertrag bleibt die Bindung unbereit, ohne wiederholten Kontostart. |
| Zugangsmerker unlesbar (`access_unreadable`) | agy: Der Zugangsstatus ist nicht sicher lesbar. Kontostart gesperrt. | Lokale Ablage `data/agy-access` prüfen lassen; der Fehler gibt keinen Zugang frei. |
| Globale oder lokale agy-Einstellung widerspricht dem Kontoweg (`AGY_SETTINGS_CONFLICT`) | agy: Kontostart gesperrt. Gespeichertes modelProvider oder useG1Credits widerspricht dem Kontopfad; die Einstellungen bleiben unverändert. | Gespeicherte Werte außerhalb des laufenden Auftrags prüfen. tybo überschreibt sie nicht. |
| Einstellungen unlesbar (`AGY_SETTINGS_UNREADABLE`) | agy: Kontostart gesperrt. Die gespeicherten Einstellungen lassen sich nicht sicher prüfen. | Format und Leserechte prüfen lassen; auch eine reparierte Datei ersetzt keine Freigabe. |
| Tagesbudget reicht nicht (`budget_exhausted`, nur `apiKey`) | agy: Tagesbudget reicht nicht für einen weiteren Lauf. Es wurde kein Prozess gestartet. | agy- und globales Tagesbudget sowie offene Reservierungen prüfen; gegebenenfalls den nächsten UTC-Tag (Coordinated Universal Time, koordinierte Weltzeit) abwarten. |
| Budget nicht prüfbar (`budget_unavailable`, nur `apiKey`) | agy: Schlüsselbudget nicht prüfbar. Bitte Budgetablage, Budgetwerte und Modell prüfen. Es wurde kein Prozess gestartet. | `BUDGET_DB_PATH`, `engine.agy.budget.dailyUsd`, `engine.agy.budget.runUsd` und die Preisfreigabe für Neon prüfen. |
| Dienst gestört (`service_error`) | agy: Der Dienst ist vorübergehend nicht verfügbar. | Später erneut versuchen; das belegt weder Kontingentende noch eine Sperre. |
| Session verloren | agy: Die angeforderte Session ist nicht mehr vorhanden. | Eine Fortsetzung braucht dieselbe Bindung und konkrete Kennung; nach Werkzeugwirkungen kein blinder Neuversuch. Ab agy 1.5.20 meldet agy eine unbekannte Kennung mit `conversation "…" not found`; tybo wertet das ebenso. Siehe [Session und Stop](topic-sessions.md#agy-session-bindung-und-stop). |
| Leeres oder unvollständiges Ergebnis | agy: kein vollständiges, erfolgreiches Ergebnis erhalten. | Ein Prozessende mit Exit 0 allein reicht nicht. Keine Zusage eines behobenen agy-Fehlers daraus ableiten. |

Die Sperrmeldung des Motorwechsels nennt den Grund einmal und verlinkt
[FAQ](https://antigravity.google/docs/faq/) und
[Bedingungen](https://antigravity.google/terms); sie ist nicht der
Konto-Hinweis, der einmal nach der ersten Antwort im Kontomodus erscheint. Zeitablauf, `/motor auto aus` und eine erfolglose
Prüfung heben den getesteten dauerhaften Sperrmerker nicht auf. Ein
produktiver positiver Zugangsvertrag zum Aufheben fehlt noch.

Leere Kontingentmessung bedeutet unbekannt. 0 Credits bei noch verfügbarem
Abo-Kontingent bedeuten kein erschöpftes Abo. „Schlüssel gesetzt“ ist keine
Gültigkeitsprüfung.
Kosten und Reservierungen bleiben bei einem begonnenen Schlüssellauf auch
im Fehlerfall erhalten. Einzelheiten: [Anmeldung und Grenzen](einrichtung.md#agy-anmeldung-und-grenzen),
[Kosten](erweiterungen.md#agy-kosten-nach-freigabe).

---

## Befehle zum Nachsehen

Alle lesen nur oder starten einen Lauf von Hand; keiner beendet den Bot.
Neu gestartet wird der Bot über die WebUI (Neustart anfordern) oder, aus
einer Antwort von tybo heraus, mit `bun run restart:request "Grund"`.

```bash
# Gesamtzustand
tybo pruefen                                   # Bericht mit Exit-Code
curl -s http://127.0.0.1:3000/health           # Bot lebt? (HEALTH_PORT, nur lokal)
cat bot.lock                                   # Besitzer: Prozessnummer und Startzeit (UTC)
LC_ALL=C TZ=UTC ps -ww -p <prozessnummer> -o pid,lstart,command   # lebt er noch, mit derselben Startzeit? Sprache und Zeitzone wie die Sperre

# Dienste
launchctl list | grep ai.tybo                  # macOS
systemctl --user status tybo-telegram-relay    # Linux, systemd
systemctl --user list-timers 'tybo-*'          # Linux, Check-in und Briefing
pm2 list                                       # Linux, PM2
/routinen                                      # im Chat: alle Routinen mit Verlauf

# Logs
tail -f logs/telegram-relay.log
tail -n 50 logs/telegram-relay.error.log

# Teile einzeln
tybo setup telegram                            # Token prüfen, Testnachricht
tybo setup datenbank                           # Verbindung zu Supabase
tybo datenbank status                          # Supabase auf diesem Rechner
tybo suche status                              # Embeddings, Neuberechnung
bun run checkin                                # Check-in einmal
bun run briefing                               # Morgenbriefing einmal
bun run health -- --no-send                    # Nachtcheck nur anzeigen
bun run test:tools                             # MCP-Werkzeuge der Ersatzmodelle

# Claude CLI
claude --version
claude -p "Sag hallo" --output-format text     # CLI direkt, ohne tybo
```

`bot.lock` nicht von Hand löschen, solange ihr Prozess lebt: Ein Start
ersetzt die Sperre selbst, wenn sie nachweislich verwaist ist (Prozess
beendet oder Nummer neu vergeben). Zweifelsfälle und was dann zu tun ist:
[Bot antwortet nicht](#bot-antwortet-nicht), Schritt 4. Eine `grep`-Suche
allein oder eine gescheiterte Abfrage beweist nicht, dass kein Bot aus diesem
Ordner läuft.

---

## Logs

Alle Logs liegen im Ordner `logs/` des Projekts. Die Namen kommen aus dem
Dienstkatalog (`src/lib/services/catalog.ts`): je Dienst `<name>.log` für die
Ausgabe und `<name>.error.log` für Fehler.

| Datei | Was drinsteht |
|---|---|
| `telegram-relay.log` | der Bot: Start, Eingang und Antworten, `[Sprache]`, `[threads]`, `[subprocess-env]` |
| `telegram-relay.error.log` | Fehler des Bots und der Claude CLI, Zeitlimits |
| `smart-checkin.log`, `smart-checkin.error.log` | Check-in: Entscheidung, Versand |
| `morning-briefing.log`, `morning-briefing.error.log` | Morgenbriefing: Quellen, Versand |
| `health-check.log`, `health-check.error.log` | Nachtcheck um 03:30 (unter Linux in der Zeitzone aus `USER_TIMEZONE`) |
| `software-update.log`, `software-update.error.log` | Software-Updates um 03:00, nur wenn eingerichtet |
| `wartung.log`, `wartung.error.log` | Wartung sonntags um 03:15, nur wenn eingerichtet (`tybo dienste wartung`) |
| `supabase.log` | Autostart von Supabase auf diesem Rechner, Ausgabe und Fehler in einer Datei |
| `embedding-reindex.log` | Neuberechnung der Embeddings im Hintergrund |

Jede Zeile von `telegram-relay.log` und `telegram-relay.error.log` beginnt
mit dem Zeitpunkt in UTC, etwa `2026-12-01T09:47:20.123Z`, auch jede Zeile
eines Stacktraces (`src/lib/log-timestamps.ts`). Ältere Zeilen von vor
dieser Änderung haben keinen. Die Logs der Routinen sind davon nicht
betroffen.

Unter PM2 schreibt der Bot zusätzlich in PM2s eigene Logs
(`pm2 logs tybo-telegram-relay --lines 50`). Die Logs nennen Kennungen,
Anbieter und Dauer, aber keine Schlüssel. Nachrichteninhalte können in
Fehlerzeilen vorkommen; vor dem Weitergeben durchsehen.

Geheimnisse stehen nie im Log: Der Bot ersetzt sie in jeder Ausgabe durch
`<verborgen>`, auch in Fehlerobjekten mit der Telegram-Adresse. Aus
`https://api.telegram.org/bot<token>/sendMessage` wird
`https://api.telegram.org/bot<verborgen>/sendMessage`
(`src/lib/telegram-token-mask.ts`). Die Maske ist der allererste Import des
Bots (`src/app/log-mask-install.ts`) und liegt vor `console`, `stdout` und
`stderr`, auch vor unbehandelten Fehlern und vor dem, was beim Beenden des
Prozesses noch geschrieben wird. Sie kennt:

- Bot-Tokens (`TELEGRAM_BOT_TOKEN`, `TELEGRAM_BOT_TOKEN_*`) und ihr Muster;
- die Werte aller geheim benannten Variablen (`*_TOKEN`, `*_KEY`,
  `*_SECRET`, `*PASSWORD*`, `*_PASS`, `SUPABASE_*`, `TELEGRAM_*`,
  `APNS_*`), sobald sie aus der `.env` geladen sind;
- Schlüssel mit festem Anfang, auch wenn sie in keiner Variable stehen:
  `sk-…`, `sbp_…`, `apify_api_…`.

Zahlen bleiben stehen: Ein Wert ohne Buchstaben (Nutzer-ID, Chat-ID, eine
Zahl als Schlüssel), ein Wert unter acht Zeichen, eine Adresse ohne
Zugangsdaten und Namen wie `*_URL`, `*_ID` oder `*_BUCKET` werden nie
maskiert, ebenso Namen wie `*_ENV`, `*_TOPIC`, `*_FILE`, `*_PATH`.
Fehlerzeilen der MCP-Server (`[MCP] … fehlgeschlagen: …`) gehen durch
dieselbe Maske, falls ein Server die Argumente des Aufrufs wiederholt, und
die Fehlerausgabe der lokalen MCP-Server läuft über die Ausgabe des Bots
statt direkt ins Fehlerlog. Ein bekannter Wert wird wörtlich, URL-kodiert
und in JSON-Schreibweise erkannt.

Der Nachtcheck durchsucht trotzdem jede Nacht alle Dateien in `logs/` samt
Unterordnern, auch die `.gz`-Archive, nach denselben Werten und Mustern.
Ein Fund ist ein Problem (❌) in der Zeile „Geheimnis im Log“, mit Datei
und Anzahl der Fundstellen, nie mit dem Wert. Die Zeile steht jede Nacht im
Bericht, bis keine Fundstelle mehr da ist. Was er nicht vollständig prüfen
konnte, nennt er als „nicht geprüft“ mit Grund (unlesbar, während der
Logrotation verschwunden, symbolischer Link, Archiv entpackt über 512 MiB,
Zeitlimit) und warnt. Bei Fundstellen die Stellen in den genannten Dateien
ersetzen oder die Dateien löschen und das Geheimnis erneuern
(Telegram-Token bei @BotFather, Schlüssel beim Anbieter): Wer das Log
gelesen hat, kennt es.
Ein Fund ist keine Aussage über den aktuellen Betrieb: Er kann alte
Fundstellen von vor der Maske, ein neues Leck oder nicht vollständig
geprüfte Dateien betreffen.

---

## Neu aufsetzen, ohne Daten zu verlieren

Hilft nichts von oben, lässt sich die Einrichtung neu aufsetzen. Gelöscht
wird dabei nichts: `.env`, `config/`, `data/`, das Gedächtnis und die
Datenbank bleiben. Zustandsdateien wie `bot.lock` oder Sessions nicht von
Hand löschen; tybo räumt sie selbst auf, und eine gelöschte Session kostet
den Gesprächsfaden im Topic.

1. Dienste entfernen: `tybo deinstallieren`. Das betrifft alle Dienste von
   tybo auf diesem Rechner, auch Check-in und Briefing.
2. Abhängigkeiten neu holen: `bun install`.
3. Einrichtung prüfen: `tybo pruefen`. Was rot ist, mit `tybo setup <schritt>`
   reparieren.
4. Von Hand probieren, solange kein Dienst läuft: `bun run start`, eine
   Testnachricht schicken, mit Strg+C beenden.
5. Dienste wieder einrichten: `tybo setup autostart` und `tybo dienste`.

**Danach:** `tybo pruefen` endet mit Exit-Code 0, und eine Testnachricht
bekommt eine Antwort.

---

## Server-Betrieb (Webhook)

Auf einem Server läuft tybo im Profil `server`: Telegram schickt jede
Nachricht per Webhook, statt dass der Bot fragt. Drei Dinge sind getrennt
einzustellen:

- **Betriebsprofil** (`TYBO_PROFILE`): `local` holt per Polling ab (Standard),
  `server` nimmt einen Webhook an, `peer` ist der eigene Rechner hinter einem
  Server im Hybrid-Betrieb.
- **Motor**: wer antwortet, Claude Code, Codex, OpenCode oder die API
  (`TYBO_ENGINE`, Einstellungen).
- **Anmeldung von Claude Code** (`CLAUDE_AUTH`): Abo oder eigener Schlüssel.

Anleitung mit allen Variablen: [telegram-webhook.md](telegram-webhook.md).
Gestartet wird auf dem Server mit `bun run vps` bzw. über `deploy.sh` unter
PM2 (Name `tybo`, `DEPLOY_APP`).

### Kein Telegram-Eingang auf dem Server

**Symptom:** WebUI und Erinnerungen laufen, Telegram-Nachrichten kommen nicht
an. Beim Start steht `[telegram] Profil server: kein Telegram-Eingang (…)`.

**Nachsehen:** Der Text in der Klammer nennt den Grund.

| Grund | Abhilfe |
|---|---|
| `braucht TELEGRAM_WEBHOOK_SECRET` | Ein Secret setzen, etwa mit `openssl rand -hex 32` erzeugt. |
| `muss 16 bis 256 Zeichen …` | Nur `A-Z`, `a-z`, `0-9`, `_` und `-`, mindestens 16 Zeichen. |
| `kein gültiger Port` oder `ist schon vergeben (Health-Port oder WebUI)` | `TELEGRAM_WEBHOOK_PORT` auf einen freien Port setzen (Standard 3080; nicht `HEALTH_PORT`, nicht `WEB_PORT`). |
| `muss eine https-Adresse sein` | `TELEGRAM_WEBHOOK_URL` muss mit `https://` beginnen. |
| `TYBO_PROFILE "…" ist unbekannt` | Nur `local`, `server` oder `peer`. |

tybo fällt dann nie stillschweigend auf Polling zurück: Auf einem Server
pollte sonst womöglich ein zweiter Bot mit demselben Token.

**Danach:** Beim Start steht kein „kein Telegram-Eingang“ mehr, und eine
Testnachricht bekommt eine Antwort.

### Telegram stellt nicht zu

**Symptom:** Der Bot startet ohne Fehler, Nachrichten bleiben trotzdem ohne
Antwort.

**Nachsehen:** Bei Telegram nachfragen, was es zuletzt versucht hat. Im
Projektordner ausführen; den Token liest tybos eigener Parser aus der `.env`,
er wird nicht angezeigt und steht in keinem Prozessargument:

```bash
bun -e 'import { readEnvFile } from "./src/lib/env-file";
const token = (await readEnvFile(".env")).TELEGRAM_BOT_TOKEN;
if (!token) throw new Error("TELEGRAM_BOT_TOKEN fehlt in der .env");
const res = await fetch(`https://api.telegram.org/bot${token}/getWebhookInfo`).catch(() => null);
console.log(res ? JSON.stringify((await res.json()).result ?? { status: res.status }, null, 2) : "Telegram nicht erreichbar");'
```

Die `.env` nicht mit `. ./.env` oder `source` in die Shell laden: Sie ist kein
Shell-Skript, und ein Wert in `"…"` mit `$(…)` würde dabei ausgeführt.

`url` muss deine Adresse mit `/telegram` am Ende zeigen;
`last_error_message` sagt, was schiefging.

| `last_error_message` | Abhilfe |
|---|---|
| fehlt, `pending_update_count` wächst nicht | Alles gut; das Problem liegt hinter dem Listener (Fehler-Log). |
| `Wrong response from the webhook: 401 …` | Das Secret bei Telegram passt nicht zu `TELEGRAM_WEBHOOK_SECRET`. Mit `TELEGRAM_WEBHOOK_URL` trägt der Bot es beim Start neu ein; sonst `setWebhook` wie in [telegram-webhook.md](telegram-webhook.md#webhook-bei-telegram-eintragen). |
| `Connection refused`, `Connection timed out` | Der Proxy oder Tunnel erreicht den Listener nicht. Er muss `https://…/telegram` an `http://127.0.0.1:3080/telegram` weitergeben. |
| `SSL error …` | Das Zertifikat des Proxys ist ungültig oder abgelaufen. |
| `url` ist leer | Kein Webhook eingetragen: `TELEGRAM_WEBHOOK_URL` setzen und neu starten. |

Pollt irgendwo noch ein Bot mit demselben Token (etwa der eigene Rechner im
Profil `local`), löscht er den Webhook beim Start. Dann
[Zwei Bots laufen gleichzeitig](#zwei-bots-laufen-gleichzeitig).

**Danach:** `getWebhookInfo` zeigt keine `last_error_message`, und
`pending_update_count` steht auf 0.

### Claude Code ist nicht installiert oder nicht im Suchpfad

**Symptom:** Antworten kommen vom Ersatzmodell. Einmal je Gespräch steht davor
die Zeile „Claude Code ist auf diesem Rechner nicht installiert oder nicht im
Suchpfad des Dienstes. Prüfen mit: tybo pruefen“. Ohne eingerichtetes
Ersatzmodell bleibt es bei dieser Zeile und der Meldung, dass gerade keine
Antwort möglich ist.

**Ursache:** Der Bot konnte das Programm `claude` nicht starten. Unter Linux
scheitert schon der Start (im Fehler-Log `[Claude] Start fehlgeschlagen: claude
nicht im PATH des Dienstes, code=ENOENT`), unter macOS endet `caffeinate` mit
Exit-Code 127 (`… exit=127`). Ist `CLAUDE_PATH` gesetzt, heißt es „Programm aus
CLAUDE_PATH nicht gefunden“. Das passiert auch, wenn ein anderer Motor (Codex,
OpenCode) nicht bereit ist und tybo auf Claude Code ausweicht. Eine bestehende
Session bleibt erhalten; sobald die CLI wieder da ist, setzt die nächste
Nachricht sie fort, und ein späterer Ausfall wird wieder gemeldet.

**Nachsehen:**

```bash
tybo pruefen
which claude                                  # im Terminal
grep -n "Start fehlgeschlagen" logs/telegram-relay.error.log | tail -n 5
```

Findet das Terminal `claude`, der Dienst aber nicht, fehlt der Ordner (meist
`~/.local/bin`) im `PATH` des Dienstes.

**Abhilfe:** Claude Code installieren oder den Pfad in der `.env` als
`CLAUDE_PATH` eintragen. Danach den Dienst neu anlegen: `tybo setup
autostart` (unter Linux mit systemd die Befehle unter
[systemd-Dienst startet nicht](#systemd-dienst-startet-nicht-linux-raspberry-pi)).

Andere Startfehler zählen nicht als „nicht installiert“: fehlt das
Arbeitsverzeichnis oder ist es eine Datei, steht „Arbeitsverzeichnis des
Laufs fehlt oder ist kein Verzeichnis“ im Log, fehlt
das Ausführungsrecht, „Claude CLI ist nicht ausführbar“ (`code=EACCES`). Auch
dann antwortet das Ersatzmodell, aber ohne die Zeile im Gespräch.

**Danach:** `tybo pruefen` meldet Claude Code ohne Fehler, und die nächste
Antwort nennt kein Ersatzmodell.

### Claude Code antwortet auf dem Server nicht

**Symptom:** Jede Antwort kommt von einem Ersatzmodell oder gar nicht.

**Nachsehen:** Anmeldung, Nutzungslimit und Suchpfad unterscheiden wie unter
[Claude Code antwortet nicht](#claude-code-antwortet-nicht), über den Reiter
„Status“ oder `tybo pruefen`. Ohne Bildschirm lässt sich die Anmeldung im
Abo auf einem Server oft nicht abschließen.

**Abhilfe:** In der `.env` `CLAUDE_AUTH=apiKey` und `ANTHROPIC_API_KEY`
setzen; mit `apiKey` und ohne Schlüssel startet Claude Code nicht, einen
stillen Rückfall aufs Abo gibt es nicht. Ob die CLI selbst geht:
`claude -p "Sag hallo" --output-format text` im Projektordner.

**Danach:** `tybo pruefen` meldet keinen Fehler bei Claude Code, und die nächste
Antwort nennt kein Ersatzmodell.

### Hybrid: der eigene Rechner bekommt nichts

**Symptom:** Im Hybrid-Betrieb antwortet immer der Server, obwohl der eigene
Rechner läuft.

**Nachsehen:**

- Server-Log beim Start: `[hybrid] Hybrid aus: …` nennt, was fehlt
  (`HYBRID_PEER_URL`, `GATEWAY_SECRET`, Datenbank).
- Log des eigenen Rechners: `[telegram] Profil peer: kein Telegram-Eingang (…)`
  heißt, ihm fehlt das Geheimnis oder die Datenbank.
- Vom Server aus: `curl -s <HYBRID_PEER_URL>/health` muss `"status":"ok"`
  liefern.

**Abhilfe:** Beide Rechner brauchen dasselbe Supabase-Projekt und dasselbe
`GATEWAY_SECRET`. Der eigene Rechner meldet sich alle 30 Sekunden in der
Tabelle `node_heartbeat`; älter als 90 Sekunden gilt er als weg. Antwortet
`curl` nicht, lauscht der Health-Port nur auf 127.0.0.1: `HEALTH_HOST` auf die
Adresse im privaten Netz setzen (etwa Tailscale). Nachrichten fremder
Absender bleiben immer auf dem Server.

**Danach:** Eine Nachricht, während der Rechner wach ist, beantwortet der
eigene Rechner mit seinem Motor.

### Deploy über `/deploy` scheitert

**Symptom:** Ein Push löst nichts aus, oder der Server bleibt auf dem alten
Stand.

**Nachsehen:** In GitHub unter Settings, Webhooks, „Recent Deliveries“ steht
die Antwort des Servers. Auf dem Server liegt je Lauf ein Protokoll unter
`.releases/deploy-*.log`.

| Antwort | Bedeutung |
|---|---|
| `503` | `DEPLOY_SECRET` fehlt auf dem Server. |
| `401` | Secret in GitHub und `DEPLOY_SECRET` stimmen nicht überein. |
| `409`, „Deploy läuft schon“ | Es lief gerade ein Deploy; der nächste Push startet wieder einen. |
| `500`, „Deploy nicht gestartet“ | Das Skript (`DEPLOY_SCRIPT`, Standard `deploy.sh`) fehlt oder ist nicht ausführbar; der Grund steht im Log des Bots. |
| `200` mit `skipped` | Kein Push, oder ein Push auf einen anderen Branch als `DEPLOY_BRANCH`. |

Scheitert `bun --no-env-file run typecheck` oder `bun --no-env-file run test:rauch`,
bleibt der laufende Prozess unberührt. Der Rauchtest prüft
`tests/web-config.test.ts` und `tests/server-routes.test.ts`, ohne `.env`,
Netz oder Bot-Start. Scheitert danach `/health` mit der neuen Revision,
kehrt `deploy.sh` zur vorigen Fassung zurück. Der Grund steht im Protokoll.

`/deploy` beginnt beim Push auf `DEPLOY_BRANCH`, gleichzeitig mit der CI,
und wartet nicht auf deren Ergebnis. Den vollen `bun run check` führt die
CI aus. Beim Deploy schützen Typprüfung, Rauchtest, Health-Prüfung und Rückweg.

**Danach:** `curl -s http://127.0.0.1:3080/health` auf dem Server zeigt in
`revision` den neuen Stand.

### Tagesbudget erreicht

**Symptom:** Ersatzmodelle, Sprach-Brücke oder Telefonhörer lehnen ab;
im Log steht `Daily API budget reached`.

**Nachsehen:** Diese Aufrufe zahlen nach Verbrauch und reservieren vorab
einen Betrag aus dem Tagesbudget. Ein Tag ist der UTC-Tag; die Buchungen
liegen in `data/api-budget.sqlite`. Claude Code selbst zählt nicht dazu, im
Abo zählt `/credit` mit.

**Abhilfe:** `DAILY_API_BUDGET` in der `.env` setzen (Dollar, Standard 5) und
tybo neu starten, oder bis zum nächsten UTC-Tag warten. Die Reservierung je
Aufruf stellen `FALLBACK_REQUEST_RESERVATION_USD`,
`VOICE_REQUEST_RESERVATION_USD` und `CALL_REQUEST_RESERVATION_USD` ein.

**Danach:** Der nächste Aufruf läuft wieder durch, ohne `Daily API budget
reached` im Log.

### Ports und Firewall

**Symptom:** Ein Port-Scan von außen findet 3000, 3080 oder 3100 offen, oder
der Webhook kommt nur an, solange die Firewall aus ist.

**Nachsehen:** `sudo ss -tlnp | grep -E ':(3000|3080|3100)\b'` zeigt, auf
welcher Adresse die Ports lauschen, `sudo ufw status verbose` die Freigaben.
Steht dort `0.0.0.0` statt `127.0.0.1`, ist `HEALTH_HOST`,
`TELEGRAM_WEBHOOK_HOST` oder `WEB_HOST` gesetzt: in der `.env` oder in der
Umgebung, mit der der Prozess gestartet wurde.

Unter welchem Namen der Bot läuft, hängt davon ab, wie er auf den Server kam:

| Betrieb | Name des Prozesses | Prüfen |
|---|---|---|
| Setup (`tybo setup autostart`), Linux mit systemd | `tybo-telegram-relay` | `systemctl --user list-units 'tybo-*'` |
| Setup (`tybo setup autostart`) mit PM2 | `tybo-telegram-relay` | `pm2 list` |
| Deploy (`deploy.sh`, auch über `/deploy`) | `tybo`, mit `DEPLOY_APP` in der `.env` dieser Name | `pm2 list`; `pm2 describe <name>` zeigt in `exec cwd` einen Ordner unter `.releases/` |

**Abhilfe:** Für den Telegram-Webhook muss nur der Reverse-Proxy oder Tunnel
mit `https` (Port 443) öffentlich erreichbar sein, dazu SSH für die Wartung.
Der eigene Proxy meint hier nur den Webhook auf Port 3080; für die WebUI
gelten die Wege unter [Zugang von unterwegs](webui/fernzugang.md#eigener-reverse-proxy-nicht-unterstützt).
Die Ports von tybo selbst lauschen standardmäßig nur auf 127.0.0.1 und gehören nicht in die
Firewall-Freigabe:

| Port | Wozu | Öffentlich? |
|---|---|---|
| 3080 (`TELEGRAM_WEBHOOK_PORT`) | Webhook-Listener, `/health`, `/deploy` | nein, nur über den Proxy |
| 3000 (`HEALTH_PORT`) | Health-Server, `/process`, im Hybrid `/relay` | nie, höchstens im privaten Netz |
| 3100 (`WEB_PORT`) | WebUI | nein, Zugang über `tybo setup zugang` |

Eine Firewall allein schließt einen offenen Port nicht, solange eine alte
Freigabe ihn durchlässt oder tybo auf `0.0.0.0` lauscht. Deshalb in dieser
Reihenfolge:

1. **Bindung korrigieren.** In der `.env` des Servers alle drei Werte
   ausdrücklich setzen:

   ```bash
   HEALTH_HOST=127.0.0.1
   TELEGRAM_WEBHOOK_HOST=127.0.0.1
   WEB_HOST=127.0.0.1
   ```

   Proxy und Tunnel auf demselben Rechner erreichen den Webhook so weiter. Die
   Zeilen nur zu löschen reicht nicht: tybo überschreibt beim Start nur die
   Werte, die in der `.env` stehen, ein geerbter Wert bleibt. PM2 hebt die
   Umgebung des ersten `pm2 start` auf und gibt sie bei jedem Neustart und
   jedem Deploy weiter; ein `0.0.0.0` aus einer alten Shell käme so immer
   wieder. Im
   Hybrid-Betrieb muss der Server den Health-Port des eigenen Rechners
   (Profil `peer`) erreichen: Dort steht `HEALTH_HOST` auf der Adresse im
   privaten Netz, etwa der Tailscale-Adresse (`tailscale ip -4`), nie auf
   `0.0.0.0`.
2. **Neu starten**, aus einem eigenen Terminal, damit die neue Bindung gilt,
   und zwar den Prozess aus der Tabelle oben:

   ```bash
   systemctl --user restart tybo-telegram-relay   # Setup, Linux mit systemd
   pm2 restart tybo-telegram-relay                # Setup mit PM2
   pm2 restart tybo                               # Deploy; mit DEPLOY_APP dieser Name
   ```

3. **Öffentliche Freigaben entfernen.** `sudo ufw status numbered` listet
   die Regeln. Jede Regel für 3000, 3080 oder 3100 ohne `on tailscale0`
   (auch die mit `(v6)`) mit `sudo ufw delete <nummer>` löschen, von der
   höchsten Nummer abwärts, weil die übrigen nachrücken. Danach erneut
   listen.
4. **Nur das Nötige freigeben.** `sudo ufw allow OpenSSH` vor
   `sudo ufw enable`, sonst sperrt ufw die laufende SSH-Sitzung aus.
   `sudo ufw allow 443/tcp` nur, wenn der Reverse-Proxy auf diesem Rechner
   läuft; ein Cloudflare Tunnel baut die Verbindung von innen auf und braucht
   keinen offenen Port.
5. **Hybrid privat halten.** Hat der eigene Rechner selbst ufw, den
   Health-Port nur im privaten Netz freigeben:
   `sudo ufw allow in on tailscale0 to any port 3000 proto tcp`.

**Danach:** Ein Port-Scan von außen (nicht über Tailscale) findet 3000, 3080
und 3100 nicht mehr. `sudo ss -tlnp` zeigt die drei Ports nur auf
`127.0.0.1`, im Hybrid auf dem eigenen Rechner 3000 auf der privaten Adresse.
`sudo ufw status numbered` enthält für diese Ports keine Regel außer
`on tailscale0`, und `getWebhookInfo` meldet keinen `last_error_message`.

### SSH-Zugang zum Server verloren

**Symptom:** `ssh` meldet `Permission denied (publickey)`,
`Too many authentication failures` oder läuft in eine Zeitüberschreitung,
obwohl der Server läuft.

**Nachsehen:** Über die Web-Konsole des Hosters anmelden. Ist fail2ban
installiert, zeigt `sudo fail2ban-client status sshd` gesperrte Adressen.

**Abhilfe:**

- Gesperrt: `sudo fail2ban-client set sshd unbanip <deine-adresse>`. Häufiger
  Grund sind mehrere Schlüssel, die `ssh` nacheinander probiert. In
  `~/.ssh/config` für den Server `IdentityFile` und `IdentitiesOnly yes`
  eintragen.
- Schlüssel mit Passphrase: `ssh-add <schlüsseldatei>`, damit der Agent ihn
  kennt.
- Öffentlicher Schlüssel fehlt auf dem Server: über die Web-Konsole in
  `~/.ssh/authorized_keys` des Benutzers eintragen.

**Danach:** `ssh <server>` meldet sich ohne Fehler an.

---

## Fehler melden

Hilft nichts davon, ein Issue im Repo eröffnen
([github.com/cloudnutzer/tybo/issues](https://github.com/cloudnutzer/tybo/issues))
mit:

1. was du erwartet hast und was passiert ist, mit den Schritten dahin;
2. den letzten 50 Zeilen aus dem passenden Log, vorher auf Namen, Nummern und
   Inhalte durchgesehen;
3. Umgebung: `bun --version`, `claude --version`, Betriebssystem und die
   Ausgabe von `tybo pruefen`;
4. was sich zuletzt geändert hat (Update, neue Werte in der `.env`, eigener
   Code).

Werte aus der `.env` gehören nie in ein Issue.

---

## Wo es im Code steht

| Datei | Inhalt |
|---|---|
| `src/app/` | Start, Beenden, Sperre `bot.lock`, Neustart, Health-Server, Hybrid |
| `src/app/health-server.ts` | `/health`, `/process`, `/relay`; `HEALTH_HOST`, `HEALTH_PORT` |
| `src/app/server-routes.ts` | Wege im Profil `server`: `/health`, `/deploy`, `/webhook/elevenlabs` |
| `src/lib/runtime-profile.ts` | Profile `local`, `server`, `peer` und ihre Prüfung |
| `src/lib/telegram-runtime.ts` | Webhook-Listener |
| `src/lib/claude.ts` | Aufruf der Claude CLI, Zeitlimits |
| `src/lib/fallback/chain.ts` | Ersatzmodelle: Stufen, Abbruch, Logzeilen |
| `src/lib/execution-context.ts` | Plätze, Warteschlange, `/stop` |
| `src/lib/agent-capacity.ts` | Grenze gleichzeitiger Aufträge (`MAX_AGENT_PROCESSES`) |
| `src/lib/queue-notice.ts` | Text des Wartehinweises |
| `src/lib/subprocess-env.ts` | Umgebung der Subprozesse, Freigabeliste |
| `src/lib/speech/` | Hören und Sprechen |
| `src/lib/spend/` | Tagesbudget und Abo-Zähler |
| `src/lib/services/catalog.ts` | Dienste, Zeitpläne, Logdateien |
| `src/setup/services/` | `tybo dienste`, `tybo deinstallieren` |
| `src/setup/checks/` | Prüfbericht `tybo pruefen` |
| `.env.example` | alle Variablen mit Erklärung |

---

**Zurück zum Anfang:** [Einrichtung](einrichtung.md)

## Ziele fehlen oder `/goals` bleibt leer

Bis zur Korrektur (Issue #518) scheiterte mit Supabase jedes Ziel still, weil
der Code eine Spalte `completed` erwartete, die es in `memory` nicht gibt. Jetzt
ist offen, was `type = 'goal'` trägt, erledigt, was `type = 'completed_goal'`
samt `completed_at` trägt. Scheitert das Speichern, steht es im Log und im
Gespräch.

Ziele aus alten Antworten holt einmalig `tybo gedaechtnis ziele-nachholen`
zurück: Jedes `[GOAL:]` kommt als Vorschlag mit Knöpfen in den Direktchat,
gespeichert wird erst beim Übernehmen, solange der Bot läuft und höchstens 7
Tage lang. Eine relative Frist gilt ab der alten Antwort. Ein zweiter Aufruf
fragt nichts doppelt; was schon vorgeschlagen wurde, steht als Prüfsumme in
`data/goal-backfill.json`. Wer nach Ablauf noch einmal gefragt werden will,
löscht diese Datei. Schon gespeicherte Ziele kommen auch dann nicht wieder.

## Fakten aufräumen

Fakten lassen sich archivieren statt löschen. Archivierte Fakten kommen in
keinen Prompt und keine Suche, `/forget` und `[FORGET:]` finden sie nicht, und
sie lassen sich zurückholen. `/forget` und `[FORGET:]` selbst löschen weiterhin
endgültig. Das Archiv braucht die Migration `20261031_memory_archive.sql`.

Eine einmalige Bereinigung startet `tybo gedaechtnis bereinigen --datei <Pfad>`.
Die Datei bleibt lokal und gehört nicht ins Repo. Sie ist ein JSON-Feld:

```json
[
  { "kennung": 12, "einstufung": "doppelt", "begruendung": "steht schon in Fakt 30", "originaltext": "Alex trinkt Tee" },
  { "kennung": 13, "einstufung": "ueberholt", "begruendung": "Umzug im Mai", "originalhash": "<SHA-256 des Texts, hex>" },
  { "kennung": 14, "einstufung": "umschreiben", "begruendung": "nur der Ort ist alt", "originaltext": "Mia wohnt in Kiel und spielt Cello", "neuer_text": "Mia spielt Cello" }
]
```

`doppelt` und `ueberholt` archivieren, `umschreiben` ersetzt den Text und
verlangt `neuer_text`. `originaltext` oder `originalhash` ist Pflicht. Eine
fehlerhafte Liste wird ganz abgelehnt.

Die Fragen kommen nacheinander in den Direktchat, in Telegram und in der WebUI,
und werden beantwortet, solange der Bot läuft, je Frage höchstens 7 Tage lang:
zuerst ein Paket mit allen klaren Fällen („Liste zeigen“ klappt die vollständige
Liste auf, „Ausnahme wählen“ nimmt einzelne heraus), danach die umzuschreibenden
in Gruppen von höchstens 10. Ohne Bestätigung ändert sich nichts. Stimmt der Text
zu einer Kennung nicht mehr, bleibt der Fakt unverändert und das Ergebnis nennt
ihn als übersprungen. Scheitert das Berechnen des Suchvektors, gilt der neue Text
trotzdem, der alte Vektor ist weg, und der Fakt wird bis zur nächsten Berechnung
nur über Wörter gefunden; das Ergebnis sagt es.

Ein zweiter Aufruf fragt nichts doppelt. Abgelaufene Fragen und gescheiterte
Einträge legt er erneut vor, Verworfenes nicht. Der Stand steht in
`data/gedaechtnis-bereinigung.json`, samt den alten Texten. Solange der Bot eine
Entscheidung noch ausführt, legt er diese Gruppe nicht erneut vor, auch wenn das
lange dauert. Hängt die Ausführung, hilft ein Neustart des Bots; der nächste
Aufruf legt dann vor, was noch offen ist.

Zurückholen geht auch ohne laufenden Bot:

```bash
tybo gedaechtnis archiv                    # archivierte Fakten mit Kennung
tybo gedaechtnis zurueckholen 12 13        # nimmt je Fakt die letzte Änderung zurück
tybo gedaechtnis zurueckholen --alle       # das ganze Archiv
```

Jeder Aufruf nimmt genau eine Änderung zurück, die letzte zuerst. Wurde ein Fakt
umgeschrieben und danach archiviert, holt der erste Aufruf ihn mit dem neuen Text
aus dem Archiv, der zweite stellt den alten Text wieder her. Nach zwei
Umschreibungen von A nach B nach C führt der erste Aufruf zu B, der zweite zu A.
Hat sich der Text inzwischen anders geändert, bleibt er unverändert.

Der Sprachkontext der Voice-Bridge lädt die Fakten bei jeder Anfrage frisch, jede
dieser Änderungen gilt also schon für die nächste Anfrage.

Was danach noch auftauchen kann: Eine laufende Session behält bereits geladene
Fakten bis `/new`. Umgeschriebene und zurückgeholte Fakten bekommt sie mit der
nächsten Nachricht nachgereicht, archivierte lassen sich dort nicht zurücknehmen.
Ein laufendes Gespräch am Telefonhörer behält seinen Prompt bis zum Auflegen.
Alte Nachrichten im Verlauf bleiben, wie sie sind, und können den Fakt weiter
erwähnen.

### Geheimnisse in Fakten

Ein Wert, der nach API-Schlüssel, Token, privatem Schlüssel oder Passwort aussieht,
wird nicht gespeichert, weder über `/remember` noch über `[REMEMBER:]`, einen
bestätigten Vorschlag oder eine Umschreibung. Er geht auch nicht an den
Embedding-Anbieter. tybo antwortet mit einem Hinweis: Solche Werte gehören in die
`.env` im Projektordner.

Ältere Fakten mit Geheimnis bleiben gespeichert, in jedem Prompt und jeder Ausgabe
steht der Wert aber als `[maskiert]`: beim Start einer Session, in Nachträgen, beim
Nachladen und Nachschlagen, am Telefon, bei `/memory`, im Archiv und in den Fragen
der Bereinigung. Auch beim Neuberechnen der Vektoren bekommt der Anbieter nur die
maskierte Fassung.

Einzeln entscheiden, was mit ihnen geschieht:

```bash
tybo gedaechtnis geheimnisse          # Kennung und maskierter Text, je Fakt eine Frage im Direktchat
tybo gedaechtnis geheimnisse --alle   # auch schon behaltene noch einmal vorlegen
```

Die Fragen stehen im Direktchat, in Telegram und in der WebUI, nie in einem anderen
Gespräch; entschieden wird, solange der Bot läuft, je Frage höchstens 7 Tage lang,
höchstens 20 Fragen stehen gleichzeitig offen.

- **Behalten:** Der Fakt bleibt gespeichert, der Wert steht weiter maskiert. Das
  Modell sieht das Passwort also nie, auch ein behaltenes nicht. Die Entscheidung
  gilt für diese Kennung und diesen Text (`data/gedaechtnis-geheimnisse.json`);
  ändert sich der Text, fragt der nächste Aufruf neu.
- **Archivieren:** Der Fakt kommt in keinen Prompt und keine Suche mehr, zurück mit
  `tybo gedaechtnis zurueckholen <Kennung>`.

Was das nicht leisten kann: Eine laufende Session behält, was sie schon geladen hat,
bis `/new`. Früher an den Anbieter gesendete Prompts und Vektoren lassen sich nicht
zurückholen. Die Prüfung gilt für Fakten und den Kern: `/kern setzen` lehnt ein
Geheimnis ab, eine Datei `config/kern.md` von Hand steht in Prompt und `/kern`
maskiert. Ziele werden nur beim Zeigen maskiert; alte Nachrichten im Verlauf und die
Wissensbasis bleiben, wie sie sind.
Sie erkennt Muster, kein Passwort ohne jeden Hinweis: „Waldmeister“ allein ist für
sie ein Wort. Jede Bezeichnung (`Passwort`, `PIN`, `Token`, `API-Key`, `GROQ_KEY`,
`Authorization`) gilt in jeder Schreibweise: mit Hervorhebung (`**Passwort:**`,
`_Authorization: Basic …_`), mit Strich oder Pfeil (`Passwort - Wert`, `Passwort -> Wert`),
hinter `ist` und `lautet` und in Tabellen (`| Passwort | Wert |`, als Spalte unter der
Kopfzeile, ohne äußere Striche, auf eine Zeile zusammengezogen). Mehrere Wörter gelten
hinter einem deutlichen Trenner und in einer Zelle als Passphrase, Zifferngruppen hinter
einer PIN als ein Wert (`| PIN | 47 11 |`), außer der Text beschreibt erkennbar etwas
(`noch nicht gesetzt`, `mindestens 12 Zeichen`). Auch Paare wie `Login: alex / Wert` zählen.
Der Wert fällt ganz weg, gleich wie viele Wörter er hat und ob er in Anführungszeichen steht,
auch hinter einer Kopfzeile (`Authorization: Bearer "…"`). Steht die Bezeichnung in einem Dateipfad
(`/Users/alex/Passwort Backup2026/notizen.txt`), nennt sie keinen Wert.
Steht hinter der Bezeichnung nichts, nur ein Trenner oder ein Blockeinstieg (`password: |`,
auch mit Kommentar wie `password: >- # gefaltet`, `Passwort: <pre>`, `Passwort: (`), gehört, was
darunter folgt, zum Wert: eingerückte Zeilen und Zitatzeilen bis zum Ende der Einrückung, sonst bis
zur Leerzeile, bei Tag oder Klammer bis zum passenden Gegenstück. Verschachtelte Tags und Klammern
gleicher Art zählen mit, etwa `<div><div>…</div>…</div>` oder eine Klammer über Zeilen mit einer
inneren Klammer; fehlt das passende Ende,
reicht der Wert bis zur Leerzeile. Tag und Klammer werden zusätzlich bis zum ersten schließenden
Zeichen gelesen; ergibt eine der beiden Lesarten einen Wert, wird maskiert. So gibt ein
beschreibender Schluss wie in `PIN: (…\n(…)\noptional)` den Wert davor nicht frei. Ohne Trenner gilt das nur, wenn die Bezeichnung allein auf ihrer Zeile steht.
Maskiert wird der ganze Block.
Als Verweis statt Wert gelten nur Masken, Variablen, Pfade, eine `.env` als Datei und
Klammern, die den Wert bloß beschreiben (`<dein passwort>`, `(siehe Tresor)`); `"(Waldmeister42)"` ist
ein Wert. Bekannte Grenze: Verschachtelte Tags mit einem harmlosen Text darin, etwa
`Passwort: <div><div>siehe Tresor</div></div>`, gelten als Wert und werden maskiert. Das ist
bewusst hingenommen, weil dabei höchstens harmloser Text verschwindet. Falsch erkannt? Text
umformulieren, etwa ohne `Passwort:` davor.
