# Zugang von unterwegs

Entscheidungen 0014 und 0022. Die WebUI läuft auf dem Rechner, auf dem tybo
läuft. Im Heimnetz erreicht man sie über `http://<IP des Rechners>:3100`. Für
das Handy unterwegs und für die App auf dem Handy (Installieren,
Benachrichtigungen, Teilen, siehe [../handy-app.md](../handy-app.md)) braucht
sie zusätzlich eine **HTTPS-Adresse**: Browser erlauben Installation und
Benachrichtigungen nur in einem sicheren Kontext, nicht über
`http://<LAN-IP>`.

Eingerichtet wird der Zugang mit dem Assistenten:

```bash
tybo setup zugang
```

(im Browser: `tybo setup --web`, Schritt „Zugang vom Handy“). Er fragt nach
einem von drei Wegen und installiert nichts. Die Felder und Texte des Schritts
beschreibt [../einrichtung.md](../einrichtung.md), Abschnitt „9. Zugang vom
Handy“.

| Weg | Adresse | Vor der WebUI | Für wen |
|---|---|---|---|
| **Tailscale** (empfohlen) | `https://<gerät>.<tailnet>.ts.net` | nur Geräte im eigenen Tailnet | alle; kostenlos, keine eigene Domain nötig |
| **Cloudflare Tunnel** | eigene Domain, z. B. `https://tybo.example.org` | Cloudflare Access mit Einmal-Code | wer schon eine Domain bei Cloudflare hat |
| **Nur auf diesem Rechner** | keine | nichts | wer die App auf dem Handy nicht braucht |

Auf allen Wegen bleibt das **WebUI-Passwort** Pflicht, und es gibt von
unterwegs **keine lokalen Sonderrechte**: kein Terminal-Schlüssel
(`data/cli-token`), keine Demo-Anmeldung, kein Einrichtungsmodus. Schlüssel
(Seite „Schlüssel“) sind von unterwegs nur lesbar, ändern geht nur am Rechner
bzw. im Heimnetz.

## Direktzugang auf einem Rechner mit öffentlicher Adresse

„Heimnetz“ im Schritt `tybo setup webui` bedeutet `WEB_HOST=0.0.0.0`, also
alle IPv4-Adressen des Rechners. Hat eine Schnittstelle eine öffentliche
Adresse, kann die WebUI damit auch aus dem Internet erreichbar sein, ohne
HTTPS und nur durch das Passwort geschützt. Der Assistent warnt und verlangt
vor jedem Speichern eine ausdrückliche Bestätigung: im Terminal „Trotzdem?
[j/N]“ (Enter ist Nein), im Browser ein zunächst leeres Kästchen. Auch ein
gespeicherter Host und die Wiederaktivierung zählen; die Zustimmung bleibt
nur für diesen Speichervorgang gültig. Bei nicht lesbaren Adressen wird
„Heimnetz“ nicht gespeichert.

`tybo pruefen` meldet diese Kombination bei eingeschalteter WebUI als Warnung
**Direktzugang**, ebenso nicht prüfbare Adressen. Private Adressen, Loopback,
Link-Local und Tailscale lösen sie nicht aus. Warnungen allein ergeben
Exit-Code 0. Eine öffentliche Adresse beweist keinen offenen Zugang durch
eine Firewall. Auch bei ausschließlich öffentlichem IPv6 wird vorsichtig
gewarnt, obwohl `0.0.0.0` nur IPv4 bindet. tybo richtet keine Firewall ein.

Für **Tailscale Serve** und **Cloudflare Tunnel mit Access** auf demselben
Rechner genügt `WEB_HOST=127.0.0.1`: im Schritt `webui` „Nur dieser Rechner“
wählen. Ein Tunnel oder Tailscale allein schließt einen weiterhin offenen
Direktzugang nicht. Auch die Host-Prüfung der WebUI ersetzt keine
Netzabschottung, denn eigene öffentliche Schnittstellenadressen sind dort
erlaubt. Geänderte Werte gelten nach dem Neustart von tybo.

