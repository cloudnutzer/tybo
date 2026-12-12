# tybo WebUI

Chat mit tybo im Browser, am Mac oder auf dem Handy im Heimnetz. Was die
WebUI am Ende können soll, steht in `SPEC.md`, die Gründe für Sicherheit und
Aufbau in `decisions/`.

Unter **Einstellungen → Routinen → Aufbewahrung** lässt sich „Verlauf
behalten“ auf unbegrenzt (Standard), 365 oder 90 Tage setzen. Die freiwillige
Wartung führt die Löschung durch. Umfang, feste Fristen für Outbox und Jobs
sowie Bestände, die immer bleiben: [Was liegt wo, wie lange](../aufbewahrung.md).
Fehlende Anhänge erscheinen im Verlauf als „Datei abgelaufen“ ohne Download.

## WebUI

Für die App-Prüfung gibt es einen getrennten
[Prüf-Server mit erfundenen Daten](pruef-server.md). Diese Betriebsart ändert
den Zugangsschutz normaler Installationen nicht.

### Einschalten

Die WebUI läuft im Bot-Prozess auf einem eigenen Port (Standard 3100) und ist
aus, solange nichts in `.env` steht. Zum Einschalten in `.env` eintragen:

```
WEB_ENABLED=true
WEB_PASSWORD=<mindestens 12 Zeichen, z. B. aus: openssl rand -base64 18>
```

Danach den Bot neu starten:

```bash
bun run restart:request "WebUI aktivieren"
```

Im Log (`logs/telegram-relay.log`) steht dann eine Zeile wie
`[web] WebUI läuft: http://127.0.0.1:3100`. Die Adresse im Browser öffnen und
mit dem Passwort anmelden. Eine Sitzung gilt bis zu 30 Tage und endet nach
sieben Tagen ohne Nutzung.

Steht dort stattdessen `WebUI startet nicht: ...`, nennt die Zeile den Grund
(Passwort fehlt oder zu kurz, Port belegt, ungültiger Port). Der Telegram-Bot
läuft in jedem Fall normal weiter. Ist die WebUI aus, steht nur
`WebUI aus (WEB_ENABLED ist nicht true)` im Log.

Alle Einstellungen:

| Variable | Standard | Bedeutung |
|---|---|---|
| `WEB_ENABLED` | aus | `true` schaltet die WebUI ein |
| `WEB_PASSWORD` | keins | Pflicht, mindestens 12 Zeichen |
| `WEB_HOST` | `127.0.0.1` | nur dieser Rechner; `0.0.0.0` für das Heimnetz |
| `WEB_PORT` | `3100` | Port der WebUI (nicht der Health-Port) |
| `WEB_ASK_TIMEOUT_MS` | `20000` | HTTP-Wartezeit für Kurzbefehle, 1 bis 60000 ms; ungültige Werte nehmen den Standard, Details im [App-Vertrag](ask.md) |
| `WEB_ALLOWED_HOSTS` | leer | weitere Host-Namen, z. B. `mein-mac.local` |
| `WEB_PUBLIC_ORIGIN` | leer | Adresse von unterwegs, genau `https://<domain>` ohne Port und Pfad: im Tailnet `https://<gerät>.<tailnet>.ts.net` (über `tailscale serve`) oder eine eigene Domain hinter dem Cloudflare Tunnel, z. B. `https://tybo.example.org` (Entscheidungen 0014, 0022). Eine `ts.net`-Adresse ohne Access-Werte gilt als Tailscale, alles andere als Cloudflare. Über den Tunnel (Loopback mit `CF-Connecting-IP`) braucht eine Anfrage einen gültigen Cloudflare-Access-Nachweis; über Tailscale (Loopback mit Weiterleitungs-Kopfzeilen oder genau diesem Host) nur das WebUI-Passwort. Auf beiden Wegen gelten nur dieser Host und dieser Origin, die Login-Bremse zählt pro Besucher-IP, das Cookie bekommt `Secure`, Terminal-Schlüssel und Demo-Anmeldung gelten nicht und Schlüssel sind nur lesbar. Ohne Einstellung bleibt alles wie im Heimnetz; eine weitergeleitete Anfrage gilt trotzdem nie als lokal. Einrichtung: `tybo setup zugang`, [fernzugang.md](fernzugang.md) |
| `WEB_ACCESS_TEAM` | leer | Team-Name von Cloudflare Zero Trust (`meinteam` für `meinteam.cloudflareaccess.com`), nur zusammen mit `WEB_ACCESS_AUD`. Fehlen beide bei gesetztem `WEB_PUBLIC_ORIGIN`, werden getunnelte Anfragen immer abgelehnt |
| `WEB_ACCESS_AUD` | leer | Application Audience (AUD) Tag der Access-Anwendung für die eigene Domain |
| `WEB_ALLOW_KEY_EDIT` | aus | `true` erlaubt, Schlüssel in der WebUI zu setzen und zu löschen (`PUT`/`DELETE /api/keys/<name>`); einschalten wirkt nach einem Neustart, ausschalten sofort. `WEB_*`, `TELEGRAM_BOT_TOKEN` und `TELEGRAM_USER_ID` bleiben immer gesperrt. Vor jeder Änderung liegt eine Sicherung in `data/backups/env-<zeit>` |
| `TELEGRAM_GROUP_ID` | aus `config/topics.json` | Chat-ID der Forum-Gruppe (`-100…`), deren Topics die WebUI zeigt; ohne Angabe die erste Chat-ID mit `-` aus `config/topics.json`, ohne Gruppe nur der Direktchat |

### Im Heimnetz (Handy)

Mit `WEB_HOST=0.0.0.0` ist die WebUI von anderen Geräten im selben WLAN
erreichbar. Die Log-Zeile beim Start nennt dann alle Adressen, etwa
`[web] WebUI läuft: http://localhost:3100, http://192.168.1.20:3100`. Auf dem
Handy die Adresse mit der `192.168...`-IP öffnen. Wer den Mac über einen
Namen aufruft (`http://mein-mac.local:3100`), trägt diesen Namen in
`WEB_ALLOWED_HOSTS` ein, sonst antwortet die WebUI mit „Misdirected Request".

macOS fragt beim ersten Start eventuell, ob `bun` eingehende Verbindungen
annehmen darf. Ohne „Erlauben" kommt das Handy nicht durch.

### Als App installieren (W2, Issue #224)

Die WebUI ist eine installierbare Web-App (Entscheidung 0021): Wer sie am
Handy über HTTPS öffnet, kann sie auf den Home-Bildschirm legen und bekommt ein
eigenes Symbol und Vollbild ohne Browserleiste. Die Anleitung für Nutzer,
Schritt für Schritt für iPhone und Android samt Benachrichtigungen, Teilen und
Grenzen: [../handy-app.md](../handy-app.md).

- **Nur im sicheren Kontext:** über HTTPS (die Adresse aus
  `WEB_PUBLIC_ORIGIN`, eingerichtet mit `tybo setup zugang`, siehe
  [fernzugang.md](fernzugang.md)) oder am Rechner selbst über
  `http://localhost:3100`. Über `http://<LAN-IP>` im Heimnetz bleibt es eine
  normale Webseite: kein Service Worker, keine Installation.
- **iPhone (Safari):** Teilen-Knopf, „Zum Home-Bildschirm". **Android
  (Chrome):** Menü, „App installieren" bzw. „Zum Startbildschirm hinzufügen".
- **tybo nicht erreichbar:** Ist der Rechner aus, schläft er oder ist der
  Tunnel weg, zeigt die App statt einer Fehlerseite die Seite „tybo nicht
  erreichbar" mit „Erneut versuchen". Der Service Worker (`/sw.js`) greift nur
  beim Öffnen oder Neuladen einer Seite, bei Netzfehlern und bei den Status
  502, 503, 504 und 520 bis 530 (530: Cloudflare-Tunnel weg). Eine schon offene
  Chat-Seite zeigt Verbindungsverluste wie bisher im Verbindungsbalken.
- **Kein Offline-Speicher:** Der Service Worker speichert nur die Offline-Seite
  und was sie braucht (`offline.js`, `style.css`, `theme.js`, `favicon.svg`),
  nie Gespräche, Antworten, Dateien oder API-Antworten. `/api/…` fasst er nicht an.
- **Hinter Cloudflare Access:** Manifest, Symbole, `sw.js` und
  `offline.html` sind ohne WebUI-Anmeldung erreichbar (sie verraten nichts über
  den Nutzer), über den Tunnel aber nur mit gültigem Access-Nachweis. Das
  Manifest holt der Browser mit Cookie (`crossorigin="use-credentials"`).
- **Neue Version:** Jede Änderung an der Oberfläche ergibt einen neuen Service
  Worker. Er übernimmt erst nach „Neu laden" beim Hinweis „Neue Version" (oder
  wenn keine Seite mehr offen ist).
