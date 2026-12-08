# Prüf-Server für die iPhone-App

Der Prüf-Server dient ausschließlich der App-Prüfung. Er bietet Anmeldung,
Gerätekopplung, Teilen und Fragen mit erfundenen Daten unter einer eigenen
öffentlichen Adresse. Kein Bot, keine KI, kein Telegram und keine Werkzeuge
laufen dort. Die [Entscheidung 0034](decisions/0034-pruef-server.md) begrenzt
die Ausnahme von Cloudflare Access auf diesen Einstieg. Der normale Betrieb
bleibt unverändert. Das ist keine Ankündigung einer Veröffentlichung im Store.

## Eigener Startweg und Grenzen

`scripts/web-review.ts` startet ausschließlich `startDemoServer` mit dem
expliziten Schalter `review: true`. Der Server liest diesen Schalter nie aus
der Umgebung; der Bot setzt ihn nie. `WEB_DEV_DEMO=review` ist kein Startweg.

- `WEB_HOST` muss `127.0.0.1` sein; Standardport ist 3199. Kein offener
  Listener im Internet oder Heimnetz. `WEB_PUBLIC_ORIGIN` muss genau eine
  öffentliche HTTPS-Adresse ohne Pfad, Zugangsdaten oder eigenen Port sein,
  etwa `https://review.example`. Keine Tailscale-Adresse und keine zusätzlichen
  Hosts über `WEB_ALLOWED_HOSTS`.
- Eigenes zufälliges `WEB_PASSWORD` mit mindestens 24 Zeichen, aus einem
  Passwortmanager. Auch Loopback braucht die Anmeldung. Es gibt weder eine
  automatische Demo-Sitzung noch einen Terminal-Schlüssel. Die Bremse sperrt
  nach zehn Fehlversuchen für 15 Minuten je Besucher-IP aus `CF-Connecting-IP`.
  Verteiltes Raten begrenzt sie nicht; dafür ist das lange Passwort nötig.
- Die Sperre prüft zuerst `process.env`, weil Bun `.env` automatisch laden
  kann: `TELEGRAM_*`, `SUPABASE_*`, `CONVEX_URL`, `*_API_KEY`, `*_TOKEN`,
  `*_SECRET` und `*_KEY` verhindern den Start. Die Ausnahme sind `WEB_*`;
  `WEB_DEV_DEMO`, `WEB_DEV_SPEECH`, `WEB_DEV_PUSH`, `WEB_PUSH_*` und
  `WEB_ACCESS_TEAM`/`WEB_ACCESS_AUD` werden dennoch abgelehnt.
  Da APNs aus bleibt, sind auch sämtliche `APNS_*` verboten.
- `.env` und **alle** `.env.*` im Arbeits- oder Projektordner verhindern
  den Start, auch leere Dateien, Links und `.env.example`. Die Sperre liest
  diese Dateien nicht. Zugangsdaten der echten Installation gehören niemals
  in diese Kopie. `--no-env-file` verhindert zusätzlich Buns automatisches Laden.
- Ablagen entstehen nur in einem frisch angelegten `tybo-web-demo-*` unter
  dem temporären Systemordner: Sitzungen, Geräte, Gespräche, Uploads und
  Inbox-Journal. Kein Projekt-`data/`, keine echte Konfiguration.
- Uploads sind je Prozess insgesamt auf 100 MiB und 1.000 Dateien begrenzt,
  über Browser und Inbox gemeinsam, auch bei parallelen Anfragen. Es gelten
  zusätzlich die bisherigen Grenzen je Datei, Nachricht und Gespräch. Auch
  gesendete oder später gelöschte Dateien zählen bis zum Neustart zum Budget.
  Erreichtes Budget ergibt 413 mit einem Hinweis auf den nächsten Neustart.
  Das ist eine Upload-Grenze, keine Quote für Textverläufe oder die ganze Platte.
- Logs nennen Betriebszustände und Anmeldeergebnisse, keine Passwörter,
  Tokens, Nachrichtentexte, Dateinamen oder Dateiinhalte. Proxy-Protokolle
  dürfen ebenfalls keine Bodies oder Zugangskopfzeilen aufnehmen.

## Betrieb vorbereiten