## Eigener Reverse-Proxy: nicht unterstützt

Ein eigener Reverse-Proxy wie nginx, Caddy oder Traefik vor der WebUI wird
**nicht unterstützt**, auch nicht mit HTTPS und WebSocket-Weiterleitung.
Für Zugang von unterwegs gibt es **Tailscale Serve** im eigenen Tailnet oder
einen **Cloudflare Tunnel mit Cloudflare Access**. Beide Wege richtet
`tybo setup zugang` ein; auf demselben Rechner genügt dafür
`WEB_HOST=127.0.0.1`, wie im Abschnitt zum Direktzugang beschrieben.

Ohne erkannten Fernzugang gelten die Prüfungen für den direkten Zugang:

- **Host-Prüfung:** Der Host muss erlaubt sein und den Port der WebUI tragen
  (Standard 3100). Eine Domain ohne Port zählt als Port 80 und führt zu
  `421 Misdirected Request`. Die Domain in `WEB_ALLOWED_HOSTS` einzutragen
  hebt die Port-Prüfung nicht auf.
- **Origin-Prüfung:** Schreibende Browser-Anfragen, auch die Anmeldung, und
  der WebSocket des Telefonhörers brauchen einen passenden `http://`-Origin.
  Ein `https://`-Origin wird mit `403 Fremder Origin` abgelehnt, selbst wenn
  Name und Port passen.
- **Eigene Domain:** `WEB_PUBLIC_ORIGIN` mit einer eigenen Domain statt einer
  Tailnet-Adresse gilt als Cloudflare, nicht als allgemeine Proxy-Freigabe.
  Die Erkennung verlangt eine Loopback-Verbindung mit `CF-Connecting-IP`,
  danach muss ein gültiger Cloudflare-Access-Nachweis vorliegen. Allein die
  Domain einzutragen macht einen eigenen Proxy nicht nutzbar.

**Host und Origin nicht im Proxy umschreiben, um diese Prüfungen zu umgehen.**
Auch Weiterleitungs-Kopfzeilen nicht entfernen: Lokale Sonderrechte sind nur
für eine Loopback-Verbindung ohne erkannte Weiterleitungs-Kopfzeilen gedacht
(`X-Forwarded-*`, `Forwarded`, Cloudflare oder Tailscale).