- **Teilen-Ziel (Issue #229, nur Android):** Das Manifest meldet `/teilen`
  als Ziel im Teilen-Menü. Den POST fängt der Service Worker ab, legt Text und
  Dateien in einem eigenen Cache ab (höchstens 5 Dateien, Grenzen wie die
  Büroklammer, nach 10 Minuten verworfen) und leitet auf `/#/teilen` um; die
  App übernimmt alles als Entwurf und Anhänge ins zuletzt offene Gespräch,
  gesendet wird erst nach einem Tipp. Auch DOCX, XLSX, PPTX, CSV und TXT
  mit passender Endung lassen sich teilen (Issue #596, bis 20 MB je Datei).
  Kommt der POST doch beim Server an
  (Worker noch nicht aktiv), verwirft der Server ihn und leitet auf `/` um.
- **Am Handy (Issues #229, #593):** Büroklammer mit „Foto aufnehmen" (Kamera) und
  „Datei wählen", Eingabe über der Tastatur (`visualViewport`), Zurück schließt
  erst die Schublade und führt aus einem Gespräch in die Liste, Wischen vom
  linken Rand öffnet die Liste. Der Platzhalter heißt kurz „Nachricht“.
  Sobald Text im Feld steht, bleiben beim Schreiben Büroklammer und Senden;
  Mikrofon, „Sprechen“ und „Telefonhörer“ weichen für mehr Platz. Nach dem
  Leeren kommen die verfügbaren Sprachknöpfe zurück; reine Leerzeichen
  zählen als leer. Eine neue Sprachaufnahme oder ein neues Sprachgespräch
  lässt sich am Handy deshalb erst nach dem Leeren starten. Eine laufende
  Aufnahme und die Bedienung von Sprechmodus und Telefonhörer bleiben
  erreichbar. Bei einer laufenden Antwort bleibt der Stopp-Knopf wie bisher.
- **Symbole:** `favicon.svg`, `icon-192.png`, `icon-512.png`,
  `icon-maskable-512.png` und `apple-touch-icon.png` in `src/web/public`,
  erzeugt mit `bun run scripts/web-icons.ts` aus den Maßen des Zeichens
  „Prompt-t“ (orange Kachel, Eingabezeichen `>` und kleines t); ein Test
  prüft, dass die Dateien im Repo dieser Berechnung entsprechen.

### Sicherheit

- Der Web-Chat startet Claude Code mit allen Werkzeugen (Bash, Dateien, MCP).
  Wer das Passwort kennt, kann also Befehle auf dem Mac ausführen. Deshalb gibt
  es die WebUI nur mit Passwort, auch auf `127.0.0.1`.
- Im Heimnetz läuft die WebUI über HTTP, also unverschlüsselt. Wer im selben
  WLAN mitschneidet, sieht Passwort und Chat. Nur im eigenen WLAN nutzen, nie
  in einem öffentlichen. Aus dem Internet ist sie nicht erreichbar und soll es
  auch nicht werden (keine Portfreigabe im Router).
- Nach 10 falschen Passwörtern in 15 Minuten nimmt die WebUI von dieser IP
  keine Anmeldung mehr an, bis die Fehlversuche älter als 15 Minuten sind.
- Passwort und Schlüssel stehen nie im Log. Das Log nennt nur Adressen,
  Anmeldungen (mit IP) und Fehlertypen.
- Details: `decisions/0002-sicherheit.md`.

### Seitenleiste und Darstellung (Issue #816)

Oben stehen Suche und der Stift für **Neues Gespräch** nebeneinander.
Der Stift öffnet darunter die Agentenwahl; im Leerzustand behält der Knopf
seinen Text. Unten führt eine einzige Symbolzeile von links nach rechts zu
**Offene Fäden**, **Jobs**, **Pipelines**, **Sprachagenten**, **Einstellungen**.
Die bisherigen Symbole tragen Namen für Screenreader und Tooltips am
Desktop. Die Eckpillen nennen offene Fäden, wartende oder laufende Jobs und
Pipelines; die geöffnete Ansicht ist hervorgehoben. Sind Fäden aus oder
fehlen Pipeline-Statusdaten, verteilen sich die übrigen Ziele gleichmäßig.

Unter **Einstellungen → Gerät → Darstellung** (`#/einstellungen/geraet`)
wechselst du zwischen **System**, **Hell** und **Dunkel**. Die Wahl wirkt
sofort, übersteht ein Neuladen und gilt auch auf der Anmeldeseite, nur in
diesem Browser. **System** folgt wieder der Geräteeinstellung. Der Reiter
**Gerät** steht zuletzt und bleibt auch ohne Antwort des Einstellungsservers
bedienbar. Die Reiter stehen in drei Spalten, mit Benachrichtigungen sind es
neun, ohne diesen Reiter acht.

### Dateien eines Gesprächs wiederfinden (Issue #927)

Der Knopf **Dateien** mit Anzahl oben im Gespräch öffnet die geteilten
Outbox-Dateien und die eigenen Web-Uploads, neueste zuerst. Am Handy steht
dort ein Dateisymbol mit Zahl. Filter nach Art und eigenen Uploads sowie
die Dateinamensuche gelten für das ganze Gespräch. **Im Verlauf zeigen**
lädt bei Bedarf ältere Nachrichten und hebt das Ziel hervor. Fehlende
Dateien bleiben mit **Datei abgelaufen** sichtbar.

Das gilt für Web-Gespräche, Direktchat und Telegram-Topics einschließlich
General. Temporäre Telegram-Uploads und bloß im Text genannte Pfade sind
nicht Teil der Liste. Bedienung, Schnittstelle und Grenzen:
[Dateien im Gespräch](dateien.md).

### Passwort ändern und Geräte abmelden

**Einstellungen → Gerät → Abmelden** beendet nur die Sitzung dieses
Browsers und führt zur Anmeldung. Dabei enden auch Aufnahme, Sprechmodus,
Telefonhörer und Live-Verbindung; die lokalen Gesprächsentwürfe werden
verworfen. Der Verweis auf **Status → Alle Geräte abmelden** führt zur
getrennten Abmeldung anderer Geräte.

Eine Browser-Anmeldung gilt höchstens 30 Tage und endet nach sieben Tagen
ohne Nutzung. Insgesamt gibt es höchstens 20 Sitzungen. Bei der nächsten
Browser-Anmeldung fällt zuerst eine Werkzeug-Sitzung weg, sonst die am
längsten unbenutzte Browser-Sitzung. Die lokale Demo wird nicht verdrängt.

Unter **Einstellungen → Status → Angemeldete Geräte → Browser-Sitzungen**
stehen Herkunft, eine zufällige Kennung, „Angelegt“ und „Zuletzt benutzt“.
Die Herkunft heißt Loopback, Tunnel (Cloudflare oder Tailscale), Heimnetz,
Werkzeug oder Unbekannt beim Altbestand. „Dieser Browser“ markiert die eigene
Sitzung. „Abmelden“ in einer Zeile fragt nach und beendet nur diese Sitzung,
einschließlich Live-Verbindungen, Telefonhörer und Anwesenheit. Bei der eigenen
Sitzung wird das Cookie gelöscht und die Anmeldung erscheint. Die Kennung ist
unabhängig vom internen Token-Prüfwert. Gerätetokens können diese Liste weder
lesen noch verändern.

Gekoppelte native Apps nutzen weiterhin widerrufbare Gerätetokens ohne Ablaufdatum. Unter
**Einstellungen → Status → Angemeldete Geräte → Gekoppelte Apps** stehen
Name, gekoppelt am, zuletzt genutzt und „Widerrufen“. Der
[Vertrag für Gerätetokens](geraetetokens.md) beschreibt den nativen Zugang.

Zum sofortigen Abmelden anderer Browser und aller gekoppelten Apps in
**Einstellungen → Status → Angemeldete Geräte** auf
**Alle Geräte abmelden** drücken und die Rückfrage bestätigen. Bei
**Dieses Gerät** ist **Angemeldet bleiben** vorausgewählt. Mit
**Auch dieses Gerät abmelden** endet zusätzlich die eigene Sitzung und die
Anmeldeseite erscheint. Die abgemeldeten Browser wechseln ohne Neuladen zur
Anmeldeseite; ihre offenen Verbindungen und Telefonhörer-Gespräche enden.
Alle Gerätetokens werden dabei widerrufen, auch wenn dieser Browser
angemeldet bleibt. Die Live-Verbindungen der Apps enden ebenfalls.

Auf dem Rechner, auf dem tybo installiert ist, geht es auch im Terminal:

```bash
tybo web abmelden
```

Der Befehl beendet alle Browser-Sitzungen und widerruft alle Gerätetokens.
Der lokale Terminal-Zugang bleibt
gültig. Läuft der Bot, spricht der Befehl mit dessen WebUI über den lokalen
Terminal-Schlüssel. Antwortet sie nicht oder wird der Schlüssel abgelehnt,
endet der Befehl mit einem Fehler (Exit-Code 1), ohne die Datei als Ersatz
zu ändern. Nur bei angehaltenem Bot leert er Sitzungs- und Gerätedatei direkt; eine
Prozesssperre schützt dabei vor einem gleichzeitigen Bot-Start.

Nach einer Änderung von `WEB_PASSWORD` in der `.env` werden alle bisherigen
Browser-Sitzungen und Gerätetokens **beim nächsten Start der WebUI** ungültig. Die Änderung
der Datei allein wirkt noch nicht auf den laufenden Bot. Für eine sofortige
Abmeldung den Knopf oder den Befehl verwenden. In
`data/web-sessions.json` stehen Hashes der Sitzungstokens, zufällige
Listenkennungen, Herkunft und Zeitpunkte sowie ein scrypt-Fingerabdruck des
Passworts mit zufälligem Salz, keine Passwörter oder Tokens im Klartext.
Die letzte Nutzung wird im Speicher sofort aktualisiert, auf der Platte
höchstens stündlich, zusätzlich bei Änderungen am Sitzungsbestand. Nach einem
Neustart kann dieser Nutzungsstand deshalb bis zu einer Stunde zurückliegen. Bei einem Passwortwechsel meldet das Log nur die
Anzahl der verworfenen Sitzungen und Apps. Für Geräte enthält
`data/web-devices.json` ebenfalls nur Prüfwerte und einen Passwort-Fingerabdruck.
Die folgende Übergangsregel gilt nur für Cookies; Geräte ohne gültigen
Fingerabdruck werden verworfen.

**Übergang von älteren Fassungen:** Eine Sitzungsdatei ohne Fingerabdruck
wird einmalig übernommen und sofort mit dem Fingerabdruck des aktuellen
Passworts gespeichert. Wer das Passwort zusammen mit diesem Update ändert,
beendet die alten Sitzungen deshalb einmal ausdrücklich per Knopf oder
Befehl. Eine ältere tybo-Fassung kann den Fingerabdruck beim Schreiben
wieder entfernen; nach der Rückkehr zur neuen Fassung gilt dieselbe
Übergangsregel. Bei alten Einträgen mit nur `hash` und `expires` gilt:
Angelegt = Ablauf minus 30 Tage, zuletzt benutzt = angelegt, Herkunft =
Unbekannt. Ohne besseren Nutzungsnachweis laufen ältere Sitzungen damit nach
sieben Tagen ab; beim Laden bleiben höchstens die 20 jüngsten. Das kann beim
Update eine neue Anmeldung verlangen. `expires` bleibt als absolute Grenze
im Dateiformat `version: 1` erhalten, auch für Sicherungen und ältere Fassungen.
Eine ältere Fassung beachtet Leerlauffrist und Obergrenze nicht und kann die
Zusatzfelder entfernen. Offline-Abmeldung mit der neuen Fassung erhält sie.

**Verlorenes Handy:** Den vollständigen Ablauf für alle Zugangswege findest
du unter [Handy verloren oder Zugang in fremden Händen](../handy-app.md#handy-verloren-oder-zugang-in-fremden-händen).
Web-Push-Benachrichtigungen sind unabhängig von der
Anmeldung. Das Browser-Gerät zusätzlich unter **Einstellungen → Benachrichtigungen
→ Andere Geräte** entfernen, damit es keine Benachrichtigungen mehr erhält.
Bei gekoppelten iPhone-Apps beendet der Widerruf auch die APNs-Mitteilungen.
Apps erscheinen in derselben Benachrichtigungsliste mit eigenen Schaltern.
Einrichtung, Nutzlast und Knopfantworten stehen im [APNs-Vertrag](apns.md).
Wie die WebUI die native Hülle erkennt und Hinweise, Downloads und Service
Worker behandelt, steht im [Vertrag mit der iPhone-App](iphone-app.md).
Bei Fassungen ohne Knopf und Befehl gilt der
[Notweg für ältere Fassungen](../troubleshooting.md#webui-handy-verloren-oder-alle-geräte-abmelden).

Zum Ausprobieren gegen `web:dev` ausschließlich
`bun scripts/tybo.ts web abmelden --dev` verwenden: eigener Port 3199 und
`data/web-dev/cli-token`, keine Projekt-`.env`. Die Demo-Sitzung bei
`WEB_DEV_DEMO=1` bleibt wie beim einzelnen Abmelden gültig. Einen echten
Wechsel zur Anmeldeseite deshalb ohne diesen Demo-Modus prüfen.

### Anmeldung lokaler Werkzeuge und Passwortsperre

API-Werkzeuge verwenden `Authorization: Bearer <Terminal-Schlüssel>` direkt,
ohne Passwort-Login und ohne Cookie. Für Browser-Werkzeuge gibt es denselben
Bearer bei `POST /api/login`: nur über echtes Loopback und ohne
Weiterleitungs-Kopfzeilen. Heimnetz, Cloudflare und Tailscale werden abgelehnt.
Das Cookie trägt die Herkunft „Werkzeug“, `HttpOnly`, `SameSite=Strict` und
`Max-Age=86400`; serverseitig endet es ebenfalls nach 24 Stunden.

Werkzeuge belegen höchstens fünf der insgesamt 20 Plätze. Sie verdrängen nur
andere Werkzeuge, nie Browser-Sitzungen. Sind alle Plätze durch Browser
belegt, antwortet die Werkzeug-Anmeldung mit 429 und bittet um eine
Einzelabmeldung. Die direkte Bearer-API bleibt nutzbar und belegt keinen Platz.

Für einen eigenen Prüfserver mit erfundenen Daten erzeugt
`scripts/web-tool-session.ts` einen Playwright-kompatiblen `storageState` mit
Dateirechten 0600. Beispiel gegen `web:dev`, ohne Projekt-`.env`:

```bash
bun --no-env-file scripts/web-tool-session.ts --url http://127.0.0.1:3199 --token-file data/web-dev/cli-token --out tmp/webui-storage-state.json
```

Die Zustandsdatei enthält ein gültiges Cookie: nur für die Browserprobe
verwenden und danach löschen. Bauprüfungen lesen keine Live-Schlüssel und
kein Live-Passwort. Das Hilfsskript benötigt eine ausdrücklich angegebene
Schlüsseldatei und erlaubt keine entfernte Zieladresse.

Zusätzlich zur bisherigen Grenze von zehn Fehlversuchen je Adresse in
15 Minuten gilt eine Gesamtsperre: 50 **Passwort-Fehlversuche** innerhalb von
15 Minuten sperren Passwort-Anmeldungen für weitere 15 Minuten, auch mit
richtigem Passwort (429, `Retry-After: 900`). Der Nutzer bekommt einmal pro
Sperrfenster eine Meldung über die Outbox, mit Telegram auch dort, sonst im
Web-Direktchat. `web:dev` protokolliert nur. Der Zähler liegt im Speicher.
Bestehende Sitzungen, gültige Terminal-Schlüssel und Bearer-Wege werden durch
die Gesamtsperre nicht blockiert. Die bisherige Bremse je Adresse für
Gerätetokens bleibt bestehen. Ungültige Werkzeug-Schlüssel bei der Anmeldung
zählen je Adresse, aber nicht zur globalen Passwortsperre. Der
Einrichtungsmodus behält seine bisherige Grenze je Adresse.

### Terminal-Zugang: Befehl `tybo` (M7)

`tybo` ist der Chat im Terminal über den laufenden Bot (Entscheidung 0010),
mit denselben Gesprächen wie Telegram und Browser. Voraussetzung ist die
eingeschaltete WebUI (siehe oben), denn `tybo` spricht mit ihr. Die
Einrichtung im Terminal (`tybo setup`) steht im nächsten Abschnitt.

Einmal im Projektordner ausführen, dann gibt es `tybo` in jedem Ordner:

```bash
bun link
tybo help
```

`bun link` legt `tybo` in `~/.bun/bin` ab, das bei der Bun-Installation in
den `PATH` kommt (siehe CLAUDE.md, Prerequisites). Ohne `bun link` geht es im
Projektordner mit `bun run tybo`. Wieder entfernen: `bun unlink` im
Projektordner.

Wie die Anmeldung funktioniert:

- Bei jedem Start der WebUI legt der Bot einen neuen zufälligen Schlüssel in
  `data/cli-token` ab (Rechte 0600, nur dieser Benutzer darf lesen). Beim
  Beenden wird die Datei gelöscht; nach einem Absturz bleibt sie liegen, gilt
  aber nicht mehr.
- `tybo` liest den Schlüssel und schickt ihn als `Authorization: Bearer`. Der
  Server nimmt ihn nur von Verbindungen über 127.0.0.1 oder ::1 an. Aus dem
  Heimnetz geht es nur mit dem WebUI-Passwort.
- `tybo` findet Projektordner, `.env` und Schlüssel über den Ort des Skripts,
  egal aus welchem Ordner man es aufruft. Die `.env` des aktuellen Ordners
  liest es nicht.
- Mit `WEB_HOST` auf einer festen Heimnetz-Adresse (etwa `192.168.1.20`)
  lauscht die WebUI nicht auf 127.0.0.1, `tybo` meldet das. Für Handy und
  Terminal zugleich `WEB_HOST=0.0.0.0` verwenden.
- Im Terminal geschriebene Nachrichten erscheinen in Telegram als
  „Du (Terminal): …", im Browser geschriebene als „Du (Web): …".

Läuft der Bot nicht, sagt der Terminal-Chat das und nennt den Startbefehl,
statt selbst einen Bot zu starten (zwei Bots mit demselben Telegram-Token
stören sich). `tybo web abmelden` funktioniert auch bei angehaltenem Bot,
wie oben beschrieben.

Chatten (Issue #60):

```bash
tybo                     # zuletzt genutztes Gespräch, beim ersten Mal der Direktchat
tybo --topic Recherche   # direkt in ein Topic: Name, topic-<n>, <n> oder dm
echo "Frage" | tybo      # aus einer Pipe: senden, Antwort abwarten, beenden
```

- Welches Gespräch: `--topic` vor dem zuletzt genutzten (gemerkt in
  `~/.config/tybo/state.json`) vor dem Direktchat. Gibt es keinen Direktchat,
  General. Heißen zwei Topics gleich, nennt `tybo` beide IDs und wählt keins.
  Ist das gemerkte Gespräch gelöscht oder geschlossen, geht es mit Hinweis im
  Direktchat weiter.
- Oben stehen Gespräch und Agent, darunter die letzten 20 Nachrichten. Neue
  Nachrichten aus Telegram im selben Gespräch erscheinen live.
- Enter sendet, Alt+Enter oder `\` am Zeilenende beginnt eine neue Zeile,
  Pfeil hoch/runter holt frühere Eingaben (nur für diesen Start). Eingefügter
  Text mit mehreren Zeilen wird nicht zeilenweise gesendet.
- Während einer Antwort zeigt eine Statuszeile den Schritt („Durchsucht das
  Web …"). Strg+C stoppt die Antwort wie der Stopp-Knopf, ein zweites Strg+C
  innerhalb von 2 Sekunden beendet `tybo`. Ohne laufende Antwort zeigt Strg+C
  nur einen Hinweis, zweimal beendet. Strg+D bei leerer Eingabe beendet.
- Slash-Befehle im Terminal (Issue #61, seit Issue #74 aufgeteilt): Lokal
  bleiben `/tasten` (Tasten, Terminal-Befehle und die Befehle des Bots),
  `/gespraeche` (Liste mit Nummer, Name, Agent, letzter Aktivität),
  `/wechsel <Nr. oder Name>` (Nummer aus der zuletzt gezeigten Liste, auch
  `topic-<n>` oder `dm`), `/neu [Agent] [Titel]` (neues Topic wie „Neues
  Gespräch"; ist das erste Wort ein Agent, gilt es als Agent),
  `/zuordnen <Agent>` (Agent des Topics ändern, nicht im Direktchat, in
  General und in älteren Web-Gesprächen) und `/quit`. Alles andere mit `/`
  geht an den Bot wie eine Nachricht (siehe „Slash-Befehle in Browser und
  Terminal"). Tab ergänzt lokale Befehle, Befehle des Bots, Gesprächs- und
  Agentennamen. Eine Nachricht, die mit einem lokalen Befehl beginnen soll,
  mit `//` schreiben.
- Slash-Befehle in Browser und Terminal (Issue #74, Entscheidung 0013): Beginnt
  eine Nachricht mit einem Befehl des Bots, führt der Server ihn aus wie in
  Telegram, statt Claude zu fragen: `/new` (bzw. `/reset`), `/stop` (bzw.
  `/abbruch`), `/agent`, `/topics`, `/help` (bzw. `/hilfe`), `/goal`, `/goals`,
  `/learn`, `/wissen`, `/plan`, `/critic <idee>`, `/board [thema]`, `/routine`, `/voice <text>`. Die Nachricht erscheint in
  Telegram gespiegelt („Du (Web): /new", „Du (Terminal): …"), die Antwort des
  Befehls kommt als Meldung „Befehl" ins Gespräch und in Telegram. Ältere reine
  Web-Gespräche spiegeln nichts, die Meldung steht nur in ihrem Verlauf.
  `/stop` (bzw. `/abbruch`), `/goal pause` und `/goal stop` (samt Aliasen
  `cancel`, `done`, `abbrechen`) gehen auch, während eine Antwort oder eine
  Rückfrage läuft; alle anderen Befehle warten wie eine Nachricht. Unbekannte Befehle (`/foo`) gehen als Text an Claude.
  `/k3` ist entfallen.
- `/voice <text>` (Issue #78): Antwort wie bei `/critic` als Text in Browser
  bzw. Terminal und in Telegram, danach dieselbe Antwort als Sprachnachricht
  im gespiegelten Telegram-Gespräch (Haupt-Bot). Browser und Terminal zeigen
  „Sprachnachricht in Telegram gesendet." oder, wenn Synthese oder Versand
  scheitern, einen Hinweis; die Antwort bleibt als Text stehen. Ohne
  eingerichtete Stimme (lokales TTS, ElevenLabs oder Gemini) und in älteren
  reinen Web-Gesprächen gibt es nur einen Hinweis, keinen Turn. Kein Audio im
  Browser oder Terminal (SPEC: keine Sprachausgabe). WAV wird mit ffmpeg nach
  Ogg/Opus gewandelt; ohne ffmpeg gibt es nur den Text und einen Hinweis.
  Stopp während der Synthese: Text bleibt, „Sprachnachricht abgebrochen.".
- `/board [thema]` (Issue #75): alle Board-Agenten nacheinander, dann die
  Zusammenfassung von General. Im Browser erscheint jeder Beitrag als eigene
  Nachricht mit Name und Farbe des Agenten, im Terminal mit Sprecher-Zeile;
  der Fortschritt nennt den Agenten, der gerade nachdenkt. In Telegram kommen
  dieselben Beiträge von den Agenten-Bots. Jeder Beitrag wird einzeln
  gespeichert und steht nach dem Neuladen im Verlauf. Stopp-Knopf, Strg+C
  und `/stop` beenden die Sitzung nach dem laufenden Beitrag (ohne
  Zusammenfassung); ein zweites `/stop` bricht sofort ab. Die Liste liefert `GET /api/commands` (Name, Aliasse,
  Beschreibung, Argumente), gefiltert nach Browser oder Terminal.
- `/goal` (Issue #76): `/goal <ziel>`, `/goal status|pause|weiter|stop`,
  `/goal max <n>`, `/goal gate add|list|clear` gehen in Browser und Terminal
  wie in Telegram (nur Direktchat und Topics, nicht ältere Web-Gespräche).
  Über der Eingabe zeigt eine Karte das Ziel: Zustand (aktiv, arbeitet,
  pausiert), „Runde x von n", Agent, letzter Befund und die Knöpfe Pause,
  Weiter bzw. „Weiter (+5)" nach dem Turn-Budget, Stopp. Die Knöpfe wirken wie
  die Telegram-Knöpfe und Befehle (`/goal weiter` gibt keine zusätzlichen
  Runden, „Weiter (+5)" schon; Pause lässt die laufende Runde auslaufen; Stopp
  löscht das Ziel und bricht ab). Jede Änderung, auch aus Telegram, erreicht
  die Karte live (SSE-Ereignis `goal`), nach dem Neuladen holt
  `GET /api/conversations/<id>/goal` den Stand. Knöpfe:
  `POST /api/conversations/<id>/goal` mit `{ action, goalId }`; passt der Knopf
  nicht mehr (anderes Ziel, schon gedrückt), antwortet der Server mit 409 und
  der aktuellen Karte. Pause-, Warte- und Fertig-Meldungen stehen zusätzlich
  als Meldung „Ziel" im Verlauf, die Antworten der Ziel-Runden als Nachricht
  des Agenten.
- Budget-Frage „Weiter?" (seit Issue #118): Ist das Turn-Budget aufgebraucht,
  fragt tybo über das Rückfragen-Register mit den Knöpfen „Weiter (+5)" und
  „Beenden", in Telegram und im Verlauf des Browsers. Die Frage gehört zu
  genau diesem Ziel: ihr Knopf wirkt nie auf ein späteres Ziel im selben
  Gespräch. „Weiter (+5)" und „Stopp" in
  der Karte entscheiden die offene Frage mit, Telegram zeigt danach
  „✓ Weiter (+5) (im Browser)", ein zweiter Klick dort meldet „Schon
  erledigt". Umgekehrt zieht ein Klick in Telegram oder auf die Frage im
  Verlauf die Karte nach. Offen bleibt die Frage nur, solange das Ziel am
  Budget pausiert; `/goal stop`, `/goal pause`, ein neues `/goal`,
  `/goal weiter`, `/goal max` oder ein erreichtes Ziel lassen sie ablaufen.
  Ist die Frage schon entschieden und der Gewinner noch nicht fertig, meldet
  die Karte „veraltet“ statt selbst zu handeln. Alte Knöpfe von
  vor dem Update wirken auf das Ziel, das gerade im Gespräch steht, ohne Ziel
  „Kein Ziel mehr aktiv.".
- `[INVOKE:agent|Frage]` (Issue #76): Rückfragen aus Antworten im Browser
  laufen wie in Telegram (höchstens `AGENT_INVOKE_BUDGET`, nur erlaubte
  Agenten, keine verschachtelten Rückfragen). Die Antwort erscheint als eigene
  Nachricht mit Name und Farbe des gefragten Agenten, in Telegram vom Bot des
  Agenten, und steht nach dem Neuladen im Verlauf. Rückfragen aus Telegram
  werden seitdem ebenfalls gespeichert und erscheinen so im offenen Browser.
  Der gefragte Agent bekommt seit Issue #341 die Frage einmal und dazu die
  letzten Nachrichten genau dieses Gesprächs, ohne Meldungen und ohne andere
  Topics (`src/lib/agent-consult.ts`); wer wen fragen darf, steht im
  Agenten-Katalog (`mayConsult` in `src/agents/catalog.ts`).
  Stopp-Knopf, Strg+C und `/stop` brechen die laufende Rückfrage ab und
  starten keine weitere; die schon gespeicherte Antwort bleibt stehen, danach
  folgt „Abgebrochen.".
- Anhänge (Issues #72, #73, #596, Entscheidung 0012) über Büroklammer,
  Ziehen und Einfügen: `POST /api/conversations/<id>/attachments` nimmt eine
  Datei als Rohdaten an, den Namen prozentkodiert in `X-File-Name`. Erlaubt
  sind Bilder (PNG, JPEG, GIF, WebP, bis 20 MB), Dokumente (PDF, DOCX, XLSX,
  PPTX, CSV und TXT, bis 20 MB),
  Sprachdateien (OGG, MP3, M4A, WebM, WAV, bis 25 MB) und Videos (MP4, MOV,
  WebM, MKV mit Videospur, bis 95 MB, weil ein Cloudflare-Tunnel im
  Gratis-Tarif höchstens 100 MB je Anfrage annimmt). Der Server prüft die
  Bytes, bei Office und Text zusätzlich die Endung; dem Content-Type vertraut
  er nicht. Office braucht einen passenden ZIP-Aufbau mit
  `[Content_Types].xml` und `word/document.xml`, `xl/workbook.xml` oder
  `ppt/presentation.xml`. Makros, verschlüsselte ZIPs und ZIP64 werden
  abgelehnt; entpackt wird für die Typprüfung nichts. CSV und TXT brauchen
  einen Namen mit passender Endung und Inhalt ohne NUL oder Binärsteuerzeichen
  (TAB, CR und LF sind erlaubt). UTF-8 und Windows-1252 sind möglich,
  UTF-16 wird abgelehnt; solche Texte vorher als UTF-8 speichern. Namen
  werden auf 120 Zeichen gekürzt; fehlt dadurch die Endung, zuerst umbenennen.
  Namenlose Office- und Textdateien, ausführbare Dateien sowie HTML und SVG
  mit ihren eigenen Endungen werden nicht angenommen. Als TXT benannter
  HTML-Quelltext gilt als Text; Dokumente werden immer als Download mit
  `application/octet-stream`, `Content-Disposition: attachment` und
  `nosniff` ausgeliefert. Bei einem abgelehnten Typ hilft der Hinweis
  „Als PDF speichern“, bei eingerichtetem Telegram zusätzlich
  „oder über Telegram schicken“.
  Ein Video bleibt unter `uploads/` liegen, Claude bekommt
  den Pfad und schaut es mit dem watch-Skill oder ffmpeg an, wie bei einem
  Video aus Telegram. Antwort `{ id, name, size, mime, kind }`, abgelegt unter
  `data/uploads/<Gespräch>/<id>/`. Danach `POST .../messages` mit
  `{ text, attachments: [id] }` (höchstens 5, Text darf leer sein). Jede Datei
  läuft wie in Telegram durch den Medien-Kern (Bild in den Asset-Speicher mit
  Beschreibung, Dokumentpfad, Transkription; Arbeitsdateien unter `uploads/web/`,
  getrennt von denen aus Telegram), in Telegram erscheint sie vom Haupt-Bot
  als Foto bzw. Dokument mit „Du (Web): <Text>". Dateien über 50 MB nimmt
  Telegram von Bots nicht an: dort steht statt der Datei ein Hinweis, die
  Datei selbst gibt es nur in der WebUI.
- Dokumente erscheinen mit Name und Download im Verlauf, ohne Office-Vorschau.
  Der Motor bekommt wie bei Telegram den Pfad der unveränderten Datei; der
  Turn zählt für das Merk-Tor als fremder Inhalt. Ob der Motor das Format
  lesen kann, hängt von seinen Werkzeugen ab. Ersatzmodelle mit eingeschränkten
  Werkzeugen können Office-Dateien nicht lesen. tybo wandelt die Dateien
  nicht selbst um.
- Nachrichten dürfen bis zu 200.000 Zeichen lang sein. In ein Telegram-Gespräch
  gespiegelt werden davon höchstens acht Teile (etwa 32.000 Zeichen), dann ein
  Hinweis, dass die ganze Nachricht in der WebUI steht; Claude bekommt immer
  den ganzen Text. Für die semantische Suche zählen die ersten 8000 Zeichen,
  im Verlauf späterer Prompts die ersten 20.000. Verlauf und Live-Ereignisse
  zeigen die Anhänge der eigenen Nachricht mit Download-Adresse
  (`GET .../attachments/<id>`, bei Bildern `?inline=1` als Vorschau). Nicht
  mit Befehlen und nicht als Antwort auf eine Rückfrage. Nicht abgeschickte
  Anhänge löscht der Bot nach 24 Stunden.
- Anhänge und Aufnahme in reinen Web-Gesprächen (Issue #112): dieselben Wege
  (Büroklammer, Ziehen, Einfügen, `/b64`, Mikrofon im sicheren Kontext),
  Grenzen und Routen wie oben, dieselbe Verarbeitung, aber nichts wird nach
  Telegram gespiegelt. Arbeitsdateien liegen unter `uploads/web/<Gespräch>/`.
  Ein Anhang gehört genau einem Gespräch: in einem anderen lässt er sich weder
  senden noch abrufen. Löschen des Gesprächs löscht seine Anhänge (abgeschickt
  und offen) und die Arbeitsdateien mit; Bilder im Asset-Speicher bleiben.
  Ob der Nachrichtenverlauf im gemeinsamen Gedächtnis bleibt, hängt vom
  gewählten Löschweg ab, siehe „Gespräche, Wissen und Daten löschen“.
  Merk-Tags aus Turns mit Bild oder Dokument kommen als Vorschlag mit Knöpfen ins
  Web-Gespräch (seit Issue #117, vorher nur in den Direktchat), siehe unten.
- Antworten erscheinen formatiert (Überschriften, Listen, Fett, Code). HTML aus
  Antworten bleibt sichtbarer Text, Steuerzeichen (Farben, Fenstertitel,
  Zwischenablage) aus Nachrichten und Topic-Namen werden entfernt.
- Mit `NO_COLOR`, `TERM=dumb` oder ohne Terminal (Pipe) gibt `tybo` schlichten
  Text ohne Escape-Sequenzen aus, auch im Status. Die Eingabe läuft dann
  zeilenweise über das Terminal selbst: mehrzeilig mit `\`, ohne eigenen
  Verlauf und ohne Alt+Enter.

### Gespräche, Wissen und Daten löschen

Im Menü eines Web-Gesprächs oder verwalteten Topics öffnet „Löschen“ zuerst
eine Rückfrage. „Abbrechen“ hat den Fokus. Bei Topics muss der aktuelle Name
exakt eingetippt werden, bevor einer der Löschknöpfe freigegeben wird.
Direktchat und General lassen sich darüber weiterhin nicht löschen.

| Weg | Was verschwindet | Was bleibt |
|---|---|---|
| Web-Gespräch: „Löschen“ | Lokale Verlaufsdatei, Anhänge, Arbeitskopien und Session | Nachrichtenverlauf in Supabase sowie die unten genannten Ablagen |
| Topic: „Löschen“ | Topic samt Nachrichten in Telegram, Zuordnung, Name und Session in tybo | Nachrichtenverlauf in Supabase sowie die unten genannten Ablagen |
| „Samt Verlauf im Gedächtnis löschen“ | Zusätzlich die Nachrichten dieses Gesprächs in Supabase samt Suchvektoren, Abschnitten und Einträgen zur Neuindizierung | Fakten, Ziele, Wissen, Bilder und die unten genannten lokalen Ablagen |
| `/wissen loeschen <Kennung>` | Nach Rückfrage genau dieser aktive Wissenseintrag samt allen ersetzten Vorgängern und ihren Einträgen zur Neuindizierung | Nachrichten, Fakten, Ziele, Bilder und lokale Ablagen |
| `tybo daten loeschen` | Nach Zeilenzählung und getippter Bestätigung die unten aufgeführten Tabellen und der private Speicherordner | Telegram, lokale Web-Gespräche, Konfiguration und die unten genannten übrigen Ablagen |

Beim Löschen eines Gesprächs bleiben bei **beiden** Wegen: Fakten und Ziele
aus dem Gespräch, Wissenseinträge, gespeicherte Bilder und Dateien (`assets`),
offene Fäden (`data/threads.json`), Rückfragen (`data/choices.json`), Dateien
von Meldungen und Job-Logs. Bilder sind keinem Gespräch eindeutig zugeordnet;
der zweite Knopf verspricht deshalb nur den **Nachrichtenverlauf**.
„Löschen“ sagt mit Supabase ausdrücklich „Der Verlauf im Gedächtnis von tybo
bleibt.“ Der Name folgt dem eingestellten Markennamen. Ohne Supabase fehlen
dieser Satz und der zweite Löschweg. Nachrichten, Wissen und Bilder haben
keinen Datei-Adapter; nur das Gedächtnis für Fakten und Ziele hat einen.

Der Server löscht den Datenbankverlauf unter der Gesprächssperre **vor**
lokalen Dateien beziehungsweise Telegram. Scheitert das, bleibt das Gespräch
sichtbar und die Rückfrage zeigt den Fehler. Scheitert Telegram erst danach,
lautet die Meldung „Verlauf gelöscht, Topic besteht noch.“ Bereits gelöschte
Zeilen werden bei einem Teilfehler nicht wiederhergestellt. Es werden nur
Nachrichten mit passender `chat_id` und dem kanonischen `session_key` entfernt;
andere Topics derselben Gruppe bleiben in der Suche. Fehlt `session_key`,
nennt die Fehlermeldung die nötige Migration
`db/migrations/2026-07-02-fable-topics-memory.sql`.

`/wissen` zeigt aktive Wissenseinträge mit Kennung und Titel, je 20 auf einer
Seite; `/wissen 2` zeigt die nächste Seite. `/wissen loeschen <Kennung>` fragt
über dieselben Rückfrageknöpfe in Telegram, Browser und Terminal nach.
Abbrechen, eine nach zehn Minuten abgelaufene Frage oder ein inzwischen
geänderter Eintrag löschen nichts. Nach Erfolg fehlt das Wissen in Liste,
Suche und neu aufgebautem Kontext. Bereits ausgegebene Texte und laufende
Sessions bleiben erhalten; `/new` beginnt eine frische Session.

`tybo daten loeschen` läuft unabhängig vom Bot und greift auf die Supabase-
Konfiguration des installierten Projekts zu. Vorher zeigt es die Zeilenzahl
für `messages`, `message_chunks`, `memory`, `knowledge`, `assets` und
`embedding_reindex_queue` sowie die Anzahl der Dateien im privaten
Speicherordner (`SUPABASE_ASSETS_BUCKET`, sonst `tybo-assets`). Erst die
exakte Eingabe **`DATEN LOESCHEN`** bestätigt. Jede andere Eingabe bricht ab;
ohne interaktives Terminal, etwa über eine Pipe, wird nichts gelöscht.
Die Löschung läuft in kleinen Stapeln und wird nachgelesen. Bilderdateien
werden vor ihren Datenbankzeilen entfernt; bei einem Fehler bleibt die Zeile
mit ihrem Pfad für einen erneuten Versuch bestehen. Auch verwaiste Dateien
im angegebenen Speicherordner werden entfernt, andere Speicherordner nicht.

Unberührt bleiben `.env`, `config/` einschließlich des festen Kerns, lokale
Web-Gespräche samt Anhängen und Sessions, Telegram-Nachrichten, Erinnerungen,
offene Fäden, Rückfragen, Dateien von Meldungen, Job-Logs, Sicherungen und
andere Tabellen. Ohne Supabase bleibt auch das lokale Gedächtnis unberührt.
Ein laufender Bot kann neue Daten schreiben; während der Löschung keine
Gespräche oder Jobs starten. Laufende Sessions behalten ihren Kontext, und
die Seitenleiste kann bis zum nächsten regulären Neustart alte
Aktivitätszeiten anzeigen. Der Befehl meldet Teilfehler ausdrücklich und
führt selbst keinen Neustart aus.

### Einrichtung im Terminal: `tybo setup` (M8)

Führt durch die Einrichtung (Entscheidung 0011), ohne CLAUDE.md zu lesen.
Anleitung für Neulinge mit allen Schritten, Feldern und typischen Fehlern:
[`docs/einrichtung.md`](../einrichtung.md). Schnellstart auf einem frischen
Rechner, im Projektordner:

```bash
bun install
bun link
tybo setup
```

Ohne `bun link` geht es mit `bun run setup`. Die übrigen `setup/*`-Skripte
bleiben für sich aufrufbar.

- `tybo setup` zeigt alle Schritte mit Stand (Voraussetzungen, Telegram,
  Forum-Gruppe, Datenbank, Profil, Modelle, WebUI, Autostart) und geht dann
  die offenen der Reihe nach durch. Erledigte werden übersprungen, außer man
  gibt nach der Übersicht ihre Nummern ein. Optionale Schritte fragen vorher
  „Jetzt einrichten?".
- `tybo setup <schritt>` nur ein Schritt, auch wenn er erledigt ist
  (`voraussetzungen`, `telegram`, `gruppe`, `datenbank`, `profil`, `modelle`,
  `webui`, `autostart`, `pruefung`). `tybo setup --liste` zeigt nur die
  Übersicht; es schreibt nichts und testet keine Verbindung.
- Gesetzte Werte erscheinen nur als „gesetzt"; Enter behält sie. Geheime
  Eingaben bleiben unsichtbar, auch ohne Sternchen. Auswahlfelder, von denen
  weitere Felder abhängen (Datenbank, WebUI an/aus), werden jedes Mal neu
  beantwortet.
- Reihenfolge je Schritt: Eingaben, Verbindungstest mit den noch nicht
  gespeicherten Werten, Zusammenfassung ohne Werte, Bestätigung, dann erst
  schreiben (`.env` mit Sicherung, atomar, 0600). Schlägt der Test fehl:
  erneut eingeben (Enter übernimmt die vorige Eingabe) oder überspringen.
  Profil und WebUI haben keinen Verbindungstest.
- Autostart startet den Bot sofort über launchd bzw. PM2. Der Schritt warnt
  davor und fragt mit Standard „Nein".
- Am Ende läuft immer die Gesamtprüfung mit den gespeicherten Werten, auch
  für schon erledigte Schritte (dabei kommt eine Testnachricht in Telegram).
  Schlägt ein Schritt dabei fehl, bietet `tybo setup` ihn zum erneuten
  Eingeben bzw. Prüfen oder zum Überspringen an; was danach noch
  fehlschlägt, steht in der Zusammenfassung. Danach: was gespeichert, übersprungen und noch offen ist, der nächste
  Schritt (Bot starten oder Autostart) und, bei eingeschalteter WebUI,
  `tybo` und die Adresse.
- Strg+C bricht jederzeit ab (Exit-Code 130). Während Eingabe, Test und
  Bestätigung ist im laufenden Schritt nichts geschrieben. Kommt Strg+C
  während des Schreibens, läuft es zu Ende, dann ist Schluss. Schon
  gespeicherte Schritte bleiben. Profil und Modelle schreiben zwei Dateien
  nacheinander; einen gemeinsamen Rückbau gibt es nicht, die Meldung nennt,
  was schon gespeichert ist, auch beim Abbruch nach einem Teilfehler.
- Nicht dabei: Installieren von Abhängigkeiten.

### Einrichtung im Browser: Einrichtungsmodus (M8)

Fehlt beim Start `TELEGRAM_BOT_TOKEN` oder `TELEGRAM_USER_ID` (leer oder
noch der Platzhalter aus `.env.example`), beendet sich tybo nicht mehr mit
„FATAL“, sondern startet den Einrichtungsmodus (Entscheidung 0011). Bewusst
geht das auch mit `tybo setup --web`, dann ohne laufenden Bot.

- Kein Telegram, keine Claude-Aufrufe: nur ein kleiner Server mit dem
  Assistenten, immer auf `127.0.0.1` und `WEB_PORT` (Standard 3100), auch wenn
  `WEB_HOST=0.0.0.0` gesetzt ist. Erreichbar nur auf diesem Rechner unter
  `http://127.0.0.1:3100` oder `http://localhost:3100`.
- Im Terminal bzw. im Log (`logs/telegram-relay.log` unter launchd) steht ein
  Einmal-Code aus 8 Zeichen, etwa `K7MP-2QXR`. Groß- und Kleinschreibung,
  Leerzeichen und Bindestrich sind egal. Falsche Codes bremst dieselbe Sperre
  wie beim Login (10 Fehlversuche in 15 Minuten).
- Links die Schritte mit Stand, rechts der aktuelle Schritt mit „Testen“ und
  „Speichern“. Gespeicherte Werte erscheinen nur als „gesetzt“; leere Felder
  behalten sie. `TELEGRAM_*` und `WEB_*` lassen sich hier setzen, im Reiter
  „Schlüssel“ der WebUI bleiben sie gesperrt.
- Ob die Claude CLI angemeldet ist, prüft der Einrichtungsmodus nicht (das
  wäre ein Modellaufruf). Im Terminal mit `claude` prüfen oder `tybo setup
  voraussetzungen` nutzen.
- „Fertig“ geht, sobald Voraussetzungen, Telegram, Datenbank und Profil
  erledigt sind. Danach gelten weder der Code noch offene Browser-Sitzungen.
  Läuft tybo unter launchd oder PM2, startet er neu und diesmal normal.
  Sonst richtet „Fertig“ auf Wunsch den Autostart ein (erst nachdem der
  Assistent geschlossen hat) oder nennt den Startbefehl.
- Strg+C beendet den Einrichtungsmodus ohne Abschluss (Exit-Code 130);
  gespeicherte Schritte bleiben.

### Wie der Web-Chat mit dem Bot zusammenhängt

- Jedes Web-Gespräch hat eine eigene Chat-ID `web:<Gesprächs-ID>` und damit
  eine eigene Claude-Session, getrennt von allen Telegram-Topics. Es nutzt
  denselben Chat-Kern wie Telegram: gleiche Agenten, gleicher Fallback
  (OpenRouter, Ollama), gleiche Warteschlange.
- Dass eine Nachfrage wie „Und kürzer?" in derselben Claude-Session
  weiterläuft, setzt `SESSION_MODE=resume` in `.env` voraus. Ohne diese
  Einstellung bekommt jede Nachricht eine frische Session und sieht die
  vorigen Nachrichten nur über den Verlauf im Prompt.
- Nachrichten und Antworten landen im gemeinsamen Gedächtnis (Supabase, mit
  `metadata.channel = "web"`). `[REMEMBER:]`- und `[GOAL:]`-Tags in
  Antworten werden wie in Telegram verarbeitet.
- Den Verlauf, den der Browser anzeigt, speichert die WebUI zusätzlich lokal in
  `data/web/`, Anmeldungen in `data/web-sessions.json`.
- Der Stopp-Knopf bricht die laufende Antwort ab, auch wenn sie noch in der
  Warteschlange steht (sofort, ohne auf einen freien Platz zu warten).
  Abgebrochene Antworten kommen nicht ins Gedächtnis.
- Wartet eine Antwort länger als 3 Sekunden auf einen freien Platz
  (`MAX_AGENT_PROCESSES`), zeigt der Chat einmal „⏳ Warte auf einen freien
  Platz …" mit den Gesprächen, die gerade laufen; siehe
  `docs/troubleshooting.md`, „Antwort wartet".
- Ein angeforderter Neustart (`bun run restart:request`) wartet auch auf
  laufende Web-Antworten. Wird der Bot trotzdem mitten in einer Antwort
  beendet, zeigt der Web-Chat denselben Hinweis wie Telegram („Der Bot wurde
  waehrend der Verarbeitung beendet ..."), und der Browser verbindet sich nach
  dem Neustart neu. Die Meldung „Neustart mit neuem Code" kommt weiter per
  Telegram.

### Direktchat und Topics im Browser (M2)

- Wer im Browser in den Direktchat oder ein Topic schreibt, führt dieselbe
  Unterhaltung wie in Telegram (`decisions/0004-topics-gespiegelt.md`): gleiche
  Chat-ID, gleiches Topic, gleiche Claude-Session (`dm:<ID>`,
  `topic:<Gruppe>:<Topic>`, General als `group:<Gruppe>`) und dieselbe
  Warteschlange wie eine Telegram-Nachricht an denselben Agenten.
- Zuerst postet der Haupt-Bot die Nachricht als Klartext „Du (Web): …" in
  Telegram. Die Antwort sendet danach der Agenten-Bot wie gewohnt (ohne
  Steuer-Tags), und sie erscheint zugleich im Browser.
- Scheitert die Kopie nach Telegram (Issue #1049), läuft der Turn trotzdem:
  Bei 429 wartet der Bot einmal die von Telegram genannte Zeit ab (höchstens
  30 Sekunden) und sendet weiter. Klappt es dann nicht, zeigt der Browser
  „Kopie nach Telegram fehlgeschlagen, die Nachricht steht nur hier“ (bzw.
  „nur teilweise angekommen“), die Antwort trägt `mirror: "failed"` bzw.
  `"partial"` und darunter denselben Hinweis, auch nach dem Neuladen und im
  Terminal. Antwort, Freigaben und Rückfragen gehen weiter nach Telegram, dort
  fehlt nur die eigene Nachricht. Das Log nennt Fehlercode und Beschreibung von
  Telegram, nie den Text. Lehnt Telegram den Token ab (401), läuft der Turn
  wie bisher ganz ohne Telegram. Befehle (`/new` usw.) wirken ebenso trotz
  gescheiterter Kopie mit Hinweis; nur bei 401 bleiben sie ohne Wirkung.
- Beide Nachrichten liegen im Nachrichtenspeicher mit `channel = "web"`,
  `topicId` (bei Direktchat und General leer) und einer `msgId` der Form
  `web-<uuid>`. Gespeichert werden sie erst zusammen mit der Antwort; während
  der Turn läuft, fehlt die eigene Nachricht nach dem Neuladen also noch.
  Unter derselben ID zeigen alle offenen Browser beide Nachrichten live,
  deshalb gibt es beim Nachladen keine Doppelungen.
- Stopp beendet den Turn über den Telegram-Schlüssel, wie `/stop` in Telegram:
  Ein gleichzeitig laufender Telegram-Turn in diesem Gespräch endet mit. Nach
  einem angenommenen Stopp geht kein weiterer Teil der Spiegelung und keine
  Antwort nach Telegram, und von diesem Turn wird nichts gespeichert. Schon
  gespiegelte Teile bleiben in Telegram stehen.
- Werkzeug-Freigaben aus solchen Turns (seit Issue #116) erscheinen als
  Rückfrage mit Knöpfen im Telegram-Gespräch des Turns und von dort auch im
  Browser; dort wirkt zusätzlich „ja“ als Text.
- Nachrichten, die direkt in Telegram geschrieben werden, erscheinen im
  Browser erst nach dem Neuladen des Gesprächs (Live-Übertragung folgt).

### Ohne Telegram (Issues #227, #609, Entscheidungen 0013 und 0021)

tybo läuft auch nur mit der WebUI. Ob Telegram eingerichtet ist, entscheidet
eine Stelle (`telegramConfigured` in `src/lib/channels.ts`): `TELEGRAM_BOT_TOKEN`
gesetzt und `TELEGRAM_USER_ID` eine gültige Nutzer-ID. Der Start ohne Token
ist seit Issue #228 möglich. Ohne Telegram:

- **Direktchat:** Die WebUI zeigt weiter „Direktchat" (Agent General). Er liegt
  im Nachrichtenspeicher unter der festen Chat-ID `web`, Session `dm:web`,
  mit Gedächtnis und Verlauf wie der Telegram-Direktchat. Nichts wird
  gespiegelt, Antworten gehen nicht an einen Agenten-Bot. Claude-Subprozesse
  bekommen `TYBO_CHAT_ID=web`.
- **Neues Gespräch:** Ohne Forum-Gruppe (mit oder ohne Telegram) legt „Neues
  Gespräch" ein reines Web-Gespräch mit dem gewählten Agenten an
  (Nachtrag zu `decisions/0005-neue-gespraeche-als-topics.md`); mit Gruppe
  bleibt es beim Topic. Ohne Telegram gibt es keine Topics, auch wenn in
  `config/topics.json` oder `TELEGRAM_GROUP_ID` noch eine Gruppe steht.
- **Texte:** Die Anmeldung sagt immer „Dein Assistent im Browser.“. Nach der
  Anmeldung liefert die Gesprächsliste `telegramConfigured` zusätzlich zur
  Forum-Gruppe (`telegram.chatId`). Nur mit eingerichteter Gruppe verspricht
  der Leertext ein Topic in Telegram; ohne Gruppe steht dort „Leg ein neues
  Gespräch an.“. Auch der leere Direktchat ohne Telegram verspricht keine
  Spiegelung. `/help` und `/goal` sprechen von Gesprächen.
- **Aktivität:** Web-Gespräche zeigen die Uhrzeit und rücken bei neuen
  Antworten oder Meldungen nach oben. Ist das Gespräch nicht geöffnet,
  erscheint ein Neu-Punkt; Öffnen entfernt ihn, Neuladen erhält ihn. Die
  Liste speichert dafür neben `updatedAt` die letzte eingehende Aktivität
  (`lastActivity`), damit eigene Nachrichten keinen Neu-Punkt auslösen.
  Der Lesestand bleibt pro Browser, ohne Abgleich zwischen Geräten.
- **Ziele:** `/goal` arbeitet im Direktchat und in jedem Web-Gespräch, auch
  mit Telegram ohne Forum-Gruppe. Ziel-Antworten landen im eigenen
  Web-Verlauf und erreichen offene Browser, Seitenleiste und Push. Status
  kommt über die Outbox als Meldung „Ziel“, das Turn-Budget als Rückfrage
  mit Knöpfen. Die Zielkarte zeigt laufende Arbeit und erlaubt Pause,
  Fortsetzen und Stopp. Nach einer normalen Antwort prüfen Gates und Judge
  das Ziel erneut. Löschen beendet das Ziel und bricht laufende Aufrufe ab;
  `/new` während eines Ziel-Turns verlangt vorher `/stop`.
- **Meldungen und Dateien:** `sendAndRecord` (`src/lib/outbox.ts`) hält nur
  fest und sendet nichts (kein Aufruf an `api.telegram.org`); Ziel ohne
  Angabe ist der Web-Direktchat, `--topic` ist ein Fehler. Dateien kommen wie
  bisher nach `data/outbox/`. Scheitert das Festhalten oder die Ablage, ist
  die Meldung nicht zugestellt (`bun run notify` endet mit 1). Check-in,
  Briefing und Nachtcheck laufen durch; die Check-in-Knöpfe fallen weg, der
  Text bleibt.
- **Web-Gespräch als Rückmeldeziel:** In einem reinen Web-Gespräch bekommen
  Claude-Subprozesse `TYBO_CONVERSATION_ID=<Gesprächs-ID>` (auch mit
  Telegram). `bun run notify` und `bun run job start` nehmen es als Ziel
  (Vorrang vor `TYBO_CHAT_ID`/`TYBO_TOPIC_ID`, `--topic` geht vor). Die
  Meldung liegt dann unter `web:<Gesprächs-ID>`; der Bot übernimmt sie
  höchstens einmal in das Web-Gespräch (Nachrichten-ID = `msgId`), mit Datei
  und Rückfrage, und holt nach einem Neustart nach, was während der
  Ausfallzeit kam (Zeitpunkt in `data/web/notice-cursor.json`). Dateien
  solcher Meldungen gibt es zum Download, solange das Gespräch besteht.
- **Rückfragen:** Goal „Weiter?", Werkzeug-Freigaben und Merk-Vorschläge
  werden nur festgehalten (mit `choiceId`, ohne Telegram-Nachricht und ohne
  Nachziehen). Der Browser zeigt die Knöpfe, das Terminal die nummerierte
  Auswahl; entscheidbar nur im eigenen Gespräch. Fragen aus reinen
  Web-Gesprächen bekommen keine Kopie im Direktchat, Push meldet sie. Die
  Topic-Zuordnung entfällt ohne Gruppe.
- **Bot-interne Meldungen** (Neustart, Credit-Guard, Erinnerungen an
  liegengebliebene `ask_user`-Aufgaben, Goal-Status) gehen über einen
  gemeinsamen Weg (`src/lib/user-notify.ts`) durch die Outbox: mit Telegram
  wie bisher dorthin (Knöpfe der Erinnerungen und Goal-Meldungen bleiben,
  der Credit-Guard als Klartext) und genau einmal für die WebUI festgehalten,
  ohne Telegram nur als Meldung „System" bzw. „Ziel" in der WebUI. Der
  Goal-Zwischenstand je Turn bleibt nur in Telegram (die Karte zeigt ihn).
  Lehnt die Outbox ein Telegram-Ziel ab, geht die Meldung wie früher direkt
  über den Haupt-Bot. Eine Erinnerung gilt erst als verschickt, wenn sie
  zugestellt ist.
- **Motor:** `/motor` und die Motor-Seite kennen den Schlüssel `dm:web` des
  Web-Direktchats.
- **Grenzen:** Meldungen setzen Supabase voraus; ohne Datenbank und ohne
  Telegram ist eine Meldung nicht zugestellt. Sprachausgabe (`/voice`) bleibt Telegram.
- **Browser-Durchlauf:** `bun run scripts/web-ohne-telegram-check.ts
  --screenshots` prüft Direktchat, zwei neue Gespräche mit Agentenwahl,
  verzögerte Antwort samt Neu-Punkt und Lesestand, Meldungen von
  `bun run notify`, `/goal` mit Statuskarte und Budget-Rückfrage im
  Web-Gespräch sowie eine Goal-Rückfrage im Direktchat mit einer isolierten Attrappe
  (gemeinsamer Nachrichtenspeicher, echte Outbox ohne Token, kein
  `src/bot.ts`, keine `.env`). Bilder bei 390 und 1440 Pixeln, jeweils hell
  und dunkel: `screenshots/ohne-telegram-*.png`. Der Modell-Turn ist eine
  Attrappe; den vollständigen Ziel-Lauf mit Gates und Judge prüft
  `tests/web-goal-web.test.ts` ohne Netzaufrufe.

### Motorwahl und automatischer Wechsel

Unter **Einstellungen, Modelle, Motor** stehen der Standard-Motor und bis
zu vier Ersatzstufen in ihrer Reihenfolge. „Stufe hinzufügen“ ergänzt
Claude Code, Codex oder OpenCode, „Hoch“ und „Runter“ ändern die Reihenfolge.
Eine Claude-Ersatzstufe kann ein eigenes Modell und Effort haben. Codex und
OpenCode nutzen ihre Einstellungen im selben Abschnitt. Nach Änderungen im
Abschnitt speichern. Im Reiter „Agenten“ führt ein Verweis hierher.

Im Formular jedes Agenten steht **Motor** über Modell und Effort. „Standard
(<Motor>)“ folgt dem allgemeinen Standard; sonst gelten Claude Code, Codex,
OpenCode oder Anthropic API für diesen Agenten. Eine Wahl mit `/motor` im
Gespräch hat Vorrang, danach folgt der Agent, dann der Standard. Bei Codex
und OpenCode sind Modell und Effort ausgegraut, bleiben aber gespeichert;
ein Link führt zu den Einstellungen des Motors. Claude Code und Anthropic
API nutzen die Agentenwerte. Der API-Hinweis nennt volle Modellnamen
(`claude-…`) und die Zahlung je Verbrauch. Fehlende Installation oder
Anmeldung steht an der Auswahl, ohne sie zu sperren. Speichern gilt pro
Agent. Die Agentenliste nennt einen vom Standard abweichenden Motor.

Nach einer Motoränderung aktualisiert sich die Chat-Pille ohne Nachricht
und ohne Neuladen. Sie zeigt die nächste Stufe für den Agenten des Gesprächs;
antwortet ein anderer Agent, nennt die Metazeile unter dessen Antwort seinen
Motor. Die nächste Nachricht nach einem Motorwechsel beginnt eine neue
Session mit Verlaufsübergabe. Sperren und Ersatzstufen gelten weiterhin.

Die **Automatik** ist mit Ersatzstufen standardmäßig an. „Wechseln ab (%)“
ist zunächst 95, „Zurück unter (%)“ leer bedeutet Schwelle minus 15, also 80.
Eine jüngere Messung unter der Rückkehrschwelle oder der Reset gibt das
Fenster frei. Automatik aus beendet nur Sperren wegen der Schwelle;
Einspringen nach Limit-Fehlern und Ausfällen bleibt aktiv. Ohne Ersatzstufen
gilt die Wechselregel nicht. „Jetzt messen“ liest verfügbare Messquellen neu
und bewertet die Sperren. Stand, Reset-Zeit und Alter stehen je Motor dabei.

Die **Motor-Pille im Chat** zeigt den antwortenden Motor, bei Ersatz mit
Grund im Menü, oder „Kein Motor frei“. Im Menü lässt sich ein Motor für das
Gespräch wählen und mit „Standard (Automatik)“ wieder freigeben. Dasselbe geht in allen
Kanälen mit `/motor claude`, `/motor codex`, `/motor opencode`, `/motor api`
und `/motor standard`. Letzteres entfernt nur die Gesprächswahl und führt
zum Motor des Agenten, sonst zum Standard zurück. `/motor` zeigt die Wahl und die Reihenfolge,
`/motor auto an` und `/motor auto aus` ändern die allgemeine Automatik,
`/motor pruefen` entspricht der Prüfung von Hand. Die Wahl setzt einen
Motor, kein bestimmtes Modell einer Ersatzstufe.

Ein Wechsel wird im Direktchat gemeldet; vor der ersten Ersatzantwort steht
zusätzlich ein Hinweis im betroffenen Gespräch. Unter normalen Antworten
nennt die Metazeile den Motor und, sofern eingestellt, das Modell. Wenn
keine Stufe frei ist, antworten Ersatzmodelle mit eingeschränktem
Werkzeugumfang, mit Herkunftszusatz. Der Reiter **Status** zeigt je Motor
die Zeile **Werkzeuge** mit Bestand und Lücken; `/motor werkzeuge` zeigt
denselben Bestand im Gespräch. Mehr zu Einrichtung, Rechten und bezahlten
Stufen: [Ersatzstufen und Automatik](../erweiterungen.md#ersatzstufen-und-automatik).
Meldungen und Rückkehr: [Der Motor hat gewechselt](../troubleshooting.md#der-motor-hat-gewechselt).
Die [Motorwechsel-Abnahme](motorwechsel-abnahme.md) führt durch jede Stufe,
acht Werkzeugaufgaben und zwei Wechselübungen mit anschließendem Aufräumen.

### Fallback in den Modelleinstellungen

Unter **Einstellungen → Modelle → Fallback** stehen die Ersatzmodelle, die
nach dem Ausfall von Hauptmotor und Ersatzmotoren einspringen.
Reihenfolge: Kimi K3, Claude-CLI, OpenRouter-Modell, Ollama.

**Kimi K3 als erste Ersatzstufe** zeigt das wirksame Modell und den bevorzugten
Unteranbieter. Ohne eigene Vorgaben sind das `moonshotai/kimi-k3` und
Fireworks; OpenRouter darf vom Unteranbieter abweichen. Der Schalter bietet
„Standard“, „An“ und „Aus“. Bei „Standard“ steht dabei, ob die Stufe gerade an
oder aus wäre und ob das aus `.env` oder der Voreinstellung stammt.

Standardmäßig ist K3 an. Aufgerufen wird die Stufe nur mit OpenRouter-Schlüssel
und ohne **Nur offline (Ollama)**; dann gehen Nachricht, Gedächtnis und Verlauf
an diese Stufe. „Aus“ schaltet nur die erste Stufe ab, nicht das separat
gewählte OpenRouter-Modell. Ohne Schlüssel entfallen K3 und das OpenRouter-Modell,
„Nur offline“ lässt in der Ersatzkette nur Ollama zu.

**Speichern** schreibt `fallback.k3` in `config/settings.json`. Auch „An“ hat
Vorrang vor `FALLBACK_K3=false` in `.env`. „Standard“ entfernt den Dateieintrag;
ohne ihn schaltet nur genau `false` in `.env` ab, sonst gilt an. Die Änderung
wirkt ohne Neustart. Modell und bevorzugter Unteranbieter kommen aus
`FALLBACK_K3_MODEL` und `FALLBACK_K3_PROVIDER`, siehe
[Ersatzmodelle](../erweiterungen.md#ersatzmodelle).

### Sprache (Entscheidungen 0023 und 0024)

- Sprechmodus (V2) und eigener ElevenLabs-Agent (V1):
  [`decisions/0023-sprache.md`](decisions/0023-sprache.md)
- Telefonhörer (V3), ein flüssiges Gespräch ohne ElevenLabs mit dem
  gemeinsamen Gehirn der Sprach-Brücke (`src/lib/voice-brain/`):
  [`decisions/0024-telefonhoerer.md`](decisions/0024-telefonhoerer.md). Stand
  Issue #255: nur der Kern im Server (Satz-Strom, Turn, Weg über die Messages
  API), noch ohne Knopf und ohne Verbindung zum Browser.

### Sprachagenten (Entscheidung 0026)

- Rezepte statt Einzelstücke:
  [`decisions/0026-sprachagenten-rezepte.md`](decisions/0026-sprachagenten-rezepte.md).
  Stand Issue #490: Format, Prüfung, Vorlagen, Ablage und Sprachschicht
  ElevenLabs (`src/lib/voice-agents/layer.ts`, `elevenlabs.ts`), noch ohne
  Befehl; Doku in `docs/sprechen.md`, „Sprachagenten: Rezepte“.

### Jobs (Issue #626)

„Jobs“ neben „Offene Fäden“ öffnet `#/jobs`: wartende Jobs zuerst, dann
startende und laufende, danach die letzten 20 beendeten. Die Pille zählt
wartende Jobs hervorgehoben, sonst laufende leise. Titel, Status, Arbeitszeit
ohne Wartezeit, Laufnummer und Ursprungsgespräch kommen aus derselben Quelle
wie `/jobs`. Einzelheiten: [Hintergrund-Jobs](../hintergrund-jobs.md#jobs-in-der-webui).

„Frage beantworten“ klappt die Frage mit den vorhandenen Auswahlknöpfen auf.
Die erste Antwort gilt in Browser und Telegram. „Zum Gespräch“ öffnet den
Ursprung. „Fortsetzen“ und „Stoppen“ erscheinen nur, wenn die Quelle sie
anbietet; Stoppen verlangt eine Bestätigung. „Log“ und „Bericht“ öffnen die
Datei des aktuellen Laufs direkt in der Liste. Es gibt keinen Startknopf.

Die offene Ansicht gleicht alle zehn Sekunden ab, außerdem bei Job-Meldungen,
Auswahl-Änderungen und beim Zurückkehren in den Tab. Fehler zeigen den letzten
bekannten Stand mit „Erneut laden“; Aktionen bleiben währenddessen gesperrt.

Die API läuft hinter Anmeldung und Origin-Prüfung wie die Routinen:

| Route | Ergebnis bzw. Eingabe |
| --- | --- |
| `GET /api/jobs` | `jobs`, `waiting`, `running`; je Job nur Titel, Status/Phase, Arbeitszeit, Lauf, WebUI-Gespräch, Frage/Auswahl und erlaubte Aktionen |
| `GET /api/jobs/<id>/log?run=<n>` | Maskierter Text und Laufnummer; maximal 200 Zeilen, 300 Zeichen je Zeile, 60.000 Zeichen insgesamt |
| `GET /api/jobs/<id>/report?run=<n>` | Maskierter Text, sicheres Markdown-HTML und Laufnummer; über 128 KiB nur Größenhinweis |
| `POST /api/jobs/<id>/resume` | `{"request":"<16 bis 64 Zeichen>","expectedRun":1}` |
| `POST /api/jobs/<id>/stop` | Zusätzlich `"confirm":true`; Antwort nach Prozessbeendigung, Versand im Hintergrund |

Kennungen bestehen aus Buchstaben, Ziffern, `_` und `-`. Das gemeinsame
Rückfragenregister beansprucht jede Kennung nur einmal, auch nach Neustarts.
Die Laufnummer verhindert Aktionen aus einem alten Tab. Fehlende Dateien
ergeben 404, veraltete Läufe 409, ungültige Job-IDs oder Eingaben 400.
Frageknöpfe entscheiden ausschließlich über
`POST /api/conversations/<gespräch>/choices/<auswahl>` im Gespräch der Frage.

`src/web/jobs.ts` kennt nur den Port; `src/web/bot-jobs.ts` verbindet den Kern
über `src/app/bot-web.ts` und `src/web/startup.ts`. Liste und Aktionen geben
keine PIDs, absoluten Pfade, Session-IDs, Telegram-Chat-IDs oder Auftragstexte
aus. Log und Bericht sind fremder Inhalt und können Auftragsteile und Pfade
enthalten; `.env`-Werte und Session-ID sind maskiert, Home-Pfade gekürzt.

`web:dev` und Demo verwenden veränderliche Attrappen im Speicher. Der
Browser-Durchlauf `bun run scripts/web-browser-check.ts --nur jobs
--screenshots` prüft die Ansicht bei 390 und 1280 Pixeln in hell und dunkel.
Mit `WEB_JOBS_URL=http://127.0.0.1:3199` stammen die Fotos aus einem separat
laufenden `WEB_DEV_DEMO=1`-`web:dev`; Aktionen prüft der Durchlauf weiterhin
auf frischen eigenen Attrappen. Fotos stehen unter `screenshots/jobs-*.png`.
`src/bot.ts` wird dafür weder gestartet noch importiert.

### Pipelines (Issue #646)

„Pipelines“ neben „Jobs“ öffnet `#/pipelines`. Der Eintrag erscheint erst,
wenn eine Statusdatei mindestens eine gültige Pipeline enthält. Die Pille
zählt zuerst „wartet auf dich“ hervorgehoben, sonst laufende Pipelines.
Die Liste zeigt Wartende, Angehaltene, Laufende und zuletzt eingeklappt
„Ruht“. Name, Beschreibung, Dauer, Meilenstein, Issue, Schritt und Grund
stehen zusammen; die letzten fünf erkannten Ereignisse lassen sich aufklappen.
Ruhende Pipelines zeigen ihren letzten Zustand weiter an.

Die letzte höchstens 14 Tage alte Frage erscheint mit Datum und gekürzter
Vorschau, aufgeklappt als Klartext. Sie kann inzwischen beantwortet sein.
„Zum Gespräch“ öffnet das zugeordnete, tatsächlich vorhandene WebUI-Gespräch.
Geantwortet wird dort; die Ansicht steuert keine Pipeline. Sind alle drei
übermittelten Wächter ausgeschaltet, erscheint der Hinweis „Pipelines
gestoppt“. Fehlt der Ladezustand, wird daraus kein Stopp abgeleitet.

Die offene Ansicht fragt alle zehn Sekunden nach, sonst alle 30 Sekunden,
zusätzlich beim Öffnen und Zurückkehren in den Tab. Dauer und Ablaufdatum
werden im Browser weitergerechnet, auch während ein Abruf hängt. Nach mehr
als fünf Minuten ohne neuen Zeitstempel zeigt sie „Stand von …, der
Statusdienst läuft nicht oder liefert keinen neuen Stand“. Der Eintrag und
sein letzter Zähler bleiben sichtbar, aber ohne Warte-Hervorhebung.
Lese- und Verbindungsfehler zeigen den letzten Stand mit „Erneut laden“.

#### Austauschformat `data/pipeline-status.json`

Die Quelle liest ausschließlich diese Datei relativ zum Bot-Projektordner.
Ein externer Erzeuger ersetzt sie atomar. Der öffentliche Typ steht in
`src/web/pipeline-status.ts`. Die Datei ist höchstens 1 MiB groß und enthält
höchstens 100 Pipelines. Symbolische Links und Nicht-Dateien werden abgelehnt.
Zeitstempel sind ISO-8601 in UTC mit `Z`; unbekannte optionale Angaben sind
`null`. Beispiel mit erfundenen Daten:

```json
{
  "version": 1,
  "generatedAt": "2026-11-18T14:00:00.000Z",
  "supervisors": { "check": false, "watch": false, "follow": false },
  "pipelines": [{
    "id": "lesegarten",
    "name": "Lesegarten",
    "description": "Gemeinsame Leselisten",
    "state": "waiting",
    "since": "2026-11-17T11:00:00.000Z",
    "lastActivityAt": "2026-11-17T11:00:00.000Z",
    "restingState": null,
    "hanging": false,
    "milestone": "L2 Gemeinsam lesen",
    "ghRepo": "beispiel/lesegarten",
    "issue": { "number": 42, "title": "Leselisten ordnen" },
    "step": { "kind": "review", "round": 2 },
    "reason": "Bereit für die Abnahme.",
    "events": [{ "at": "2026-11-17T11:00:00.000Z", "type": "waiting" }],
    "question": { "at": "2026-11-17T11:00:00.000Z", "text": "Welche Sortierung soll bleiben?" },
    "conversation": "topic-60"
  }]
}
```

| Feld | Bedeutung und Grenzen |
| --- | --- |
| `version`, `generatedAt` | Version genau `1`, Erzeugungszeit; mehr als fünf Minuten alt oder über eine Minute in der Zukunft gilt als veraltet |
| `supervisors` | Optional; drei boolesche Ladezustände `check`, `watch`, `follow`, ohne Dienstnamen; nur drei `false` bedeuten „Wächter aus“ |
| `id`, `state` | Eindeutige Kennung, 1 bis 80 Buchstaben, Ziffern, `_` oder `-`; Zustand `running`, `waiting`, `halted` oder `resting` |
| `since`, `lastActivityAt` | Beginn des Zustands und letzte Protokollaktivität; bei unbekannter Zeit `null` |
| `restingState`, `hanging` | Bei Ruhe letzter Zustand `waiting` oder `halted`, sonst `null`; Hängehinweis nur bei `running` und `true` |
| `name`, `description`, `milestone` | Freitext, höchstens 120, 300 bzw. 200 Zeichen; Meilenstein darf `null` sein |
| `ghRepo`, `issue` | Nur `besitzer/name`; Besitzer höchstens 39, Repo höchstens 100 Zeichen, nur Buchstaben/Ziffern und erlaubte Namenszeichen, keine URL oder Pfadbestandteile. Issue als positive sichere Ganzzahl mit Titel bis 300 Zeichen, sonst `null` |
| `step` | `null` oder `{kind, round?}`; Runde als positive Ganzzahl bis 1000 |
| `reason` | Freitext bis 1000 Zeichen oder `null` |
| `events` | `{at, type, round?}`, höchstens die letzten fünf erkannten Ereignisse nach Zeit sortiert; niemals rohe Protokollzeilen |
| `question` | `null` oder `{at, text}`, Text höchstens 4000 Zeichen; nur gesendete Fragen, keine zukünftigen oder älter als 14 Tage |
| `conversation` | Nur `dm`, `topic-<positive Zahl>` mit höchstens 15 Ziffern oder `null` |

Schritte (`kind`): `plan`, `build`, `fix`, `checks`, `ci`, `review`, `ux`,
`review-lock`, `network`, `prerequisite`. Ereignisse (`type`): dieselben
Werte und `issue`, `worker-done`, `review-done`, `resumed`, `halted`,
`waiting`, `merged`. Eine PR-Nummer ist keine Issue-Nummer.

Erzeuger und API verwenden eine Positivliste, auch für verschachtelte
Objekte. Freitext wird vor dem Kürzen mit derselben Geheimnisliste wie
Job-Logs maskiert; absolute Pfade werden durch `[Pfad verborgen]` ersetzt,
bezeichnete Prozessnummern durch `[Prozess verborgen]`. Zeitstempel,
Kennungen, Nummern und Wahrheitswerte werden nicht als Freitext maskiert.
Unbekannte Felder fallen weg, ungültige Pipeline-Kennungen/Zustände und
doppelte Kennungen ebenso. Ungültige optionale Felder werden weggelassen
oder `null`, Texte gekürzt. Eine ungültige Gesamthülle wird abgelehnt.

`GET /api/pipelines` liegt hinter derselben Anmeldung wie Jobs und liefert
`generatedAt`, `stale`, `pipelines`, `waiting`, `running` sowie optional
`supervisors`. Die API baut `issue.url` ausschließlich selbst aus dem
geprüften `ghRepo` und der Issue-Nummer; `ghRepo` selbst verlässt sie nicht.
`conversation` wird nur bei einem vorhandenen Gespräch zu `{id, name}`,
sonst `null`. Fehlende Datei oder Quelle ergibt 200 mit leerer Liste,
`generatedAt: null`, `stale: false` und Zählern 0; eine unlesbare,
übergroße oder ungültige Datei ergibt 503 mit einer allgemeinen Meldung.
Schreibmethoden sind nicht erlaubt, Antworten werden nicht zwischengespeichert.

`web:dev` und Demo enthalten je eine erfundene Pipeline pro Zustand.
`bun run scripts/web-browser-check.ts --nur pipelines --screenshots` prüft
390 und 1280 Pixel, hell und dunkel, Navigation, automatische Aktualisierung,
Veralten ohne neue Antwort und den fehlenden Eintrag ohne Daten.
Mit `WEB_PIPELINES_URL=http://127.0.0.1:3199` entstehen die Fotos aus dem
separat laufenden `WEB_DEV_DEMO=1`-`web:dev`; `WEB_DEV_PIPELINES_STALE=1`
liefert dort einen alten Stand. Fotos: `screenshots/pipelines-*.png`.

### Routinen und offene Fäden (Entscheidung 0025)

- Routinen-Zentrale (A1) und offene Fäden (A2):
  [`decisions/0025-routinen-und-faeden.md`](decisions/0025-routinen-und-faeden.md).
  Stand Issue #284: `/routinen` (alle Kanäle) und der Reiter „Routinen" in den
  Einstellungen listen die Dienste nur lesend (launchd unter macOS, sonst die
  Liste von `pm2 jlist`, direkt vom laufenden PM2-Daemon geholt, weil die
  PM2-CLI sonst selbst einen Daemon starten könnte); eigene Dienste anderer Labels erscheinen nur, wenn sie in
  `config/routines.json` stehen (Vorlage `config/routines.example.json`).
  (Stand Issue #284, seit #285 bis #289 überholt: Verlauf, Knöpfe und
  Meldungen sind gebaut.)
- Gebauter Stand A1 (Issues #284 bis #289), Doku für Nutzer und für neue
  Routinen: [`docs/routinen.md`](../routinen.md).
  - Verlauf: Der Wrapper `src/routine-run.ts` hält je Routine die letzten 20
    Läufe in `data/routines/` fest; die Vorlagen aus `setup:launchd` und die
    Plists aus `/routine` rufen ihn. Bestehende Plists bindet
    `tybo routinen einbinden <label>` ein (Sicherung in
    `data/launchd-backup/`, zurück mit `tybo routinen ausbinden <label>`).
  - Meldungen (Absender `routine`, Direktchat und WebUI): fehlgeschlagene
    Läufe meldet der Wrapper, ausgebliebene der Bot (Prüfung alle 10
    Minuten, 2 Stunden Schonfrist für Termine, dreifaches Intervall plus 10
    Minuten für Intervalle, Fristen beginnen nach Bot-Start und Schlaf neu).
    Einmal je Serie, Entwarnung nach dem nächsten Erfolg.
    `ROUTINE_ALERTS=off` schaltet ab.
  - Knöpfe „Jetzt testen", „Pausieren" und „Fortsetzen" unter
    `/routinen <name>`, unter den Meldungen und im Reiter, über das
    Rückfragen-Register (Art `routine`); Pausieren und Fortsetzen fragen nach.
    Unter PM2 bleibt alles lesend.
  - Regel „keine alten Daten" in `docs/routinen.md` und im Auftrag von
    `/routine`.
- Gebauter Stand A2 (Issues #290 bis #294), Doku für Nutzer:
  [`docs/user-guide.md`](../user-guide.md), Abschnitt „Offene Fäden",
  Fehlersuche in [`docs/troubleshooting.md`](../troubleshooting.md).
  - Erkennen und Auflösen (`src/lib/threads/detect.ts`, `resolve.ts`) nach
    Turns aus Telegram und dem Browser, auf dem Aux-Modell (Zweck `threads`,
    Standard Haiku), nie im Haupt-Turn; Ablage `data/threads.json`.
  - Erinnerungen (`remind.ts`, Durchgang alle 15 Minuten) nur ins Gespräch des
    Fadens, mit „Erledigt", „Später" und „Nicht mehr wichtig" über das
    Rückfragen-Register (Art `thread`); im Browser die Knöpfe aus dem
    Register, nie eine Kopie im Direktchat. Höchstens zwei je Faden, nicht in
    der Ruhezeit. Der nächste Turn bekommt den Faden als Hinweis (`hint.ts`).
  - `/faeden`, `/faeden zu <nr>`, `/faeden alle` in allen Kanälen (auch
    `/help`), Ansicht `#/faeden` mit Eintrag und Anzahl in der Seitenleiste.
  - Einstellungen unter Modelle: Abschnitt „Offene Fäden" (an/aus, Tage,
    Ruhezeit) und Nebenmodell „Offene Fäden"; Vorrang vor `THREADS`,
    `THREADS_REMIND_DAYS`, `THREADS_QUIET_HOURS` und `AUX_MODEL_THREADS`,
    wirkt ohne Neustart.

### Grenzen (Stand M1)

- Ein Gespräch mit dem General-Agenten, noch keine Gesprächsliste (kommt in M2)
  und keine Einstellungsseiten (M3).
- (Stand M1, seit M5 überholt: Befehle, `/board`, `/goal` und `[INVOKE:]`
  gehen im Web, siehe oben.)
- Stellt Claude eine Rückfrage, erscheint sie als normaler Text; die Antwort
  tippt man als nächste Nachricht ein. (Stand M1, für Werkzeug-Freigaben seit
  Issue #116 überholt: Die Frage kommt aus dem Rückfragen-Register, steht im
  Gespräch des Turns mit den Knöpfen „Erlauben“ und „Ablehnen“, bei reinen
  Web-Gesprächen zusätzlich als Kopie im Telegram-Direktchat mit dem Hinweis
  „(Web-Gespräch „<Titel>“)“. Knopf in Telegram, Knopf im Browser oder „ja“
  (auch „ok“, „erlauben“) als Text im Browser oder Terminal entscheiden genau
  einmal; jede andere Text-Antwort, Stopp oder 10 Minuten ohne Entscheidung
  lehnen ab. Alte Knöpfe von vor dem Update melden „Freigabe abgelaufen“.)
- Fakten und Ziele sind zwischen Telegram und Web geteilt. Die Suche nach
  früheren Nachrichten (semantische Suche, Verlauf im Prompt) bleibt dagegen
  pro Chat-ID: Ein Web-Gespräch findet keine Telegram-Nachrichten und
  umgekehrt.
- (Stand M1, seit Issue #117 überholt: Endet die Claude-Session eines
  Web-Gesprächs, fragt das Session-Review jetzt auch dort per Knopf nach.)
- Merk-Vorschläge und Routine-Angebote (seit Issue #117) kommen aus dem
  Rückfragen-Register: Session-Rückblick und Turns mit fremden Inhalten legen
  den Vorschlag in `data/pending-reviews.json` und dazu eine Rückfrage mit den
  Knöpfen „Übernehmen“/„Verwerfen“ bzw. „Als Routine speichern“/„Verwerfen“
  an, gültig 7 Tage. Sie steht im Gespräch, aus dem sie kommt (Topic,
  Direktchat, Web-Gespräch), bei reinen Web-Gesprächen zusätzlich als Kopie
  im Telegram-Direktchat; auch Vorschläge aus der Sprach-Brücke. Ein Klick in
  Telegram oder im Browser entscheidet genau einmal, das Ergebnis
  („Übernommen: …“, „Verworfen, nichts gespeichert.“, Routine-Bericht) kommt
  als Nachricht in Telegram und im Browser. Alte Knöpfe von vor dem Update
  wirken weiter, nach 7 Tagen melden sie „abgelaufen“. Mit
  `DISTILL_AUTO_APPLY=true` schreibt der Session-Rückblick wie bisher direkt;
  Merk-Tags aus fremden Inhalten bleiben immer Vorschlag.
- Topic-Zuordnung „Welcher Agent?" (seit Issue #119): Schreibt der Nutzer in
  Telegram in ein Topic ohne Agenten, fragt tybo einmal über das
  Rückfragen-Register, mit einem Knopf je aktivem Agenten (Anzeigename). Die
  Frage steht in Telegram und im Verlauf des Topics im Browser. Ein Klick
  (egal wo) schreibt die Zuordnung genau einmal nach `config/topics.json`;
  danach steht im Browser „Erledigt: Research Agent (Deep Research) · im
  Browser", in Telegram „✓ Research Agent (Deep Research) (im Browser)", und
  der Chip in der Kopfzeile wechselt ohne Neuladen. Wird das Topic vorher
  anders zugeordnet (Einstellungen, Anlegen im Browser mit Agent, alter
  Knopf), läuft die Frage ab; ein späterer Klick überschreibt nichts. Ist der
  Agent inzwischen gelöscht oder scheitert das Schreiben, kommt eine Meldung
  im Topic (Telegram und Browser). Die Frage hat keine eigene Frist, das
  Register räumt offene Fragen aber nach 7 Tagen ab („Abgelaufen"); dann
  geht die Zuordnung über die Einstellungen. Topics außerhalb der
  Forum-Gruppe der WebUI fragen wie früher nur in Telegram, alte
  `topicmap:`-Knöpfe wirken weiter.
- Die Antwort kommt am Stück, nur der Fortschritt (Werkzeug, erster Satz) läuft
  live mit.
- Dateien, Bilder und Sprachdateien gehen bisher nur über die Schnittstelle
  (Oberfläche folgt in M4), Sprachaufnahme im Browser erst mit HTTPS.

### Servermodule und Größenwächter (Entwicklung)

`src/web/server.ts` baut den Server in der bisherigen Reihenfolge auf und
bleibt der öffentliche Einstieg für alle bisherigen Laufzeit- und Typ-Exporte.
Die Abhängigkeiten und öffentlichen Aufrufe stehen in `server-types.ts`.
Alle Module liegen flach unter `src/web/`, erhalten benannte Parameter und
kleine typisierte Verträge und importieren den Einstieg nicht zurück.

| Modul | Verantwortung |
| --- | --- |
| `server-access.ts` | Sessions und Demo-Token laden, Login-Bremse, Access-Prüfer und gebremste Access-Logs, Halter für CLI-Schlüssel und tatsächlichen Port |
| `server-request.ts` | Gemeinsamer Weg für Host, Access, Origin, Anmeldung, Abmelden und geordnete Rohdaten-, API- und Seiteneinstiege |
| `server-http.ts` | Unveränderte Konstanten und Sicherheitsheader, sichere statische Dateiauslieferung, abschließende Header je Antwort |
| `server-listener.ts` | Bun-Listener, Fehler-Finalisierung, WebSocket-Upgrade und Telefonhörer-Handler |
| `server-apis.ts` | Vorhandene API-Instanzen für Einstellungen, Agenten, Motoren, Status, Jobs, Pipelines, Routinen, Fäden, Erinnerungen und Schlüssel |
| `server-api-routes.ts` | Verteilung an diese APIs und die Gesprächs- und Sprachrouten in bisheriger Reihenfolge |
| `server-conversations.ts` | Nachrichtendekoration, gemeinsame Telegram-Liste, Gesprächstitel und Motor-Ausnahmen |
| `server-push.ts` | Push-Abos laden, Benachrichtiger, Push- und Anwesenheitsrouten |
| `server-call.ts` | Call-Manager, Gesprächsprüfung, Denkaufträge, offene Freigaben, Verlauf und Probenbegrenzer |
| `server-subscriptions.ts` | Choices, Goals, Telegram-Live, Meldungsimport, Topic- und Motoränderungen, automatische Titel sowie Abmeldungen und Meldungs-Flush |
| `server-lifecycle.ts` | Job-Berichte, Nachrichten von außen, Sichtbarkeit, Anzahl der Ereignisströme und geordnetes Beenden |

Der Einstieg legt Web-Hub und Telegram-Hub in derselben Reihenfolge wie
bisher an. Der Antwort-Hook liest den später gesetzten Benachrichtiger aus
einem kleinen Halter. Aktivität und Motor-Reset erreichen ihren Hub über
später aufgerufene Funktionen. Auch CLI-Schlüssel und tatsächlicher Port
bleiben veränderlich. Optionale Ports und Agenten werden an den bisherigen
Stellen frisch gelesen. Neue Promise-Fehlerhandler protokollieren nur den
Fehlernamen; Push bleibt nebenläufig zur Antwort und zur Meldungsablage.

Die fachlichen Routen verwenden weiterhin `ChatHub`, Topic-Manager und die
vorhandenen APIs:

| Modul | Verantwortung |
| --- | --- |
| `file-routes.ts` | Outbox-Downloads, Uploads und Anhangsdownloads mit interner Gesprächsprüfung |
| `route-http.ts` | Gemeinsame Fehlerklasse `BodyTooLarge`, begrenzte Body-Leser, Verwerfen des Bodys, JSON-/413-/405-Antworten, JSON-Objekte, Fehlernamen und Dekodieren von Pfadabschnitten |
| `ask.ts` | `POST /api/ask`: normaler Turn für Kurzbefehle und Siri, schnelle Antwort oder spätere Mitteilung, [Vertrag mit der App](ask.md) |
| `conversation-routes.ts` | Gesprächspfade, Web-Gespräche umbenennen und löschen, Verteilung an die anderen Gesprächsrouten |
| `conversation-list-routes.ts` | Gesprächsliste mit Motorabfragen, neue Web-Gespräche oder Topics |
| `conversation-message-routes.ts` | Nachrichten einschließlich Anhängen und Slash-Befehlen, Befehlsliste |
| `conversation-file-routes.ts` / `conversation-files.ts` | Gesprächsgebundene Dateiliste, geprüfte Ableitung, Entdoppelung, Filter und stabile Seiten |
| `conversation-action-routes.ts` | Ereignisstrom, Session-Reset, Goals und Choices |
| `topic-routes.ts` | Telegram-Aktivität und Rechte, Topic-Verlauf und Verwaltung |
| `conversation-route-types.ts` | Gemeinsame kleine Verträge für Hubs, Anfragen und Nachrichtendekoration |
| `speech-routes.ts` | Gesprächsprüfung für Sprache und Telefonhörer, Beschäftigt-Abfrage und Sprech-Upload |
| `tts-routes.ts` | Sprachausgabe mit Text- und Stimmenprüfung |
| `voice-routes.ts` | Sprachstatus, Aufnahme und Verwaltung eigener Stimmen samt Probe |
| `call-probe-routes.ts` | Modell- und Stimmprobe des Telefonhörers mit getrennten Grenzen und Abbruchsignalen |
| `voice-agent-routes.ts` | Session-API und Verwaltung der Sprachagenten |
| `voice-wizard-routes.ts` | Wizard-API und getrennter Rohdaten-Einstieg für Anhänge |

Die Typen `RequestAuth` und `RouteRequest` in `route-http.ts` beschreiben
geprüfte Anfragen mit fertig gelesenem Body. Anmeldung und Zugangskontrollen
laufen zentral in `server-request.ts`. Telefonhörer, Uploads, Sprech-GET/POST,
Stimmenaufnahme und Wizard-Anhang stehen mit ihren eigenen Grenzen vor dem
allgemeinen Body-Leser. Dahinter folgen Wizard, Admin und Session-API vor
dem übrigen API-Verteiler. Dort stehen Telegram-Ereignisse und Rechte vor
Einstellungen, Sprachstatus, Proben, TTS und Stimmen. Der Stimmen-Zweig
behält `keepOpen` und fällt bei `null` zum nächsten Pfad durch. Anhänge und
Choices stehen vor dem allgemeinen Gesprächspfad. Ohne Treffer liefert der
Verteiler `null` für die zentrale 404-Antwort. Methoden, Body-Grenzen,
Abbruchsignale und Timer-Aufräumen bleiben an den bisherigen Stellen.
`server-http.ts` ergänzt die abschließenden Header auch bei Fehlern und
bewahrt strengere CSP- und Frame-Header von Dateiantworten.

Der Server legt den gemeinsamen TTS-Zähler für Vorlesen und Klonprobe sowie
die laufenden Erkennungen für Status und Upload genau einmal an. Die
Sprechfabrik entsteht vor dem Call-Manager; ihre Gesprächsprüfung dient auch
Anruf und Denkauftrag. Die beiden Probenbegrenzer entstehen beim Call-Aufbau.
Die Sprach- und Call-Kerne bleiben unverändert.

Startfolge: Demo-Prüfung, UI-Version, Sessions und Demo-Token, Access-Prüfer,
Gesprächsspeicher, Web-Hub und API-Instanzen, Push-Abos, Telegram-Hub,
Call-Aufbau und Abos, Bun-Listener, tatsächlicher Port, Upload-Aufräumen,
zuletzt der CLI-Schlüssel. Schon vor einem gescheiterten Listener laufende
Abos sind bestehendes Verhalten. Beim Stoppen wird zuerst der Server als
beendet markiert und der CLI-Schlüssel widerrufen. Danach enden die Abos,
Uploads und Anrufe, gefolgt vom begrenzten Herunterfahren der Hubs. Auf
`server.stop(true)` wird höchstens zwei Sekunden gewartet, mit `unref` und
anschließendem Aufräumen des Zeitgebers. Job-Berichte warten weiterhin auf
`flush` des Web-Meldungsimports beziehungsweise des Telegram-Live-Feeds,
damit die Meldung vor der Antwort sichtbar wird.

`tests/web-function-length.test.ts` misst alle implementierten Funktionen
unter `src/web/` mit dem TypeScript-Syntaxbaum, einschließlich Fabriken,
IIFEs, eingebetteter Funktionen und Klassenmethoden; `public/vendor/` bleibt
ausgenommen. Vom Funktionskopf bis zum Ende zählen auch Leerzeilen,
Kommentare und eingebettete Funktionen. Vorangestelltes JSDoc zählt nicht.
Neue Funktionen haben höchstens 300 Zeilen. Der feste Erstbestand steht im
Test, die exakten aktuellen Ausnahmen in
`tests/fixtures/web-function-lengths.json`. Diese Liste darf nur sinken oder
Einträge verlieren und muss exakt zur Messung passen. Im PR wird sie zusätzlich
gegen die Fixture des Merge-Base mit dem Basis-Branch aus `GITHUB_BASE_REF`
geprüft: keine höheren Werte, neuen oder wieder eingetragenen Ausnahmen.
Der Workflow „Check“ lädt dafür die vollständige Git-Historie. Er übergibt den
PR-Kopf als `PR_HEAD_SHA`, weil der ausgecheckte CI-Merge-Commit bereits die
Basis enthält. Das Testprotokoll nennt den verwendeten Merge-Base mit SHA.
Die aktuelle Fixture wird vom Arbeitsstand gelesen, auch vor dem Commit;
der Test selbst greift nicht aufs Netz zu.

Eine unlesbare PR-Basis oder fehlende Historie lässt den Test scheitern.
Ohne `GITHUB_BASE_REF` (lokal, ZIP, Push auf `master`, Export-Prüfklon) wird
nur die zusätzliche Basisprüfung mit Begründung übersprungen. Fehlt die
Fixture im lesbaren Merge-Base, entfällt ebenfalls nur dieser Vergleich.
Der feste Erstbestand und der exakte Messabgleich bleiben immer verbindlich.
Ganze Klassen werden nicht gemessen: `ChatHub` und `CallSession` bleiben als
Klassen außerhalb der Grenze, ihre implementierten Methoden zählen einzeln.

### Ohne Bot ausprobieren (Entwicklung)

```bash
WEB_ENABLED=true WEB_PORT=3199 WEB_PASSWORD=dev-passwort-123 bun run web:dev
pkill -f scripts/web-dev.ts   # beenden
```

`web:dev` startet nur den Web-Server mit einer Attrappe statt Claude, ohne
Telegram. Sein Terminal-Schlüssel liegt in `data/web-dev/cli-token`, nie in
`data/cli-token` des Bots. `tybo` dagegen:

```bash
bun run tybo --dev   # Port 3199 (anders: TYBO_DEV_PORT), Schlüssel aus data/web-dev/cli-token
```

`--dev` liest weder die `.env` noch `data/cli-token` und merkt sich das
Gespräch in `~/.config/tybo/state-dev.json`, getrennt vom echten Stand. Wer an der WebUI baut: nie `src/bot.ts` starten (er würde mit demselben Telegram-Token pollen wie der laufende Bot), ausprobieren mit `bun run web:dev` auf Port 3199, vor jedem Pull Request `bun run check`.