Tunnel, DNS, Serverkonto und Dienst richtet ausschließlich der Maintainer
ein. Der Bau liefert Skript, Unit und diese Anleitung; er greift nicht auf
fremde Konten zu. Einen eigenen Server ohne echte Daten verwenden, ohne
Bot-Konfiguration, Modellanmeldungen oder privaten Home-Ordner.

Eine frische Kopie unter `/opt/review-tybo` nur aus den benötigten Quellen
vorbereiten. Beispiel zum Erzeugen eines Quellarchivs aus einem übernommenen
Commit, ohne lokale oder unversionierte Daten:

```sh
git archive --format=tar --output=/tmp/review-tybo-source.tar HEAD \
  src/web src/brand.ts src/agents/names.ts src/agents/token-names.ts \
  src/lib/tag-protocol.ts scripts/web-review.ts package.json bun.lock patches \
  deploy/review-tybo
```

Dieses Archiv enthält weder `.env.example` noch Bot oder Betriebsablagen.
Auf dem eigenen Prüf-Server in den leeren Zielordner entpacken und dort mit
der Bun-Version aus der Projekt-CI `bun install --frozen-lockfile` ausführen.
Keine Dateien einer bestehenden Installation übernehmen. Der Dienst braucht
Leserechte auf Quellen und Abhängigkeiten, keine Schreibrechte im Projekt.

Die Vorlage [environment.example](../../deploy/review-tybo/environment.example)
als `/etc/review-tybo/environment` anlegen, Besitzer root, Rechte **0600**.
Hostname anpassen und ein eigenes Zufallspasswort eintragen, ohne es ins
Terminal oder in ein Log auszugeben. Diese Datei liegt außerhalb des
Arbeits- und Projektordners und heißt nicht `.env`.

Der eigentliche Aufruf, mit bereits gesetzten Variablen:

```sh
bun --no-env-file /opt/review-tybo/scripts/web-review.ts
```

Alternativ im vorbereiteten Projekt `bun run web:review`. Bei Erfolg steht
im Log „Prüf-Server bereit“, ohne Zugangsdaten. Eine Sicherheitsverletzung
endet vor der Demo mit Exit-Code 1. Nicht mit den Setup-Phasen oder `web:dev`
einrichten. Beim Start von Hand mit Strg+C beenden.

## Tunnel und Dienst

Der eigene Cloudflare Tunnel bekommt genau den Host aus `WEB_PUBLIC_ORIGIN`
und leitet an `http://127.0.0.1:3199` weiter; andere Hosts erhalten 404.
Für diesen Host keine Access-Anwendung oder E-Mail-Code-Regel verwenden.
Der normale tybo-Host behält seine Access-Regeln.

`cloudflared` muss im Host-Netz desselben Rechners laufen. Im Docker-Bridge-Netz
ist seine Peer-IP kein Loopback; der Server vertraut dann den CF-Kopfzeilen
nicht und lehnt den öffentlichen Host mit 421 ab. Host und
`CF-Connecting-IP` müssen beim Weiterleiten erhalten bleiben. Port 3199 wird
nicht öffentlich freigegeben.

Die [Beispiel-Unit](../../deploy/review-tybo/review-tybo.service) heißt
`review-tybo.service`, bewusst ohne Präfix `tybo-`, damit die normale
Dienstverwaltung und Deinstallation sie nicht erfassen. Bun-Pfad anpassen,
Unit nach `/etc/systemd/system/` übernehmen und vor dem Einschalten mit
`systemd-analyze verify /etc/systemd/system/review-tybo.service` prüfen.
Anschließend `systemctl daemon-reload` und
`systemctl enable --now review-tybo.service`. Diese Schritte betreffen nur
den eigenen Prüf-Server, nie eine laufende Bot-Installation.

