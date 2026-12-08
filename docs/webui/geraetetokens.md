# Gerätetokens: Vertrag mit nativen Apps

Stand: Issue #634, [Entscheidung 0033](decisions/0033-geraetetokens.md).
Ein Gerätetoken meldet native App-Teile ohne `tybo_web`-Cookie an. Es hat kein
Ablaufdatum. Die WebUI selbst verwendet weiterhin ihr Cookie `tybo_web`.

## Koppeln, aufbewahren, nutzen

1. Über die angemeldete Cookie-Sitzung `POST /api/devices` mit JSON
   `{ "name": "Meine App" }` und passendem `Origin` aufrufen.
2. Die Antwort `201` hat genau `{ id, token, name, createdAt }`. Das Token
   steht **nur in dieser Antwort**. Kennung und Token sicher im Schlüsselbund
   aufbewahren; ohne gespeichertes Token muss erneut gekoppelt werden.
3. Native Anfragen senden `Authorization: Bearer <Gerätetoken>` ohne `tybo_web`-Cookie.
   Keine Zugangsdaten in URL, Query-Parametern oder Logs ablegen.
4. Bei `401` ist das Token ungültig oder widerrufen. Nicht endlos erneut
   versuchen; bei `429` die Wartezeit aus `Retry-After` beachten.

Das Token hat das Präfix `tybo_dev_` und genau 43 base64url-Zeichen aus
32 Zufallsbytes ohne Padding. Die Kennung ist eine unabhängig erzeugte
UUID. Namen müssen nach Bereinigung 1 bis 40 Unicode-Zeichen lang sein.
Steuer- und Formatzeichen sind verboten; äußere Leerzeichen verschwinden,
aufeinanderfolgende Leerzeichen werden zusammengefasst. Es gibt höchstens
20 gekoppelte Apps; die 21. wird mit `409` und einer Erklärung abgelehnt.

## Routen und Rechte

Alle Antworten sind JSON. Ungültige Eingaben liefern `400`, eine nicht
unterstützte Methode `405` mit `Allow`. Ohne Anmeldung gilt `401`.
Mit gültiger Anmeldung, aber ohne das nötige Recht, gilt `403`.

| Route | Cookie, auch lokale Demo | Gerätetoken | Lokaler Terminal-Schlüssel |
| --- | --- | --- | --- |
| `POST /api/devices` mit `{ name }` | `201`, Token einmal ausgeben | `403` | `403` |
| `GET /api/devices` | `200`, `{ devices: [{ id, name, createdAt, lastUsedAt }] }` | `403` | `403` |
| `DELETE /api/devices/<id>` | Beliebige App widerrufen | Nur eigene Kennung | `403` |
| `GET /api/me` | `200`, `{ authenticated: true }` | Ebenso | Ebenso, nur Loopback |
| `POST /api/logout` | Diese Browser-Sitzung abmelden | `403`, Hinweis auf eigenen Widerruf | Bestehendes Verhalten |
| `POST /api/logout-all` | Andere Browser und alle Apps abmelden | `403` | Alle Browser und Apps abmelden |
| `POST/DELETE /api/push/apns` | `403` | Nur eigene APNs-Anmeldung | `403` |
| `POST /api/ask` | Normaler Turn, Cookie mit passendem Origin | Ebenso, ohne Origin erlaubt | Ebenso, nur Loopback |

Kurzbefehle erhalten über `/api/ask` eine schnelle Antwort mit Vorlesetext
oder „läuft“ für die spätere Mitteilung. Ziel, Zeitgrenze, Fehler und
unterdrückte Telegram-Spiegelung stehen im [Kurzbefehls-Vertrag](ask.md).

`DELETE` antwortet bei Erfolg mit `200` und `{ ok: true }`, bei unbekannter
Kennung mit `404`. Ein Gerät bekommt für eine fremde Kennung stets `403`.
Nach eigenem Widerruf ist es nicht mehr angemeldet, auch nicht für eine
Wiederholung des Widerrufs. Die Liste enthält weder Token noch Prüfwert.
Zeitpunkte sind ISO-8601 in UTC, `lastUsedAt` ist bis zur ersten Nutzung
`null`. GET zeigt die letzte Nutzung aus dem Speicher sofort an; auf die
Platte wird sie je Gerät höchstens einmal pro Minute geschrieben.

`/api/logout-all` nimmt optional `{ "keepCurrent": false }`. Standard ist
`true`, die aktuelle Browser-Sitzung bleibt dann bestehen. Alle Gerätetokens
werden unabhängig davon widerrufen. Die Antwort ergänzt das bestehende
Format um eine eigene Zahl: `{ ok, revoked, revokedDevices, loggedOut }`.
`revoked` zählt weiterhin Browser-Sitzungen, `revokedDevices` die Apps.
Die lokale Demo-Sitzung und der Terminal-Schlüssel bleiben gültig.

## Geltung und Grenzen

- Gültige Geräte-Bearer dürfen die übrigen APIs wie eine angemeldete Sitzung
  nutzen. Schreibende Aufrufe brauchen keinen `Origin`, auch ein fremder
  `Origin` ist erlaubt. Cookie-Anfragen behalten ihre Herkunftsprüfung.
- Ein Geräte-Bearer hat Vorrang vor Cookie und Demo. Ein kaputtes oder
  widerrufenes Token ergibt auch mit zusätzlichem Cookie oder in der lokalen
  Demo `401`, niemals einen stillen Wechsel zur Browser-Anmeldung.