Das kann schon ohne eigene Umschreibregeln schiefgehen: nginx ersetzt bei
`proxy_pass` den Host standardmäßig durch das Ziel und ergänzt selbst keine
`X-Forwarded-*`-Kopfzeilen ([nginx-Dokumentation](https://nginx.org/en/docs/http/ngx_http_proxy_module.html#proxy_set_header)).
Geht die Verbindung an `127.0.0.1:3100` und fehlen andere
Weiterleitungs-Kopfzeilen, gelten bereits lesende Anfragen als lokal.
Caddy lässt bei einem HTTP-Ziel den Host standardmäßig stehen
([Caddy-Dokumentation](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy#defaults));
eine öffentliche Domain ohne WebUI-Port scheitert dann an der Host-Prüfung.

Folgen der falschen Einstufung als lokal: Ein gültiger Terminal-Schlüssel
wird auch für weitergeleitete Besucher akzeptiert, eine Demo-Anmeldung ist
bei laufendem Demomodus möglich, und die Login-Bremse zählt alle Besucher
dieser Weiterleitung als `127.0.0.1`. Bei erfolgreicher Anmeldung setzt die
WebUI das Cookie ohne `Secure`, und die Sperre für Schlüsseländerungen von
unterwegs greift nicht; `WEB_ALLOW_KEY_EDIT` bleibt dafür Voraussetzung.
Das WebUI-Passwort wird dadurch nicht abgeschaltet. Die Warnung betrifft die
fälschlich gewährten lokalen Sonderrechte, keinen allgemein passwortlosen
Zugang.

**Telefonhörer (WebSocket):** Der Telefonhörer spricht über einen WebSocket
unter `/api/call` (Entscheidung 0024). Auf allen Wegen gelten dafür dieselben
Prüfungen wie für jede Anfrage: Host, bei Cloudflare der Access-Nachweis, die
Anmeldung und ausdrücklich der Origin. Über **Tailscale** (`tailscale serve`)
und über **Cloudflare Tunnel** gehen WebSocket-Verbindungen ohne weitere
Einstellung durch; tybo sendet alle 25 Sekunden ein Ping, damit der Tunnel
die Verbindung nicht als untätig schließt. Das Mikrofon gibt der Browser nur
über HTTPS oder `localhost` frei, deshalb geht der Telefonhörer vom Handy nur
über einen dieser Wege.

## Weg 1: Tailscale

Tailscale verbindet eigene Geräte zu einem privaten Netz (Tailnet). Das Handy
erreicht den Rechner dann unter einer festen HTTPS-Adresse mit gültigem
Zertifikat. Über diesen Weg kommt niemand außerhalb des Tailnets an die
WebUI; einen zusätzlichen Direktzugang schließt `WEB_HOST=127.0.0.1`.

### Vorher selbst erledigen

1. Tailscale auf dem Rechner installieren und anmelden: macOS aus dem Mac App
   Store oder von [tailscale.com/download](https://tailscale.com/download),
   Linux mit `curl -fsSL https://tailscale.com/install.sh | sh`, dann
   `sudo tailscale up`.
2. Die Tailscale-App auf dem Handy installieren (App Store, Google Play) und
   mit demselben Konto anmelden.
3. In der Admin-Konsole unter [DNS](https://login.tailscale.com/admin/dns)
   **MagicDNS** und **HTTPS Certificates** einschalten.
4. Nur Linux: Serve braucht Administratorrechte. Einmalig
   `sudo tailscale set --operator=$USER`, dann geht es ohne `sudo`.

### Was der Assistent tut

- prüft mit `tailscale status --json`, ob Tailscale installiert, angemeldet
  und MagicDNS samt HTTPS-Zertifikaten eingeschaltet ist; fehlt etwas, kommt
  eine Anleitung wie oben statt eines Fehlers, und nichts wird geändert
- sieht mit `tailscale serve status --json` nach, ob Port 443 in Tailscale
  frei ist; ist er für etwas anderes belegt oder Tailscale Funnel an (dann
  wäre die WebUI öffentlich im Internet), bricht er ab und ändert nichts
- richtet die Weiterleitung ein:
  `tailscale serve --bg --https=443 http://127.0.0.1:<WEB_PORT>`
  ([Tailscale-Doku zu serve](https://tailscale.com/docs/reference/tailscale-cli/serve));
  die Weiterleitung bleibt über Neustarts bestehen
- schreibt die Adresse `https://<gerät>.<tailnet>.ts.net` (aus `Self.DNSName`
  in `tailscale status --json`) als `WEB_PUBLIC_ORIGIN` in die `.env`
- testet über HTTPS (siehe „Test“ unten)

Abschalten: `tailscale serve --https=443 off` und `WEB_PUBLIC_ORIGIN` aus der
`.env` nehmen.

### Woran die WebUI Anfragen über Tailscale erkennt

`tailscale serve` verbindet sich wie cloudflared von 127.0.0.1. Solche
Anfragen dürfen nicht als lokal gelten. Die WebUI erkennt sie an den
Kopfzeilen, die Tailscale setzt (`X-Forwarded-For`, `X-Forwarded-Host`,
`X-Forwarded-Proto`, bei Geräten mit Nutzer auch `Tailscale-User-Login` und
Verwandte) und, weil die Identitäts-Kopfzeilen bei getaggten Geräten fehlen,
zusätzlich am Host: Ein Host gleich dem aus `WEB_PUBLIC_ORIGIN` kommt immer
von unterwegs. Es gibt keine pauschale Freigabe für `*.ts.net`: nur genau die
eingerichtete Adresse.

Über Tailscale gilt:

- Host genau der aus `WEB_PUBLIC_ORIGIN`, bei schreibenden Anfragen Origin
  genau `WEB_PUBLIC_ORIGIN`, sonst 421 bzw. 403
- Anmeldung mit dem WebUI-Passwort, Cookie mit `Secure`
- Login-Bremse pro Tailnet-Adresse des Besuchers, getrennt vom lokalen Zugang
- im Log `Login von <IP> (Tailscale)`

Eine Weiterleitung gilt auch ohne `WEB_PUBLIC_ORIGIN` nie als lokal; ihr Host
passt dann nicht und sie wird mit 421 abgelehnt.

## Weg 2: Cloudflare Tunnel mit eigener Domain

Für wen schon eine Domain bei Cloudflare hat und einen Tunnel betreibt (oder
einrichten will). Die WebUI ist dann unter einer eigenen Adresse im Internet
erreichbar, davor liegen zwei Schlösser:

1. **Cloudflare Access**: Wer die Adresse öffnet, meldet sich zuerst bei
   Cloudflare mit einem Einmal-Code per E-Mail an. Erst dann reicht Cloudflare
   die Anfrage an den Tunnel weiter, mit einem signierten Nachweis in der
   Kopfzeile `Cf-Access-Jwt-Assertion`.
2. **WebUI-Passwort**: dahinter wie im Heimnetz.

Die WebUI prüft den Access-Nachweis selbst. Fehlt er oder stimmt etwas nicht
(Signatur, Anwendung, Aussteller, Ablauf), antwortet sie mit 403. Eine falsch
eingestellte Access-Regel öffnet also nicht alles.

In den Beispielen steht `tybo.example.org` für die eigene Domain.

### 1. Tunnel-Eintrag

In der Konfiguration des Tunnels (Zero Trust → Networks → Tunnels → Tunnel
des Rechners → Public Hostname, oder `ingress` in der `config.yml` von
cloudflared) einen Eintrag ergänzen:

| Feld | Wert |
|---|---|
| Hostname | `tybo.example.org` |
| Service | `http://localhost:3100` |

Der Port muss zu `WEB_PORT` passen (Standard 3100). Die WebUI kann auf
`127.0.0.1` bleiben (`WEB_HOST` nicht ändern), cloudflared läuft auf
demselben Rechner. Keine „HTTP Host Header“-Umschreibung einstellen: Die
WebUI erwartet den Host der eigenen Domain.

### 2. Access-Anwendung

Zero Trust → Access → Applications → Add an application → **Self-hosted**:

- Application domain: `tybo.example.org`
- Session duration: für die App auf dem Handy eher **30 Tage** als
  24 Stunden, sonst fragt Cloudflare jeden Tag nach einem neuen Code
- Login-Methode: **One-time PIN** (Einmal-Code per E-Mail). Falls sie fehlt:
  Zero Trust → Settings → Authentication → Login methods → One-time PIN
- Policy: Action **Allow**, Include → **Emails** → die eigene E-Mail-Adresse

### 3. Team und AUD finden

- **Team-Name**: Zero Trust → Settings → Custom Pages, Feld „Team domain“,
  z. B. `meinteam.cloudflareaccess.com`. Der Team-Name ist der erste Teil,
  hier `meinteam`.
- **AUD** (Application Audience Tag): Zero Trust → Access → Applications →
  die Anwendung → Configure → Overview → „Application Audience (AUD) Tag“,
  eine lange Zeichenkette aus Ziffern und Buchstaben a bis f.

### 4. Die vier Einstellungen in der .env

`tybo setup zugang`, Weg Cloudflare, fragt Domain, Team und AUD ab, prüft sie
und schreibt:

| Variable | Beispiel | Bedeutung |
|---|---|---|
| `WEB_PUBLIC_ORIGIN` | `https://tybo.example.org` | öffentliche Adresse, genau so, ohne Pfad und Port |
| `WEB_ACCESS_TEAM` | `meinteam` | Team-Name aus Schritt 3; die ganze Adresse `meinteam.cloudflareaccess.com` geht auch |
| `WEB_ACCESS_AUD` | `4714c1…` | AUD aus Schritt 3 |
| `WEB_PORT` | `3100` | muss zum Service im Tunnel-Eintrag passen |

`WEB_ENABLED=true` und `WEB_PASSWORD` sind wie immer Voraussetzung.

`WEB_ACCESS_TEAM` und `WEB_ACCESS_AUD` gehören zusammen: Steht nur eins in
der .env oder ist eins ungültig, startet die WebUI nicht und das Log nennt den
Grund. Steht `WEB_PUBLIC_ORIGIN` mit einer eigenen Domain ohne die beiden in
der .env, lehnt die WebUI jede getunnelte Anfrage ab (sicherer Ausfall), im
Heimnetz geht alles wie bisher. Eine `ts.net`-Adresse mit Access-Werten gilt
ebenfalls als Cloudflare: Anfragen ohne Access-Nachweis werden abgelehnt.

### Woran die WebUI getunnelte Anfragen erkennt

cloudflared verbindet sich von 127.0.0.1 und setzt die Kopfzeile
`CF-Connecting-IP` mit der Adresse des Besuchers. Ist `WEB_PUBLIC_ORIGIN`
gesetzt, gilt jede solche Anfrage als getunnelt. Dann gilt:

- Host genau der aus `WEB_PUBLIC_ORIGIN`, bei schreibenden Browser-Anfragen Origin
  genau `WEB_PUBLIC_ORIGIN`, sonst 421 bzw. 403
- gültiger Access-Nachweis, sonst 403 „Zugang von unterwegs nur mit gültiger
  Cloudflare-Access-Anmeldung“, und zwar vor Anmeldung, Seiten, Dateien,
  Uploads und Live-Verbindungen; zusätzliche Tailscale-Kopfzeilen ändern
  daran nichts
- Login-Bremse pro Besucher-IP, Cookie mit `Secure`

### Schlüssel von Cloudflare

Die WebUI holt die öffentlichen Schlüssel von
`https://<team>.cloudflareaccess.com/cdn-cgi/access/certs` und behält sie eine
Stunde. Taucht ein neuer Schlüssel auf (Cloudflare wechselt sie regelmäßig),
lädt sie neu, höchstens einmal pro Minute. Ist Cloudflare nicht erreichbar,
gelten die bekannten Schlüssel noch bis zu einem Tag; ohne Schlüssel wird
abgelehnt.

Im Log stehen nur Ergebnis und Grund (`Access ok für …`,
`Access abgelehnt für …: abgelaufen`), nie der Nachweis selbst. Gleiche
Meldungen erscheinen höchstens einmal pro Minute.

### Aufrufe der iPhone-App

Die nativen Teile der iPhone-App nutzen **Weg A** (Issue #635): Nach der
Anmeldung im WebView übernimmt die App dessen `CF_Authorization`-Cookie für
die öffentliche WebUI-Domain. Gemeint ist das Anwendungscookie, nicht das
gleichnamige Cookie auf `<team>.cloudflareaccess.com`. Die App liest es über
`WKHTTPCookieStore`, auch wenn das `HttpOnly`-Flag gesetzt ist; JavaScript
muss es nicht lesen können. Cloudflare beschreibt die beiden Cookies und
das einstellbare Flag in der
[Cookie-Dokumentation](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/).

Native Aufrufe senden an die öffentliche HTTPS-Adresse aus `WEB_PUBLIC_ORIGIN`
diese Kopfzeilen (die Werte sind Platzhalter):

```http
Cookie: CF_Authorization=<Access-Nachweis aus dem WebView>
Authorization: Bearer tybo_dev_…
```

Das Gerätetoken stammt aus der [Kopplung mit der WebUI](geraetetokens.md).
Ein `tybo_web`-Cookie und ein Browser-`Origin` sind dabei nicht nötig, auch
nicht für `POST /api/conversations` oder das Senden einer Nachricht.
Cloudflare prüft das Cookie und reicht den Nachweis als
`Cf-Access-Jwt-Assertion` an die WebUI weiter
([Cloudflare zur Prüfung am Server](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/)).
Die WebUI prüft Host und Access weiterhin vor dem Gerätetoken. Ohne gültigen
Access-Nachweis bleibt der Zugang gesperrt, auch mit gültigem Gerätetoken;
die Gerätenutzung und der Zähler falscher Geräte-Bearer bleiben unberührt.
Die Rechte des Geräts richten sich nach dem [Gerätetoken-Vertrag](geraetetokens.md#geltung-und-grenzen).

**Wenn Access abläuft:** In der Praxis antwortet Cloudflare selbst mit
`302` und `Location` auf `https://<team>.cloudflareaccess.com/…`. Die WebUI
sieht diese Anfrage nicht. `URLSession` folgt Weiterleitungen standardmäßig
und bekäme dann eine HTML-Anmeldeseite mit `200` statt der erwarteten
API-Antwort. Die App muss Weiterleitungen abschalten oder den Zielhost
erkennen und die Anmeldung im WebView öffnen. Für normale und flüchtige
Sitzungen lässt sich die Weiterleitung im
[URLSession-Delegate](https://developer.apple.com/documentation/foundation/urlsessiontaskdelegate/urlsession%28_%3Atask%3Awillperformhttpredirection%3Anewrequest%3Acompletionhandler%3A%29)
mit `nil` ablehnen. Hintergrund-Sitzungen folgen laut Apple immer;
dort muss die App den Zielhost der Antwort prüfen. Ein `200` allein ist
kein Nachweis einer erfolgreichen API-Anfrage.

Erreicht ein ungültiger Nachweis doch die WebUI, etwa bei abweichender Uhr
oder falscher Access-Policy, ist deren Antwort nur der seltene Rückfall:
`/api` und `/api/…` liefern weiterhin `403` und denselben `error`-Text,
zusätzlich `reason` aus dem Typ `AccessReason` in `src/web/access.ts`.
Seiten liefern weiter reinen Text; die Sicherheits-Kopfzeilen bleiben
erhalten. Die App unterscheidet die Gründe so:

| `reason` | Reaktion der App |
| --- | --- |
| `fehlt`, `abgelaufen`, `noch-nicht-gueltig` | „App öffnen und neu anmelden“ zeigen und die Access-Anmeldung im WebView erneuern. |
| `schluesselabruf` | Vorübergehender Fehler: später erneut versuchen. Keine neue Anmeldung verlangen. |
| `nicht-eingerichtet`, `aud`, `iss`, `signatur`, `schluessel-unbekannt`, `format`, `algorithmus`, `zeitangaben` | Fehler in der Einrichtung: Access-Konfiguration prüfen lassen. Keine Schleife aus Neuanmeldungen auslösen. |

Nur die drei genannten Gründe verlangen eine neue Access-Anmeldung. Andere
`403`-Antworten, etwa wegen fehlender Geräte-Rechte, sind kein solcher Anlass.
Bei gültigem Access-Nachweis und widerrufenem Gerätetoken kommt `401`;
dann ist eine neue Kopplung nötig. `reason` enthält nur den festen
Fehlerschlüssel, keine Tokens, Tokenbestandteile oder Zugangsdaten. Das ist
auch über den nur durch die Cloudflare-Kante erreichbaren Tunnel vertretbar.

Für die Sitzungsdauer gilt die Empfehlung unter
[2. Access-Anwendung](#2-access-anwendung). Läuft die Access-Sitzung ab,
muss die App den WebView öffnen und dessen erneuerten Nachweis übernehmen;
das Gerätetoken bleibt dabei gültig. **Weg B mit einem Service-Token ist
bewusst nicht gebaut.** Die Access-Prüfung wird nicht gelockert, Tailscale
bleibt unverändert.

## Weg 3: Nur auf diesem Rechner

Richtet nichts ein und ändert die `.env` nicht. Die WebUI behält ihre bisherige
Bindung; auch ein Direktzugang über `WEB_HOST=0.0.0.0` bleibt bestehen.
Für eine Beschränkung auf diesen Rechner im Schritt `webui` „Nur dieser
Rechner“ wählen. Ein schon eingerichteter Zugang von unterwegs bleibt,
wie er ist. Ohne HTTPS gehen die App auf dem Handy und Benachrichtigungen nicht.

## Einrichtungsmodus

Der Einrichtungsmodus (`tybo setup --web`) gilt nur auf diesem Rechner. Er
lehnt jede Anfrage mit Kopfzeilen einer Weiterleitung (Cloudflare, Tailscale,
`X-Forwarded-*`) ab, auch ohne `WEB_PUBLIC_ORIGIN`.

## Wiederholen und Wechseln

`tybo setup zugang` lässt sich jederzeit erneut aufrufen. Der eingerichtete
Weg ist vorausgewählt. Ein anderer Weg ersetzt die Werte in der `.env` nur
nach der Rückfrage „Vorhandenen Zugang ersetzen“; Nein ändert nichts. Den
Tunnel und die Tailscale-Weiterleitung selbst fasst der Assistent dabei nicht
an, der Hinweis am Ende nennt den Befehl zum Abschalten.

## Neustart und Test

Die neuen Werte gelten erst nach einem Neustart von tybo: in der WebUI unter
Einstellungen → Status „Neustart anfordern“, oder aus einem Gespräch mit tybo
`bun run restart:request "Zugang von unterwegs"`.

Solange tybo noch nicht mit den neuen Werten läuft (bei der ersten
Einrichtung oder im Browser-Assistenten, der den Port der WebUI selbst
belegt), meldet der Test „ausstehend“ statt eines Fehlers. Nachholen mit
`tybo setup zugang`, in der Gesamtprüfung (`tybo setup pruefung`) oder von
Hand, mit mobilen Daten oder von einem Gerät im Tailnet:

```bash
# Tailscale
curl -s https://<gerät>.<tailnet>.ts.net/manifest.webmanifest
# erwartet: eine Antwort mit "name":"tybo" und "display":"standalone"

# Cloudflare, ohne Access-Anmeldung
curl -sI https://tybo.example.org/manifest.webmanifest
# erwartet: Status 302, location auf <team>.cloudflareaccess.com;
# die WebUI sieht die Anfrage nie
```

Irgendeine Antwort reicht nicht: Beim Tailscale-Weg muss es das Manifest von
tybo sein, beim Cloudflare-Weg die Weiterleitung zur Anmeldung des eigenen
Teams.

Danach am Handy:

1. Die Adresse öffnen. Bei Cloudflare kommt erst die Anmeldung mit
   E-Mail-Code, bei Tailscale direkt die Login-Seite der WebUI.
2. Nach dem Passwort der Chat.
3. Einstellungen → Schlüssel: keine Knöpfe, Hinweis „Schlüssel ändern geht
   nur im Heimnetz“.
4. Im Log beim Start keine Zeile
   `WEB_PUBLIC_ORIGIN ist gesetzt, Cloudflare Access aber nicht`; bei
   Tailscale steht dort
   `Zugang von unterwegs über Tailscale (WEB_PUBLIC_ORIGIN), Anmeldung mit dem WebUI-Passwort`.