Die Unit nutzt einen dynamischen Dienstbenutzer, schützt Projekt und
Home-Ordner vor Schreiben bzw. Zugriff und stellt ein privates Temp-Verzeichnis
bereit. `PrivateTmp=yes` räumt es beim Dienstende auf, auch wenn der Prozess
seinen eigenen Aufräumcode nicht mehr erreicht.
[systemd.exec](https://www.freedesktop.org/software/systemd/man/latest/systemd.exec.html#PrivateTmp=)
beschreibt diese Trennung und `EnvironmentFile`.

`Restart=always` startet nach einem Prozessende neu; `RuntimeMaxSec=1d`
erzwingt spätestens nach 24 Stunden einen frischen Bestand. Ein bewusstes
`systemctl stop review-tybo.service` bleibt gestoppt. Der tägliche Neustart
ist relativ zum letzten Start, keine feste Uhrzeit, und unterbricht laufende
Prüfungen. Diese Wirkung folgt aus
[systemd.service](https://www.freedesktop.org/software/systemd/man/latest/systemd.service.html#RuntimeMaxSec=).
Nach jedem Start den Zugang über die öffentliche Adresse prüfen. Außerhalb
von systemd können nach SIGKILL verwaiste Temp-Ordner liegen bleiben; ein
Folgestart liest sie nie. Sie sind durch den Betreiber zu entfernen, wenn
kein Prüfprozess sie mehr nutzt.

## Was Prüfer sehen

Die WebUI bleibt deutsch. Der Startbestand enthält „Demo: Deutsch“,
„Demo: English“, einen Direktchat mit Hinweisen in beiden Sprachen und ein
leeres General-Gespräch. Alle neuen Fragen erhalten feste Demo-Antworten.
Mit `[en]` irgendwo in der Frage kommt die englische Fassung. Es gibt keine
Sprachumschaltung der Oberfläche und keine echten Motoranzeigen. Technische
Demo-Einstellungen, Schlüssel, Jobs und Routinen sind nicht verfügbar.
Neue Gespräche bleiben ebenfalls Attrappen. Aufnahmen werden nicht wirklich
transkribiert; der vorhandene Demo-Erkenner liefert immer „Was steht heute an?“.

Die vorhandenen Routen bleiben erhalten:

| Aktion | Ergebnis im Prüf-Server |
|---|---|
| Passwort-Login und Koppeln | Cookie und Gerätetoken, nur in der temporären Ablage |
| Teilen mit `POST /api/inbox` | Text/Datei im Demo-Verlauf, `fileOnly=true` ohne Antwort; Wiederholung mit demselben Idempotenzschlüssel erzeugt keinen zweiten Eintrag |
| Frage mit `POST /api/ask` | Normalerweise sofort `status: fertig`, kurze feste Antwort und Vorlesetext |
| Frage mit `[slow]` | Nach 20 Sekunden `status: läuft`, etwa eine Sekunde später Antwort im Verlauf |
| `POST /api/push/apns` mit gültigem Gerätetoken | 503: Mitteilungen nicht eingerichtet; kein Versand an Apple |
| `GET /api/demo/apns` angemeldet | 404; der lokale Demo-Mitschnitt wird nicht angeboten |

APNs und Web Push sind abgeschaltet. Ein eigenes echtes APNs-Schlüsselpaar
und eine `.p8`-Datei werden in dieser Fassung nicht unterstützt. Die App muss
503 bei der Anmeldung für Mitteilungen vertragen und den Rest weiter anbieten.
Nach „läuft“ kommt keine Mitteilung: das Zielgespräch öffnen und dort die
fertige Antwort ansehen.

Nach **jedem Neustart** sind die Ausgangsdaten wieder da und alle früheren
Nachrichten, Dateien, Cookies und Gerätetoken ungültig bzw. verschwunden.
Die App muss nach 401 die erneute Anmeldung und Kopplung ermöglichen.
Alle Prüfer teilen denselben Demo-Bestand: ausschließlich erfundene Eingaben,
keine persönlichen Daten verwenden. Adresse und Passwort werden Apple getrennt
in den Einreichungshinweisen mitgeteilt, niemals in diesem Dokument.

### Hinweise für die Einreichung auf Englisch

This review backend contains fictional sample data only. Sign in using the
separately supplied password, then pair the app. The interface is in German;
open “Demo: English” for English instructions. Add `[en]` to a question for a
fixed English demo reply. There is no AI, Telegram connection or tool execution.
Shared text and files appear in the selected demo conversation. Audio uses a
fixed demonstration transcript rather than speech recognition.

Add `[slow]` to test a long-running question. After 20 seconds the request
returns “läuft” (running); open its conversation to see the completed reply
about a second later. Push notifications are disabled on this backend;
APNs registration returns HTTP 503. This does not prevent pairing, sharing
or asking questions.

The server resets at least every 24 hours, including conversations, uploads,
sessions and paired devices. If the app receives HTTP 401, sign in and pair
again. Please use fictional inputs only; reviewers share this demo instance.