- Nur falsche Bearer mit Präfix `tybo_dev_` zählen zur Passwort-Login-Bremse.
  Nach zehn Fehlversuchen innerhalb von 15 Minuten sind weitere Geräte-
  Anfragen, auch mit gültigem Token, und der Passwort-Login derselben Adresse
  gesperrt: `429` mit `Retry-After: 900`. Lokale und getunnelte Adressen
  zählen getrennt. Falsche Terminal-Schlüssel zählen hier nicht mit.
- Browser-Sonderrechte sind kein Bestandteil dieses Vertrags: Telefonhörer
  (`CALL_PATH`, `/api/call`), Web Push, Präsenz, Aufnahme einer eigenen Stimme,
  Schreiben und Uploads im Sprachagenten-Wizard, Sprachagenten verwalten und
  ihre Gespräche beginnen oder beenden bleiben Browsern vorbehalten.
  Die vorhandenen Lesezugänge sowie die übrige Stimmenverwaltung bleiben
  unverändert. API-Schlüssel dürfen Geräte nur lesen, nie mit PUT oder DELETE
  ändern, auch nicht im Heimnetz; Antworten enthalten weiterhin keine Werte.
- Geräte-Nachrichten, Befehle, Spracheingaben und Entscheidungen benutzen
  den bestehenden Kanal `web`. Für Rechte und offene Verbindungen bleibt
  die Anmeldung `device` mit Sitzungskennung `device:<id>` getrennt.

## Widerruf und Speicher

Unter **Einstellungen → Status → Angemeldete Geräte → Gekoppelte Apps**
stehen Name, Kopplungsdatum und letzte Nutzung. „Widerrufen“ betrifft genau
diese App. „Alle Geräte abmelden“ widerruft sämtliche Apps zusätzlich zu den
Browser-Sitzungen; `tybo web abmelden` tut dasselbe online und bei gestopptem
Bot offline unter der Prozesssperre. Ein bloßes Browser-Abmelden widerruft
die gekoppelten Apps nicht. Web-Push-Abos haben ihre eigene Verwaltung.

Seit #636 beendet jeder Geräte-Widerruf zugleich die APNs-Mitteilungen dieser
App. Die Liste unter Benachrichtigungen zeigt Apps mit eigenen Schaltern;
„Entfernen“ dort beendet nur die Mitteilungen, nicht die Kopplung. Anmeldung,
Nutzlast, Knopfantworten und Demo-Testweg stehen im [APNs-Vertrag](apns.md).

Bei Änderung von `WEB_PASSWORD` werden alle Gerätetokens beim nächsten
Start ungültig. Ein fehlender oder ungültiger Passwort-Fingerabdruck in der
Gerätedatei gibt keine alten Geräte frei. Der Widerruf wird sofort gespeichert
und schließt die offenen Live-Verbindungen dieser Geräte; ihre Berechtigung
wird zusätzlich live geprüft. Es gibt keine automatische Token-Erneuerung.

`data/web-devices.json` enthält nur SHA-256-Prüfwerte, Geräte-Metadaten und
einen gesalzenen scrypt-Fingerabdruck des Passworts. Schreiben erfolgen
geordnet und atomar mit eindeutigen temporären Namen, Dateirecht `0600`.
Der Rohwert wird nicht wiederhergestellt und nicht protokolliert.

## Netzwege und Demo

Host-Prüfung und Cloudflare Access finden vor der Geräte-Anmeldung statt.
Ein Gerätetoken allein überwindet Access **nicht**. Native Erweiterungen
übernehmen das `CF_Authorization`-Cookie aus dem angemeldeten WebView und
senden es zusammen mit dem Geräte-Bearer an Cloudflare (Weg A, Issue #635).
Kopfzeilen, Ablauf und Fehlerbehandlung stehen unter
[Aufrufe der iPhone-App](fernzugang.md#aufrufe-der-iphone-app).
Ein Service-Token (Weg B) ist bewusst nicht gebaut. Über einen eingerichteten
Tailscale-Zugang funktionieren Gerätetokens weiterhin. Der Terminal-Schlüssel
bleibt auf echte lokale Loopback-Verbindungen beschränkt.

Für lokale Entwicklung läuft
`WEB_DEV_DEMO=1 WEB_ENABLED=true WEB_HOST=127.0.0.1 WEB_PORT=3199 WEB_PASSWORD=dev-passwort-123 bun run web:dev`
mit einer eigenen temporären `web-devices.json`. Die Demo nimmt lokale
Anfragen wie eine Cookie-Sitzung an, fordert für deren Schreibzugriffe aber
weiter den passenden `Origin`. Die Geräte-Routen funktionieren vollständig;
ein Geräte-Bearer bekommt auch hier keine Browser-Rechte. Beim Beenden wird
das temporäre Verzeichnis gelöscht. Die Demo lauscht nur auf `127.0.0.1`:
geeignet für den Simulator auf demselben Rechner, nicht für ein echtes Handy.
Danach den Entwicklungsserver mit `pkill -f scripts/web-dev.ts` beenden.

Ohne Demo verwendet `scripts/web-dev.ts` die eigene `data/web-devices.json`
des Entwicklungs-Checkouts neben dessen `data/web-sessions.json`. Keiner
dieser Wege soll die Dateien einer laufenden Installation verwenden.
